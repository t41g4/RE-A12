// Components.swift
// 複数の画面で使う小さな部品。

import SwiftUI

/// 枠付きのカード
struct Card<Content: View>: View {
    let title: String
    let content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

/// ロガーとの接続状態の表示（接続中は車両ID、重度ラッチ中はその旨も表示）
struct ConnectionBanner: View {
    @EnvironmentObject var ble: BLEManager

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Circle().fill(color).frame(width: 12, height: 12)
                Text(text).font(.subheadline.bold())
                Spacer()
                if showConnectButton {
                    Button("接続") { ble.startScan() }.buttonStyle(.bordered)
                }
            }
            if ble.connection == .ready, let s = ble.deviceStatus, s.latched {
                Label("この車両は重度でラッチ中です（保守担当者が解除するまで保持）",
                      systemImage: "exclamationmark.triangle.fill")
                    .font(.caption.bold())
                    .foregroundStyle(.red)
            }
            if !ble.message.isEmpty {
                Text(ble.message).font(.caption).foregroundStyle(.orange)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private var color: Color {
        switch ble.connection {
        case .ready: return .green
        case .scanning, .connecting: return .orange
        default: return .red
        }
    }

    private var text: String {
        switch ble.connection {
        case .ready:
            if let v = ble.deviceStatus?.vehicle, !v.isEmpty {
                return "ロガー接続中（\(v)）"
            }
            return "ロガー接続中（\(LoggerBLE.deviceName)）"
        case .scanning:                    return "ロガーを探しています…"
        case .connecting:                  return "接続中…"
        case .disconnected:                return "ロガー未接続"
        case .bluetoothUnavailable(let r): return r
        }
    }

    private var showConnectButton: Bool {
        if case .disconnected = ble.connection { return true }
        return false
    }
}

// MARK: - 表示用の関数

/// 条件の1項目を、日本語の選択肢名つきで返す
func displayValue(_ c: RunConditions, _ key: String) -> String {
    guard let v = c.normalized(key) else { return c.value(key).isEmpty ? "—" : c.value(key) + "（不正）" }
    return ConditionKeys.displayName(key: key, value: v)
}

/// 1行の要約（履歴・プリセット用）
func conditionSummary(_ c: RunConditions) -> String {
    var parts: [String] = []
    if let s = c.normalized("SESS") { parts.append(s) }
    if c.normalized("SURF") != nil { parts.append(displayValue(c, "SURF")) }
    if let p = c.normalized("PRESS") { parts.append("\(p) kPa") }
    if c.normalized("STATE") != nil { parts.append(displayValue(c, "STATE")) }
    if let w = c.normalized("WEIGHT") { parts.append("\(w) kg") }
    if let v = c.normalized("VEH") { parts.append("車両 \(v)") }
    if let m = c.normalized("MOTION"), m != "RIDE" { parts.append(displayValue(c, "MOTION")) }
    return parts.isEmpty ? "（条件なし）" : parts.joined(separator: " / ")
}

/// 判定段階（NORMAL / MEDIUM / SEVERE など）に対応するアイコン・色
func verdictIcon(_ verdict: String) -> String {
    switch verdict {
    case "NORMAL":    return "checkmark.circle.fill"
    case "NO_RESULT": return "questionmark.circle.fill"
    case "MEDIUM":    return "exclamationmark.triangle.fill"
    default:          return "xmark.octagon.fill"      // SEVERE / ERROR:* ほか
    }
}

func verdictColor(_ verdict: String) -> Color {
    switch verdict {
    case "NORMAL":              return .green
    case "NO_RESULT", "MEDIUM": return .orange
    default:                    return .red
    }
}

/// 履歴・結果に出す判定の日本語表記
func verdictText(_ verdict: String) -> String {
    if verdict == "NO_RESULT" { return "結果なし" }
    if verdict.hasPrefix("ERROR:") { return "エラー（\(verdict.dropFirst("ERROR:".count))）" }
    return levelLabel(verdict)
}