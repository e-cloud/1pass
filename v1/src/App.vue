<script setup lang="ts">
import { onMounted, ref } from "vue";
import { state, initStore, persist, setNotice } from "./lib/state";
import { registerServiceWorker, activateWaitingWorker, reloadWhenControlled } from "./lib/sw";
import { PROTOCOL_ID, DOMAIN_RULE_ID, fixedKdfLabel } from "./lib/profile";
import { derivationDiagnostics } from "./lib/argon2";
import GenerateView from "./components/GenerateView.vue";
import ProfilesView from "./components/ProfilesView.vue";
import SettingsView from "./components/SettingsView.vue";

const buildId = __V1_BUILD_ID__;
const updateReady = ref(false);
const swState = ref<"unknown" | "active" | "unsupported" | "error">("unknown");

const tabs = [
  { id: "generate", label: "生成" },
  { id: "profiles", label: "配置" },
  { id: "settings", label: "设置" },
] as const;

/** 仅 E2E（?e2e=1）注入只读诊断，不含任何秘密。 */
function installDebug(): void {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("e2e")) return;
  window.__onepassV1Debug = {
    derivation: () => derivationDiagnostics(),
  };
}

onMounted(async () => {
  initStore();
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

function toggleRemember(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  state.store.preferences.rememberMasterInSession = checked;
  persist();
}
</script>

<template>
  <header class="top">
    <h1>OnePass <span class="badge">v1</span></h1>
    <span class="badge" title="构建号">build {{ buildId }}</span>
  </header>

  <div v-if="updateReady" class="banner">
    有新版本已下载。
    <button class="ghost" type="button" style="margin-left: 8px" @click="applyUpdate">刷新到新版本</button>
  </div>

  <div v-if="state.corrupted" class="banner danger">
    本地配置无法解析（{{ state.errorMessage }}）。为避免覆盖数据，本标签页已停止写入；
    可到“设置”导出原始存储文本或重置。
  </div>

  <div v-if="state.migratedFromV1" class="banner">
    本地存储已从旧版迁移为“单一当前配置”：其余配置归档保留、数据未删除；KDF 固定为
    {{ fixedKdfLabel() }}。若旧配置使用了其他参数，会在配置页标记为“无法生成”。
  </div>

  <div v-if="state.noticeMessage" class="ok notice" data-testid="app-notice">
    {{ state.noticeMessage }}
    <button class="ghost" type="button" style="margin-left: 8px" @click="dismissNotice">关闭</button>
  </div>

  <nav class="tabs">
    <button
      v-for="tab in tabs"
      :key="tab.id"
      type="button"
      :class="{ active: state.view === tab.id }"
      @click="switchTab(tab.id)"
    >
      {{ tab.label }}
    </button>
  </nav>

  <GenerateView v-if="state.view === 'generate'" />
  <ProfilesView v-else-if="state.view === 'profiles'" />
  <SettingsView v-else :sw-state="swState" :build-id="buildId" />

  <footer class="foot">
    <strong>Beta</strong> · 协议 <code>{{ PROTOCOL_ID }}</code>（DRAFT，协议与参数尚未冻结） ·
    域名规则 <code>{{ DOMAIN_RULE_ID }}</code><br />
    KDF 固定为 {{ fixedKdfLabel() }}，界面不提供后端/参数选择（SIMD 仅运行时自动选择）。<br />
    主密码只在本机内存/本标签页内使用，不上传、不写入 localStorage；生成结果不落盘。 ·
    <a href="../">返回入口</a>
    · <label style="display: inline-flex; gap: 6px; align-items: center">
      <input type="checkbox" :checked="state.store.preferences.rememberMasterInSession" @change="toggleRemember" />
      本标签页记住主密码
    </label>
  </footer>
</template>
