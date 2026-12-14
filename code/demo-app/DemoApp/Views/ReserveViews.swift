// ReserveViews.swift
// SA-03 ステーションの詳細と車両の一覧、SA-04 予約の確認、SA-17 車両番号で借りる（資料38 4.3・4.4・4.18）。

import SwiftUI

/// SA-03 ステーションの詳細と車両の一覧
struct StationSheet: View {
    @EnvironmentObject var session: AppSession
    @EnvironmentObject var store: DataStore
    let station: Station
    @State private var tab = 0

    var body: some View {
        let list = store.vehicles(at: station.id)
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("St \(station.id)").font(.subheadline).foregroundStyle(Theme.ink)
                        Text(station.name).font(.title2.weight(.bold)).foregroundStyle(Theme.ink)
                    }
                    Spacer()
                    Image(systemName: "star.fill")   // お気に入り（見た目だけ）
                        .font(.title2).foregroundStyle(Theme.line)
                        .frame(width: 52, height: 52)
                        .overlay(Circle().stroke(Theme.line, lineWidth: 2))
                }

                HStack(spacing: 4) {
                    stat("利用可能", icon: "bicycle", value: "\(list.count)", unit: "台")
                    stat("", icon: "bolt.horizontal", value: "非対応", unit: "")
                    stat("返却可能", icon: nil, value: "—", unit: "台")
                }

                VStack(alignment: .leading, spacing: 8) {
                    Label("デモ用のステーション（住所はありません）", systemImage: "mappin.circle.fill")
                        .foregroundStyle(Theme.link)
                    Label("営業時間：24h", systemImage: "clock.fill").foregroundStyle(Theme.ink)
                    Text("運営会社：デモ").foregroundStyle(Theme.ink).padding(.leading, 4)
                }
                .font(.subheadline)

                Text("このステーションで返却予約する")   // 見た目だけ
                    .font(.headline).foregroundStyle(Theme.gray)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(Capsule().fill(Theme.line))

                HStack(spacing: 0) {
                    tabItem("すべて", 0)
                    tabItem("自転車", 1, icon: "bicycle")
                    tabItem("電動サイクル", 2, icon: "bolt.horizontal")
                }

                SectionTitle(text: "自転車")
                if list.isEmpty || tab == 2 {
                    Text("今、借りられる車両はありません").font(.subheadline).foregroundStyle(Theme.gray)
                        .frame(maxWidth: .infinity, minHeight: 80)
                } else {
                    ForEach(list) { v in vehicleRow(v) }
                }
            }
            .padding(20)
        }
        .background(Theme.paper)
        .sheet(item: $session.reserveTarget) { v in
            ReserveSheet(vehicle: v, station: station)
        }
    }

    private func stat(_ title: String, icon: String?, value: String, unit: String) -> some View {
        HStack(spacing: 6) {
            if !title.isEmpty { Text(title).font(.caption.weight(.semibold)) }
            if let icon { Image(systemName: icon).font(.subheadline) }
            Spacer(minLength: 2)
            Text(value).font(value.count > 2 ? .caption.weight(.bold) : .title2.weight(.bold))
            if !unit.isEmpty { Text(unit).font(.caption) }
        }
        .foregroundStyle(Theme.ink)
        .padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: 48)
        .background(Color(red: 0.92, green: 0.93, blue: 0.95))
    }

    private func tabItem(_ title: String, _ i: Int, icon: String? = nil) -> some View {
        Button { tab = i } label: {
            HStack(spacing: 4) {
                if let icon { Image(systemName: icon) }
                Text(title)
            }
            .font(.subheadline.weight(.bold))
            .foregroundStyle(tab == i ? Theme.ink : Theme.gray)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(tab == i ? Color(red: 0.94, green: 0.95, blue: 0.96) : Color.white)
            .overlay(alignment: .top) { if tab == i { Rectangle().fill(Theme.yellow).frame(height: 4) } }
        }
    }

    private func vehicleRow(_ v: Vehicle) -> some View {
        HStack(spacing: 14) {
            BikeIcon(size: 70)
            VStack(alignment: .leading, spacing: 4) {
                BatteryIcon()
                Text("160円/30分まで").font(.subheadline)
                Text("(+160円/15分)").font(.caption)
            }
            .foregroundStyle(Theme.ink)
            Spacer()
            VStack(spacing: 10) {
                Label(v.name, systemImage: "qrcode").font(.headline).foregroundStyle(Theme.ink)
                Button("選択") {
                    if v.dummy { session.toast = "この車両はデモ用の表示です" } else { session.reserveTarget = v }
                }
                .buttonStyle(SmallYellowButtonStyle())
            }
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.white))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.line, lineWidth: 1.5))
    }
}

/// SA-04 予約の確認（ご利用プラン）。決済方法・クーポンは見た目だけ（資料38 1章 No.3）
struct ReserveSheet: View {
    @EnvironmentObject var session: AppSession
    let vehicle: Vehicle
    let station: Station
    @State private var agreed = false
    @State private var askConfirm = false

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "ご利用プラン/決済方法") { session.reserveTarget = nil }
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    HStack(spacing: 14) {
                        Image(systemName: "mappin.and.ellipse")
                            .font(.largeTitle).foregroundStyle(Theme.ink)
                            .frame(width: 80, height: 80)
                            .background(RoundedRectangle(cornerRadius: 6).fill(Theme.paper))
                        VStack(alignment: .leading, spacing: 4) {
                            Text(station.name).font(.title3.weight(.bold))
                            Text("デモ用のステーション").font(.subheadline)
                        }
                        .foregroundStyle(Theme.ink)
                    }
                    SectionTitle(text: "予約車両")
                    Text("予約する車両をご確認ください").font(.subheadline).foregroundStyle(Theme.gray)
                    vehicleCard
                    notes
                    SectionTitle(text: "クーポン")
                    Text("クーポンなし（デモでは使えません）").font(.subheadline).foregroundStyle(Theme.gray)
                    SectionTitle(text: "決済方法")
                    payment
                    agreement
                    VStack(spacing: 10) {
                        Button("車両を予約する") { askConfirm = true }
                            .buttonStyle(PrimaryButtonStyle())
                            .disabled(!agreed || session.busy)
                        Text("予約は10分有効で、予約中に料金は発生いたしません。")
                            .font(.footnote).foregroundStyle(Theme.ink)
                    }
                }
                .padding(20)
            }
            .background(Theme.paper)
        }
        .alert("車両を予約しますか？", isPresented: $askConfirm) {
            Button("キャンセル", role: .cancel) {}
            Button("OK") { session.reserve(vehicle) }
        }
    }

    private var vehicleCard: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "bicycle")
                Text(vehicle.name).font(.title3)
                Spacer()
                BatteryIcon()
            }
            .foregroundStyle(Theme.ink)
            .padding(14)
            .background(Theme.yellowSoft)
            BikeIcon(size: 120).padding(.vertical, 18)
            VStack(spacing: 0) {
                ForEach(Fare.table.indices, id: \.self) { i in
                    let row = Fare.table[i]
                    HStack {
                        Spacer()
                        Text(row.0).font(.title3.weight(.bold))
                        Text(row.1).font(.footnote)
                    }
                    .foregroundStyle(Theme.ink)
                    .padding(12)
                    Divider()
                }
            }
        }
        .background(Color.white)
        .overlay(RoundedRectangle(cornerRadius: 4).stroke(Theme.line, lineWidth: 1.5))
    }

    private var notes: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("【注意事項：ご利用前に必ずご確認ください】").font(.subheadline.weight(.bold))
            Text("予約は10分間有効で、料金は発生しません。解錠すると利用開始となり、返却時に利用時間に応じた金額を精算します（デモでは請求しません）。")
                .font(.subheadline)
        }
        .foregroundStyle(Theme.ink)
    }

    private var payment: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "largecircle.fill.circle").foregroundStyle(Theme.yellow)
                Text("クレジットカード").font(.headline)
                Spacer()
                Text("変更").font(.subheadline).foregroundStyle(Theme.gray)
                    .padding(.horizontal, 16).padding(.vertical, 6)
                    .background(Capsule().stroke(Theme.line, lineWidth: 1.5))
            }
            .padding(16)
            Divider().padding(.horizontal, 16)
            HStack {
                Image(systemName: "circle").foregroundStyle(Theme.line)
                Text("コード決済").font(.headline).foregroundStyle(Theme.gray)
                Spacer()
            }
            .padding(16)
        }
        .foregroundStyle(Theme.ink)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color.white))
        .overlay(alignment: .bottomTrailing) {
            Text("デモでは使えません").font(.caption2).foregroundStyle(Theme.gray).padding(8)
        }
    }

    private var agreement: some View {
        Button { agreed.toggle() } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: agreed ? "checkmark.square.fill" : "square")
                    .font(.title2)
                    .foregroundStyle(agreed ? Theme.yellow : Theme.gray)
                Text("注意事項および利用規約とサービスプライバシーポリシーに同意する（デモ）")
                    .font(.subheadline).foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
            }
        }
    }
}

/// SA-17 車両番号で借りる（資料38 4.18）
struct PlateEntrySheet: View {
    @EnvironmentObject var session: AppSession
    @State private var number = ""

    var body: some View {
        VStack(spacing: 18) {
            HStack {
                DemoBadge()
                Spacer()
                Button { session.showPlate = false } label: { Image(systemName: "xmark").font(.headline) }
                    .foregroundStyle(Theme.ink)
            }
            Text("車両番号を入力してください").font(.title3.weight(.bold)).foregroundStyle(Theme.ink)
            TextField("例：V-0001", text: $number)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .font(.title2.monospaced())
                .multilineTextAlignment(.center)
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 10).stroke(Theme.line, lineWidth: 1.5))
            Button("解錠して利用開始する") { session.rentByNumber(number) }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(number.trimmingCharacters(in: .whitespaces).isEmpty)
            Text("車両の近くで操作してください").font(.footnote).foregroundStyle(Theme.gray)
        }
        .padding(22)
    }
}
