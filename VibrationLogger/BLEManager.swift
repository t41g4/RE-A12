// BLEManager.swift
// ESP32 ロガーとの Bluetooth Low Energy 通信。
//   ・Service UUID（無ければ名前 "ESP32_Vibration"）でロガーを探して自動で接続する
//   ・コマンドを1つずつ送り、返事（CMD 特性の通知）を待ってから次へ進む
//   ・STATUS 特性（JSON）を監視し、重度ラッチ（latched が false → true）を検出する
//   ・接続が切れたときは、見つかり次第つながる接続待ち（バックグラウンドでも有効）を張る

import Foundation
import Combine
import CoreBluetooth

final class BLEManager: NSObject, ObservableObject {

    enum ConnectionState: Equatable {
        case bluetoothUnavailable(String)   // 使えない理由
        case disconnected
        case scanning
        case connecting
        case ready
    }

    enum SendError: Error {
        case notReady      // 未接続・切断
        case timeout       // ロガーが返事をしない
        case writeFailed   // 書き込みエラー
        case tooLong       // コマンドが長すぎる
    }

    @Published private(set) var connection: ConnectionState = .disconnected
    @Published private(set) var lastRawReply: String = "-"
    @Published private(set) var message: String = ""
    @Published private(set) var deviceStatus: DeviceStatus?

    /// ロガーからの返事（CMD 通知）を、コマンドの返事かどうかに関係なくすべて受け取る
    var onAnyReply: ((LoggerReply) -> Void)?
    /// コマンドの返事として使われなかった返事（物理スイッチでの終了、応答待ち中に始まった記録など）
    var onAsyncReply: ((LoggerReply) -> Void)?
    /// STATUS の latched が false → true に変わった（接続直後に既にラッチ中だった場合は呼ばない）
    var onSevereLatched: ((DeviceStatus) -> Void)?

    private var central: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var cmdChar: CBCharacteristic?
    private var statusChar: CBCharacteristic?

    private let serviceUUID = CBUUID(string: LoggerBLE.serviceUUID)
    private let cmdUUID     = CBUUID(string: LoggerBLE.cmdUUID)
    private let statusUUID  = CBUUID(string: LoggerBLE.statusUUID)

    private struct Pending {
        let text: String
        let timeout: TimeInterval
        let accepts: (LoggerReply) -> Bool
        let completion: (Result<LoggerReply, SendError>) -> Void
    }
    private var queue: [Pending] = []
    private var inflight: Pending?
    private var timeoutWork: DispatchWorkItem?
    private var scanTimeoutWork: DispatchWorkItem?

    /// 切断の本当の理由（あとから「接続が切れました」で上書きされないよう保持する）
    private var failure: String?
    /// 接続処理がどこまで進んだか（原因の切り分け用）
    private var phase: String = "-"
    /// 利用者が自分で切断した（自動再接続しない）
    private var userDisconnected = false
    /// Service UUID を指定して探しているか（バックグラウンドではこの方法しか使えない）
    private var scanByService = true

    private var cmdNotifying = false
    private var statusNotifying = false

    /// 通知は MTU-3 byte ごとに分割されて届くことがあるため、つなぎ合わせる
    private var rxBuffer = ""
    private var rxFlushWork: DispatchWorkItem?
    private static let replyPrefixes = ["START,", "RESULT,", "ERR,", "LOG,", "MOUNT,", "LAST,", "HIST,"]

    /// 重度ラッチの検出用（切断で nil に戻す）
    private var lastLatched: Bool?

    private func abortLink(_ peripheral: CBPeripheral, reason: String) {
        failure = reason
        central.cancelPeripheralConnection(peripheral)
    }

    override init() {
        super.init()
        central = CBCentralManager(delegate: self, queue: .main)
    }

    // MARK: 接続

    func startScan() {
        guard central.state == .poweredOn else { return }
        if connection == .scanning || connection == .connecting || connection == .ready { return }
        message = ""
        failure = nil
        phase = "探索"
        userDisconnected = false
        connection = .scanning
        beginScan(byService: true)
    }

    private func beginScan(byService: Bool) {
        scanByService = byService
        central.stopScan()
        // バックグラウンドの探索は Service UUID の指定が必須。見つからなければ名前で探す（画面を開いているときだけ有効）
        central.scanForPeripherals(withServices: byService ? [serviceUUID] : nil, options: nil)

        scanTimeoutWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.connection == .scanning else { return }
            if self.scanByService {
                self.beginScan(byService: false)
            } else {
                self.central.stopScan()
                self.connection = .disconnected
                self.message = "ロガー(\(LoggerBLE.deviceName))が見つかりません。電源とBluetooth広告を確認してください"
            }
        }
        scanTimeoutWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (byService ? 6 : 12), execute: work)
    }

    func disconnect() {
        userDisconnected = true
        scanTimeoutWork?.cancel()
        central.stopScan()
        if let p = peripheral { central.cancelPeripheralConnection(p) }
        if connection == .scanning || connection == .connecting {
            connection = .disconnected
        }
    }

    /// 接続が確立したあとに切れたときだけ、接続待ちを張り直す。
    /// connect はタイムアウトせず、ロガーが見つかり次第つながる（バックグラウンドでも有効）。
    private func rearmConnection() {
        guard let p = peripheral, central.state == .poweredOn else { return }
        phase = "再接続"
        connection = .connecting
        central.connect(p, options: nil)
    }

    // MARK: コマンド送信（1つずつ、返事を待つ）

    /// text を送り、`accepts` が true を返す返事が来たら completion を呼ぶ。
    func send(_ text: String,
              timeout: TimeInterval = 3,
              accepts: @escaping (LoggerReply) -> Bool,
              completion: @escaping (Result<LoggerReply, SendError>) -> Void) {
        guard connection == .ready, cmdChar != nil else {
            completion(.failure(.notReady))
            return
        }
        guard text.utf8.count <= LoggerBLE.maxCommandBytes else {
            completion(.failure(.tooLong))
            return
        }
        queue.append(Pending(text: text, timeout: timeout, accepts: accepts, completion: completion))
        pump()
    }

    private func pump() {
        guard inflight == nil, !queue.isEmpty, let p = peripheral, let c = cmdChar else { return }
        let next = queue.removeFirst()
        inflight = next
        p.writeValue(Data(next.text.utf8), for: c, type: .withResponse)

        let work = DispatchWorkItem { [weak self] in self?.finishInflight(.failure(.timeout)) }
        timeoutWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + next.timeout, execute: work)
    }

    private func finishInflight(_ result: Result<LoggerReply, SendError>) {
        guard let current = inflight else { return }
        timeoutWork?.cancel()
        timeoutWork = nil
        inflight = nil
        current.completion(result)
        pump()
    }

    private func failAllPending(_ error: SendError) {
        let waiting = queue
        queue.removeAll()
        finishInflight(.failure(error))
        for p in waiting { p.completion(.failure(error)) }
    }

    /// 現在の STATUS を読み直す（再接続後の状態確認用）
    func readStatus() {
        guard let p = peripheral, let c = statusChar else { return }
        p.readValue(for: c)
    }

    // MARK: 受信処理

    /// CMD 特性の通知（1通知 = 返事の一部または全部）
    private func handleCmdChunk(_ data: Data) {
        let text = String(decoding: data, as: UTF8.self)
        if Self.replyPrefixes.contains(where: { text.hasPrefix($0) }) {
            flushRx()                       // 新しい返事の始まり。前の返事を確定する
        }
        rxBuffer += text
        rxFlushWork?.cancel()

        // 通知1回で送れる最大長（MTU-3）より短ければ、その返事の最後の一片
        let maxChunk = peripheral?.maximumWriteValueLength(for: .withoutResponse) ?? 20
        if data.count < maxChunk {
            flushRx()
        } else {
            // ちょうど満杯 = 続きがあるかもしれない。少し待って確定する
            let work = DispatchWorkItem { [weak self] in self?.flushRx() }
            rxFlushWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: work)
        }
    }

    private func flushRx() {
        rxFlushWork?.cancel()
        rxFlushWork = nil
        var trim = CharacterSet.whitespacesAndNewlines
        trim.insert(charactersIn: "\0")
        let text = rxBuffer.trimmingCharacters(in: trim)
        rxBuffer = ""
        guard !text.isEmpty else { return }

        lastRawReply = text
        let reply = LoggerReply.parse(text)
        onAnyReply?(reply)
        if let current = inflight, current.accepts(reply) {
            finishInflight(.success(reply))
            return
        }
        onAsyncReply?(reply)
    }

    /// STATUS 特性（Read / Notify）
    private func handleStatusData(_ data: Data) {
        let text = String(decoding: data, as: UTF8.self)
        guard let s = DeviceStatus.parse(text) else { return }
        deviceStatus = s
        // 「走行中に重度が成立した瞬間」だけ知らせる。接続直後の既ラッチ状態では鳴らさない
        if lastLatched == false && s.latched { onSevereLatched?(s) }
        lastLatched = s.latched
    }

    private func resetLinkState() {
        cmdChar = nil
        statusChar = nil
        cmdNotifying = false
        statusNotifying = false
        lastLatched = nil
        rxBuffer = ""
        rxFlushWork?.cancel()
        rxFlushWork = nil
        deviceStatus = nil
        failAllPending(.notReady)
    }
}

// MARK: - CBCentralManagerDelegate

extension BLEManager: CBCentralManagerDelegate {

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            if case .bluetoothUnavailable = connection { connection = .disconnected }
            if peripheral != nil && !userDisconnected && connection == .disconnected {
                rearmConnection()
            } else {
                startScan()
            }
        case .poweredOff:
            resetLinkState()
            connection = .bluetoothUnavailable("Bluetoothがオフです。設定でオンにしてください")
        case .unauthorized:
            connection = .bluetoothUnavailable("Bluetoothの許可がありません。設定アプリでこのアプリを許可してください")
        case .unsupported:
            connection = .bluetoothUnavailable("この端末はBluetooth Low Energyに対応していません")
        default:
            connection = .bluetoothUnavailable("Bluetoothを準備しています…")
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? peripheral.name ?? ""
        // Service UUID で絞っているときは、名前が広告に載っていなくても受け入れる
        guard name == LoggerBLE.deviceName || (scanByService && name.isEmpty) else { return }
        scanTimeoutWork?.cancel()
        central.stopScan()
        self.peripheral = peripheral
        peripheral.delegate = self
        connection = .connecting
        phase = "接続"
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        phase = "サービス探索"
        peripheral.discoverServices([serviceUUID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        connection = .disconnected
        self.peripheral = nil
        message = "接続に失敗しました（\(error?.localizedDescription ?? "原因不明")）。もう一度試してください"
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let wasReady = (connection == .ready)
        resetLinkState()
        connection = .disconnected

        if let f = failure {
            message = f
            self.peripheral = nil
        } else if userDisconnected {
            self.peripheral = nil
        } else if wasReady {
            message = "ロガーとの接続が切れました（ロガーは記録を続けます）。自動で再接続します"
            rearmConnection()
        } else {
            let why = error?.localizedDescription ?? "ロガー側から切断"
            message = "接続の途中（\(phase)）で切れました: \(why)"
            self.peripheral = nil
        }
        failure = nil
    }
}

// MARK: - CBPeripheralDelegate

extension BLEManager: CBPeripheralDelegate {

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == serviceUUID }) else {
            abortLink(peripheral, reason: "ロガーのサービスが見つかりません（ファームを確認、または iPhone の Bluetooth を一度オフ→オンしてください）"
                      + (error.map { "［\($0.localizedDescription)］" } ?? ""))
            return
        }
        phase = "項目探索"
        peripheral.discoverCharacteristics([cmdUUID, statusUUID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard error == nil, let chars = service.characteristics else {
            abortLink(peripheral, reason: "ロガーの通信項目を読めませんでした" + (error.map { "［\($0.localizedDescription)］" } ?? ""))
            return
        }
        for c in chars {
            if c.uuid == cmdUUID { cmdChar = c }
            if c.uuid == statusUUID { statusChar = c }
        }
        guard let status = statusChar, let cmd = cmdChar else {
            abortLink(peripheral, reason: "ロガーの通信項目が足りません（ファームの版を確認してください）")
            return
        }
        // 返事（CMD）と状態（STATUS）の両方の通知を有効にしてから「接続完了」とする（取りこぼし防止）
        phase = "通知設定"
        peripheral.setNotifyValue(true, for: cmd)
        peripheral.setNotifyValue(true, for: status)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard characteristic.uuid == cmdUUID || characteristic.uuid == statusUUID else { return }
        if error != nil || !characteristic.isNotifying {
            if connection != .ready {
                abortLink(peripheral, reason: "通知を有効にできませんでした" + (error.map { "［\($0.localizedDescription)］" } ?? ""))
            }
            return
        }
        if characteristic.uuid == cmdUUID { cmdNotifying = true }
        if characteristic.uuid == statusUUID { statusNotifying = true }

        if cmdNotifying && statusNotifying && connection != .ready {
            connection = .ready
            message = ""
            if let s = statusChar { peripheral.readValue(for: s) }   // 現在の状態を1回読む（重度検出の基準値）
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard error == nil, let data = characteristic.value else { return }
        if characteristic.uuid == statusUUID {
            handleStatusData(data)
        } else if characteristic.uuid == cmdUUID {
            // CMD 特性は Read しない（Read すると直前の返事が再び返り、古い判定結果を新しい通知と取り違える）
            handleCmdChunk(data)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        if error != nil { finishInflight(.failure(.writeFailed)) }
    }
}