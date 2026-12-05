// RunView.swift
// 貸出（START）/ 返却（STOP）と状態表示、異常の警告、SD 記録の設定、判定結果、通過マーカーと GPS。

import SwiftUI

struct RunView: View {
    @EnvironmentObject var store: AppStore
    @EnvironmentObject var ble: BLEManager
    @EnvironmentObject var gps: LocationTracker
    @EnvironmentObject var session: RunSession

    /// 手で書き換えた run_id（nil のときは自動採番）
    @State private var runIdOverride: String?
    @State private var confirmLabel = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    ConnectionBanner()
                    statusPanel
                    startStopArea
                    if ble.connection == .ready && !session.isBusy { logCard }
                    if session.phase == .logging || !session.markers.isEmpty {
                        markerCard
                    }
                    if !session.alerts.isEmpty { alertsCard }
                    if session.phase == .finished && !session.verdict.isEmpty { resultCard }
                    gpsCard
                    conditionsCard
                }
                .padding()
            }
            .navigationTitle("走行")
            .onAppear { gps.startMonitoring() }
            .onDisappear { gps.stopMonitoring() }
            .onChange(of: session.phase) { _, new in
                if new == .starting { runIdOverride = nil }
            }
            .alert("空気圧と区分が目安の範囲外です", isPresented: $confirmLabel) {
                Button("このまま貸出") { doStart() }
                Button("やめる", role: .cancel) {}
            } message: {
                Text("入力ミスでないか確認してください。このまま貸出しても記録は続きます。")
            }
        }
    }

    // MARK: 貸出・返却

    private var currentRunId: String { runIdOverride ?? store.autoRunId }

    private var runIdBinding: Binding<String> {
        Binding(get: { currentRunId }, set: { runIdOverride = $0 })
    }

    private var startBlockReason: String? {
        if ble.connection != .ready { return "ロガーに接続してください" }
        if let k = store.current.firstMissingKey {
            return "「\(ConditionKeys.find(k)?.label ?? k)」が未入力か、使えない値です（条件タブ）"
        }
        if !store.current.errors.isEmpty { return "条件に使えない値があります（条件タブ）" }
        if !ConditionRules.isValidRunId(currentRunId) { return "run_id は英数字と _ - だけで20文字以内" }
        return nil
    }

    private func tryStart() {
        if store.current.labelCheck == .check { confirmLabel = true } else { doStart() }
    }

    private func doStart() {
        session.start(conditions: store.current, runId: currentRunId)
    }

    private var startStopArea: some View {
        VStack(spacing: 8) {
            if session.phase == .idle || session.phase == .finished {
                HStack {
                    Text("run_id").font(.subheadline)
                    TextField("RUN_00001", text: runIdBinding)
                        .textFieldStyle(.roundedBorder)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .keyboardType(.asciiCapable)
                }
                Button {
                    tryStart()
                } label: {
                    Label("貸出", systemImage: "play.fill")
                        .font(.title2.bold())
                        .frame(maxWidth: .infinity, minHeight: 52)
                }
                .buttonStyle(.borderedProminent)
                .tint(.green)
                .disabled(startBlockReason != nil)
                if let reason = startBlockReason {
                    Text(reason).font(.footnote).foregroundStyle(.orange)
                }
                Text("静止した状態で「貸出」。「記録中」の表示と振動（ハプティクス）が出るまで動かさないでください。"
                     + "run_id はロガーの SD のファイル名になります。")
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                Button {
                    session.stop()
                } label: {
                    Label("返却", systemImage: "stop.fill")
                        .font(.title2.bold())
                        .frame(maxWidth: .infinity, minHeight: 52)
                }
                .buttonStyle(.borderedProminent)
                .tint(.red)
                .disabled(session.phase != .logging)
                if session.phase == .starting {
                    Text("ロガーが重力の向きを測っている間（約1秒）は「返却」できません")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if session.stopFailed {
                    Button("応答なし: アプリ側だけ終了扱いにする（結果なし）") { session.finishWithoutResult() }
                        .font(.footnote)
                }
            }
        }
    }

    // MARK: 状態パネル

    private var panel: (title: String, sub: String, color: Color) {
        switch session.phase {
        case .idle:
            return ("待機中", "条件を確認して「貸出」", .gray)
        case .starting:
            return ("静止してください", "ロガーが重力の向きを測っています（約1秒）。「記録中」と出るまで動かさない", .orange)
        case .logging:
            return (String(format: "● 記録中  %.1f s", session.elapsed), "漕ぎ出してOK。止まったら「返却」", .green)
        case .stopping:
            return ("返却処理中…", "ロガーが判定しています（数秒）", .blue)
        case .finished:
            let v = session.verdict
            if v == "NORMAL" { return ("判定: 正常", "ロガーは異常なしと判定しました", .green) }
            if v == "MEDIUM" { return ("判定: 中度の疑い", "ロガーが中度と判定しました（貸出は止まりません）", .orange) }
            if v == "SEVERE" { return ("判定: 重度パンクの疑い", "車両を点検してください", .red) }
            if v.hasPrefix("ERROR:") { return ("エラー \(v)", "撮り直してください", .red) }
            if v == "NO_RESULT" { return ("結果なし", "SD の results.csv で判定を確認してください", .orange) }
            if !v.isEmpty { return ("判定: \(levelLabel(v))", "ロガーの判定プロファイルの段階名です", .orange) }
            return ("待機中", "条件を確認して「貸出」", .gray)
        }
    }

    private var statusPanel: some View {
        let p = panel
        return VStack(spacing: 6) {
            Text(p.title).font(.title2.bold())
            Text(p.sub).font(.footnote).multilineTextAlignment(.center)
            if !activeIdText.isEmpty {
                Text(activeIdText).font(.caption.monospaced()).foregroundStyle(.secondary)
            }
            if session.phase == .logging {
                // ロガーは取得数をリアルタイムでは送らないため、128 Hz × 経過秒の推定値
                Text("サンプル数 ≈ \(session.estimatedSamples)（128 Hz換算の推定）")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding()
        .background(p.color.opacity(0.18))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var activeIdText: String {
        guard !session.activeRunId.isEmpty, session.phase != .idle else { return "" }
        return session.runIdDuplicate ? "\(session.activeRunId)（番号付き・重複）" : session.activeRunId
    }

    // MARK: SD 記録（LOG）

    private var logModeBinding: Binding<String> {
        Binding(get: { session.logInfo?.mode ?? "FULL" },
                set: { session.setLogMode($0) })
    }

    private var logCard: some View {
        Card("SD記録（ロガー）") {
            if let li = session.logInfo {
                Picker("記録モード", selection: logModeBinding) {
                    Text("OFF").tag("OFF")
                    Text("結果のみ").tag("RESULT")
                    Text("FULL（生データ）").tag("FULL")
                }
                .pickerStyle(.segmented)
                .disabled(!li.sdAvailable)

                if !li.sdAvailable {
                    Label("SDカードを認識していません。カードの挿入と接触を確認してください",
                          systemImage: "exclamationmark.triangle.fill")
                        .font(.caption).foregroundStyle(.red)
                } else if li.mode != "FULL" {
                    Label("解析に使う生データ（加速度）は FULL のときだけ SD に残ります。実験では FULL にしてください",
                          systemImage: "exclamationmark.triangle.fill")
                        .font(.caption).foregroundStyle(.orange)
                } else {
                    Label("FULL: 生データ・区間特徴量・判定結果を SD に記録します", systemImage: "checkmark.circle")
                        .font(.caption).foregroundStyle(.green)
                }
            } else {
                Text("ロガーの設定を確認しています…").font(.footnote).foregroundStyle(.secondary)
                Button("再確認") { session.refreshLogInfo() }.font(.footnote)
            }
        }
    }

    // MARK: マーカー

    private var markerCard: some View {
        Card("通過マーカー（iPhone 側に記録）") {
            HStack(spacing: 10) {
                markerButton(.startLine, .green)
                markerButton(.endLine, .red)
            }
            HStack {
                Button("マーク") { session.addMarker(.other) }
                    .buttonStyle(.bordered)
                    .disabled(session.phase != .logging)
                Button("直前を取り消す") { session.removeLastMarker() }
                    .buttonStyle(.bordered)
                    .disabled(session.phase != .logging || session.markers.isEmpty)
            }
            ForEach(Array(session.markers.enumerated()), id: \.element.id) { i, m in
                Text(String(format: "%d. %@  t = %.2f s（≈ サンプル %d）", i + 1, m.kind.label, m.t, m.approxSampleIndex))
                    .font(.footnote.monospacedDigit())
            }
            Text("ロガーの SD には書けないため、走行ごとの _phone_markers.csv に保存します。時刻は貸出の返事を受け取った時点を 0 秒とした値で、Bluetooth の遅れぶんの誤差があります。")
                .font(.caption).foregroundStyle(.secondary)
        }
    }

    private func markerButton(_ kind: MarkerKind, _ color: Color) -> some View {
        Button {
            session.addMarker(kind)
        } label: {
            Text(kind.label).font(.headline).frame(maxWidth: .infinity, minHeight: 56)
        }
        .buttonStyle(.borderedProminent)
        .tint(color)
        .disabled(session.phase != .logging)
    }

    // MARK: GPS

    private var targetDistance: Int {
        if let d = store.current.normalized("DIST"), let v = Double(d) { return Int(v.rounded()) }
        return 200
    }

    private var gpsCard: some View {
        Card("GPS（動き出し・停止の目安）") {
            if gps.isDenied {
                Text("位置情報が許可されていません。設定アプリで「使用中のみ」を許可してください。")
                    .font(.footnote).foregroundStyle(.orange)
            } else {
                HStack {
                    stat("速度", String(format: "%.1f km/h", gps.speed * 3.6))
                    stat("距離", "\(Int(gps.distance.rounded())) / \(targetDistance) m")
                    stat("精度", gps.accuracy >= 0 ? String(format: "±%.0f m", gps.accuracy) : "測位中")
                }
                if gps.accuracy < 0 || gps.accuracy > gps.maxAccuracy {
                    Text("GPS の精度が低いか、測位中です。屋外の開けた場所でしばらく待ってください。")
                        .font(.caption).foregroundStyle(.orange)
                }
                if let ms = session.moveStartT {
                    Text(String(format: "動き出し: t = %.1f s", ms)).font(.footnote.monospacedDigit())
                }
                if let me = session.moveEndT {
                    Text(String(format: "停止: t = %.1f s", me)).font(.footnote.monospacedDigit())
                }
                if let ms = session.moveStartT, let me = session.moveEndT, session.phase == .finished {
                    Text(String(format: "両端カットの目安: 先頭 %.1f s / 末尾 %.1f s（走行 %.1f s）",
                                max(ms, 0), max(session.elapsed - me, 0), max(me - ms, 0)))
                        .font(.footnote.bold())
                }
                Text(String(format: "しきい値は暫定（動き出し ≥ %.1f m/s、停止 < %.1f m/s、連続 %d 点）。T_move が決まるまでの目安で、距離は速度の積算です。",
                            gps.startSpeed, gps.stopSpeed, gps.consecutive))
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func stat(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            Text(value).font(.subheadline.bold().monospacedDigit())
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: 警告

    private var alertsCard: some View {
        Card("警告・お知らせ") {
            ForEach(Array(session.alerts.reversed())) { a in
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: icon(a.level)).foregroundStyle(color(a.level))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(a.title).font(.subheadline.bold())
                        Text(a.detail).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func icon(_ l: AppAlert.Level) -> String {
        switch l {
        case .info:    return "info.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .error:   return "xmark.octagon.fill"
        }
    }

    private func color(_ l: AppAlert.Level) -> Color {
        switch l {
        case .info:    return .blue
        case .warning: return .orange
        case .error:   return .red
        }
    }

    // MARK: 結果（ロガーの判定）

    private var resultCard: some View {
        Card("ロガーの判定結果") {
            if let r = session.result {
                row("判定", levelLabel(r.level), levelOK(r))
                if let s = r.sev {
                    row("重度の連続区間", tierText(s), s.reached ? false : true)
                }
                if let m = r.med {
                    row("中度の連続区間", tierText(m), nil)
                }
                if let e = r.evaluatedSegments, let t = r.totalSegments {
                    row("判定した区間", "\(e) / \(t)（5秒ごと）", e > 0 ? true : false)
                }
                row("判定信号", r.signal.isEmpty ? "—" : r.signal, nil)
                row("走行時間（ロガー）", r.durationSeconds.map { String(format: "%.0f s", $0) } ?? "—", nil)
                if let inj = r.inject {
                    Text("疑似判定（INJECT=\(inj)）が有効でした。実験データには使わないでください。")
                        .font(.footnote).foregroundStyle(.orange)
                }
            } else if session.verdict.hasPrefix("ERROR:") {
                Text(verdictText(session.verdict)).font(.footnote).foregroundStyle(.red)
            } else {
                Text("判定結果を受け取れていません。SD の results.csv で確認してください。")
                    .font(.footnote).foregroundStyle(.orange)
            }
            if let a = session.startAck {
                Divider()
                row("取り付け角度", a.tiltDegrees.map { String(format: "%.0f°", $0) } ?? "欠測",
                    a.tiltDegrees.map { $0 <= 15 })
                row("SD記録", a.sdMode.isEmpty ? "—" : a.sdMode, a.sdMode == "FULL")
                row("判定信号の向き", a.signal.isEmpty ? "—" : a.signal, a.signal.contains("(start)"))
            }
            Text("加速度の生データは、ロガーの SD（/runs/\(session.activeRunId).csv）にあります。")
                .font(.caption).foregroundStyle(.secondary)
        }
    }

    /// 正常 = ○、重度 = ×、それ以外（中度など）= 印なし
    private func levelOK(_ r: ResultLine) -> Bool? {
        if r.level == "NORMAL" { return true }
        if r.isSevere { return false }
        return nil
    }

    private func tierText(_ t: TierBrief) -> String {
        let score = t.score.map { String(format: "  %.1f dB", $0) } ?? ""
        return "\(t.maxConsecutive) / 必要 \(t.required)\(score)"
    }

    private func row(_ title: String, _ value: String, _ ok: Bool?) -> some View {
        HStack {
            Text(title).font(.footnote)
            Spacer()
            Text(value).font(.footnote.monospacedDigit())
            if let ok {
                Image(systemName: ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .foregroundStyle(ok ? .green : .red)
            }
        }
    }

    // MARK: 条件の確認

    private var conditionsCard: some View {
        Card("この走行の条件（変更は条件タブ）") {
            Text(conditionSummary(store.current)).font(.footnote)
            if let k = store.current.firstMissingKey {
                Text("未入力: \(ConditionKeys.find(k)?.label ?? k)").font(.footnote).foregroundStyle(.orange)
            }
        }
    }
}