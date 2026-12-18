// DemoApp.swift
// 要メンテ車両 自動検知システムのデモアプリ（T44。設計は資料38 画面設計書）。
// HELLO CYCLING のアプリの流れを参考にした独自のデモで、運営会社とは関係ない。

import SwiftUI

@main
struct DemoAppMain: App {
    @StateObject private var session = AppSession()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(session)
                .environmentObject(session.store)
                .environmentObject(session.location)
                .task { await session.bootstrap() }
        }
    }
}

/// 全画面の切り替え（資料38 3章）
struct RootView: View {
    @EnvironmentObject var session: AppSession

    var body: some View {
        ZStack {
            switch session.stage {
            case .login: LoginView()
            case .browsing: HomeView()
            case .rentalProgress: ProgressScreen(kind: .rental)
            case .precheck: PrecheckView()
            case .riding: RidingView()
            case .returnProgress: RidingView()   // SA-12 は利用中の画面の上に重ねる（資料38 4.12）
            case .formReturn: FormReturnView()
            case .settlement: SettlementView()
            }
        }
        .animation(.easeInOut(duration: 0.2), value: session.stage)
        .overlay {
            if let p = session.popup { PopupView(popup: p) }
        }
        .overlay(alignment: .top) { ToastView() }
    }
}

/// 短いお知らせ（3秒で消える）
struct ToastView: View {
    @EnvironmentObject var session: AppSession

    var body: some View {
        if let t = session.toast {
            Text(t)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 16).padding(.vertical, 10)
                .background(Capsule().fill(Theme.ink.opacity(0.92)))
                .padding(.top, 60)
                .task(id: t) {
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                    if session.toast == t { session.toast = nil }
                }
        }
    }
}

/// SA-01 ログイン（独自。資料38 4.1）
struct LoginView: View {
    @EnvironmentObject var session: AppSession
    @State private var email = ""
    @State private var password = ""
    @State private var error: String?
    @State private var working = false

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "bicycle.circle.fill")
                .font(.system(size: 76))
                .foregroundStyle(Theme.yellow)
            HStack(spacing: 8) {
                Text(Theme.appName).font(.title.weight(.bold)).foregroundStyle(Theme.ink)
                DemoBadge()
            }
            VStack(spacing: 12) {
                TextField("メールアドレス", text: $email)
                    .textContentType(.username)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                SecureField("パスワード", text: $password)
                    .textContentType(.password)
            }
            .textFieldStyle(.roundedBorder)
            .padding(.horizontal, 28)

            if let error {
                Text(error).font(.footnote).foregroundStyle(Theme.alert)
            }

            Button {
                Task { await signIn() }
            } label: {
                if working { ProgressView() } else { Text("ログイン") }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(email.isEmpty || password.isEmpty || working)
            .padding(.horizontal, 28)

            if session.backend.isDemo {
                VStack(spacing: 4) {
                    Text("デモデータで動いています").font(.footnote.weight(.semibold))
                    Text("アカウント：rider@demo　パスワード：demo").font(.footnote)
                }
                .foregroundStyle(Theme.gray)
                .padding(.top, 6)
            }
            Spacer()
            Text("HELLO CYCLING のアプリの流れを参考にしたデモです。運営会社とは関係ありません。")
                .font(.caption2).foregroundStyle(Theme.gray)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28).padding(.bottom, 12)
        }
    }

    private func signIn() async {
        working = true
        defer { working = false }
        do {
            try await session.signIn(email: email, password: password)
            error = nil
        } catch {
            self.error = session.message(error)
        }
    }
}
