// RideViews.swift
// SA-09 貸出の準備中、SA-10 貸出前の確認、SA-11 利用中、SA-12 返却の処理中、SA-13 フォームでの返却、
// SA-14 返却完了・精算、SA-15 返却時の申告（資料38 4.9〜4.16）。
// SA-11〜SA-15 は HELLO CYCLING の画面をまだ確かめていないため、予約中のカードの形から推測した【仮】（資料38 1章 No.5）。

import SwiftUI
import UIKit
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
                Text("そのままお待ちください（最長30秒）").font(.subheadline).foregroundStyle(Theme.ink)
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

/// SA-11 利用中・SA-12 返却の処理中（資料38 4.11・4.12）。
/// HELLO CYCLING の利用中の画面と同じ形：地図の上に SOS（見た目だけ）と右のボタン、下に利用中のカード（12/18 に画面を確かめた）
struct RidingView: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    @State private var position: MapCameraPosition = .userLocation(fallback: .automatic)
    @State private var askReturn = false

    private var returning: Bool { session.stage == .returnProgress }

    var body: some View {
        ZStack {
            StationMap(position: $position) { st in session.selectedStation = st }
                .ignoresSafeArea()
            VStack(spacing: 0) {
                MapTopControls(position: $position, showSOS: true)
                Spacer()
                if let u = store.use {
                    card(u)
                } else {
                    ProgressView().padding(40)
                        .background(RoundedRectangle(cornerRadius: 16).fill(Color.white))
                        .padding(.bottom, 80)
                }
            }
            if returning { returningOverlay }
        }
        .stationSheet()
        .sheet(isPresented: $session.showMenu) { MenuSheet() }
        .alert("車両を返却しますか？", isPresented: $askReturn) {
            Button("キャンセル", role: .cancel) {}
            Button("OK") { session.startReturn() }
        } message: {
            Text("ステーションに止めて鍵を掛けてから返却してください。返却に何度も失敗する場合は、メニューの「返却できないとき」から返却を頼めます。")
        }
    }

    /// SA-12：地図を暗くして、白い3つの点を出す（HELLO CYCLING と同じ）。結果を待つ間（最長30秒。ADR-053）はこのまま
    private var returningOverlay: some View {
        ZStack {
            Color.black.opacity(0.45).ignoresSafeArea()
            VStack(spacing: 16) {
                LoadingDots()
                Text("返却の処理中です").font(.headline).foregroundStyle(.white)
                if let d = store.use?.resultDeadline {
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in
                        Text("そのままお待ちください（残り \(Clock.remaining(d.timeIntervalSince(ctx.date)))）")
                            .font(.subheadline.monospacedDigit()).foregroundStyle(.white.opacity(0.9))
                    }
                }
                Text("アプリを閉じたり、ほかのアプリに切り替えたりしないでください")
                    .font(.footnote).foregroundStyle(.white.opacity(0.85))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 40)
            }
        }
    }

    private func card(_ u: Use) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Capsule().fill(Theme.line).frame(width: 44, height: 5).frame(maxWidth: .infinity).padding(.top, 8)
            HStack(spacing: 18) {
                BikeIcon(size: 64)
                VStack(alignment: .leading, spacing: 8) {
                    Text("利用中")
                        .font(.headline).foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        .background(RoundedRectangle(cornerRadius: 6).fill(Theme.green))
                    Text(store.vehicle(u.vehicleId)?.name ?? u.vehicleId)
                        .font(.system(size: 34, weight: .bold)).foregroundStyle(Theme.ink)
                }
                Spacer()
                BatteryIcon().padding(.top, 50)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)

            Divider().padding(.horizontal, 20)

            // 利用時間（時:分）と料金の目安（デモ）
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                let sec = (u.returnAcceptedAt ?? ctx.date).timeIntervalSince(u.startedAt)
                HStack(spacing: 0) {
                    HStack(spacing: 12) {
                        Image(systemName: "clock").font(.title).foregroundStyle(Theme.gray)
                        Text(Clock.hhmm(sec)).font(.system(size: 30, weight: .bold).monospacedDigit())
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    HStack(spacing: 12) {
                        Image(systemName: "yensign.circle.fill").font(.title).foregroundStyle(Theme.gray)
                        Text("\(Fare.yen(minutes: Int((sec / 60).rounded(.up))))")
                            .font(.system(size: 30, weight: .bold).monospacedDigit())
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .foregroundStyle(Theme.ink)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)

            DashedLine()
                .stroke(Theme.line, style: StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
                .frame(height: 2)
                .padding(.horizontal, 20)

            ReturnReservationRow()
                .padding(.horizontal, 20).padding(.vertical, 14)

            HStack(spacing: 14) {
                Button { askReturn = true } label: {
                    Label("返却", systemImage: "arrow.clockwise")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(Theme.ink)
                        .frame(width: 140, height: 58)
                        .background(Capsule().stroke(Theme.line, lineWidth: 2))
                }
                // 解錠（一時的に止めたあとに鍵を開ける）は、MVP にロックがないので見た目だけ
                Button { session.toast = "デモでは使えません（ロックがないため）" } label: {
                    Label("解錠", systemImage: "lock.fill")
                }
                .buttonStyle(PrimaryButtonStyle())
            }
            .disabled(session.busy || returning || !u.isActive)
            .padding(.horizontal, 20).padding(.vertical, 14)
        }
        .background(
            UnevenRoundedRectangle(topLeadingRadius: 26, topTrailingRadius: 26)
                .fill(Color.white)
                .shadow(color: .black.opacity(0.15), radius: 8, y: -2)
                .ignoresSafeArea(edges: .bottom)
        )
    }
}

/// 横の点線
struct DashedLine: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.midY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        return p
    }
}

/// 白い3つの点が順に跳ねる待ちの印（SA-12）
struct LoadingDots: View {
    @State private var phase = 0

    var body: some View {
        HStack(spacing: 8) {
            ForEach(0..<3, id: \.self) { i in
                Circle().fill(Color.white).frame(width: 18, height: 18)
                    .offset(y: phase == i ? -8 : 0)
            }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 260_000_000)
                withAnimation(.easeInOut(duration: 0.2)) { phase = (phase + 1) % 3 }
            }
        }
        .accessibilityLabel("処理中")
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

/// SA-14 返却完了・精算（資料38 4.14）と、その中の SA-15 返却時の申告。
/// HELLO CYCLING の返却完了と同じ形：下からのシートに「返却完了」、ご利用時間・お支払い金額、絵（自作）
struct SettlementView: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    @State private var position: MapCameraPosition = .userLocation(fallback: .automatic)

    var body: some View {
        let u = store.use
        let seconds = u.map { ($0.returnAcceptedAt ?? Date()).timeIntervalSince($0.startedAt) } ?? 0
        let minutes = u?.settlement?.minutes ?? max(1, Int((seconds / 60).rounded(.up)))
        let yen = u?.settlement?.yen ?? Fare.yen(minutes: minutes)
        ZStack(alignment: .top) {
            StationMap(position: $position)
                .ignoresSafeArea()
                .allowsHitTesting(false)
            Color.black.opacity(0.25).ignoresSafeArea()
            VStack(spacing: 0) {
                Spacer().frame(height: 40)
                VStack(spacing: 0) {
                    Capsule().fill(Theme.line).frame(width: 44, height: 5).padding(.top, 8)
                    ZStack {
                        Text("返却完了").font(.title2.weight(.bold)).foregroundStyle(Theme.ink)
                        HStack {
                            DemoBadge()
                            Spacer()
                            Button { session.closeSettlement() } label: {
                                Image(systemName: "chevron.down")
                                    .font(.title2.weight(.semibold))
                                    .foregroundStyle(Theme.ink)
                                    .frame(width: 44, height: 44)
                            }
                            .accessibilityLabel("閉じる")
                        }
                    }
                    .padding(.horizontal, 20).padding(.vertical, 10)

                    ScrollView {
                        VStack(spacing: 24) {
                            Text("ご利用ありがとうございました")
                                .font(.title.weight(.bold)).foregroundStyle(Theme.ink)
                                .lineLimit(1).minimumScaleFactor(0.7)
                            Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 16) {
                                GridRow {
                                    Text("ご利用時間").font(.headline).gridColumnAlignment(.trailing)
                                    Image(systemName: "clock").font(.largeTitle).foregroundStyle(Theme.gray)
                                    Text(Clock.hhmmss(seconds)).font(.system(size: 30, weight: .semibold).monospacedDigit())
                                }
                                GridRow {
                                    Text("お支払い金額").font(.headline)
                                    Image(systemName: "yensign.circle.fill").font(.largeTitle).foregroundStyle(Theme.gray)
                                    Text("\(yen)").font(.system(size: 30, weight: .semibold).monospacedDigit())
                                }
                            }
                            .foregroundStyle(Theme.ink)

                            // SA-15：中度判定のときだけクラウドが出す（ADR-049）
                            if let u { ReportCard(use: u) }

                            ReturnIllustration()
                                .frame(maxWidth: 320)
                                .padding(.top, 10)

                            Text("デモのため、請求と利用履歴はありません。")
                                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                                .padding(.top, 10)
                        }
                        .padding(20)
                    }
                }
                .background(
                    UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28)
                        .fill(Color.white)
                        .ignoresSafeArea(edges: .bottom)
                )
            }
        }
    }
}

/// 返却完了の絵。アプリに入れた `return-complete.png`（自作。code/demo-app/tools/make_return_illustration.py）。
/// HELLO CYCLING の絵は使わない（他社の絵。資料38 1章 No.1）。なければ自転車のアイコン
struct ReturnIllustration: View {
    var body: some View {
        if let url = Bundle.main.url(forResource: "return-complete", withExtension: "png"),
           let img = UIImage(contentsOfFile: url.path) {
            Image(uiImage: img).resizable().scaledToFit()
        } else {
            Image(systemName: "bicycle.circle")
                .font(.system(size: 120, weight: .light))
                .foregroundStyle(Theme.yellow)
        }
    }
}

/// SA-15 返却時の申告（資料38 4.16。問いは案A。中度判定のときだけ出る）。帯を開いたときを「操作を始めた」とする【仮】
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
