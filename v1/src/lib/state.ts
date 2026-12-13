/**
 * 全局状态与应用级操作。
 *
 * Stage 3 §三-C：本层不再提供“多配置切换”。任意时刻最多一条活动配置参与生成，
 * 历史配置以 archived=true 只读保留；需要换参数时必须“创建或导入新配置”。
 * 所有会改变派生结果的字段（Salt/长度/字符集/掩码/Site ID/账号/修订号）都不提供原地修改入口。
 */
import { reactive } from "vue";
import {
  STORE_KEY,
  applyMetaEdit,
  buildProfile,
  derivationFieldsChanged,
  emptyStore,
  exportDocument,
  importDocument,
  loadStore,
  randomId,
  resetStoreStorage,
  saveStore,
  type ImportOutcome,
  type Profile,
  type StoreV2,
} from "./profile";

export type ViewName = "generate" | "profiles" | "settings";

export interface GeneratedRecord {
  password: string;
  attempts: number;
  bytesConsumed: number;
  elapsedMs: number;
  profileId: string;
  profileName: string;
  siteId: string;
  accountId: string;
  generatedAt: string;
}

export const state = reactive({
  store: emptyStore() as StoreV2,
  view: "generate" as ViewName,
  corrupted: false,
  errorMessage: null as string | null,
  noticeMessage: null as string | null,
  updateReady: false,
  generated: null as GeneratedRecord | null,
  busy: false,
  /** 最近一次导入的备注（迁移/兼容提示），仅界面展示。 */
  importNotes: [] as string[],
  /** 迁移提示：本次启动是否从 v1 存储升级。 */
  migratedFromV1: false,
});

export function initStore(): void {
  const outcome = loadStore();
  state.store = outcome.store;
  state.corrupted = outcome.corrupted;
  state.migratedFromV1 = outcome.migrated;
  state.errorMessage = outcome.error;
  if (outcome.corrupted) {
    // 损坏时不覆盖原数据：保留原始字符串等待用户导出/重置。
    return;
  }
  if (outcome.migrated) {
    // 迁移结果立即落盘，保证下次启动按 v2 读取。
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

/** 当前唯一活动配置；没有则返回 null（界面提示创建或导入）。 */
export function activeProfile(): Profile | null {
  return state.store.profiles.find((profile) => !profile.archived) ?? null;
}

export function archivedProfiles(): Profile[] {
  return state.store.profiles.filter((profile) => profile.archived);
}

export function setNotice(message: string | null): void {
  state.noticeMessage = message;
}

/** 仅可修改展示字段；派生字段的修改会被数据层拒绝（见 profile.derivationFieldsChanged）。 */
export function saveActiveMeta(meta: { name?: string; siteInput?: string }): Profile {
  const current = activeProfile();
  if (!current) throw new Error("当前没有活动配置");
  const next = applyMetaEdit(current, meta);
  // 运行时兜底：展示字段的保存绝不允许顺带改动任何影响密码结果的字段。
  const changed = derivationFieldsChanged(current, next);
  if (changed.length > 0) {
    throw new Error(`保存被拒绝：不允许原地修改派生参数（${changed.join("、")}）；请创建或导入新配置。`);
  }
  state.store.profiles = state.store.profiles.map((profile) => (profile.id === current.id ? next : profile));
  persist();
  return next;
}

function archiveActive(reason: string): void {
  state.store.profiles = state.store.profiles.map((profile) =>
    profile.archived ? profile : { ...profile, archived: true, archivedReason: reason },
  );
}

/**
 * 创建新配置。旧配置自动归档（原因 replaced），数据不删除，避免误删与不可逆。
 * 新配置成为唯一活动配置。
 */
export async function createConfig(args: Parameters<typeof buildProfile>[0]): Promise<Profile> {
  const profile = await buildProfile(args);
  archiveActive("replaced");
  state.store.profiles = [...state.store.profiles, profile];
  state.store.preferences.activeProfileId = profile.id;
  persist();
  return profile;
}

/** 导入单文档配置；旧活动配置归档，导入项成为唯一活动配置。 */
export async function importConfig(text: string): Promise<ImportOutcome> {
  const outcome = await importDocument(text);
  const existing = activeProfile();
  let profile = outcome.profile;
  if (existing && existing.id === profile.id) profile = { ...profile, id: randomId() };
  if (state.store.profiles.some((item) => item.id === profile.id)) profile = { ...profile, id: randomId() };
  archiveActive("replaced");
  state.store.profiles = [...state.store.profiles, profile];
  state.store.preferences.activeProfileId = profile.id;
  state.importNotes = outcome.notes;
  persist();
  return { ...outcome, profile };
}

export function exportActive(): string {
  const current = activeProfile();
  if (!current) throw new Error("当前没有活动配置，无法导出");
  return exportDocument(current);
}

export function resetStore(): void {
  resetStoreStorage();
  state.store = emptyStore();
  state.corrupted = false;
  state.errorMessage = null;
  state.noticeMessage = null;
  state.generated = null;
  state.importNotes = [];
  state.migratedFromV1 = false;
}

export function clearGenerated(): void {
  state.generated = null;
}

export function setView(view: ViewName): void {
  state.view = view;
}

export { STORE_KEY };
