// FirebaseBackend.swift
// 本物のクラウド（Firebase）につなぐ。Firebase の iOS SDK（Swift Package Manager）を足し、
// GoogleService-Info.plist をアプリに入れたときだけ使う。どちらかがなければデモデータで動く。
//   ・GoogleService-Info.plist は公開リポジトリに置かない（.gitignore。管理Web の config.js と同じ。ADR-047）
//   ・エミュレータにつなぐときは FirebaseSettings.useEmulator を true にする

#if canImport(FirebaseCore) && canImport(FirebaseAuth) && canImport(FirebaseFirestore) && canImport(FirebaseFunctions)
import Foundation
import FirebaseCore
import FirebaseAuth
import FirebaseFirestore
import FirebaseFunctions

enum FirebaseSettings {
    /// エミュレータにつなぐ（`code/cloud` で `firebase emulators:start --only auth,functions,firestore`）
    static let useEmulator = false
    /// エミュレータを動かしている Mac の IP（実機から見た住所。シミュレータなら "localhost"）
    static let emulatorHost = "localhost"
    /// 関数の地域（code/cloud/functions/index.js の OPTS）
    static let region = "asia-northeast1"
}

@MainActor
final class FirebaseBackend: RiderBackend {
    let modeLabel = "Firebase"
    let isDemo = false

    private let functions: Functions
    private let db: Firestore
    private var listeners: [ListenerRegistration] = []
    private weak var store: DataStore?

    static func configureIfPossible() -> FirebaseBackend? {
        guard Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil else { return nil }
        if FirebaseApp.app() == nil { FirebaseApp.configure() }
        return FirebaseBackend()
    }

    private init() {
        functions = Functions.functions(region: FirebaseSettings.region)
        db = Firestore.firestore()
        if FirebaseSettings.useEmulator {
            let host = FirebaseSettings.emulatorHost
            Auth.auth().useEmulator(withHost: host, port: 9099)
            functions.useEmulator(withHost: host, port: 5001)
            let s = db.settings
            s.host = "\(host):8080"
            s.isSSLEnabled = false
            s.cacheSettings = MemoryCacheSettings()
            db.settings = s
        }
    }

    // MARK: IF-L1

    func restoreSession() async -> String? {
        guard let user = Auth.auth().currentUser else { return nil }
        do {
            return try await checkRole(user)
        } catch {
            try? Auth.auth().signOut()
            return nil
        }
    }

    func signIn(email: String, password: String) async throws -> String {
        let result: AuthDataResult
        do {
            result = try await Auth.auth().signIn(withEmail: email, password: password)
        } catch {
            let code = (error as NSError).code
            if code == 17020 { throw BackendError.network }   // 17020 = ネットワークのエラー（FIRAuthErrorCodeNetworkError）
            throw BackendError(code: "unauthenticated", reason: "bad_login")
        }
        return try await checkRole(result.user)
    }

    func signOut() {
        stopObserving()
        try? Auth.auth().signOut()
    }

    /// 役割 rider のアカウントだけ使える（資料21 8.3）
    private func checkRole(_ user: User) async throws -> String {
        let token = try await user.getIDTokenResult(forcingRefresh: true)
        guard (token.claims["role"] as? String) == "rider" else {
            try? Auth.auth().signOut()
            throw BackendError(code: "permission-denied", reason: "role")
        }
        return user.displayName ?? user.email ?? "利用者"
    }

    // MARK: IF-A01 読み取り（資料20 7.2）

    func startObserving(into store: DataStore) {
        self.store = store
        stopObserving()
        guard let uid = Auth.auth().currentUser?.uid else { return }

        listeners.append(db.collection("stations").addSnapshotListener { [weak self] snap, _ in
            guard let docs = snap?.documents else { return }
            let list = docs.map { d -> Station in
                let x = d.data()
                return Station(id: d.documentID, name: x["name"] as? String ?? d.documentID,
                               lat: (x["lat"] as? NSNumber)?.doubleValue ?? 0, lng: (x["lng"] as? NSNumber)?.doubleValue ?? 0,
                               dummy: x["dummy"] as? Bool ?? false)
            }
            MainActor.assumeIsolated { self?.store?.stations = list }
        })

        listeners.append(db.collection("vehicles").addSnapshotListener { [weak self] snap, _ in
            guard let docs = snap?.documents else { return }
            let list = docs.map { d -> Vehicle in
                let x = d.data()
                return Vehicle(id: d.documentID, name: x["name"] as? String ?? d.documentID,
                               stationId: x["stationId"] as? String ?? "",
                               rentable: x["rentable"] as? Bool ?? false,
                               rentableAt: (x["rentableAt"] as? Timestamp)?.dateValue(),
                               dummy: x["dummy"] as? Bool ?? false)
            }
            MainActor.assumeIsolated { self?.store?.vehicles = list }
        })

        // 自分の予約・利用1回だけ読める（ルール：mine()）。件数が少ないので、いちばん新しいものをアプリで選ぶ
        listeners.append(db.collection("reservations").whereField("uid", isEqualTo: uid).addSnapshotListener { [weak self] snap, _ in
            guard let docs = snap?.documents else { return }
            let active = docs.compactMap { d -> Reservation? in
                let x = d.data()
                guard let exp = (x["expiresAt"] as? Timestamp)?.dateValue() else { return nil }
                return Reservation(id: d.documentID, vehicleId: x["vehicleId"] as? String ?? "",
                                   status: x["status"] as? String ?? "", expiresAt: exp, notice: x["notice"] as? String)
            }.filter { $0.isActive }.max { $0.expiresAt < $1.expiresAt }
            MainActor.assumeIsolated { self?.store?.reservation = active }
        })

        // IF-A09 利用1回の見張り
        listeners.append(db.collection("uses").whereField("uid", isEqualTo: uid).addSnapshotListener { [weak self] snap, _ in
            guard let docs = snap?.documents else { return }
            let latest = docs.compactMap(FirebaseBackend.use(from:)).max { $0.startedAt < $1.startedAt }
            MainActor.assumeIsolated { self?.store?.use = latest }
        })
    }

    func stopObserving() {
        listeners.forEach { $0.remove() }
        listeners = []
    }

    private nonisolated static func use(from d: QueryDocumentSnapshot) -> Use? {
        let x = d.data()
        guard let started = (x["startedAt"] as? Timestamp)?.dateValue() else { return nil }
        var settlement: Settlement?
        if let s = x["settlement"] as? [String: Any] {
            settlement = Settlement(minutes: (s["minutes"] as? NSNumber)?.intValue ?? 0, yen: (s["yen"] as? NSNumber)?.intValue)
        }
        return Use(id: d.documentID, vehicleId: x["vehicleId"] as? String ?? "", deviceId: x["deviceId"] as? String,
                   path: x["path"] as? String,
                   phase: x["phase"] as? String ?? "active", startedAt: started,
                   returnAcceptedAt: (x["returnAcceptedAt"] as? Timestamp)?.dateValue(),
                   returnMethod: x["returnMethod"] as? String,
                   resultDeadline: (x["resultDeadline"] as? Timestamp)?.dateValue(),
                   result: x["result"] as? String,
                   report: x["report"] as? String ?? "none",
                   reportDeadline: (x["reportDeadline"] as? Timestamp)?.dateValue(),
                   reportExtended: x["reportExtended"] as? Bool ?? false,
                   reportReason: x["reportReason"] as? String,
                   settlement: settlement)
    }

    // MARK: 呼び出し型の関数（資料20 7.3〜7.6）

    private func call(_ name: String, _ data: [String: Any]) async throws -> [String: Any] {
        do {
            let r = try await functions.httpsCallable(name).call(data)
            return r.data as? [String: Any] ?? [:]
        } catch {
            let ns = error as NSError
            if ns.domain == FunctionsErrorDomain {
                let code = FunctionsErrorCode(rawValue: ns.code)
                let reason = ns.localizedDescription
                switch code {
                case .permissionDenied: throw BackendError(code: "permission-denied", reason: reason)
                case .failedPrecondition: throw BackendError(code: "failed-precondition", reason: reason)
                case .notFound: throw BackendError(code: "not-found", reason: reason)
                case .invalidArgument: throw BackendError(code: "invalid-argument", reason: reason)
                case .unavailable, .deadlineExceeded: throw BackendError.network
                default: throw BackendError(code: "internal", reason: reason)
                }
            }
            throw BackendError.network
        }
    }

    private static func confirm(_ any: Any?) -> Confirm? {
        guard let c = any as? [String: Any], let s = c["state"] as? String, let state = ConfirmState(rawValue: s) else { return nil }
        return Confirm(state: state, reason: c["reason"] as? String)
    }

    func reserve(vehicleId: String) async throws -> ReserveResult {
        let r = try await call("reserve", ["vehicleId": vehicleId])
        return ReserveResult(reservationId: r["reservationId"] as? String ?? "",
                             expiresAt: Clock.parseISO(r["expiresAt"] as? String) ?? Date().addingTimeInterval(600),
                             notice: r["notice"] as? String)
    }

    func cancelReservation(reservationId: String) async throws {
        _ = try await call("cancelReservation", ["reservationId": reservationId])
    }

    func requestRental(vehicleId: String, reservationId: String?) async throws -> RentalRequestResult {
        var data: [String: Any] = ["vehicleId": vehicleId]
        if let reservationId { data["reservationId"] = reservationId }
        let r = try await call("requestRental", data)
        return RentalRequestResult(requestId: r["requestId"] as? String ?? "", path: r["path"] as? String ?? "none",
                                   deviceId: r["deviceId"] as? String, confirm: Self.confirm(r["confirm"]) ?? Confirm.none)
    }

    func relayResults(scene: RelayScene, refId: String, raw: String, sig: String, nonce: String) async throws -> RelayResult {
        var data: [String: Any] = ["scene": scene.rawValue, "results": [["r": raw, "s": sig]], "nonce": nonce]
        data[scene == .rental ? "requestId" : "useId"] = refId
        let r = try await call("relayResults", data)
        return RelayResult(acked: r["acked"] as? [String] ?? [], ackcmd: r["ackcmd"] as? String ?? "", confirm: Self.confirm(r["confirm"]))
    }

    func reportDeviceUnreachable(scene: RelayScene, refId: String) async throws -> Confirm? {
        var data: [String: Any] = ["scene": scene.rawValue]
        data[scene == .rental ? "requestId" : "useId"] = refId
        let r = try await call("reportDeviceUnreachable", data)
        return Self.confirm(r["confirm"])
    }

    func confirmRental(requestId: String, answer: PrecheckAnswer?, nonce: String?) async throws -> ConfirmRentalResult {
        var data: [String: Any] = ["requestId": requestId]
        if let answer { data["answer"] = answer.rawValue }
        if let nonce { data["nonce"] = nonce }
        let r = try await call("confirmRental", data)
        return ConfirmRentalResult(useId: r["useId"] as? String, startcmd: r["startcmd"] as? String,
                                   cancelled: r["cancelled"] as? Bool ?? false)
    }

    func startReturn(useId: String, method: ReturnMethod, stationId: String, reason: String?, nonce: String?) async throws -> ReturnAccepted {
        // 位置は送らない（クラウドは受け取っても使わない・残さない。N-E5。ステーションにいるかはアプリが確かめる）
        var data: [String: Any] = ["useId": useId, "method": method.rawValue, "stationId": stationId]
        if let reason { data["reason"] = reason }
        if let nonce { data["nonce"] = nonce }
        let r = try await call("startReturn", data)
        var settlement: Settlement?
        if let s = r["settlement"] as? [String: Any] {
            settlement = Settlement(minutes: (s["minutes"] as? NSNumber)?.intValue ?? 0, yen: (s["yen"] as? NSNumber)?.intValue)
        }
        let accepted = Clock.parseISO(r["returnAcceptedAt"] as? String) ?? Date()
        return ReturnAccepted(returnAcceptedAt: accepted,
                              resultDeadline: Clock.parseISO(r["resultDeadline"] as? String) ?? accepted.addingTimeInterval(30),
                              settlement: settlement, returncmd: r["returncmd"] as? String)
    }

    func checkReturn(useId: String) async throws {
        _ = try await call("checkReturn", ["useId": useId])   // 結果は見張りで受け取る
    }

    func startReportAnswer(useId: String) async throws -> Date? {
        let r = try await call("startReportAnswer", ["useId": useId])
        return Clock.parseISO(r["reportDeadline"] as? String)
    }

    func answerReport(useId: String, felt: Bool) async throws {
        _ = try await call("answerReport", ["useId": useId, "answer": felt ? "felt" : "not_felt"])
    }

    func makeDeviceLink() -> DeviceLink { BLELink() }
}
#endif
