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
  backupProfileDocument,
  backupLegacyText,
  emptyStore,
  exportGlobalDocument,
  globalProfileFromLegacy,
  importGlobalDocument,
  loadStore,
  persistedProfileId,
  rawStoreText,
  removeLegacyBackups,
  resetStoreStorage,
  saveStore,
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
  siteId: string;
  accountId: string;
  revision: number;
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
  if (outcome.migrated) {
    if (outcome.legacyRawText) state.backupKey = backupLegacyText(outcome.legacyRawText);
    try {
      saveStore(outcome.store);
    } catch (error) {
      state.errorMessage = (error as Error).message;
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

/** 在写入前确认本页没有落后于其它标签页：否则拒绝写入，避免静默覆盖最新配置。 */
function assertStoreFresh(): void {
  const persisted = persistedProfileId();
  const local = state.store.profile?.id ?? null;
  if (persisted !== local) {
    throw new Error("全局配置已在其他页面变更；为防止覆盖，本页没有写入。请刷新页面后重试。");
  }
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

/** 保存全局 Profile（创建或替换）；调用方负责在替换前提示备份。 */
export function setProfile(profile: GlobalProfile): void {
  state.store.profile = profile;
  state.store.migration = { pending: false, candidateId: null, notes: state.store.migration.notes };
  persist();
}

/** 修改全局默认规则（Salt 不变）。只在用户显式确认后调用。 */
export async function saveDefaults(defaults: PolicyDefaults): Promise<GlobalProfile> {
  const current = activeProfile();
  if (!current) throw new Error("当前没有全局配置");
  assertStoreFresh();
  // 先持久备份旧配置；备份失败必须中止，避免“改了默认规则、旧环境却没有可恢复副本”。
  const backupKey = backupProfileDocument(current);
  const next = await updateGlobalDefaults(current, defaults);
  state.store.profile = next;
  persist();
  state.noticeMessage = `已保存新的默认规则；修改前的配置已自动备份（${backupKey}），可在“备份与恢复”下载。`;
  return next;
}

/** 迁移待确认：useCandidate=true 用候选旧配置的 Salt/规则建全局配置；false 从空开始。 */
export async function resolveMigration(useCandidate: boolean): Promise<void> {
  const migration = state.store.migration;
  const candidate = useCandidate
    ? state.store.legacy.find((entry) => entry.id === migration.candidateId && entry.usable)
    : undefined;
  if (useCandidate && !candidate) throw new Error("候选旧配置不存在或不可用");
  const profile = candidate ? await globalProfileFromLegacy(candidate) : null;
  state.store.profile = profile;
  state.store.migration = {
    pending: false,
    candidateId: null,
    notes: [
      ...state.store.migration.notes,
      candidate ? "已将所选旧配置的 Salt 与默认规则转为全局配置。" : "已从空配置开始；旧数据仍保留在历史数据中。",
    ],
  };
  persist();
}

export async function importProfile(text: string): Promise<{ notes: string[]; droppedSiteFields: string[] }> {
  const previous = activeProfile();
  if (previous) {
    assertStoreFresh();
    // 替换前必须留下可恢复的旧配置备份；失败则中止导入。
    backupProfileDocument(previous);
  }
  const outcome = await importGlobalDocument(text);
  if (state.corrupted) {
    // 用户显式用备份修复损坏数据：此时才允许覆盖损坏原文（原文仍可先行下载）。
    state.corrupted = false;
    state.errorMessage = null;
    state.store = emptyStore();
  }
  state.store.profile = outcome.profile;
  state.store.migration = { pending: false, candidateId: null, notes: [] };
  persist();
  return { notes: outcome.notes, droppedSiteFields: outcome.droppedSiteFields };
}

/** 移除当前全局配置（保留历史数据与自动备份，可随时再导入恢复）。 */
export function removeGlobalProfile(): void {
  const current = activeProfile();
  if (!current) throw new Error("当前没有全局配置");
  assertStoreFresh();
  backupProfileDocument(current);
  state.store.profile = null;
  state.store.migration = {
    pending: false,
    candidateId: null,
    notes: [...state.store.migration.notes, "已移除全局配置；修改前的配置备份仍保留，可在“备份与恢复”下载。"],
  };
  state.generated = null;
  persist();
}

/** 删除历史记录与迁移前备份（不动当前全局配置与 Profile 自动备份）。 */
export function deleteLegacyData(): void {
  assertStoreFresh();
  state.store.legacy = [];
  state.store.migration = { pending: false, candidateId: null, notes: [] };
  state.legacyRawText = null;
  state.backupKey = null;
  state.migratedFromLegacy = false;
  removeLegacyBackups();
  persist();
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
