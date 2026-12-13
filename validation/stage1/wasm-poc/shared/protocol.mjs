/**
 * OnePass Modern v0.2.1 Stage 1 —— 候选协议 JavaScript 参考实现（DRAFT，未冻结）。
 *
 * 本文件的唯一目的：以浏览器/Node 可运行的 Web Crypto 原语实现设计文档 §5、§6.1、§6.3
 * 的候选规则，并与 Python 参考实现、黄金向量逐字节对比。它不是产品代码：
 *   - 不包含 Profile 持久化、UI、PWA、Legacy 集成；
 *   - 不预置任何算法选择（Argon2id 由调用方以 kdf 回调注入）。
 *
 * 输出密码只在内存中返回，不写日志。
 */

export const PROTOCOL_DRAFT_ID = "onepass-modern-v1-draft";
export const LABEL_TEXT = "onepass-modern-v1/password-stream";
export const STREAM_L_BITS = 8388608; // 1 MiB
export const STREAM_MAX_BYTES = 1048576;
export const MAX_ATTEMPTS = 4096;
export const LENGTH_MIN = 1;
export const LENGTH_MAX = 128;
export const MASKS = 15;
export const MAX_MASTER_RAW_UTF16_UNITS = 16384;
export const MAX_MASTER_BYTES = 4096;
export const MAX_ID_RAW_UTF16_UNITS = 4096;
export const MAX_ID_BYTES = 1024;

export const CLASS_CHARS = [
  "abcdefghijklmnopqrstuvwxyz",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "0123456789",
  "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
];

const ascii94 = Array.from({ length: 94 }, (_, i) => String.fromCharCode(0x21 + i)).join("");
export const PRESETS = Object.freeze({
  digits: "0123456789",
  alphanumeric: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  common72: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
  ascii94,
});

const encoder = new TextEncoder();

export class OnePassError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = "OnePassError";
    this.code = code;
    this.reason = detail.reason;
    this.bytesConsumed = detail.bytesConsumed;
    this.attempts = detail.attempts;
  }
}

function invalid(message) {
  return new OnePassError("INVALID_INPUT", message);
}

export function concatBytes(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    out.set(a, pos);
    pos += a.length;
  }
  return out;
}

/** 大端 32 位无符号整数（§5.2）。 */
export function u32(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

/** 长度前缀 LP(b) = U32(len) || b。 */
export function lp(bytes) {
  return concatBytes(u32(bytes.length), bytes);
}

/** 检测 UTF-16 字符串中的不成对代理项（JS 字符串按码元存储）。 */
export function hasUnpairedSurrogate(text) {
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function utf16Units(text) {
  return text.length; // JS 的 length 就是 UTF-16 码元数
}

/** 处理顺序：类型 → 空值 → 原始 UTF-16 限额 → 拒绝代理项 → NFC → UTF-8 → 字节限额。 */
export function normalizeText(value, field, rawLimit, byteLimit, allowEmpty) {
  if (typeof value !== "string") throw invalid(`${field}: not a string`);
  if (!allowEmpty && value === "") throw invalid(`${field}: empty`);
  const rawUnits = utf16Units(value);
  if (rawUnits > rawLimit) throw invalid(`${field}: raw UTF-16 units ${rawUnits} > ${rawLimit}`);
  if (hasUnpairedSurrogate(value)) throw invalid(`${field}: unpaired surrogate`);
  const nfc = value.normalize("NFC");
  const bytes = encoder.encode(nfc);
  if (bytes.length > byteLimit) throw invalid(`${field}: UTF-8 bytes ${bytes.length} > ${byteLimit}`);
  return { nfc, bytes };
}

export function requireInt(value, field, lo, hi) {
  if (typeof value !== "number" || !Number.isInteger(value)) throw invalid(`${field}: not an integer`);
  if (value < lo || value > hi) throw invalid(`${field}: out of range ${value}`);
  return value;
}

export function samplingLimit(charsetSize) {
  if (!(charsetSize >= 2 && charsetSize <= 94)) {
    throw new OnePassError("INVALID_POLICY", `charset size ${charsetSize} out of 2..94`);
  }
  return Math.floor(256 / charsetSize) * charsetSize;
}

export function validateCharset(charset) {
  if (typeof charset !== "string") throw new OnePassError("INVALID_POLICY", "charset: not a string");
  if (charset.length < 2 || charset.length > 94) {
    throw new OnePassError("INVALID_POLICY", `charset: length ${charset.length} out of 2..94`);
  }
  const seen = new Set();
  for (const ch of charset) {
    const code = ch.codePointAt(0);
    if (code < 0x21 || code > 0x7e) {
      throw new OnePassError("INVALID_POLICY",
        `charset: char U+${code.toString(16).toUpperCase().padStart(4, "0")} is not ASCII 0x21-0x7E`);
    }
    if (seen.has(ch)) throw new OnePassError("INVALID_POLICY",
      `charset: duplicate char U+${code.toString(16).toUpperCase().padStart(4, "0")}`);
    seen.add(ch);
  }
  return charset;
}

export function validatePolicy(charset, length, requiredMask) {
  if (typeof requiredMask !== "number" || !Number.isInteger(requiredMask)
    || requiredMask < 0 || requiredMask > MASKS) {
    throw new OnePassError("INVALID_POLICY", `requiredMask out of range: ${String(requiredMask)}`);
  }
  const bits = [0, 1, 2, 3].filter((bit) => requiredMask & (1 << bit));
  if (length < bits.length) {
    throw new OnePassError("INVALID_POLICY", `length ${length} < required classes ${bits.length}`);
  }
  for (const bit of bits) {
    let present = false;
    for (const ch of charset) {
      if (CLASS_CHARS[bit].includes(ch)) {
        present = true;
        break;
      }
    }
    // 与 Python 参考实现保持完全一致的错误文本，便于跨实现逐字节比对
    if (!present) throw new OnePassError("INVALID_POLICY", `charset lacks class bit${bit} required by mask ${requiredMask}`);
  }
}

export function satisfies(password, requiredMask) {
  if (requiredMask === 0) return true;
  for (let bit = 0; bit < 4; bit += 1) {
    if (!(requiredMask & (1 << bit))) continue;
    let found = false;
    for (const ch of password) {
      if (CLASS_CHARS[bit].includes(ch)) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

/** Context = LP(siteId) || LP(accountId) || U32(revision) || U32(length) || LP(charset) || BYTE(mask)。 */
export function buildContext({ siteBytes, accountBytes, revision, length, charset, requiredMask }) {
  return concatBytes(
    lp(siteBytes),
    lp(accountBytes),
    u32(revision),
    u32(length),
    lp(encoder.encode(charset)),
    new Uint8Array([requiredMask]),
  );
}

async function importHmacKey(k) {
  return crypto.subtle.importKey("raw", k, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

/** B_i = HMAC-SHA256(K, U32(i) || Label || 0x00 || Context || U32(L_bits))。 */
export async function hmacBlock(keyHandle, counter, labelBytes, contextBytes) {
  const message = concatBytes(u32(counter), labelBytes, new Uint8Array([0]), contextBytes, u32(STREAM_L_BITS));
  return new Uint8Array(await crypto.subtle.sign("HMAC", keyHandle, message));
}

/**
 * 按需产生 Counter Mode 字节流，并施加 1 MiB 硬预算。
 * record=true 时保留已消费字节，用于黄金向量；产品路径不应开启。
 */
function createByteStream(keyHandle, labelBytes, contextBytes, record) {
  let counter = 1;
  let block = null;
  let offset = 32;
  let firstBlock = null;
  let produced = 0;
  const chunks = [];
  return {
    get firstBlock() {
      return firstBlock;
    },
    get bytesProduced() {
      return produced;
    },
    get consumed() {
      return record ? concatBytes(...chunks) : null;
    },
    async nextByte() {
      if (produced >= STREAM_MAX_BYTES) {
        throw new OnePassError("POLICY_EXHAUSTED", "byte budget reached",
          { reason: "byte_limit", bytesConsumed: produced });
      }
      if (offset >= 32) {
        block = await hmacBlock(keyHandle, counter, labelBytes, contextBytes);
        if (counter === 1) firstBlock = block;
        counter += 1;
        offset = 0;
      }
      const value = block[offset];
      offset += 1;
      produced += 1;
      if (record) chunks.push(new Uint8Array([value]));
      return value;
    },
  };
}

/**
 * 采样核心。source 只需实现 `nextByte(): Promise<number>` 与 `bytesProduced` 计数，
 * 因此边界测试可注入确定字节序列，而不经过 HMAC。
 */
export async function samplePasswordFromSource(source, length, charset, requiredMask) {
  const n = charset.length;
  const limit = samplingLimit(n);
  let attempts = 0;
  while (attempts < MAX_ATTEMPTS) {
    attempts += 1;
    let candidate = "";
    while (candidate.length < length) {
      const raw = await source.nextByte();
      if (raw < limit) candidate += charset[raw % n];
    }
    if (satisfies(candidate, requiredMask)) {
      return { password: candidate, attempts, bytesConsumed: source.bytesProduced };
    }
  }
  throw new OnePassError("POLICY_EXHAUSTED", "attempt budget reached",
    { reason: "attempt_limit", bytesConsumed: source.bytesProduced, attempts });
}

/**
 * 供测试直接创建 HMAC 字节流（跨块/计数器语义验证）。
 * record=true 时保留已消费字节。
 */
export async function createHmacStream(k, contextBytes, options = {}) {
  const keyHandle = await importHmacKey(k);
  return createByteStream(keyHandle, encoder.encode(LABEL_TEXT), contextBytes,
    options.record === true);
}

function validateSalt(salt) {
  if (typeof salt === "string") throw invalid("profileSalt: must be bytes, decode Base64url first");
  if (!(salt instanceof Uint8Array)) throw invalid("profileSalt: not bytes");
  if (salt.length !== 16) throw invalid(`profileSalt: ${salt.length} bytes, expected 16`);
  return new Uint8Array(salt);
}

/**
 * 端到端派生。kdf 由调用方注入：
 *   async ({password, salt, m_kib, t, p, hashLen}) => Uint8Array(32)
 * 返回完整中间值（仅供测试/向量生成）；产品路径请用 generatePassword()。
 */
export async function derive(input, kdf, options = {}) {
  if (typeof kdf !== "function") throw invalid("kdf: not a function");
  const {
    masterPassword, profileSalt, siteId, accountId = "", revision = 0,
    length = 16, charset = PRESETS.common72, requiredMask = 15,
    m_kib = 65536, t = 3, p = 1,
  } = input;

  // 顺序与 Python 参考实现保持一致，便于差异测试直接对比错误码/消息
  const master = normalizeText(masterPassword, "masterPassword",
    MAX_MASTER_RAW_UTF16_UNITS, MAX_MASTER_BYTES, false);
  const site = normalizeText(siteId, "siteId", MAX_ID_RAW_UTF16_UNITS, MAX_ID_BYTES, false);
  const account = normalizeText(accountId, "accountId", MAX_ID_RAW_UTF16_UNITS, MAX_ID_BYTES, true);
  const revisionV = requireInt(revision, "revision", 0, 0xffffffff);
  const lengthV = requireInt(length, "length", LENGTH_MIN, LENGTH_MAX);
  const charsetV = validateCharset(charset);
  const salt = validateSalt(profileSalt);
  for (const [name, value, lo] of [["m_kib", m_kib, 8], ["t", t, 1], ["p", p, 1]]) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < lo) {
      throw invalid(`${name}: invalid ${String(value)}`);
    }
  }
  validatePolicy(charsetV, lengthV, requiredMask);

  const k = new Uint8Array(await kdf({
    password: master.bytes, salt, m_kib, t, p, hashLen: 32,
  }));
  if (k.length !== 32) throw new OnePassError("KDF_FAILED", `kdf returned ${k.length} bytes`);

  const labelBytes = encoder.encode(LABEL_TEXT);
  const context = buildContext({
    siteBytes: site.bytes, accountBytes: account.bytes, revision: revisionV,
    length: lengthV, charset: charsetV, requiredMask,
  });
  const keyHandle = await importHmacKey(k);
  const source = createByteStream(keyHandle, labelBytes, context, options.record === true);
  const sampled = await samplePasswordFromSource(source, lengthV, charsetV, requiredMask);

  let streamDigestHex = null;
  if (options.record === true) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", source.consumed));
    streamDigestHex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  return {
    protocolId: PROTOCOL_DRAFT_ID,
    params: { m_kib, t, p, hashLen: 32 },
    normalized: {
      masterPasswordNfc: master.nfc,
      siteIdNfc: site.nfc,
      accountIdNfc: account.nfc,
      revision: revisionV,
      length: lengthV,
      charset: charsetV,
      requiredMask,
    },
    masterPasswordUtf8: master.bytes,
    profileSalt: salt,
    k,
    label: labelBytes,
    context,
    firstBlock: source.firstBlock,
    streamDigestHex,
    password: sampled.password,
    attempts: sampled.attempts,
    bytesConsumed: sampled.bytesConsumed,
  };
}

/** 产品路径：只返回密码与轻量计数，不保留 K/Context/流。 */
export async function generatePassword(input, kdf) {
  const trace = await derive(input, kdf, { record: false });
  return { password: trace.password, attempts: trace.attempts, bytesConsumed: trace.bytesConsumed };
}

// ---------------------------------------------------------------------------
// Base64url 与 Profile 指纹（§6.1 / §6.3）
// ---------------------------------------------------------------------------
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function b64urlEncode(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 只接受合法字符与确切解码长度；重新编码必须与输入一致。 */
export function b64urlDecodeStrict(text) {
  if (typeof text !== "string") throw invalid("base64url: not a string");
  for (const ch of text) {
    if (!B64URL.includes(ch)) throw invalid("base64url: illegal character");
  }
  if (text.length % 4 === 1) throw invalid("base64url: impossible length");
  const padded = text + "=".repeat((4 - (text.length % 4)) % 4);
  let data;
  try {
    data = Uint8Array.from(atob(padded.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  } catch (err) {
    throw invalid(`base64url: ${err.message}`);
  }
  if (b64urlEncode(data) !== text) throw invalid("base64url: non-canonical encoding");
  return data;
}

/** §6.3 二进制 Profile 结构。 */
export function profileBytes({ protocol, salt, domainRule, length, charset, requiredMask }) {
  return concatBytes(
    lp(encoder.encode("onepass-profile-fingerprint-v1")),
    lp(encoder.encode(protocol)),
    lp(salt),
    lp(encoder.encode(domainRule)),
    u32(length),
    lp(encoder.encode(charset)),
    new Uint8Array([requiredMask]),
  );
}

export async function profileFingerprint(args) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", profileBytes(args)));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

export function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
