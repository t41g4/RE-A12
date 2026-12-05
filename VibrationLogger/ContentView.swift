// ContentView.swift
import SwiftUI

struct ContentView: View {
    @State private var tab = 1   // 起動時は「走行」タブ

    var body: some View {
        TabView(selection: $tab) {
            ConditionsView()
                .tabItem { Label("条件", systemImage: "slider.horizontal.3") }
                .tag(0)
            RunView()
                .tabItem { Label("走行", systemImage: "bicycle") }
                .tag(1)
            HistoryView(selectedTab: $tab)
                .tabItem { Label("履歴", systemImage: "clock") }
                .tag(2)
        }
    }
}
