// 役割の確かめ（資料29 4.1、資料21 8.3）
"use strict";

const { fail } = require("./errors");

const RIDER = ["rider"];
const STAFF = ["staff", "admin"];
const NO_NAME = "名前なし"; // 表示名（displayName）がないとき【仮】T42

/**
 * @param {object|undefined} auth  呼び出し型の関数の req.auth
 * @param {string[]} roles 許す役割
 * @returns {{uid:string, role:string, name:string}}
 */
function requireRole(auth, roles) {
  if (!auth || !auth.uid) fail("unauthenticated");
  const role = auth.token ? auth.token.role : undefined;
  if (!roles.includes(role)) fail("permission-denied", "role");
  const name = auth.token && typeof auth.token.name === "string" && auth.token.name.trim() ? auth.token.name.trim() : NO_NAME;
  return { uid: auth.uid, role, name };
}

module.exports = { requireRole, RIDER, STAFF, NO_NAME };
