// 鍵・印・合言葉（資料29 7章、資料21 4・5章。ADR-044）
// デバイスの鍵は親の鍵から使うたびに計算し、保存しない。
"use strict";

const crypto = require("crypto");

const HEX64 = /^[0-9a-f]{64}$/;

/** 親の鍵（16進数の64文字）をバイトに戻す。形が違えば投げる */
function parseMasterKey(hex) {
  const s = String(hex || "").trim().toLowerCase();
  if (!HEX64.test(s)) throw new Error("親の鍵は16進数の64文字（32バイト）にしてください");
  return Buffer.from(s, "hex");
}

const hmac = (key, msg) => crypto.createHmac("sha256", key).update(Buffer.from(msg, "utf8")).digest();

/** デバイスの鍵：HMAC-SHA256(親の鍵, "devkey|" + dev + "|" + ver)。32バイト */
function deviceKey(master, dev, ver) {
  return hmac(master, `devkey|${dev}|${ver}`);
}

/** Wi-Fi 版の合言葉：HMAC-SHA256(デバイスの鍵, "wifitoken")。16進数の小文字64文字 */
function wifiToken(master, dev, ver) {
  return hmac(deviceKey(master, dev, ver), "wifitoken").toString("hex");
}

/** 結果の印：HMAC-SHA256(デバイスの鍵, "res|" + r)。r は受け取った文字列をそのまま使う */
function resultSig(master, dev, ver, r) {
  return hmac(deviceKey(master, dev, ver), `res|${r}`).toString("hex");
}

/** 指示の印：HMAC-SHA256(デバイスの鍵, "cmd|" + t + "|" + id + "|" + nonce)。t は start・return・ack */
function cmdSig(master, dev, ver, t, id, nonce) {
  return hmac(deviceKey(master, dev, ver), `cmd|${t}|${id}|${nonce}`).toString("hex");
}

/** BLE に書く指示の値：`<番号>\n<印>`（資料29 7.3） */
function cmdValue(master, dev, ver, t, id, nonce) {
  return `${id}\n${cmdSig(master, dev, ver, t, id, nonce)}`;
}

/**
 * 16進数の文字列を定数時間で比べる（資料29 7.2）
 * 形・長さが違えば「合わない」
 */
function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (!HEX64.test(a) || !HEX64.test(b)) return false;
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

/** 結果の印が合うか（デバイスの文書の keyVersion を使う） */
function verifyResultSig(master, device, r, s) {
  return safeEqualHex(resultSig(master, device.id, device.keyVersion, r), s);
}

/** Authorization: Bearer <64文字> から合言葉を取り出す。形が違えば null */
function bearerToken(header) {
  const m = /^Bearer ([0-9a-f]{64})$/.exec(String(header || ""));
  return m ? m[1] : null;
}

module.exports = {
  parseMasterKey, deviceKey, wifiToken, resultSig, cmdSig, cmdValue,
  safeEqualHex, verifyResultSig, bearerToken,
};
