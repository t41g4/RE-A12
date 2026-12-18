// DemoBackend.swift
// デモデータ：アプリの中の偽のクラウド。Firebase の設定がないときに使う（管理Web の T43 と同じ考え方。ADR-047）。
// クラウドの決まり（資料24 6章、資料14 4.1）を、デモで見せる分だけまねる。本物の正否はクラウドの関数が決める。
//   ・データはアプリを閉じると消える（メモリだけ）
//   ・ステーションは、はじめて現在地がわかったときに、その周りに置き直す（どこでも返却の確かめが通るように）

import Foundation
import Combine
import CoreLocation

/// デモの操作（メニューの「デモの操作」）
@MainActor
final class DemoSettings: ObservableObject {
    enum Path: String, CaseIterable, Identifiable {
        case ble, wifi
        var id: String { rawValue }
        var label: String { self == .ble ? "BLE 版（スマホで中継）" : "Wi-Fi 版（デバイスが直接送る）" }
    }
    enum Verdict: String, CaseIterable, Identifiable {
        case normal, moderate, abnormal
        var id: String { rawValue }
        var label: String {
            switch self {
            case .normal: return "正常"
            case .moderate: return "中度判定（空気がはっきり抜けた疑い）"
            case .abnormal: return "異常判定（重度パンクの疑い）"
            }
        }
        /// 結果の判定のコード（資料20 4.2 の j）
        var code: String {
            switch self {
            case .normal: return "N"
            case .moderate: return "M"
            case .abnormal: return "A"
            }
        }
    }

    /// 車両 V-0001 の通信の道
    @Published var path: Path = .ble
    /// 次の返却で、デバイスが出す判定
    @Published var verdict: Verdict = .normal
    /// 次の返却で、結果が届かない（BLE 版：返却のときにつながらない／Wi-Fi 版：結果を送れない）
    @Published var loseNextResult = false
    /// 待ち時間を短くする（結果を待つ 30秒→10秒、申告 90秒→30秒、延長 120秒→30秒）
    @Published var shortWaits = false
    /// 返却の位置の確かめを飛ばす（屋内で試すとき）
    @Published var skipLocationCheck = false
}

@MainActor
final class DemoBackend: RiderBackend {
    let modeLabel = "デモデータ"
    let isDemo = true
    let settings = DemoSettings()
    let device = FakeDevice()

    private enum Status { case available, reserved, inUse, maintenance, inspecting }

    private struct Ops {
        var status: Status = .available
        var notReceived = false       // 「前回の結果が届いていない」印
        var pendingAbnormal = false   // 確認待ちの異常判定（資料24 5.6）
        var candidate = false         // 点検候補
        var unreachableCount = 0
    }

    private struct Request {
        let id: String
        let vehicleId: String
        var reservationId: String?
        let path: String
        var confirm: Confirm
        var status = "open"
        var unreachableReported = false
        var abnormal = false
        let expiresAt: Date
        var useId: String?
    }

    private weak var store: DataStore?
    private var timer: Timer?
    private var userName: String?

    private var stations: [Station] = []
    private var baseVehicles: [Vehicle] = []
    private var ops: [String: Ops] = [:]
    private var reservations: [String: Reservation] = [:]
    private var requests: [String: Request] = [:]
    private var uses: [String: Use] = [:]
    private var processedResults = Set<String>()
    private var scheduled: [(at: Date, run: () -> Void)] = []
    private var seq = 0
    private var center = CLLocationCoordinate2D(latitude: 35.6812, longitude: 139.7671)
    private var centeredOnUser = false

    static let realVehicleId = "V-0001"

    private var resultWait: TimeInterval { settings.shortWaits ? 10 : 30 }   // 資料24 の結果を待つ時間（ADR-053）
    private var reportWait: TimeInterval { settings.shortWaits ? 30 : 90 }
    private var reportExtend: TimeInterval { settings.shortWaits ? 30 : 120 }
    private let reservationTTL: TimeInterval = 600
    private let requestTTL: TimeInterval = 300

    init() {
        userName = UserDefaults.standard.string(forKey: "demo.user")
        build()
        device.nextVerdict = { [weak self] in self?.settings.verdict.code ?? "N" }
        device.reachable = { [weak self] in
            guard let self else { return true }
            // 「次の返却で結果が届かない」は、利用中の車両の返却のときだけつながらなくする
            let inUse = self.uses.values.contains { $0.isActive }
            return !(self.settings.loseNextResult && self.settings.path == .ble && inUse)
        }
    }

    // MARK: デモの操作

    /// デモを最初に戻す
    func reset() {
        build()
        device.reset()
        settings.loseNextResult = false
        publish()
    }

    /// V-0001 に「前回の結果が届いていない」印を付ける
    func markNotReceived() {
        ops[Self.realVehicleId]?.notReceived = true
        publish()
    }

    /// V-0001 を「貸出できる」に戻す（点検して解除したことにする。管理Web の代わり）
    func releaseVehicle() {
        guard var o = ops[Self.realVehicleId], o.status == .maintenance || o.status == .inspecting else { return }
        o.status = .available
        o.candidate = false
        o.pendingAbnormal = false
        ops[Self.realVehicleId] = o
        publish()
    }

    /// V-0001 の今の状態（デモの操作の画面に出す。利用者の画面には出さない）
    var realVehicleStateText: String {
        guard let o = ops[Self.realVehicleId] else { return "—" }
        var s: String
        switch o.status {
        case .available: s = "貸出できる"
        case .reserved: s = "予約中"
        case .inUse: s = "利用中"
        case .maintenance: s = "要メンテ"
        case .inspecting: s = "点検中"
        }
        var marks: [String] = []
        if o.notReceived { marks.append("結果が届いていない印") }
        if o.pendingAbnormal { marks.append("確認待ちの異常判定") }
        if o.candidate { marks.append("点検候補") }
        if !device.pending.isEmpty { marks.append("デバイスに送れていない結果 \(device.pending.count) 件") }
        if !marks.isEmpty { s += "（" + marks.joined(separator: "・") + "）" }
        return s
    }

    /// はじめて現在地がわかったら、ステーションをその周りに置き直す
    func recenter(to coord: CLLocationCoordinate2D) {
        guard !centeredOnUser else { return }
        guard !reservations.values.contains(where: { $0.isActive }), !uses.values.contains(where: { $0.isActive }) else { return }
        centeredOnUser = true
        center = coord
        placeStations()
        publish()
    }

    // MARK: IF-L1

    func restoreSession() async -> String? { userName }

    func signIn(email: String, password: String) async throws -> String {
        try await Task.sleep(nanoseconds: 400_000_000)
        let e = email.trimmingCharacters(in: .whitespaces).lowercased()
        guard password == "demo" else { throw BackendError(code: "unauthenticated", reason: "bad_login") }
        switch e {
        case "rider@demo", "rider2@demo":
            let name = e == "rider@demo" ? "デモ利用者" : "デモ利用者2"
            userName = name
            UserDefaults.standard.set(name, forKey: "demo.user")
            return name
        case "norole@demo":
            throw BackendError(code: "permission-denied", reason: "role")
        default:
            throw BackendError(code: "unauthenticated", reason: "bad_login")
        }
    }

    func signOut() {
        userName = nil
        UserDefaults.standard.removeObject(forKey: "demo.user")
    }

    // MARK: IF-A01

    func startObserving(into store: DataStore) {
        self.store = store
        publish()
        timer?.invalidate()
        let t = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func stopObserving() {
        timer?.invalidate()
        timer = nil
    }

    // MARK: IF-A02・A03

    func reserve(vehicleId: String) async throws -> ReserveResult {
        try await latency()
        settle()
        guard let v = baseVehicles.first(where: { $0.id == vehicleId }) else { throw notFound("vehicle_not_found") }
        if v.dummy { throw failed("not_available") }
        if hasActive() { throw failed("already_active") }
        guard var o = ops[vehicleId], o.status == .available else { throw failed("not_available") }
        let id = nextId("RSV")
        let r = Reservation(id: id, vehicleId: vehicleId, status: "active",
                            expiresAt: Date().addingTimeInterval(reservationTTL),
                            notice: o.notReceived ? "check_tire" : nil)
        reservations[id] = r
        o.status = .reserved
        ops[vehicleId] = o
        publish()
        return ReserveResult(reservationId: id, expiresAt: r.expiresAt, notice: r.notice)
    }

    func cancelReservation(reservationId: String) async throws {
        try await latency()
        settle()
        guard var r = reservations[reservationId] else { throw notFound("reservation_not_found") }
        guard r.isActive else { return }   // 済んでいる（2回目）
        r.status = "cancelled"
        reservations[reservationId] = r
        endReservation(vehicleId: r.vehicleId)
        publish()
    }

    // MARK: IF-A04〜A07

    func requestRental(vehicleId: String, reservationId: String?) async throws -> RentalRequestResult {
        try await latency()
        settle()
        guard let v = baseVehicles.first(where: { $0.id == vehicleId }) else { throw notFound("vehicle_not_found") }
        if v.dummy { throw failed("not_available") }
        let mine = reservationId.flatMap { reservations[$0] }.map { $0.isActive && $0.vehicleId == vehicleId } ?? false
        if reservationId == nil && hasActive() { throw failed("already_active") }
        guard var o = ops[vehicleId], o.status == .available || (o.status == .reserved && mine) else {
            throw failed("not_available")
        }
        let path = vehicleId == Self.realVehicleId ? settings.path.rawValue : "none"
        // Wi-Fi 版：デバイスに残っていた結果は、つながったときに届く（遅れて届いた結果。資料24 5.6）
        if path == "wifi" {
            for r in device.drainForWifi() { applyResult(raw: r.raw, scene: .rental) }
            o = ops[vehicleId] ?? o
        }
        let reason: String? = o.pendingAbnormal ? "abnormal" : (o.notReceived ? "not_received" : nil)
        let confirm: Confirm
        switch path {
        case "ble": confirm = Confirm(state: .afterRelay, reason: reason)
        default: confirm = reason == nil ? .none : Confirm(state: .needed, reason: reason)
        }
        let id = nextId("RQ")
        requests[id] = Request(id: id, vehicleId: vehicleId, reservationId: mine ? reservationId : nil, path: path,
                               confirm: confirm, abnormal: o.pendingAbnormal, expiresAt: Date().addingTimeInterval(requestTTL))
        publish()
        return RentalRequestResult(requestId: id, path: path, deviceId: path == "ble" ? device.deviceId : nil, confirm: confirm)
    }

    func relayResults(scene: RelayScene, refId: String, raw: String, sig: String, nonce: String) async throws -> RelayResult {
        try await latency()
        settle()
        guard sig == "demo-result-sig" else { throw failed("bad_signature") }
        guard let parsed = parse(raw) else { throw BackendError(code: "invalid-argument", reason: "results") }
        var confirm: Confirm?
        if scene == .rental {
            guard var q = requests[refId] else { throw notFound("request_not_found") }
            guard q.status == "open" else { throw failed("request_closed") }
            applyResult(raw: raw, scene: .rental)
            let o = ops[q.vehicleId] ?? Ops()
            if o.pendingAbnormal { q.abnormal = true }
            let reason: String? = q.abnormal ? "abnormal" : (o.notReceived ? "not_received" : nil)
            q.confirm = reason == nil ? .none : Confirm(state: .needed, reason: reason)
            requests[refId] = q
            confirm = q.confirm
        } else {
            applyResult(raw: raw, scene: .ret)
        }
        ops[Self.realVehicleId]?.unreachableCount = 0
        publish()
        return RelayResult(acked: [parsed.id], ackcmd: parsed.id + "\n" + FakeDevice.sign("ack", parsed.id, nonce), confirm: confirm)
    }

    func reportDeviceUnreachable(scene: RelayScene, refId: String) async throws -> Confirm? {
        try await latency()
        settle()
        guard scene == .rental else { return nil }
        guard var q = requests[refId] else { throw notFound("request_not_found") }
        if !q.unreachableReported {
            q.unreachableReported = true
            ops[q.vehicleId]?.unreachableCount += 1
        }
        if q.status == "open" {
            q.confirm = Confirm(state: .needed, reason: q.abnormal ? "abnormal" : "unreachable")
        }
        requests[refId] = q
        publish()
        return q.status == "open" ? q.confirm : nil
    }

    func confirmRental(requestId: String, answer: PrecheckAnswer?, nonce: String?) async throws -> ConfirmRentalResult {
        try await latency()
        settle()
        guard var q = requests[requestId] else { throw notFound("request_not_found") }
        if q.status == "confirmed", let useId = q.useId {
            let cmd = (q.path == "ble" && nonce != nil) ? useId + "\n" + FakeDevice.sign("start", useId, nonce!) : nil
            return ConfirmRentalResult(useId: useId, startcmd: cmd, cancelled: false)
        }
        guard q.status == "open" else { throw failed("request_closed") }
        if q.path == "ble" && nonce == nil && !q.unreachableReported {
            throw BackendError(code: "invalid-argument", reason: "nonce")
        }
        let mine = q.reservationId.flatMap { reservations[$0] }?.isActive ?? false
        guard var o = ops[q.vehicleId], o.status == .available || (o.status == .reserved && mine) else {
            throw failed("not_available")
        }
        var ans = answer
        if q.confirm.state == .needed && ans == nil { ans = PrecheckAnswer.none }

        if ans == .puncture {
            // 「パンクしている」→ 要メンテ。申し込みをやめ、予約を終える（BR-09④）
            o.status = .maintenance
            o.pendingAbnormal = false
            ops[q.vehicleId] = o
            q.status = "cancelled"
            requests[requestId] = q
            if let rid = q.reservationId, var r = reservations[rid] {
                r.status = "cancelled"
                reservations[rid] = r
            }
            publish()
            return ConfirmRentalResult(useId: nil, startcmd: nil, cancelled: true)
        }

        let useId = nextId("U")
        let now = Date()
        uses[useId] = Use(id: useId, vehicleId: q.vehicleId, deviceId: q.path == "ble" ? device.deviceId : nil, path: q.path, phase: "active", startedAt: now,
                          returnAcceptedAt: nil, returnMethod: nil, resultDeadline: nil, result: nil,
                          report: "none", reportDeadline: nil, reportExtended: false, settlement: nil)
        if q.confirm.reason == "abnormal" || o.pendingAbnormal { o.candidate = true }
        o.pendingAbnormal = false
        o.status = .inUse
        ops[q.vehicleId] = o
        if let rid = q.reservationId, var r = reservations[rid] {
            r.status = "used"
            reservations[rid] = r
        }
        q.status = "confirmed"
        q.useId = useId
        requests[requestId] = q

        var cmd: String?
        if q.path == "ble", let n = nonce {
            cmd = useId + "\n" + FakeDevice.sign("start", useId, n)
            ops[q.vehicleId]?.unreachableCount = 0
        } else if q.path == "wifi" {
            // 次の問い合わせ（3秒おき）で利用開始が伝わる
            schedule(after: 2) { [weak self] in self?.device.startByWifi(useId) }
        }
        publish()
        return ConfirmRentalResult(useId: useId, startcmd: cmd, cancelled: false)
    }

    // MARK: IF-A08

    func startReturn(useId: String, method: ReturnMethod, stationId: String, reason: String?, nonce: String?) async throws -> ReturnAccepted {
        try await latency()
        settle()
        guard var u = uses[useId] else { throw notFound("use_not_found") }
        guard u.isActive else { throw failed("not_allowed_state") }
        let now = Date()
        let minutes = max(1, Int((now.timeIntervalSince(u.startedAt) / 60).rounded(.up)))
        u.phase = "returned"
        u.returnAcceptedAt = now
        u.returnMethod = method.rawValue
        u.resultDeadline = now.addingTimeInterval(resultWait)
        u.result = "waiting"
        u.settlement = Settlement(minutes: minutes, yen: Fare.yen(minutes: minutes))
        uses[useId] = u
        if let i = baseVehicles.firstIndex(where: { $0.id == u.vehicleId }) { baseVehicles[i].stationId = stationId }

        var cmd: String?
        switch u.path {
        case "ble":
            if method == .normal, let n = nonce {
                cmd = useId + "\n" + FakeDevice.sign("return", useId, n)
            } else {
                // つながらなかった・フォームでの返却：結果はデバイスに残る（次の貸出で中継される）
                device.finishWithoutReturn()
                settings.loseNextResult = false
            }
        case "wifi":
            if settings.loseNextResult {
                device.finishWithoutReturn()   // 送れずにデバイスに残る（次につながったときに届く）
                settings.loseNextResult = false
            } else {
                schedule(after: 4) { [weak self] in
                    guard let self, let r = self.device.returnByWifi() else { return }
                    self.applyResult(raw: r.raw, scene: .ret)
                    self.publish()
                }
            }
        default:
            break
        }
        publish()
        return ReturnAccepted(returnAcceptedAt: now, resultDeadline: u.resultDeadline!, settlement: u.settlement, returncmd: cmd)
    }

    func checkReturn(useId: String) async throws {
        try await latency()
        settle()
        guard uses[useId] != nil else { throw notFound("use_not_found") }
        publish()
    }

    // MARK: IF-A10・A11

    func startReportAnswer(useId: String) async throws -> Date? {
        try await latency()
        settle()
        guard var u = uses[useId] else { throw notFound("use_not_found") }
        guard u.report == "open" else { throw failed("no_report") }
        if !u.reportExtended, let d = u.reportDeadline {
            u.reportDeadline = d.addingTimeInterval(reportExtend)
            u.reportExtended = true
            uses[useId] = u
            publish()
        }
        return u.reportDeadline
    }

    func answerReport(useId: String, felt: Bool) async throws {
        try await latency()
        settle()
        guard var u = uses[useId] else { throw notFound("use_not_found") }
        if u.report == "no_answer" { throw failed("deadline_passed") }
        guard u.report == "open" else { throw failed("no_report") }
        if let d = u.reportDeadline, d < Date() { throw failed("deadline_passed") }
        u.report = "answered"
        uses[useId] = u
        // 申告は中度判定のとき（車両は返却した時点で点検候補。資料24 6.5、ADR-049）と、結果が2回続けて届かなかったとき（ADR-054）
        // 「なかった」・答えない → 点検候補・印のまま。「あった」→ 答えたときの状態で分ける（資料14 3.3 X15）
        let applies: Bool = {
            guard let o = ops[u.vehicleId] else { return false }
            return u.reportReason == "not_received" ? o.notReceived : o.candidate
        }()
        if felt, applies, var o = ops[u.vehicleId] {
            let requestOpen = requests.values.contains { $0.vehicleId == u.vehicleId && $0.status == "open" }
            switch o.status {
            case .available where !requestOpen:
                o.status = .maintenance   // 点検候補は閉じる（資料24 4.6）
                o.candidate = false
            case .available, .reserved:
                o.pendingAbnormal = true  // 確認待ち。次の申し込みで貸出前の確認（abnormal）
            default:
                break                     // 利用中・要メンテ・点検中：記録だけ
            }
            ops[u.vehicleId] = o
        }
        publish()
    }

    func makeDeviceLink() -> DeviceLink { FakeDeviceLink(device: device) }

    // MARK: 中の処理

    private func build() {
        seq = 0
        reservations = [:]
        requests = [:]
        uses = [:]
        processedResults = []
        scheduled = []
        placeStations()
        baseVehicles = [
            Vehicle(id: "V-0001", name: "V-0001", stationId: "ST-01", rentable: true, rentableAt: nil, dummy: false),
            Vehicle(id: "V-9001", name: "V-9001", stationId: "ST-01", rentable: true, rentableAt: nil, dummy: true),
            Vehicle(id: "V-9002", name: "V-9002", stationId: "ST-02", rentable: true, rentableAt: nil, dummy: true),
            Vehicle(id: "V-9003", name: "V-9003", stationId: "ST-02", rentable: true, rentableAt: nil, dummy: true),
            Vehicle(id: "V-9004", name: "V-9004", stationId: "ST-03", rentable: true, rentableAt: nil, dummy: true),
        ]
        ops = Dictionary(uniqueKeysWithValues: baseVehicles.map { ($0.id, Ops()) })
    }

    private func placeStations() {
        let c = center
        stations = [
            Station(id: "ST-01", name: "デモ駅前", lat: c.latitude + 0.00025, lng: c.longitude + 0.0002, dummy: false),
            Station(id: "ST-02", name: "デモ公園", lat: c.latitude + 0.0035, lng: c.longitude + 0.004, dummy: false),
            Station(id: "ST-03", name: "デモ図書館", lat: c.latitude - 0.003, lng: c.longitude + 0.005, dummy: true),
            // 解除で戻すステーションを選ぶ意味が見えるように足した（T62、ADR-056。code/cloud/seed/mvp.example.json と同じ名前）
            Station(id: "ST-04", name: "デモ商店街", lat: c.latitude - 0.002, lng: c.longitude - 0.004, dummy: false),
            Station(id: "ST-05", name: "デモ大学前", lat: c.latitude + 0.005, lng: c.longitude - 0.002, dummy: false),
        ]
    }

    private func publish() {
        guard let store else { return }
        store.stations = stations
        store.vehicles = baseVehicles.map { v in
            var out = v
            out.rentable = v.dummy || ops[v.id]?.status == .available
            return out
        }
        store.reservation = reservations.values.first { $0.isActive }
        store.use = uses.values.max { $0.startedAt < $1.startedAt }
    }

    private func tick() {
        let now = Date()
        let due = scheduled.filter { $0.at <= now }
        scheduled.removeAll { $0.at <= now }
        for d in due { d.run() }
        settle()
        publish()
    }

    /// 期限を当てる（資料24 4.2 の settle をまねる）
    private func settle() {
        let now = Date()
        for (id, r) in reservations where r.isActive && r.expiresAt <= now {
            var x = r
            x.status = "expired"
            reservations[id] = x
            endReservation(vehicleId: r.vehicleId)
        }
        for (id, q) in requests where q.status == "open" && q.expiresAt <= now {
            var x = q
            x.status = "expired"
            requests[id] = x
            if q.reservationId == nil, var o = ops[q.vehicleId], o.pendingAbnormal, o.status == .available {
                o.status = .maintenance     // 予約なしの申し込みが確認待ちの異常判定を残して切れた（ADR-048）
                o.pendingAbnormal = false
                ops[q.vehicleId] = o
            }
        }
        for (id, u) in uses {
            var x = u
            if u.isWaitingResult, let d = u.resultDeadline, d <= now {
                x.result = "not_received"
                if var o = ops[u.vehicleId], o.status == .inUse {
                    if o.notReceived {
                        // 前の利用でも届かなかった（印が残っている）→ 申告を出す（ADR-054）
                        x.report = "open"
                        x.reportReason = "not_received"
                        x.reportDeadline = now.addingTimeInterval(reportWait)
                    }
                    o.status = .available
                    o.notReceived = true
                    ops[u.vehicleId] = o
                }
            }
            if u.report == "open", let d = u.reportDeadline, d <= now {
                x.report = "no_answer"   // 答えなかった。点検候補のまま（BR-03⑤）
            }
            if x != u { uses[id] = x }
        }
    }

    private func endReservation(vehicleId: String) {
        guard var o = ops[vehicleId], o.status == .reserved else { return }
        if o.pendingAbnormal {
            o.status = .maintenance
            o.pendingAbnormal = false
        } else {
            o.status = .available
        }
        ops[vehicleId] = o
    }

    /// 結果を受け取る（資料24 5章をまねる）
    private func applyResult(raw: String, scene: RelayScene) {
        guard let p = parse(raw), !processedResults.contains(p.id) else { return }
        processedResults.insert(p.id)
        let abnormal = p.verdict == "A"
        let moderate = p.verdict == "M"
        guard var o = ops[Self.realVehicleId] else { return }
        o.notReceived = false
        if var u = uses[p.useId], u.isWaitingResult {
            // 時間どおりに届いた
            u.result = "received"
            if abnormal {
                // 異常判定：申告なしで要メンテ。点検候補は閉じる（資料24 5.4・4.6、ADR-049）
                o.status = .maintenance
                o.candidate = false
            } else if moderate {
                // 中度判定：点検候補にして（貸出は続ける）申告を出す
                o.status = .available
                o.candidate = true
                u.report = "open"
                u.reportReason = "moderate"
                u.reportDeadline = Date().addingTimeInterval(reportWait)
            } else if o.status == .inUse {
                o.status = .available
            }
            uses[p.useId] = u
        } else if abnormal {
            // 遅れて届いた異常判定（資料24 5.6）
            switch o.status {
            case .available:
                // 申し込みの中で届いたら確認待ち（貸出前の確認を出す）、それ以外は要メンテ
                if scene == .rental { o.pendingAbnormal = true } else { o.status = .maintenance }
            case .reserved: o.pendingAbnormal = true
            case .inUse: o.candidate = true
            default: break
            }
        } else if moderate {
            // 遅れて届いた・申し込みの中で受け取った中度判定：点検候補の印だけ（資料24 5.6・6.2）
            switch o.status {
            case .available, .reserved, .inUse: o.candidate = true
            default: break
            }
        }
        ops[Self.realVehicleId] = o
    }

    private func parse(_ raw: String) -> (id: String, useId: String, verdict: String)? {
        guard let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = obj["id"] as? String, let use = obj["use"] as? String, let v = obj["v"] as? String else { return nil }
        return (id, use, v)
    }

    private func hasActive() -> Bool {
        reservations.values.contains { $0.isActive } || uses.values.contains { $0.isActive }
    }

    private func schedule(after seconds: TimeInterval, _ run: @escaping () -> Void) {
        scheduled.append((Date().addingTimeInterval(seconds), run))
    }

    private func nextId(_ prefix: String) -> String {
        seq += 1
        return "\(prefix)\(Int(Date().timeIntervalSince1970))\(seq)"
    }

    private func latency() async throws { try await Task.sleep(nanoseconds: 350_000_000) }
    private func failed(_ reason: String) -> BackendError { BackendError(code: "failed-precondition", reason: reason) }
    private func notFound(_ reason: String) -> BackendError { BackendError(code: "not-found", reason: reason) }
}
