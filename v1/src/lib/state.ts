/**
 * 应用状态：StoreV1 的内存镜像 + 明确定义的持久化入口。
 * 所有写路径都经过 persist()，损坏时（corrupted=true）拒绝写入，避免覆盖用户数据。
 */
import { reactive } from "vue";
import {
  emptyStore,
  loadStore,
  saveStore,
  exportDocument,
  importDocument,
  buildProfile,
  type Profile,
  type StoreV1,
  type ImportOutcome,
} from "./profile";
import { clearMasterPassword } from "./session";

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
  generatedAt: number;
}

export const state = reactive({
  store: emptyStore() as StoreV1,
  view: "generate" as ViewName,
  corrupted: false,
  errorMessage: "",
  updateReady: false,
  generated: null as GeneratedRecord | null,
  busy: false,
});

export function initStore(): void {
  const outcome = loadStore();
  state.store = outcome.store;
  state.corrupted = outcome.corrupted;
  state.errorMessage = outcome.error ?? "";
}

export function persist(): void {
  if (state.corrupted) return;
  saveStore(state.store);
}

export function activeProfile(): Profile | null {
  const { activeProfileId } = state.store.preferences;
  return state.store.profiles.find((profile) => profile.id === activeProfileId) ?? state.store.profiles[0] ?? null;
}

export function setActiveProfile(id: string): void {
  state.store.preferences.activeProfileId = id;
  persist();
}

export async function createProfile(args: Parameters<typeof buildProfile>[0]): Promise<Profile> {
  const profile = await buildProfile(args);
  state.store.profiles.push(profile);
  state.store.preferences.activeProfileId = profile.id;
  persist();
  return profile;
}

export async function replaceProfile(id: string, args: Parameters<typeof buildProfile>[0]): Promise<Profile> {
  const index = state.store.profiles.findIndex((profile) => profile.id === id);
  if (index < 0) throw new Error("Profile 不存在");
  const previous = state.store.profiles[index]!;
  const rebuilt = await buildProfile({ ...args, id, saltB64: previous.saltB64 });
  rebuilt.createdAt = previous.createdAt;
  state.store.profiles[index] = rebuilt;
  persist();
  return rebuilt;
}

export function deleteProfile(id: string): void {
  state.store.profiles = state.store.profiles.filter((profile) => profile.id !== id);
  if (state.store.preferences.activeProfileId === id) {
    state.store.preferences.activeProfileId = state.store.profiles[0]?.id ?? null;
  }
  persist();
}

export function exportCurrent(): string {
  return exportDocument(state.store);
}

export async function importIntoStore(text: string): Promise<ImportOutcome> {
  const outcome = await importDocument(text, state.store.profiles);
  state.store.profiles.push(...outcome.profiles);
  if (!state.store.preferences.activeProfileId && state.store.profiles[0]) {
    state.store.preferences.activeProfileId = state.store.profiles[0].id;
  }
  persist();
  return outcome;
}

export function resetStore(): void {
  state.store = emptyStore();
  state.corrupted = false;
  state.errorMessage = "";
  clearMasterPassword();
  persist();
}

export function clearGenerated(): void {
  state.generated = null;
}
