<script setup lang="ts">
import { onMounted, ref } from "vue";
import {
  APP_VERSION,
  DOMAIN_RULE_ID,
  PROTOCOL_ID,
  STORE_KEY,
  listCaches,
  purgeCaches,
  type CacheEntry,
} from "../lib/profile";
import { state, persist, resetStore, importIntoStore } from "../lib/state";
import { exportDocument } from "../lib/profile";
import { clearMasterPassword } from "../lib/session";

const props = defineProps<{ swState: string; buildId: string }>();

const cachesList = ref<CacheEntry[]>([]);
const cacheNote = ref("");
const importNote = ref("");
const importError = ref("");
const rawCopied = ref(false);

const currentCache = `onepass-v1-${props.buildId}`;

async function refreshCaches(): Promise<void> {
  try {
    cachesList.value = await listCaches();
    cacheNote.value = "";
  } catch (cause) {
    cacheNote.value = `读取缓存失败：${(cause as Error).message}`;
  }
}

async function purgeOldV1(): Promise<void> {
  const names = cachesList.value
    .filter((entry) => entry.scope === "v1" && entry.name !== currentCache)
    .map((entry) => entry.name);
  if (names.length === 0) {
    cacheNote.value = "没有旧版本 v1 缓存";
    return;
  }
  if (!window.confirm(`删除 ${names.length} 个旧 v1 缓存（保留当前 ${currentCache}）？\n${names.join("\n")}`)) return;
  const removed = await purgeCaches(names);
  cacheNote.value = `已删除 ${removed.length} 个旧 v1 缓存`;
  await refreshCaches();
}

async function purgeV0(): Promise<void> {
  const names = cachesList.value.filter((entry) => entry.scope === "v0").map((entry) => entry.name);
  if (names.length === 0) {
    cacheNote.value = "没有 v0 缓存";
    return;
  }
  if (
    !window.confirm(
      `删除 ${names.length} 个 v0 缓存？\n${names.join("\n")}\n\n注意：若仍在使用 /v0/ 离线页面，删除后需要联网重新加载。`,
    )
  ) {
    return;
  }
  const removed = await purgeCaches(names);
  cacheNote.value = `已删除 ${removed.length} 个 v0 缓存`;
  await refreshCaches();
}

function downloadExport(): void {
  const blob = new Blob([exportDocument(state.store)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `onepass-profile-export-${props.buildId}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function copyRawStorage(): void {
  const raw = localStorage.getItem(STORE_KEY) ?? "";
  void navigator.clipboard.writeText(raw).then(() => {
    rawCopied.value = true;
    window.setTimeout(() => {
      rawCopied.value = false;
    }, 2500);
  });
}

async function onImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  importNote.value = "";
  importError.value = "";
  try {
    const text = await file.text();
    const outcome = await importIntoStore(text);
    const parts = [`导入 ${outcome.profiles.length} 个配置`];
    if (outcome.skipped.length > 0) parts.push(`跳过 ${outcome.skipped.length} 个无效条目`);
    if (outcome.fingerprintIssues.length > 0) {
      parts.push(`指纹不一致 ${outcome.fingerprintIssues.length} 个（已按实际内容重算并标出）`);
    }
    importNote.value = parts.join("，");
    if (outcome.fingerprintIssues.length > 0) {
      importNote.value += `；不一致：${outcome.fingerprintIssues.map((item) => item.id).join(", ")}`;
    }
  } catch (cause) {
    importError.value = (cause as Error).message;
  } finally {
    input.value = "";
  }
}

function toggleRemember(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  state.store.preferences.rememberMasterInSession = checked;
  if (!checked) clearMasterPassword();
  persist();
}

function reset(): void {
  if (!window.confirm("重置将删除本机全部 v1 配置（不影响已复制的密码），确定继续？")) return;
  if (!window.confirm("再次确认：重置后无法撤销。")) return;
  resetStore();
  importNote.value = "已重置";
}

onMounted(refreshCaches);
</script>

<template>
  <section class="panel">
    <h2>设置</h2>
    <dl class="kv">
      <dt>协议版本</dt>
      <dd><code>{{ PROTOCOL_ID }}</code>（Stage 1 验证基线；候选参数尚未冻结）</dd>
      <dt>域名规则</dt>
      <dd><code>{{ DOMAIN_RULE_ID }}</code>（tldts 7.6.7 + 固定 PSL）</dd>
      <dt>应用 / 构建号</dt>
      <dd>{{ APP_VERSION }} · <code>{{ buildId }}</code></dd>
      <dt>Service Worker</dt>
      <dd>{{ swState === "unsupported" ? "不支持（浏览器未提供服务）" : swState === "error" ? "注册失败" : "已注册" }}</dd>
      <dt>配置存储键</dt>
      <dd><code>{{ STORE_KEY }}</code>（不含主密码与生成结果）</dd>
    </dl>

    <h2 style="margin-top: 18px">会话与安全</h2>
    <label class="row">
      <input
        type="checkbox"
        :checked="state.store.preferences.rememberMasterInSession"
        @change="toggleRemember"
      />
      <span class="hint">本标签页记住主密码（sessionStorage；默认关闭，关闭标签页即清除）</span>
    </label>
    <p class="hint">主密码永不写入 localStorage/IndexedDB，也不进入导出文件；导出内容仅包含站点/账号/策略/KDF 参数与指纹。</p>

    <h2 style="margin-top: 18px">导入 / 导出</h2>
    <div class="row">
      <button class="primary" type="button" @click="downloadExport">导出配置 JSON</button>
      <input type="file" accept="application/json" @change="onImportFile" />
      <button v-if="state.corrupted" class="ghost" type="button" @click="copyRawStorage">
        {{ rawCopied ? "已复制原始存储" : "复制原始存储文本" }}
      </button>
    </div>
    <p v-if="importNote" class="ok">{{ importNote }}</p>
    <p v-if="importError" class="error">{{ importError }}</p>
    <p class="hint">
      导入只接受 <code>onepass.v1.export</code> 文档；会逐条校验并重算 Profile 指纹。Legacy v0 不保存站点列表，
      因此没有可自动迁移的配置：请在 v0 记录站点/账号后在此手动重建（相同 Site ID、账号与修订号即可复现同一密码）。
    </p>

    <h2 style="margin-top: 18px">缓存（按版本命名空间）</h2>
    <p class="hint">
      当前 v1 缓存：<code>{{ currentCache }}</code>。升级只新增命名空间，不会在 activate 阶段删除旧缓存；
      旧版本缓存需在此显式确认后清理。
    </p>
    <div class="row">
      <button class="ghost" type="button" @click="refreshCaches">刷新列表</button>
      <button class="ghost" type="button" @click="purgeOldV1">清理旧 v1 缓存</button>
      <button class="danger" type="button" @click="purgeV0">清理 v0 缓存</button>
    </div>
    <p v-if="cacheNote" class="warn">{{ cacheNote }}</p>
    <table v-if="cachesList.length > 0">
      <thead>
        <tr>
          <th>缓存名</th>
          <th>作用域</th>
          <th>条目</th>
          <th>约字节</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="entry in cachesList" :key="entry.name">
          <td><code>{{ entry.name }}</code></td>
          <td>{{ entry.scope }}</td>
          <td>{{ entry.count }}</td>
          <td>{{ entry.bytes }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else class="hint">当前没有可见缓存（或浏览器不支持 CacheStorage）。</p>

    <h2 style="margin-top: 18px">重置</h2>
    <p class="hint">重置只删除本机 v1 配置与主密码；不清理 Service Worker 缓存，不触碰 v0 数据。</p>
    <button class="danger" type="button" @click="reset">重置本机 v1 配置</button>
  </section>
</template>
