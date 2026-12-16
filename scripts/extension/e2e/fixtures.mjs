/**
 * 扩展 E2E 测试夹具：全部为虚构测试数据，禁止替换为真实主密码/KDBX。
 *
 * 期望值一律来自 V1 真实实现（v1/src/crypto/protocol.mjs、v1/src/lib/*），
 * 不在测试里另写一套算法或硬编码猜测密码。
 */
import { fileURLToPath } from "node:url";
import {
  PRESETS,
  b64urlDecodeStrict,
  b64urlEncode,
  profileFingerprint,
} from "../../../v1/src/crypto/protocol.mjs";
import { buildExceptionDocument } from "../../../v1/src/lib/exception.mjs";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export const PROTOCOL_ID = "onepass-modern-v1";
export const DOMAIN_RULE_ID = "modern-domain-v1";
export const APP_VERSION = "1.1.0";

export const GOLDEN_SALT_B64 = "AAECAwQFBgcICQoLDA0ODw"; // 字节 0..15
/**
 * Salt B：TEST_PLAN 中的虚构 16 字节（字节 1..16）。
 * 注意：任务下发材料示例 "BwgNEhUaHSAnKi0wMzY5PEA" 实际解码为 17 字节，
 * parseExceptionMetadata 会以 INVALID_METADATA 拒绝；这里改用合法 16 字节版本。
 */
export const OTHER_SALT_B64 = "AQIDBAUGBwgJCgsMDQ4PEA";
/**
 * Salt C：仅用于全局配置 B（A23 的备份增加断言）。
 * 与例外夹具使用的 Salt B 区分，避免 A12 检查“Salt B 不落盘”时被全局备份干扰。
 */
export const ALT_CONFIG_SALT_B64 = "ICEiIyQlJicoKSorLC0uLw"; // 字节 0x20..0x2f
export const GOLDEN_MASTER = "test-only-master-🔒";
export const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";
export const GOLDEN_FINGERPRINT = "F5C5-70C8-9E20";
export const GOLDEN_KDF = { m_kib: 65536, t: 3, p: 1, hash_len: 32 };

export function goldenDefaults() {
  return { length: 16, charset: PRESETS.common72, requiredMask: 15 };
}

/** 计算与 V1 一致的默认指纹（异步，V1 profileFingerprint 是 async）。 */
export async function computeFingerprint({ saltB64, defaults, domainRule = DOMAIN_RULE_ID }) {
  const salt = b64urlDecodeStrict(saltB64);
  if (salt.length !== 16) throw new Error(`Salt 必须为 16 字节，实际 ${salt.length}`);
  return profileFingerprint({
    protocol: PROTOCOL_ID,
    salt,
    domainRule,
    length: defaults.length,
    charset: defaults.charset,
    requiredMask: defaults.requiredMask,
  });
}

/** 构造 V1 全局配置文件（onepass.v1.global）对象。 */
export async function buildGlobalFixture({ name, saltB64 = GOLDEN_SALT_B64, defaults = goldenDefaults() } = {}) {
  return {
    schema: "onepass.v1.global",
    exportedAt: new Date().toISOString(),
    app: { protocol: PROTOCOL_ID, domainRule: DOMAIN_RULE_ID, version: APP_VERSION },
    kdf: { ...GOLDEN_KDF },
    profile: {
      name,
      protocol: PROTOCOL_ID,
      saltB64,
      domainRule: DOMAIN_RULE_ID,
      defaults: { ...defaults },
      fingerprint: await computeFingerprint({ saltB64, defaults }),
    },
  };
}

/** 夹具 A：官方 GV-001 / PF-001 参数。 */
export async function buildGlobalA() {
  return buildGlobalFixture({ name: "测试配置 A（虚构夹具）" });
}

/** 夹具 B：不同 Salt 与默认规则，用于“更新配置/备份增加”类断言。 */
export async function buildGlobalB() {
  return buildGlobalFixture({
    name: "测试配置 B（虚构夹具）",
    saltB64: ALT_CONFIG_SALT_B64,
    defaults: { length: 24, charset: PRESETS.alphanumeric, requiredMask: 7 },
  });
}

/** 例外参数文档（9 键）：Salt B，siteId 同时含首尾空白与内部空格，用于验证“不 trim”。 */
export function buildExceptionBDoc() {
  return buildExceptionDocument(
    {
      saltB64: OTHER_SALT_B64,
      siteId: "  exa mple.com  ",
      accountId: "acct-7",
      revision: 7,
      length: 20,
      charset: PRESETS.common72,
      requiredMask: 15,
    },
    APP_VERSION,
  );
}

/** 例外参数 JSON 文本（导入文件内容）。 */
export function buildExceptionBText() {
  return `${JSON.stringify(buildExceptionBDoc(), null, 2)}\n`;
}

/** A04 手动站点语料；手动模式应只 trim 两侧空白，不解析域名、不 NFC、不折叠大小写。 */
export const SITE_CORPUS = [
  { key: "plain", input: "example.com", expectedSiteId: "example.com", note: "普通域名" },
  { key: "trim", input: " example.com ", expectedSiteId: "example.com", note: "首尾 ASCII 空白应 trim" },
  { key: "inner-space", input: "exa mple.com", expectedSiteId: "exa mple.com", note: "内部空格保留（手动模式非域名输入）" },
  { key: "decomposed", input: "e\u0301xample.com", expectedSiteId: "e\u0301xample.com", note: "Unicode 组合字符（NFC 前）" },
  { key: "precomposed", input: "\u00e9xample.com", expectedSiteId: "\u00e9xample.com", note: "Unicode 预组合字符（NFC 后）" },
  { key: "case", input: "Example.COM", expectedSiteId: "Example.COM", note: "大小写差异应保留" },
  { key: "manual-id", input: "keepass-personal-vault", expectedSiteId: "keepass-personal-vault", note: "手动非域名标识" },
];

/** A07 自动模式（localhost 无需确认）参考站点。 */
export const LOCALHOST_SITE = { key: "localhost", input: "localhost", expectedSiteId: "localhost" };

/**
 * A06 特殊规则组合。
 * allowedClicks 为需要额外点击为 allowed 的类别按钮（清除对应必含位）。
 */
export const RULE_CASES = [
  {
    key: "digits32-mask0",
    title: "length 32 + digits10 + mask 0",
    preset: "digits10",
    length: 32,
    allowedClicks: ["digits"],
    expectedMask: 0,
    expectedCharset: PRESETS.digits,
  },
  {
    key: "alnum12-mask1",
    title: "length 12 + alnum62 + mask 1",
    preset: "alnum62",
    length: 12,
    allowedClicks: ["upper", "digits"],
    expectedMask: 1,
    expectedCharset: PRESETS.alphanumeric,
  },
  {
    key: "ascii24-mask15",
    title: "length 24 + ascii94 + mask 15",
    preset: "ascii94",
    length: 24,
    allowedClicks: [],
    expectedMask: 15,
    expectedCharset: PRESETS.ascii94,
  },
];

/** 生成非法全局文件夹具（用于 A13）；全部应被拒绝，不得修改当前配置。 */
export async function buildInvalidGlobalFiles() {
  const validA = await buildGlobalA();
  const tooLarge = `${JSON.stringify(validA)}${" ".repeat(17 * 1024)}`;
  const badSalt = structuredClone(validA);
  badSalt.profile.saltB64 = b64urlEncode(new Uint8Array(17).fill(9));
  const missingProfile = {
    schema: validA.schema,
    exportedAt: validA.exportedAt,
    app: validA.app,
    kdf: validA.kdf,
  };
  const unknownSchema = { ...structuredClone(validA), schema: "onepass.v9.unknown" };
  const secretField = structuredClone(validA);
  secretField.profile.masterPassword = "should-never-be-accepted";
  const badDefaults = structuredClone(validA);
  badDefaults.profile.defaults.length = 0;
  return [
    { name: "not-json.json", label: "错误 JSON", text: "{ this is not valid json" },
    { name: "unknown-schema.json", label: "未知 schema", text: JSON.stringify(unknownSchema, null, 2) },
    { name: "missing-profile.json", label: "字段缺失", text: JSON.stringify(missingProfile, null, 2) },
    { name: "too-large.json", label: "超过 16 KiB", text: tooLarge },
    { name: "bad-salt.json", label: "Salt 长度非法", text: JSON.stringify(badSalt, null, 2) },
    { name: "secret-field.json", label: "含疑似秘密字段", text: JSON.stringify(secretField, null, 2) },
    { name: "bad-defaults.json", label: "默认规则非法", text: JSON.stringify(badDefaults, null, 2) },
  ];
}

/** 非法例外参数文件（用于 A13 generator 上传）；均应被拒绝且不进入例外模式。 */
export function buildInvalidExceptionFiles() {
  const valid = buildExceptionBDoc();
  const notJson = "{ not json";
  const wrongProtocol = JSON.stringify({ ...valid, protocol: "other-protocol" }, null, 2);
  const badSalt = JSON.stringify({ ...valid, profileSalt: "AAECAwQFBgcICQoLDA0ODwAA" }, null, 2);
  const missingSite = JSON.stringify({ ...valid, siteId: "   " }, null, 2);
  const unknownField = JSON.stringify({ ...valid, extra: "not-allowed" }, null, 2);
  return [
    { name: "exception-not-json.json", label: "错误 JSON", text: notJson },
    { name: "exception-wrong-protocol.json", label: "协议不匹配", text: wrongProtocol },
    { name: "exception-bad-salt.json", label: "Salt 长度非法", text: badSalt },
    { name: "exception-empty-site.json", label: "siteId 为空白", text: missingSite },
    { name: "exception-unknown-field.json", label: "未知字段", text: unknownField },
  ];
}

/** 验证夹具常量自身与 V1 一致（纯 Node，启动测试时调用）。 */
export async function verifyFixtureBasics() {
  const fingerprint = await computeFingerprint({ saltB64: GOLDEN_SALT_B64, defaults: goldenDefaults() });
  if (fingerprint !== GOLDEN_FINGERPRINT) {
    throw new Error(`夹具指纹与官方向量不一致：期望 ${GOLDEN_FINGERPRINT}，计算 ${fingerprint}`);
  }
  const altFingerprint = await computeFingerprint({
    saltB64: OTHER_SALT_B64,
    defaults: { length: 24, charset: PRESETS.alphanumeric, requiredMask: 7 },
  });
  const exc = buildExceptionBDoc();
  if (exc.profileSalt !== OTHER_SALT_B64) throw new Error("Salt B base64url 规范化后与预期不一致");
  return {
    goldenFingerprint: fingerprint,
    altFingerprint,
    saltALength: b64urlDecodeStrict(GOLDEN_SALT_B64).length,
    saltBLength: b64urlDecodeStrict(OTHER_SALT_B64).length,
    exceptionSiteId: exc.siteId,
    exceptionKeys: Object.keys(exc),
  };
}
