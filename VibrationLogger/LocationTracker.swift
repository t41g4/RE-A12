// LocationTracker.swift
// GPS から「速度・走行距離・動き出し／停止の時刻」を求める。
//   ・走行距離は「GPS速度 × 時間」の積算（止まっているときの位置のふらつきで距離が増えにくい）
//   ・位置情報（緯度・経度）は保存しない。速度・距離・精度だけを記録する
//   ・しきい値は T_move（走行中ゲート）が決まるまでの暫定値

import Foundation
import Combine
import CoreLocation

struct GPSSample {
    let date: Date
    let speed: Double          // m/s（無効なら 0）
    let accuracy: Double       // 水平精度 m
    let cumulativeDistance: Double
}

final class LocationTracker: NSObject, ObservableObject, CLLocationManagerDelegate {

    @Published private(set) var authorization: CLAuthorizationStatus = .notDetermined
    @Published private(set) var speed: Double = 0            // m/s
    @Published private(set) var accuracy: Double = -1        // m（-1 = 未取得）
    @Published private(set) var distance: Double = 0         // 記録開始からの積算 m
    @Published private(set) var moveStartDate: Date?         // 動き出したと判定した時刻
    @Published private(set) var moveEndDate: Date?           // 止まったと判定した時刻
    @Published private(set) var isRecording = false

    private(set) var samples: [GPSSample] = []

    // 暫定のしきい値
    let startSpeed = 1.0       // m/s 以上が続いたら「動き出し」
    let stopSpeed = 0.5        // m/s 未満が続いたら「停止」
    let consecutive = 2        // 連続サンプル数
    let maxAccuracy = 30.0     // これより悪い精度のサンプルは使わない（m）

    private let manager = CLLocationManager()
    private var lastDate: Date?
    private var aboveCount = 0
    private var belowCount = 0
    private var candidateStart: Date?
    private var candidateStop: Date?
    private var monitoring = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        manager.activityType = .fitness
        manager.distanceFilter = kCLDistanceFilterNone
        authorization = manager.authorizationStatus
    }

    var isDenied: Bool { authorization == .denied || authorization == .restricted }

    func startMonitoring() {
        if authorization == .notDetermined { manager.requestWhenInUseAuthorization() }
        guard !monitoring else { return }
        monitoring = true
        manager.startUpdatingLocation()
    }

    func stopMonitoring() {
        guard monitoring, !isRecording else { return }
        monitoring = false
        manager.stopUpdatingLocation()
    }

    func beginRecording() {
        samples = []
        distance = 0
        moveStartDate = nil
        moveEndDate = nil
        lastDate = nil
        aboveCount = 0
        belowCount = 0
        candidateStart = nil
        candidateStop = nil
        isRecording = true
        startMonitoring()
    }

    func endRecording() {
        isRecording = false
    }

    // MARK: CLLocationManagerDelegate

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        authorization = manager.authorizationStatus
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        for loc in locations {
            accuracy = loc.horizontalAccuracy
            guard loc.horizontalAccuracy >= 0, loc.horizontalAccuracy <= maxAccuracy else { continue }

            let v = loc.speed >= 0 ? loc.speed : 0
            speed = v
            guard isRecording else { continue }

            // 0.3 m/s 未満は静止として積算しない（速度の雑音で距離が増えるのを防ぐ）
            let effective = v < 0.3 ? 0 : v
            if let last = lastDate {
                let dt = loc.timestamp.timeIntervalSince(last)
                if dt > 0 && dt < 3 { distance += effective * dt }
            }
            lastDate = loc.timestamp
            samples.append(GPSSample(date: loc.timestamp, speed: v, accuracy: loc.horizontalAccuracy,
                                     cumulativeDistance: distance))
            detectMove(speed: v, date: loc.timestamp)
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        // 一時的な失敗は無視する（権限の問題は authorization で表示する）
    }

    private func detectMove(speed v: Double, date: Date) {
        if moveStartDate == nil {
            if v >= startSpeed {
                if aboveCount == 0 { candidateStart = date }
                aboveCount += 1
                if aboveCount >= consecutive { moveStartDate = candidateStart }
            } else {
                aboveCount = 0
            }
        } else if moveEndDate == nil {
            if v < stopSpeed {
                if belowCount == 0 { candidateStop = date }
                belowCount += 1
                if belowCount >= consecutive { moveEndDate = candidateStop }
            } else {
                belowCount = 0
            }
        }
    }
}
