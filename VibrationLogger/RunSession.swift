// RunSession.swift
// 1回の走行の流れを管理する。
//   貸出（START:<run_id> を送信）→ 静止（約1秒）→ START の返事 = 記録開始 → 返却（STOP）→ RESULT（判定結果）
// ファームは START の返事を「重力の向きの測定（約1秒）が終わり、記録を始めた後」に返す。
// そのため「静止キャリブレーション中」と「記録中」を分ける通知はなく、返事が来た時点で漕ぎ出してよい。
// 重度パンクの疑いは、走行中（STATUS の latched）と返却後（RESULT の level）の両方でバナー通知する。

import Foundation
import Combine
import UIKit

struct AppAlert: Identifiable {
    enum Level { case info, warning, error }
    let id = UUID()
    let level: Level
    let title: String
    let detail: String
    let date = Date()
}

enum Haptics {
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func warning() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
    static func error()   { UINotificationFeedbackGenerator().notificationOccurred(.error) }
    static func tap()     { UIImpactFeedbackGenerator(style: .medium).impactOccurred() }
}

final class RunSession: ObservableObject {

    enum Phase: Equatable {
        case idle
        case starting     // START を送って返事待ち（ロガーが約1秒かけて重力の向きを測る。動かさない）
        case logging      // 記録中
        case stopping     // STOP を送って結果待ち
        case finished
    }

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var activeRunId = ""
    @Published private(set) var runIdDuplicate = false
    @Published private(set) var elapsed: TimeInterval = 0
    @Published private(set) var alerts: [AppAlert] = []
    @Published private(set) var markers: [MarkerRecord] = []
    @Published private(set) var startAck: StartAck?
    @Published private(set) var result: ResultLine?
    @Published private(set) var verdict = ""
    @Published private(set) var stopFailed = false
    /// SD 記録の設定（LOG? の返事）。接続のたびに読む
    @Published private(set) var logInfo: LogInfo?

    private let ble: BLEManager
    private let gps: LocationTracker
    private let store: AppStore

    private var loggingStart: Date?
    private var timer: Timer?
    private var requestedRunId = ""
    private var sentConditions = RunConditions()
    private var lowBatteryWarned = false
    private var lastConnection: BLEManager.ConnectionState = .disconnected
    private var cancellables = Set<AnyCancellable>()

    init(ble: BLEManager, gps: LocationTracker, store: AppStore) {
        self.ble = ble
        self.gps = gps
        self.store = store
        UIDevice.current.isBatteryMonitoringEnabled = true
        ble.onAnyReply = { [weak self] reply in self?.handleAnyReply(reply) }
        ble.onAsyncReply = { [weak self] reply in self?.handleAsyncReply(reply) }
        ble.onSevereLatched = { [weak self] status in self?.handleSevereLatched(status) }
        ble.$connection
            .sink { [weak self] new in self?.connectionChanged(to: new) }
            .store(in: &cancellables)
    }

    // MARK: 画面用の値

    var isBusy: Bool {
        switch phase {
        case .idle, .finished: return false
        default: return true
        }
    }

    /// 貸出の返事を 0 秒としたときの、GPS の動き出し・停止の時刻
    var moveStartT: Double? {
        guard let s = loggingStart, let d = gps.moveStartDate else { return nil }
        return d.timeIntervalSince(s)
    }
    var moveEndT: Double? {
        guard let s = loggingStart, let d = gps.moveEndDate else { return nil }
        return d.timeIntervalSince(s)
    }

    /// 128 Hz × 経過秒（推定）。実際の取得数は SD のファイルで分かる
    var estimatedSamples: Int { Int(elapsed * LoggerBLE.nominalHz) }

    // MARK: 貸出（開始）

    private static func isStartReply(_ r: LoggerReply) -> Bool {
        switch r {
        case .started, .error: return true
        default: return false
        }
    }

    func start(conditions: RunConditions, runId: String) {
        guard phase == .idle || phase == .finished else { return }
        resetRunState()

        let rid = runId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard ble.connection == .ready else {
            refuse("ロガーに接続されていません", "接続してから貸出してください")
            return
        }
        guard ConditionRules.isValidRunId(rid) else {
            refuse("run_id が使えません", "英数字と _ - だけで、20文字以内にしてください")
            return
        }
        if let k = conditions.firstMissingKey {
            let label = ConditionKeys.find(k)?.label ?? k
            refuse("\(label) が未入力、または使えない値です", "条件の画面で入力してください")
            return
        }
        if !conditions.errors.isEmpty {
            refuse("使えない値の入力があります", "条件の画面で赤字の項目を直してください")
            return
        }

        requestedRunId = rid
        activeRunId = rid
        sentConditions = conditions
        NotificationManager.shared.beginRun()
        UIApplication.shared.isIdleTimerDisabled = true      // 走行中は画面を消さない
        gps.beginRecording()

        if gps.isDenied {
            addAlert(.info, "位置情報が許可されていません", "GPS による動き出し・停止の検知は使えません（手動マーカーは使えます）")
        }
        let battery = UIDevice.current.batteryLevel
        if battery >= 0 && battery < 0.2 && UIDevice.current.batteryState != .charging {
            lowBatteryWarned = true
            addAlert(.warning, "iPhoneのバッテリー残量が少ない", "走行の途中で切れないよう、充電してください")
        }

        phase = .starting
        // ファームは SD の同名確認（最大15秒）と静止1秒の測定のあとに返事を返すため、長めに待つ
        ble.send("START:\(rid)", timeout: 20, accepts: Self.isStartReply) { [weak self] result in
            guard let self, self.phase == .starting else { return }
            switch result {
            case .failure(let e):
                self.abortStart(e == .timeout
                    ? "貸出の応答がありません。ロガーが開始している可能性があります（記録中表示に切り替わらなければ、もう一度試してください）"
                    : "ロガーとの通信に失敗しました")
            case .success(let reply):
                switch reply {
                case .started(let ack): self.startAccepted(ack)
                case .error(let code):  self.abortStart(ErrorCodes.message(code))
                default:                self.abortStart("ロガーから予期しない応答がありました")
                }
            }
        }
    }

    private func startAccepted(_ ack: StartAck) {
        startAck = ack
        activeRunId = ack.label                         // SD に同名があると _2 などが付く
        runIdDuplicate = (ack.label != requestedRunId)

        store.noteRunStarted(requestedRunId: requestedRunId)
        store.advanceOrders()

        if runIdDuplicate {
            addAlert(.warning, "run_id が重複したため番号が付きました",
                     "SDカードに同じ run_id が既にありました（\(requestedRunId) → \(ack.label)）。run_id の管理を確認してください")
        }
        checkStartAck(ack)
        enterLogging()
    }

    /// START の返事から、記録の品質に関わる注意を出す
    private func checkStartAck(_ ack: StartAck) {
        if ack.sdMode != "FULL" {
            addAlert(.warning, "SDに生データを記録していません（sd=\(ack.sdMode.isEmpty ? "不明" : ack.sdMode)）",
                     "解析に使う生データは LOG:FULL のときだけ SD に残ります。この走行の後で「SD記録」を FULL にして撮り直してください")
        }
        if ack.signal.contains("(start_moving)") {
            addAlert(.warning, "開始時に車体が動いていました",
                     "重力の向きを正しく測れていない可能性があります。静止してから貸出してください")
        } else if ack.signal.contains("(mount_ref)") {
            addAlert(.warning, "取り付け時の基準姿勢で判定しています",
                     "開始時の揺れが大きく、重力の向きを測れませんでした。静止してから貸出してください")
        } else if ack.signal.hasPrefix("az") {
            addAlert(.warning, "判定信号が az になっています",
                     "重力の向きを測れませんでした。判定精度が下がるため、静止してから貸出し直してください")
        }
        if let tilt = ack.tiltDegrees {
            if tilt > 15 {
                addAlert(.warning, "取り付け角度が鉛直から \(Int(tilt.rounded()))° 傾いています",
                         "仕様の許容は ±15° です。取り付けを確認してください")
            }
        } else {
            addAlert(.info, "取り付け角度を測れませんでした", "姿勢（重力ベクトル）が欠測になります")
        }
        if let inj = ack.inject {
            addAlert(.info, "試験用の疑似判定（INJECT=\(inj)）が有効です",
                     "この走行は疑似信号を加えています。実験データには使わないでください")
        }
    }

    private func abortStart(_ reason: String) {
        addAlert(.error, "貸出できませんでした", reason)
        stopTimer()
        gps.endRecording()
        UIApplication.shared.isIdleTimerDisabled = false
        phase = .idle
        Haptics.error()
    }

    private func refuse(_ title: String, _ detail: String) {
        addAlert(.error, title, detail)
        Haptics.error()
    }

    // MARK: ロガーからの通知

    /// 返事をすべて受け取る（コマンドの返事かどうかに関係なく）
    private func handleAnyReply(_ reply: LoggerReply) {
        switch reply {
        case .log(let info):
            logInfo = info
        case .result(let r):
            // 返却後の判定が重度なら通知（走行中の通知を取りこぼしたときの保険。同じ走行で2回は鳴らさない）
            if r.isSevere {
                NotificationManager.shared.notifySevere(
                    vehicle: ble.deviceStatus?.vehicle ?? "",
                    detail: "判定結果: 重度（\(r.runId)）")
            }
        default:
            break
        }
    }

    /// コマンドの返事として使われなかった返事
    private func handleAsyncReply(_ reply: LoggerReply) {
        switch reply {
        case .started(let ack):
            // 応答待ちが切れたあとにロガーが開始していた、または別の端末から開始された
            if phase == .idle || phase == .finished { adoptRunning(ack) }
        case .result(let r):
            // 物理スイッチなどで終了した場合
            if phase == .logging || phase == .stopping { finishRun(result: r, errorCode: nil) }
        case .error(let code):
            addAlert(.error, "ロガーのエラー", ErrorCodes.message(code))
            Haptics.warning()
        default:
            break
        }
    }

    /// 走行中に重度が成立した（STATUS の latched が false → true）
    private func handleSevereLatched(_ status: DeviceStatus) {
        addAlert(.error, "走行中に重度判定が成立しました",
                 "ロガーが重度パンクの疑いでラッチしました（保守担当者が解除するまで保持されます）")
        Haptics.error()
        NotificationManager.shared.notifySevere(vehicle: status.vehicle, detail: "走行中に重度判定が成立しました")
    }

    /// アプリから開始していない記録（応答待ち中に始まった、途中接続など）を、記録中として引き継ぐ
    private func adoptRunning(_ ack: StartAck) {
        resetRunState()
        requestedRunId = ack.label
        activeRunId = ack.label
        sentConditions = RunConditions()
        startAck = ack
        NotificationManager.shared.beginRun()
        gps.beginRecording()
        UIApplication.shared.isIdleTimerDisabled = true
        addAlert(.info, "記録中のロガーを引き継ぎました",
                 "経過時間は引き継ぎ時点から数えます。走行条件はこの走行に紐付いていません")
        checkStartAck(ack)
        enterLogging()
    }

    private func enterLogging() {
        loggingStart = Date()           // t = 0（START の返事を受け取った時刻）
        elapsed = 0
        phase = .logging
        startTimer()
        Haptics.success()               // 「漕ぎ出してよい」の合図
        if gps.moveStartDate != nil {
            addAlert(.warning, "静止中に動いた可能性",
                     "GPSが貸出の前後に動きを検知しました。姿勢の測定が乱れている場合は撮り直してください")
        }
    }

    private func connectionChanged(to new: BLEManager.ConnectionState) {
        let old = lastConnection
        lastConnection = new
        guard old != new else { return }

        let inRun = (phase == .starting || phase == .logging || phase == .stopping)
        if old == .ready && new != .ready && inRun {
            addAlert(.warning, "ロガーとの通信が切れました",
                     "ロガーは単独で記録を続けています。再接続したら「返却」を送ってください")
            Haptics.warning()
        }
        if new == .ready && old != .ready {
            if inRun {
                addAlert(.info, "ロガーに再接続しました", "ロガーの状態を確認しています")
                ble.readStatus()
            }
            // @Published は値が変わる前に通知が飛ぶため、接続状態が .ready に変わり終えてから送る
            DispatchQueue.main.async { [weak self] in self?.refreshLogInfo() }
        }
        if new != .ready { logInfo = nil }
    }

    // MARK: SD 記録の設定（LOG）

    private static func isLogReply(_ r: LoggerReply) -> Bool {
        if case .log = r { return true }
        return false
    }

    func refreshLogInfo() {
        ble.send("LOG?", timeout: 3, accepts: Self.isLogReply) { _ in }
    }

    /// OFF / RESULT / FULL。記録中は受け付けられない（ロガーが無視する）
    func setLogMode(_ mode: String) {
        guard !isBusy else { return }
        ble.send("LOG:\(mode)", timeout: 3, accepts: Self.isLogReply) { [weak self] result in
            if case .failure = result {
                self?.addAlert(.error, "SD記録の設定を変えられませんでした", "ロガーから応答がありません")
            }
        }
    }

    // MARK: 返却（終了）

    private static func isStopReply(_ r: LoggerReply) -> Bool {
        switch r {
        case .result, .error: return true
        default: return false
        }
    }

    func stop() {
        guard phase == .logging else { return }
        phase = .stopping
        stopFailed = false
        ble.send("STOP", timeout: 15, accepts: Self.isStopReply) { [weak self] result in
            guard let self, self.phase == .stopping else { return }
            switch result {
            case .success(let reply):
                switch reply {
                case .result(let r): self.finishRun(result: r, errorCode: nil)
                case .error(let c):  self.finishRun(result: nil, errorCode: c)
                default:             self.stopNotConfirmed(timedOut: false)
                }
            case .failure(let e):
                if e == .timeout {
                    self.recoverWithLast()
                } else {
                    self.stopNotConfirmed(timedOut: false)
                }
            }
        }
    }

    /// STOP の返事が来ないとき、ロガーの履歴（LAST）から直近の結果を取りに行く
    private func recoverWithLast() {
        ble.send("LAST", timeout: 5, accepts: { r in
            switch r {
            case .result, .lastNone: return true
            default: return false
            }
        }) { [weak self] result in
            guard let self, self.phase == .stopping else { return }
            if case .success(let reply) = result, case .result(let r) = reply, r.runId == self.activeRunId {
                self.finishRun(result: r, errorCode: nil)
            } else {
                self.stopNotConfirmed(timedOut: true)
            }
        }
    }

    private func stopNotConfirmed(timedOut: Bool) {
        phase = .logging
        stopFailed = true
        addAlert(.error, "返却の応答がありません",
                 timedOut ? "もう一度「返却」を押してください。ロガーが既に停止していると応答は返りません（その場合は下のボタンで終了扱いにできます）"
                          : "ロガーと接続されていません。再接続してもう一度「返却」を押してください")
        Haptics.error()
    }

    /// 応答が得られないとき、アプリ側だけで終了扱いにする（結果なし）
    func finishWithoutResult() {
        guard phase == .logging else { return }
        finishRun(result: nil, errorCode: nil)
    }

    private func finishRun(result r: ResultLine?, errorCode: String?) {
        guard phase == .logging || phase == .stopping || phase == .starting else { return }
        stopTimer()
        if let s = loggingStart { elapsed = Date().timeIntervalSince(s) }
        gps.endRecording()
        UIApplication.shared.isIdleTimerDisabled = false

        var v = "NO_RESULT"
        if let r { v = r.level }
        else if let c = errorCode { v = "ERROR:\(c)" }
        verdict = v
        result = r

        if let r {
            if r.isSevere {
                addAlert(.error, "重度パンクの疑い", "ロガーが重度と判定しました。車両を点検してください")
                Haptics.error()
            } else if r.level != "NORMAL" {
                addAlert(.warning, "\(levelLabel(r.level))", "ロガーが \(r.level) と判定しました")
                Haptics.warning()
            } else {
                Haptics.success()
            }
            if let e = r.evaluatedSegments, e == 0 {
                addAlert(.warning, "判定できた区間がありません",
                         "停止・低振動が続いた、または走行が短かった可能性があります（5秒ごとの区間のうち判定対象が0）")
            }
        } else if let c = errorCode {
            addAlert(.error, "終了処理でエラー", ErrorCodes.message(c))
            Haptics.error()
        } else {
            addAlert(.warning, "結果を受け取れていません", "SDの results.csv でこの走行の判定を確認してください")
            Haptics.warning()
        }
        if let ms = moveStartT, ms < 0 {
            addAlert(.warning, "静止中に動いた可能性",
                     "GPSの動き出しが貸出の返事より前です。姿勢の測定が乱れている場合は撮り直してください")
        }
        phase = .finished

        // iPhone 側の記録を保存する（DETAIL 特性は無くなったので、その場で保存できる）
        let now = Date()
        let start = loggingStart
        let runId = activeRunId.isEmpty ? (requestedRunId.isEmpty ? "UNKNOWN" : requestedRunId) : activeRunId
        let record = RunRecord(
            runId: runId, requestedRunId: requestedRunId, runIdDuplicate: runIdDuplicate,
            date: start ?? now, conditions: sentConditions, verdict: v,
            summaryRaw: r?.raw ?? "", startReply: startAck?.raw, loggingStart: start, elapsed: elapsed,
            markers: markers, gpsMoveStartT: moveStartT, gpsMoveEndT: moveEndT, gpsDistance: gps.distance,
            folderName: RunExporter.makeFolderName(runId: runId, date: start ?? now))
        let thresholds = (start: gps.startSpeed, stop: gps.stopSpeed, count: gps.consecutive)
        RunExporter.write(record: record, gps: gps.samples, gpsThresholds: thresholds,
                          alerts: alerts.map { $0.title })
        store.addRecord(record)
    }

    // MARK: マーカー

    func addMarker(_ kind: MarkerKind) {
        guard phase == .logging, let start = loggingStart else { return }
        let now = Date()
        let t = now.timeIntervalSince(start)
        markers.append(MarkerRecord(kind: kind, t: t,
                                    approxSampleIndex: Int((t * LoggerBLE.nominalHz).rounded()),
                                    gpsDistance: gps.distance, gpsSpeed: gps.speed, wall: now))
        Haptics.tap()
    }

    func removeLastMarker() {
        guard phase == .logging, !markers.isEmpty else { return }
        markers.removeLast()
    }

    // MARK: 内部

    private func resetRunState() {
        stopTimer()
        alerts = []
        markers = []
        startAck = nil
        result = nil
        verdict = ""
        elapsed = 0
        loggingStart = nil
        runIdDuplicate = false
        lowBatteryWarned = false
        stopFailed = false
    }

    private func addAlert(_ level: AppAlert.Level, _ title: String, _ detail: String) {
        if alerts.contains(where: { $0.title == title }) { return }
        alerts.append(AppAlert(level: level, title: title, detail: detail))
    }

    private func startTimer() {
        timer?.invalidate()
        let t = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func stopTimer() {
        timer?.invalidate()
        timer = nil
    }

    private func tick() {
        guard let s = loggingStart else { return }
        elapsed = Date().timeIntervalSince(s)
        if !lowBatteryWarned {
            let level = UIDevice.current.batteryLevel
            let state = UIDevice.current.batteryState
            if level >= 0 && level < 0.15 && state != .charging && state != .full {
                lowBatteryWarned = true
                addAlert(.warning, "iPhoneのバッテリー残量が少ない", "走行の途中で切れないよう、充電してください")
                Haptics.warning()
            }
        }
    }
}