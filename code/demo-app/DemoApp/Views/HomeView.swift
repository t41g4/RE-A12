// HomeView.swift
// SA-02 マップ（借りる）と、その上の SA-07 予約中のカード・ポップアップ（資料38 4.2・4.5〜4.8）。

import SwiftUI
import MapKit

struct HomeView: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    @State private var position: MapCameraPosition = .userLocation(fallback: .automatic)

    var body: some View {
        ZStack {
            StationMap(position: $position) { st in session.selectedStation = st }
                .ignoresSafeArea()

            VStack(spacing: 0) {
                MapTopControls(position: $position, showSOS: false)
                Spacer()
                if let r = store.reservation {
                    ReservedCard(reservation: r)
                } else {
                    bottomBar
                }
            }
        }
        .stationSheet()
        .sheet(isPresented: $session.showMenu) { MenuSheet() }
        .sheet(isPresented: $session.showPlate) {
            PlateEntrySheet()
                .presentationDetents([.height(320)])
        }
    }

    /// 下の帯：車種・借りる／返す（返すは見た目だけ）・QR（車両番号で借りる。SA-17）
    private var bottomBar: some View {
        HStack(spacing: 12) {
            HStack(spacing: 6) {
                Image(systemName: "bicycle").font(.title3)
                Image(systemName: "chevron.down").font(.caption.weight(.bold))
            }
            .foregroundStyle(Theme.ink)
            .frame(width: 92, height: 56)
            .background(Capsule().fill(Color.white).shadow(color: .black.opacity(0.12), radius: 5, y: 2))

            HStack(spacing: 0) {
                Text("借りる")
                    .font(.headline)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(Capsule().fill(Theme.ink))
                Button { session.toast = "デモでは使えません" } label: {
                    Text("返す").font(.headline).foregroundStyle(Theme.ink)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
            }
            .padding(6)
            .background(Capsule().fill(Color.white).shadow(color: .black.opacity(0.12), radius: 5, y: 2))

            Button { session.showPlate = true } label: {
                Image(systemName: "qrcode")
                    .font(.title)
                    .foregroundStyle(Theme.ink)
                    .frame(width: 64, height: 64)
                    .background(RoundedRectangle(cornerRadius: 18).fill(Color.white).shadow(color: .black.opacity(0.12), radius: 5, y: 2))
            }
            .accessibilityLabel("車両番号で借りる")
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 18)
    }
}

/// 地図の上の帯と右のボタン（メニュー・現在地・検索）。利用中は左に SOS（見た目だけ）。SA-02・SA-11 で使う
struct MapTopControls: View {
    @EnvironmentObject var session: AppSession
    @Binding var position: MapCameraPosition
    var showSOS: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                DemoBadge()
                Text("これはデモ版です。実際の貸出・請求はありません")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Spacer(minLength: 0)
                if session.backend.isDemo {
                    Text("デモデータ").font(.caption2).foregroundStyle(Theme.gray)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 14)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color.white).shadow(color: .black.opacity(0.12), radius: 6, y: 2))
            .padding(.horizontal, 14)
            .padding(.top, 6)

            HStack(alignment: .top) {
                if showSOS {
                    Button { session.toast = "デモでは使えません" } label: {
                        Text("SOS")
                            .font(.title2.weight(.heavy))
                            .foregroundStyle(.white)
                            .frame(width: 70, height: 70)
                            .background(RoundedRectangle(cornerRadius: 24).fill(Theme.sos))
                    }
                    .accessibilityLabel("SOS（デモでは使えません）")
                }
                Spacer()
                VStack(spacing: 16) {
                    roundButton("line.3.horizontal", label: "メニュー") { session.showMenu = true }
                    roundButton("location.north.fill", label: "現在地") {
                        withAnimation { position = .userLocation(fallback: .automatic) }
                    }
                    roundButton("magnifyingglass", label: "検索") { session.toast = "デモでは使えません" }
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 14)
        }
    }

    private func roundButton(_ icon: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.title2.weight(.semibold))
                .foregroundStyle(Theme.ink)
                .frame(width: 62, height: 62)
                .background(Circle().fill(Color.white).shadow(color: .black.opacity(0.15), radius: 5, y: 2))
        }
        .accessibilityLabel(label)
    }
}

/// ステーションのシート（SA-03）を出す。開くと全画面、下げると半分、さらに下げると閉じる（資料38 4.3）
private struct StationSheetPresenter: ViewModifier {
    @EnvironmentObject var session: AppSession
    @State private var detent: PresentationDetent = .large

    func body(content: Content) -> some View {
        content
            .sheet(item: $session.selectedStation) { st in
                StationSheet(station: st)
                    .presentationDetents([.fraction(0.5), .large], selection: $detent)
                    .presentationDragIndicator(.hidden)
                    .presentationCornerRadius(28)
                    .presentationBackgroundInteraction(.enabled(upThrough: .fraction(0.5)))
            }
            .onChange(of: session.selectedStation) { _, new in
                if new != nil { detent = .large }
            }
    }
}

extension View {
    func stationSheet() -> some View { modifier(StationSheetPresenter()) }
}

/// 返却予約の行（SA-07・SA-11）。予約があれば「P ステーション名 ◯時◯分までに返却してください キャンセル」、なければ案内
struct ReturnReservationRow: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    @State private var askCancel = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 10)) { ctx in
            if let rr = session.returnReservation(at: ctx.date), let st = store.station(rr.stationId) {
                HStack(spacing: 10) {
                    Image(systemName: "p.circle.fill").font(.title2).foregroundStyle(Theme.navy)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(st.name).font(.headline).underline().foregroundStyle(Theme.ink)
                        Text("\(Clock.hm.string(from: rr.expiresAt))までに返却してください")
                            .font(.subheadline).foregroundStyle(Theme.gray)
                    }
                    Spacer()
                    Button("キャンセル") { askCancel = true }
                        .buttonStyle(OutlineButtonStyle())
                }
            } else {
                HStack(spacing: 10) {
                    Image(systemName: "p.circle.fill").font(.title2).foregroundStyle(Theme.navy)
                    Text("返却予約されていません。地図上でお選びください。")
                        .font(.subheadline).foregroundStyle(Theme.gray)
                    Spacer(minLength: 0)
                }
            }
        }
        .confirmationDialog("返却予約をキャンセルしますか？", isPresented: $askCancel, titleVisibility: .visible) {
            Button("返却予約をキャンセルする", role: .destructive) { session.cancelReturnReservation() }
            Button("閉じる", role: .cancel) {}
        }
    }
}

/// ステーションのピンを出す地図（SA-02、SA-11 でも使う）
struct StationMap: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    @Binding var position: MapCameraPosition
    var onTap: ((Station) -> Void)?

    var body: some View {
        Map(position: $position) {
            UserAnnotation()
            ForEach(store.stations) { st in
                Annotation(st.name, coordinate: st.coordinate, anchor: .bottom) {
                    StationPin(available: !store.vehicles(at: st.id).isEmpty,
                               reserved: isReservedHere(st),
                               returnReserved: session.returnReservation(at: Date())?.stationId == st.id)
                        .onTapGesture { onTap?(st) }
                }
                .annotationTitles(.hidden)   // HELLO CYCLING と同じく、ピンの下に名前を出さない
            }
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll))
    }

    private func isReservedHere(_ st: Station) -> Bool {
        guard let r = store.reservation, let v = store.vehicle(r.vehicleId) else { return false }
        return v.stationId == st.id
    }
}

/// ステーションのピン：白い縁と下向きの先（しずく形）の中に、色の丸と自転車。
/// 借りられる車両があれば黄色、なければ灰色、予約中は紺（資料38 4.2）。図形はコードで描く（画像は使わない）
struct StationPin: View {
    let available: Bool
    var reserved = false
    /// 返却予約のステーション：紺の丸に白い P（HELLO CYCLING と同じ。資料38 4.2）
    var returnReserved = false

    var body: some View {
        let fill = (reserved || returnReserved) ? Theme.navy : (available ? Theme.yellow : Theme.gray)
        ZStack(alignment: .top) {
            PinShape()
                .fill(Color.white)
                .shadow(color: .black.opacity(0.28), radius: 4, y: 2)
            Circle()
                .fill(fill)
                .frame(width: 48, height: 48)
                .padding(.top, 5)
            Group {
                if returnReserved {
                    Text("P").font(.system(size: 26, weight: .heavy)).foregroundStyle(Color.white)
                } else {
                    Image(systemName: "bicycle")
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(reserved ? Color.white : Theme.ink.opacity(0.85))
                }
            }
            .frame(width: 48, height: 48)
            .padding(.top, 5)
        }
        .frame(width: 58, height: 70)
    }
}

/// ピンの外形：丸と、その下の短い先
struct PinShape: Shape {
    func path(in rect: CGRect) -> Path {
        let d = rect.width
        let r = d / 2
        let cx = rect.midX
        let cy = rect.minY + r
        let half = r * 0.42
        var p = Path()
        p.addEllipse(in: CGRect(x: rect.minX, y: rect.minY, width: d, height: d))
        p.move(to: CGPoint(x: cx - half, y: cy + r * 0.70))
        p.addLine(to: CGPoint(x: cx + half, y: cy + r * 0.70))
        p.addQuadCurve(to: CGPoint(x: cx, y: rect.maxY), control: CGPoint(x: cx + half * 0.35, y: rect.maxY - 3))
        p.addQuadCurve(to: CGPoint(x: cx - half, y: cy + r * 0.70), control: CGPoint(x: cx - half * 0.35, y: rect.maxY - 3))
        p.closeSubpath()
        return p
    }
}

/// SA-07 予約中（資料38 4.7）
struct ReservedCard: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    let reservation: Reservation
    @State private var askCancel = false
    @State private var askTrouble = false
    @State private var askPuncture = false

    var body: some View {
        let vehicle = store.vehicle(reservation.vehicleId)
        let station = vehicle.flatMap { store.station($0.stationId) }
        VStack(alignment: .leading, spacing: 0) {
            Capsule().fill(Theme.line).frame(width: 44, height: 5).frame(maxWidth: .infinity).padding(.top, 8)
            HStack(spacing: 18) {
                BikeIcon(size: 64)
                VStack(alignment: .leading, spacing: 8) {
                    Text("予約中")
                        .font(.headline).foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        .background(RoundedRectangle(cornerRadius: 6).fill(Theme.navy))
                    Text(vehicle?.name ?? reservation.vehicleId)
                        .font(.system(size: 34, weight: .bold)).foregroundStyle(Theme.ink)
                }
                Spacer()
                BatteryIcon().padding(.top, 50)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)

            Divider().padding(.horizontal, 20)

            HStack {
                Image(systemName: "bicycle.circle.fill").font(.title2).foregroundStyle(Theme.navy)
                Text(station?.name ?? "—").font(.headline).underline().foregroundStyle(Theme.ink)
                Spacer()
                Button("キャンセル") { askCancel = true }
                    .buttonStyle(OutlineButtonStyle())
            }
            .padding(.horizontal, 20).padding(.vertical, 12)

            ReturnReservationRow()
                .padding(.horizontal, 20).padding(.bottom, 14)

            VStack(spacing: 10) {
                Button("解錠して利用開始する") {
                    session.startRental(vehicleId: reservation.vehicleId, reservationId: reservation.id)
                }
                .buttonStyle(PrimaryButtonStyle())
                Text("\(Clock.hm.string(from: reservation.expiresAt))までに取りに来てください")
                    .font(.subheadline).foregroundStyle(Theme.ink)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
            .background(Color.white)
        }
        .background(
            UnevenRoundedRectangle(topLeadingRadius: 26, topTrailingRadius: 26)
                .fill(Color.white)
                .shadow(color: .black.opacity(0.15), radius: 8, y: -2)
                .ignoresSafeArea(edges: .bottom)
        )
        // 「キャンセル」→ 3つの選択（HELLO CYCLING と同じ並び）
        .confirmationDialog("車両の予約をキャンセルしますか？", isPresented: $askCancel, titleVisibility: .visible) {
            Button("予約をキャンセルする", role: .destructive) { session.cancelReservation() }
            Button("トラブルで利用開始できない") { askTrouble = true }
            Button("閉じる", role: .cancel) {}
        }
        // 「トラブルで利用開始できない」（資料38 1章 No.8）
        .confirmationDialog("どんなトラブルですか？", isPresented: $askTrouble, titleVisibility: .visible) {
            Button("タイヤがパンクしている") { askPuncture = true }
            Button("そのほかのトラブル") { session.cancelReservation() }
            Button("閉じる", role: .cancel) {}
        }
        .alert("この車両を点検に回しますか？", isPresented: $askPuncture) {
            Button("やめる", role: .cancel) {}
            Button("点検に回す") { session.reportPunctureBeforeRental() }
        } message: {
            Text("予約は終わります。お手数ですが、別の車両をお選びください。")
        }
    }
}

/// マップの上のポップアップ（SA-05・SA-06・SA-08 ほか）
struct PopupView: View {
    @EnvironmentObject var session: AppSession
    let popup: AppSession.Popup

    var body: some View {
        switch popup {
        case .reserved(let notice):
            ReservedPopup { session.closeReservedPopup(notice: notice) }
        case .notice:
            simple(icon: "exclamationmark.triangle.fill", iconColor: Theme.alert,
                   title: "乗る前にタイヤを確かめてください",
                   body: "この車両は、前回のご利用のあとの自動チェックの結果が届いていません。乗る前に、前後のタイヤに空気が入っているか確かめてください。",
                   button: "わかりました")
        case .cancelled:
            simple(icon: "checkmark.circle.fill", iconColor: Theme.navy,
                   title: "予約をキャンセルしました", body: "", button: "OK")
        case .reservationExpired:
            simple(icon: "clock.badge.exclamationmark", iconColor: Theme.ink,
                   title: "予約の有効期限が過ぎました", body: "もう一度、車両を選んで予約してください。", button: "OK")
        case .punctureThanks:
            simple(icon: "wrench.and.screwdriver.fill", iconColor: Theme.navy,
                   title: "ご協力ありがとうございます",
                   body: "この車両は点検に回します。お手数ですが、別の車両をお選びください。", button: "OK")
        case .returnLocationFailed:
            PopupCard {
                VStack(spacing: 12) {
                    Image(systemName: "location.slash.fill").font(.largeTitle).foregroundStyle(Theme.alert)
                    Text("ステーションの近くで返却してください").font(.headline).multilineTextAlignment(.center)
                    Text("返却するステーションから離れているようです。位置情報がうまく取れないときは、フォームで返却を頼めます。")
                        .font(.subheadline).foregroundStyle(Theme.ink).multilineTextAlignment(.center)
                }
                .padding(22)
                Divider()
                Button("返却できないとき（フォーム）") { session.popup = nil; session.openFormReturn() }
                    .frame(maxWidth: .infinity, minHeight: 48)
                Divider()
                Button("閉じる") { session.popup = nil }
                    .frame(maxWidth: .infinity, minHeight: 48)
            }
        case .message(let title, let body):
            simple(icon: "info.circle", iconColor: Theme.ink, title: title, body: body, button: "OK")
        }
    }

    private func simple(icon: String, iconColor: Color, title: String, body: String, button: String) -> some View {
        PopupCard {
            VStack(spacing: 12) {
                Image(systemName: icon).font(.system(size: 40)).foregroundStyle(iconColor)
                Text(title).font(.headline).foregroundStyle(Theme.ink).multilineTextAlignment(.center)
                if !body.isEmpty {
                    Text(body).font(.subheadline).foregroundStyle(Theme.ink).multilineTextAlignment(.center)
                }
            }
            .padding(24)
            Divider()
            Button(button) { session.popup = nil }
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 50)
        }
    }
}

/// SA-05 予約完了（資料38 4.5）。チェックポイントの図はアイコンで描く
struct ReservedPopup: View {
    let onClose: () -> Void

    var body: some View {
        ZStack(alignment: .topTrailing) {
            PopupCard {
                Text("ご予約ありがとうございます！")
                    .font(.headline).foregroundStyle(Theme.ink)
                    .padding(.vertical, 16)
                Divider()
                VStack(spacing: 6) {
                    Text("ご予約の有効期限：10分間").font(.title3.weight(.bold)).foregroundStyle(Theme.ink)
                    Text("※レンタル開始されるまで料金はかかりません。").font(.footnote).foregroundStyle(Theme.ink)
                }
                .padding(.vertical, 14)
                checkpoints
                    .padding(.horizontal, 18).padding(.bottom, 18)
                Divider()
                Button("閉じる", action: onClose)
                    .font(.headline)
                    .frame(maxWidth: .infinity, minHeight: 50)
            }
        }
    }

    private var checkpoints: some View {
        VStack(spacing: 0) {
            Text("レンタル開始前のチェックポイント")
                .font(.headline).foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(Theme.checkBlue)
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 14) {
                item("battery.75percent", "バッテリー", "残量は十分ですか？")
                item("chair.fill", "サドル", "ゆるんでいませんか？")
                item("hand.raised.fill", "ブレーキ", "ちゃんと効きますか？")
                item("circle.dashed", "タイヤ", "空気は入っていますか？")
            }
            .padding(14)
            .background(Theme.checkPale)
        }
        .overlay(RoundedRectangle(cornerRadius: 4).stroke(Theme.checkBlue, lineWidth: 2))
    }

    private func item(_ icon: String, _ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(title, systemImage: icon).font(.subheadline.weight(.bold)).foregroundStyle(Theme.checkBlue)
            Text(text).font(.caption).foregroundStyle(Theme.ink)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
