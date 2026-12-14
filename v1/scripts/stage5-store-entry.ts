/**
 * Stage 5 配置/备份/并发写入的定向测试（S5-02、S5-03、S5-04）。
 *
 * 通过 Vite SSR 打包后由 test-stage5-store.mjs 执行；使用内存 localStorage 模拟浏览器，
 * 不接触真实浏览器数据，也不包含任何真实密码或账户。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGlobalProfile,
  emptyStore,
  saveStore,
  listProfileBackups,
  backupProfileDocument,
  backupLegacyText,
  removeLegacyBackups,
  BACKUP_KEY_PREFIX,
  STORE_KEY,
  exportGlobalDocument,
  type StoreV3,
} from "../src/lib/profile";
import { initStore, state, setProfile, saveDefaults, clearAllData, canUseStoreLocks, importProfile } from "../src/lib/state";
import { PRESETS } from "../src/crypto/protocol.mjs";

class MemoryStorage {
  private map = new Map<string, string>();
  failSet = false;
  /** 模拟“不抛错但静默丢弃写入”的隐私模式。 */
  dropSet = false;
  /** 只让指定 key 的写入失败（用于“备份成功、新配置写入失败”）。 */
  failKeys = new Set<string>();
  failRemove = false;
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.failSet) throw new Error("SimulatedQuotaExceeded");
    if (this.failKeys.has(key)) throw new Error("SimulatedQuotaExceeded");
    if (this.dropSet) return;
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    if (this.failRemove) throw new Error("SimulatedRemoveFailed");
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
// 明确模拟“不支持 Web Locks”的浏览器：写入仍要靠锁内重读 + 内容比对兜底。
Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });

const defaults = { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 };

async function makeProfile(name: string, len = 16) {
  return buildGlobalProfile({ name, defaults: { ...defaults, length: len } });
}

test("saveStore：写入后回读校验；写入失败抛错且不留下半成品", async () => {
  storage.clear();
  const profile = await makeProfile("A");
  const store = emptyStore() as StoreV3;
  store.profile = profile;
  saveStore(store);
  assert.equal(storage.getItem(STORE_KEY)?.includes(profile.id), true, "写入内容应在存储中");

  storage.failSet = true;
  assert.throws(() => saveStore({ ...store, profile: null }), /STORAGE_FAILED|写入/, "写失败必须抛出可识别错误");
  storage.failSet = false;
  assert.equal(storage.getItem(STORE_KEY)?.includes(profile.id), true, "失败后旧内容必须保持不变");
});

test("备份：内容相同去重；内容不同新增；不因数量自动删除", async () => {
  storage.clear();
  const first = await makeProfile("A");
  const key1 = backupProfileDocument(first);
  const key1again = backupProfileDocument(first);
  assert.ok(key1);
  assert.equal(key1again, key1, "相同派生内容必须复用同一备份，而不是累积重复副本");
  assert.equal(listProfileBackups().length, 1);

  const second = await makeProfile("B", 20);
  const key2 = backupProfileDocument(second);
  assert.ok(key2 && key2 !== key1);
  const third = await makeProfile("C", 24);
  backupProfileDocument(third);
  assert.equal(listProfileBackups().length, 3, "不同内容的备份不得被自动删除");
  const reread = listProfileBackups().map((item) => item.text);
  assert.equal(reread.length, 3);
  assert.ok(reread.some((text) => text.includes(second.fingerprint)), "备份必须可回读且内容完整");
});

test("saveDefaults：备份失败时不得改写持久化配置", async () => {
  storage.clear();
  const profile = await makeProfile("A");
  await initStore();
  await setProfile(profile);
  const before = storage.getItem(STORE_KEY);
  storage.failSet = true;
  await assert.rejects(saveDefaults({ ...defaults, length: 20 }), /BACKUP_FAILED|备份|写入/);
  storage.failSet = false;
  assert.equal(storage.getItem(STORE_KEY), before, "备份失败后持久化内容必须原样保留");
  assert.equal(state.store.profile?.defaults.length, 16, "内存状态也必须回到未修改");
});

test("saveDefaults：备份成功但新配置写入失败时，不进入虚假的成功状态", async () => {
  storage.clear();
  const profile = await makeProfile("A");
  await initStore();
  await setProfile(profile);
  const before = storage.getItem(STORE_KEY);
  const noticeBefore = state.noticeMessage;
  try {
    storage.failKeys.add(STORE_KEY);
    await assert.rejects(saveDefaults({ ...defaults, length: 20 }), /STORAGE_FAILED|写入/);
  } finally {
    storage.failKeys.delete(STORE_KEY);
  }
  assert.equal(storage.getItem(STORE_KEY), before, "新配置写入失败后旧配置必须原样保留");
  assert.equal(state.store.profile?.defaults.length, 16, "内存状态必须回到旧配置");
  assert.equal(state.noticeMessage, noticeBefore, "不得提示“已保存”");
  const backups = listProfileBackups().map((item) => item.text);
  assert.ok(
    backups.some((text) => text.includes(profile.fingerprint)),
    "写入失败前完成的备份应保留，供后续恢复",
  );
});

test("saveStore：静默丢弃写入（隐私模式）必须被回读校验发现", () => {
  storage.clear();
  const store = emptyStore() as StoreV3;
  storage.setItem(STORE_KEY, "{}");
  const before = storage.getItem(STORE_KEY);
  try {
    storage.dropSet = true;
    assert.throws(() => saveStore(store), /STORAGE_FAILED|写入/);
  } finally {
    storage.dropSet = false;
  }
  assert.equal(storage.getItem(STORE_KEY), before, "静默丢弃不得被当成成功");
});

test("跨标签页：外部已改写时，陈旧写入被拒绝且不覆盖他人数据", async () => {
  storage.clear();
  const mine = await makeProfile("mine");
  await initStore();
  await setProfile(mine);

  // 模拟另一个标签页写入不同配置（直接写存储，绕过当前页面内存）。
  const theirs = await makeProfile("theirs", 20);
  const external = emptyStore() as StoreV3;
  external.profile = theirs;
  storage.setItem(STORE_KEY, JSON.stringify(external));

  const third = await makeProfile("third", 24);
  await assert.rejects(saveDefaults({ ...third.defaults, length: 24 }), /其他页面变更|刷新页面/, "必须拒绝用陈旧状态覆盖");
  assert.equal(storage.getItem(STORE_KEY)?.includes(theirs.id), true, "另一标签页的数据必须保持");
  assert.equal(state.store.profile?.id, mine.id, "本页内存不被静默合并");
});

test("setProfile：已有配置时拒绝直接替换（必须走导入备份）", async () => {
  storage.clear();
  await initStore();
  const first = await makeProfile("first");
  await setProfile(first);
  await assert.rejects(setProfile(await makeProfile("second")), /已有全局配置/);
  assert.equal(state.store.profile?.id, first.id);
});

test("importProfile：新配置写入失败时回滚内存与持久化，并保留旧配置备份", async () => {
  storage.clear();
  await initStore();
  const first = await makeProfile("first");
  await setProfile(first);
  const other = await makeProfile("other", 20);
  const doc = exportGlobalDocument(other);
  const before = storage.getItem(STORE_KEY);
  try {
    storage.failKeys.add(STORE_KEY);
    await assert.rejects(importProfile(doc), /STORAGE_FAILED|写入/);
  } finally {
    storage.failKeys.delete(STORE_KEY);
  }
  assert.equal(storage.getItem(STORE_KEY), before, "导入失败不得覆盖旧配置");
  assert.equal(state.store.profile?.id, first.id, "内存必须回滚到旧配置");
  const backups = listProfileBackups().map((item) => item.text);
  assert.ok(backups.some((text) => text.includes(first.fingerprint)), "旧配置必须已有可恢复备份");
});

test("backupLegacyText：静默丢弃写入时返回 null", () => {
  storage.clear();
  storage.dropSet = true;
  assert.equal(backupLegacyText("legacy"), null);
  storage.dropSet = false;
});

test("clearAllData：删除失败时抛错且不清空内存", async () => {
  storage.clear();
  await initStore();
  const profile = await makeProfile("keep");
  await setProfile(profile);
  storage.failRemove = true;
  await assert.rejects(clearAllData(), /清除失败/);
  storage.failRemove = false;
  assert.equal(state.store.profile?.id, profile.id, "失败后内存不得假装已清除");
  assert.notEqual(storage.getItem(STORE_KEY), null, "失败后存储仍在");
});

test("removeLegacyBackups：保留 raw- 损坏原文备份", () => {
  storage.clear();
  storage.setItem(`${BACKUP_KEY_PREFIX}2026-01-01`, "legacy");
  storage.setItem(`${BACKUP_KEY_PREFIX}raw-1`, "corrupt");
  storage.setItem(`${BACKUP_KEY_PREFIX}profile-1`, "profile");
  removeLegacyBackups();
  assert.equal(storage.getItem(`${BACKUP_KEY_PREFIX}2026-01-01`), null);
  assert.equal(storage.getItem(`${BACKUP_KEY_PREFIX}raw-1`), "corrupt");
  assert.equal(storage.getItem(`${BACKUP_KEY_PREFIX}profile-1`), "profile");
});

test("clearAllData：删除配置、历史与全部备份，并同步清空内存", async () => {
  storage.clear();
  const profile = await makeProfile("A");
  await initStore();
  await setProfile(profile);
  backupProfileDocument(profile);
  const legacyKey = "onepass.v1.store.backup.raw-test";
  storage.setItem(legacyKey, "raw");

  await clearAllData();
  assert.equal(storage.getItem(STORE_KEY), null);
  assert.equal(storage.getItem(legacyKey), null);
  assert.equal(listProfileBackups().length, 0);
  assert.equal(state.store.profile, null);
});

test("能力标识：无 Web Locks 时 canUseStoreLocks() 必须如实为 false", () => {
  assert.equal(canUseStoreLocks(), false);
});
