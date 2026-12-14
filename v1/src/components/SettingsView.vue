<script setup lang="ts">
/**
 * 设置页（Stage 4.1，任务书 T06/T08）：分组折叠列表，而不是默认展开全部表单。
 *
 * 三组：密码生成环境（全局配置 / 默认密码规则 / 备份与恢复）、
 * 应用与维护（历史数据 / 离线与缓存 / 关于 OnePass）、危险操作（重置本地配置）。
 * 原始 Salt、协议标识、KDF、构建号等技术信息只出现在“关于 OnePass”与配置详情里，
 * 不进入主生成流程。所有破坏性操作仍需显式确认。
 */
import { computed, onMounted, reactive, ref, watch } from "vue";
import {
  activeProfile,
  allLegacyDocument,
  canUseStoreLocks,
  captureStoreToken,
  clearAllData,
  clearGenerated,
  deleteLegacyData,
  downloadText,
  exportLegacyEntry,
  exportProfile,
  importProfile,
  reloadStore,
  removeGlobalProfile,
  saveDefaults,
  setNotice,
  setProfile,
  state,
} from "../lib/state";
import {
  APP_VERSION,
  BACKUP_KEY_PREFIX,
  DOMAIN_RULE_ID,
  FINGERPRINT_PROTOCOL,
  PROTOCOL_ID,
  buildGlobalProfile,
  classifyCache,
  fixedKdfLabel,
  listProfileBackups,
  listCaches,
  newSaltB64,
  purgeCaches,
  rawStoreText,
  validateDefaults,
  type CacheEntry,
  type ProfileBackup,
  type PolicyDefaults,
} from "../lib/profile";
import { PRESETS } from "../crypto/protocol.mjs";
import { validateEditor } from "../lib/policy.mjs";
import PolicyEditor from "./PolicyEditor.vue";
import Icon from "./Icon.vue";

const buildId = __V1_BUILD_ID__;
const profile = computed(() => activeProfile());
const draft = reactive<PolicyDefaults>({ length: 16, charset: PRESETS.common72 as string, requiredMask: 15 });
const confirmDefaults = ref(false);
const defaultsError = ref("");
const message = ref("");
const importText = ref("");
const importBusy = ref(false);
const importResult = ref<{ notes: string[]; droppedSiteFields: string[] } | null>(null);
const importError = ref("");
const caches = ref<{ name: string; scope: CacheEntry["scope"] }[]>([]);
const backups = ref<ProfileBackup[]>([]);
const confirmReset = ref(false);
const confirmRemoveProfile = ref(false);
const confirmDeleteLegacy = ref(false);
const confirmCacheClear = ref(false);
/** 进入设置页/开始编辑时捕获的存储 token；storage 事件不会更新它（FCL-01）。 */
const editToken = ref("");

watch(
  () => profile.value?.id,
  () => {
    const defaults = profile.value?.defaults;
    // 其他标签页已写入：保留用户草稿（不能静默把旧草稿当成最新配置），
    // 由冲突提示引导用户显式“重新加载”。
    if (state.storeConflict) {
      defaultsError.value = "";
      return;
    }
    if (defaults) {
      draft.length = defaults.length;
      draft.charset = defaults.charset;
      draft.requiredMask = defaults.requiredMask;
    }
    confirmDefaults.value = false;
    defaultsError.value = "";
  },
  { immediate: true },
);

const draftErrors = computed(
  () => validateEditor({ length: draft.length, charset: draft.charset, mask: draft.requiredMask }) as string[],
);
const draftValue = computed(() => ({ length: draft.length, charset: draft.charset, requiredMask: draft.requiredMask }));

function applyDraftValue(next: { length: number; charset: string; requiredMask: number }): void {
  draft.length = next.length;
  draft.charset = next.charset;
  draft.requiredMask = next.requiredMask;
}

const changed = computed(() => {
  const base = profile.value?.defaults;
  if (!base) return false;
  return base.length !== draft.length || base.charset !== draft.charset || base.requiredMask !== draft.requiredMask;
});

function requestSaveDefaults(): void {
  defaultsError.value = "";
  if (draftErrors.value.length > 0) {
    defaultsError.value = draftErrors.value[0];
    return;
  }
  try {
    validateDefaults({ ...draft });
  } catch (err) {
    defaultsError.value = (err as Error).message;
    return;
  }
  confirmDefaults.value = true;
}

async function applyDefaults(): Promise<void> {
  try {
    await saveDefaults({ ...draft }, editToken.value);
    editToken.value = captureStoreToken();
    confirmDefaults.value = false;
    await refreshBackups();
    message.value =
      "已保存新的默认规则：此后按新规则生成；之前用旧默认规则得到的网站密码，需要导入上方自动备份（或旧参数）才能复现。";
    setNotice(null);
  } catch (err) {
    defaultsError.value = (err as Error).message;
  }
}

function resetDraftToPreset(): void {
  draft.length = 16;
  draft.charset = PRESETS.common72 as string;
  draft.requiredMask = 15;
  confirmDefaults.value = false;
}

async function createProfile(): Promise<void> {
  try {
    const created = await buildGlobalProfile({
      saltB64: newSaltB64(),
      defaults: { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 },
    });
    await setProfile(created, captureStoreToken());
    editToken.value = captureStoreToken();
    message.value = "已创建全局配置。请把它导出备份；它不包含主密码。";
  } catch (err) {
    message.value = (err as Error).message;
  }
}

function onExportGlobal(): void {
  try {
    downloadText("onepass-global.json", exportProfile());
    message.value = "已导出全局配置（含 Salt 与默认规则，不含主密码）。";
  } catch (err) {
    message.value = (err as Error).message;
  }
}

async function onImportGlobal(): Promise<void> {
  importError.value = "";
  importResult.value = null;
  if (!importText.value.trim()) {
    importError.value = "请先粘贴全局配置 JSON。";
    return;
  }
  importBusy.value = true;
  try {
    const outcome = await importProfile(importText.value, captureStoreToken());
    editToken.value = captureStoreToken();
    importResult.value = outcome;
    importText.value = "";
    await refreshBackups();
    message.value = "已导入全局配置；修改前的配置已自动持久备份，可在上方“自动备份”下载。";
  } catch (err) {
    importError.value = (err as Error).message;
  } finally {
    importBusy.value = false;
  }
}

function downloadRawStore(): void {
  const text = state.legacyRawText ?? rawStoreText();
  if (!text) {
    message.value = "没有可下载的原始存储文本。";
    return;
  }
  downloadText("onepass-v1-store-before-migration.json", text);
}

function onExportLegacy(id: string): void {
  try {
    downloadText(`onepass-legacy-${id}.json`, exportLegacyEntry(id));
  } catch (err) {
    message.value = (err as Error).message;
  }
}

function onExportAllLegacy(): void {
  downloadText("onepass-legacy-all.json", allLegacyDocument());
}

async function refreshCaches(): Promise<void> {
  caches.value = (await listCaches()).map((item) => ({ name: item.name, scope: classifyCache(item.name) }));
}

async function refreshBackups(): Promise<void> {
  backups.value = listProfileBackups();
}

function downloadBackup(item: ProfileBackup): void {
  downloadText(`onepass-global-backup-${item.key.slice(-19).replace(/[^0-9A-Za-z-]+/g, "_")}.json`, item.text);
}

async function clearOnepassCaches(): Promise<void> {
  // 只清理能证明属于当前 V1 的缓存；V0、根入口以及其它同源应用一律不碰。
  const names = caches.value.filter((item) => item.scope === "v1").map((item) => item.name);
  const removed = await purgeCaches(names);
  await refreshCaches();
  confirmCacheClear.value = false;
  message.value = `已清理 ${removed.length} 个 V1 缓存；V0、入口与其它同源应用的缓存不受影响。清理后需联网重新打开才能恢复离线可用。`;
}

async function doRemoveProfile(): Promise<void> {
  try {
    await removeGlobalProfile(captureStoreToken());
    editToken.value = captureStoreToken();
    clearGenerated();
    confirmRemoveProfile.value = false;
    message.value = "已移除全局配置；修改前的配置备份仍保留，可随时导入恢复。";
  } catch (err) {
    message.value = (err as Error).message;
  }
}

async function doDeleteLegacy(): Promise<void> {
  try {
    await deleteLegacyData(captureStoreToken());
    editToken.value = captureStoreToken();
    confirmDeleteLegacy.value = false;
    message.value = "已删除历史数据与迁移前备份；当前全局配置与自动备份未受影响。";
  } catch (err) {
    message.value = (err as Error).message;
  }
}

async function doResetAll(): Promise<void> {
  try {
    await clearAllData();
    clearGenerated();
    confirmReset.value = false;
    void refreshBackups();
    void refreshCaches();
    message.value = "已彻底清除 V1 数据：全局配置、历史记录与全部自动备份均已删除。";
  } catch (err) {
    message.value = (err as Error).message;
  }
}

/** 冲突后由用户显式重新加载；旧草稿不会自动重新绑定到新 token。 */
async function onReloadStore(): Promise<void> {
  await reloadStore();
  editToken.value = captureStoreToken();
  const defaults = profile.value?.defaults;
  if (defaults) {
    draft.length = defaults.length;
    draft.charset = defaults.charset;
    draft.requiredMask = defaults.requiredMask;
  }
  confirmDefaults.value = false;
  defaultsError.value = "";
  await refreshBackups();
  await refreshCaches();
  message.value = "已重新加载当前配置；请重新编辑并提交。";
}

onMounted(() => {
  editToken.value = captureStoreToken();
  void refreshCaches();
  void refreshBackups();
});
</script>

<template>
  <div class="stack" data-testid="settings-panel">
    <header class="mb-1">
      <h1 class="text-[20px] font-semibold tracking-[0.01em]">设置</h1>
      <p class="mt-0.5 text-[12.5px] text-muted">OnePass {{ APP_VERSION }} · 协议已冻结（onepass-modern-v1）</p>
    </header>

    <!-- 冲突提示：其他页面已写入；旧草稿保存会被锁内 token 比较拒绝 -->
    <section v-if="state.storeConflict" class="notice-warn" data-testid="store-conflict">
      <p class="font-medium">其他页面已修改全局配置；当前草稿基于旧配置，保存会被拒绝。</p>
      <div class="row mt-2">
        <button type="button" class="btn-ghost btn-sm" data-testid="reload-store" @click="onReloadStore">
          重新加载当前配置
        </button>
      </div>
    </section>

    <!-- 损坏状态：先保住原始数据，再做任何写入 -->
    <section v-if="state.corrupted" class="notice-danger" data-testid="corrupted">
      <p class="font-medium">本地数据无法读取，已停止自动覆盖。</p>
      <p class="mt-1">{{ state.errorMessage }}</p>
      <div class="row mt-3">
        <button type="button" class="btn-ghost btn-sm" data-testid="download-raw-store" @click="downloadRawStore">
          <Icon name="download" :size="15" /> 下载原始存储文本
        </button>
        <button type="button" class="btn-danger btn-sm" data-testid="reset-local-corrupted" @click="confirmReset = true">
          重置本地数据
        </button>
      </div>
      <div v-if="confirmReset" class="mt-3 rounded-[12px] border border-danger/25 bg-card p-3" data-testid="reset-confirm-corrupted">
        <p class="text-[13px] font-medium text-danger">确认重置？此操作不可撤销（建议先下载原始存储文本）。</p>
        <div class="row mt-2">
          <button type="button" class="btn-danger btn-sm" data-testid="reset-confirm-yes" @click="doResetAll">确认重置</button>
          <button type="button" class="btn-ghost btn-sm" data-testid="reset-confirm-no" @click="confirmReset = false">取消</button>
        </div>
      </div>
    </section>

    <!-- 组 1：密码生成环境 -->
    <section class="card card-settings" data-testid="group-generate">
      <h2 class="card-title"><Icon name="shield" :size="17" /> 密码生成环境</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">全局配置决定 Salt 与默认规则；网站、账号与轮换编号在每次生成时临时输入。</p>

      <details class="mt-2 border-t border-line" data-testid="global-profile">
        <summary class="fold-btn">
          <span class="fold-title">全局配置</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="fold-summary" data-testid="profile-state">
              {{ profile ? `已配置 · ${profile.fingerprint.slice(0, 4)}…${profile.fingerprint.slice(-4)}` : "未创建" }}
            </span>
            <Icon name="chevron-down" :size="16" />
          </span>
        </summary>
        <div class="mt-3 pb-1">
          <template v-if="profile">
            <dl class="kv">
              <div class="kv-row">
                <dt class="kv-k">配置指纹</dt>
                <dd class="kv-v mono" data-testid="profile-fingerprint">{{ profile.fingerprint }}</dd>
              </div>
              <div class="kv-row">
                <dt class="kv-k">创建 / 更新</dt>
                <dd class="kv-v">
                  {{ new Date(profile.createdAt).toLocaleString() }}<br />{{ new Date(profile.updatedAt).toLocaleString() }}
                </dd>
              </div>
            </dl>
            <details class="mt-2 rounded-[12px] border border-line bg-surface px-3 py-2" data-testid="profile-details">
              <summary class="flex min-h-10 cursor-pointer items-center justify-between text-[13px] font-medium text-muted">
                <span>安全参数与原始值（详情）</span>
                <Icon name="chevron-down" :size="15" />
              </summary>
              <dl class="kv mt-1">
                <div class="kv-row">
                  <dt class="kv-k">Salt</dt>
                  <dd class="kv-v mono">{{ profile.saltB64 }}</dd>
                </div>
                <div class="kv-row">
                  <dt class="kv-k">安全参数</dt>
                  <dd class="kv-v" data-testid="profile-kdf">{{ fixedKdfLabel() }}</dd>
                </div>
                <div class="kv-row">
                  <dt class="kv-k">协议</dt>
                  <dd class="kv-v mono">{{ PROTOCOL_ID }}</dd>
                </div>
                <div class="kv-row">
                  <dt class="kv-k">域名规则</dt>
                  <dd class="kv-v mono">{{ DOMAIN_RULE_ID }}</dd>
                </div>
              </dl>
            </details>
          </template>
          <div v-else data-testid="no-profile-settings">
            <p class="text-[13px] text-muted">还没有全局配置。创建后会得到一个随机 Salt；它只影响派生结果，不包含主密码。</p>
            <button type="button" class="btn-primary mt-3" data-testid="create-global" @click="createProfile">
              <Icon name="plus" :size="16" /> 创建全局配置
            </button>
          </div>
        </div>
      </details>

      <details class="border-t border-line" data-testid="defaults-section">
        <summary class="fold-btn">
          <span class="fold-title">默认密码规则</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="fold-summary">只影响之后的生成</span>
            <Icon name="chevron-down" :size="16" />
          </span>
        </summary>
        <div class="mt-3 pb-1">
          <p class="text-[13px] leading-relaxed text-muted">
            修改默认规则会改变同一份输入得到的密码；已保存的旧密码必须用当时的完整参数才能复现。
          </p>
          <template v-if="profile">
            <div class="mt-3">
              <PolicyEditor
                :model-value="draftValue"
                :defaults="profile.defaults"
                @update:model-value="applyDraftValue"
                @reset="resetDraftToPreset"
              />
            </div>
            <ul v-if="draftErrors.length > 0" class="mt-2 flex flex-col gap-1 text-[12.5px] text-danger" data-testid="defaults-errors">
              <li v-for="item in draftErrors" :key="item">{{ item }}</li>
            </ul>
            <p v-if="defaultsError" class="mt-2 text-[13px] text-danger" data-testid="defaults-error">{{ defaultsError }}</p>
            <div v-if="confirmDefaults" class="notice-warn mt-3" data-testid="defaults-confirm">
              <p class="font-medium">确认修改全局默认规则？这会影响之后所有生成的密码。</p>
              <div class="row mt-2">
                <button type="button" class="btn-danger btn-sm" data-testid="defaults-confirm-yes" @click="applyDefaults">确认修改</button>
                <button type="button" class="btn-ghost btn-sm" data-testid="defaults-confirm-no" @click="confirmDefaults = false">取消</button>
              </div>
            </div>
            <div class="row mt-3">
              <button
                type="button"
                class="btn-primary"
                :disabled="!changed || draftErrors.length > 0"
                data-testid="save-defaults"
                @click="requestSaveDefaults"
              >
                保存默认规则
              </button>
              <button type="button" class="btn-ghost" data-testid="reset-defaults" @click="resetDraftToPreset">恢复常用预设</button>
            </div>
          </template>
          <p v-else class="mt-3 text-[13px] text-muted">创建全局配置后可设置默认规则。</p>
        </div>
      </details>

      <details class="border-t border-line" data-testid="backup-section">
        <summary class="fold-btn">
          <span class="fold-title">备份与恢复</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="fold-summary">导出 / 导入全局配置</span>
            <Icon name="chevron-down" :size="16" />
          </span>
        </summary>
        <div class="mt-3 flex flex-col gap-3 pb-1">
          <p class="text-[13px] leading-relaxed text-muted">备份包含 Salt 与默认规则，不包含主密码。导入会替换当前全局配置；替换前会自动持久备份旧配置，备份失败则中止导入。</p>
          <button type="button" class="btn-primary self-start" data-testid="export-global" @click="onExportGlobal">
            <Icon name="download" :size="16" /> 导出全局配置（JSON）
          </button>
          <div v-if="backups.length > 0" class="rounded-[12px] border border-line bg-surface px-3 py-2" data-testid="auto-backups">
            <p class="text-[12.5px] font-medium text-muted">自动备份（替换配置或修改默认规则前保存；按派生内容去重，不自动删除）</p>
            <ul class="mt-1 divide-y divide-line">
              <li v-for="item in backups" :key="item.key" class="list-row">
                <span class="mono min-w-0 break-all text-[12px]">{{ item.key.replace("onepass.v1.store.backup.profile-", "") }}</span>
                <button type="button" class="btn-ghost btn-sm" :data-testid="`download-backup-${item.key}`" @click="downloadBackup(item)">下载</button>
              </li>
            </ul>
          </div>
          <p v-if="!canUseStoreLocks()" class="text-[12.5px] leading-relaxed text-muted" data-testid="lock-unsupported">
            当前浏览器不支持 Web Locks：写入前仍会重新读取并比对配置，但极端并发下只能保证“拒绝已确认的陈旧写入”，无法提供与支持环境相同的互斥保证。
          </p>
          <textarea
            v-model="importText"
            class="textarea-mono"
            rows="4"
            spellcheck="false"
            placeholder="粘贴 OnePass 导出的完整、自包含配置 JSON（onepass.v1.global 或旧版导出文档）"
            data-testid="global-import-text"
          />
          <p class="help">至少 8 个字符；必须是完整配置文档，不能只粘贴 Salt 或主密码。</p>
          <p v-if="importError" class="text-[13px] text-danger" data-testid="global-import-error" role="alert">{{ importError }}</p>
          <div v-if="importResult" class="notice-ok" data-testid="global-import-result">
            <p v-for="note in importResult.notes" :key="note">{{ note }}</p>
            <p v-if="importResult.droppedSiteFields.length > 0" class="mt-1">
              已丢弃的站点字段：{{ importResult.droppedSiteFields.join("、") }}
            </p>
          </div>
          <button
            type="button"
            class="btn-ghost self-start"
            :disabled="importBusy"
            data-testid="global-import-button"
            @click="onImportGlobal"
          >
            {{ importBusy ? "导入中…" : "导入并替换全局配置" }}
          </button>
        </div>
      </details>
    </section>

    <!-- 组 2：应用与维护 -->
    <section class="card card-settings" data-testid="group-maintenance">
      <h2 class="card-title"><Icon name="settings" :size="17" /> 应用与维护</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">这些是低频维护操作；没有对应数据时不会出现大段空状态。</p>

      <details v-if="state.store.legacy.length > 0 || state.legacyRawText" class="mt-2 border-t border-line" data-testid="legacy-section">
        <summary class="fold-btn">
          <span class="fold-title">历史数据</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="fold-summary">{{ state.store.legacy.length }} 条旧配置</span>
            <Icon name="chevron-down" :size="16" />
          </span>
        </summary>
        <div class="mt-3 pb-1">
          <p class="text-[13px] leading-relaxed text-muted">
            这里保存的是 Stage 2/3 的旧版 V1 实验配置原文（v1/v2 存储，不是 V0 的 SHA3-512 记录），只含 Salt、默认规则与实验性 KDF 字段，
            不含密码或主密码；不会被自动转换进全局配置，也不能当作 V0 恢复材料使用。
          </p>
          <p v-if="state.backupKey" class="help" data-testid="backup-key">
            迁移前原始存储备份键：<span class="mono">{{ state.backupKey }}</span>（前缀 {{ BACKUP_KEY_PREFIX }}）
          </p>
          <ul class="mt-2 divide-y divide-line" data-testid="legacy-list">
            <li v-for="entry in state.store.legacy" :key="entry.id" class="list-row">
              <span class="min-w-0">
                <span class="block truncate text-[13.5px]">{{ entry.label }}</span>
                <span class="block text-[12px] text-muted">
                  v{{ entry.sourceVersion }} · {{ entry.usable ? "可用" : `不可用：${entry.reason ?? "原因未知"}` }}
                </span>
              </span>
              <button type="button" class="btn-ghost btn-sm" :data-testid="`legacy-export-${entry.id}`" @click="onExportLegacy(entry.id)">
                下载
              </button>
            </li>
          </ul>
          <div class="row mt-2">
            <button v-if="state.store.legacy.length > 0" type="button" class="btn-quiet" data-testid="legacy-export-all" @click="onExportAllLegacy">
              <Icon name="download" :size="15" /> 下载全部旧数据
            </button>
            <button v-if="state.legacyRawText" type="button" class="btn-quiet" data-testid="download-raw-store-2" @click="downloadRawStore">
              <Icon name="download" :size="15" /> 下载迁移前原始存储
            </button>
          </div>
        </div>
      </details>

      <details class="border-t border-line" data-testid="cache-section">
        <summary class="fold-btn">
          <span class="fold-title">离线与缓存</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="fold-summary">{{ caches.length > 0 ? "离线支持已就绪" : "当前无缓存" }}</span>
            <Icon name="chevron-down" :size="16" />
          </span>
        </summary>
        <div class="mt-3 pb-1">
          <p class="text-[13px] leading-relaxed text-muted">
            只清理属于当前 V1 构建的离线缓存；V0、统一入口及其它同源应用的缓存不会被删除。清理后需要联网重新打开才能恢复离线可用性。
          </p>
          <details class="mt-2 rounded-[12px] border border-line bg-surface px-3 py-2" data-testid="cache-details">
            <summary class="flex min-h-10 cursor-pointer items-center justify-between text-[13px] font-medium text-muted">
              <span>缓存明细（诊断）</span>
              <Icon name="chevron-down" :size="15" />
            </summary>
            <ul v-if="caches.length > 0" class="mt-1 divide-y divide-line" data-testid="cache-list">
              <li v-for="item in caches" :key="item.name" class="list-row">
                <span class="mono min-w-0 break-all">{{ item.name }}</span>
                <span class="badge">{{ item.scope }}</span>
              </li>
            </ul>
            <p v-else class="mt-1 text-[13px] text-muted">当前没有 OnePass 缓存。</p>
          </details>
          <div v-if="confirmCacheClear" class="notice-warn mt-3" data-testid="cache-confirm">
            <p>确认清理上面列出的 OnePass 缓存？清理后会暂时失去离线可用性。</p>
            <div class="row mt-2">
              <button type="button" class="btn-danger btn-sm" data-testid="cache-confirm-yes" @click="clearOnepassCaches">确认清理</button>
              <button type="button" class="btn-ghost btn-sm" data-testid="cache-confirm-no" @click="confirmCacheClear = false">取消</button>
            </div>
          </div>
          <div class="row mt-2">
            <button type="button" class="btn-quiet" data-testid="cache-refresh" @click="refreshCaches">
              <Icon name="refresh" :size="15" /> 刷新
            </button>
            <button type="button" class="btn-quiet" data-testid="cache-clear" @click="confirmCacheClear = true">
              <Icon name="trash" :size="15" /> 清理 OnePass 缓存
            </button>
          </div>
        </div>
      </details>

      <details class="border-t border-line" data-testid="about-section">
        <summary class="fold-btn">
          <span class="fold-title">关于 OnePass</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="fold-summary">v{{ APP_VERSION }} · 正式版</span>
            <Icon name="chevron-down" :size="16" />
          </span>
        </summary>
        <div class="mt-3 pb-1">
          <dl class="kv">
            <div class="kv-row"><dt class="kv-k">软件版本</dt><dd class="kv-v">v{{ APP_VERSION }}（正式版，协议已冻结）</dd></div>
            <div class="kv-row"><dt class="kv-k">协议</dt><dd class="kv-v mono">{{ PROTOCOL_ID }}</dd></div>
            <div class="kv-row"><dt class="kv-k">安全参数</dt><dd class="kv-v">{{ fixedKdfLabel() }}</dd></div>
            <div class="kv-row"><dt class="kv-k">域名规则</dt><dd class="kv-v mono">{{ DOMAIN_RULE_ID }}</dd></div>
            <div class="kv-row"><dt class="kv-k">指纹协议</dt><dd class="kv-v mono">{{ FINGERPRINT_PROTOCOL }}</dd></div>
            <div class="kv-row"><dt class="kv-k">构建版本</dt><dd class="kv-v mono">{{ buildId }}</dd></div>
          </dl>
          <div class="mt-3 rounded-[12px] border border-line bg-surface p-3" data-testid="security-notes">
            <h3 class="flex items-center gap-1.5 text-[13px] font-semibold"><Icon name="shield" :size="15" /> 安全边界</h3>
            <ul class="mt-2 flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-muted">
              <li>主密码只在生成期间存在于页面内存，生成结束/取消/离开后清空，不写入 localStorage、IndexedDB 或缓存。</li>
              <li>生成结果不持久化，刷新即丢失；OnePass 不保存可用于校验主密码的信息。</li>
              <li>修改默认规则、Salt 或字符集都会改变密码输出；请先导出需要长期保留的参数。</li>
              <li>离线支持使用 Service Worker 缓存静态资源；它不缓存主密码与生成结果。</li>
            </ul>
          </div>
        </div>
      </details>
    </section>

    <!-- 组 3：危险操作 -->
    <section class="card card-settings border-danger/25" data-testid="reset-section">
      <h2 class="card-title text-danger"><Icon name="alert" :size="17" /> 危险操作</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">
        以下操作影响范围不同：移除配置会保留自动备份；删除历史只清旧数据；彻底清除会同时删除全局配置、历史与全部备份。主密码从未被保存，但结果密码会失去复现条件。
      </p>
      <div class="mt-3 flex flex-col gap-3">
        <div v-if="profile">
          <button type="button" class="btn-ghost" data-testid="remove-profile" @click="confirmRemoveProfile = true">
            移除当前全局配置（保留自动备份）
          </button>
          <div v-if="confirmRemoveProfile" class="notice-warn mt-2" data-testid="remove-profile-confirm">
            <p>确认移除？移除后本设备无法生成普通密码，但自动备份仍可导入恢复。</p>
            <div class="row mt-2">
              <button type="button" class="btn-danger btn-sm" data-testid="remove-profile-yes" @click="doRemoveProfile">确认移除</button>
              <button type="button" class="btn-ghost btn-sm" data-testid="remove-profile-no" @click="confirmRemoveProfile = false">取消</button>
            </div>
          </div>
        </div>
        <div v-if="state.store.legacy.length > 0 || state.legacyRawText">
          <button type="button" class="btn-ghost" data-testid="delete-legacy" @click="confirmDeleteLegacy = true">
            删除历史数据与迁移前备份
          </button>
          <div v-if="confirmDeleteLegacy" class="notice-warn mt-2" data-testid="delete-legacy-confirm">
            <p>确认删除？旧版实验配置与迁移前原始存储备份将被移除，当前全局配置与自动备份不受影响。</p>
            <div class="row mt-2">
              <button type="button" class="btn-danger btn-sm" data-testid="delete-legacy-yes" @click="doDeleteLegacy">确认删除</button>
              <button type="button" class="btn-ghost btn-sm" data-testid="delete-legacy-no" @click="confirmDeleteLegacy = false">取消</button>
            </div>
          </div>
        </div>
        <div>
          <button type="button" class="btn-ghost" data-testid="reset-local" @click="confirmReset = true">
            <Icon name="trash" :size="16" /> 彻底清除 V1 数据（全局配置、历史与备份）
          </button>
          <div v-if="confirmReset" class="notice-danger mt-2" data-testid="reset-confirm">
            <p class="font-medium">确认彻底清除？此操作不可撤销；如仍需要旧密码，请先导出全局配置（原始存储文本也可先下载）。</p>
            <div class="row mt-2">
              <button type="button" class="btn-danger btn-sm" data-testid="reset-confirm-yes" @click="doResetAll">确认清除</button>
              <button type="button" class="btn-ghost btn-sm" data-testid="reset-confirm-no" @click="confirmReset = false">取消</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <p v-if="message" class="text-[13px] text-ok" data-testid="settings-message">{{ message }}</p>
  </div>
</template>
