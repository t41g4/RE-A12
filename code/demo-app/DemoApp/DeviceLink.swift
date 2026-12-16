// DeviceLink.swift
// BLE 版のデバイスとのやり取り（資料20 5章 IF-B1〜B5）。
//   ・本物：BLELink（CoreBluetooth）。サービスと特性の UUID は【未定】（T35・T41）なので、BLEConfig の仮の値を差し替える
//   ・デモデータ：FakeDeviceLink（アプリの中の偽のデバイス）
// アプリは値を解釈も組み直しもせずに運ぶ（資料20 5.3 の2）。

import Foundation
import CoreBluetooth

/// IF-B5 状態
struct DeviceStatus: Decodable, Equatable {
    var fmt: Int?
    var dev: String
    var fw: String?
    var cfg: String?
    var boot: String?
    var use: String?
    var pend: Int
    var last: String?
    var nonce: String
}

/// 印付きで書く特性（IF-B1・B2・B4）
enum DeviceWrite {
    case start   // IF-B1 利用開始
    case ret     // IF-B2 返却
    case ack     // IF-B4 受け取りの確認
}

enum DeviceLinkError: Error {
    case bluetoothOff
    case notFound
    case timeout
    case disconnected
    case badValue(String)
}

@MainActor
protocol DeviceLink: AnyObject {
    /// デバイスを探してつなぐ。`expectedDeviceId` があれば、状態の `dev` が合うものだけにつなぐ
    func connect(expectedDeviceId: String?, timeout: TimeInterval) async throws
    func readStatus() async throws -> DeviceStatus
    /// IF-B3 いちばん古い送れていない結果（`<結果の文字列>\n<印>`）。なければ空
    func readResult() async throws -> String
    func write(_ target: DeviceWrite, value: String) async throws
    func disconnect()
}

enum ResultValue {
    /// IF-B3 の値を、結果の文字列と印に分ける（最後の改行で分ける）
    static func split(_ value: String) -> (raw: String, sig: String)? {
        guard let r = value.range(of: "\n", options: .backwards) else { return nil }
        let raw = String(value[..<r.lowerBound])
        let sig = String(value[r.upperBound...])
        if raw.isEmpty || sig.isEmpty { return nil }
        return (raw, sig)
    }
}

// MARK: - 本物（CoreBluetooth）

enum BLEConfig {
    // 【未定】T35・T41：ファームで決めたら差し替える。実験用アプリ（VibrationLogger）の UUID は使わない（資料20 5.1）
    static let service = CBUUID(string: "6E5A0000-6A5C-4B2E-9D2A-0000000000A0")
    static let start   = CBUUID(string: "6E5A0001-6A5C-4B2E-9D2A-0000000000A0") // IF-B1
    static let ret     = CBUUID(string: "6E5A0002-6A5C-4B2E-9D2A-0000000000A0") // IF-B2
    static let result  = CBUUID(string: "6E5A0003-6A5C-4B2E-9D2A-0000000000A0") // IF-B3
    static let ack     = CBUUID(string: "6E5A0004-6A5C-4B2E-9D2A-0000000000A0") // IF-B4
    static let status  = CBUUID(string: "6E5A0005-6A5C-4B2E-9D2A-0000000000A0") // IF-B5

    static var all: [CBUUID] { [start, ret, result, ack, status] }
    /// 探す時間（秒）
    static let scanSeconds: Double = 2.5
}

/// CoreBluetooth でデバイスとやり取りする。ペアリングはしない（資料21 5.4）
/// 印付きの値（100〜110 バイト）は「応答ありの書き込み」で送る。MTU を超える分は iOS が分けて送る【推測：T44 の実機で確かめる。資料04 K-065】
@MainActor
final class BLELink: NSObject, DeviceLink {
    private var central: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var chars: [CBUUID: CBCharacteristic] = [:]
    private var found: [UUID: (peripheral: CBPeripheral, rssi: Int)] = [:]

    private var pendingVoid: CheckedContinuation<Void, Error>?
    private var pendingData: CheckedContinuation<Data, Error>?
    private var timeoutWork: DispatchWorkItem?

    override init() {
        super.init()
        central = CBCentralManager(delegate: self, queue: .main)
    }

    // MARK: DeviceLink

    func connect(expectedDeviceId: String?, timeout: TimeInterval) async throws {
        try await waitPoweredOn()
        found = [:]
        central.scanForPeripherals(withServices: [BLEConfig.service], options: nil)
        try await Task.sleep(nanoseconds: UInt64(BLEConfig.scanSeconds * 1_000_000_000))
        central.stopScan()

        let candidates = found.values.sorted { $0.rssi > $1.rssi }.map { $0.peripheral }
        if candidates.isEmpty { throw DeviceLinkError.notFound }
        for p in candidates {
            do {
                try await open(p, timeout: timeout)
                if let want = expectedDeviceId {
                    let st = try await readStatus()
                    if st.dev != want { disconnect(); continue }
                }
                return
            } catch {
                disconnect()
            }
        }
        throw DeviceLinkError.notFound
    }

    func readStatus() async throws -> DeviceStatus {
        let data = try await read(BLEConfig.status)
        do {
            return try JSONDecoder().decode(DeviceStatus.self, from: data)
        } catch {
            throw DeviceLinkError.badValue("status")
        }
    }

    func readResult() async throws -> String {
        let data = try await read(BLEConfig.result)
        return String(data: data, encoding: .utf8) ?? ""
    }

    func write(_ target: DeviceWrite, value: String) async throws {
        let uuid: CBUUID
        switch target {
        case .start: uuid = BLEConfig.start
        case .ret: uuid = BLEConfig.ret
        case .ack: uuid = BLEConfig.ack
        }
        guard let p = peripheral, let c = chars[uuid] else { throw DeviceLinkError.disconnected }
        guard let data = value.data(using: .utf8) else { throw DeviceLinkError.badValue("utf8") }
        try await awaitVoid(timeout: 5) {
            p.writeValue(data, for: c, type: .withResponse)
        }
    }

    func disconnect() {
        if let p = peripheral { central.cancelPeripheralConnection(p) }
        peripheral = nil
        chars = [:]
    }

    // MARK: 中の処理

    private func waitPoweredOn() async throws {
        switch central.state {
        case .poweredOn: return
        case .poweredOff, .unauthorized, .unsupported: throw DeviceLinkError.bluetoothOff
        default: break
        }
        // 状態がまだ決まっていない（起動直後）。少し待つ
        for _ in 0..<20 {
            try await Task.sleep(nanoseconds: 100_000_000)
            if central.state == .poweredOn { return }
            if central.state == .poweredOff || central.state == .unauthorized { break }
        }
        throw DeviceLinkError.bluetoothOff
    }

    private func open(_ p: CBPeripheral, timeout: TimeInterval) async throws {
        peripheral = p
        chars = [:]
        p.delegate = self
        try await awaitVoid(timeout: timeout) { self.central.connect(p, options: nil) }
        try await awaitVoid(timeout: 5) { p.discoverServices([BLEConfig.service]) }
        guard let service = p.services?.first(where: { $0.uuid == BLEConfig.service }) else {
            throw DeviceLinkError.notFound
        }
        try await awaitVoid(timeout: 5) { p.discoverCharacteristics(BLEConfig.all, for: service) }
        for c in service.characteristics ?? [] { chars[c.uuid] = c }
        if BLEConfig.all.contains(where: { chars[$0] == nil }) { throw DeviceLinkError.badValue("characteristics") }
    }

    private func read(_ uuid: CBUUID) async throws -> Data {
        guard let p = peripheral, let c = chars[uuid] else { throw DeviceLinkError.disconnected }
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, Error>) in
            pendingData = cont
            arm(5)
            p.readValue(for: c)
        }
    }

    private func awaitVoid(timeout: TimeInterval, _ start: () -> Void) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            pendingVoid = cont
            arm(timeout)
            start()
        }
    }

    private func arm(_ seconds: TimeInterval) {
        timeoutWork?.cancel()
        let w = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated { self?.failAll(DeviceLinkError.timeout) }
        }
        timeoutWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: w)
    }

    private func finishVoid(_ error: Error?) {
        timeoutWork?.cancel()
        let c = pendingVoid
        pendingVoid = nil
        if let error { c?.resume(throwing: error) } else { c?.resume() }
    }

    private func finishData(_ result: Result<Data, Error>) {
        timeoutWork?.cancel()
        let c = pendingData
        pendingData = nil
        c?.resume(with: result)
    }

    private func failAll(_ error: Error) {
        finishVoid(error)
        finishData(.failure(error))
    }
}

extension BLELink: CBCentralManagerDelegate, CBPeripheralDelegate {
    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {}

    nonisolated func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                                    advertisementData: [String: Any], rssi RSSI: NSNumber) {
        MainActor.assumeIsolated {
            self.found[peripheral.identifier] = (peripheral, RSSI.intValue)
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        MainActor.assumeIsolated { self.finishVoid(nil) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        MainActor.assumeIsolated { self.finishVoid(error ?? DeviceLinkError.disconnected) }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        MainActor.assumeIsolated { self.failAll(DeviceLinkError.disconnected) }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        MainActor.assumeIsolated { self.finishVoid(error) }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        MainActor.assumeIsolated { self.finishVoid(error) }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        MainActor.assumeIsolated {
            if let error { self.finishData(.failure(error)) }
            else { self.finishData(.success(characteristic.value ?? Data())) }
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        MainActor.assumeIsolated { self.finishVoid(error) }
    }
}

// MARK: - デモデータ用の偽のデバイス

/// アプリの中の偽のデバイス。印は「demo|種類|番号|ナンス」で、DemoBackend が作り、ここで確かめる
@MainActor
final class FakeDevice {
    let deviceId = "DEV-0001"
    private(set) var use = ""
    private(set) var pending: [(id: String, value: String)] = []
    private(set) var nonce = FakeDevice.newNonce()
    private(set) var last = "ok"
    /// つながるか（デモの操作「次の返却で結果が届かない」で、BLE 版の返却のときだけつながらなくする）
    var reachable: () -> Bool = { true }
    /// 返却のときに作る判定（"N" 正常／"M" 中度判定／"A" 異常判定）
    var nextVerdict: () -> String = { "N" }
    private var resultSeq = 0

    static func newNonce() -> String {
        (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }

    static func sign(_ kind: String, _ id: String, _ nonce: String) -> String { "demo|\(kind)|\(id)|\(nonce)" }

    func status() -> DeviceStatus {
        DeviceStatus(fmt: 1, dev: deviceId, fw: "demo", cfg: "demo", boot: "ok", use: use,
                     pend: pending.count, last: last, nonce: nonce)
    }

    func renewNonce() { nonce = FakeDevice.newNonce() }

    func resultValue() -> String {
        guard let first = pending.first else { last = "none"; return "" }
        return first.value
    }

    func handle(_ target: DeviceWrite, value: String) {
        let parts = value.split(separator: "\n", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { last = "bad"; return }
        let id = parts[0], sig = parts[1]
        let kind: String
        switch target {
        case .start: kind = "start"
        case .ret: kind = "return"
        case .ack: kind = "ack"
        }
        guard sig == FakeDevice.sign(kind, id, nonce) else { last = "badsig"; renewNonce(); return }
        switch target {
        case .start:
            if !use.isEmpty { makeResult(for: use) }   // 前の利用1回が続いていたら、先に結果を作る（資料20 5.3 の4）
            use = id
            last = "ok"
        case .ret:
            guard id == use else { last = "mismatch"; renewNonce(); return }
            makeResult(for: use)
            use = ""
            last = "ok"
        case .ack:
            guard let first = pending.first, first.id == id else { last = "mismatch"; renewNonce(); return }
            pending.removeFirst()
            last = "ok"
        }
        renewNonce()
    }

    /// 返却を受け取れなかったとき（つながらない）も、デモでは車両が止まったら結果を作って残す（簡略化）
    func finishWithoutReturn() {
        guard !use.isEmpty else { return }
        makeResult(for: use)
        use = ""
    }

    /// Wi-Fi 版のとき：利用開始をクラウドから受け取った（問い合わせの答え）
    func startByWifi(_ useId: String) {
        if !use.isEmpty { makeResult(for: use) }
        use = useId
    }

    /// Wi-Fi 版のとき：返却を受け取り、結果を作って渡す（送れたら消す）
    func returnByWifi() -> (id: String, raw: String)? {
        guard !use.isEmpty else { return nil }
        makeResult(for: use)
        use = ""
        guard let r = pending.popLast() else { return nil }
        let raw = r.value.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? ""
        return (r.id, raw)
    }

    /// 送れていない結果を全部出す（Wi-Fi 版で、つながったとき）
    func drainForWifi() -> [(id: String, raw: String)] {
        let out = pending.map { p -> (id: String, raw: String) in
            (id: p.id, raw: p.value.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? "")
        }
        pending = []
        return out
    }

    func reset() {
        use = ""
        pending = []
        last = "ok"
        renewNonce()
    }

    private func makeResult(for useId: String) {
        resultSeq += 1
        let id = "R\(Int(Date().timeIntervalSince1970))\(resultSeq)"
        let raw = "{\"fmt\":1,\"dev\":\"\(deviceId)\",\"use\":\"\(useId)\",\"id\":\"\(id)\",\"v\":\"\(nextVerdict())\"}"
        pending.append((id, raw + "\n" + "demo-result-sig"))
    }
}

/// 偽のデバイスとのやり取り。本物らしく少し待つ
@MainActor
final class FakeDeviceLink: DeviceLink {
    private let device: FakeDevice
    private var connected = false

    init(device: FakeDevice) { self.device = device }

    func connect(expectedDeviceId: String?, timeout: TimeInterval) async throws {
        try await Task.sleep(nanoseconds: 1_200_000_000)
        guard device.reachable() else { throw DeviceLinkError.notFound }
        device.renewNonce()   // つながるたびにナンスを作り直す（資料21 5.1）
        connected = true
    }

    func readStatus() async throws -> DeviceStatus {
        guard connected else { throw DeviceLinkError.disconnected }
        try await Task.sleep(nanoseconds: 200_000_000)
        return device.status()
    }

    func readResult() async throws -> String {
        guard connected else { throw DeviceLinkError.disconnected }
        try await Task.sleep(nanoseconds: 300_000_000)
        return device.resultValue()
    }

    func write(_ target: DeviceWrite, value: String) async throws {
        guard connected else { throw DeviceLinkError.disconnected }
        try await Task.sleep(nanoseconds: 300_000_000)
        device.handle(target, value: value)
    }

    func disconnect() { connected = false }
}
