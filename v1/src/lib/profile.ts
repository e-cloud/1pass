/**
 * 全局 Profile 数据层（Stage 4 T01）。
 *
 * 模型收敛为：
 *   - GlobalProfile：只描述“长期密码生成环境”（协议、profileSalt、域名规则、默认密码规则、指纹）；
 *     不包含 siteId / accountId / revision / 网站 URL / 主密码 / KDF 参数；
 *   - 网站、账户、修订号与本次密码规则全部属于“临时生成状态”，只活在生成页内存里；
 *   - 历史数据（Stage 2/3 的 v1/v2 存储）整份原样保留在 legacy 列表，可导出、可恢复，
 *     不做静默转换；只有一条 kdf 合法时才自动转为全局 Profile，多条时等待用户选择。
 *
 * 安全边界：
 *   - 存储里只有公开的派生参数，绝不保存主密码、Master Key 或生成结果；
 *   - 结构损坏时不覆盖原数据，由界面提示用户导出或重置；
 *   - 导入文件逐字段白名单校验，kdf 字段出现时必须等于固定值。
 */
import {
  PRESETS,
  PROTOCOL_DRAFT_ID,
  b64urlDecodeStrict,
  b64urlEncode,
  profileFingerprint,
  OnePassError,
} from "../crypto/protocol.mjs";
import { KDF_FIXED, assertFixedKdf } from "../crypto/kdf.mjs";
import { validateEditor } from "./policy.mjs";

export const STORE_KEY = "onepass.v1.store";
export const STORE_SCHEMA = "onepass.v1.store";
/** v1=多 Profile + 可自定义 KDF；v2=固定 KDF + 单一活动配置；v3=全局 Profile + 临时生成状态（本文件）。 */
export const STORE_VERSION = 3;
export const EXPORT_SCHEMA = "onepass.v1.global";
/** 旧版单配置导出 schema（只读兼容，用于把旧导出恢复为全局 Profile）。 */
export const LEGACY_EXPORT_SCHEMA = "onepass.v1.export";
export const MAX_IMPORT_BYTES = 16 * 1024;
export const PROTOCOL_ID = "onepass-modern-v1";
/**
 * 指纹使用的协议标识（§6.3）。协议尚未冻结，因此与 Stage 1.1 参考实现一致地使用
 * DRAFT 标识；正式冻结后再统一迁移，避免跨实现指纹对不上。
 */
export const FINGERPRINT_PROTOCOL = PROTOCOL_DRAFT_ID;
export const DOMAIN_RULE_ID = "modern-domain-v1";
export const APP_VERSION = "1.0.0";
/** 旧存储备份键前缀：迁移前把整份原始文本留档。 */
export const BACKUP_KEY_PREFIX = "onepass.v1.store.backup.";

export interface PolicyDefaults {
  length: number;
  charset: string;
  requiredMask: number;
}

export interface GlobalProfile {
  id: string;
  name: string;
  protocol: string;
  /** profileSalt（16 字节 base64url），协议输入之一。 */
  saltB64: string;
  domainRule: string;
  defaults: PolicyDefaults;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
}

export interface LegacyEntry {
  id: string;
  sourceVersion: number;
  label: string;
  /** 旧配置的 kdf 是否等于本版本固定值（false 表示无法直接使用）。 */
  usable: boolean;
  reason: string;
  /** 原始条目，按 JSON 原样保留，供导出/核对；不在界面回显秘密。 */
  raw: Record<string, unknown>;
}

export interface MigrationState {
  /** true = 检测到多条可用旧配置，等待用户显式选择。 */
  pending: boolean;
  candidateId: string | null;
  notes: string[];
}

export interface StoreV3 {
  schema: typeof STORE_SCHEMA;
  version: typeof STORE_VERSION;
  profile: GlobalProfile | null;
  legacy: LegacyEntry[];
  migration: MigrationState;
  /** 保留空对象：旧版的 rememberMasterInSession 等偏好不再持久化。 */
  preferences: Record<string, never>;
}

export interface LoadOutcome {
  store: StoreV3;
  corrupted: boolean;
  error: string | null;
  /** 是否发生了 schema 迁移（v1/v2 → v3），用于界面提示与报告。 */
  migrated: boolean;
  /** 迁移前的原始文本（供备份与手动导出），非迁移时为 null。 */
  legacyRawText: string | null;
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

export function emptyStore(): StoreV3 {
  return {
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    profile: null,
    legacy: [],
    migration: { pending: false, candidateId: null, notes: [] },
    preferences: {},
  };
}

/**
 * 存储内容 token（FCL-01）：乐观并发检测的唯一比较依据。
 *
 * 只包含会互相覆盖的持久化字段，按稳定顺序序列化；导出时间、显示名称之外
 * 的无关字段不参与，避免“改了展示信息”被误判成配置变更。
 * token 必须在用户开始编辑时捕获，storage 事件刷新内存后也不得自动更新。
 */
export function storeToken(store: StoreV3): string {
  return JSON.stringify({
    profile: profileSignature(store.profile),
    legacy: store.legacy.map((entry) => ({
      id: entry.id,
      sourceVersion: entry.sourceVersion,
      label: entry.label,
      usable: entry.usable,
      reason: entry.reason,
      raw: entry.raw,
    })),
    migration: {
      pending: store.migration.pending,
      candidateId: store.migration.candidateId,
      notes: store.migration.notes,
    },
  });
}

/** 固定 KDF 的单行说明，供界面/报告复用。 */
export function fixedKdfLabel(): string {
  const mib = KDF_FIXED.m_kib / 1024;
  return `Argon2id ${mib} MiB / t=${KDF_FIXED.t} / p=${KDF_FIXED.p} / ${KDF_FIXED.hash_len} 字节（固定，不可自定义）`;
}

/** 秘密字段判定：字段名本身即秘密时才拒绝，避免误伤 kdf 之类公开参数。 */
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

/** 校验默认密码规则；错误信息直接面向用户。 */
export function validateDefaults(defaults: PolicyDefaults): void {
  const errors = validateEditor({
    length: defaults.length,
    charset: defaults.charset,
    mask: defaults.requiredMask,
  }) as string[];
  if (errors.length > 0) {
    throw new OnePassError("INVALID_POLICY", `默认密码规则无效：${errors[0]}`);
  }
}

export async function computeProfileFingerprint(input: {
  saltB64: string;
  domainRule: string;
  length: number;
  charset: string;
  requiredMask: number;
}): Promise<string> {
  const salt = b64urlDecodeStrict(input.saltB64);
  if (salt.length !== 16) throw new OnePassError("INVALID_INPUT", "profileSalt 必须为 16 字节");
  return profileFingerprint({
    protocol: FINGERPRINT_PROTOCOL,
    salt,
    domainRule: input.domainRule,
    length: input.length,
    charset: input.charset,
    requiredMask: input.requiredMask,
  });
}

export interface BuildGlobalArgs {
  id?: string;
  name?: string;
  saltB64?: string;
  protocol?: string;
  domainRule?: string;
  defaults: PolicyDefaults;
}

/** 创建全局 Profile；只接受协议公开字段，指纹按内容重算。 */
export async function buildGlobalProfile(args: BuildGlobalArgs): Promise<GlobalProfile> {
  validateDefaults(args.defaults);
  const saltB64 = args.saltB64 ?? newSaltB64();
  if (b64urlDecodeStrict(saltB64).length !== 16) {
    throw new OnePassError("INVALID_INPUT", "profileSalt 必须为 16 字节");
  }
  const domainRule = args.domainRule ?? DOMAIN_RULE_ID;
  const fingerprint = await computeProfileFingerprint({
    saltB64,
    domainRule,
    length: args.defaults.length,
    charset: args.defaults.charset,
    requiredMask: args.defaults.requiredMask,
  });
  const timestamp = nowIso();
  return {
    id: args.id ?? randomId(),
    name: (args.name ?? "").trim() || "默认配置",
    protocol: args.protocol ?? PROTOCOL_ID,
    saltB64,
    domainRule,
    defaults: {
      length: args.defaults.length,
      charset: args.defaults.charset,
      requiredMask: args.defaults.requiredMask,
    },
    fingerprint,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function sanitizeGlobalProfile(profile: GlobalProfile): GlobalProfile {
  return {
    id: String(profile.id ?? randomId()),
    name: String(profile.name ?? "默认配置"),
    protocol: String(profile.protocol ?? PROTOCOL_ID),
    saltB64: String(profile.saltB64),
    domainRule: String(profile.domainRule ?? DOMAIN_RULE_ID),
    defaults: {
      length: Math.trunc(Number(profile.defaults?.length) || 0),
      charset: String(profile.defaults?.charset ?? ""),
      requiredMask: Math.trunc(Number(profile.defaults?.requiredMask) || 0),
    },
    fingerprint: String(profile.fingerprint ?? ""),
    createdAt: String(profile.createdAt ?? nowIso()),
    updatedAt: String(profile.updatedAt ?? nowIso()),
  };
}

function assertGlobalProfileShape(profile: GlobalProfile): void {
  validateDefaults(profile.defaults);
  if (b64urlDecodeStrict(profile.saltB64).length !== 16) {
    throw new OnePassError("INVALID_INPUT", "profileSalt 损坏");
  }
  if (profile.protocol !== PROTOCOL_ID) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的协议：${profile.protocol}`);
  }
  if (profile.domainRule !== DOMAIN_RULE_ID) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的域名规则：${profile.domainRule}`);
  }
}

function sanitizeLegacyEntry(entry: LegacyEntry): LegacyEntry {
  if (!entry.raw || typeof entry.raw !== "object" || Array.isArray(entry.raw)) {
    throw new OnePassError("INVALID_INPUT", "历史配置条目损坏");
  }
  return {
    id: String(entry.id ?? randomId()),
    sourceVersion: Number(entry.sourceVersion) || 1,
    label: String(entry.label ?? "历史配置"),
    usable: entry.usable === true,
    reason: String(entry.reason ?? ""),
    raw: entry.raw,
  };
}

/** 读取旧配置的通用字段（v1 与 v2 的字段名一致）。 */
function legacyDefaultsFromRaw(raw: Record<string, unknown>): PolicyDefaults {
  return {
    length: Math.trunc(Number(raw.length) || 0),
    charset: String(raw.charset ?? ""),
    requiredMask: Math.trunc(Number(raw.mask) || 0),
  };
}

/** v1 条目还带 kdf：缺失视为固定值，出现则必须严格相等。 */
function legacyKdfUsable(raw: Record<string, unknown>): boolean {
  if (raw.kdf === undefined || raw.kdf === null) return true;
  try {
    assertFixedKdf(raw.kdf, { allowMissing: true, source: "旧配置" });
    return true;
  } catch {
    return false;
  }
}

/**
 * v1/v2 → v3 迁移。
 *
 * 规则：
 *   1. 每条旧配置原样进入 legacy，usable=false 的条目标记“KDF 不匹配”，永远不参与生成；
 *   2. 恰好一条 usable：自动转成全局 Profile（只取 salt + 默认规则），并在 notes 里说明；
 *   3. 多条 usable：不自动认定哪条是“全局默认”，migration.pending=true，
 *      candidateId 记录旧 activeProfileId 指向的条目（若可用），等待用户确认；
 *   4. 没有 usable：profile=null，等待用户新建或导入全局配置。
 */
async function migrateLegacy(parsed: Record<string, unknown>): Promise<{ store: StoreV3; migrated: boolean }> {
  const sourceVersion = Number(parsed.version) || 1;
  const list = Array.isArray(parsed.profiles) ? (parsed.profiles as unknown[]) : [];
  const prefs = (parsed.preferences ?? {}) as { activeProfileId?: unknown };
  const declaredId = typeof prefs.activeProfileId === "string" ? prefs.activeProfileId : null;
  const legacy: LegacyEntry[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    const usable = legacyKdfUsable(raw);
    legacy.push({
      id: String(raw.id ?? randomId()),
      sourceVersion,
      label: String(raw.name ?? raw.siteId ?? "历史配置"),
      usable,
      reason: usable ? "" : "旧配置的 KDF 参数与本版本固定值不同，无法直接生成",
      raw,
    });
  }
  const usable = legacy.filter((entry) => entry.usable);
  const notes: string[] = [];
  if (legacy.length > 0) {
    notes.push(`从旧版存储检测到 ${legacy.length} 条配置，已全部原样保留在“历史数据”中，可随时导出。`);
  }
  let profile: GlobalProfile | null = null;
  let pending = false;
  let candidateId: string | null = null;
  if (usable.length === 1) {
    const only = usable[0]!;
    const defaults = legacyDefaultsFromRaw(only.raw);
    profile = await buildGlobalProfile({
      id: randomId(),
      name: "默认配置（自旧版迁移）",
      saltB64: String(only.raw.saltB64 ?? ""),
      defaults,
    });
    notes.push(
      `已将唯一可用旧配置（${only.label}）的 Salt 与默认密码规则转为全局配置；` +
        "其网站/账号信息未并入，仍保存在历史数据中可导出。",
    );
  } else if (usable.length > 1) {
    pending = true;
    candidateId = declaredId && usable.some((entry) => entry.id === declaredId) ? declaredId : usable[0]!.id;
    notes.push(
      `检测到 ${usable.length} 条可用旧配置。为避免把某个网站的参数误当成全局默认，` +
        "请选择其中一条转为全局配置，或从空配置开始。",
    );
  } else if (legacy.length > 0) {
    notes.push("旧配置均使用了本版本不支持的 KDF 参数，无法直接转为全局配置；请新建或导入。");
  }
  return {
    store: {
      schema: STORE_SCHEMA,
      version: STORE_VERSION,
      profile,
      legacy,
      migration: { pending, candidateId, notes },
      preferences: {},
    },
    migrated: legacy.length > 0,
  };
}

function validateStore(value: unknown): StoreV3 {
  if (!value || typeof value !== "object") throw new OnePassError("INVALID_INPUT", "配置根节点不是对象");
  const raw = value as Partial<StoreV3>;
  if (raw.schema !== STORE_SCHEMA) throw new OnePassError("INVALID_INPUT", `未知的配置 schema：${String(raw.schema)}`);
  if (raw.version !== STORE_VERSION) throw new OnePassError("INVALID_INPUT", `未知的配置版本：${String(raw.version)}`);
  let profile: GlobalProfile | null = null;
  if (raw.profile !== null && raw.profile !== undefined) {
    if (typeof raw.profile !== "object") throw new OnePassError("INVALID_INPUT", "profile 不是对象");
    profile = sanitizeGlobalProfile(raw.profile as GlobalProfile);
    assertGlobalProfileShape(profile);
  }
  if (!Array.isArray(raw.legacy)) throw new OnePassError("INVALID_INPUT", "legacy 不是数组");
  const legacy = raw.legacy.map((entry) => sanitizeLegacyEntry(entry as LegacyEntry));
  const migrationRaw = raw.migration ?? { pending: false, candidateId: null, notes: [] };
  return {
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    profile,
    legacy,
    migration: {
      pending: migrationRaw.pending === true,
      candidateId: typeof migrationRaw.candidateId === "string" ? migrationRaw.candidateId : null,
      notes: Array.isArray(migrationRaw.notes) ? migrationRaw.notes.map(String) : [],
    },
    preferences: {},
  };
}

export async function loadStore(): Promise<LoadOutcome> {
  let text: string | null = null;
  try {
    text = localStorage.getItem(STORE_KEY);
  } catch (error) {
    return {
      store: emptyStore(),
      corrupted: true,
      error: `无法读取本地存储：${(error as Error).message}`,
      migrated: false,
      legacyRawText: null,
    };
  }
  if (!text) return { store: emptyStore(), corrupted: false, error: null, migrated: false, legacyRawText: null };
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (parsed.version === 1 || parsed.version === 2) {
      const { store, migrated } = await migrateLegacy(parsed);
      return { store, corrupted: false, error: null, migrated, legacyRawText: text };
    }
    return { store: validateStore(parsed), corrupted: false, error: null, migrated: false, legacyRawText: null };
  } catch (error) {
    // 损坏时不覆盖：保留原始文本，等待用户导出/重置。
    return {
      store: emptyStore(),
      corrupted: true,
      error: (error as Error).message,
      migrated: false,
      legacyRawText: text,
    };
  }
}

export function saveStore(store: StoreV3): void {
  const payload = JSON.stringify({
    schema: STORE_SCHEMA,
    version: STORE_VERSION,
    profile: store.profile ? sanitizeGlobalProfile(store.profile) : null,
    legacy: store.legacy.map(sanitizeLegacyEntry),
    migration: store.migration,
    preferences: {},
  });
  assertNoSecretKeys(JSON.parse(payload));
  try {
    localStorage.setItem(STORE_KEY, payload);
    // 写入后立即回读：某些环境会静默丢弃写入（配额/隐私模式），必须让调用方看到失败。
    if (localStorage.getItem(STORE_KEY) !== payload) {
      throw new Error("写入后回读内容不一致");
    }
  } catch (error) {
    throw new OnePassError("STORAGE_FAILED", `写入本地存储失败：${(error as Error).message}`);
  }
}

/** 迁移前备份：把整份旧存储原文写入独立键；同一天重复启动只保留最早一份。 */
export function backupLegacyText(text: string): string | null {
  const stamp = nowIso().slice(0, 10);
  const key = `${BACKUP_KEY_PREFIX}${stamp}`;
  try {
    if (!localStorage.getItem(key)) localStorage.setItem(key, text);
    // 静默丢弃写入的环境必须在这里被发现，否则迁移会在“备份不存在”的前提下覆盖原始数据。
    if (!localStorage.getItem(key)) return null;
    return key;
  } catch {
    return null;
  }
}

/**
 * 长期全局配置在上一次“替换/修改默认规则”前的自动备份。
 *
 * 备份是完整、可重新导入的全局配置导出 JSON（只含 Salt 与默认规则，不含主密码）。
 * 只有写入成功才返回键名；失败必须让调用方中止破坏性操作，不能用“下载对话框”代替持久备份。
 */
export function backupProfileDocument(profile: GlobalProfile): string {
  const text = exportGlobalDocument(profile);
  const target = derivationSignature(profile);
  // 内容等价去重：同一派生环境的备份只保留一份，避免“仅仅改了显示名称”也累积。
  for (const existingKey of profileBackupKeys()) {
    try {
      const existing = localStorage.getItem(existingKey);
      if (!existing) continue;
      const parsed = JSON.parse(existing) as { profile?: GlobalProfile };
      if (derivationSignature(parsed.profile ?? null) === target) return existingKey;
    } catch {
      // 损坏的旧备份不影响新建。
    }
  }
  const key = `${BACKUP_KEY_PREFIX}profile-${nowIso().replace(/[:.]/g, "-")}-${randomId().slice(0, 6)}`;
  try {
    localStorage.setItem(key, text);
    if (localStorage.getItem(key) !== text) {
      throw new Error("备份回读内容不一致");
    }
  } catch (error) {
    throw new OnePassError("BACKUP_FAILED", `旧配置备份失败，已中止修改：${(error as Error).message}`);
  }
  return key;
}

/**
 * “是否同一派生环境”的内容指纹：只看影响密码输出的字段。
 * 备份导出不包含 id/名称，因此去重不能直接复用 profileSignature（它含 id）。
 */
function derivationSignature(profile: GlobalProfile | null): string | null {
  if (!profile) return null;
  // 只比较完整的派生环境字段；不依赖展示用指纹（截断值可能碰撞），
  // 也不依赖 id/名称/导出时间，避免“仅改名称”被误判为不同环境。
  return JSON.stringify({
    protocol: profile.protocol,
    saltB64: profile.saltB64,
    domainRule: profile.domainRule,
    defaults: {
      length: profile.defaults.length,
      charset: profile.defaults.charset,
      requiredMask: profile.defaults.requiredMask,
    },
  });
}

/**
 * 损坏原文备份：仅用于“用户显式用备份修复损坏存储”之前，保留原文以便事后核对。
 * 与配置备份分开命名，不会被“彻底清除”以外的日常操作删除。
 */
export function backupRawText(text: string): string {
  const key = `${BACKUP_KEY_PREFIX}raw-${nowIso().replace(/[:.]/g, "-")}-${randomId().slice(0, 6)}`;
  try {
    localStorage.setItem(key, text);
    if (localStorage.getItem(key) !== text) {
      throw new Error("原文备份回读不一致");
    }
  } catch (error) {
    throw new OnePassError("BACKUP_FAILED", `损坏原文备份失败，已中止覆盖：${(error as Error).message}`);
  }
  return key;
}

function profileBackupKeys(): string[] {
  const keys: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(`${BACKUP_KEY_PREFIX}profile-`)) keys.push(key);
    }
  } catch {
    return [];
  }
  return keys.sort();
}

export interface ProfileBackup {
  key: string;
  text: string;
}

/** 列出可恢复的旧配置备份（最新在前），供“备份与恢复”展示与下载。 */
export function listProfileBackups(): ProfileBackup[] {
  return profileBackupKeys()
    .reverse()
    .map((key) => {
      try {
        return { key, text: localStorage.getItem(key) ?? "" };
      } catch {
        return { key, text: "" };
      }
    })
    .filter((item) => item.text !== "");
}

/** 读取当前持久化存储中的 Profile id；用于检测其它标签页是否已替换配置。 */
export function persistedProfileId(): string | null {
  try {
    const text = localStorage.getItem(STORE_KEY);
    if (!text) return null;
    const parsed = JSON.parse(text) as { profile?: { id?: unknown } | null };
    return parsed && parsed.profile && typeof parsed.profile.id === "string" ? parsed.profile.id : null;
  } catch {
    return null;
  }
}

/**
 * 参与“是否同一派生环境”比较的字段（名称/导出时间不参与）。
 * 用于跨标签页的内容级新鲜度检查，避免只看 id 而漏掉默认规则被改写。
 */
export function profileSignature(profile: GlobalProfile | null): string | null {
  if (!profile) return null;
  return JSON.stringify({
    id: profile.id,
    protocol: profile.protocol,
    saltB64: profile.saltB64,
    domainRule: profile.domainRule,
    defaults: profile.defaults,
    fingerprint: profile.fingerprint,
  });
}

/** 当前持久化 Profile 的内容签名；无法解析时返回哨兵值，调用方据此拒绝写入。 */
export function persistedProfileSignature(): string | null {
  try {
    const text = localStorage.getItem(STORE_KEY);
    if (!text) return null;
    const parsed = JSON.parse(text) as { profile?: GlobalProfile | null };
    return profileSignature(parsed.profile ?? null);
  } catch {
    return "\u0000unreadable";
  }
}

/** 只删除“迁移前原始存储”的日期型备份，保留 Profile 自动备份。 */
export function removeLegacyBackups(): void {
  const keys: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (
        key &&
        key.startsWith(BACKUP_KEY_PREFIX) &&
        !key.startsWith(`${BACKUP_KEY_PREFIX}profile-`) &&
        !key.startsWith(`${BACKUP_KEY_PREFIX}raw-`)
      ) {
        keys.push(key);
      }
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // 忽略：界面会提示状态。
  }
}

export function rawStoreText(): string | null {
  try {
    return localStorage.getItem(STORE_KEY);
  } catch {
    return null;
  }
}

export function resetStoreStorage(): void {
  try {
    localStorage.removeItem(STORE_KEY);
    const backupKeys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(BACKUP_KEY_PREFIX)) backupKeys.push(key);
    }
    for (const key of backupKeys) localStorage.removeItem(key);
  } catch {
    // 存储不可用时保持静默：界面会显示状态。
  }
}

/** 全局配置导出：只包含公开派生参数。 */
export function exportGlobalDocument(profile: GlobalProfile): string {
  return JSON.stringify(
    {
      schema: EXPORT_SCHEMA,
      exportedAt: nowIso(),
      app: { protocol: PROTOCOL_ID, domainRule: DOMAIN_RULE_ID, version: APP_VERSION },
      kdf: { m_kib: KDF_FIXED.m_kib, t: KDF_FIXED.t, p: KDF_FIXED.p, hash_len: KDF_FIXED.hash_len },
      profile: {
        name: profile.name,
        protocol: profile.protocol,
        saltB64: profile.saltB64,
        domainRule: profile.domainRule,
        defaults: profile.defaults,
        fingerprint: profile.fingerprint,
      },
    },
    null,
    2,
  );
}

export interface GlobalImportOutcome {
  profile: GlobalProfile;
  notes: string[];
  /** 旧版单配置导出里携带的网站级字段（仅提示，不并入全局配置）。 */
  droppedSiteFields: string[];
}

const GLOBAL_TOP_KEYS = ["schema", "exportedAt", "app", "kdf", "profile", "profiles"];
const LEGACY_TOP_KEYS = ["schema", "exportedAt", "app", "kdf", "profile", "profiles", "preferences"];
const GLOBAL_PROFILE_KEYS = ["name", "protocol", "saltB64", "domainRule", "defaults", "fingerprint"];
const LEGACY_PROFILE_KEYS = [
  "id", "name", "siteInput", "siteId", "domainSource", "saltB64", "accounts", "accountId", "revision", "length",
  "charsetId", "charset", "mask", "requiredMask", "fingerprint", "createdAt", "updatedAt", "archived", "archivedReason",
  "kdf", "kdfPreset",
];

/**
 * 导入全局配置。
 *
 * 支持两种来源：
 *   - 本版本 `onepass.v1.global`；
 *   - 旧版本 `onepass.v1.export` 单配置文档（只取 Salt 与默认规则，网站级字段明确丢弃并提示）。
 */
export async function importGlobalDocument(text: string): Promise<GlobalImportOutcome> {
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
  if (doc.schema !== EXPORT_SCHEMA && doc.schema !== LEGACY_EXPORT_SCHEMA) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的导入 schema：${String(doc.schema)}`);
  }
  const isLegacy = doc.schema === LEGACY_EXPORT_SCHEMA;
  const allowedTopKeys = isLegacy ? LEGACY_TOP_KEYS : GLOBAL_TOP_KEYS;
  const unknownTopKeys = Object.keys(doc).filter((key) => !allowedTopKeys.includes(key));
  if (unknownTopKeys.length > 0) throw new OnePassError("INVALID_METADATA", `未知顶层字段：${unknownTopKeys.join(", ")}`);
  const notes: string[] = [];
  const droppedSiteFields: string[] = [];

  if (!isLegacy) {
    const app = doc.app as { protocol?: unknown; domainRule?: unknown; version?: unknown } | undefined;
    if (!app || typeof app !== "object") throw new OnePassError("UNSUPPORTED_PROTOCOL", "导入文件缺少 app 元数据");
    if (app.protocol !== PROTOCOL_ID) {
      throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的协议：${String(app.protocol)}（本实现只接受 ${PROTOCOL_ID}）`);
    }
    if (app.domainRule !== DOMAIN_RULE_ID) {
      throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的域名规则：${String(app.domainRule)}（只接受 ${DOMAIN_RULE_ID}）`);
    }
    assertFixedKdf(doc.kdf, { allowMissing: true, source: "导入文档" });
    const rawProfile = doc.profile;
    if (!rawProfile || typeof rawProfile !== "object" || Array.isArray(rawProfile)) {
      throw new OnePassError("INVALID_INPUT", "导入文件缺少 profile 字段");
    }
    const profileRaw = rawProfile as Record<string, unknown>;
    const unknownProfileKeys = Object.keys(profileRaw).filter((key) => !GLOBAL_PROFILE_KEYS.includes(key));
    if (unknownProfileKeys.length > 0) throw new OnePassError("INVALID_METADATA", `配置含未知字段：${unknownProfileKeys.join(", ")}`);
    for (const key of ["saltB64", "defaults"] as const) {
      if (profileRaw[key] === undefined) throw new OnePassError("INVALID_INPUT", `导入文件缺少 profile.${key}`);
    }
    const defaultsRaw = profileRaw.defaults as Record<string, unknown>;
    const profile = await buildGlobalProfile({
      name: typeof profileRaw.name === "string" ? profileRaw.name : "导入配置",
      saltB64: String(profileRaw.saltB64),
      protocol: PROTOCOL_ID,
      domainRule: DOMAIN_RULE_ID,
      defaults: {
        length: Math.trunc(Number(defaultsRaw.length) || 0),
        charset: String(defaultsRaw.charset ?? ""),
        requiredMask: Math.trunc(Number(defaultsRaw.requiredMask) || 0),
      },
    });
    if (typeof profileRaw.fingerprint === "string" && profileRaw.fingerprint && profileRaw.fingerprint !== profile.fingerprint) {
      notes.push(`文件指纹 ${profileRaw.fingerprint} 与按内容重算的 ${profile.fingerprint} 不一致，已按内容重算。`);
    }
    return { profile, notes, droppedSiteFields };
  }

  // 旧版单配置导出（可能带 preferences/app/kdf）：只保留全局环境，网站级字段全部丢弃并提示。
  if (doc.app !== undefined) {
    const legacyApp = doc.app as { protocol?: unknown } | null;
    if (legacyApp && typeof legacyApp === "object" && legacyApp.protocol !== undefined && legacyApp.protocol !== PROTOCOL_ID) {
      throw new OnePassError("UNSUPPORTED_PROTOCOL", `旧版导出使用不兼容的协议：${String(legacyApp.protocol)}`);
    }
  }
  assertFixedKdf(doc.kdf, { allowMissing: true, source: "旧版导出" });
  const rawProfile = (doc.profile ?? (Array.isArray(doc.profiles) ? doc.profiles[0] : undefined)) as
    | Record<string, unknown>
    | undefined;
  if (!rawProfile || typeof rawProfile !== "object" || Array.isArray(rawProfile)) {
    throw new OnePassError("INVALID_INPUT", "旧版导出缺少 profile 字段");
  }
  const unknownProfileKeys = Object.keys(rawProfile).filter((key) => !LEGACY_PROFILE_KEYS.includes(key));
  if (unknownProfileKeys.length > 0) throw new OnePassError("INVALID_METADATA", `配置含未知字段：${unknownProfileKeys.join(", ")}`);
  for (const [key, label] of [
    ["siteId", "Site ID"],
    ["siteInput", "网站输入"],
    ["accounts", "账号列表"],
    ["accountId", "账号（单值）"],
    ["revision", "修订号"],
    ["length", "旧默认长度"],
    ["charset", "旧字符集"],
    ["mask", "旧掩码"],
  ] as const) {
    if (rawProfile[key] !== undefined) droppedSiteFields.push(label);
  }
  const missingDefaults = (["length", "charset", "mask"] as const).filter((key) => rawProfile[key] === undefined);
  const filledNote =
    missingDefaults.length > 0
      ? `旧文件缺少${missingDefaults.map((key) => ({ length: "默认长度", charset: "字符集", mask: "必含掩码" })[key]).join("、")}，已按 16 / common72 / 15 补齐；如需其它规则请在设置中修改。`
      : "";
  const notesExtra =
    "来源是旧版单配置导出：只取 Salt 与默认密码规则，网站/账号/修订号等字段不并入全局配置；" +
    "如需恢复某个网站，请把该旧文件作为例外元数据保存或参考历史数据。" +
    filledNote;
  const defaults: PolicyDefaults = {
    length: Math.trunc(Number(rawProfile.length) || 16),
    charset: String(rawProfile.charset ?? PRESETS.common72),
    requiredMask: Math.trunc(Number(rawProfile.mask ?? rawProfile.requiredMask ?? 15) || 0),
  };
  const profile = await buildGlobalProfile({
    name: "自旧版导出恢复",
    saltB64: String(rawProfile.saltB64),
    defaults,
  });
  notes.push(notesExtra);
  return { profile, notes, droppedSiteFields };
}

/** 由迁移候选条目构造全局配置（供待确认选择调用）。 */
export async function globalProfileFromLegacy(entry: LegacyEntry): Promise<GlobalProfile> {
  if (!entry.usable) throw new OnePassError("UNSUPPORTED_PROTOCOL", "该历史配置的 KDF 参数不匹配，无法使用");
  return buildGlobalProfile({
    name: `默认配置（自 ${entry.label}）`,
    saltB64: String(entry.raw.saltB64 ?? ""),
    defaults: legacyDefaultsFromRaw(entry.raw),
  });
}

/** 修改全局默认规则；Salt 不变，指纹按新内容重算。UI 必须显式确认后才调用。 */
export async function updateGlobalDefaults(profile: GlobalProfile, defaults: PolicyDefaults): Promise<GlobalProfile> {
  validateDefaults(defaults);
  const fingerprint = await computeProfileFingerprint({
    saltB64: profile.saltB64,
    domainRule: profile.domainRule,
    length: defaults.length,
    charset: defaults.charset,
    requiredMask: defaults.requiredMask,
  });
  return sanitizeGlobalProfile({
    ...profile,
    defaults: { ...defaults },
    fingerprint,
    updatedAt: nowIso(),
  });
}

// ---------------------------------------------------------------------------
// 缓存清点与按版本命名空间清理（沿用 Stage 3 T06）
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
  if (name.startsWith("onepass-v0-") || name.startsWith("1pass-")) return "v0";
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
