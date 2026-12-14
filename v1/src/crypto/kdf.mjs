/**
 * 固定 KDF 参数层（Stage 3 §三-B）。
 *
 * 协议已于 2026-12-14 正式冻结：这里把“候选 B”固化为当前产品实现的唯一参数，
 * 不表示参数已经冻结。protocol.mjs 的参数化派生 API（derive(input, kdf)）保持不变，
 * 以便黄金向量与 Stage 1 参考实现继续可对照；产品路径（worker / Profile / 例外）
 * 一律经由本模块取参数，不再接受用户或文档提供的 m/t/p。
 *
 * 本模块不参与任何密码学计算，只负责常量与相等性校验。
 */
import { OnePassError } from "./protocol.mjs";

/** Argon2id v1.3（0x13）的固定参数：64 MiB / t=3 / p=1 / 32 字节输出。 */
export const KDF_FIXED = Object.freeze({
  m_kib: 65536,
  t: 3,
  p: 1,
  hash_len: 32,
});

/** 提供给 argon2id 实现的版本号（0x13 = 1.3）。 */
export const KDF_VERSION = 0x13;

/** 单行参数说明，界面与报告共用，避免各处手写数字。 */
export const KDF_LABEL = "Argon2id 64 MiB / t=3 / p=1 / 32 字节";

/** 可被 kdf 文档字段接受的键（兼容 hash_len / hashLen 两种写法）。 */
const KDF_KEYS = ["m_kib", "t", "p", "hash_len", "hashLen"];

/** 取一份可安全修改的固定参数副本（含 hashLen 别名，供 argon2id 调用）。 */
export function fixedKdf() {
  return { m_kib: KDF_FIXED.m_kib, t: KDF_FIXED.t, p: KDF_FIXED.p, hashLen: KDF_FIXED.hash_len };
}

/** 65536/3/1/32 这类紧凑文本，用于指纹、报告与调试输出。 */
export function kdfSummary() {
  return `${KDF_FIXED.m_kib}/${KDF_FIXED.t}/${KDF_FIXED.p}/${KDF_FIXED.hash_len}`;
}

function readField(value, key) {
  if (!value || typeof value !== "object") return undefined;
  if (key === "hash_len") return value.hash_len ?? value.hashLen;
  return value[key];
}

/**
 * 判断给定 kdf 描述是否等于固定参数。
 * 缺失（undefined/null）视为不相等，由调用方决定是否允许缺失。
 */
export function isFixedKdf(value) {
  if (!value || typeof value !== "object") return false;
  return (
    readField(value, "m_kib") === KDF_FIXED.m_kib &&
    readField(value, "t") === KDF_FIXED.t &&
    readField(value, "p") === KDF_FIXED.p &&
    readField(value, "hash_len") === KDF_FIXED.hash_len
  );
}

function describeValue(value) {
  if (!value || typeof value !== "object") return String(value);
  const m = readField(value, "m_kib");
  const t = readField(value, "t");
  const p = readField(value, "p");
  const h = readField(value, "hash_len");
  return `${String(m)}/${String(t)}/${String(p)}/${String(h)}`;
}

/**
 * 严格校验 kdf 描述是否等于固定参数，不相等时抛出可读错误。
 *
 * @param {unknown} value 待校验的 kdf 对象
 * @param {{allowMissing?: boolean, source?: string}} options
 *   allowMissing=true 表示“未提供 kdf”合法（仍按固定参数计算）；
 *   source 用于错误信息定位（如“导入文档”“例外 JSON”）。
 */
export function assertFixedKdf(value, options = {}) {
  const { allowMissing = false, source = "kdf" } = options;
  if (value === undefined || value === null) {
    if (allowMissing) return fixedKdf();
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `${source}：缺少 kdf 参数（本实现固定为 ${KDF_LABEL}）`);
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new OnePassError("INVALID_METADATA", `${source}：kdf 必须是对象`);
  }
  const unknown = Object.keys(value).filter((key) => !KDF_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new OnePassError("INVALID_METADATA", `${source}：kdf 含未知字段 ${unknown.join(", ")}`);
  }
  if (!isFixedKdf(value)) {
    throw new OnePassError(
      "UNSUPPORTED_PROTOCOL",
      `${source}：kdf 参数 ${describeValue(value)} 与本实现固定的 ${kdfSummary()} 不一致，已拒绝。` +
        "不同 KDF 参数会得到不同密码，请使用与该备份匹配的版本，或新建配置。",
    );
  }
  return fixedKdf();
}
