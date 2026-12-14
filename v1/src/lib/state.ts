/**
 * 应用级状态与操作（Stage 4 T01/T06）。
 *
 * 设计原则：
 *   - 全局 Profile 只有一条（可为空），没有“多配置切换/归档”；
 *   - 网站、账号、修订号与本次密码规则都是临时生成状态，不进存储；
 *   - 迁移与旧数据只读保留，界面必须显式操作，数据不静默删除或改写。
 */
import { reactive } from "vue";
import {
  STORE_KEY,
  backupRawText,
  backupProfileDocument,
  backupLegacyText,
  emptyStore,
  exportGlobalDocument,
  globalProfileFromLegacy,
  importGlobalDocument,
  loadStore,
  rawStoreText,
  removeLegacyBackups,
  resetStoreStorage,
  saveStore,
  storeToken,
  updateGlobalDefaults,
  type GlobalProfile,
  type PolicyDefaults,
  type StoreV3,
} from "./profile";

export type ViewName = "generate" | "settings";

export interface GeneratedRecord {
  password: string;
  attempts: number;
  bytesConsumed: number;
  elapsedMs: number;
  /** 本次生成实际使用的完整参数快照（不复用响应式状态）。 */
  protocol: string;
  domainRule: string;
  saltB64: string;
  siteId: string;
  accountId: string;
  revision: number;
  length: number;
  charset: string;
  requiredMask: number;
  /** default = 全局 Profile；exception = 例外元数据。 */
  source: "default" | "exception";
  generatedAt: string;
}

export const state = reactive({
  store: emptyStore() as StoreV3,
  view: "generate" as ViewName,
  corrupted: false,
  errorMessage: null as string | null,
  noticeMessage: null as string | null,
  updateReady: false,
  /** 跨标签页检测到配置变化时递增，用 key 强制重建生成页（清空主密码与结果）。 */
  reloadToken: 0,
  /** 其他页面已修改配置：当前草稿基于旧 token，保存必须被拒绝（FCL-01）。 */
  storeConflict: false,
  generated: null as GeneratedRecord | null,
  /** 迁移提示（本次会话内展示一次），内容来自 loadStore().migration.notes。 */
  migrationNotes: [] as string[],
  migratedFromLegacy: false,
  /** 迁移前的原始存储文本（仅内存；用于“下载旧数据”按钮）。 */
  legacyRawText: null as string | null,
  backupKey: null as string | null,
});

export async function initStore(): Promise<void> {
  const outcome = await loadStore();
  state.store = outcome.store;
  state.corrupted = outcome.corrupted;
  state.errorMessage = outcome.error;
  state.migratedFromLegacy = outcome.migrated;
  state.legacyRawText = outcome.legacyRawText;
  state.migrationNotes = outcome.store.migration.notes.slice();
  if (outcome.corrupted) {
    // 损坏时不覆盖原数据：保留原始文本等待用户导出/重置。
    return;
  }
  if (outcome.migrated && outcome.legacyRawText) {
    // 旧格式迁移前必须先把原文写进独立备份；备份失败就绝不写新格式。
    const key = backupLegacyText(outcome.legacyRawText);
    if (!key) {
      state.errorMessage = "旧数据备份失败（本地存储不可写）；为避免丢失，本次没有写入新格式。请先导出旧数据。";
      state.migratedFromLegacy = false;
      return;
    }
    state.backupKey = key;
    try {
      saveStore(outcome.store);
    } catch (error) {
      state.errorMessage = (error as Error).message;
      state.migratedFromLegacy = false;
    }
  }
}

export function persist(): void {
  if (state.corrupted) return;
  try {
    saveStore(state.store);
  } catch (error) {
    state.errorMessage = (error as Error).message;
  }
}

export function activeProfile(): GlobalProfile | null {
  return state.store.profile;
}

export function setNotice(message: string | null): void {
  state.noticeMessage = message;
}

export function setView(view: ViewName): void {
  state.view = view;
}

export function clearGenerated(): void {
  state.generated = null;
}

const STORE_LOCK_NAME = "onepass.v1.store";

/** 目标浏览器是否提供 Web Locks（用于向界面如实说明互斥能力）。 */
export function canUseStoreLocks(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
}

/**
 * 配置写入互斥：支持 Web Locks 时用命名锁串行化同源标签页的“备份 + 写入”；
 * 不支持时退化为“写入前重新读取并比对内容”，并如实标注能力差异。
 */
async function withStoreLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks?.request) return task();
  return (await locks.request(STORE_LOCK_NAME, { mode: "exclusive" }, () => task())) as T;
}

function conflictError(): Error {
  return new Error("全局配置已在其他页面变更；为防止覆盖，本页没有写入。请刷新页面后重试。");
}

/**
 * 捕获“用户开始编辑时”的存储内容 token（FCL-01）。
 * 必须在用户进入编辑事务/点击操作的同步阶段调用；之后 storage 事件刷新内存
 * 也不会改变这个值，旧草稿因此不会被视为基于最新配置。
 */
export function captureStoreToken(): string {
  return storeToken(state.store);
}

/** 放弃旧草稿、重新加载持久化配置（由冲突提示中的“重新加载”按钮调用）。 */
export async function reloadStore(): Promise<void> {
  await initStore();
  state.storeConflict = false;
}

/**
 * 锁内冲突检查：用“编辑时捕获的 token”与锁内重新读取的持久化 store 比较。
 * 绝不能用 state.store（它可能刚被 storage 事件刷新），否则旧草稿会误通过。
 */
function assertExpected(expected: string, fresh: StoreV3): void {
  if (storeToken(fresh) !== expected) throw conflictError();
}

/** 锁内重新读取持久化事实；损坏/不可读时拒绝任何写入。 */
async function readFreshStore(): Promise<StoreV3> {
  const outcome = await loadStore();
  if (outcome.corrupted) throw new Error("本地存储无法读取或已损坏，已中止写入。");
  return outcome.store;
}

export function resetAll(): void {
  resetStoreStorage();
  state.store = emptyStore();
  state.corrupted = false;
  state.errorMessage = null;
  state.noticeMessage = null;
  state.generated = null;
  state.migrationNotes = [];
  state.migratedFromLegacy = false;
  state.legacyRawText = null;
  state.backupKey = null;
}

/**
 * 彻底清除 V1 数据。破坏性操作同样进入写入锁：避免与其它标签页的“备份+写入”交错，
 * 出现“备份写回已删除存储”或“清除后又被写入”的半完成状态。
 */
export async function clearAllData(): Promise<void> {
  // 损坏存储也必须允许“重置”恢复；此处以原始文本作为比较基线，
  // 不要求当前存储可解析（解析失败正是需要重置的常见场景）。
  const expectedRaw = rawStoreText();
  if (!canUseStoreLocks()) {
    throw new Error(
      "当前浏览器不支持跨标签页互斥，已禁用“彻底清除”；请先导出配置，或在支持 Web Locks 的浏览器中重试。",
    );
  }
  await withStoreLock(async () => {
    if (rawStoreText() !== expectedRaw) throw conflictError();
    resetStoreStorage();
    if (localStorage.getItem(STORE_KEY) !== null) {
      throw new Error("本地数据清除失败：存储仍可读到配置。请刷新后重试，界面不会显示成功。");
    }
    resetAll();
  });
}

/**
 * 保存全局 Profile（仅用于“首次创建”或迁移确认）。
 * 替换已有配置必须走 importProfile：它会先备份旧配置。
 */
export async function setProfile(profile: GlobalProfile, expectedToken?: string): Promise<void> {
  const expected = expectedToken ?? captureStoreToken();
  await withStoreLock(async () => {
    const fresh = await readFreshStore();
    if (fresh.profile) throw new Error("已有全局配置；替换配置必须走“恢复/导入”，以便先备份旧配置。");
    assertExpected(expected, fresh);
    const next: StoreV3 = {
      ...fresh,
      profile,
      migration: { pending: false, candidateId: null, notes: fresh.migration.notes },
    };
    try {
      saveStore(next);
    } catch (error) {
      state.store = fresh;
      throw error;
    }
    state.store = next;
    state.storeConflict = false;
  });
}

/** 修改全局默认规则（Salt 不变）。只在用户显式确认后调用。 */
export async function saveDefaults(defaults: PolicyDefaults, expectedToken?: string): Promise<GlobalProfile> {
  const expected = expectedToken ?? captureStoreToken();
  return withStoreLock(async () => {
    const fresh = await readFreshStore();
    assertExpected(expected, fresh);
    const current = fresh.profile;
    if (!current) throw new Error("当前没有全局配置");
    // 先持久备份旧配置并确认可回读；失败必须中止，避免“改了默认规则、旧环境却没有可恢复副本”。
    const backupKey = backupProfileDocument(current);
    const next = await updateGlobalDefaults(current, defaults);
    const nextStore: StoreV3 = { ...fresh, profile: next };
    try {
      saveStore(nextStore);
    } catch (error) {
      // 写入失败：内存回到持久化事实，界面不能显示“已保存”。
      state.store = fresh;
      throw error;
    }
    state.store = nextStore;
    state.storeConflict = false;
    state.noticeMessage = `已保存新的默认规则；修改前的配置已自动备份（${backupKey}），可在“备份与恢复”下载。`;
    return next;
  });
}

/** 迁移待确认：useCandidate=true 用候选旧配置的 Salt/规则建全局配置；false 从空开始。 */
export async function resolveMigration(useCandidate: boolean, expectedToken?: string): Promise<void> {
  const expected = expectedToken ?? captureStoreToken();
  await withStoreLock(async () => {
    const fresh = await readFreshStore();
    assertExpected(expected, fresh);
    const migration = fresh.migration;
    const candidate = useCandidate
      ? fresh.legacy.find((entry) => entry.id === migration.candidateId && entry.usable)
      : undefined;
    if (useCandidate && !candidate) throw new Error("候选旧配置不存在或不可用");
    const profile = candidate ? await globalProfileFromLegacy(candidate) : null;
    const nextStore: StoreV3 = {
      ...fresh,
      profile,
      migration: {
        pending: false,
        candidateId: null,
        notes: [
          ...migration.notes,
          candidate
            ? "已将所选旧配置的 Salt 与默认规则转为全局配置。"
            : "已从空配置开始；旧数据仍保留在历史数据中。",
        ],
      },
    };
    try {
      saveStore(nextStore);
    } catch (error) {
      state.store = fresh;
      throw error;
    }
    state.store = nextStore;
    state.storeConflict = false;
  });
}

export async function importProfile(
  text: string,
  expectedToken?: string,
): Promise<{ notes: string[]; droppedSiteFields: string[] }> {
  const expected = expectedToken ?? captureStoreToken();
  const rawAtStart = rawStoreText();
  // 先完成纯解析校验；解析失败不触碰任何存储。
  const outcome = await importGlobalDocument(text);
  return withStoreLock(async () => {
    const raw = rawStoreText();
    let fresh: StoreV3;
    if (state.corrupted) {
      // 用户显式用备份修复损坏数据：覆盖前先备份损坏原文，失败则中止。
      if (rawStoreText() !== rawAtStart) throw conflictError();
      if (raw && !backupRawText(raw)) {
        throw new Error("损坏数据的备份写入失败，已中止导入；原数据未被覆盖。");
      }
      fresh = emptyStore();
    } else {
      fresh = await readFreshStore();
      assertExpected(expected, fresh);
      if (fresh.profile) backupProfileDocument(fresh.profile);
    }
    const nextStore: StoreV3 = {
      ...fresh,
      profile: outcome.profile,
      migration: { pending: false, candidateId: null, notes: [] },
    };
    try {
      saveStore(nextStore);
    } catch (error) {
      state.store = fresh;
      throw error;
    }
    state.corrupted = false;
    state.errorMessage = null;
    state.store = nextStore;
    state.storeConflict = false;
    return { notes: outcome.notes, droppedSiteFields: outcome.droppedSiteFields };
  });
}

/** 移除当前全局配置（保留历史数据与自动备份，可随时再导入恢复）。 */
export async function removeGlobalProfile(expectedToken?: string): Promise<void> {
  const expected = expectedToken ?? captureStoreToken();
  if (!canUseStoreLocks()) {
    throw new Error(
      "当前浏览器不支持跨标签页互斥，已禁用“移除全局配置”；请先导出配置，或在支持 Web Locks 的浏览器中重试。",
    );
  }
  await withStoreLock(async () => {
    const fresh = await readFreshStore();
    assertExpected(expected, fresh);
    const current = fresh.profile;
    if (!current) throw new Error("当前没有全局配置");
    backupProfileDocument(current);
    const nextStore: StoreV3 = {
      ...fresh,
      profile: null,
      migration: {
        pending: false,
        candidateId: null,
        notes: [...fresh.migration.notes, "已移除全局配置；修改前的配置备份仍保留，可在“备份与恢复”下载。"],
      },
    };
    try {
      saveStore(nextStore);
    } catch (error) {
      state.store = fresh;
      throw error;
    }
    state.store = nextStore;
    state.storeConflict = false;
    state.generated = null;
  });
}

/** 删除历史记录与迁移前备份（不动当前全局配置与 Profile 自动备份）。 */
export async function deleteLegacyData(expectedToken?: string): Promise<void> {
  const expected = expectedToken ?? captureStoreToken();
  if (!canUseStoreLocks()) {
    throw new Error(
      "当前浏览器不支持跨标签页互斥，已禁用“删除历史数据”；请先导出配置，或在支持 Web Locks 的浏览器中重试。",
    );
  }
  await withStoreLock(async () => {
    const fresh = await readFreshStore();
    assertExpected(expected, fresh);
    const nextStore: StoreV3 = {
      ...fresh,
      legacy: [],
      migration: { pending: false, candidateId: null, notes: [] },
    };
    try {
      saveStore(nextStore);
    } catch (error) {
      state.store = fresh;
      throw error;
    }
    state.store = nextStore;
    state.storeConflict = false;
    state.legacyRawText = null;
    state.backupKey = null;
    state.migratedFromLegacy = false;
    // 危险设置变化：使结果失效，避免“来源/历史状态”陈旧。
    state.generated = null;
    removeLegacyBackups();
  });
}

export function exportProfile(): string {
  const current = activeProfile();
  if (!current) throw new Error("当前没有全局配置，无法导出");
  return exportGlobalDocument(current);
}

/** 下载任意文本（界面按钮用；不触碰秘密数据）。 */
export function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportLegacyEntry(entryId: string): string {
  const entry = state.store.legacy.find((item) => item.id === entryId);
  if (!entry) throw new Error("历史配置不存在");
  return JSON.stringify(
    {
      schema: "onepass.v1.legacy-entry",
      sourceVersion: entry.sourceVersion,
      label: entry.label,
      usable: entry.usable,
      reason: entry.reason,
      profile: entry.raw,
    },
    null,
    2,
  );
}

export function allLegacyDocument(): string {
  return JSON.stringify(
    {
      schema: "onepass.v1.legacy-export",
      exportedAt: new Date().toISOString(),
      entries: state.store.legacy.map((entry) => ({
        sourceVersion: entry.sourceVersion,
        label: entry.label,
        usable: entry.usable,
        reason: entry.reason,
        profile: entry.raw,
      })),
    },
    null,
    2,
  );
}

export { STORE_KEY, rawStoreText };
