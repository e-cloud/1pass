<script setup lang="ts">
/**
 * 设置页（Stage 4 T06）。
 *
 * 这里只管理“全局的东西”：一份活动全局配置、它的默认密码规则、全局配置的导入导出、
 * 旧版数据与本地缓存。具体网站的例外参数属于生成页的临时流程，不在设置页重复出现。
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
    const created = await buildGlobalProfile({ saltB64: newSaltB64(), defaults: { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 } });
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
  <section class="card settings" data-testid="settings-panel">
    <h2>设置</h2>
    <p class="muted small">
      OnePass {{ APP_VERSION }} · 协议 {{ PROTOCOL_ID }} · 指纹标识 {{ FINGERPRINT_PROTOCOL }} · 域名规则 {{ DOMAIN_RULE_ID }}
    </p>

    <div v-if="state.corrupted" class="banner danger" data-testid="corrupted">
      <p><strong>本地数据无法读取，已停止自动覆盖。</strong></p>
      <p class="muted small">{{ state.errorMessage }}</p>
      <div class="row">
        <button type="button" class="ghost" data-testid="download-raw-store" @click="downloadRawStore">下载原始存储文本</button>
        <button type="button" class="danger" data-testid="reset-local-corrupted" @click="confirmReset = true">重置本地数据</button>
      </div>
    </div>

    <!-- 全局配置 -->
    <div class="section" data-testid="global-profile">
      <h3>全局配置</h3>
      <p class="muted small">
        全局配置只提供 Salt 与默认密码规则；网站、账号与修订号在每次生成时临时输入，不会写回这里。
      </p>
      <template v-if="profile">
        <dl class="kv">
          <dt>指纹</dt>
          <dd data-testid="profile-fingerprint"><code>{{ profile.fingerprint }}</code></dd>
          <dt>Salt</dt>
          <dd><code>{{ profile.saltB64 }}</code></dd>
          <dt>KDF</dt>
          <dd data-testid="profile-kdf">{{ fixedKdfLabel() }}</dd>
          <dt>创建 / 更新</dt>
          <dd>{{ new Date(profile.createdAt).toLocaleString() }} / {{ new Date(profile.updatedAt).toLocaleString() }}</dd>
        </dl>
        <div class="row">
          <button type="button" class="primary" data-testid="export-global" @click="onExportGlobal">导出全局配置</button>
        </div>
      </template>
      <div v-else class="empty" data-testid="no-profile-settings">
        <p class="muted">还没有全局配置。创建后会得到一个随机 Salt；它只影响派生结果，不包含主密码。</p>
        <button type="button" class="primary" data-testid="create-global" @click="createProfile">创建全局配置</button>
      </div>
    </div>

    <!-- 默认密码规则 -->
    <div class="section" data-testid="defaults-section">
      <h3>默认密码规则</h3>
      <p class="muted small">
        只影响之后的生成。修改默认规则会改变同一份输入得到的密码；已经保存的旧密码必须用当时的完整参数才能复现，
        因此修改前请先备份当前参数或导出例外元数据。
      </p>
      <template v-if="profile">
        <PolicyEditor
          :model-value="draftValue"
          :defaults="profile.defaults"
          @update:model-value="applyDraftValue"
          @reset="resetDraftToPreset"
        />
        <ul v-if="draftErrors.length > 0" class="errors" data-testid="defaults-errors">
          <li v-for="item in draftErrors" :key="item">{{ item }}</li>
        </ul>
        <p v-if="defaultsError" class="error" data-testid="defaults-error">{{ defaultsError }}</p>
        <div v-if="confirmDefaults" class="banner warn" data-testid="defaults-confirm">
          <p><strong>确认修改全局默认规则？</strong> 这会影响之后所有生成的密码。</p>
          <div class="row">
            <button type="button" class="danger" data-testid="defaults-confirm-yes" @click="applyDefaults">确认修改</button>
            <button type="button" class="ghost" data-testid="defaults-confirm-no" @click="confirmDefaults = false">取消</button>
          </div>
        </div>
        <div class="row">
          <button type="button" class="primary" :disabled="!changed || draftErrors.length > 0" data-testid="save-defaults" @click="requestSaveDefaults">
            保存默认规则
          </button>
          <button type="button" class="ghost" data-testid="reset-defaults" @click="resetDraftToPreset">恢复常用预设</button>
        </div>
      </template>
      <p v-else class="muted small">创建全局配置后可设置默认规则。</p>
    </div>

    <!-- 导入全局配置 -->
    <div class="section" data-testid="global-import-section">
      <h3>导入全局配置</h3>
      <p class="muted small">
        导入会替换当前全局配置（导入前会自动下载一份当前配置备份）。旧版导出文件只取 Salt 与默认规则，
        站点参数不会进入全局配置。
      </p>
      <textarea v-model="importText" rows="5" spellcheck="false" placeholder="粘贴 onepass.v1.global 或旧版导出 JSON" data-testid="global-import-text" />
      <p v-if="importError" class="error" data-testid="global-import-error">{{ importError }}</p>
      <div v-if="importResult" class="banner ok" data-testid="global-import-result">
        <p v-for="note in importResult.notes" :key="note">{{ note }}</p>
        <p v-if="importResult.droppedSiteFields.length > 0" class="muted small">
          已丢弃的站点字段：{{ importResult.droppedSiteFields.join("、") }}
        </p>
      </div>
      <div class="row">
        <button type="button" class="primary" :disabled="importBusy" data-testid="global-import-button" @click="onImportGlobal">
          {{ importBusy ? "导入中…" : "导入并替换全局配置" }}
        </button>
      </div>
    </div>

    <!-- 历史数据 -->
    <div class="section" data-testid="legacy-section">
      <h3>历史数据与备份</h3>
      <p class="muted small">
        旧版配置的原文全部保留在这里，可逐条下载；它们不会被自动删除，也不会被自动转换进全局配置。
      </p>
      <p v-if="state.backupKey" class="muted small" data-testid="backup-key">
        迁移前原始存储备份键：<code>{{ state.backupKey }}</code>（前缀 {{ BACKUP_KEY_PREFIX }}）
      </p>
      <ul v-if="state.store.legacy.length > 0" class="list" data-testid="legacy-list">
        <li v-for="entry in state.store.legacy" :key="entry.id">
          <span>{{ entry.label }}</span>
          <span class="muted small">v{{ entry.sourceVersion }} · {{ entry.usable ? "可用" : `不可用：${entry.reason ?? "原因未知"}` }}</span>
          <button type="button" class="ghost" :data-testid="`legacy-export-${entry.id}`" @click="onExportLegacy(entry.id)">下载</button>
        </li>
      </ul>
      <p v-else class="muted small" data-testid="legacy-empty">没有历史配置。</p>
      <div class="row">
        <button v-if="state.store.legacy.length > 0" type="button" class="ghost" data-testid="legacy-export-all" @click="onExportAllLegacy">
          下载全部旧数据
        </button>
        <button v-if="state.legacyRawText" type="button" class="ghost" data-testid="download-raw-store-2" @click="downloadRawStore">
          下载迁移前原始存储
        </button>
      </div>
    </div>

    <!-- 本地缓存 -->
    <div class="section" data-testid="cache-section">
      <h3>本地缓存</h3>
      <p class="muted small">只清理能证明属于 OnePass 的缓存命名空间（onepass-v0-/onepass-v1-/onepass-root-/1pass-）。</p>
      <ul v-if="caches.length > 0" class="list" data-testid="cache-list">
        <li v-for="item in caches" :key="item.name">
          <code>{{ item.name }}</code>
          <span class="badge" :class="item.scope">{{ item.scope }}</span>
        </li>
      </ul>
      <p v-else class="muted small">当前没有 OnePass 缓存。</p>
      <div v-if="confirmCacheClear" class="banner warn" data-testid="cache-confirm">
        <p>确认清理上面列出的 OnePass 缓存？</p>
        <div class="row">
          <button type="button" class="danger" data-testid="cache-confirm-yes" @click="clearOnepassCaches">确认清理</button>
          <button type="button" class="ghost" data-testid="cache-confirm-no" @click="confirmCacheClear = false">取消</button>
        </div>
      </div>
      <div class="row">
        <button type="button" class="ghost" data-testid="cache-refresh" @click="refreshCaches">刷新缓存列表</button>
        <button type="button" class="ghost" data-testid="cache-clear" @click="confirmCacheClear = true">清理 OnePass 缓存</button>
      </div>
    </div>

    <!-- 重置 -->
    <div class="section" data-testid="reset-section">
      <h3>重置本地数据</h3>
      <p class="muted small">
        会删除全局配置、历史数据引用与迁移备份索引。主密码从未被保存；但结果密码会丢失复现条件，请先导出需要保留的参数。
      </p>
      <div v-if="confirmReset" class="banner danger" data-testid="reset-confirm">
        <p><strong>确认重置？</strong> 此操作不可撤销（原始存储文本仍可先下载）。</p>
        <div class="row">
          <button type="button" class="danger" data-testid="reset-confirm-yes" @click="doResetAll">确认重置</button>
          <button type="button" class="ghost" data-testid="reset-confirm-no" @click="confirmReset = false">取消</button>
        </div>
      </div>
      <div class="row">
        <button type="button" class="ghost" data-testid="reset-local" @click="confirmReset = true">重置本地数据</button>
      </div>
    </div>

    <div class="section" data-testid="security-notes">
      <h3>安全边界</h3>
      <ul class="muted small">
        <li>主密码只在生成期间存在于页面内存，生成结束/取消/离开后清空，不写入 localStorage、IndexedDB 或 Service Worker 缓存。</li>
        <li>生成结果不持久化，刷新即丢失；OnePass 不保存可用于校验主密码的信息。</li>
        <li>修改默认规则、Salt 或字符集都会改变密码输出；请先导出需要长期保留的参数。</li>
      </ul>
    </div>

    <p v-if="message" class="ok small" data-testid="settings-message">{{ message }}</p>
  </section>
</template>
