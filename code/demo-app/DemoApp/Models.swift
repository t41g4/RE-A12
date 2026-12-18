// Models.swift
// デモアプリが読むデータの形（資料25 テーブル定義書 3.1・3.2・3.6・3.8）と、関数の返事（資料20 7章）。

import Foundation
import CoreLocation

// MARK: - Firestore の文書（読むだけ）

/// ステーション（`stations`。資料25 3.1）
struct Station: Identifiable, Equatable, Hashable {
    let id: String
    var name: String
    var lat: Double
    var lng: Double
    var dummy: Bool

    var coordinate: CLLocationCoordinate2D { .init(latitude: lat, longitude: lng) }
    var location: CLLocation { .init(latitude: lat, longitude: lng) }
}

/// 車両の利用者に見せる部分（`vehicles`。資料25 3.2）。状態（5つ）は持たない
struct Vehicle: Identifiable, Equatable, Hashable {
    let id: String
    var name: String
    var stationId: String
    var rentable: Bool
    var rentableAt: Date?
    var dummy: Bool

    /// 「借りられる」と出してよいか（資料25 3.2：`rentable` か、`rentableAt` を過ぎた）
    func isRentable(now: Date = Date()) -> Bool {
        if rentable { return true }
        if let t = rentableAt { return t <= now }
        return false
    }
}

/// 自分の予約（`reservations`。資料25 3.6）
struct Reservation: Identifiable, Equatable {
    let id: String
    var vehicleId: String
    var status: String          // active／cancelled／expired／used
    var expiresAt: Date
    var notice: String?         // check_tire か nil

    var isActive: Bool { status == "active" }
}

/// 精算（模擬）
struct Settlement: Equatable {
    var minutes: Int
    var yen: Int?               // クラウドが出すまでは nil（資料29 5.7）。nil ならアプリが Fare で出す
}

/// 自分の利用1回（`uses`。資料25 3.8）。判定の値は入っていない
struct Use: Identifiable, Equatable {
    let id: String
    var vehicleId: String
    var deviceId: String?       // 貸し出したときのデバイス
    var path: String?           // ble／wifi／none
    var phase: String           // active／returned
    var startedAt: Date
    var returnAcceptedAt: Date?
    var returnMethod: String?
    var resultDeadline: Date?
    var result: String?         // waiting／received／not_received／nil
    var report: String          // none／open／answered／no_answer
    var reportDeadline: Date?
    var reportExtended: Bool
    var reportReason: String? = nil   // moderate／not_received（ADR-049・ADR-054）
    var settlement: Settlement?

    var isActive: Bool { phase == "active" }
    var isWaitingResult: Bool { phase == "returned" && result == "waiting" }
}

// MARK: - 関数の返事（資料20 7章）

enum ConfirmState: String {
    case none
    case needed
    case afterRelay = "after_relay"
}

/// 貸出前の確認を出すか（`confirm`）。理由は abnormal／unreachable／not_received
struct Confirm: Equatable {
    var state: ConfirmState
    var reason: String?

    static let none = Confirm(state: .none, reason: nil)
}

struct ReserveResult {
    var reservationId: String
    var expiresAt: Date
    var notice: String?
}

struct RentalRequestResult {
    var requestId: String
    var path: String            // ble／wifi／none
    var deviceId: String?
    var confirm: Confirm
}

struct RelayResult {
    var acked: [String]
    var ackcmd: String
    var confirm: Confirm?
}

struct ConfirmRentalResult {
    var useId: String?
    var startcmd: String?
    var cancelled: Bool
}

struct ReturnAccepted {
    var returnAcceptedAt: Date
    var resultDeadline: Date
    var settlement: Settlement?
    var returncmd: String?
}

enum RelayScene: String {
    case rental
    case ret = "return"
}

enum PrecheckAnswer: String {
    case ok          // 問題なさそう
    case puncture    // パンクしている
    case none        // 答えずに進んだ
}

enum ReturnMethod: String {
    case normal
    case form
}

// MARK: - 料金（模擬。資料38 4.15【仮】）

enum Fare {
    /// 30分まで160円、そのあと15分ごとに160円（撮影したステーションの料金）
    static func yen(minutes: Int) -> Int {
        let m = max(minutes, 1)
        if m <= 30 { return 160 }
        return 160 + Int((Double(m - 30) / 15.0).rounded(.up)) * 160
    }

    static let table: [(String, String)] = [
        ("¥160", "（税込み）/30分まで"),
        ("延長 ¥160", "（税込み）/15分あたり"),
    ]
}

// MARK: - 日付

enum Clock {
    static let hm: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ja_JP")
        f.timeZone = TimeZone(identifier: "Asia/Tokyo")
        f.dateFormat = "H:mm"
        return f
    }()

    static func elapsed(_ t: TimeInterval) -> String {
        let s = max(Int(t), 0)
        if s >= 3600 { return String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) }
        return String(format: "%02d:%02d", s / 60, s % 60)
    }

    /// 「00:24」（時:分。利用中のカード）
    static func hhmm(_ t: TimeInterval) -> String {
        let s = max(Int(t), 0)
        return String(format: "%02d:%02d", s / 3600, (s % 3600) / 60)
    }

    /// 「00:23:54」（時:分:秒。返却完了）
    static func hhmmss(_ t: TimeInterval) -> String {
        let s = max(Int(t), 0)
        return String(format: "%02d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60)
    }

    static func remaining(_ t: TimeInterval) -> String {
        let s = max(Int(t.rounded(.up)), 0)
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    /// 関数の返事の時刻（ISO 8601。例 2026-12-14T01:00:00.000Z）
    static func parseISO(_ s: String?) -> Date? {
        guard let s else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }
}

// MARK: - 返却予約（模擬。アプリの中だけ。資料38 4.19）

/// 返却予約。クラウドには送らない（返却予約はこのシステムの範囲の外。見た目と流れだけまねる）
struct ReturnReservation: Codable, Equatable {
    var stationId: String
    var expiresAt: Date

    /// 返却予約の有効時間（HELLO CYCLING の画面で、予約した時刻の30分後まで【事実：画面】）
    static let validFor: TimeInterval = 30 * 60
}
