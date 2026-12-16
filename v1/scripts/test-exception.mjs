/**
 * Exception 元数据自包含性单元测试（Stage 3 §三-C）。
 *
 * 重点：任何影响密码结果的字段都不得从“当前配置”补齐；kdf 出现即必须等于固定值。
 * 用法：node scripts/test-exception.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  EXCEPTION_MAX_BYTES,
  EXCEPTION_PROTOCOL,
  buildExceptionDocument,
  parseExceptionMetadata,
} from "../src/lib/exception.mjs";
import { KDF_FIXED } from "../src/crypto/kdf.mjs";

const CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";

function baseDoc(overrides = {}) {
  return {
    protocol: EXCEPTION_PROTOCOL,
    profileSalt: "AAECAwQFBgcICQoLDA0ODw",
    siteId: "example.com",
    accountId: "",
    revision: 0,
    length: 16,
    charset: CHARSET,
    requiredMask: 15,
    kdf: { m_kib: 65536, t: 3, p: 1, hash_len: 32 },
    appVersion: "1.0.0",
    ...overrides,
  };
}

function parse(overrides) {
  return parseExceptionMetadata(JSON.stringify(baseDoc(overrides)));
}

function expectError(fn, code, pattern) {
  assert.throws(fn, (error) => {
    assert.equal(error.code, code, `期望错误码 ${code}，实际 ${error.code}：${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

test("合法元数据：字段原样返回，kdf 为固定值", () => {
  const parsed = parse();
  assert.equal(parsed.metadata.protocol, EXCEPTION_PROTOCOL);
  assert.equal(parsed.metadata.siteId, "example.com");
  assert.equal(parsed.metadata.accountId, "");
  assert.equal(parsed.metadata.revision, 0);
  assert.equal(parsed.metadata.length, 16);
  assert.equal(parsed.metadata.requiredMask, 15);
  assert.deepEqual(parsed.metadata.kdf, {
    m_kib: KDF_FIXED.m_kib,
    t: KDF_FIXED.t,
    p: KDF_FIXED.p,
    hashLen: KDF_FIXED.hash_len,
  });
  assert.equal(parsed.saltHex, "000102030405060708090a0b0c0d0e0f");
  assert.deepEqual(parsed.notes, []);
});

test("自包含：缺少任何影响密码结果的字段都必须报错，绝不回退到当前配置", () => {
  expectError(() => parse({ accountId: undefined }), "INVALID_METADATA", /accountId/);
  expectError(() => parse({ siteId: undefined }), "INVALID_METADATA", /siteId/);
  expectError(() => parse({ revision: undefined }), "INVALID_METADATA", /revision/);
  expectError(() => parse({ length: undefined }), "INVALID_METADATA", /length/);
  expectError(() => parse({ charset: undefined }), "INVALID_METADATA", /charset/);
  expectError(() => parse({ requiredMask: undefined }), "INVALID_METADATA", /requiredMask/);
  expectError(() => parse({ profileSalt: undefined }), "INVALID_METADATA", /profileSalt/);
});

test("自包含：accountId 必须显式给出（空字符串可以，缺失不可以）", () => {
  expectError(() => parse({ accountId: null }), "INVALID_METADATA", /accountId/);
  assert.equal(parse({ accountId: "alice" }).metadata.accountId, "alice");
});

test("kdf：缺省允许并提示按固定参数处理", () => {
  const parsed = parse({ kdf: undefined });
  assert.deepEqual(parsed.metadata.kdf, {
    m_kib: 65536,
    t: 3,
    p: 1,
    hashLen: 32,
  });
  assert.ok(parsed.notes.some((note) => /未携带 kdf/.test(note)));
});

test("kdf：出现时必须是固定值，否则明确拒绝", () => {
  expectError(
    () => parse({ kdf: { m_kib: 131072, t: 3, p: 1, hash_len: 32 } }),
    "UNSUPPORTED_PROTOCOL",
    /例外元数据/,
  );
  expectError(() => parse({ kdf: { m_kib: 65536, t: 4, p: 1, hash_len: 32 } }), "UNSUPPORTED_PROTOCOL");
  expectError(() => parse({ kdf: { m_kib: 65536, t: 3, p: 1, hash_len: 32, salt: "x" } }), "INVALID_METADATA");
  assert.equal(parse({ kdf: { m_kib: 65536, t: 3, p: 1, hash_len: 32 } }).metadata.kdf.m_kib, 65536);
});

test("协议与字段白名单：不匹配或未知字段必须拒绝", () => {
  expectError(() => parse({ protocol: "onepass-modern-v2" }), "UNSUPPORTED_PROTOCOL", /v2/);
  expectError(() => parse({ extra: 1 }), "INVALID_METADATA", /未知字段/);
  assert.ok(parse({ protocol: undefined }).notes.some((note) => /未声明 protocol/.test(note)));
});

test("输入形状：空值 / 非 JSON / 非对象 / 超长都必须拒绝", () => {
  expectError(() => parseExceptionMetadata(""), "INVALID_METADATA", /为空/);
  expectError(() => parseExceptionMetadata("   "), "INVALID_METADATA", /为空/);
  expectError(() => parseExceptionMetadata("{oops"), "INVALID_METADATA", /合法 JSON/);
  expectError(() => parseExceptionMetadata("[]"), "INVALID_METADATA", /根节点/);
  expectError(() => parseExceptionMetadata('"text"'), "INVALID_METADATA", /根节点/);
  const huge = JSON.stringify(baseDoc({ appVersion: "x".repeat(EXCEPTION_MAX_BYTES) }));
  expectError(() => parseExceptionMetadata(huge), "INVALID_METADATA", /字节上限/);
});

test("字段取值：salt / revision / length / mask / charset 边界", () => {
  expectError(() => parse({ profileSalt: "AAAA" }), "INVALID_METADATA", /16 字节/);
  expectError(() => parse({ profileSalt: "not base64url!" }), "INVALID_METADATA");
  expectError(() => parse({ revision: -1 }), "INVALID_METADATA", /revision/);
  expectError(() => parse({ revision: 1.5 }), "INVALID_METADATA", /revision/);
  expectError(() => parse({ length: 0 }), "INVALID_METADATA", /length/);
  expectError(() => parse({ length: 129 }), "INVALID_METADATA", /length/);
  expectError(() => parse({ requiredMask: 16 }), "INVALID_METADATA", /requiredMask/);
  expectError(() => parse({ charset: "abc", length: 3, requiredMask: 15 }), "INVALID_METADATA", /策略非法/);
  expectError(() => parse({ siteId: "   " }), "INVALID_METADATA", /siteId/);
  assert.equal(parse({ length: 128, charset: CHARSET }).metadata.length, 128);
});

test("解析是纯函数：同一输入多次解析结果一致，且不读取任何外部状态", () => {
  const text = JSON.stringify(baseDoc());
  assert.deepEqual(parseExceptionMetadata(text), parseExceptionMetadata(text));
});

function buildParams(overrides = {}) {
  return {
    saltB64: "AAECAwQFBgcICQoLDA0ODw",
    siteId: "example.com",
    accountId: "alice",
    revision: 3,
    length: 16,
    charset: CHARSET,
    requiredMask: 15,
    ...overrides,
  };
}

test("buildExceptionDocument：组装出恰好 9 个键，JSON 键顺序固定且不泄露入参多余字段", () => {
  const params = {
    ...buildParams(),
    protocol: "not-a-protocol",
    source: "default",
    domainRule: "unused",
  };
  const doc = buildExceptionDocument(params, "1.0.0");
  const expected = {
    protocol: EXCEPTION_PROTOCOL,
    profileSalt: "AAECAwQFBgcICQoLDA0ODw",
    siteId: "example.com",
    accountId: "alice",
    revision: 3,
    length: 16,
    charset: CHARSET,
    requiredMask: 15,
    appVersion: "1.0.0",
  };
  assert.deepEqual(doc, expected);
  assert.equal(JSON.stringify(doc), JSON.stringify(expected));
  assert.deepEqual(Object.keys(doc), [
    "protocol",
    "profileSalt",
    "siteId",
    "accountId",
    "revision",
    "length",
    "charset",
    "requiredMask",
    "appVersion",
  ]);
});

test("buildExceptionDocument：siteId 首尾空格、内部空格与组合字符原样保留（不 trim、不规范化）", () => {
  const raw = "   exa\u0301mple.com  内部 空格 \t";
  const doc = buildExceptionDocument(buildParams({ siteId: raw, accountId: "  bob " }), "1.0.0");
  assert.equal(doc.siteId, raw);
  assert.notEqual(doc.siteId, raw.trim());
  assert.notEqual(doc.siteId, raw.normalize("NFC"));
  assert.equal(doc.accountId, "  bob ");
});

test("buildExceptionDocument：appVersion 缺省或为空串时为 \"\"，边界值原样保留", () => {
  const params = buildParams({ accountId: "", revision: 0, requiredMask: 0 });
  const noVersion = buildExceptionDocument(params);
  assert.equal(noVersion.appVersion, "");
  assert.equal(noVersion.accountId, "");
  assert.equal(noVersion.revision, 0);
  assert.equal(noVersion.requiredMask, 0);
  assert.equal(buildExceptionDocument(params, "").appVersion, "");
  assert.equal(buildExceptionDocument(params, undefined).appVersion, "");
  assert.equal(
    JSON.stringify(buildExceptionDocument(params, "")),
    JSON.stringify(buildExceptionDocument(params)),
  );
});

test("buildExceptionDocument：不修改入参对象，每次返回独立新对象", () => {
  const params = buildParams({ siteId: "  example.com  " });
  const snapshot = structuredClone(params);
  const first = buildExceptionDocument(params, "1.0.0");
  const second = buildExceptionDocument(params, "1.0.0");
  assert.deepEqual(params, snapshot);
  assert.notEqual(first, params);
  assert.notEqual(first, second);
  assert.deepEqual(first, second);
});
