<script setup lang="ts">
/**
 * 应用外壳（Stage 4 T06）：只保留“生成 + 设置”两个入口。
 *
 * 不提供多 Profile/站点配置管理；全局配置的维护放在设置页，例外参数属于生成页的临时流程。
 */
import { onMounted, ref } from "vue";
import { state, initStore, setNotice } from "./lib/state";
import { registerServiceWorker, activateWaitingWorker, reloadWhenControlled } from "./lib/sw";
import { PROTOCOL_ID, DOMAIN_RULE_ID, fixedKdfLabel } from "./lib/profile";
import { derivationDiagnostics } from "./lib/argon2";
import GenerateView from "./components/GenerateView.vue";
import SettingsView from "./components/SettingsView.vue";

const buildId = __V1_BUILD_ID__;
const updateReady = ref(false);
const swState = ref<"unknown" | "active" | "unsupported" | "error">("unknown");

const tabs = [
  { id: "generate", label: "生成" },
  { id: "settings", label: "设置" },
] as const;

/**
 * 只读诊断钩子：仅在测试构建（VITE_E2E=1）中注入，生产构建会被整体剔除。
 * 不包含主密码、生成结果或任何可用于还原密码的内容。
 */
function installDebug(): void {
  if (import.meta.env.VITE_E2E !== "1") return;
  window.__onepassV1Debug = {
    derivation: () => derivationDiagnostics(),
    store: () => ({
      schema: state.store.schema,
      version: state.store.version,
      hasProfile: state.store.profile !== null,
      legacyCount: state.store.legacy.length,
      migrationPending: state.store.migration.pending,
      view: state.view,
    }),
  };
}

onMounted(async () => {
  await initStore();
  installDebug();
  if (state.corrupted) return;
  try {
    const status = await registerServiceWorker({
      onUpdateReady: () => {
        updateReady.value = true;
        state.updateReady = true;
      },
    });
    swState.value = status.supported ? "active" : "unsupported";
  } catch {
    swState.value = "error";
  }
});

function applyUpdate(): void {
  const registration = navigator.serviceWorker?.getRegistration();
  void registration.then((reg) => {
    if (reg?.waiting) {
      reloadWhenControlled();
      activateWaitingWorker(reg);
    } else {
      window.location.reload();
    }
  });
}

function switchTab(id: (typeof tabs)[number]["id"]): void {
  state.view = id;
  if (id !== "generate") state.generated = null;
}

function dismissNotice(): void {
  setNotice(null);
}
</script>

<template>
  <header class="top">
    <h1>OnePass <span class="badge">v1</span></h1>
    <span class="badge" title="构建号">build {{ buildId }}</span>
  </header>

  <div v-if="updateReady" class="banner" data-testid="sw-update-banner">
    有新版本已下载。
    <button class="ghost" type="button" style="margin-left: 8px" data-testid="sw-update-reload" @click="applyUpdate">刷新到新版本</button>
  </div>

  <div v-if="state.corrupted" class="banner danger" data-testid="app-corrupted">
    本地配置无法解析（{{ state.errorMessage }}）。为避免覆盖数据，本标签页已停止写入；
    可到“设置”下载原始存储文本或重置。
  </div>

  <div v-if="state.migratedFromLegacy" class="banner" data-testid="migration-banner">
    检测到旧版数据：已建立新模型并保留原始数据。
    <template v-if="state.store.migration.pending">
      多份可用旧配置需要你在生成页先做一次选择。
    </template>
    <template v-else>旧配置原文可在“设置 → 历史数据”逐条下载。</template>
  </div>

  <div v-if="state.noticeMessage" class="ok notice" data-testid="app-notice">
    {{ state.noticeMessage }}
    <button class="ghost" type="button" style="margin-left: 8px" data-testid="notice-dismiss" @click="dismissNotice">关闭</button>
  </div>

  <nav class="tabs" data-testid="tabs">
    <button
      v-for="tab in tabs"
      :key="tab.id"
      type="button"
      :class="{ active: state.view === tab.id }"
      :data-testid="`tab-${tab.id}`"
      @click="switchTab(tab.id)"
    >
      {{ tab.label }}
    </button>
  </nav>

  <GenerateView v-if="state.view === 'generate'" />
  <SettingsView v-else />

  <footer class="foot">
    <strong>Beta</strong> · 协议 <code>{{ PROTOCOL_ID }}</code>（DRAFT，协议与参数尚未冻结） ·
    域名规则 <code>{{ DOMAIN_RULE_ID }}</code><br />
    KDF 固定为 {{ fixedKdfLabel() }}，界面不提供后端或参数选择（SIMD 仅在运行时自动选择）。<br />
    主密码只在生成期间存在于本页内存，生成结束/取消/离开即清空；不写入 localStorage、sessionStorage 或 IndexedDB，
    页面也不提供“记住主密码”。生成结果不落盘。 · Service Worker：{{ swState }} · build {{ buildId }} ·
    <a href="../">返回入口</a>
  </footer>
</template>
