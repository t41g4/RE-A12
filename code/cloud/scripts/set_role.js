#!/usr/bin/env node
/**
 * アカウントに役割（カスタムクレーム role）と表示名を付ける（v2.2 の set_admin.js を直した。ADR-045、資料21 8.2）
 * アカウントは Firebase コンソールの Authentication で先に作っておく（メールアドレスとパスワード）。
 *
 *   node scripts/set_role.js --project <ID> --email staff1@example.com --role staff --name "整備A"
 *   node scripts/set_role.js --project <ID> --email rider1@example.com --role rider --name "利用者1"
 *   node scripts/set_role.js --project <ID> --email x@example.com --role none     （役割を外す）
 *
 * 役割：rider（デモアプリ）／staff（整備の担当）／viewer・admin（To-Be。MVP は使わない）
 * 表示名は履歴の「誰が」に写される（資料24 4.5）。本名ではなく、仮の名前にする（公開リポジトリ・N-E5）
 * 役割を変えたら、その人がログインし直すか、身分証が新しくなる（最長1時間）まで前の役割のまま【事実：Firebase の身分証の期限】
 */
"use strict";
const { auth, arg, fail, run } = require("./_admin");

const ROLES = ["rider", "staff", "viewer", "admin", "none"];
const email = arg("email");
const role = arg("role");
const name = arg("name");
if (!email || !role) fail("使い方: node scripts/set_role.js --project <ID> --email <メール> --role <rider|staff|viewer|admin|none> [--name 表示名]");
if (!ROLES.includes(role)) fail(`役割は ${ROLES.join("・")} のどれかにしてください`);

run(async () => {
  const a = auth();
  const user = await a.getUserByEmail(email);
  const claims = { ...(user.customClaims || {}) };
  if (role === "none") delete claims.role;
  else claims.role = role;
  await a.setCustomUserClaims(user.uid, claims);
  if (name) await a.updateUser(user.uid, { displayName: name });
  console.log(`${email}：役割を ${role === "none" ? "外しました" : role + " にしました"}${name ? `、表示名を「${name}」にしました` : ""}`);
});
