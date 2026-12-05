// VibrationLoggerApp.swift
// 要メンテ車両検知 振動ロガー用 iPhone アプリ（実験用）
import SwiftUI

@main
struct VibrationLoggerApp: App {
    @StateObject private var store: AppStore
    @StateObject private var ble: BLEManager
    @StateObject private var gps: LocationTracker
    @StateObject private var session: RunSession

    init() {
        let s = AppStore()
        let b = BLEManager()
        let g = LocationTracker()
        _store = StateObject(wrappedValue: s)
        _ble = StateObject(wrappedValue: b)
        _gps = StateObject(wrappedValue: g)
        _session = StateObject(wrappedValue: RunSession(ble: b, gps: g, store: s))
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(store)
                .environmentObject(ble)
                .environmentObject(gps)
                .environmentObject(session)
        }
    }
}
