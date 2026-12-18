// Backend.swift
// クラウドとのつなぎ口。デモデータ（DemoBackend）と Firebase（FirebaseBackend）を同じ形で使う。
// 状態を変える操作は、すべて呼び出し型の関数で行う（資料20 7章）。アプリは読むだけ。

import Foundation
import Combine

/// 画面が読むデータ。バックエンドが書き込み、画面が見る
@MainActor
final class DataStore: ObservableObject {
    @Published var stations: [Station] = []
    @Published var vehicles: [Vehicle] = []
    /// 自分の有効な予約（なければ nil）
    @Published var reservation: Reservation?
    /// 自分のいちばん新しい利用1回（なければ nil）
    @Published var use: Use?

    func vehicles(at stationId: String, now: Date = Date()) -> [Vehicle] {
        vehicles.filter { $0.stationId == stationId && $0.isRentable(now: now) }
                .sorted { $0.name < $1.name }
    }

    func vehicle(_ id: String) -> Vehicle? { vehicles.first { $0.id == id } }
    func station(_ id: String) -> Station? { stations.first { $0.id == id } }
}

/// 関数のエラー。`reason` はクラウドの理由（資料29 4.2。例 not_available）
struct BackendError: Error, Equatable {
    var code: String        // permission-denied／failed-precondition／not-found／invalid-argument／unavailable など
    var reason: String

    static let network = BackendError(code: "unavailable", reason: "network")

    /// 利用者に出す文言（資料38 4章・5.4）
    var message: String {
        switch reason {
        case "role": return "このアカウントでは使えません"
        case "not_available", "vehicle_not_found": return "この車両は今は利用できません"
        case "already_active": return "ほかの予約か利用中の車両があります"
        case "reservation_not_found": return "予約はすでに終わっています"
        case "request_closed", "request_not_found": return "時間が過ぎました。もう一度お試しください"
        case "deadline_passed": return "受付時間が過ぎました"
        case "no_report": return "受付は終わっています"
        case "network": return "通信できませんでした。電波のよいところでもう一度お試しください"
        case "bad_login": return "メールアドレスかパスワードが違います"
        default:
            if code == "permission-denied" { return "このアカウントでは使えません" }
            if code == "unavailable" || code == "deadline-exceeded" { return "通信できませんでした。電波のよいところでもう一度お試しください" }
            return "この操作は今はできません"
        }
    }
}

/// クラウドの関数と読み取り（資料20 7章。IF-L1・IF-A01〜A11）
@MainActor
protocol RiderBackend: AnyObject {
    /// 画面の帯に出す（「デモデータ」／「Firebase」）
    var modeLabel: String { get }
    var isDemo: Bool { get }

    // IF-L1 ログイン
    func restoreSession() async -> String?
    func signIn(email: String, password: String) async throws -> String
    func signOut()

    // IF-A01 読み取り（store に書き込み続ける）
    func startObserving(into store: DataStore)
    func stopObserving()

    // IF-A02・A03
    func reserve(vehicleId: String) async throws -> ReserveResult
    func cancelReservation(reservationId: String) async throws

    // IF-A04〜A07
    func requestRental(vehicleId: String, reservationId: String?) async throws -> RentalRequestResult
    func relayResults(scene: RelayScene, refId: String, raw: String, sig: String, nonce: String) async throws -> RelayResult
    func reportDeviceUnreachable(scene: RelayScene, refId: String) async throws -> Confirm?
    func confirmRental(requestId: String, answer: PrecheckAnswer?, nonce: String?) async throws -> ConfirmRentalResult

    // IF-A08
    func startReturn(useId: String, method: ReturnMethod, stationId: String, reason: String?, nonce: String?) async throws -> ReturnAccepted

    /// 結果を待つ締め切りを過ぎたら呼ぶ。クラウドがその場で期限を当てる（見回りを待たない。ADR-054）
    func checkReturn(useId: String) async throws

    // IF-A10・A11
    func startReportAnswer(useId: String) async throws -> Date?
    func answerReport(useId: String, felt: Bool) async throws

    /// BLE 版の車両とつなぐ部品（デモデータでは偽のデバイス）
    func makeDeviceLink() -> DeviceLink
}

/// 起動時にバックエンドを選ぶ。Firebase の設定（GoogleService-Info.plist）と SDK があれば Firebase、なければデモデータ
@MainActor
enum BackendFactory {
    static func make() -> RiderBackend {
        #if canImport(FirebaseCore) && canImport(FirebaseAuth) && canImport(FirebaseFirestore) && canImport(FirebaseFunctions)
        if let fb = FirebaseBackend.configureIfPossible() { return fb }
        #endif
        return DemoBackend()
    }
}
