<script setup lang="ts">
/**
 * 设置页（Stage 4.1）：只管理全局配置、默认规则、历史数据与本地缓存。
 *
 * 页面按“配置与备份 → 默认规则 → 历史数据 → 本地缓存 → 危险区域 → 安全说明”分区；
 * 所有破坏性操作都必须二次确认，且不会静默覆盖本地数据。
 */
import { computed, onMounted, reactive, ref, watch } from "vue";
import {
  activeProfile,
  allLegacyDocument,
  clearGenerated,
  downloadText,
  exportLegacyEntry,
  exportProfile,
  importProfile,
  resetAll,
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
  listCaches,
  newSaltB64,
  purgeCaches,
  rawStoreText,
  resetStoreStorage,
  validateDefaults,
  type CacheEntry,
  type PolicyDefaults,
} from "../lib/profile";
import { PRESETS } from "../crypto/protocol.mjs";
import { validateEditor } from "../lib/policy.mjs";
import PolicyEditor from "./PolicyEditor.vue";
import Icon from "./Icon.vue";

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
const confirmReset = ref(false);
const confirmCacheClear = ref(false);

watch(
  () => profile.value?.id,
  () => {
    const defaults = profile.value?.defaults;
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
    await saveDefaults({ ...draft });
    confirmDefaults.value = false;
    message.value = "已保存新的默认规则：只影响之后的生成；已保存的旧密码需要原参数才能复现。";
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
    setProfile(created);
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
  if (profile.value) {
    // 导入会替换当前全局配置：先自动留一份可下载的备份，避免静默覆盖。
    try {
      downloadText("onepass-global-before-import.json", exportProfile());
    } catch {
      // 没有可导出内容时忽略。
    }
  }
  importBusy.value = true;
  try {
    const outcome = await importProfile(importText.value);
    importResult.value = outcome;
    importText.value = "";
    message.value = "已导入全局配置；旧配置原文保留在历史数据中。";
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

async function clearOnepassCaches(): Promise<void> {
  const names = caches.value.filter((item) => item.scope !== "other").map((item) => item.name);
  const removed = await purgeCaches(names);
  await refreshCaches();
  confirmCacheClear.value = false;
  message.value = `已清理 ${removed.length} 个 OnePass 缓存；通用 image-cache 等无法证明归属的缓存不会自动删除。`;
}

function doResetAll(): void {
  resetStoreStorage();
  resetAll();
  clearGenerated();
  confirmReset.value = false;
  message.value = "已重置本地数据：全局配置、历史数据与迁移备份引用都已清除。";
}

onMounted(() => {
  void refreshCaches();
});
</script>

<template>
  <div class="stack" data-testid="settings-panel">
    <header class="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h1 class="text-[18px] font-semibold tracking-[0.01em]">设置</h1>
        <p class="mt-0.5 text-[12px] text-muted">
          OnePass {{ APP_VERSION }} · 协议 {{ PROTOCOL_ID }} · 指纹 {{ FINGERPRINT_PROTOCOL }} · 域名规则 {{ DOMAIN_RULE_ID }}
        </p>
      </div>
      <span class="badge">{{ fixedKdfLabel() }}</span>
    </header>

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

    <!-- 1. 配置与备份 -->
    <section class="card" data-testid="global-profile">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 class="card-title"><Icon name="shield" />配置与备份</h2>
          <p class="mt-1 text-[13px] text-muted">全局配置只提供 Salt 与默认规则；网站、账号与修订号在每次生成时临时输入。</p>
        </div>
        <span v-if="profile" class="badge badge-ok">已配置</span>
      </div>

      <template v-if="profile">
        <dl class="kv mt-3">
          <div class="kv-row">
            <dt class="kv-k">配置指纹</dt>
            <dd class="kv-v mono" data-testid="profile-fingerprint">{{ profile.fingerprint }}</dd>
          </div>
          <div class="kv-row">
            <dt class="kv-k">Salt</dt>
            <dd class="kv-v mono">{{ profile.saltB64 }}</dd>
          </div>
          <div class="kv-row">
            <dt class="kv-k">KDF</dt>
            <dd class="kv-v" data-testid="profile-kdf">{{ fixedKdfLabel() }}</dd>
          </div>
          <div class="kv-row">
            <dt class="kv-k">创建 / 更新</dt>
            <dd class="kv-v">
              {{ new Date(profile.createdAt).toLocaleString() }}<br />{{ new Date(profile.updatedAt).toLocaleString() }}
            </dd>
          </div>
        </dl>
        <div class="row mt-3">
          <button type="button" class="btn-primary" data-testid="export-global" @click="onExportGlobal">
            <Icon name="download" :size="16" /> 导出配置（JSON）
          </button>
        </div>
      </template>
      <div v-else class="mt-3" data-testid="no-profile-settings">
        <p class="text-[13px] text-muted">还没有全局配置。创建后会得到一个随机 Salt；它只影响派生结果，不包含主密码。</p>
        <button type="button" class="btn-primary mt-3" data-testid="create-global" @click="createProfile">
          <Icon name="plus" :size="16" /> 创建全局配置
        </button>
      </div>

      <div class="divider my-4"></div>

      <details class="group" data-testid="global-import-section">
        <summary class="flex cursor-pointer items-center justify-between gap-2 rounded-[10px] text-[13.5px] font-medium">
          <span class="inline-flex items-center gap-1.5"><Icon name="upload" :size="16" /> 导入 / 恢复全局配置</span>
          <Icon name="chevron-down" :size="16" />
        </summary>
        <div class="mt-3 flex flex-col gap-2">
          <p class="help">导入会替换当前全局配置；导入前会自动下载一份当前配置备份。旧版导出只取 Salt 与默认规则。</p>
          <textarea
            v-model="importText"
            class="textarea-mono"
            rows="5"
            spellcheck="false"
            placeholder="粘贴 onepass.v1.global 或旧版导出 JSON"
            data-testid="global-import-text"
          />
          <p v-if="importError" class="text-[13px] text-danger" data-testid="global-import-error">{{ importError }}</p>
          <div v-if="importResult" class="notice-ok" data-testid="global-import-result">
            <p v-for="note in importResult.notes" :key="note">{{ note }}</p>
            <p v-if="importResult.droppedSiteFields.length > 0" class="mt-1">
              已丢弃的站点字段：{{ importResult.droppedSiteFields.join("、") }}
            </p>
          </div>
          <div class="row">
            <button type="button" class="btn-ghost" :disabled="importBusy" data-testid="global-import-button" @click="onImportGlobal">
              {{ importBusy ? "导入中…" : "导入并替换全局配置" }}
            </button>
          </div>
        </div>
      </details>
    </section>

    <!-- 2. 默认规则 -->
    <section class="card" data-testid="defaults-section">
      <h2 class="card-title"><Icon name="settings" />默认规则</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">
        只影响之后的生成。修改默认规则会改变同一份输入得到的密码；已保存的旧密码必须用当时的完整参数才能复现。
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
    </section>

    <!-- 3. 历史数据 -->
    <section class="card" data-testid="legacy-section">
      <h2 class="card-title"><Icon name="history" />历史数据</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">
        旧版配置的原文全部保留在这里，可逐条下载；它们不会被自动删除，也不会被自动转换进全局配置。
      </p>
      <p v-if="state.backupKey" class="help" data-testid="backup-key">
        迁移前原始存储备份键：<span class="mono">{{ state.backupKey }}</span>（前缀 {{ BACKUP_KEY_PREFIX }}）
      </p>
      <ul v-if="state.store.legacy.length > 0" class="mt-2 divide-y divide-line" data-testid="legacy-list">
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
      <p v-else class="mt-2 text-[13px] text-muted" data-testid="legacy-empty">没有历史配置。</p>
      <div class="row mt-2">
        <button v-if="state.store.legacy.length > 0" type="button" class="btn-quiet" data-testid="legacy-export-all" @click="onExportAllLegacy">
          <Icon name="download" :size="15" /> 下载全部旧数据
        </button>
        <button v-if="state.legacyRawText" type="button" class="btn-quiet" data-testid="download-raw-store-2" @click="downloadRawStore">
          <Icon name="download" :size="15" /> 下载迁移前原始存储
        </button>
      </div>
    </section>

    <!-- 4. 本地缓存 -->
    <section class="card" data-testid="cache-section">
      <h2 class="card-title"><Icon name="database" />本地缓存</h2>
      <p class="mt-1 text-[13px] text-muted">
        只清理能证明属于 OnePass 的缓存命名空间（onepass-v0-/onepass-v1-/onepass-root-/1pass-）；其它缓存不自动删除。
      </p>
      <ul v-if="caches.length > 0" class="mt-2 divide-y divide-line" data-testid="cache-list">
        <li v-for="item in caches" :key="item.name" class="list-row">
          <span class="mono min-w-0 break-all">{{ item.name }}</span>
          <span class="badge">{{ item.scope }}</span>
        </li>
      </ul>
      <p v-else class="mt-2 text-[13px] text-muted">当前没有 OnePass 缓存。</p>
      <div v-if="confirmCacheClear" class="notice-warn mt-3" data-testid="cache-confirm">
        <p>确认清理上面列出的 OnePass 缓存？</p>
        <div class="row mt-2">
          <button type="button" class="btn-danger btn-sm" data-testid="cache-confirm-yes" @click="clearOnepassCaches">确认清理</button>
          <button type="button" class="btn-ghost btn-sm" data-testid="cache-confirm-no" @click="confirmCacheClear = false">取消</button>
        </div>
      </div>
      <div class="row mt-2">
        <button type="button" class="btn-quiet" data-testid="cache-refresh" @click="refreshCaches">
          <Icon name="refresh" :size="15" /> 刷新缓存列表
        </button>
        <button type="button" class="btn-quiet" data-testid="cache-clear" @click="confirmCacheClear = true">
          <Icon name="trash" :size="15" /> 清理 OnePass 缓存
        </button>
      </div>
    </section>

    <!-- 5. 危险区域 -->
    <section class="card border-danger/25" data-testid="reset-section">
      <h2 class="card-title text-danger"><Icon name="alert" />危险区域</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">
        会删除全局配置、历史数据引用与迁移备份索引。主密码从未被保存；但结果密码会失去复现条件，请先导出需要保留的参数。
      </p>
      <div v-if="confirmReset" class="notice-danger mt-3" data-testid="reset-confirm">
        <p class="font-medium">确认重置？此操作不可撤销（原始存储文本仍可先下载）。</p>
        <div class="row mt-2">
          <button type="button" class="btn-danger btn-sm" data-testid="reset-confirm-yes" @click="doResetAll">确认重置</button>
          <button type="button" class="btn-ghost btn-sm" data-testid="reset-confirm-no" @click="confirmReset = false">取消</button>
        </div>
      </div>
      <button type="button" class="btn-ghost mt-3" data-testid="reset-local" @click="confirmReset = true">
        <Icon name="trash" :size="16" /> 重置本地数据
      </button>
    </section>

    <!-- 6. 安全说明 -->
    <section class="card-soft" data-testid="security-notes">
      <h3 class="flex items-center gap-1.5 text-[13px] font-semibold"><Icon name="shield" :size="15" />安全边界</h3>
      <ul class="mt-2 flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-muted">
        <li>主密码只在生成期间存在于页面内存，生成结束/取消/离开后清空，不写入 localStorage、IndexedDB 或缓存。</li>
        <li>生成结果不持久化，刷新即丢失；OnePass 不保存可用于校验主密码的信息。</li>
        <li>修改默认规则、Salt 或字符集都会改变密码输出；请先导出需要长期保留的参数。</li>
      </ul>
    </section>

    <p v-if="message" class="text-[13px] text-ok" data-testid="settings-message">{{ message }}</p>
  </div>
</template>
