// LoggerProtocol.swift
// ロガー（ESP32 ファーム bike_maint）との通信仕様を、アプリ側に写したもの。
// Foundation だけを使う（画面・Bluetooth には依存しない）。
// ファームの定義（config.h / main.cpp）を変えたら、このファイルも必ず合わせて直すこと。
//
// ■ ファームとの通信（まとめ）
//   送る（CMD 特性に Write）
//     START[:<ラベル>]   走行開始。約1秒の静止（重力の向きの測定）のあと、記録を始めて返事を返す
//     STOP               走行終了。RESULT 行が返る（走行中でなければ返事なし）
//     LOG? / LOG:OFF / LOG:RESULT / LOG:FULL    SD 記録の確認・切り替え
//     LAST / HIST        直近／最大20件の判定結果を送り直す
//     CALIBRATE_MOUNT    取り付け基準の登録（静止時）
//   返事は CMD 特性の「通知」で届く（STATUS 特性ではない）
//     START,<ラベル>,sig=a_v(start),tilt=12,sd=FULL
//     RESULT,<ラベル>,<NORMAL|MEDIUM|SEVERE>,sev=2/3:1.2,med=0/2:-0.4,eval=9/10,sig=a_v,dur=55
//     ERR,already_running / ERR,imu_not_ready
//     LOG,FULL,sd=ok      MOUNT,ok,tilt=12.3      LAST,none      HIST,end,<件数>
//   STATUS 特性（Read / Notify）: 1行目が JSON、2行目が HMAC
//     {"v":"BIKE01","st":"NORMAL","latched":false,"rid":"...","pend":0,"boot":12,"up":345}
//   ※ 走行条件（空気圧など）を受け取る SET コマンドは無い。条件はアプリ（iPhone）にだけ保存する。

import Foundation

// MARK: - BLE の定義（ファームの config.h と一致させる）

enum LoggerBLE {
    static let deviceName = "ESP32_Vibration"
    static let serviceUUID = "12345678-1234-1234-1234-123456789abc"
    static let cmdUUID     = "abcdefab-1234-5678-1234-abcdefabcdef"   // Write / Read / Notify（返事はここへ通知される）
    static let statusUUID  = "abcdefab-1234-5678-1234-abcdefabce00"   // Read / Notify（"<json>\n<hmac>"）

    /// ファームの core::kFsHz
    static let nominalHz = 128.0
    /// ファームは 64 byte 以上のコマンドを切り詰める（START: の6文字を含めて 63 byte まで）
    static let maxCommandBytes = 63
}

// MARK: - 走行条件のキー（iPhone 内の記録用。ロガーには送らない）

enum ConditionValueType {
    case token                       // 英数字と _ - .
    case integer(ClosedRange<Int>)
    case decimal1(ClosedRange<Int>)  // 小数1桁まで
    case choice([String])
}

struct ConditionKey: Identifiable {
    let key: String        // 内部キー
    let metaName: String   // CSV での列名
    let label: String      // 画面の表示名
    let type: ConditionValueType
    var id: String { key }
}

enum ConditionKeys {
    static let all: [ConditionKey] = [
        ConditionKey(key: "MOTION", metaName: "motion_state",       label: "走行区分",       type: .choice(["RIDE", "PUSH", "STILL"])),
        ConditionKey(key: "ORDER",  metaName: "run_order",          label: "通し番号",       type: .integer(1...999)),
        ConditionKey(key: "SESS",   metaName: "session_id",         label: "タイトル",       type: .token),
        ConditionKey(key: "SORD",   metaName: "session_order",      label: "セッション内番号", type: .integer(1...99)),
        ConditionKey(key: "VEH",    metaName: "vehicle_id",         label: "車両ID",         type: .token),
        ConditionKey(key: "RIDER",  metaName: "rider_id",           label: "乗り手ID",       type: .token),
        ConditionKey(key: "TIRE",   metaName: "tire_id",            label: "タイヤID",       type: .token),
        ConditionKey(key: "TRUN",   metaName: "tire_run_count",     label: "タイヤ使用回数",  type: .integer(0...999)),
        ConditionKey(key: "TCOND",  metaName: "tire_condition",     label: "タイヤの状態",    type: .choice(["OK", "WORN", "DMG"])),
        ConditionKey(key: "STATE",  metaName: "tire_state_code",    label: "空気圧の区分",    type: .choice(["N", "L", "M", "S"])),
        ConditionKey(key: "PRESS",  metaName: "pressure_kpa",       label: "空気圧(kPa)",    type: .integer(0...700)),
        ConditionKey(key: "SURF",   metaName: "surface_type",       label: "路面",           type: .choice(["FLAT", "STEP", "BLOCK"])),
        ConditionKey(key: "POS",    metaName: "sensor_position",    label: "センサー位置",    type: .choice(["SADDLE", "FRAME"])),
        ConditionKey(key: "MOUNT",  metaName: "mount_reference_id", label: "取付基準ID",     type: .token),
        ConditionKey(key: "AXIS",   metaName: "axis",               label: "鉛直に近い軸",    type: .choice(["X", "Y", "Z"])),
        ConditionKey(key: "DIST",   metaName: "distance_m",         label: "距離(m)",        type: .decimal1(0...999)),
        ConditionKey(key: "WEIGHT", metaName: "rider_weight_kg",    label: "体重(kg)",       type: .decimal1(20...200)),
        ConditionKey(key: "TEMP",   metaName: "temperature",        label: "気温(℃)",        type: .decimal1(-20...50)),
        ConditionKey(key: "WX",     metaName: "weather",            label: "天候",           type: .choice(["SUNNY", "CLOUDY", "RAIN"])),
        ConditionKey(key: "NOTE",   metaName: "notes",              label: "備考(英数字)",    type: .token),
    ]

    static func find(_ key: String) -> ConditionKey? {
        all.first { $0.key == key }
    }

    /// 選択肢の日本語表示
    static func displayName(key: String, value: String) -> String {
        switch (key, value) {
        case ("MOTION", "RIDE"):  return "走行"
        case ("MOTION", "PUSH"):  return "押し歩き"
        case ("MOTION", "STILL"): return "静止"
        case ("STATE", "N"):      return "正常 N"
        case ("STATE", "L"):      return "軽度 L"
        case ("STATE", "M"):      return "中度 M"
        case ("STATE", "S"):      return "重度 S"
        case ("SURF", "FLAT"):    return "平坦"
        case ("SURF", "STEP"):    return "段差"
        case ("SURF", "BLOCK"):   return "ブロック"
        case ("TCOND", "OK"):     return "良好"
        case ("TCOND", "WORN"):   return "摩耗"
        case ("TCOND", "DMG"):    return "損傷"
        case ("POS", "SADDLE"):   return "サドル下"
        case ("POS", "FRAME"):    return "フレーム内"
        case ("WX", "SUNNY"):     return "晴れ"
        case ("WX", "CLOUDY"):    return "曇り"
        case ("WX", "RAIN"):      return "雨"
        default:                  return value
        }
    }
}

// MARK: - 値の検査と正規化（CSV を壊さないための規則）

enum ConditionRules {
    /// 値の最大文字数
    static let maxLength = 10

    private static func isDigit(_ s: Unicode.Scalar) -> Bool { s.value >= 48 && s.value <= 57 }
    private static func isAlpha(_ s: Unicode.Scalar) -> Bool {
        (s.value >= 65 && s.value <= 90) || (s.value >= 97 && s.value <= 122)
    }
    private static func isTokenChar(_ s: Unicode.Scalar) -> Bool {
        isDigit(s) || isAlpha(s) || s == "_" || s == "-" || s == "."
    }

    /// 正しければ正規化済みの値を返す。不正なら nil。
    /// 例: PRESS "050" → "50"、SURF "flat" → "FLAT"
    static func normalize(_ def: ConditionKey, _ input: String) -> String? {
        let v = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let scalars = Array(v.unicodeScalars)
        // 全角・日本語・カンマ・空白は CSV を壊すので拒否
        guard !scalars.isEmpty, scalars.count <= maxLength, scalars.allSatisfy({ $0.isASCII }) else { return nil }

        switch def.type {
        case .token:
            return scalars.allSatisfy(isTokenChar) ? v : nil

        case .choice(let options):
            guard scalars.allSatisfy(isAlpha) else { return nil }
            let up = v.uppercased()
            return options.contains(up) ? up : nil

        case .integer(let range):
            guard scalars.count <= 5, scalars.allSatisfy(isDigit), let x = Int(v), range.contains(x) else { return nil }
            return String(x)

        case .decimal1(let range):
            var body = Substring(v)
            var negative = false
            if body.first == "-" {
                guard range.lowerBound < 0 else { return nil }
                negative = true
                body = body.dropFirst()
            }
            let parts = body.split(separator: ".", omittingEmptySubsequences: false)
            guard parts.count == 1 || parts.count == 2 else { return nil }
            let intPart = parts[0]
            guard (1...4).contains(intPart.count), intPart.unicodeScalars.allSatisfy(isDigit),
                  let ip = Int(intPart) else { return nil }
            var frac: Int? = nil
            if parts.count == 2 {
                guard parts[1].count == 1, parts[1].unicodeScalars.allSatisfy(isDigit),
                      let f = Int(parts[1]) else { return nil }
                frac = f
            }
            var tenths = ip * 10 + (frac ?? 0)
            if negative { tenths = -tenths }
            guard tenths >= range.lowerBound * 10, tenths <= range.upperBound * 10 else { return nil }
            let a = abs(tenths)
            let sign = tenths < 0 ? "-" : ""          // "-0" は "0" になる
            if frac == nil { return "\(sign)\(a / 10)" }
            return "\(sign)\(a / 10).\(a % 10)"
        }
    }

    /// 入力欄の下に出す「使える値」の説明
    static func hint(_ def: ConditionKey) -> String {
        switch def.type {
        case .token:
            return "英数字と _ - . のみ、10文字以内（日本語は使えません）"
        case .integer(let r):
            return "整数 \(r.lowerBound)〜\(r.upperBound)"
        case .decimal1(let r):
            return "数値 \(r.lowerBound)〜\(r.upperBound)（小数1桁まで）"
        case .choice(let o):
            return "選択肢: " + o.joined(separator: " / ")
        }
    }

    /// run_id（ロガーの走行ラベル）は英数字と _ - のみ、1〜20 文字。
    /// ロガーは SD 使用時に 35 文字まで扱える（重複時の連番ぶんを含む）が、余裕をみて 20 文字にしている。
    static func isValidRunId(_ id: String) -> Bool {
        let s = Array(id.unicodeScalars)
        guard (1...20).contains(s.count) else { return false }
        return s.allSatisfy { isDigit($0) || isAlpha($0) || $0 == "_" || $0 == "-" }
    }
}

// MARK: - ラベル整合（空気圧と区分の目安。軽度・中度は暫定値）

enum LabelCheck: Equatable {
    case notApplicable, ok, check
}

enum LabelRanges {
    static let ranges: [(state: String, range: ClosedRange<Int>)] = [
        ("N", 300...400),
        ("L", 200...250),
        ("M", 100...150),
        ("S", 0...50),
    ]

    /// 空気圧から区分を1つに決められるときだけ返す（範囲の隙間・範囲外は nil）
    static func suggestedState(forPressure p: Int) -> String? {
        ranges.first { $0.range.contains(p) }?.state
    }
}

// MARK: - 走行条件（iPhone 内にだけ保存する）

struct RunConditions: Codable, Equatable {
    var values: [String: String] = [:]
    /// 日本語メモ。端末内の記録にだけ残す
    var memo: String = ""

    /// 初期値: 走行(RIDE)・距離200 m（仕様の決定事項）
    static func defaults() -> RunConditions {
        var c = RunConditions()
        c.values["MOTION"] = "RIDE"
        c.values["DIST"] = "200"
        return c
    }

    func value(_ key: String) -> String { values[key] ?? "" }

    mutating func set(_ key: String, _ newValue: String) {
        let t = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { values.removeValue(forKey: key) } else { values[key] = t }
    }

    /// 入力済みで、かつ正しい値のときだけ正規化済みの値を返す
    func normalized(_ key: String) -> String? {
        guard let def = ConditionKeys.find(key), !value(key).isEmpty else { return nil }
        return ConditionRules.normalize(def, value(key))
    }

    /// 走行区分が RIDE（または未指定）か
    var isRide: Bool {
        let m = value("MOTION")
        return m.isEmpty || m.uppercased() == "RIDE"
    }

    /// 貸出に必要な項目（アプリ側の運用ルール。ロガーは条件を要求しない）。
    /// 実運用で条件入力をやめるときは、ここを [] にすれば貸出できる。
    var requiredKeys: [String] { isRide ? ["PRESS", "SURF", "STATE"] : [] }

    /// 最初に足りない（または不正な）必須項目
    var firstMissingKey: String? {
        requiredKeys.first { normalized($0) == nil }
    }

    /// 入力済みなのに使えない値の一覧（キー → 説明）
    var errors: [String: String] {
        var out: [String: String] = [:]
        for def in ConditionKeys.all {
            let v = value(def.key)
            if !v.isEmpty, ConditionRules.normalize(def, v) == nil {
                out[def.key] = ConditionRules.hint(def)
            }
        }
        return out
    }

    var canStart: Bool { errors.isEmpty && firstMissingKey == nil }

    var labelCheck: LabelCheck {
        guard let state = normalized("STATE"), let pressText = normalized("PRESS"), let p = Int(pressText) else {
            return .notApplicable
        }
        guard let r = LabelRanges.ranges.first(where: { $0.state == state }) else { return .notApplicable }
        return r.range.contains(p) ? .ok : .check
    }

    /// 解析（Python）の runs.csv の tire_state。N/L/M/S → NORMAL/LIGHT/MEDIUM/SEVERE、静止 → STATIC、押し歩き → PUSH
    var analysisState: String {
        let m = value("MOTION").uppercased()
        if m == "STILL" { return "STATIC" }
        if m == "PUSH" { return "PUSH" }
        switch normalized("STATE") {
        case "N"?: return "NORMAL"
        case "L"?: return "LIGHT"
        case "M"?: return "MEDIUM"
        case "S"?: return "SEVERE"
        default:   return ""
        }
    }
}

// MARK: - ロガーからの返事（CMD 特性の通知）

/// START の返事: START,<ラベル>,sig=a_v(start),tilt=12,sd=FULL[,INJECT=SEVERE]
struct StartAck: Equatable {
    var raw: String
    /// 実際に使われたラベル（SD に同名があると _2 などが付く）
    var label: String
    /// 例 "a_v(start)" / "a_v(start_moving)" / "a_v(mount_ref)" / "az(az)"
    var signal: String
    /// 開始時の傾き（度）。測れなかったときは nil
    var tiltDegrees: Double?
    /// SD 記録のモード（OFF / RESULT / FULL）
    var sdMode: String
    /// 試験用の疑似重度（INJECT）が有効なとき、その段階名
    var inject: String?

    static func parse(_ p: [String], raw: String) -> StartAck? {
        guard p.count >= 2, p[0] == "START" else { return nil }
        var a = StartAck(raw: raw, label: p[1], signal: "", tiltDegrees: nil, sdMode: "", inject: nil)
        for tk in p.dropFirst(2) {
            if tk.hasPrefix("sig=") {
                a.signal = String(tk.dropFirst(4))
            } else if tk.hasPrefix("tilt=") {
                if let v = Double(tk.dropFirst(5)), v >= 0 { a.tiltDegrees = v }
            } else if tk.hasPrefix("sd=") {
                a.sdMode = String(tk.dropFirst(3))
            } else if tk.hasPrefix("INJECT=") {
                a.inject = String(tk.dropFirst(7))
            }
        }
        return a
    }
}

/// 段階（重度・中度）ごとの要約: "2/3:1.2" = 最大連続2区間 / 必要3区間 : スコア1.2 dB。"-" は段階なし
struct TierBrief: Equatable {
    var maxConsecutive: Int
    var required: Int
    var score: Double?

    var reached: Bool { maxConsecutive >= required }

    static func parse(_ s: String) -> TierBrief? {
        if s == "-" || s.isEmpty { return nil }
        let a = s.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
        guard let ratioPart = a.first else { return nil }
        let ratio = ratioPart.split(separator: "/")
        guard ratio.count == 2, let m = Int(ratio[0]), let k = Int(ratio[1]) else { return nil }
        var score: Double? = nil
        if a.count == 2, let v = Double(a[1]), v.isFinite { score = v }
        return TierBrief(maxConsecutive: m, required: k, score: score)
    }
}

/// STOP の返事（LAST / HIST でも返る）:
/// RESULT,<ラベル>,<NORMAL|MEDIUM|SEVERE>,sev=2/3:1.2,med=0/2:-0.4,eval=9/10,sig=a_v,dur=55[,INJECT=SEVERE]
struct ResultLine: Equatable {
    var raw: String
    var runId: String
    /// 判定の段階名（NORMAL / MEDIUM / SEVERE。段階名は判定プロファイルで変わりうる）
    var level: String
    var sev: TierBrief?
    var med: TierBrief?
    var evaluatedSegments: Int?
    var totalSegments: Int?
    var signal: String
    var durationSeconds: Double?
    var inject: String?

    var isSevere: Bool { level == "SEVERE" }

    static func parse(_ text: String) -> ResultLine? {
        let p = text.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        guard p.count >= 3, p[0] == "RESULT" else { return nil }
        var r = ResultLine(raw: text, runId: p[1], level: p[2], sev: nil, med: nil,
                           evaluatedSegments: nil, totalSegments: nil, signal: "",
                           durationSeconds: nil, inject: nil)
        for tk in p.dropFirst(3) {
            if tk.hasPrefix("sev=") {
                r.sev = TierBrief.parse(String(tk.dropFirst(4)))
            } else if tk.hasPrefix("med=") {
                r.med = TierBrief.parse(String(tk.dropFirst(4)))
            } else if tk.hasPrefix("eval=") {
                let v = tk.dropFirst(5).split(separator: "/")
                if v.count == 2 { r.evaluatedSegments = Int(v[0]); r.totalSegments = Int(v[1]) }
            } else if tk.hasPrefix("sig=") {
                r.signal = String(tk.dropFirst(4))
            } else if tk.hasPrefix("dur=") {
                r.durationSeconds = Double(tk.dropFirst(4))
            } else if tk.hasPrefix("INJECT=") {
                r.inject = String(tk.dropFirst(7))
            }
        }
        return r
    }
}

/// LOG? の返事: LOG,FULL,sd=ok
struct LogInfo: Equatable {
    var mode: String        // OFF / RESULT / FULL
    var sdAvailable: Bool

    /// 生データまで SD に記録できる状態か
    var recordsRawData: Bool { mode == "FULL" && sdAvailable }
}

enum LoggerReply: Equatable {
    case started(StartAck)
    case result(ResultLine)
    case error(String)                    // ERR,<コード>
    case log(LogInfo)
    case mount(ok: Bool, detail: String)
    case lastNone                         // LAST,none（履歴なし）
    case histEnd(Int)
    case unknown(String)

    static func parse(_ raw: String) -> LoggerReply {
        var trim = CharacterSet.whitespacesAndNewlines
        trim.insert(charactersIn: "\0")
        let s = raw.trimmingCharacters(in: trim)
        let p = s.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        guard let head = p.first else { return .unknown(s) }

        switch head {
        case "START":
            if let a = StartAck.parse(p, raw: s) { return .started(a) }
        case "RESULT":
            if let r = ResultLine.parse(s) { return .result(r) }
        case "ERR":
            return .error(p.count > 1 ? p[1] : "")
        case "LOG":
            if p.count >= 3 {
                return .log(LogInfo(mode: p[1], sdAvailable: p[2] == "sd=ok"))
            }
        case "MOUNT":
            if p.count >= 2 {
                return .mount(ok: p[1] == "ok", detail: p.dropFirst(2).joined(separator: ","))
            }
        case "LAST":
            return .lastNone
        case "HIST":
            if p.count >= 3, p[1] == "end" { return .histEnd(Int(p[2]) ?? 0) }
        default:
            break
        }
        return .unknown(s)
    }
}

// MARK: - STATUS 特性（"<json>\n<hmac>"）

struct DeviceStatus: Equatable {
    var vehicle = ""
    /// 端末の状態（NORMAL / FAULT_LATCHED / MAINTENANCE など。ファームの primaryStatus）
    var state = ""
    /// 重度でラッチ中か（保守担当者が解除するまで true のまま。電源を切っても残る）
    var latched = false
    var reportId = ""
    var pending = 0
    var bootCount = 0
    var uptimeSeconds = 0

    static func parse(_ raw: String) -> DeviceStatus? {
        var trim = CharacterSet.whitespacesAndNewlines
        trim.insert(charactersIn: "\0")
        let first = (raw.components(separatedBy: "\n").first ?? "").trimmingCharacters(in: trim)
        guard !first.isEmpty else { return nil }

        var s = DeviceStatus()
        if let data = first.data(using: .utf8),
           let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            s.vehicle       = o["v"] as? String ?? ""
            s.state         = o["st"] as? String ?? ""
            s.latched       = o["latched"] as? Bool ?? false
            s.reportId      = o["rid"] as? String ?? ""
            s.pending       = o["pend"] as? Int ?? 0
            s.bootCount     = o["boot"] as? Int ?? 0
            s.uptimeSeconds = o["up"] as? Int ?? 0
            return s
        }
        // 通信で JSON が途中で切れても latched だけは拾う
        let compact = first.replacingOccurrences(of: " ", with: "")
        guard compact.contains("\"latched\":") else { return nil }
        s.latched = compact.contains("\"latched\":true")
        return s
    }
}

// MARK: - 表示用の文言

/// 判定の段階名の日本語表示
func levelLabel(_ level: String) -> String {
    switch level {
    case "NORMAL": return "正常"
    case "MEDIUM": return "中度の疑い"
    case "SEVERE": return "重度パンクの疑い"
    default:       return level
    }
}

enum ErrorCodes {
    static func message(_ code: String) -> String {
        switch code {
        case "already_running": return "ロガーが既に記録中です。先に「返却」を送ってください（返事がなければ電源を入れ直してください）"
        case "imu_not_ready":   return "ロガーの加速度センサーが準備できていません。配線を確認し、電源を入れ直してください"
        default:                return "ロガーのエラー: \(code)"
        }
    }
}