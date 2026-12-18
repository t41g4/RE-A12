// AppSession.swift
// 画面の移り変わり（資料38 3章）と、貸出・返却の手順（資料20 7.4・7.5・10章）をまとめる。

import Foundation
import Combine
import CoreLocation
import UIKit

@MainActor
final class AppSession: ObservableObject {
    /// 全画面の切り替え
    enum Stage: Equatable {
        case login          // SA-01
        case browsing       // SA-02〜SA-08（マップと、その上のシート・ポップアップ）
        case rentalProgress // SA-09
        case precheck       // SA-10
        case riding         // SA-11
        case returnProgress // SA-12
        case formReturn     // SA-13
        case settlement     // SA-14・SA-15
    }

    /// マップの上に出すポップアップ
    enum Popup: Equatable, Identifiable {
        case reserved(notice: String?)   // SA-05
        case notice                      // SA-06
        case cancelled                   // SA-08
        case reservationExpired
        case punctureThanks
        case returnLocationFailed
        case message(title: String, body: String)

        var id: String {
            switch self {
            case .reserved: return "reserved"
            case .notice: return "notice"
            case .cancelled: return "cancelled"
            case .reservationExpired: return "expired"
            case .punctureThanks: return "puncture"
            case .returnLocationFailed: return "location"
            case .message(let t, _): return "msg-\(t)"
            }
        }
    }

    let backend: RiderBackend
    let store = DataStore()
    let location = LocationService()

    @Published var stage: Stage = .login
    @Published var userName: String?
    @Published var popup: Popup?
    @Published var busy = false
    @Published var progressTitle = ""
    @Published var progressNote = ""
    @Published var precheckReason: String?
    @Published var selectedStation: Station?
    @Published var reserveTarget: Vehicle?
    @Published var showMenu = false
    @Published var showPlate = false
    @Published var showDemoControls = false
    @Published var toast: String?
    @Published var reportSent = false
    /// 返却予約（模擬。アプリの中だけ。端末に残す）
    /// 返却の位置の確かめを飛ばす（デモ用。デモデータでも Firebase につないでいても使える。ADR-057）。
    /// オンなら、返却予約のステーションに返す。返却予約がなければ、借りたステーションに返す
    @Published var skipReturnLocationCheck: Bool = UserDefaults.standard.bool(forKey: "skipReturnLocationCheck") {
        didSet { UserDefaults.standard.set(skipReturnLocationCheck, forKey: "skipReturnLocationCheck") }
    }

    @Published private(set) var returnReservationStore: ReturnReservation? = nil {
        didSet {
            if let r = returnReservationStore, let d = try? JSONEncoder().encode(r) {
                UserDefaults.standard.set(d, forKey: "returnReservation")
            } else {
                UserDefaults.standard.removeObject(forKey: "returnReservation")
            }
        }
    }

    private var link: DeviceLink?
    private var currentRequest: RentalRequestResult?
    private var currentNonce: String?
    private var expectingReservationEnd = false
    private var lastReservationId: String?
    private var forcedSettlement = Set<String>()
    private var deadlineWatchUseId: String?
    private var dismissedUses: Set<String>
    private var cancellables = Set<AnyCancellable>()

    var demo: DemoBackend? { backend as? DemoBackend }

    init() {
        backend = BackendFactory.make()
        dismissedUses = Set(UserDefaults.standard.stringArray(forKey: "dismissedUses") ?? [])
        if let d = UserDefaults.standard.data(forKey: "returnReservation") {
            returnReservationStore = try? JSONDecoder().decode(ReturnReservation.self, from: d)
        }
        // @Published は値が変わる前に知らせるので、新しい値を受け取って次の回で処理する
        store.$use.sink { [weak self] u in
            Task { @MainActor in self?.syncStage(use: u) }
        }.store(in: &cancellables)
        store.$reservation.sink { [weak self] r in
            Task { @MainActor in self?.watchReservation(r) }
        }.store(in: &cancellables)
        location.onFix = { [weak self] loc in
            self?.demo?.recenter(to: loc.coordinate)
        }
    }

    // MARK: ログイン（SA-01・SA-16）

    func bootstrap() async {
        if let name = await backend.restoreSession() { enter(name) }
    }

    func signIn(email: String, password: String) async throws {
        let name = try await backend.signIn(email: email, password: password)
        enter(name)
    }

    func signOut() {
        backend.stopObserving()
        backend.signOut()
        userName = nil
        showMenu = false
        stage = .login
    }

    private func enter(_ name: String) {
        userName = name
        backend.startObserving(into: store)
        location.start()
        stage = .browsing
    }

    // MARK: 返却予約（SA-18。模擬・アプリの中だけ。資料38 4.19）

    /// 有効な返却予約（期限が過ぎていれば nil）
    func returnReservation(at now: Date) -> ReturnReservation? {
        guard let r = returnReservationStore, r.expiresAt > now else { return nil }
        return r
    }

    /// 返却予約ができるか：予約中か利用中のときだけ（HELLO CYCLING と同じく、借りていないときは押せない）
    var canReserveReturn: Bool {
        store.reservation != nil || (store.use?.isActive ?? false)
    }

    func reserveReturn(at station: Station) {
        returnReservationStore = ReturnReservation(stationId: station.id, expiresAt: Date().addingTimeInterval(ReturnReservation.validFor))
    }

    func cancelReturnReservation() {
        returnReservationStore = nil
        toast = "返却予約をキャンセルしました"
    }

    private func clearReturnReservation() {
        returnReservationStore = nil
    }

    // MARK: 予約（SA-03〜SA-08）

    func reserve(_ v: Vehicle) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let r = try await backend.reserve(vehicleId: v.id)
                reserveTarget = nil
                selectedStation = nil
                lastReservationId = r.reservationId
                popup = .reserved(notice: r.notice)
            } catch {
                toast = message(error)
            }
        }
    }

    /// 予約完了（SA-05）を閉じたとき。予約中の通知があれば別のポップアップで出す（資料38 1章 No.4）
    func closeReservedPopup(notice: String?) {
        popup = notice == "check_tire" ? .notice : nil
    }

    func cancelReservation() {
        guard let r = store.reservation, !busy else { return }
        busy = true
        expectingReservationEnd = true
        Task {
            defer { busy = false }
            do {
                try await backend.cancelReservation(reservationId: r.id)
                clearReturnReservation()
                popup = .cancelled
            } catch {
                expectingReservationEnd = false
                popup = .message(title: "予約はすでに終わっています", body: message(error))
            }
        }
    }

    private func watchReservation(_ r: Reservation?) {
        if let r {
            lastReservationId = r.id
            return
        }
        // 予約がなくなった：自分で取り消した・借りた以外なら、有効時間が過ぎた
        if lastReservationId != nil && !expectingReservationEnd && stage == .browsing && popup == nil {
            popup = .reservationExpired
            clearReturnReservation()
        }
        lastReservationId = nil
        expectingReservationEnd = false
    }

    // MARK: 貸出（SA-09・SA-10・SA-17、資料20 7.4・10.1）

    /// 「解錠して利用開始する」（予約中のカード、車両番号）
    func startRental(vehicleId: String, reservationId: String?) {
        Task { await runRental(vehicleId: vehicleId, reservationId: reservationId, puncture: false) }
    }

    /// 「トラブルで利用開始できない」→「タイヤがパンクしている」（資料38 1章 No.8）
    func reportPunctureBeforeRental() {
        guard let r = store.reservation else { return }
        Task { await runRental(vehicleId: r.vehicleId, reservationId: r.id, puncture: true) }
    }

    /// 車両番号で借りる（SA-17）。「0001」だけでも「V-0001」にする
    func rentByNumber(_ text: String) {
        var t = text.trimmingCharacters(in: .whitespaces).uppercased()
        if t.allSatisfy(\.isNumber) { t = "V-" + t }
        showPlate = false
        startRental(vehicleId: t, reservationId: nil)
    }

    private func runRental(vehicleId: String, reservationId: String?, puncture: Bool) async {
        expectingReservationEnd = reservationId != nil
        currentRequest = nil
        currentNonce = nil
        link = nil
        stage = .rentalProgress
        progressTitle = puncture ? "車両の状態を送っています" : "解錠しています…"
        progressNote = ""
        UIApplication.shared.isIdleTimerDisabled = true
        do {
            let req = try await backend.requestRental(vehicleId: vehicleId, reservationId: reservationId)
            currentRequest = req
            var confirm = req.confirm
            if req.path == "ble" {
                progressNote = "車両とつないでいます。アプリを開いたままお待ちください"
                confirm = try await relayForRental(req)
            }
            if puncture {
                await finishRental(answer: .puncture)
            } else if confirm.state == .needed {
                precheckReason = confirm.reason
                stage = .precheck
                UIApplication.shared.isIdleTimerDisabled = false
            } else {
                await finishRental(answer: nil)
            }
        } catch {
            fail(error, back: .browsing)
        }
    }

    /// BLE 版：デバイスにつなぎ、送れていない結果を中継し、確認を出すかを決める
    private func relayForRental(_ req: RentalRequestResult) async throws -> Confirm {
        let l = backend.makeDeviceLink()
        var confirm: Confirm = req.confirm.reason == nil ? .none : Confirm(state: .needed, reason: req.confirm.reason)
        do {
            try await l.connect(expectedDeviceId: req.deviceId, timeout: 8)
            var st = try await l.readStatus()
            var loops = 0
            while st.pend > 0 && loops < 10 {
                loops += 1
                let value = try await l.readResult()
                guard let parts = ResultValue.split(value) else { break }
                let r = try await backend.relayResults(scene: .rental, refId: req.requestId,
                                                       raw: parts.raw, sig: parts.sig, nonce: st.nonce)
                if let c = r.confirm { confirm = c }
                try await l.write(.ack, value: r.ackcmd)
                st = try await l.readStatus()
            }
            currentNonce = st.nonce
            link = l
            return confirm
        } catch {
            // つながらない・中継できない（印が合わないを含む）→ IF-A06 と同じ扱い（資料20 7.4・5.2【仮】）
            l.disconnect()
            link = nil
            let c = try await backend.reportDeviceUnreachable(scene: .rental, refId: req.requestId)
            return c ?? Confirm(state: .needed, reason: "unreachable")
        }
    }

    /// 貸出前の確認（SA-10）の答え
    func answerPrecheck(_ a: PrecheckAnswer) {
        Task { await finishRental(answer: a) }
    }

    private func finishRental(answer: PrecheckAnswer?) async {
        guard let req = currentRequest else { stage = .browsing; return }
        stage = .rentalProgress
        progressTitle = answer == .puncture ? "車両の状態を送っています" : "解錠しています…"
        do {
            var nonce = currentNonce
            if let l = link, let st = try? await l.readStatus() { nonce = st.nonce }
            let r = try await backend.confirmRental(requestId: req.requestId, answer: answer, nonce: nonce)
            if r.cancelled {
                link?.disconnect()
                link = nil
                currentRequest = nil
                stage = .browsing
                popup = .punctureThanks
                clearReturnReservation()
                UIApplication.shared.isIdleTimerDisabled = false
                return
            }
            if let cmd = r.startcmd, let l = link {
                // IF-B1 利用開始。書けなかったら IF-A06（貸出は止めない）
                do {
                    try await l.write(.start, value: cmd)
                    let st = try await l.readStatus()
                    if st.last != "ok" { throw DeviceLinkError.badValue(st.last ?? "") }
                } catch {
                    _ = try? await backend.reportDeviceUnreachable(scene: .rental, refId: req.requestId)
                }
            }
            link?.disconnect()
            link = nil
            currentRequest = nil
            stage = .riding
            UIApplication.shared.isIdleTimerDisabled = false
        } catch {
            fail(error, back: .browsing)
        }
    }

    // MARK: 返却（SA-11〜SA-13、資料20 7.5・10.2）

    func startReturn() {
        guard let u = store.use, u.isActive, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            // ① ステーションにいるか（位置の確認が通ってからデバイスに返却を伝える。ADR-043 の7）
            guard let station = await stationForReturn() else { return }
            stage = .returnProgress
            UIApplication.shared.isIdleTimerDisabled = true
            // ② BLE 版：デバイスとつながるか（車両の近くにいるか）。つながらなくても返却は受け付ける
            var l: DeviceLink?
            var nonce: String?
            if u.path == "ble" {
                let x = backend.makeDeviceLink()
                do {
                    try await x.connect(expectedDeviceId: u.deviceId, timeout: 8)
                    nonce = try await x.readStatus().nonce
                    l = x
                } catch {
                    x.disconnect()
                }
            }
            do {
                let acc = try await backend.startReturn(useId: u.id, method: .normal, stationId: station.id, reason: nil, nonce: nonce)
                if Self.hasNoDevice(u) {
                    // デバイスの付いていない車両：結果は来ないので、待たずに返却完了を出す（資料39 6.3）
                    showSettlementNow(u.id)
                } else if u.path == "ble" {
                    if let l, let cmd = acc.returncmd {
                        await relayForReturn(link: l, useId: u.id, cmd: cmd)
                    } else {
                        // 結果が届かないとわかっているので、待たずに返却完了を出す（資料38 4.11【仮】）
                        showSettlementNow(u.id)
                    }
                }
                // Wi-Fi 版：デバイスが直接送る。見張り（IF-A09）で結果を待つ
            } catch {
                l?.disconnect()
                fail(error, back: .riding)
            }
            UIApplication.shared.isIdleTimerDisabled = false
        }
    }

    private func stationForReturn() async -> Station? {
        let candidates = store.stations.filter { !$0.dummy }
        if skipReturnLocationCheck {
            // デモ用：その場にいなくても、返却予約のステーションへ車両を移せる（ADR-057）
            if let rr = returnReservation(at: Date()), let st = candidates.first(where: { $0.id == rr.stationId }) { return st }
            if let u = store.use, let v = store.vehicles.first(where: { $0.id == u.vehicleId }),
               let st = candidates.first(where: { $0.id == v.stationId }) { return st }
            return candidates.first
        }
        guard let loc = await location.currentLocation() else {
            popup = .message(title: "位置情報を取得できませんでした",
                             body: "位置情報の利用を許可して、もう一度お試しください。返却できないときは「返却できないとき」から返却を頼めます。")
            return nil
        }
        // 返却予約のステーションの近くにいれば、そこに返す。いなければ一番近いステーション（返却予約は返せる場所を縛らない【仮】）
        if let rr = returnReservation(at: Date()), let st = candidates.first(where: { $0.id == rr.stationId }),
           loc.distance(from: st.location) <= LocationService.returnRadius {
            return st
        }
        let nearest = candidates.min { loc.distance(from: $0.location) < loc.distance(from: $1.location) }
        guard let st = nearest, loc.distance(from: st.location) <= LocationService.returnRadius else {
            popup = .returnLocationFailed
            return nil
        }
        return st
    }

    /// BLE 版：返却を書き、結果を読んで中継し、受け取りの確認を書く（IF-B2・B3・A05・B4）
    private func relayForReturn(link l: DeviceLink, useId: String, cmd: String) async {
        do {
            try await l.write(.ret, value: cmd)
            var st = try await l.readStatus()
            var waits = 0
            while st.pend == 0 && waits < 20 {   // 結果をまとめるのを待つ（最長20秒）
                waits += 1
                try await Task.sleep(nanoseconds: 1_000_000_000)
                st = try await l.readStatus()
            }
            var loops = 0
            while st.pend > 0 && loops < 10 {
                loops += 1
                let value = try await l.readResult()
                guard let parts = ResultValue.split(value) else { break }
                let r = try await backend.relayResults(scene: .ret, refId: useId, raw: parts.raw, sig: parts.sig, nonce: st.nonce)
                try await l.write(.ack, value: r.ackcmd)
                st = try await l.readStatus()
            }
        } catch {
            // 中継できなかった：締め切り（30秒）まで見張りで待つ。結果はデバイスに残る
        }
        l.disconnect()
    }

    func openFormReturn() { stage = .formReturn }
    func closeFormReturn() { stage = .riding }

    /// フォームでの返却（SA-13）
    func submitFormReturn(stationId: String, reason: String) {
        guard let u = store.use, u.isActive, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            stage = .returnProgress
            do {
                _ = try await backend.startReturn(useId: u.id, method: .form, stationId: stationId, reason: reason, nonce: nil)
                // BLE 版はデバイスとつながらないので結果は届かない。デバイスのない車両も同じ。待たずに返却完了（資料20 7.5）
                if u.path == "ble" || Self.hasNoDevice(u) { showSettlementNow(u.id) }
            } catch {
                fail(error, back: .formReturn)
            }
        }
    }

    // MARK: 返却完了・申告（SA-14・SA-15）

    /// デバイスの付いていない車両の利用1回（クラウドは通信の道を空にする。資料25 3.8）
    private static func hasNoDevice(_ u: Use) -> Bool { u.path == nil || u.path == "none" }

    private func showSettlementNow(_ useId: String) {
        forcedSettlement.insert(useId)
        stage = .settlement
    }

    func closeSettlement() {
        if let u = store.use {
            dismissedUses.insert(u.id)
            UserDefaults.standard.set(Array(dismissedUses), forKey: "dismissedUses")
        }
        reportSent = false
        clearReturnReservation()
        stage = .browsing
    }

    /// 申告の帯を開いた＝操作を始めた（資料38 4.16【仮】）
    func startReport() {
        guard let u = store.use else { return }
        Task { _ = try? await backend.startReportAnswer(useId: u.id) }
    }

    func answerReport(felt: Bool) {
        guard let u = store.use, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await backend.answerReport(useId: u.id, felt: felt)
                reportSent = true
            } catch {
                toast = message(error)
            }
        }
    }

    // MARK: 画面の移り変わり

    /// 利用1回の見張り（IF-A09）で全画面を合わせる。アプリを開き直したときもここで戻る
    private func syncStage(use u: Use?) {
        guard stage != .login, stage != .rentalProgress, stage != .precheck else { return }
        guard let u, !dismissedUses.contains(u.id) else {
            if stage == .riding || stage == .returnProgress || stage == .settlement { stage = .browsing }
            return
        }
        if u.isActive {
            if stage != .formReturn && stage != .returnProgress { stage = .riding }
        } else if u.isWaitingResult {
            stage = forcedSettlement.contains(u.id) ? .settlement : .returnProgress
            watchResultDeadline(u)
        } else if u.phase == "returned" {
            stage = .settlement
        }
    }

    /// 結果を待つ締め切りを過ぎたら、クラウドに期限を当ててもらい（`checkReturn`）、返却完了を出す。
    /// クラウドは締め切りを、だれかが触れたときか1分ごとの見回りで当てる（ADR-046）ため、待つと最長で締め切り＋1分かかる（12/18 に起きた）。
    /// 結果が2回続けて届かなかったときの申告も、このときクラウドが開く（ADR-054）。待たずに返却完了を出した利用1回（BLE でつながらなかった など）も同じ
    private func watchResultDeadline(_ u: Use) {
        guard let d = u.resultDeadline, deadlineWatchUseId != u.id else { return }
        deadlineWatchUseId = u.id
        let id = u.id
        Task { [weak self] in
            let wait = max(0, d.timeIntervalSinceNow) + 1
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard let self, let cur = self.store.use, cur.id == id, cur.isWaitingResult else { return }
            try? await self.backend.checkReturn(useId: id)   // 失敗しても見回りが当てる。結果と申告は見張りで届く
            if self.stage == .returnProgress { self.showSettlementNow(id) }
        }
    }

    private func fail(_ error: Error, back: Stage) {
        link?.disconnect()
        link = nil
        currentRequest = nil
        UIApplication.shared.isIdleTimerDisabled = false
        stage = back
        popup = .message(title: "うまくいきませんでした", body: message(error))
    }

    func message(_ error: Error) -> String {
        if let e = error as? BackendError { return e.message }
        if let e = error as? DeviceLinkError, case .bluetoothOff = e { return "Bluetooth をオンにしてください" }
        return "この操作は今はできません"
    }
}

/// 位置情報（返却の確かめと、マップの現在地）
@MainActor
final class LocationService: NSObject, ObservableObject {
    /// 返却の位置の確認の距離（資料38 4.11【仮】）
    static let returnRadius: CLLocationDistance = 100

    @Published var last: CLLocation?
    @Published var denied = false
    var onFix: ((CLLocation) -> Void)?
    private let manager = CLLocationManager()
    private var firstFixDone = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    func start() {
        manager.requestWhenInUseAuthorization()
        manager.startUpdatingLocation()
    }

    /// 新しい位置（15秒以内）。なければ最長5秒待つ
    func currentLocation() async -> CLLocation? {
        if let l = last, abs(l.timestamp.timeIntervalSinceNow) < 15 { return l }
        manager.requestLocation()
        for _ in 0..<25 {
            try? await Task.sleep(nanoseconds: 200_000_000)
            if let l = last, abs(l.timestamp.timeIntervalSinceNow) < 15 { return l }
        }
        return last
    }

    fileprivate func update(_ loc: CLLocation) {
        last = loc
        if !firstFixDone {
            firstFixDone = true
            onFix?(loc)
        }
    }
}

extension LocationService: CLLocationManagerDelegate {
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let loc = locations.last else { return }
        MainActor.assumeIsolated { self.update(loc) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let s = manager.authorizationStatus
        MainActor.assumeIsolated {
            self.denied = (s == .denied || s == .restricted)
            if s == .authorizedWhenInUse || s == .authorizedAlways { manager.startUpdatingLocation() }
        }
    }
}
