/**
 * Profile 数据层：schema、校验、存储、指纹、导入导出、缓存清点。
 *
 * 安全边界：
 *   - 这里只保存“站点/账号/生成策略/KDF 参数/随机 profileSalt”，绝不保存主密码或生成结果；
 *   - 存储结构损坏时不自动覆盖，交由界面提示用户显式处理（T07 验收点）；
 *   - 导入文件同样禁止出现任何疑似秘密字段，且逐条重算 Profile 指纹。
 */
import {
  PRESETS,
  b64urlDecodeStrict,
  b64urlEncode,
  profileFingerprint,
  validateCharset,
  validatePolicy,
  OnePassError,
} from "../crypto/protocol.mjs";
import type { KdfParams } from "./argon2";

export const STORE_KEY = "onepass.v1.store";
export const STORE_SCHEMA = "onepass.v1.store";
export const EXPORT_SCHEMA = "onepass.v1.export";
/** §6.2/§6.2 建议上限：原始导入 JSON 不超过 16 KiB。 */
export const MAX_IMPORT_BYTES = 16 * 1024;
export const PROTOCOL_ID = "onepass-modern-v1";
export const DOMAIN_RULE_ID = "modern-domain-v1";
export const APP_VERSION = "1.0.0";

export interface CharsetPreset {
  id: string;
  label: string;
  value: string;
}

export const CHARSET_PRESETS: readonly CharsetPreset[] = Object.freeze([
  { id: "digits", label: "数字（10）", value: PRESETS.digits as string },
  { id: "alphanumeric", label: "字母 + 数字（62）", value: PRESETS.alphanumeric as string },
  { id: "common72", label: "常用 72 字符", value: PRESETS.common72 as string },
  { id: "ascii94", label: "全部可打印 ASCII（94）", value: PRESETS.ascii94 as string },
  { id: "custom", label: "自定义字符集", value: "" },
]);

export const KDF_PRESETS = Object.freeze({
  // 只保留 V02 已实测的候选矩阵（设计文档 §6.3）：B / A / D。
  // 未实测的参数不得作为“可选预设”暴露（Stage 3 冻结时再决定最终值）。
  low: { label: "低内存 64 MiB / t=3 / p=1（矩阵 B）", m_kib: 65536, t: 3, p: 1 },
  recommended: { label: "推荐 64 MiB / t=3 / p=4（矩阵 A）", m_kib: 65536, t: 3, p: 4 },
  high: { label: "高强度 256 MiB / t=2 / p=1（矩阵 D）", m_kib: 262144, t: 2, p: 1 },
});

export type KdfPresetId = keyof typeof KDF_PRESETS;

export interface AccountRecord {
  accountId: string;
}

export interface Profile {
  id: string;
  name: string;
  siteInput: string;
  siteId: string;
  domainSource: "auto" | "manual";
  saltB64: string;
  accounts: AccountRecord[];
  revision: number;
  length: number;
  charsetId: string;
  charset: string;
  mask: number;
  kdf: KdfParams;
  kdfPreset: KdfPresetId | "custom";
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
}

export interface Preferences {
  activeProfileId: string | null;
  rememberMasterInSession: boolean;
}

export interface StoreV1 {
  schema: typeof STORE_SCHEMA;
  version: 1;
  profiles: Profile[];
  preferences: Preferences;
}

export interface LoadOutcome {
  store: StoreV1;
  corrupted: boolean;
  error: string | null;
}

/**
 * 秘密字段判定：只认“字段名本身就是秘密”的键，避免误伤
 * `preferences.rememberMasterInSession` 这类布尔配置。
 */
function isSecretKey(name: string): boolean {
  const lowered = name.toLowerCase();
  return (
    lowered === "master" ||
    lowered === "masterpassword" ||
    lowered === "password" ||
    lowered === "passwd" ||
    lowered === "secret" ||
    lowered === "secretkey" ||
    lowered === "token" ||
    lowered === "privatekey" ||
    lowered.endsWith("password") ||
    lowered.endsWith("passwd") ||
    lowered.endsWith("privatekey")
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function randomId(): string {
  return [...randomBytes(8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newSaltB64(): string {
  return b64urlEncode(randomBytes(16));
}

export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function emptyStore(): StoreV1 {
  return {
    schema: STORE_SCHEMA,
    version: 1,
    profiles: [],
    preferences: { activeProfileId: null, rememberMasterInSession: false },
  };
}

export function findPresetId(charset: string): string {
  const found = CHARSET_PRESETS.find((preset) => preset.value && preset.value === charset);
  return found ? found.id : "custom";
}

export function kdfPresetOf(kdf: KdfParams): KdfPresetId | "custom" {
  for (const [id, preset] of Object.entries(KDF_PRESETS)) {
    if (preset.m_kib === kdf.m_kib && preset.t === kdf.t && preset.p === kdf.p) return id as KdfPresetId;
  }
  return "custom";
}

export interface ProfileValidation {
  siteId: string;
  length: number;
  charset: string;
  mask: number;
  kdf: KdfParams;
}

/** 统一的输入校验；错误信息直接面向用户，不回显任何秘密。 */
export function validateProfileInput(input: ProfileValidation): void {
  if (input.siteId.trim() === "") throw new OnePassError("INVALID_INPUT", "Site ID 不能为空");
  if (utf8Length(input.siteId) > 1024) throw new OnePassError("INVALID_INPUT", "Site ID 超过 1024 字节");
  if (!Number.isInteger(input.length) || input.length < 1 || input.length > 128) {
    throw new OnePassError("INVALID_INPUT", "密码长度必须在 1–128 之间");
  }
  if (!Number.isInteger(input.mask) || input.mask < 0 || input.mask > 15) {
    throw new OnePassError("INVALID_INPUT", "必需字符类掩码必须在 0–15 之间");
  }
  validateCharset(input.charset);
  validatePolicy(input.charset, input.length, input.mask);
  const { m_kib, t, p } = input.kdf;
  if (![19456, 65536, 262144].includes(m_kib)) throw new OnePassError("INVALID_POLICY", "KDF 内存参数不在允许集合内");
  if (![1, 2, 3, 4, 5, 6].includes(t)) throw new OnePassError("INVALID_POLICY", "KDF 迭代次数不在允许集合内");
  if (![1, 2, 4].includes(p)) throw new OnePassError("INVALID_POLICY", "KDF 并行度不在允许集合内");
}

export async function computeProfileFingerprint(input: {
  saltB64: string;
  domainRule: string;
  length: number;
  charset: string;
  mask: number;
}): Promise<string> {
  const salt = b64urlDecodeStrict(input.saltB64);
  if (salt.length !== 16) throw new OnePassError("INVALID_INPUT", "profileSalt 必须为 16 字节");
  return profileFingerprint({
    protocol: PROTOCOL_ID,
    salt,
    domainRule: input.domainRule,
    length: input.length,
    charset: input.charset,
    requiredMask: input.mask,
  });
}

export async function buildProfile(args: {
  id?: string;
  name: string;
  siteInput: string;
  siteId: string;
  domainSource: "auto" | "manual";
  saltB64?: string;
  accounts: AccountRecord[];
  revision: number;
  length: number;
  charset: string;
  mask: number;
  kdf: KdfParams;
}): Promise<Profile> {
  validateProfileInput({ siteId: args.siteId, length: args.length, charset: args.charset, mask: args.mask, kdf: args.kdf });
  for (const account of args.accounts) {
    if (utf8Length(account.accountId) > 1024) throw new OnePassError("INVALID_INPUT", "账号 ID 超过 1024 字节");
  }
  const saltB64 = args.saltB64 ?? newSaltB64();
  const fingerprint = await computeProfileFingerprint({
    saltB64,
    domainRule: DOMAIN_RULE_ID,
    length: args.length,
    charset: args.charset,
    mask: args.mask,
  });
  const timestamp = nowIso();
  return {
    id: args.id ?? randomId(),
    name: args.name.trim() || args.siteId,
    siteInput: args.siteInput,
    siteId: args.siteId,
    domainSource: args.domainSource,
    saltB64,
    accounts: args.accounts.length > 0 ? args.accounts : [{ accountId: "" }],
    revision: Math.max(0, Math.trunc(args.revision)),
    length: Math.trunc(args.length),
    charsetId: findPresetId(args.charset),
    charset: args.charset,
    mask: Math.trunc(args.mask),
    kdf: { m_kib: args.kdf.m_kib, t: args.kdf.t, p: args.kdf.p },
    kdfPreset: kdfPresetOf(args.kdf),
    fingerprint,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function assertNoSecretKeys(value: unknown, path = "root"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecretKeys(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretKey(key)) {
        throw new OnePassError("INVALID_INPUT", `配置中出现疑似秘密字段：${path}.${key}`);
      }
      assertNoSecretKeys(child, `${path}.${key}`);
    }
  }
}

/** 只保留白名单字段，避免界面数据或历史字段被顺手写进存储。 */
export function sanitizeProfile(profile: Profile): Profile {
  return {
    id: String(profile.id),
    name: String(profile.name),
    siteInput: String(profile.siteInput ?? ""),
    siteId: String(profile.siteId),
    domainSource: profile.domainSource === "manual" ? "manual" : "auto",
    saltB64: String(profile.saltB64),
    accounts: profile.accounts.map((account) => ({ accountId: String(account.accountId ?? "") })),
    revision: Math.max(0, Math.trunc(Number(profile.revision) || 0)),
    length: Math.trunc(Number(profile.length) || 0),
    charsetId: String(profile.charsetId ?? "custom"),
    charset: String(profile.charset),
    mask: Math.trunc(Number(profile.mask) || 0),
    kdf: { m_kib: Number(profile.kdf?.m_kib), t: Number(profile.kdf?.t), p: Number(profile.kdf?.p) },
    kdfPreset: profile.kdfPreset ?? "custom",
    fingerprint: String(profile.fingerprint ?? ""),
    createdAt: String(profile.createdAt ?? nowIso()),
    updatedAt: String(profile.updatedAt ?? nowIso()),
  };
}

export function validateStore(value: unknown): StoreV1 {
  if (!value || typeof value !== "object") throw new OnePassError("INVALID_INPUT", "配置根节点不是对象");
  const raw = value as Partial<StoreV1>;
  if (raw.schema !== STORE_SCHEMA) throw new OnePassError("INVALID_INPUT", `未知的配置 schema：${String(raw.schema)}`);
  if (raw.version !== 1) throw new OnePassError("INVALID_INPUT", `未知的配置版本：${String(raw.version)}`);
  if (!Array.isArray(raw.profiles)) throw new OnePassError("INVALID_INPUT", "profiles 不是数组");
  const profiles = raw.profiles.map((profile) => {
    if (!profile || typeof profile !== "object") throw new OnePassError("INVALID_INPUT", "profile 不是对象");
    const item = sanitizeProfile(profile as Profile);
    validateProfileInput({ siteId: item.siteId, length: item.length, charset: item.charset, mask: item.mask, kdf: item.kdf });
    if (b64urlDecodeStrict(item.saltB64).length !== 16) throw new OnePassError("INVALID_INPUT", "profileSalt 损坏");
    return item;
  });
  const prefs = raw.preferences ?? { activeProfileId: null, rememberMasterInSession: false };
  return {
    schema: STORE_SCHEMA,
    version: 1,
    profiles,
    preferences: {
      activeProfileId: typeof prefs.activeProfileId === "string" ? prefs.activeProfileId : null,
      rememberMasterInSession: prefs.rememberMasterInSession === true,
    },
  };
}

export function loadStore(): LoadOutcome {
  let text: string | null = null;
  try {
    text = localStorage.getItem(STORE_KEY);
  } catch (error) {
    return { store: emptyStore(), corrupted: true, error: `无法读取本地存储：${(error as Error).message}` };
  }
  if (!text) return { store: emptyStore(), corrupted: false, error: null };
  try {
    return { store: validateStore(JSON.parse(text)), corrupted: false, error: null };
  } catch (error) {
    // 损坏时不覆盖：保留原始文本，等待用户导出/重置。
    return { store: emptyStore(), corrupted: true, error: (error as Error).message };
  }
}

export function saveStore(store: StoreV1): void {
  assertNoSecretKeys(store);
  const payload = JSON.stringify({
    schema: STORE_SCHEMA,
    version: 1,
    profiles: store.profiles.map(sanitizeProfile),
    preferences: store.preferences,
  });
  try {
    localStorage.setItem(STORE_KEY, payload);
  } catch (error) {
    throw new OnePassError("STORAGE_FAILED", `写入本地存储失败：${(error as Error).message}`);
  }
}

export function exportDocument(store: StoreV1): string {
  return JSON.stringify(
    {
      schema: EXPORT_SCHEMA,
      exportedAt: nowIso(),
      app: { protocol: PROTOCOL_ID, domainRule: DOMAIN_RULE_ID, version: APP_VERSION },
      profiles: store.profiles.map(sanitizeProfile),
      preferences: { rememberMasterInSession: store.preferences.rememberMasterInSession },
    },
    null,
    2,
  );
}

export interface ImportOutcome {
  profiles: Profile[];
  skipped: string[];
  fingerprintIssues: { id: string; expected: string; actual: string }[];
}

export async function importDocument(text: string, existing: Profile[]): Promise<ImportOutcome> {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    throw new OnePassError("INVALID_INPUT", `导入文件超过 ${MAX_IMPORT_BYTES} 字节上限`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OnePassError("INVALID_INPUT", "导入文件不是合法 JSON");
  }
  assertNoSecretKeys(parsed);
  if (!parsed || typeof parsed !== "object") throw new OnePassError("INVALID_INPUT", "导入文件根节点不是对象");
  const doc = parsed as { schema?: string; profiles?: unknown };
  if (doc.schema !== EXPORT_SCHEMA) throw new OnePassError("INVALID_INPUT", `不支持的导入 schema：${String(doc.schema)}`);
  const app = (parsed as { app?: unknown }).app;
  if (!app || typeof app !== "object") throw new OnePassError("UNSUPPORTED_PROTOCOL", "导入文件缺少 app 元数据");
  const appMeta = app as { protocol?: unknown; domainRule?: unknown; version?: unknown };
  if (appMeta.protocol !== PROTOCOL_ID) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的协议：${String(appMeta.protocol)}（本实现只接受 ${PROTOCOL_ID}）`);
  }
  if (appMeta.domainRule !== DOMAIN_RULE_ID) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的域名规则：${String(appMeta.domainRule)}（只接受 ${DOMAIN_RULE_ID}）`);
  }
  if (appMeta.version !== APP_VERSION) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的文档版本：${String(appMeta.version)}（只接受 ${APP_VERSION}）`);
  }
  const unknownTopKeys = Object.keys(parsed as Record<string, unknown>).filter(
    (key) => !["schema", "exportedAt", "app", "profiles", "preferences"].includes(key),
  );
  if (unknownTopKeys.length > 0) throw new OnePassError("INVALID_METADATA", `未知顶层字段：${unknownTopKeys.join(", ")}`);
  if (!Array.isArray(doc.profiles)) throw new OnePassError("INVALID_INPUT", "导入文件缺少 profiles 数组");

  const usedIds = new Set(existing.map((profile) => profile.id));
  const profiles: Profile[] = [];
  const skipped: string[] = [];
  const fingerprintIssues: ImportOutcome["fingerprintIssues"] = [];

  for (const raw of doc.profiles) {
    let profile: Profile;
    try {
      if (!raw || typeof raw !== "object") throw new Error("条目不是对象");
      const unknownProfileKeys = Object.keys(raw as Record<string, unknown>).filter(
        (key) =>
          ![
            "id", "name", "siteInput", "siteId", "domainSource", "saltB64", "accounts", "revision", "length",
            "charsetId", "charset", "mask", "kdf", "kdfPreset", "fingerprint", "createdAt", "updatedAt",
          ].includes(key),
      );
      if (unknownProfileKeys.length > 0) throw new Error(`未知字段：${unknownProfileKeys.join(", ")}`);
      profile = sanitizeProfile(raw as Profile);
      validateProfileInput({ siteId: profile.siteId, length: profile.length, charset: profile.charset, mask: profile.mask, kdf: profile.kdf });
      if (b64urlDecodeStrict(profile.saltB64).length !== 16) throw new Error("profileSalt 必须为 16 字节");
    } catch (error) {
      skipped.push(`无效条目：${(error as Error).message}`);
      continue;
    }
    const actual = await computeProfileFingerprint({
      saltB64: profile.saltB64,
      domainRule: DOMAIN_RULE_ID,
      length: profile.length,
      charset: profile.charset,
      mask: profile.mask,
    });
    if (profile.fingerprint && profile.fingerprint.toUpperCase() !== actual.toUpperCase()) {
      fingerprintIssues.push({ id: profile.id, expected: profile.fingerprint, actual });
      profile.fingerprint = actual;
    } else {
      profile.fingerprint = actual;
    }
    if (usedIds.has(profile.id)) profile.id = randomId();
    usedIds.add(profile.id);
    profiles.push(profile);
  }
  return { profiles, skipped, fingerprintIssues };
}

// ---------------------------------------------------------------------------
// 缓存清点与按版本命名空间清理（T06）
// ---------------------------------------------------------------------------
export interface CacheEntry {
  name: string;
  count: number;
  bytes: number;
  scope: "v0" | "v1" | "root" | "other";
}

export function classifyCache(name: string): CacheEntry["scope"] {
  if (name.startsWith("onepass-v1-")) return "v1";
  if (name.startsWith("onepass-root-")) return "root";
  if (name.startsWith("onepass-v0-") || name.startsWith("1pass-") || name === "image-cache") return "v0";
  return "other";
}

export async function listCaches(): Promise<CacheEntry[]> {
  if (!("caches" in globalThis)) return [];
  const entries: CacheEntry[] = [];
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    const requests = await cache.keys();
    let bytes = 0;
    for (const request of requests) {
      const response = await cache.match(request);
      const length = response?.headers.get("content-length");
      if (length) bytes += Number(length) || 0;
    }
    entries.push({ name, count: requests.length, bytes, scope: classifyCache(name) });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/** 只删除显式列出的缓存名；调用方负责确认用户意图。 */
export async function purgeCaches(names: string[]): Promise<string[]> {
  const removed: string[] = [];
  for (const name of names) {
    if (await caches.delete(name)) removed.push(name);
  }
  return removed;
}
