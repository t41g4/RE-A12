// RideViews.swift
// SA-09 貸出の準備中、SA-10 貸出前の確認、SA-11 利用中、SA-12 返却の処理中、SA-13 フォームでの返却、
// SA-14 返却完了・精算、SA-15 返却時の申告（資料38 4.9〜4.16）。
// SA-11〜SA-15 は HELLO CYCLING の画面をまだ確かめていないため、予約中のカードの形から推測した【仮】（資料38 1章 No.5）。

import SwiftUI
import MapKit
import CoreLocation

/// SA-09 貸出の準備中・SA-12 返却の処理中
struct ProgressScreen: View {
    enum Kind { case rental, ret }
    let kind: Kind
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore

    var body: some View {
        VStack(spacing: 20) {
            HStack { DemoBadge(); Spacer() }.padding(.horizontal, 20).padding(.top, 8)
            Spacer()
            ProgressView().scaleEffect(1.8).tint(Theme.ink)
            Text(kind == .rental ? session.progressTitle : "返却の処理中です")
                .font(.title2.weight(.bold)).foregroundStyle(Theme.ink)
            if kind == .rental {
                if !session.progressNote.isEmpty {
                    Text(session.progressNote).font(.subheadline).foregroundStyle(Theme.ink).multilineTextAlignment(.center)
                }
            } else {
                Text("そのままお待ちください（最長1分30秒）").font(.subheadline).foregroundStyle(Theme.ink)
                if let d = store.use?.resultDeadline {
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in
                        Text("残り \(Clock.remaining(d.timeIntervalSince(ctx.date)))")
                            .font(.title3.monospacedDigit()).foregroundStyle(Theme.gray)
                    }
                }
            }
            Label("アプリを閉じたり、ほかのアプリに切り替えたりしないでください", systemImage: "iphone")
                .font(.footnote).foregroundStyle(Theme.gray)
                .padding(.horizontal, 30)
                .multilineTextAlignment(.center)
            Spacer()
        }
        .padding(.horizontal, 20)
        .background(Color.white)
    }
}

/// SA-10 貸出前の確認（資料38 4.10）。答えずに進むこともできる（ADR-043 の14）
struct PrecheckView: View {
    @EnvironmentObject var session: AppSession

    var body: some View {
        let t = texts(session.precheckReason)
        VStack(spacing: 0) {
            HStack { DemoBadge(); Spacer() }.padding(.horizontal, 20).padding(.vertical, 10)
            ScrollView {
                VStack(spacing: 20) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 56)).foregroundStyle(Theme.alert)
                        .padding(.top, 20)
                    Text(t.title)
                        .font(.title2.weight(.bold)).foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.center)
                    Text(t.body)
                        .font(.body).foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.leading)
                    tireHint
                }
                .padding(24)
            }
            VStack(spacing: 12) {
                Button("問題なさそう") { session.answerPrecheck(.ok) }
                    .buttonStyle(PrimaryButtonStyle())
                Button {
                    session.answerPrecheck(.puncture)
                } label: {
                    Text("パンクしている")
                        .font(.title3.weight(.bold)).foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 58)
                        .background(Capsule().fill(Theme.alert))
                }
                Button("確かめずに進む") { session.answerPrecheck(.none) }
                    .font(.footnote).foregroundStyle(Theme.gray)
                    .padding(.top, 4)
            }
            .padding(.horizontal, 24).padding(.bottom, 20)
        }
        .background(Color.white)
    }

    private var tireHint: some View {
        HStack(spacing: 14) {
            Image(systemName: "hand.point.down.fill").font(.title).foregroundStyle(Theme.checkBlue)
            Text("前輪と後輪のタイヤを親指で強く押してみてください。へこむ・ぐにゃっとする場合はパンクしています。")
                .font(.subheadline).foregroundStyle(Theme.ink)
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 10).fill(Theme.checkPale))
    }

    private func texts(_ reason: String?) -> (title: String, body: String) {
        switch reason {
        case "abnormal":
            return ("この車両はパンクしているかもしれません",
                    "前回のご利用のあとの自動チェックで、タイヤの異常の疑いが見つかりました。乗る前に前後のタイヤを強く押して、空気が抜けていないか確かめてください。")
        case "unreachable":
            return ("乗る前にタイヤを確かめてください",
                    "この車両の自動チェックの装置とつながりませんでした。乗る前に前後のタイヤを強く押して、空気が抜けていないか確かめてください。")
        default:
            return ("乗る前にタイヤを確かめてください",
                    "この車両は、前回のご利用のあとの自動チェックの結果が届いていません。乗る前に前後のタイヤを強く押して、空気が抜けていないか確かめてください。")
        }
    }
}

/// SA-11 利用中【仮】
struct RidingView: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    @State private var position: MapCameraPosition = .userLocation(fallback: .automatic)
    @State private var askReturn = false

    var body: some View {
        ZStack(alignment: .bottom) {
            StationMap(position: $position).ignoresSafeArea()
            VStack {
                HStack {
                    DemoBadge()
                    Spacer()
                }
                .padding(.horizontal, 16).padding(.top, 8)
                Spacer()
            }
            if let u = store.use, u.isActive {
                card(u)
            } else {
                ProgressView().padding(40).background(RoundedRectangle(cornerRadius: 16).fill(Color.white))
                    .padding(.bottom, 80)
            }
        }
        .alert("鍵を掛けて返却しますか？", isPresented: $askReturn) {
            Button("キャンセル", role: .cancel) {}
            Button("返却する") { session.startReturn() }
        } message: {
            Text("ステーションの中に自転車を止め、鍵を掛けてから返却してください。")
        }
    }

    private func card(_ u: Use) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Capsule().fill(Theme.line).frame(width: 44, height: 5).frame(maxWidth: .infinity)
            HStack(spacing: 14) {
                BikeIcon(size: 56)
                VStack(alignment: .leading, spacing: 6) {
                    Text("ご利用中")
                        .font(.headline).foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 5)
                        .background(RoundedRectangle(cornerRadius: 6).fill(Theme.navy))
                    Text(store.vehicle(u.vehicleId)?.name ?? u.vehicleId)
                        .font(.system(size: 30, weight: .bold)).foregroundStyle(Theme.ink)
                }
                Spacer()
                BatteryIcon()
            }
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                let sec = ctx.date.timeIntervalSince(u.startedAt)
                VStack(spacing: 6) {
                    HStack(alignment: .firstTextBaseline) {
                        Text("利用時間").font(.subheadline).foregroundStyle(Theme.gray)
                        Spacer()
                        Text(Clock.elapsed(sec)).font(.system(size: 40, weight: .bold).monospacedDigit())
                    }
                    HStack {
                        Text("料金の目安（デモ）").font(.subheadline).foregroundStyle(Theme.gray)
                        Spacer()
                        Text("¥\(Fare.yen(minutes: Int((sec / 60).rounded(.up))))").font(.title3.weight(.bold))
                    }
                }
                .foregroundStyle(Theme.ink)
            }
            Text("\(Clock.hm.string(from: u.startedAt)) から利用中です。ステーションに止めて鍵を掛けてから返却してください。")
                .font(.footnote).foregroundStyle(Theme.ink)
            Button("返却する") { askReturn = true }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(session.busy)
            Button("返却できないとき") { session.openFormReturn() }
                .font(.subheadline).foregroundStyle(Theme.link)
                .frame(maxWidth: .infinity)
        }
        .padding(20)
        .background(
            UnevenRoundedRectangle(topLeadingRadius: 26, topTrailingRadius: 26)
                .fill(Color.white)
                .shadow(color: .black.opacity(0.15), radius: 8, y: -2)
                .ignoresSafeArea(edges: .bottom)
        )
    }
}

/// SA-13 フォームでの返却【仮】（資料38 4.13）
struct FormReturnView: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    @State private var stationId = ""
    @State private var reasonKind = 0
    @State private var detail = ""

    private let reasons = ["位置情報がうまく取れない", "通信のエラー", "そのほか"]

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "返却できないとき") { session.closeFormReturn() }
            Form {
                Section {
                    Text("位置情報や通信のエラーで返却できないときは、このフォームで返却を頼めます。鍵を掛けてから送ってください。")
                        .font(.subheadline)
                }
                Section("返却したステーション") {
                    Picker("ステーション", selection: $stationId) {
                        Text("選んでください").tag("")
                        ForEach(store.stations.filter { !$0.dummy }) { s in Text(s.name).tag(s.id) }
                    }
                }
                Section("返却できない理由") {
                    Picker("理由", selection: $reasonKind) {
                        ForEach(reasons.indices, id: \.self) { i in Text(reasons[i]).tag(i) }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                    TextField("くわしく（200文字まで。なくてもよい）", text: $detail, axis: .vertical)
                        .lineLimit(3...6)
                        .onChange(of: detail) { _, new in
                            if new.count > 200 { detail = String(new.prefix(200)) }
                        }
                }
                Section {
                    Button("送る") {
                        let text = detail.isEmpty ? reasons[reasonKind] : "\(reasons[reasonKind])：\(detail)"
                        session.submitFormReturn(stationId: stationId, reason: text)
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(stationId.isEmpty || session.busy)
                    .listRowBackground(Color.clear)
                }
            }
        }
        .onAppear {
            if stationId.isEmpty, let loc = session.location.last {
                stationId = store.stations.filter { !$0.dummy }
                    .min { loc.distance(from: $0.location) < loc.distance(from: $1.location) }?.id ?? ""
            }
        }
    }
}

/// SA-14 返却完了・精算【仮】（資料38 4.14）と、その上の SA-15 返却時の申告
struct SettlementView: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore

    var body: some View {
        let u = store.use
        let minutes = u?.settlement?.minutes ?? 0
        let yen = u?.settlement?.yen ?? Fare.yen(minutes: minutes)
        VStack(spacing: 0) {
            HStack { DemoBadge(); Spacer() }.padding(.horizontal, 20).padding(.vertical, 10)
            ScrollView {
                VStack(spacing: 18) {
                    if let u { ReportCard(use: u) }
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 64)).foregroundStyle(Theme.yellow)
                        .padding(.top, 8)
                    Text("返却が完了しました").font(.title2.weight(.bold)).foregroundStyle(Theme.ink)
                    VStack(spacing: 0) {
                        row("車両", u.flatMap { store.vehicle($0.vehicleId)?.name } ?? u?.vehicleId ?? "—")
                        Divider()
                        row("利用時間", "\(minutes)分")
                        Divider()
                        row("利用料金（デモ）", "¥\(yen)")
                    }
                    .background(RoundedRectangle(cornerRadius: 12).fill(Color.white))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.line, lineWidth: 1.5))
                    Text("※デモのため請求はありません").font(.footnote).foregroundStyle(Theme.gray)
                    Text("ご利用ありがとうございました").font(.subheadline).foregroundStyle(Theme.ink)
                }
                .padding(20)
            }
            Button("閉じる") { session.closeSettlement() }
                .buttonStyle(PrimaryButtonStyle())
                .padding(20)
        }
        .background(Theme.paper)
    }

    private func row(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title).foregroundStyle(Theme.gray)
            Spacer()
            Text(value).font(.headline).foregroundStyle(Theme.ink)
        }
        .padding(16)
    }
}

/// SA-15 返却時の申告（資料38 4.16。問いは案B）。帯を開いたときを「操作を始めた」とする【仮】
struct ReportCard: View {
    @EnvironmentObject var session: AppSession
    let use: Use
    @State private var expanded = false

    var body: some View {
        if session.reportSent {
            Label("ご協力ありがとうございました", systemImage: "checkmark.seal.fill")
                .font(.headline).foregroundStyle(Theme.navy)
                .frame(maxWidth: .infinity, minHeight: 54)
                .background(RoundedRectangle(cornerRadius: 12).fill(Theme.checkPale))
        } else if use.report == "open" {
            VStack(alignment: .leading, spacing: 14) {
                Button {
                    if !expanded {
                        expanded = true
                        session.startReport()
                    }
                } label: {
                    HStack {
                        Image(systemName: "exclamationmark.bubble.fill").font(.title2)
                        Text("ご協力ください：乗り心地について1問").font(.headline)
                        Spacer()
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                    }
                    .foregroundStyle(.white)
                    .padding(16)
                    .background(RoundedRectangle(cornerRadius: 12).fill(Theme.alert))
                }
                if expanded {
                    Text("乗っていて、いつもと違う感じはありましたか？")   // 資料38 1章 No.9（案A。T61）
                        .font(.title3.weight(.bold)).foregroundStyle(Theme.ink)
                    HStack(spacing: 12) {
                        Button("あった") { session.answerReport(felt: true) }
                            .buttonStyle(PrimaryButtonStyle())
                        Button("なかった") { session.answerReport(felt: false) }
                            .buttonStyle(PrimaryButtonStyle())
                    }
                    .disabled(session.busy)
                }
                if let d = use.reportDeadline {
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in
                        Text("回答の受付：あと \(Clock.remaining(d.timeIntervalSince(ctx.date)))（答えなくても返却は済んでいます）")
                            .font(.footnote).foregroundStyle(Theme.gray)
                    }
                }
            }
            .padding(16)
            .background(RoundedRectangle(cornerRadius: 14).fill(Color.white))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Theme.alert, lineWidth: 2))
        } else if use.report == "no_answer" {
            Text("回答の受付時間が過ぎました").font(.footnote).foregroundStyle(Theme.gray)
        }
    }
}
