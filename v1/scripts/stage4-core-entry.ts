/**
 * Stage 4 核心逻辑测试入口（由 test-stage4-core.mjs 用 esbuild 打包后在 Node 中执行）。
 *
 * 覆盖：存储 schema v3 + 旧数据迁移、全局配置默认规则修改、全局导入导出、指纹稳定性、
 * 缓存命名空间分类。不触碰主密码或任何真实秘密，所有 Salt/主密码均为固定的测试数据。
 */
import assert from "node:assert/strict";
import {
  BACKUP_KEY_PREFIX,
  STORE_KEY,
  STORE_VERSION,
  backupProfileDocument,
  buildGlobalProfile,
  classifyCache,
  computeProfileFingerprint,
  exportGlobalDocument,
  importGlobalDocument,
  listProfileBackups,
  loadStore,
  newSaltB64,
  persistedProfileId,
  removeLegacyBackups,
  resetStoreStorage,
  saveStore,
  updateGlobalDefaults,
  validateDefaults,
} from "../src/lib/profile.ts";
import { parseExceptionMetadata } from "../src/lib/exception.mjs";
import { PRESETS, profileFingerprint } from "../src/crypto/protocol.mjs";
import { applyPreset, matchPreset, setCategory, validateEditor } from "../src/lib/policy.mjs";

/** 最小 localStorage 替身；每个用例前清空。 */
const memory = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return memory.size;
  },
  clear: () => memory.clear(),
  getItem: (key: string) => memory.get(key) ?? null,
  key: (index: number) => [...memory.keys()][index] ?? null,
  removeItem: (key: string) => void memory.delete(key),
  setItem: (key: string, value: string) => void memory.set(key, String(value)),
} as Storage;

const GOLDEN_SALT = "AAECAwQFBgcICQoLDA0ODw";
const GOLDEN_FINGERPRINT = "11DA-DEFB-BDA1";
const FIXED_KDF = { m_kib: 65536, t: 3, p: 1, hashLen: 32 };

let passed = 0;
function ok(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`[PASS] ${name}`);
    })
    .catch((error) => {
      console.error(`[FAIL] ${name}: ${(error as Error).message}`);
      process.exitCode = 1;
    });
}

function legacyEntry(id: string, kdf: unknown = FIXED_KDF) {
  return {
    id,
    name: `站点 ${id}`,
    siteId: "example.com",
    accountId: "",
    revision: 0,
    kdf,
    saltB64: GOLDEN_SALT,
    length: 16,
    charset: PRESETS.common72,
    mask: 15,
  };
}

function seedLegacy(profiles: unknown[], activeProfileId: string | null = null): void {
  memory.clear();
  memory.set(
    STORE_KEY,
    JSON.stringify({
      schema: "onepass.v1.store",
      version: 1,
      profiles,
      preferences: { activeProfileId, theme: "light", rememberMasterInSession: false },
    }),
  );
}

await ok("全新安装：无数据 → v3 空存储，不标记损坏", async () => {
  memory.clear();
  const outcome = await loadStore();
  assert.equal(outcome.corrupted, false);
  assert.equal(outcome.store.version, STORE_VERSION);
  assert.equal(outcome.store.profile, null);
  assert.equal(outcome.store.legacy.length, 0);
  assert.equal(outcome.migrated, false);
});

await ok("v1 单条可用旧配置 → 自动转为全局 Profile，Legacy 原文完整保留", async () => {
  seedLegacy([legacyEntry("p-1")], "p-1");
  const outcome = await loadStore();
  assert.equal(outcome.migrated, true);
  assert.ok(outcome.store.profile, "应自动建立全局配置");
  assert.equal(outcome.store.profile?.saltB64, GOLDEN_SALT);
  assert.equal(outcome.store.profile?.defaults.length, 16);
  assert.equal(outcome.store.profile?.defaults.charset, PRESETS.common72);
  assert.equal(outcome.store.profile?.defaults.requiredMask, 15);
  assert.equal(outcome.store.legacy.length, 1);
  const raw = outcome.store.legacy[0]!.raw as Record<string, unknown>;
  assert.equal(raw.siteId, "example.com", "旧站点字段必须原样保留在 legacy");
  assert.equal(raw.saltB64, GOLDEN_SALT);
  assert.ok(outcome.store.migration.notes.join("").includes("唯一可用旧配置"));
});

await ok("v1 两条可用旧配置 → 不擅自选定，标记 pending 与候选条目", async () => {
  seedLegacy([legacyEntry("p-1"), legacyEntry("p-2")], "p-2");
  const outcome = await loadStore();
  assert.equal(outcome.store.profile, null);
  assert.equal(outcome.store.migration.pending, true);
  assert.equal(outcome.store.migration.candidateId, "p-2");
  assert.equal(outcome.store.legacy.length, 2);
});

await ok("v1 非固定 KDF → 条目标记不可用，不会被自动转换", async () => {
  seedLegacy([legacyEntry("p-1", { m_kib: 131072, t: 3, p: 1, hashLen: 32 })]);
  const outcome = await loadStore();
  assert.equal(outcome.store.profile, null);
  assert.equal(outcome.store.legacy[0]!.usable, false);
  assert.ok(outcome.store.legacy[0]!.reason.includes("KDF"));
});

await ok("损坏存储 → 不覆盖、保留原文、报告 corrupted", async () => {
  memory.clear();
  const broken = "{not-json";
  memory.set(STORE_KEY, broken);
  const outcome = await loadStore();
  assert.equal(outcome.corrupted, true);
  assert.equal(outcome.legacyRawText, broken);
  assert.equal(memory.get(STORE_KEY), broken, "读取阶段不得回写覆盖损坏数据");
});

await ok("全局默认规则：修改后 Salt 不变、指纹变化；恢复旧默认后指纹复原", async () => {
  memory.clear();
  const profile = await buildGlobalProfile({ saltB64: GOLDEN_SALT, defaults: { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 } });
  assert.equal(profile.fingerprint, GOLDEN_FINGERPRINT);
  const digits = await updateGlobalDefaults(profile, { length: 11, charset: PRESETS.digits as string, requiredMask: 4 });
  assert.equal(digits.saltB64, profile.saltB64);
  assert.notEqual(digits.fingerprint, profile.fingerprint);
  const back = await updateGlobalDefaults(digits, { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 });
  assert.equal(back.fingerprint, GOLDEN_FINGERPRINT, "同一 Salt + 规则必须得到同一指纹");
});

await ok("全局配置导出/导入往返：Salt、默认规则与指纹一致", async () => {
  const profile = await buildGlobalProfile({ saltB64: GOLDEN_SALT, defaults: { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 } });
  const doc = exportGlobalDocument(profile);
  const parsed = await importGlobalDocument(doc);
  assert.equal(parsed.profile.saltB64, profile.saltB64);
  assert.equal(parsed.profile.defaults.charset, profile.defaults.charset);
  assert.equal(parsed.profile.fingerprint, profile.fingerprint);
  assert.equal(parsed.droppedSiteFields.length, 0);
});

await ok("旧版导出文件导入：只取 Salt 与默认规则，站点字段被明确丢弃", async () => {
  const legacyDoc = JSON.stringify({
    schema: "onepass.v1.export",
    exportedAt: new Date().toISOString(),
    profiles: [legacyEntry("p-1")],
    preferences: { activeProfileId: "p-1" },
  });
  const parsed = await importGlobalDocument(legacyDoc);
  assert.equal(parsed.profile.saltB64, GOLDEN_SALT);
  assert.ok(parsed.droppedSiteFields.includes("Site ID"));
  assert.ok(parsed.droppedSiteFields.includes("账号（单值）"));
  assert.ok(parsed.notes.length > 0);
});

await ok("非法默认规则：长度/字符集/掩码与必含不一致时拒绝", async () => {
  assert.throws(() => validateDefaults({ length: 0, charset: PRESETS.common72 as string, requiredMask: 15 }), /长度/);
  assert.throws(() => validateDefaults({ length: 16, charset: "aa", requiredMask: 15 }), /重复|字符集/);
  assert.throws(
    () => validateDefaults({ length: 3, charset: PRESETS.digits as string, requiredMask: 15 }),
    /必含|字符集|长度/,
  );
});

await ok("缓存命名空间分类：只认 onepass-/1pass-，其它保持 other", () => {
  assert.equal(classifyCache("onepass-v0-precache"), "v0");
  assert.equal(classifyCache("onepass-v1-1.0.0"), "v1");
  assert.equal(classifyCache("onepass-root-abc"), "root");
  assert.equal(classifyCache("1pass-precache-v2"), "v0");
  assert.equal(classifyCache("image-cache"), "other");
  assert.equal(classifyCache("workbox-precache"), "other");
});

await ok("resetStoreStorage 只清理本应用键，不动其它键", async () => {
  memory.clear();
  memory.set(STORE_KEY, "{}");
  memory.set(`${BACKUP_KEY_PREFIX}2026-01-01`, "{}");
  memory.set("unrelated", "keep");
  resetStoreStorage();
  assert.equal(memory.has(STORE_KEY), false);
  assert.equal(memory.has(`${BACKUP_KEY_PREFIX}2026-01-01`), false);
  assert.equal(memory.get("unrelated"), "keep");
});

await ok("统一规则编辑器：预设/三状态/自定义字符集保序", () => {
  const digits = applyPreset("digits10");
  assert.equal(matchPreset(digits.charset, digits.mask), "digits10");
  assert.equal(validateEditor({ length: 11, charset: digits.charset, mask: digits.mask }).length, 0);

  const allowed = setCategory(PRESETS.digits as string, 4, "symbols", "allowed");
  assert.equal(allowed.mask, 4, "允许不应置必含位");
  assert.ok([...allowed.charset].length > [...(PRESETS.digits as string)].length, "允许应补齐该类别字符");
  assert.equal(allowed.charset.startsWith(PRESETS.digits as string), true, "补齐不能打乱原顺序");

  const required = setCategory(PRESETS.digits as string, 4, "symbols", "required");
  assert.equal(required.mask & 8, 8);

  const forbidden = setCategory(PRESETS.common72 as string, 15, "upper", "forbidden");
  assert.equal(forbidden.mask & 2, 0);
  assert.equal(/[A-Z]/.test(forbidden.charset), false);

  const custom = "zyxw!!@@##";
  const kept = setCategory(custom, 8, "symbols", "required");
  assert.equal(kept.charset, custom, "自定义字符集必须原样保留");

  const errors = validateEditor({ length: 6, charset: "a a", mask: 0 });
  assert.ok(errors.some((item: string) => item.includes("空格") || item.includes("ASCII")));
});

await ok("T07 字符集保序：禁止/允许/必含只增删对应类别，不按类别重排", () => {
  const interleaved = "aA1!bB2@";
  const noLower = setCategory(interleaved, 15, "lower", "forbidden");
  assert.equal(noLower.charset, "A1!B2@", "只删除小写字母且保留其余字符相对顺序");
  assert.equal(noLower.mask & 1, 0);

  const symbolsStill = setCategory(interleaved, noLower.mask, "symbols", "required");
  assert.equal(symbolsStill.charset, interleaved, "必含状态不应改变字符集内容与顺序");
  assert.equal(symbolsStill.mask & 8, 8);

  const reAllowed = setCategory(noLower.charset, noLower.mask, "lower", "allowed");
  assert.ok(reAllowed.charset.startsWith("A1!B2@"), "重新允许不得打乱原有字符顺序");
  assert.equal([...reAllowed.charset].slice(6).join(""), "abcdefghijklmnopqrstuvwxyz", "新增字符顺序必须确定");
});

await ok("T06 Revision：例外元数据接受 uint32 全范围，拒绝越界与小数", () => {
  const maxDoc = JSON.stringify({
    protocol: "onepass-modern-v1",
    profileSalt: GOLDEN_SALT,
    siteId: "example.com",
    accountId: "",
    revision: 4294967295,
    length: 16,
    charset: PRESETS.common72,
    requiredMask: 15,
  });
  assert.equal(parseExceptionMetadata(maxDoc).metadata.revision, 4294967295);
  for (const revision of [4294967296, -1, 1.5]) {
    const doc = maxDoc.replace("4294967295", String(revision));
    assert.throws(() => parseExceptionMetadata(doc), /revision/);
  }
});

await ok("T01 持久备份：修改配置前可备份、可列出、可识别当前配置", async () => {
  memory.clear();
  const profile = await buildGlobalProfile({
    saltB64: GOLDEN_SALT,
    defaults: { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 },
  });
  saveStore({
    schema: "onepass.v1.store",
    version: 3,
    profile,
    legacy: [],
    migration: { pending: false, candidateId: null, notes: [] },
    preferences: {},
  });
  const key = backupProfileDocument(profile);
  const backups = listProfileBackups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0]!.key, key);
  assert.equal(JSON.parse(backups[0]!.text).profile.saltB64, GOLDEN_SALT);
  assert.equal(persistedProfileId(), profile.id);
});

await ok("T10 删除历史备份不影响全局配置自动备份", async () => {
  memory.set(`${BACKUP_KEY_PREFIX}2026-01-01`, "legacy");
  removeLegacyBackups();
  assert.equal(memory.has(`${BACKUP_KEY_PREFIX}2026-01-01`), false);
  assert.equal(listProfileBackups().length >= 1, true, "profile- 前缀自动备份必须保留");
  assert.ok(memory.has(STORE_KEY), "全局配置本体不得被删除");
});

await ok("newSaltB64 每次不同且解码为 16 字节", async () => {
  const a = newSaltB64();
  const b = newSaltB64();
  assert.notEqual(a, b);
  const bytes = Buffer.from(a.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  assert.equal(bytes.length, 16);
});

await ok("常用72 为 72 个唯一字符，且四类必含校验通过", async () => {
  const chars = [...PRESETS.common72];
  assert.equal(chars.length, 72);
  assert.equal(new Set(chars).size, 72, "预设字符不得重复");
  assert.deepEqual(validateEditor({ length: 16, charset: PRESETS.common72, mask: 15 }), []);
  assert.equal(matchPreset(PRESETS.common72, 15), "common72");
});

await ok("重复字符必须报错拒绝，而不是静默去重", async () => {
  const errors = validateEditor({ length: 16, charset: "abcabc", mask: 0 });
  assert.ok(errors.some((item) => item.includes("重复")), errors.join(" / "));
  assert.equal(validateEditor({ length: 16, charset: "abc", mask: 0 }).length, 0);
});

await ok("指纹把协议标识计入身份（D1 改标识会改变指纹）", async () => {
  const base = {
    salt: new Uint8Array(16),
    domainRule: "modern-domain-v1",
    length: 16,
    charset: PRESETS.common72 as string,
    requiredMask: 15,
  };
  const official = await profileFingerprint({ protocol: "onepass-modern-v1", ...base });
  const draft = await profileFingerprint({ protocol: "onepass-modern-v1-draft", ...base });
  assert.notEqual(official, draft);
  assert.equal(official, await profileFingerprint({ protocol: "onepass-modern-v1", ...base }));
});

await ok("导入只接受正式协议 ID，draft 标识会被拒绝", async () => {
  const profile = await buildGlobalProfile({
    saltB64: GOLDEN_SALT,
    defaults: { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 },
  });
  const doc = JSON.parse(exportGlobalDocument(profile)) as { app: { protocol: string } };
  doc.app.protocol = "onepass-modern-v1-draft";
  await assert.rejects(importGlobalDocument(JSON.stringify(doc)), /不支持|协议/);
});

// ---------- FCL-07：字符集编辑无损性 ----------
await ok("FCL-07 仅改必含位不改变字符集顺序", () => {
  const base = PRESETS.common72 as string;
  const next = setCategory(base, 0, "digits", "required");
  assert.equal(next.charset, base);
  assert.equal(next.mask, 4);
});

await ok("FCL-07 禁止类别后其余字符相对顺序不变", () => {
  const base = PRESETS.common72 as string;
  const next = setCategory(base, 15, "upper", "forbidden");
  const expected = [...base].filter((char) => !/[A-Z]/.test(char)).join("");
  assert.equal(next.charset, expected);
  assert.equal(next.mask, 15 & ~2);
});

await ok("FCL-07 重新允许只追加，不重排既有字符", () => {
  const base = PRESETS.common72 as string;
  const forbidden = setCategory(base, 15, "upper", "forbidden");
  const reAllowed = setCategory(forbidden.charset, forbidden.mask, "upper", "allowed");
  assert.equal(reAllowed.charset.slice(0, forbidden.charset.length), forbidden.charset);
  assert.equal(reAllowed.charset.length, base.length);
});

await ok("FCL-07 交错自定义字符集通过校验且导入导出原样保留", async () => {
  const custom = "aZ9!bY8@cX7#dW6$";
  assert.deepEqual(validateEditor({ length: 16, charset: custom, mask: 15 }), []);
  const profile = await buildGlobalProfile({
    saltB64: GOLDEN_SALT,
    defaults: { length: 16, charset: custom, requiredMask: 15 },
  });
  const exported = JSON.parse(exportGlobalDocument(profile)) as { profile: { defaults: { charset: string } } };
  assert.equal(exported.profile.defaults.charset, custom);
});

if (process.exitCode === 1) {
  console.error(`核心逻辑测试失败（通过 ${passed} 项）`);
} else {
  console.log(`核心逻辑测试全部通过：${passed} 项`);
}

export { computeProfileFingerprint };
