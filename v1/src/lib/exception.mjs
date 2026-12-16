/**
 * Exception 元数据解析（Stage 3 §三-C 收尾 + 设计文档 §6.2）。
 *
 * 硬性约束：元数据必须自包含 —— siteId / accountId / revision / length / charset /
 * requiredMask / profileSalt 全部必填，绝不从“当前配置”补齐任何影响密码结果的字段；
 * kdf 可以缺省（缺省即固定参数），一旦出现就必须等于固定值，否则明确拒绝。
 * 该模块是纯 JS，可直接在 Node 中单测，界面层只负责把它接到 UI 上。
 */
import {
  OnePassError,
  b64urlDecodeStrict,
  validateCharset,
  validatePolicy,
} from "../crypto/protocol.mjs";
import { assertFixedKdf, fixedKdf } from "../crypto/kdf.mjs";

export const EXCEPTION_PROTOCOL = "onepass-modern-v1";
/** §6.2：例外元数据原始 JSON 不超过 8 KiB。 */
export const EXCEPTION_MAX_BYTES = 8 * 1024;

export const EXCEPTION_KEYS = [
  "protocol",
  "profileSalt",
  "siteId",
  "accountId",
  "revision",
  "length",
  "charset",
  "requiredMask",
  "kdf",
  "appVersion",
];

/**
 * @typedef {object} ExceptionMetadata
 * @property {string} protocol
 * @property {string} profileSalt
 * @property {string} siteId
 * @property {string} accountId
 * @property {number} revision
 * @property {number} length
 * @property {string} charset
 * @property {number} requiredMask
 * @property {{m_kib: number, t: number, p: number, hashLen: number}} kdf
 * @property {string} appVersion
 */

/**
 * @typedef {object} ParsedException
 * @property {ExceptionMetadata} metadata
 * @property {string} saltHex profileSalt 的 32 字节十六进制形式，用于“与当前配置比对”的提示。
 * @property {string[]} notes
 */

function utf8Length(text) {
  return new TextEncoder().encode(text).length;
}

/**
 * 把当前有效派生参数组装成“完整参数/例外元数据”JSON 对象（9 键，键顺序固定）。
 *
 * 只做直接字段映射：不 trim、不做 Unicode 规范化、不从其他字段推断，也不修改入参。
 * PWA 与浏览器扩展必须共用本函数，禁止各自维护同一格式。
 * @param {Record<string, any>} params 当前有效派生参数（读取 saltB64 / siteId / accountId / revision / length / charset / requiredMask）
 * @param {string} [appVersion] 应用版本，缺省为空字符串
 * @returns {{protocol: string, profileSalt: string, siteId: string, accountId: string, revision: number, length: number, charset: string, requiredMask: number, appVersion: string}}
 */
export function buildExceptionDocument(params, appVersion = "") {
  return {
    protocol: EXCEPTION_PROTOCOL,
    profileSalt: params.saltB64,
    siteId: params.siteId,
    accountId: params.accountId,
    revision: params.revision,
    length: params.length,
    charset: params.charset,
    requiredMask: params.requiredMask,
    appVersion,
  };
}

/**
 * 解析并校验例外元数据。
 * @param {string} text 用户粘贴的 JSON
 * @returns {ParsedException}
 */
export function parseExceptionMetadata(text) {
  if (typeof text !== "string" || text.trim() === "") {
    throw new OnePassError("INVALID_METADATA", "例外元数据为空");
  }
  if (utf8Length(text) > EXCEPTION_MAX_BYTES) {
    throw new OnePassError("INVALID_METADATA", `例外元数据超过 ${EXCEPTION_MAX_BYTES} 字节上限`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OnePassError("INVALID_METADATA", "例外元数据不是合法 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OnePassError("INVALID_METADATA", "例外元数据根节点必须是对象");
  }
  /** @type {Record<string, any>} */
  const doc = parsed;
  const unknownKeys = Object.keys(doc).filter((key) => !EXCEPTION_KEYS.includes(key));
  if (unknownKeys.length > 0) {
    throw new OnePassError("INVALID_METADATA", `例外元数据含未知字段：${unknownKeys.join(", ")}`);
  }

  /** @type {string[]} */
  const notes = [];

  if (doc.protocol !== undefined) {
    if (doc.protocol !== EXCEPTION_PROTOCOL) {
      throw new OnePassError(
        "UNSUPPORTED_PROTOCOL",
        `例外元数据协议为 ${String(doc.protocol)}，本实现只接受 ${EXCEPTION_PROTOCOL}`,
      );
    }
  } else {
    notes.push("元数据未声明 protocol，已按 onepass-modern-v1 处理。");
  }
  if (doc.appVersion !== undefined && typeof doc.appVersion !== "string") {
    throw new OnePassError("INVALID_METADATA", "appVersion 必须是字符串");
  }

  // profileSalt：必填、严格 base64url、16 字节。
  if (typeof doc.profileSalt !== "string" || doc.profileSalt === "") {
    throw new OnePassError("INVALID_METADATA", "缺少必填字段 profileSalt");
  }
  let saltBytes;
  try {
    saltBytes = b64urlDecodeStrict(doc.profileSalt);
  } catch (error) {
    throw new OnePassError("INVALID_METADATA", `profileSalt 不是合法的 base64url：${error.message}`);
  }
  if (saltBytes.length !== 16) {
    throw new OnePassError("INVALID_METADATA", "profileSalt 必须是 16 字节");
  }

  if (typeof doc.siteId !== "string" || doc.siteId.trim() === "") {
    throw new OnePassError("INVALID_METADATA", "缺少必填字段 siteId（或为空）");
  }
  if (utf8Length(doc.siteId) > 1024) throw new OnePassError("INVALID_METADATA", "siteId 超过 1024 字节");

  if (typeof doc.accountId !== "string") {
    throw new OnePassError("INVALID_METADATA", "缺少必填字段 accountId（允许空字符串，但必须显式给出）");
  }
  if (utf8Length(doc.accountId) > 1024) throw new OnePassError("INVALID_METADATA", "accountId 超过 1024 字节");

  const revision = doc.revision;
  if (!Number.isInteger(revision) || revision < 0 || revision > 0xffffffff) {
    throw new OnePassError("INVALID_METADATA", "revision 必须是 0–4294967295 的整数");
  }
  const length = doc.length;
  if (!Number.isInteger(length) || length < 1 || length > 128) {
    throw new OnePassError("INVALID_METADATA", "length 必须是 1–128 的整数");
  }
  if (typeof doc.charset !== "string" || doc.charset === "") {
    throw new OnePassError("INVALID_METADATA", "缺少必填字段 charset");
  }
  const requiredMask = doc.requiredMask;
  if (!Number.isInteger(requiredMask) || requiredMask < 0 || requiredMask > 15) {
    throw new OnePassError("INVALID_METADATA", "requiredMask 必须是 0–15 的整数");
  }

  try {
    validateCharset(doc.charset);
    validatePolicy(doc.charset, length, requiredMask);
  } catch (error) {
    throw new OnePassError("INVALID_METADATA", `例外元数据策略非法：${error.message}`);
  }

  // kdf 可选，但出现时必须等于固定值（Stage 3 §三-B）。
  const kdf = assertFixedKdf(doc.kdf, { allowMissing: true, source: "例外元数据" });
  if (doc.kdf === undefined) notes.push("元数据未携带 kdf，已按固定参数处理。");

  return {
    metadata: {
      protocol: EXCEPTION_PROTOCOL,
      profileSalt: doc.profileSalt,
      siteId: doc.siteId,
      accountId: doc.accountId,
      revision,
      length,
      charset: doc.charset,
      requiredMask,
      kdf,
      appVersion: typeof doc.appVersion === "string" ? doc.appVersion : "",
    },
    saltHex: [...saltBytes].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    notes,
  };
}

export { fixedKdf };
