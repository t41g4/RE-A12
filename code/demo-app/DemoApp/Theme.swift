// Theme.swift
// 見た目（資料38 5.2）。HELLO CYCLING のアプリの雰囲気に寄せる（明るい黄色のボタン・紺の印）が、
// ロゴ・アプリ名・アイコン・写真・他社の図は使わない。アプリ名は架空のもの。画面に「DEMO」を出す。

import SwiftUI

enum Theme {
    /// 架空のアプリ名（ここだけ変えれば全体が変わる）
    static let appName = "シェアサイクル"

    static let yellow = Color(red: 0.98, green: 0.76, blue: 0.07)
    static let yellowSoft = Color(red: 0.95, green: 0.76, blue: 0.25)
    static let navy = Color(red: 0.07, green: 0.17, blue: 0.36)
    static let ink = Color(red: 0.20, green: 0.24, blue: 0.29)
    static let gray = Color(red: 0.60, green: 0.63, blue: 0.67)
    static let line = Color(red: 0.88, green: 0.89, blue: 0.91)
    static let paper = Color(red: 0.96, green: 0.96, blue: 0.97)
    static let link = Color(red: 0.13, green: 0.62, blue: 0.85)
    static let checkBlue = Color(red: 0.13, green: 0.36, blue: 0.72)
    static let checkPale = Color(red: 0.91, green: 0.94, blue: 0.99)
    static let alert = Color(red: 0.86, green: 0.22, blue: 0.18)
    /// 「利用中」の印
    static let green = Color(red: 0.36, green: 0.62, blue: 0.40)
    /// SOS のボタン（見た目だけ）
    static let sos = Color(red: 0.84, green: 0.40, blue: 0.13)
}

/// 「DEMO」の印（全画面に出す）
struct DemoBadge: View {
    var body: some View {
        Text("DEMO")
            .font(.caption2.weight(.heavy))
            .foregroundStyle(.white)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Capsule().fill(Theme.alert))
            .accessibilityLabel("デモ版")
    }
}

/// 黄色の大きなボタン（「解錠して利用開始する」など）
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.title3.weight(.bold))
            .foregroundStyle(isEnabled ? Theme.ink : Theme.gray)
            .frame(maxWidth: .infinity, minHeight: 58)
            .background(Capsule().fill(isEnabled ? Theme.yellow : Theme.line))
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}

/// 白地に枠のボタン（「キャンセル」「変更」など）
struct OutlineButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline)
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 18).padding(.vertical, 9)
            .background(Capsule().stroke(Theme.line, lineWidth: 1.5))
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}

/// 黄色の小さなボタン（車両の一覧の「選択」）
struct SmallYellowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(Theme.ink)
            .frame(width: 104, height: 42)
            .background(RoundedRectangle(cornerRadius: 10).fill(Theme.yellow))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// 下からのシートの見出し（黄色の帯と、閉じる丸いボタン）
struct SheetHeader: View {
    let title: String
    let onClose: () -> Void

    var body: some View {
        ZStack {
            Text(title).font(.title3.weight(.bold)).foregroundStyle(Theme.ink)
            HStack {
                DemoBadge()
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "chevron.down")
                        .font(.headline.weight(.bold))
                        .foregroundStyle(Theme.ink)
                        .frame(width: 44, height: 44)
                        .background(Circle().fill(Theme.yellow))
                        .overlay(Circle().stroke(Color.white.opacity(0.6), lineWidth: 1))
                }
                .accessibilityLabel("閉じる")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Theme.yellowSoft)
    }
}

/// 見出しの左の黄色い線（「― 予約車両」）
struct SectionTitle: View {
    let text: String
    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(Theme.yellow).frame(width: 24, height: 4)
            Text(text).font(.headline).foregroundStyle(Theme.ink)
            Spacer()
        }
    }
}

/// 自転車の絵の代わり（写真・他社の画像は使わない）
struct BikeIcon: View {
    var size: CGFloat = 56
    var body: some View {
        Image(systemName: "bicycle")
            .font(.system(size: size * 0.55, weight: .regular))
            .foregroundStyle(Theme.ink)
            .frame(width: size * 1.3, height: size)
            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.paper))
    }
}

/// 電池の印（見た目だけ。デモでは中身を持たない）
struct BatteryIcon: View {
    var body: some View {
        Image(systemName: "battery.75percent")
            .font(.title3)
            .foregroundStyle(Theme.ink)
            .accessibilityLabel("電池（デモ表示）")
    }
}

/// 画面の真ん中に出すポップアップの入れ物
struct PopupCard<Content: View>: View {
    let content: Content
    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        ZStack {
            Color.black.opacity(0.45).ignoresSafeArea()
            VStack(spacing: 0) { content }
                .background(RoundedRectangle(cornerRadius: 14).fill(Color.white))
                .clipShape(RoundedRectangle(cornerRadius: 14))
                .padding(.horizontal, 28)
                .shadow(radius: 12)
        }
        .transition(.opacity)
    }
}
