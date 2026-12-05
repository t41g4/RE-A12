// HistoryView.swift
// 走行の履歴。前回と同じ条件をワンタップで呼び出す。iPhone 側の CSV を共有する。

import SwiftUI

struct HistoryView: View {
    @EnvironmentObject var store: AppStore
    @Binding var selectedTab: Int

    var body: some View {
        NavigationStack {
            List {
                if store.history.isEmpty {
                    Text("まだ走行記録がありません").foregroundStyle(.secondary)
                }
                ForEach(store.history) { r in
                    NavigationLink {
                        RunDetailView(record: r, selectedTab: $selectedTab)
                    } label: {
                        row(r)
                    }
                }
                .onDelete { store.deleteRecords(at: $0) }
            }
            .navigationTitle("履歴")
            .toolbar { EditButton() }
        }
    }

    private func row(_ r: RunRecord) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: verdictIcon(r.verdict)).foregroundStyle(verdictColor(r.verdict))
            VStack(alignment: .leading, spacing: 2) {
                Text(r.runId).font(.subheadline.bold().monospaced())
                Text(conditionSummary(r.conditions)).font(.caption)
                Text(r.date.formatted(date: .abbreviated, time: .shortened))
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
    }
}

func verdictIcon(_ verdict: String) -> String {
    if verdict == "ACCEPT" { return "checkmark.circle.fill" }
    if verdict == "NO_RESULT" { return "questionmark.circle.fill" }
    return "xmark.circle.fill"
}

func verdictColor(_ verdict: String) -> Color {
    if verdict == "ACCEPT" { return .green }
    if verdict == "NO_RESULT" { return .orange }
    return .red
}

struct RunDetailView: View {
    @EnvironmentObject var store: AppStore
    let record: RunRecord
    @Binding var selectedTab: Int

    var body: some View {
        List {
            Section("判定") {
                Label(record.verdict, systemImage: verdictIcon(record.verdict))
                    .foregroundStyle(verdictColor(record.verdict))
                if record.verdict.hasPrefix("REJECT:") {
                    let info = RejectCodes.info(String(record.verdict.dropFirst("REJECT:".count)))
                    Text(info.title).font(.footnote)
                    Text(info.advice).font(.footnote).foregroundStyle(.secondary)
                }
                if !record.summaryRaw.isEmpty {
                    Text(record.summaryRaw).font(.caption2.monospaced())
                }
                if record.runIdDuplicate {
                    Text("run_id が重複したため番号が付きました（要求: \(record.requestedRunId)）")
                        .font(.footnote).foregroundStyle(.orange)
                }
            }

            Section("条件") {
                ForEach(ConditionKeys.all) { def in
                    if record.conditions.normalized(def.key) != nil {
                        HStack {
                            Text(def.label)
                            Spacer()
                            Text(displayValue(record.conditions, def.key)).foregroundStyle(.secondary)
                        }
                    }
                }
                if !record.conditions.memo.isEmpty {
                    Text(record.conditions.memo).font(.footnote)
                }
            }

            Section("マーカーと GPS") {
                if record.markers.isEmpty {
                    Text("マーカーなし").foregroundStyle(.secondary)
                }
                ForEach(Array(record.markers.enumerated()), id: \.element.id) { i, m in
                    Text(String(format: "%d. %@  t = %.2f s（≈ サンプル %d）", i + 1, m.kind.label, m.t, m.approxSampleIndex))
                        .font(.footnote.monospacedDigit())
                }
                if let ms = record.gpsMoveStartT {
                    Text(String(format: "GPS 動き出し: t = %.1f s", ms)).font(.footnote)
                }
                if let me = record.gpsMoveEndT {
                    Text(String(format: "GPS 停止: t = %.1f s", me)).font(.footnote)
                }
                Text(String(format: "GPS 積算距離: %.0f m　記録時間（iPhone）: %.1f s", record.gpsDistance, record.elapsed))
                    .font(.footnote)
            }

            Section("iPhone 側のファイル") {
                let files = RunExporter.files(in: record.folderName)
                ForEach(files, id: \.self) { url in
                    Text(url.lastPathComponent).font(.caption.monospaced())
                }
                if !files.isEmpty {
                    ShareLink(items: files) {
                        Label("CSV を共有（AirDrop・ファイルなど）", systemImage: "square.and.arrow.up")
                    }
                }
            }

            Section {
                Button {
                    store.current = record.conditions
                    selectedTab = 1
                } label: {
                    Label("この条件で次を走る", systemImage: "arrow.uturn.forward.circle")
                }
            } footer: {
                Text("通し番号・セッション内番号は、前回の値のままです。必要なら条件タブで直してください。")
            }
        }
        .navigationTitle(record.runId)
        .navigationBarTitleDisplayMode(.inline)
    }
}
