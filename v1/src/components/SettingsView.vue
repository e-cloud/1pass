<script setup lang="ts">
/**
 * 设置页：信息展示、会话选项、单文档导入导出、缓存清点、重置。
 *
 * Stage 3 §三-B/C：这里不再出现任何后端选择或 KDF 参数编辑，只展示固定参数；
 * 导入导出均以“当前唯一活动配置”的单文档为单位。
 */
import { onMounted, ref } from "vue";
import { exportActive, importConfig, resetStore, setNotice, state } from "../lib/state";
import {
  APP_VERSION,
  DOMAIN_RULE_ID,
  PROTOCOL_ID,
  STORE_KEY,
  fixedKdfLabel,
  listCaches,
  purgeCaches,
  rawStoreText,
  type CacheEntry,
} from "../lib/profile";

const props = defineProps<{ swState: "unknown" | "active" | "unsupported" | "error"; buildId: string }>();

const caches = ref<CacheEntry[]>([]);
const cacheError = ref("");
const actionError = ref("");
const actionNotice = ref("");
const importText = ref("");
const busy = ref(false);

async function refreshCaches(): Promise<void> {
  cacheError.value = "";
  try {
    caches.value = await listCaches();
  } catch (err) {
    cacheError.value = (err as Error).message;
  }
}

async function purge(names: string[], label: string): Promise<void> {
  cacheError.value = "";
  try {
    const removed = await purgeCaches(names);
    actionNotice.value = `${label}：已删除 ${removed.length} 个缓存`;
    await refreshCaches();
  } catch (err) {
    cacheError.value = (err as Error).message;
  }
}

async function purgeV0(): Promise<void> {
  await purge(
    caches.value.filter((entry) => entry.scope === "v0").map((entry) => entry.name),
    "清理 v0 缓存",
  );
}

async function purgeAllV1(): Promise<void> {
  await purge(
    caches.value.filter((entry) => entry.scope === "v1").map((entry) => entry.name),
    "清理 v1 缓存",
  );
}

function download(name: string, text: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function exportConfig(): void {
  actionError.value = "";
  try {
    download(`onepass-v1-config-${props.buildId}.json`, exportActive());
    actionNotice.value = "已导出当前配置（单文档）。";
  } catch (err) {
    actionError.value = (err as Error).message;
  }
}

function exportRawStorage(): void {
  const raw = rawStoreText();
  if (!raw) {
    actionError.value = "本地存储中没有可导出的内容";
    return;
  }
  download(`onepass-v1-raw-storage-${props.buildId}.json`, raw);
}

async function importFromText(): Promise<void> {
  actionError.value = "";
  actionNotice.value = "";
  if (!importText.value.trim()) {
    actionError.value = "请先粘贴配置 JSON 或选择文件";
    return;
  }
  busy.value = true;
  try {
    const outcome = await importConfig(importText.value);
    actionNotice.value = `已导入「${outcome.profile.name}」并设为当前配置。`;
    importText.value = "";
  } catch (err) {
    actionError.value = (err as Error).message;
  } finally {
    busy.value = false;
  }
}

async function onFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    importText.value = await file.text();
    await importFromText();
  } finally {
    input.value = "";
  }
}

function toggleRemember(event: Event): void {
  state.store.preferences.rememberMasterInSession = (event.target as HTMLInputElement).checked;
  setNotice(
    state.store.preferences.rememberMasterInSession ? "将在本标签页内记住主密码（仅内存/会话）。" : "已关闭会话内记住主密码。",
  );
}

function reset(): void {
  if (!window.confirm("重置会删除本地全部配置（含归档）与偏好设置，且不可恢复。确认重置？")) return;
  if (!window.confirm("再次确认：确定要清空本地配置吗？")) return;
  resetStore();
  actionNotice.value = "本地配置已重置。";
}

onMounted(refreshCaches);
</script>

<template>
  <section class="panel" data-testid="settings-info">
    <h2>协议与构建信息</h2>
    <dl class="kv">
      <dt>协议</dt>
      <dd><code>{{ PROTOCOL_ID }}</code></dd>
      <dt>域名规则</dt>
      <dd><code>{{ DOMAIN_RULE_ID }}</code></dd>
      <dt>KDF</dt>
      <dd data-testid="settings-kdf">{{ fixedKdfLabel() }}</dd>
      <dt>应用版本 / 构建号</dt>
      <dd>{{ APP_VERSION }} / <code>{{ buildId }}</code></dd>
      <dt>Service Worker</dt>
      <dd>{{ props.swState }}</dd>
      <dt>存储键</dt>
      <dd><code>{{ STORE_KEY }}</code></dd>
      <dt>本地存储状态</dt>
      <dd>{{ state.corrupted ? "损坏（已停止写入）" : "正常" }}</dd>
    </dl>
    <p class="hint">
      KDF 参数固定为候选 B，界面不提供自定义入口；协议仍为 DRAFT，尚未冻结。
    </p>
  </section>

  <section class="panel" data-testid="settings-session">
    <h2>会话与安全</h2>
    <label style="display: inline-flex; gap: 8px; align-items: center">
      <input
        type="checkbox"
        :checked="state.store.preferences.rememberMasterInSession"
        data-testid="settings-remember"
        @change="toggleRemember"
      />
      本标签页记住主密码（仅内存/sessionStorage；关闭后立即清除）
    </label>
    <p class="hint">主密码与生成结果从不写入 localStorage；页面切换、取消、参数变化、配置切换都会终止 Worker 并清空主密码。</p>
  </section>

  <section class="panel" data-testid="settings-transfer">
    <h2>导入 / 导出（单文档）</h2>
    <div class="row">
      <button class="ghost" type="button" data-testid="settings-export" @click="exportConfig">导出当前配置</button>
      <button class="ghost" type="button" data-testid="settings-export-raw" @click="exportRawStorage">导出原始存储文本</button>
    </div>
    <label class="field" style="margin-top: 12px">
      <span>粘贴单配置文档（onepass.v1.export）；含不同 KDF 的文档会被拒绝</span>
      <textarea v-model="importText" data-testid="settings-import-text"></textarea>
    </label>
    <div class="row">
      <button class="primary" type="button" :disabled="busy || !importText.trim()" data-testid="settings-import" @click="importFromText">
        导入并设为当前配置
      </button>
      <label class="ghost" style="padding: 10px 14px; border: 1px solid var(--border); border-radius: 10px; cursor: pointer">
        选择文件
        <input type="file" accept="application/json,.json" style="display: none" data-testid="settings-import-file" @change="onFile" />
      </label>
    </div>
    <p v-if="actionError" class="error" data-testid="settings-error">{{ actionError }}</p>
    <p v-if="actionNotice" class="ok" data-testid="settings-notice">{{ actionNotice }}</p>
  </section>

  <section class="panel" data-testid="settings-cache">
    <h2>缓存管理</h2>
    <div class="row">
      <button class="ghost" type="button" @click="refreshCaches">刷新</button>
      <button class="ghost" type="button" @click="purgeV0">清理 v0 缓存</button>
      <button class="ghost" type="button" @click="purgeAllV1">清理 v1 缓存</button>
    </div>
    <p v-if="cacheError" class="error">{{ cacheError }}</p>
    <table style="margin-top: 10px">
      <thead>
        <tr>
          <th>缓存名</th>
          <th>归属</th>
          <th>条目数</th>
          <th>已知字节</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="entry in caches" :key="entry.name">
          <td><code>{{ entry.name }}</code></td>
          <td>{{ entry.scope }}</td>
          <td>{{ entry.count }}</td>
          <td>{{ entry.bytes }}</td>
        </tr>
        <tr v-if="caches.length === 0">
          <td colspan="4" class="hint">没有可列出的缓存（或当前环境不支持 Cache API）。</td>
        </tr>
      </tbody>
    </table>
  </section>

  <section class="panel" data-testid="settings-reset">
    <h2>重置</h2>
    <p class="hint">删除本地全部配置（含归档配置）与偏好设置；不影响已导出的文件。</p>
    <button class="danger" type="button" data-testid="settings-reset-button" @click="reset">重置本地配置</button>
  </section>
</template>
