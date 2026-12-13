// E1：ルール（資料25 6章の表のとおり読める・読めない。だれも書けない）。資料29 8.2
// Firestore のエミュレータで動かす：
//   cd code/cloud/functions && npm run test:emulator
// （この作業の環境ではエミュレータの部品を取れず、まだ動かしていない。T42 の作業記録 4章）
"use strict";

const test = require("node:test");
const fs = require("fs");
const path = require("path");
const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc, collection, query, where, getDocs } = require("firebase/firestore");

const PROJECT = "demo-re-a12";
let env;

const COLS = ["stations", "vehicles", "vehicleOps", "devices", "deviceBeats", "reservations", "rentalRequests", "uses", "results", "tickets", "answers", "events", "inspections", "config"];
// 資料25 6章の表（○ ＝ 読める。own ＝ 自分のものだけ）
const TABLE = {
  rider: { stations: true, vehicles: true, reservations: "own", uses: "own" },
  staff: Object.fromEntries(COLS.map((c) => [c, c !== "deviceBeats"])),
  admin: Object.fromEntries(COLS.map((c) => [c, c !== "deviceBeats"])),
  viewer: { stations: true, vehicles: true, vehicleOps: true, results: true, tickets: true, answers: true, events: true, inspections: true },
  none: {},
};

test.before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: fs.readFileSync(path.join(__dirname, "../../../firestore.rules"), "utf8") },
  });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const c of COLS) await setDoc(doc(db, c, "d1"), { uid: "rider-1", vehicleId: "V-0001" });
    await setDoc(doc(db, "reservations", "d2"), { uid: "rider-2", vehicleId: "V-0001", status: "active" });
    await setDoc(doc(db, "uses", "d2"), { uid: "rider-2", vehicleId: "V-0001", phase: "active" });
  });
});
test.after(async () => { if (env) await env.cleanup(); });

const as = (role) => (role === "anon" ? env.unauthenticatedContext() : env.authenticatedContext("rider-1", role === "none" ? {} : { role })).firestore();

for (const role of ["rider", "staff", "admin", "viewer", "none"]) {
  test(`E1：${role} が読めるもの・読めないもの`, async () => {
    const db = as(role);
    for (const c of COLS) {
      const rule = TABLE[role][c];
      if (rule === true || rule === "own") await assertSucceeds(getDoc(doc(db, c, "d1")));
      else await assertFails(getDoc(doc(db, c, "d1")));
      if (rule === "own") await assertFails(getDoc(doc(db, c, "d2"))); // 他人のもの
    }
  });
}

test("E1：ログインしていなければ何も読めない", async () => {
  const db = as("anon");
  for (const c of COLS) await assertFails(getDoc(doc(db, c, "d1")));
});

test("E1：だれも書けない（staff・admin も）", async () => {
  for (const role of ["rider", "staff", "admin", "viewer"]) {
    const db = as(role);
    for (const c of COLS) await assertFails(setDoc(doc(db, c, "x"), { a: 1 }));
  }
});

test("利用者が自分の予約を探すときは、条件に uid を入れれば読める（入れなければ断られる）", async () => {
  const db = as("rider");
  await assertSucceeds(getDocs(query(collection(db, "reservations"), where("uid", "==", "rider-1"))));
  await assertFails(getDocs(query(collection(db, "reservations"), where("vehicleId", "==", "V-0001"))));
});
