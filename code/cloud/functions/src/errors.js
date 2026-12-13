// エラーの作り方（資料29 4.2）
// 判断の関数（core）は CoreError を投げる。関数の入口（index.js）が HttpsError に変える。
"use strict";

class CoreError extends Error {
  /**
   * @param {string} code  Firebase の誤りの種類（"failed-precondition" など）
   * @param {string|null} reason  details.reason（英語のコード）
   * @param {string|null} field   details.field（入力の名前。項目のそばに出すため）
   */
  constructor(code, reason = null, field = null) {
    super(reason ? `${code}: ${reason}${field ? ` (${field})` : ""}` : code);
    this.name = "CoreError";
    this.code = code;
    this.reason = reason;
    this.field = field;
  }
  get details() {
    const d = {};
    if (this.reason) d.reason = this.reason;
    if (this.field) d.field = this.field;
    return d;
  }
}

const fail = (code, reason = null, field = null) => {
  throw new CoreError(code, reason, field);
};

const badInput = (field) => fail("invalid-argument", "bad_input", field);
const precondition = (reason, field = null) => fail("failed-precondition", reason, field);
const notFound = (reason) => fail("not-found", reason);

module.exports = { CoreError, fail, badInput, precondition, notFound };
