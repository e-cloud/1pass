<script setup lang="ts">
/**
 * 应用外壳（Stage 4.1）。
 *
 * 只有“生成 / 设置”两个入口：不提供多 Profile、站点配置管理或算法选择。
 * 外壳只负责构建信息、Service Worker 更新提示、迁移/损坏提示与页脚，
 * 具体视觉结构由 GenerateView / SettingsView 两张卡片承载。
 */
import { onMounted, ref } from "vue";
import { state, initStore, setNotice } from "./lib/state";
import { registerServiceWorker, activateWaitingWorker, reloadWhenControlled } from "./lib/sw";
import { APP_VERSION, DOMAIN_RULE_ID, PROTOCOL_ID, fixedKdfLabel } from "./lib/profile";
import { derivationDiagnostics } from "./lib/argon2";
import GenerateView from "./components/GenerateView.vue";
import SettingsView from "./components/SettingsView.vue";
import Icon from "./components/Icon.vue";

const buildId = __V1_BUILD_ID__;
const updateReady = ref(false);
const swState = ref<"unknown" | "active" | "unsupported" | "error">("unknown");

const tabs = [
  { id: "generate", label: "生成" },
  { id: "settings", label: "设置" },
] as const;

/**
 * 只读诊断钩子：仅在测试构建（VITE_E2E=1）中注入，生产构建会整体剔除。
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
  <div class="page">
    <header class="mb-5 flex items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-2.5">
        <span class="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-primary text-white">
          <Icon name="key" :size="18" />
        </span>
        <div class="min-w-0">
          <h1 class="truncate text-[18px] leading-tight font-semibold tracking-[0.01em]">OnePass</h1>
          <p class="truncate text-[12px] text-muted">本地密码生成器 · 站点无关 · 可复现</p>
        </div>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <span class="badge badge-ok">v{{ APP_VERSION }}</span>
        <span class="badge" title="构建号">build {{ buildId }}</span>
      </div>
    </header>

    <div class="mb-3 flex flex-col gap-2">
      <div v-if="updateReady" class="notice-info" data-testid="sw-update-banner">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span>新版本已下载，刷新后生效。</span>
          <button type="button" class="btn btn-ghost btn-sm" data-testid="sw-update-reload" @click="applyUpdate">
            <Icon name="refresh" :size="16" /> 刷新到新版本
          </button>
        </div>
      </div>

      <div v-if="state.corrupted" class="notice-danger" data-testid="app-corrupted">
        <p class="font-medium">本地配置无法解析（{{ state.errorMessage }}）。</p>
        <p class="mt-1">为避免覆盖数据，本标签页已停止写入；可到“设置”下载原始存储文本或重置。</p>
      </div>

      <div v-if="state.migratedFromLegacy" class="notice-info" data-testid="migration-banner">
        检测到旧版数据：已建立新模型并保留原始数据。
        <template v-if="state.store.migration.pending">多份可用旧配置需要你在生成页先做一次选择。</template>
        <template v-else>旧配置原文可在“设置 → 历史数据”逐条下载。</template>
      </div>

      <div v-if="state.noticeMessage" class="notice-ok" data-testid="app-notice">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span>{{ state.noticeMessage }}</span>
          <button type="button" class="btn-quiet" data-testid="notice-dismiss" @click="dismissNotice">关闭</button>
        </div>
      </div>
    </div>

    <nav class="tabbar mb-4" data-testid="tabs" aria-label="主导航">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        class="tab"
        :class="{ 'tab-active': state.view === tab.id }"
        :aria-current="state.view === tab.id ? 'page' : undefined"
        :data-testid="`tab-${tab.id}`"
        @click="switchTab(tab.id)"
      >
        <Icon :name="tab.id === 'generate' ? 'key' : 'settings'" :size="17" />
        {{ tab.label }}
      </button>
    </nav>

    <GenerateView v-if="state.view === 'generate'" />
    <SettingsView v-else />

    <footer class="mt-6 flex flex-col gap-1.5 text-[11.5px] leading-relaxed text-muted">
      <p>
        协议 <span class="mono">{{ PROTOCOL_ID }}</span>（DRAFT，参数尚未冻结） · 域名规则
        <span class="mono">{{ DOMAIN_RULE_ID }}</span>
      </p>
      <p>
        KDF 固定为 {{ fixedKdfLabel() }}，界面不提供算法或参数选择。Service Worker：{{ swState }} · build {{ buildId }}
      </p>
      <p class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>主密码只在生成期间存在于本页内存，结束/取消/离开即清空，不落盘。</span>
        <a class="link inline-flex items-center gap-1" href="../"><Icon name="arrow-left" :size="13" /> 返回入口</a>
      </p>
    </footer>
  </div>
</template>
