// NotificationManager.swift
// 重度パンクの疑いを iPhone のバナー（ローカル通知）で知らせる。
//   ・ロガーと BLE がつながっている間、アプリが受け取ったデータをきっかけにアプリ自身が出す通知
//     （サーバーからのプッシュ通知ではない）
//   ・ロック画面・別アプリを開いている間も出すには、Xcode の Background Modes で
//     「Uses Bluetooth LE accessories」をオンにする
//   ・アプリをスワイプで終了すると出ない

import Foundation
import UserNotifications

final class NotificationManager: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationManager()

    /// 同じ走行で2回鳴らさないための目印（貸出のたびに戻す）
    private var notifiedThisRun = false

    /// アプリ起動時に1回呼ぶ（許可のダイアログが出る）
    func setup() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    /// アプリを開いている最中でもバナーを出す
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler:
                                @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    /// 貸出（START）のたびに呼ぶ
    func beginRun() { notifiedThisRun = false }

    func notifySevere(vehicle: String, detail: String) {
        guard !notifiedThisRun else { return }
        notifiedThisRun = true

        let content = UNMutableNotificationContent()
        content.title = "重度パンクの疑い"
        content.body = (vehicle.isEmpty ? "" : "\(vehicle)：") + detail
        content.sound = .default
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request)
    }
}