/**
 * Profile 数据层：schema、校验、存储、指纹、导入导出、缓存清点。
 *
 * Stage 3 §三-B/C 的约束（本文件是唯一事实来源）：
 *   - KDF 参数固定为 kdf.mjs 中的候选 B，Profile 不再保存 m/t/p，也没有预设/自定义分支；
 *   - 存储收敛为“单一活动配置”：profiles 数组仍然保留历史数据，但只有 archived=false
 *     的那一条参与生成；其余条目只读保留，可在界面查看但不可切换；
 *   - 编辑活动配置只允许改“不影响派生结果”的展示字段（名称/站点输入），
 *     长度、字符集、掩码、Salt、站点 ID、账号、修订号一律不可原地修改；
 *   - 导入/导出只处理单文档；文档里出现与本实现不同的 kdf 会被明确拒绝。
 *
 * 安全边界：
 *   - 这里只保存“站点/账号/生成策略/随机 profileSalt”，绝不保存主密码或生成结果；
 *   - 存储结构损坏时不自动覆盖，交由界面提示用户显式处理（T07 验收点）；
 *   - 导入文件同样禁止出现任何疑似秘密字段，且逐条重算 Profile 指纹。
 */
import {
  PRESETS,
  PROTOCOL_DRAFT_ID,
  b64urlDecodeStrict,
  b64urlEncode,
  profileFingerprint,
  validateCharset,
  validatePolicy,
  OnePassError,
} from "../crypto/protocol.mjs";
import { KDF_FIXED, assertFixedKdf } from "../crypto/kdf.mjs";

export const STORE_KEY = "onepass.v1.store";
export const STORE_SCHEMA = "onepass.v1.store";
/** v1=多 Profile + 可自定义 KDF；v2=固定 KDF + 单一活动配置（本文件） */
export const STORE_VERSION = 2;
export const EXPORT_SCHEMA = "onepass.v1.export";
/** §6.2 建议上限：原始导入 JSON 不超过 16 KiB。 */
export const MAX_IMPORT_BYTES = 16 * 1024;
export const PROTOCOL_ID = "onepass-modern-v1";
/**
 * 指纹使用的协议标识（§6.3）。协议尚未冻结，因此与 Stage 1.1 参考实现一致地使用
 * DRAFT 标识；正式冻结后再统一迁移，避免跨实现指纹对不上。
 */
export const FINGERPRINT_PROTOCOL = PROTOCOL_DRAFT_ID;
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

/** 归档原因只用于界面提示，不参与派生。 */
export const ARCHIVE_REASON = Object.freeze({
  legacyKdf: "legacy-kdf",
  migratedInactive: "migrated-inactive",
  replaced: "replaced",
});

export type ArchiveReason = (typeof ARCHIVE_REASON)[keyof typeof ARCHIVE_REASON];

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
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
  /** true = 历史数据，只读保留，不参与生成。 */
  archived: boolean;
  /** 空字符串表示当前活动配置；否则为 ARCHIVE_REASON 中的取值。 */
  archivedReason: string;
}

export interface Preferences {
  activeProfileId: string | null;
  rememberMasterInSession: boolean;
}

export interface StoreV2 {
  schema: typeof STORE_SCHEMA;
  version: typeof STORE_VERSION;
  profiles: Profile[];
  preferences: Preferences;
}

export interface LoadOutcome {
  store: StoreV2;
  corrupted: boolean;
  error: string | null;
  /** 是否发生了 schema 迁移（v1 → v2），用于界面提示与报告。 */
  migrated: boolean;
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

export function emptyStore(): StoreV2 {
  return {
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    profiles: [],
    preferences: { activeProfileId: null, rememberMasterInSession: false },
  };
}

export function findPresetId(charset: string): string {
  const found = CHARSET_PRESETS.find((preset) => preset.value && preset.value === charset);
  return found ? found.id : "custom";
}

/** 固定 KDF 的单行说明，供界面/报告复用。 */
export function fixedKdfLabel(): string {
  // 界面文案用 MiB 表述，与设计文档的“64 MiB / t=3 / p=1 / 32 字节”保持一致；
  // 数值仍取自 KDF_FIXED，避免手写第二份常量。
  const mib = KDF_FIXED.m_kib / 1024;
  return `Argon2id ${mib} MiB / t=${KDF_FIXED.t} / p=${KDF_FIXED.p} / ${KDF_FIXED.hash_len} 字节（固定，不可自定义）`;
}

export interface ProfileValidation {
  siteId: string;
  length: number;
  charset: string;
  mask: number;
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
    protocol: FINGERPRINT_PROTOCOL,
    salt,
    domainRule: input.domainRule,
    length: input.length,
    charset: input.charset,
    requiredMask: input.mask,
  });
}

export interface BuildProfileArgs {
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
}

export async function buildProfile(args: BuildProfileArgs): Promise<Profile> {
  validateProfileInput({ siteId: args.siteId, length: args.length, charset: args.charset, mask: args.mask });
  for (const account of args.accounts) {
    if (utf8Length(account.accountId) > 1024) throw new OnePassError("INVALID_INPUT", "账号 ID 超过 1024 字节");
  }
  const saltB64 = args.saltB64 ?? newSaltB64();
  if (b64urlDecodeStrict(saltB64).length !== 16) throw new OnePassError("INVALID_INPUT", "profileSalt 必须为 16 字节");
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
    fingerprint,
    createdAt: timestamp,
    updatedAt: timestamp,
    archived: false,
    archivedReason: "",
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
    accounts: (profile.accounts ?? []).map((account) => ({ accountId: String(account.accountId ?? "") })),
    revision: Math.max(0, Math.trunc(Number(profile.revision) || 0)),
    length: Math.trunc(Number(profile.length) || 0),
    charsetId: String(profile.charsetId ?? "custom"),
    charset: String(profile.charset),
    mask: Math.trunc(Number(profile.mask) || 0),
    fingerprint: String(profile.fingerprint ?? ""),
    createdAt: String(profile.createdAt ?? nowIso()),
    updatedAt: String(profile.updatedAt ?? nowIso()),
    archived: profile.archived === true,
    archivedReason: String(profile.archivedReason ?? ""),
  };
}

function assertProfileShape(item: Profile): void {
  validateProfileInput({ siteId: item.siteId, length: item.length, charset: item.charset, mask: item.mask });
  if (b64urlDecodeStrict(item.saltB64).length !== 16) throw new OnePassError("INVALID_INPUT", "profileSalt 损坏");
}

/**
 * 存储不变量：最多一条 archived=false 的配置，且 preferences.activeProfileId 指向它（或为 null）。
 * 任何写入路径都必须先通过本函数，避免出现“两条活动配置”或“活动 ID 指向已归档条目”。
 */
export function normalizeStore(store: StoreV2): StoreV2 {
  const active = store.profiles.filter((profile) => !profile.archived);
  let chosen: Profile | null = null;
  const candidateId = store.preferences.activeProfileId;
  if (active.length > 0) {
    chosen = active.find((profile) => profile.id === candidateId) ?? active[0]!;
  }
  const profiles = store.profiles.map((profile) => {
    if (profile === chosen) return { ...profile, archived: false, archivedReason: "" };
    if (!profile.archived) {
      return {
        ...profile,
        archived: true,
        archivedReason: profile.archivedReason || ARCHIVE_REASON.migratedInactive,
      };
    }
    return profile;
  });
  return {
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    profiles,
    preferences: {
      activeProfileId: chosen ? chosen.id : null,
      rememberMasterInSession: store.preferences.rememberMasterInSession === true,
    },
  };
}

export function validateStore(value: unknown): StoreV2 {
  if (!value || typeof value !== "object") throw new OnePassError("INVALID_INPUT", "配置根节点不是对象");
  const raw = value as Partial<StoreV2>;
  if (raw.schema !== STORE_SCHEMA) throw new OnePassError("INVALID_INPUT", `未知的配置 schema：${String(raw.schema)}`);
  if (raw.version !== STORE_VERSION) throw new OnePassError("INVALID_INPUT", `未知的配置版本：${String(raw.version)}`);
  if (!Array.isArray(raw.profiles)) throw new OnePassError("INVALID_INPUT", "profiles 不是数组");
  const profiles = raw.profiles.map((profile) => {
    if (!profile || typeof profile !== "object") throw new OnePassError("INVALID_INPUT", "profile 不是对象");
    const item = sanitizeProfile(profile as Profile);
    assertProfileShape(item);
    return item;
  });
  const prefs = raw.preferences ?? { activeProfileId: null, rememberMasterInSession: false };
  return normalizeStore({
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    profiles,
    preferences: {
      activeProfileId: typeof prefs.activeProfileId === "string" ? prefs.activeProfileId : null,
      rememberMasterInSession: prefs.rememberMasterInSession === true,
    },
  });
}

/** v1 存储里的条目还带 kdf / kdfPreset；这里只读取、并校验是否等于固定参数。 */
interface LegacyProfile extends Partial<Profile> {
  kdf?: unknown;
  kdfPreset?: unknown;
}

function migrateLegacyProfile(raw: LegacyProfile): { profile: Profile; kdfOk: boolean } {
  const item = sanitizeProfile(raw as Profile);
  assertProfileShape(item);
  let kdfOk = true;
  if (raw.kdf !== undefined) {
    try {
      // v1 从不落盘 hash_len（输出长度固定 32 字节），旧存储里的 kdf 只有 m/t/p。
      // 迁移时按 v1 语义补上 32，再走严格校验：m/t/p 任一不同仍会被判为不可用并归档。
      const legacyKdf = raw.kdf && typeof raw.kdf === "object"
        ? { ...(raw.kdf as Record<string, unknown>), hash_len: (raw.kdf as Record<string, unknown>).hash_len ?? (raw.kdf as Record<string, unknown>).hashLen ?? 32 }
        : raw.kdf;
      assertFixedKdf(legacyKdf, { source: "旧配置" });
    } catch {
      kdfOk = false;
    }
  }
  return { profile: item, kdfOk };
}

/**
 * v1 → v2 迁移（Stage 3 §三-C）。
 *
 * 规则：
 *   1. preferences.activeProfileId 有效（存在且其 kdf 等于固定值）就用它，否则取第一个
 *      “kdf 合法”的配置；
 *   2. 其余配置一律标记 archived 并写明原因，数据不删除；
 *   3. 若所有配置的 kdf 都不是固定值，则全部归档、activeProfileId 置空，
 *      界面提示用户创建或导入新配置（这些配置无法再直接生成）。
 */
function migrateFromV1(raw: { profiles?: unknown; preferences?: unknown }): { store: StoreV2; migrated: boolean } {
  const list = Array.isArray(raw.profiles) ? raw.profiles : [];
  const migratedProfiles: { profile: Profile; kdfOk: boolean }[] = list.map((entry) => {
    if (!entry || typeof entry !== "object") throw new OnePassError("INVALID_INPUT", "profile 不是对象");
    return migrateLegacyProfile(entry as LegacyProfile);
  });
  const prefs = (raw.preferences ?? {}) as { activeProfileId?: unknown; rememberMasterInSession?: unknown };
  const declaredId = typeof prefs.activeProfileId === "string" ? prefs.activeProfileId : null;

  const usable = migratedProfiles.filter((entry) => entry.kdfOk);
  let chosen: { profile: Profile } | null = null;
  if (usable.length > 0) {
    const declared = declaredId ? usable.find((entry) => entry.profile.id === declaredId) : undefined;
    chosen = declared ?? usable[0]!;
  }
  const profiles = migratedProfiles.map((entry) => {
    if (chosen && entry.profile.id === chosen.profile.id) {
      return { ...entry.profile, archived: false, archivedReason: "" };
    }
    return {
      ...entry.profile,
      archived: true,
      archivedReason: entry.kdfOk ? ARCHIVE_REASON.migratedInactive : ARCHIVE_REASON.legacyKdf,
    };
  });
  // id 重复时保留先出现的那条，后续改 id，避免 activeProfileId 指向歧义。
  const seen = new Set<string>();
  for (const profile of profiles) {
    if (seen.has(profile.id)) profile.id = randomId();
    seen.add(profile.id);
  }
  return {
    store: normalizeStore({
      schema: STORE_SCHEMA,
      version: STORE_VERSION,
      profiles,
      preferences: {
        activeProfileId: chosen ? profiles.find((profile) => !profile.archived)?.id ?? null : null,
        rememberMasterInSession: prefs.rememberMasterInSession === true,
      },
    }),
    migrated: true,
  };
}

export function loadStore(): LoadOutcome {
  let text: string | null = null;
  try {
    text = localStorage.getItem(STORE_KEY);
  } catch (error) {
    return { store: emptyStore(), corrupted: true, error: `无法读取本地存储：${(error as Error).message}`, migrated: false };
  }
  if (!text) return { store: emptyStore(), corrupted: false, error: null, migrated: false };
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (parsed.version === 1) {
      const { store, migrated } = migrateFromV1(parsed);
      return { store, corrupted: false, error: null, migrated };
    }
    return { store: validateStore(parsed), corrupted: false, error: null, migrated: false };
  } catch (error) {
    // 损坏时不覆盖：保留原始文本，等待用户导出/重置。
    return { store: emptyStore(), corrupted: true, error: (error as Error).message, migrated: false };
  }
}

export function saveStore(store: StoreV2): void {
  const normalized = normalizeStore(store);
  assertNoSecretKeys(normalized);
  const payload = JSON.stringify({
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    profiles: normalized.profiles.map(sanitizeProfile),
    preferences: normalized.preferences,
  });
  try {
    localStorage.setItem(STORE_KEY, payload);
  } catch (error) {
    throw new OnePassError("STORAGE_FAILED", `写入本地存储失败：${(error as Error).message}`);
  }
}

/** 取出原始存储文本（损坏时供用户导出留档，不解析）。 */
export function rawStoreText(): string | null {
  try {
    return localStorage.getItem(STORE_KEY);
  } catch {
    return null;
  }
}

/** 清空本应用的存储键（重置）。 */
export function resetStoreStorage(): void {
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    // 存储不可用时保持静默：界面会显示状态。
  }
}

/** 单文档导出：只导出活动配置，并显式写出固定的 kdf 值（Stage 3 §三-B/C）。 */
export function exportDocument(profile: Profile): string {
  return JSON.stringify(
    {
      schema: EXPORT_SCHEMA,
      exportedAt: nowIso(),
      app: { protocol: PROTOCOL_ID, domainRule: DOMAIN_RULE_ID, version: APP_VERSION },
      kdf: { m_kib: KDF_FIXED.m_kib, t: KDF_FIXED.t, p: KDF_FIXED.p, hash_len: KDF_FIXED.hash_len },
      profile: sanitizeProfile(profile),
    },
    null,
    2,
  );
}

export interface ImportOutcome {
  profile: Profile;
  fingerprintIssues: { id: string; expected: string; actual: string }[];
  notes: string[];
}

const EXPORT_TOP_KEYS = ["schema", "exportedAt", "app", "kdf", "profile", "profiles"];
const PROFILE_KEYS = [
  "id", "name", "siteInput", "siteId", "domainSource", "saltB64", "accounts", "revision", "length",
  "charsetId", "charset", "mask", "fingerprint", "createdAt", "updatedAt", "archived", "archivedReason",
  // 兼容 v1 单配置导出的历史字段：只校验、不保存。
  "kdf", "kdfPreset",
];

function pickProfileSource(doc: Record<string, unknown>, notes: string[]): Record<string, unknown> {
  if (doc.profile && typeof doc.profile === "object" && !Array.isArray(doc.profile)) {
    return doc.profile as Record<string, unknown>;
  }
  if (Array.isArray(doc.profiles)) {
    if (doc.profiles.length !== 1) {
      throw new OnePassError(
        "UNSUPPORTED_PROTOCOL",
        `本版本只支持单配置文档（文档内含 ${doc.profiles.length} 条配置）。请在新版中逐个导出，或创建新配置。`,
      );
    }
    notes.push("文档为 v1 多配置格式，已按单条配置读取（kdf 已校验）。");
    return doc.profiles[0] as Record<string, unknown>;
  }
  throw new OnePassError("INVALID_INPUT", "导入文件缺少 profile 字段");
}

/**
 * 导入单配置文档。
 * - 文档级 kdf 必须等于固定值（缺省视为固定值）；
 * - profile 内若带 kdf（v1 历史字段），同样必须等于固定值，否则明确拒绝；
 * - 其余字段按白名单校验并重算指纹。
 */
export async function importDocument(text: string): Promise<ImportOutcome> {
  if (utf8Length(text) > MAX_IMPORT_BYTES) {
    throw new OnePassError("INVALID_INPUT", `导入文件超过 ${MAX_IMPORT_BYTES} 字节上限`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OnePassError("INVALID_INPUT", "导入文件不是合法 JSON");
  }
  assertNoSecretKeys(parsed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OnePassError("INVALID_INPUT", "导入文件根节点不是对象");
  }
  const doc = parsed as Record<string, unknown>;
  if (doc.schema !== EXPORT_SCHEMA) throw new OnePassError("INVALID_INPUT", `不支持的导入 schema：${String(doc.schema)}`);
  const unknownTopKeys = Object.keys(doc).filter((key) => !EXPORT_TOP_KEYS.includes(key));
  if (unknownTopKeys.length > 0) throw new OnePassError("INVALID_METADATA", `未知顶层字段：${unknownTopKeys.join(", ")}`);

  const app = doc.app;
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
  // 文档级 kdf：缺省合法（历史文档没有该字段），出现则必须等于固定值。
  assertFixedKdf(doc.kdf, { allowMissing: true, source: "导入文档" });

  const notes: string[] = [];
  const rawProfile = pickProfileSource(doc, notes);
  const unknownProfileKeys = Object.keys(rawProfile).filter((key) => !PROFILE_KEYS.includes(key));
  if (unknownProfileKeys.length > 0) {
    throw new OnePassError("INVALID_METADATA", `配置含未知字段：${unknownProfileKeys.join(", ")}`);
  }
  if (rawProfile.kdf !== undefined) {
    assertFixedKdf(rawProfile.kdf, { allowMissing: true, source: "导入配置" });
    notes.push("配置内的 kdf 字段已校验并丢弃（本版本固定参数）。");
  }
  const profile = sanitizeProfile(rawProfile as unknown as Profile);
  assertProfileShape(profile);

  const fingerprintIssues: ImportOutcome["fingerprintIssues"] = [];
  const actual = await computeProfileFingerprint({
    saltB64: profile.saltB64,
    domainRule: DOMAIN_RULE_ID,
    length: profile.length,
    charset: profile.charset,
    mask: profile.mask,
  });
  if (profile.fingerprint && profile.fingerprint.toUpperCase() !== actual.toUpperCase()) {
    fingerprintIssues.push({ id: profile.id, expected: profile.fingerprint, actual });
  }
  profile.fingerprint = actual;
  profile.archived = false;
  profile.archivedReason = "";
  if (!profile.id) profile.id = randomId();
  return { profile, fingerprintIssues, notes };
}

/** 只允许修改不影响派生结果的展示字段（Stage 3 §三-C）。 */
export function applyMetaEdit(
  profile: Profile,
  meta: { name?: string; siteInput?: string },
): Profile {
  const next: Profile = {
    ...profile,
    name: (meta.name ?? profile.name).trim() || profile.siteId,
    siteInput: meta.siteInput ?? profile.siteInput,
    updatedAt: nowIso(),
  };
  return sanitizeProfile(next);
}

/** 派生参数是否被修改（用于数据层兜底：任何路径都不允许原地改这些字段）。 */
export function derivationFieldsChanged(existing: Profile, next: Pick<Profile, "siteId" | "length" | "charset" | "mask" | "saltB64" | "revision"> & { accounts: AccountRecord[] }): string[] {
  const changed: string[] = [];
  if (existing.siteId !== next.siteId) changed.push("Site ID");
  if (existing.length !== next.length) changed.push("长度");
  if (existing.charset !== next.charset) changed.push("字符集");
  if (existing.mask !== next.mask) changed.push("必需字符类");
  if (existing.saltB64 !== next.saltB64) changed.push("Salt");
  if (existing.revision !== next.revision) changed.push("修订号");
  const before = existing.accounts.map((account) => account.accountId).join("\u0000");
  const after = next.accounts.map((account) => account.accountId).join("\u0000");
  if (before !== after) changed.push("账号列表");
  return changed;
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
