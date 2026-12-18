// MenuViews.swift
// SA-16 メニュー（独自。資料38 4.17）と、デモデータのときだけ出す「デモの操作」。

import SwiftUI

struct MenuSheet: View {
    @EnvironmentObject var session: AppSession

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        Image(systemName: "person.crop.circle.fill").font(.largeTitle).foregroundStyle(Theme.gray)
                        VStack(alignment: .leading) {
                            Text(session.userName ?? "—").font(.headline)
                            Text("接続先：\(session.backend.modeLabel)").font(.caption).foregroundStyle(Theme.gray)
                        }
                    }
                }
                if session.store.use?.isActive == true {
                    Section {
                        Button {
                            session.showMenu = false
                            session.openFormReturn()
                        } label: {
                            Label("返却できないとき", systemImage: "exclamationmark.bubble")
                        }
                    } footer: {
                        Text("位置情報や通信のエラーで返却できないときに、フォームで返却を頼めます（SA-13）")
                    }
                }
                Section {
                    Toggle("返却の位置の確かめを飛ばす", isOn: $session.skipReturnLocationCheck)
                } header: {
                    Text("デモの設定")
                } footer: {
                    Text("オンにすると、その場にいなくても、返却予約のステーションに返します（返却予約がなければ借りたステーション）。屋内で試すときや、車両を別のステーションへ移して見せるときに使います。本番にはない操作です")
                }
                if let demo = session.demo {
                    Section {
                        NavigationLink {
                            DemoControlsView(demo: demo, settings: demo.settings)
                        } label: {
                            Label("デモの操作", systemImage: "slider.horizontal.3")
                        }
                    } footer: {
                        Text("デモデータのときだけ出ます。デバイスの判定や通信の具合を切り替えます")
                    }
                }
                Section("このアプリについて") {
                    Text("HELLO CYCLING のアプリの流れを参考にしたデモです。運営会社とは関係ありません。")
                        .font(.footnote)
                    Text("要メンテ車両 自動検知システム（RE-A12）のデモで、実際の貸出・請求はありません。")
                        .font(.footnote)
                }
                Section {
                    Button("ログアウト", role: .destructive) { session.signOut() }
                }
            }
            .navigationTitle("メニュー")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { DemoBadge() }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("閉じる") { session.showMenu = false }
                }
            }
        }
    }
}

/// デモの操作（デモデータのときだけ）。T44 の完了の条件「異常を検知したときの利用者への通知を画面で見せる」を試すため
struct DemoControlsView: View {
    let demo: DemoBackend
    @ObservedObject var settings: DemoSettings

    var body: some View {
        Form {
            Section("車両 V-0001 の今の状態（利用者の画面には出ない）") {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    Text(demo.realVehicleStateText).font(.subheadline)
                }
            }
            Section("通信の道") {
                Picker("通信の道", selection: $settings.path) {
                    ForEach(DemoSettings.Path.allCases) { p in Text(p.label).tag(p) }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            }
            Section {
                Picker("判定", selection: $settings.verdict) {
                    ForEach(DemoSettings.Verdict.allCases) { v in Text(v.label).tag(v) }
                }
                .pickerStyle(.inline)
                .labelsHidden()
            } header: {
                Text("次の返却で、デバイスが出す判定")
            } footer: {
                Text("異常判定にして返却すると、返却完了の画面に返却時の申告が出ます。")
            }
            Section {
                Toggle("次の返却で、結果が届かない", isOn: $settings.loseNextResult)
            } footer: {
                Text("BLE 版：返却のときにデバイスとつながらない。Wi-Fi 版：結果を送れない。どちらも結果はデバイスに残り、次の貸出で届く（異常判定なら貸出前の確認が出る）。")
            }
            Section("試しやすくする") {
                Toggle("待ち時間を短くする", isOn: $settings.shortWaits)
            }
            Section {
                Button("V-0001 に「前回の結果が届いていない」印を付ける") { demo.markNotReceived() }
                Button("V-0001 を点検して解除したことにする") { demo.releaseVehicle() }
                Button("デモを最初に戻す", role: .destructive) { demo.reset() }
            } footer: {
                Text("印を付けてから予約すると、予約中の通知が出ます。")
            }
            Section("見せ方の例") {
                Text("① 判定を「中度判定」にして、V-0001 を予約 → 解錠 → 返却：返却時の申告が出る")
                Text("② 「結果が届かない」をオンにして返却 → もう一度予約 → 解錠：貸出前の確認（パンクしているかもしれません）が出る")
                Text("③ 「結果が届いていない」印を付けて予約：予約中の通知が出る")
                Text("④ 予約中のカードの「キャンセル」→「トラブルで利用開始できない」→「タイヤがパンクしている」：点検に回る")
                Text("⑤ 「結果が届いていない」印を付け、「結果が届かない」をオンにして予約 → 解錠 → 返却：2回続けて届かなかったので、返却完了の画面に申告が出る")
            }
            .font(.footnote)
        }
        .navigationTitle("デモの操作")
        .navigationBarTitleDisplayMode(.inline)
    }
}
