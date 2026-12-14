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
  importGlobalDocument,
  type GlobalProfile,
  type StoreV3,
} from "../src/lib/profile";
import {
  captureStoreToken,
  clearAllData,
  canUseStoreLocks,
  importProfile,
  initStore,
  saveDefaults,
  setProfile,
  state,
} from "../src/lib/state";
import { PRESETS } from "../src/crypto/protocol.mjs";

class MemoryStorage {
  private map = new Map<string, string>();
  failSet = false;
  /** 模拟“不抛错但静默丢弃写入”的隐私模式。 */
  dropSet = false;
  /** 只让指定 key 的写入失败（用于“备份成功、新配置写入失败”）。 */
  failKeys = new Set<string>();
  /** 让指定前缀的写入失败（备份键含随机后缀，无法预先枚举）。 */
  failPrefixes = new Set<string>();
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
    for (const prefix of this.failPrefixes) {
      if (key.startsWith(prefix)) throw new Error("SimulatedQuotaExceeded");
    }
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

/** 在需要的用例中临时提供最小 Web Locks；不模拟跨进程，只验证锁内比较逻辑。 */
function withFakeLocks(): () => void {
  const original = (navigator as { locks?: unknown }).locks;
  // 真实 Web Locks 会串行执行同名回调；这里用 promise 链模拟“锁内读取发生在上一写入之后”。
  let chain: Promise<unknown> = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, _options: unknown, callback: () => unknown) => {
        const run = chain.then(() => callback());
        chain = run.catch(() => undefined);
        return run;
      },
    },
  });
  return () => {
    if (original === undefined) {
      delete (navigator as { locks?: unknown }).locks;
    } else {
      Object.defineProperty(navigator, "locks", { configurable: true, value: original });
    }
  };
}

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

test("importProfile：旧配置备份失败时中止导入且不改写存储", async () => {
  storage.clear();
  await initStore();
  const first = await makeProfile("first");
  await setProfile(first);
  const other = await makeProfile("other", 20);
  const before = storage.getItem(STORE_KEY);
  try {
    storage.failPrefixes.add(`${BACKUP_KEY_PREFIX}profile-`);
    await assert.rejects(importProfile(exportGlobalDocument(other)), /BACKUP_FAILED|备份/);
  } finally {
    storage.failPrefixes.delete(`${BACKUP_KEY_PREFIX}profile-`);
  }
  assert.equal(storage.getItem(STORE_KEY), before, "备份失败必须在中止点之前，不得覆盖旧配置");
  assert.equal(state.store.profile?.id, first.id, "内存必须保持旧配置");
});

test("importProfile：写入失败后仍可用自动备份恢复旧配置", async () => {
  storage.clear();
  await initStore();
  const first = await makeProfile("first");
  await setProfile(first);
  const before = storage.getItem(STORE_KEY);
  try {
    storage.failKeys.add(STORE_KEY);
    await assert.rejects(importProfile(exportGlobalDocument(await makeProfile("other", 20))), /STORAGE_FAILED|写入/);
  } finally {
    storage.failKeys.delete(STORE_KEY);
  }
  assert.equal(storage.getItem(STORE_KEY), before);
  const backup = listProfileBackups().map((item) => item.text).find((text) => text.includes(first.fingerprint));
  assert.ok(backup, "失败前必须先留下旧配置备份");
  const recovered = await importGlobalDocument(backup as string);
  assert.equal(recovered.profile.fingerprint, first.fingerprint, "备份必须能重新导入并复现旧配置");
});

test("backupLegacyText：静默丢弃写入时返回 null", () => {
  storage.clear();
  storage.dropSet = true;
  assert.equal(backupLegacyText("legacy"), null);
  storage.dropSet = false;
});

test("clearAllData：删除失败时抛错且不清空内存", async () => {
  const restore = withFakeLocks();
  let profile: GlobalProfile | null = null;
  try {
    storage.clear();
    await initStore();
    profile = await makeProfile("keep");
    await setProfile(profile);
    storage.failRemove = true;
    await assert.rejects(clearAllData(), /清除失败/);
  } finally {
    storage.failRemove = false;
    restore();
  }
  assert.equal(state.store.profile?.id, profile?.id, "失败后内存不得假装已清除");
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
  const restore = withFakeLocks();
  try {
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
  } finally {
    restore();
  }
});

test("FCL-01：storage 刷新后旧草稿 token 不变，保存仍被拒绝", async () => {
  storage.clear();
  await initStore();
  const mine = await makeProfile("mine");
  await setProfile(mine);
  const editToken = captureStoreToken();

  // 另一个标签页写入（模拟 storage 事件后本页 initStore 刷新内存）。
  const theirs = await makeProfile("theirs", 20);
  const external = emptyStore() as StoreV3;
  external.profile = theirs;
  storage.setItem(STORE_KEY, JSON.stringify(external));
  await initStore();
  assert.notEqual(captureStoreToken(), editToken, "刷新后当前 token 应变化（仅用于展示/新事务）");

  await assert.rejects(
    saveDefaults({ ...defaults, length: 22 }, editToken),
    /其他页面变更|刷新页面/,
    "旧草稿必须用编辑时 token 被拒绝",
  );
  // initStore 后内存已刷新为他人的配置；关键是拒绝写入后不得把他人配置改回 mine。
  assert.equal(state.store.profile?.id, theirs.id, "拒绝写入后内存保持持久化事实");
  assert.ok(storage.getItem(STORE_KEY)?.includes(theirs.id), "他人写入必须保持");
});

test("FCL-01：相同基线并发保存只允许一个成功", async () => {
  const restore = withFakeLocks();
  try {
    storage.clear();
    await initStore();
    const profile = await makeProfile("race");
    await setProfile(profile);
    const tokenA = captureStoreToken();
    const tokenB = captureStoreToken();
    const results = await Promise.allSettled([
      saveDefaults({ ...defaults, length: 24 }, tokenA),
      saveDefaults({ ...defaults, length: 26 }, tokenB),
    ]);
    assert.equal(results.filter((item) => item.status === "fulfilled").length, 1, "只允许一个旧基线写入成功");
    assert.equal(results.filter((item) => item.status === "rejected").length, 1, "另一个必须被拒绝");
    const persisted = JSON.parse(storage.getItem(STORE_KEY) ?? "{}") as { profile?: { defaults?: { length?: number } } };
    assert.ok([24, 26].includes(persisted.profile?.defaults?.length ?? 0), "最终存储必须是其中一个完整候选");
  } finally {
    restore();
  }
});

test("FCL-02：A→B→C 后 A/B 仍可恢复，恢复 A 不丢失 C", async () => {
  storage.clear();
  await initStore();
  const a = await makeProfile("A", 16);
  const b = await makeProfile("B", 20);
  const c = await makeProfile("C", 24);
  await setProfile(a);
  await importProfile(exportGlobalDocument(b), captureStoreToken());
  await importProfile(exportGlobalDocument(c), captureStoreToken());
  const backupsBefore = listProfileBackups().map((item) => item.text);
  assert.ok(backupsBefore.some((text) => text.includes(a.fingerprint)), "A 必须可恢复");
  assert.ok(backupsBefore.some((text) => text.includes(b.fingerprint)), "B 必须可恢复");

  // 恢复 A：恢复前必须先备份当前 C，且 A 的备份不能被删除。
  await importProfile(exportGlobalDocument(a), captureStoreToken());
  assert.equal(state.store.profile?.fingerprint, a.fingerprint);
  const backupsAfter = listProfileBackups().map((item) => item.text);
  assert.ok(backupsAfter.some((text) => text.includes(c.fingerprint)), "恢复 A 时当前 C 必须已有备份");
  assert.ok(backupsAfter.some((text) => text.includes(a.fingerprint)), "A 的原恢复目标不得丢失");
});

test("能力标识：无 Web Locks 时 canUseStoreLocks() 必须如实为 false", () => {
  assert.equal(canUseStoreLocks(), false);
});
