// Store.swift
// 端末内の保存: プリセット・履歴・次の run_id 番号、走行ごとの CSV、解析用の runs.csv。
// ロガーの SD には書けない条件（空気圧・体重など）は、iPhone 側に残す。
//   走行ごと: Documents/Runs/<run_id>_<日時>/<run_id>_phone_{info,markers,gps}.csv
//   全走行:   Documents/runs.csv（解析 Python の runs.csv。1走行1行で追記）

import Foundation
import Combine
import SwiftUI   // Array.remove(atOffsets:) のため

// MARK: - モデル

enum MarkerKind: String, Codable {
    case startLine = "START_LINE"
    case endLine   = "END_LINE"
    case other     = "MARK"

    var label: String {
        switch self {
        case .startLine: return "始点通過"
        case .endLine:   return "終点通過"
        case .other:     return "マーク"
        }
    }
}

struct MarkerRecord: Codable, Identifiable {
    var id = UUID()
    var kind: MarkerKind
    /// 貸出の返事（START の返事）を受け取った時刻を 0 とした経過秒
    var t: Double
    /// t × 128 Hz から求めた目安のサンプル番号
    var approxSampleIndex: Int
    var gpsDistance: Double
    var gpsSpeed: Double
    var wall: Date
}

struct Preset: Codable, Identifiable {
    var id = UUID()
    var name: String
    var conditions: RunConditions
}

struct RunRecord: Codable, Identifiable {
    var id = UUID()
    var runId: String
    var requestedRunId: String
    var runIdDuplicate: Bool
    var date: Date
    var conditions: RunConditions
    /// ロガーの判定段階（NORMAL / MEDIUM / SEVERE など）、または ERROR:<コード> / NO_RESULT
    var verdict: String
    /// RESULT 行の全文
    var summaryRaw: String
    /// START の返事の全文（sig / tilt / sd が入っている）。古い履歴では nil
    var startReply: String?
    var loggingStart: Date?
    var elapsed: Double
    var markers: [MarkerRecord]
    var gpsMoveStartT: Double?
    var gpsMoveEndT: Double?
    var gpsDistance: Double
    var folderName: String
}

private struct Persisted: Codable {
    var current: RunConditions
    var presets: [Preset]
    var history: [RunRecord]
    var nextRunNumber: Int
    var autoIncrementOrder: Bool
}

// MARK: - 保存先

enum Paths {
    static var documents: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    }
    static var runsRoot: URL { documents.appendingPathComponent("Runs", isDirectory: true) }
    static func runFolder(_ name: String) -> URL { runsRoot.appendingPathComponent(name, isDirectory: true) }
    /// 解析用の走行一覧（全走行で1ファイル）
    static var runsCSV: URL { documents.appendingPathComponent("runs.csv") }
}

// MARK: - AppStore

final class AppStore: ObservableObject {
    @Published var current: RunConditions { didSet { save() } }
    @Published var presets: [Preset] { didSet { save() } }
    @Published var history: [RunRecord] { didSet { save() } }
    @Published var nextRunNumber: Int { didSet { save() } }
    @Published var autoIncrementOrder: Bool { didSet { save() } }

    private let fileURL: URL

    init() {
        let url = Paths.documents.appendingPathComponent("store.json")
        fileURL = url
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        if let data = try? Data(contentsOf: url),
           let p = try? decoder.decode(Persisted.self, from: data) {
            current = p.current
            presets = p.presets
            history = p.history
            nextRunNumber = p.nextRunNumber
            autoIncrementOrder = p.autoIncrementOrder
        } else {
            current = RunConditions.defaults()
            presets = []
            history = []
            nextRunNumber = 1
            autoIncrementOrder = true
        }
    }

    private func save() {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let p = Persisted(current: current, presets: presets, history: history,
                          nextRunNumber: nextRunNumber, autoIncrementOrder: autoIncrementOrder)
        if let data = try? encoder.encode(p) {
            try? data.write(to: fileURL, options: .atomic)
        }
    }

    // MARK: run_id の自動採番

    var autoRunId: String { String(format: "RUN_%05d", nextRunNumber) }

    /// 貸出が受け付けられたとき: 自動採番の形式（RUN_00012）なら次の番号へ進める
    func noteRunStarted(requestedRunId id: String) {
        guard id.hasPrefix("RUN_"), let n = Int(id.dropFirst(4)), id.count == 9 else { return }
        nextRunNumber = max(nextRunNumber, n + 1)
    }

    /// 貸出が受け付けられたとき: 通し番号・セッション内番号を +1（入力されている場合だけ）
    func advanceOrders() {
        guard autoIncrementOrder else { return }
        var c = current
        for (key, upper) in [("ORDER", 999), ("SORD", 99)] {
            if let v = Int(c.value(key)), v + 1 <= upper { c.set(key, String(v + 1)) }
        }
        current = c
    }

    // MARK: プリセット・履歴

    func savePreset(name: String) {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty else { return }
        presets.insert(Preset(name: n, conditions: current), at: 0)
    }

    func addRecord(_ r: RunRecord) { history.insert(r, at: 0) }

    /// 履歴と、その走行の iPhone 側ファイルを消す（runs.csv の行は残る。必要なら手で消す）
    func deleteRecords(at offsets: IndexSet) {
        for i in offsets {
            try? FileManager.default.removeItem(at: Paths.runFolder(history[i].folderName))
        }
        history.remove(atOffsets: offsets)
    }
}

// MARK: - CSV の書き出し

enum RunExporter {

    nonisolated private static func csvField(_ s: String) -> String {
        if s.contains(",") || s.contains("\"") || s.contains("\n") {
            return "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\""
        }
        return s
    }

    nonisolated private static func iso(_ d: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        f.timeZone = TimeZone.current
        return f.string(from: d)
    }

    /// 走行フォルダ名（run_id が重複しても上書きしないよう、日時を付ける）
    nonisolated static func makeFolderName(runId: String, date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyyMMdd-HHmmss"
        return "\(runId)_\(f.string(from: date))"
    }

    /// 3つの CSV を書き、runs.csv に1行追記する。書けた URL を返す。
    @discardableResult
    nonisolated static func write(record: RunRecord, gps: [GPSSample], gpsThresholds: (start: Double, stop: Double, count: Int),
                      alerts: [String]) -> [URL] {
        let dir = Paths.runFolder(record.folderName)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var written: [URL] = []

        // --- info ---
        var info = "key,value\n"
        func add(_ k: String, _ v: String) { info += "\(k),\(csvField(v))\n" }
        add("run_id", record.runId)
        add("run_id_requested", record.requestedRunId)
        add("run_id_dup", record.runIdDuplicate ? "true" : "false")
        add("verdict", record.verdict)
        add("logger_result_line", record.summaryRaw)
        add("logger_start_reply", record.startReply ?? "")
        add("logging_start_wall_time", record.loggingStart.map(iso) ?? "")
        add("phone_elapsed_s", String(format: "%.3f", record.elapsed))
        add("time_alignment_note",
            "t=0 is when the phone received the START reply (BLE delay not corrected); sample_index ~= t*128")
        for def in ConditionKeys.all {
            add(def.metaName, record.conditions.normalized(def.key) ?? "")
        }
        add("memo_phone_only", record.conditions.memo)
        add("gps_start_speed_mps", String(format: "%.2f", gpsThresholds.start))
        add("gps_stop_speed_mps", String(format: "%.2f", gpsThresholds.stop))
        add("gps_consecutive_samples", String(gpsThresholds.count))
        add("gps_move_start_t_s", record.gpsMoveStartT.map { String(format: "%.2f", $0) } ?? "")
        add("gps_move_end_t_s", record.gpsMoveEndT.map { String(format: "%.2f", $0) } ?? "")
        add("gps_total_distance_m", String(format: "%.1f", record.gpsDistance))
        add("alerts", alerts.joined(separator: " | "))
        let infoURL = dir.appendingPathComponent("\(record.runId)_phone_info.csv")
        if (try? info.write(to: infoURL, atomically: true, encoding: .utf8)) != nil { written.append(infoURL) }

        // --- markers ---
        var mk = "run_id,marker_index,kind,t_from_logging_s,approx_sample_index,wall_time,gps_distance_m,gps_speed_mps\n"
        for (i, m) in record.markers.enumerated() {
            mk += "\(record.runId),\(i + 1),\(m.kind.rawValue),\(String(format: "%.3f", m.t)),\(m.approxSampleIndex),"
            mk += "\(iso(m.wall)),\(String(format: "%.1f", m.gpsDistance)),\(String(format: "%.2f", m.gpsSpeed))\n"
        }
        let mkURL = dir.appendingPathComponent("\(record.runId)_phone_markers.csv")
        if (try? mk.write(to: mkURL, atomically: true, encoding: .utf8)) != nil { written.append(mkURL) }

        // --- gps ---
        var g = "run_id,t_from_logging_s,speed_mps,h_accuracy_m,cum_distance_m\n"
        if let start = record.loggingStart {
            for s in gps {
                g += "\(record.runId),\(String(format: "%.3f", s.date.timeIntervalSince(start))),"
                g += "\(String(format: "%.2f", s.speed)),\(String(format: "%.1f", s.accuracy)),"
                g += "\(String(format: "%.1f", s.cumulativeDistance))\n"
            }
        }
        let gURL = dir.appendingPathComponent("\(record.runId)_phone_gps.csv")
        if (try? g.write(to: gURL, atomically: true, encoding: .utf8)) != nil { written.append(gURL) }

        // --- runs.csv（全走行・追記） ---
        if let u = appendRunsRow(record: record) { written.append(u) }

        return written
    }

    // MARK: runs.csv（解析 Python の入力）

    /// 条件のうち、runs.csv に個別の列として出すもの（tire_state / surface_type / motion_state は別に出す）
    nonisolated private static var extraConditionKeys: [ConditionKey] {
        ConditionKeys.all.filter { !["MOTION", "STATE", "SURF"].contains($0.key) }
    }

    nonisolated private static func runsHeader() -> String {
        var cols = ["run_id", "file", "tire_state", "surface_type", "group", "device_level", "date", "motion_state"]
        cols += extraConditionKeys.map { $0.metaName }
        cols.append("memo")
        return cols.joined(separator: ",") + "\n"
    }

    /// 1走行を runs.csv に追記する。
    ///   file       : "raw/<run_id>.csv"（ロガーの SD の /runs/<run_id>.csv を PC の raw/ にコピーする前提）
    ///   tire_state : NORMAL / LIGHT / MEDIUM / SEVERE（静止は STATIC、押し歩きは PUSH）
    ///   group      : タイトル（session_id）があればそれ、無ければ run_id
    ///   device_level: ロガー自身の判定（NORMAL / MEDIUM / SEVERE）。解析の正解ラベルではない
    @discardableResult
    nonisolated static func appendRunsRow(record: RunRecord) -> URL? {
        let url = Paths.runsCSV
        let c = record.conditions
        let group = c.normalized("SESS") ?? record.runId

        var fields: [String] = [
            record.runId,
            "raw/\(record.runId).csv",
            c.analysisState,
            c.normalized("SURF") ?? "",
            group,
            record.verdict,
            iso(record.date),
            c.normalized("MOTION") ?? ""
        ]
        for def in extraConditionKeys { fields.append(c.normalized(def.key) ?? "") }
        fields.append(c.memo)
        let line = fields.map(csvField).joined(separator: ",") + "\n"

        let fm = FileManager.default
        if !fm.fileExists(atPath: url.path) {
            guard (try? runsHeader().write(to: url, atomically: true, encoding: .utf8)) != nil else { return nil }
        }
        guard let handle = try? FileHandle(forWritingTo: url) else { return nil }
        defer { try? handle.close() }
        _ = try? handle.seekToEnd()
        guard (try? handle.write(contentsOf: Data(line.utf8))) != nil else { return nil }
        return url
    }

    nonisolated static func files(in folderName: String) -> [URL] {
        let dir = Paths.runFolder(folderName)
        let items = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        return items.filter { $0.pathExtension == "csv" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }
}