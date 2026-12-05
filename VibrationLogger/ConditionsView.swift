// ConditionsView.swift
// 走行条件の入力。ここで入れた条件は iPhone にだけ保存する（ロガーの SD には送らない）。
// ロガーの SD に残るのは、走行名（run_id）と加速度などの測定データだけ。

import SwiftUI

struct ConditionsView: View {
    @EnvironmentObject var store: AppStore

    /// 空気圧から区分を自動で入れる（手で区分を選んだら止める）
    @State private var stateAuto = true
    @State private var showSavePreset = false
    @State private var presetName = ""

    private let mainKeys: Set<String> = ["MOTION", "SESS", "VEH", "SURF", "PRESS", "STATE", "DIST", "WEIGHT"]

    var body: some View {
        NavigationStack {
            Form {
                basicSection
                detailSection
                memoSection
                presetSection
                otherSection
            }
            .navigationTitle("走行条件")
            .alert("プリセットに保存", isPresented: $showSavePreset) {
                TextField("名前（日本語可）", text: $presetName)
                Button("保存") {
                    store.savePreset(name: presetName)
                    presetName = ""
                }
                Button("キャンセル", role: .cancel) { presetName = "" }
            } message: {
                Text("今の条件を、ワンタップで呼び出せるようにします")
            }
        }
    }

    // MARK: 基本

    private var basicSection: some View {
        Section {
            Picker("走行区分", selection: binding("MOTION")) {
                ForEach(["RIDE", "PUSH", "STILL"], id: \.self) { v in
                    Text(ConditionKeys.displayName(key: "MOTION", value: v)).tag(v)
                }
            }
            .pickerStyle(.segmented)

            textRow(key: "SESS", placeholder: "例 1107FLATS（任意）")
            Button {
                store.current.set("SESS", titleSuggestion())
            } label: {
                Label("日付・路面・区分からタイトルを自動入力", systemImage: "wand.and.stars")
                    .font(.footnote)
            }
            .buttonStyle(.borderless)
            textRow(key: "VEH", placeholder: "例 BIKE01")

            VStack(alignment: .leading, spacing: 4) {
                Text(title("SURF"))
                Picker("路面", selection: binding("SURF")) {
                    ForEach(["FLAT", "STEP", "BLOCK"], id: \.self) { v in
                        Text(ConditionKeys.displayName(key: "SURF", value: v)).tag(v)
                    }
                }
                .pickerStyle(.segmented)
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(title("PRESS"))
                    Spacer()
                    TextField("走行直前の実測値", text: pressBinding)
                        .multilineTextAlignment(.trailing)
                        .keyboardType(.numberPad)
                }
                errorText("PRESS")
            }

            VStack(alignment: .leading, spacing: 4) {
                Text(title("STATE"))
                Picker("空気圧の区分", selection: stateBinding) {
                    ForEach(["N", "L", "M", "S"], id: \.self) { v in
                        Text(ConditionKeys.displayName(key: "STATE", value: v)).tag(v)
                    }
                }
                .pickerStyle(.segmented)
                labelHint
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(title("DIST"))
                    Spacer()
                    TextField("200", text: binding("DIST"))
                        .multilineTextAlignment(.trailing)
                        .keyboardType(.decimalPad)
                }
                errorText("DIST")
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(title("WEIGHT"))
                    Spacer()
                    TextField("例 65.0", text: binding("WEIGHT"))
                        .multilineTextAlignment(.trailing)
                        .keyboardType(.decimalPad)
                }
                errorText("WEIGHT")
            }
        } header: {
            Text("基本（* は走行区分「走行」で必須）")
        } footer: {
            Text("ここで入れた条件は iPhone の記録（履歴・CSV）にだけ残り、ロガーの SD には送りません。"
                 + "SD に残るのは走行名（run_id）と測定データです。"
                 + "目安の範囲: 正常300–400 / 軽度200–250 / 中度100–150 / 重度0–50 kPa（軽度・中度は暫定値）。")
        }
    }

    // MARK: 詳細

    private var detailSection: some View {
        Section {
            DisclosureGroup("詳細（任意）") {
                ForEach(ConditionKeys.all.filter { !mainKeys.contains($0.key) }) { def in
                    detailRow(def)
                }
            }
        } footer: {
            Text("センサー位置・取付基準ID・鉛直に近い軸は、取り付けの向きとラベルの交絡を防ぐため入力をおすすめします。")
        }
    }

    @ViewBuilder
    private func detailRow(_ def: ConditionKey) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            switch def.type {
            case .choice(let options):
                Picker(def.label, selection: binding(def.key)) {
                    Text("未設定").tag("")
                    ForEach(options, id: \.self) { v in
                        Text(ConditionKeys.displayName(key: def.key, value: v)).tag(v)
                    }
                }
            default:
                HStack {
                    Text(def.label)
                    Spacer()
                    TextField("未設定", text: binding(def.key))
                        .multilineTextAlignment(.trailing)
                        .keyboardType(keyboard(def))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
            }
            errorText(def.key)
        }
    }

    // MARK: メモ・プリセット・その他

    private var memoSection: some View {
        Section {
            TextField("日本語メモ（ロガーには送りません）", text: memoBinding, axis: .vertical)
                .lineLimit(1...4)
        } header: {
            Text("メモ（この端末だけ）")
        }
    }

    private var presetSection: some View {
        Section("プリセット") {
            Button {
                showSavePreset = true
            } label: {
                Label("今の条件をプリセットに保存", systemImage: "plus.circle")
            }
            ForEach(store.presets) { p in
                Button {
                    store.current = p.conditions
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(p.name).foregroundStyle(.primary)
                        Text(conditionSummary(p.conditions)).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            .onDelete { store.presets.remove(atOffsets: $0) }
        }
    }

    private var otherSection: some View {
        Section {
            Toggle("貸出のたびに 通し番号・セッション内番号を +1", isOn: $store.autoIncrementOrder)
            Stepper("次の run_id: \(store.autoRunId)", value: $store.nextRunNumber, in: 1...99999)
            Button("条件をすべて消去（初期値に戻す）", role: .destructive) {
                store.current = RunConditions.defaults()
                stateAuto = true
            }
        } footer: {
            Text("run_id はロガーの SD のファイル名になります（同名があると _2 などが付きます）。")
        }
    }

    /// 「月日 + 路面 + 区分」（例 1107FLATS）。10文字以内に収まる（BLOCK でも 4+5+1）
    private func titleSuggestion() -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "MMdd"
        let surf = store.current.normalized("SURF") ?? ""
        let state = store.current.normalized("STATE") ?? ""
        return f.string(from: Date()) + surf + state
    }

    // MARK: 部品

    private func title(_ key: String) -> String {
        let label = ConditionKeys.find(key)?.label ?? key
        return store.current.requiredKeys.contains(key) ? label + " *" : label
    }

    private func textRow(key: String, placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title(key))
                Spacer()
                TextField(placeholder, text: binding(key))
                    .multilineTextAlignment(.trailing)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.asciiCapable)
            }
            errorText(key)
        }
    }

    @ViewBuilder
    private func errorText(_ key: String) -> some View {
        if let err = store.current.errors[key] {
            Text(err).font(.caption).foregroundStyle(.red)
        }
    }

    @ViewBuilder
    private var labelHint: some View {
        switch store.current.labelCheck {
        case .ok:
            Label("空気圧と区分は目安の範囲内", systemImage: "checkmark.circle")
                .font(.caption).foregroundStyle(.green)
        case .check:
            Label("空気圧と区分が目安の範囲外です。入力ミスでないか確認してください（貸出はできます）",
                  systemImage: "exclamationmark.triangle")
                .font(.caption).foregroundStyle(.orange)
        case .notApplicable:
            EmptyView()
        }
    }

    private func keyboard(_ def: ConditionKey) -> UIKeyboardType {
        switch def.type {
        case .integer:            return .numberPad
        case .decimal1(let r):    return r.lowerBound < 0 ? .numbersAndPunctuation : .decimalPad
        default:                  return .asciiCapable
        }
    }

    // MARK: Binding

    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { store.current.value(key) },
                set: { store.current.set(key, $0) })
    }

    private var pressBinding: Binding<String> {
        Binding(get: { store.current.value("PRESS") },
                set: { newValue in
                    store.current.set("PRESS", newValue)
                    if stateAuto,
                       let n = Int(newValue.trimmingCharacters(in: .whitespaces)),
                       let s = LabelRanges.suggestedState(forPressure: n) {
                        store.current.set("STATE", s)
                    }
                })
    }

    private var stateBinding: Binding<String> {
        Binding(get: { store.current.value("STATE") },
                set: { newValue in
                    stateAuto = false
                    store.current.set("STATE", newValue)
                })
    }

    private var memoBinding: Binding<String> {
        Binding(get: { store.current.memo },
                set: { store.current.memo = $0 })
    }
}