/**
 * 扩展本地存储（chrome.storage.local）与配置写操作。
 *
 * 设计边界：
 *   - 只保存一份活动全局配置（GlobalProfile）与可恢复的配置备份，不保存任何秘密；
 *   - 配置交换格式、校验规则、指纹与导入导出语义直接复用 V1 的纯函数，不复制格式；
 *   - 损坏/未知协议只报告，不静默覆盖、不自动生成 Salt；
 *   - 所有持久写操作由 Web Locks 串行化，并在锁内以“期望 token”拒绝陈旧写入；
 *   - Web Locks 不可用时拒绝持久写（读取与临时例外参数生成仍然可用）。
 */
import {
  buildGlobalProfile,
  exportGlobalDocument,
  importGlobalDocument,
  profileSignature,
  sanitizeGlobalProfile,
  updateGlobalDefaults,
  validateDefaults,
  type GlobalImportOutcome,
  type GlobalProfile,
  type PolicyDefaults,
} from "../../../v1/src/lib/profile";
import { DOMAIN_RULE_ID, PROTOCOL_ID } from "../../../v1/src/lib/profile";
import { b64urlDecodeStrict, OnePassError } from "../../../v1/src/crypto/protocol.mjs";

export const EXT_STORE_KEY = "onepass.extension.store";
export const EXT_STORE_SCHEMA = "onepass.extension.store";
export const EXT_STORE_VERSION = 1;
export const EXT_BACKUP_PREFIX = "onepass.extension.backup.";
export const EXT_STORE_LOCK = "onepass.extension.store";

export interface ExtensionStore {
  schema: typeof EXT_STORE_SCHEMA;
  version: typeof EXT_STORE_VERSION;
  profile: GlobalProfile | null;
}

export interface ExtensionLoadOutcome {
  store: ExtensionStore;
  /** 存储存在但无法通过校验时为 true；此时 store 为空壳，raw 保留原始值。 */
  corrupted: boolean;
  error: string | null;
  raw: unknown;
}

export interface ExtensionBackup {
  key: string;
  kind: "profile" | "raw";
  text: string;
}

export function emptyExtensionStore(): ExtensionStore {
  return { schema: EXT_STORE_SCHEMA, version: EXT_STORE_VERSION, profile: null };
}

/** 取消文件或存储操作时的最新状态判据；profile 内容签名而不是 12 位短指纹。 */
export function extensionStoreToken(store: ExtensionStore): string {
  return profileSignature(store.profile) ?? "null";
}

/** 原始存储内容 token，仅用于损坏数据重置时判断“仍是同一份损坏数据”。 */
export function rawStoreToken(raw: unknown): string {
  return raw === undefined ? "missing" : JSON.stringify(raw);
}

function nowIso(): string {
  return new Date().toISOString();
}

function newRandomSuffix(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function validateProfile(rawProfile: unknown): GlobalProfile {
  if (!rawProfile || typeof rawProfile !== "object" || Array.isArray(rawProfile)) {
    throw new OnePassError("INVALID_INPUT", "扩展配置中的 profile 不是对象");
  }
  const profile = sanitizeGlobalProfile(rawProfile as GlobalProfile);
  validateDefaults(profile.defaults);
  if (b64urlDecodeStrict(profile.saltB64).length !== 16) {
    throw new OnePassError("INVALID_INPUT", "profileSalt 损坏（必须为 16 字节 base64url）");
  }
  if (profile.protocol !== PROTOCOL_ID) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的协议：${profile.protocol}`);
  }
  if (profile.domainRule !== DOMAIN_RULE_ID) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的域名规则：${profile.domainRule}`);
  }
  if (!profile.fingerprint) {
    throw new OnePassError("INVALID_INPUT", "配置指纹缺失");
  }
  return profile;
}

function validateStore(value: unknown): ExtensionStore {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new OnePassError("INVALID_INPUT", "扩展配置根节点不是对象");
  }
  const raw = value as Partial<ExtensionStore>;
  if (raw.schema !== EXT_STORE_SCHEMA) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `未知的扩展配置 schema：${String(raw.schema)}`);
  }
  if (raw.version !== EXT_STORE_VERSION) {
    throw new OnePassError("UNSUPPORTED_PROTOCOL", `未知的扩展配置版本：${String(raw.version)}`);
  }
  let profile: GlobalProfile | null = null;
  if (raw.profile !== null && raw.profile !== undefined) {
    profile = validateProfile(raw.profile);
  }
  return { schema: EXT_STORE_SCHEMA, version: EXT_STORE_VERSION, profile };
}

/** 读取扩展存储；存储缺失返回空配置，损坏返回空的 store + 原始值 + 错误文本。 */
export async function loadStore(): Promise<ExtensionLoadOutcome> {
  let raw: unknown;
  try {
    const got = await chrome.storage.local.get(EXT_STORE_KEY);
    raw = got[EXT_STORE_KEY];
  } catch (error) {
    return {
      store: emptyExtensionStore(),
      corrupted: true,
      error: `读取扩展配置失败：${(error as Error).message}`,
      raw: undefined,
    };
  }
  if (raw === undefined) {
    return { store: emptyExtensionStore(), corrupted: false, error: null, raw: undefined };
  }
  try {
    return { store: validateStore(raw), corrupted: false, error: null, raw };
  } catch (error) {
    return {
      store: emptyExtensionStore(),
      corrupted: true,
      error: (error as Error).message,
      raw,
    };
  }
}

/** 低层写入：只接受通过校验的结构，写入后回读复核；不在此处处理锁或备份。 */
async function writeStore(store: ExtensionStore): Promise<void> {
  const validated = validateStore(store);
  const payload: ExtensionStore = {
    schema: EXT_STORE_SCHEMA,
    version: EXT_STORE_VERSION,
    profile: validated.profile ? sanitizeGlobalProfile(validated.profile) : null,
  };
  await chrome.storage.local.set({ [EXT_STORE_KEY]: payload });
  const got = await chrome.storage.local.get(EXT_STORE_KEY);
  let readBack: ExtensionStore;
  try {
    readBack = validateStore(got[EXT_STORE_KEY]);
  } catch (error) {
    throw new OnePassError("STORAGE_FAILED", `写入后回读校验失败：${(error as Error).message}`);
  }
  if (extensionStoreToken(readBack) !== extensionStoreToken(payload)) {
    throw new OnePassError("STORAGE_FAILED", "配置写入后回读不一致，已中止后续操作");
  }
}

export function locksAvailable(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
}

/** 所有持久写操作的统一互斥锁；不可用时直接拒绝，绝不放行无协调写入。 */
export async function withStoreLock<T>(task: () => Promise<T>): Promise<T> {
  if (!locksAvailable()) {
    throw new OnePassError("LOCK_UNAVAILABLE", "当前浏览器不支持 Web Locks，无法可靠协调配置写入");
  }
  return (await navigator.locks.request(EXT_STORE_LOCK, { mode: "exclusive" }, task)) as T;
}

/** 在锁内读取并检查预期 token；损坏、并发修改都会拒绝继续。 */
async function lockedCurrent(expectedToken: string): Promise<ExtensionStore> {
  const current = await loadStore();
  if (current.corrupted) {
    throw new OnePassError(
      "CORRUPTED",
      `${current.error ?? "扩展配置已损坏"}；请先在设置页显式清除损坏数据或恢复备份`,
    );
  }
  if (extensionStoreToken(current.store) !== expectedToken) {
    throw new OnePassError("CONFLICT", "配置已在其他页面修改，当前页面的操作已过期；请重新加载配置后再试");
  }
  return current.store;
}

function backupDerivationSignature(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { profile?: { protocol?: unknown; saltB64?: unknown; domainRule?: unknown; defaults?: unknown } };
    if (!parsed || typeof parsed !== "object" || !parsed.profile) return null;
    const profile = parsed.profile;
    return JSON.stringify({
      protocol: profile.protocol ?? null,
      saltB64: profile.saltB64 ?? null,
      domainRule: profile.domainRule ?? null,
      defaults: profile.defaults ?? null,
    });
  } catch {
    return null;
  }
}

async function listBackupStorage(): Promise<Array<{ key: string; text: string }>> {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all)
    .filter((key) => key.startsWith(EXT_BACKUP_PREFIX))
    .sort()
    .reverse()
    .map((key) => ({ key, text: typeof all[key] === "string" ? (all[key] as string) : JSON.stringify(all[key]) }));
}

/**
 * 备份当前全局配置（V1 可导入的全局配置 JSON 文本）。
 * 相同派生参数已有备份时不重复写入；写入失败抛错，调用方必须中止覆盖操作。
 */
async function backupProfile(profile: GlobalProfile): Promise<string> {
  const text = exportGlobalDocument(profile);
  const signature = backupDerivationSignature(text);
  const existing = await listBackupStorage();
  for (const entry of existing) {
    if (entry.key.startsWith(`${EXT_BACKUP_PREFIX}profile-`) && signature && backupDerivationSignature(entry.text) === signature) {
      return entry.key;
    }
  }
  const stamp = nowIso().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const key = `${EXT_BACKUP_PREFIX}profile-${stamp}-${newRandomSuffix()}`;
  await chrome.storage.local.set({ [key]: text });
  const got = await chrome.storage.local.get(key);
  if (got[key] !== text) {
    throw new OnePassError("BACKUP_FAILED", "旧配置备份写入后回读不一致，已中止覆盖操作");
  }
  return key;
}

async function backupRawValue(raw: unknown, reason: string): Promise<string> {
  const text = JSON.stringify(
    { kind: "onepass-extension-corrupted-store", backedUpAt: nowIso(), reason, raw },
    null,
    2,
  );
  const stamp = nowIso().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const key = `${EXT_BACKUP_PREFIX}raw-${stamp}-${newRandomSuffix()}`;
  await chrome.storage.local.set({ [key]: text });
  const got = await chrome.storage.local.get(key);
  if (got[key] !== text) {
    throw new OnePassError("BACKUP_FAILED", "损坏数据备份写入后回读不一致，已中止清除操作");
  }
  return key;
}

/** 列出扩展备份（profile 备份与 raw 备份），按 key 降序（较新的在前）。 */
export async function listBackups(): Promise<ExtensionBackup[]> {
  const entries = await listBackupStorage();
  return entries.map(({ key, text }) => ({
    key,
    text,
    kind: key.startsWith(`${EXT_BACKUP_PREFIX}raw-`) ? "raw" : "profile",
  }));
}

export interface ImportGlobalResult extends GlobalImportOutcome {
  backupKey: string | null;
}

/**
 * 创建新的全局配置（仅在没有任何活动配置时允许）。
 * 必须显式传 expectedToken（用户开始操作时捕获）；不自动覆盖已有配置。
 */
export async function createProfile(expectedToken: string, args: { name?: string; defaults: PolicyDefaults }): Promise<GlobalProfile> {
  return withStoreLock(async () => {
    const current = await lockedCurrent(expectedToken);
    if (current.profile) {
      throw new OnePassError("CONFLICT", "已存在全局配置；如要替换请使用导入或先移除当前配置");
    }
    const profile = await buildGlobalProfile({ name: args.name, defaults: args.defaults });
    await writeStore({ schema: EXT_STORE_SCHEMA, version: EXT_STORE_VERSION, profile });
    return profile;
  });
}

/**
 * 导入 V1 全局配置文件内容。解析与指纹重算复用 V1 的 importGlobalDocument。
 * 若当前已有配置，覆盖前先备份；备份失败则拒绝写入。
 */
export async function importGlobalProfile(text: string, expectedToken: string): Promise<ImportGlobalResult> {
  const outcome = await importGlobalDocument(text);
  return withStoreLock(async () => {
    const current = await lockedCurrent(expectedToken);
    let backupKey: string | null = null;
    if (current.profile) {
      backupKey = await backupProfile(current.profile);
    }
    await writeStore({ schema: EXT_STORE_SCHEMA, version: EXT_STORE_VERSION, profile: outcome.profile });
    return { ...outcome, backupKey };
  });
}

/** 保存默认规则：Salt 不变，先备份旧配置，再写回按内容重算指纹的新配置。 */
export async function saveDefaults(expectedToken: string, defaults: PolicyDefaults): Promise<GlobalProfile> {
  validateDefaults(defaults);
  return withStoreLock(async () => {
    const current = await lockedCurrent(expectedToken);
    if (!current.profile) {
      throw new OnePassError("INVALID_INPUT", "当前没有活动全局配置，无法修改默认规则");
    }
    await backupProfile(current.profile);
    const next = await updateGlobalDefaults(current.profile, defaults);
    await writeStore({ schema: EXT_STORE_SCHEMA, version: EXT_STORE_VERSION, profile: next });
    return next;
  });
}

/** 移除当前全局配置：先备份再置空；备份失败则拒绝移除。 */
export async function removeProfile(expectedToken: string): Promise<{ backupKey: string }> {
  return withStoreLock(async () => {
    const current = await lockedCurrent(expectedToken);
    if (!current.profile) {
      throw new OnePassError("INVALID_INPUT", "当前没有活动全局配置");
    }
    const backupKey = await backupProfile(current.profile);
    await writeStore({ schema: EXT_STORE_SCHEMA, version: EXT_STORE_VERSION, profile: null });
    return { backupKey };
  });
}

/**
 * 损坏数据重置：仅用于“存储存在但无法读取”的显式恢复流程。
 * 先备份原始值再删除存储键；删除后回读确认；不删除任何已有备份。
 */
export async function resetCorruptedStore(expectedRawToken: string): Promise<{ backupKey: string }> {
  return withStoreLock(async () => {
    const got = await chrome.storage.local.get(EXT_STORE_KEY);
    const raw = got[EXT_STORE_KEY];
    if (raw === undefined) {
      throw new OnePassError("INVALID_INPUT", "当前没有需要清除的本地配置");
    }
    if (rawStoreToken(raw) !== expectedRawToken) {
      throw new OnePassError("CONFLICT", "本地数据已发生变化，当前页面的清除操作已过期；请重新加载后再试");
    }
    try {
      validateStore(raw);
    } catch {
      // 只有损坏的数据才允许走本流程，避免把正常配置当作损坏数据清掉。
      const backupKey = await backupRawValue(raw, "corrupted-reset");
      await chrome.storage.local.remove(EXT_STORE_KEY);
      const after = await chrome.storage.local.get(EXT_STORE_KEY);
      if (after[EXT_STORE_KEY] !== undefined) {
        throw new OnePassError("STORAGE_FAILED", "清除损坏数据后回读仍存在，已中止");
      }
      return { backupKey };
    }
    throw new OnePassError("INVALID_INPUT", "当前配置可正常读取，不需要按损坏数据清除");
  });
}

/** 调用 storage.local.setAccessLevel 限定可信扩展上下文；不支持或失败时返回 false。 */
export async function restrictStorageAccess(): Promise<boolean> {
  const setAccessLevel = chrome.storage.local.setAccessLevel;
  if (typeof setAccessLevel !== "function") return false;
  try {
    await setAccessLevel.call(chrome.storage.local, { accessLevel: "TRUSTED_CONTEXTS" });
    return true;
  } catch {
    return false;
  }
}

/** 监听扩展存储键变化（只用于本轮扩展自己的配置键，不含备份键）。 */
export function subscribeStore(listener: () => void): () => void {
  const handler = (changes: Record<string, ChromeStorageChange>, areaName: string): void => {
    if (areaName === "local" && changes[EXT_STORE_KEY]) listener();
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}
