<script setup lang="ts">
/**
 * 应用外壳（Stage 4.1，A + T1 + I2）。
 *
 * 顶部只有品牌、正式版本状态与一个设置入口（齿轮按钮）；不提供多 Profile、站点管理或算法选择。
 * 生成页是主页面，设置页通过轻量入口进入并可用“返回”退出。
 * 技术参数（协议、KDF、域名规则、构建号）不再出现在页脚，统一下沉到设置页“关于”。
 */
import { onBeforeUnmount, onMounted, ref } from "vue";
import { state, initStore, setNotice, captureStoreToken, STORE_KEY } from "./lib/state";
import { registerServiceWorker, activateWaitingWorker, reloadWhenControlled } from "./lib/sw";
import { derivationDiagnostics } from "./lib/argon2";
import GenerateView from "./components/GenerateView.vue";
import SettingsView from "./components/SettingsView.vue";
import Icon from "./components/Icon.vue";

const updateReady = ref(false);
/** 新品牌 Logo（v1/public/logo.svg）；BASE_URL 为 "./" 时使用相对路径，兼容子路径部署。 */
const logoUrl = `${import.meta.env.BASE_URL}logo.svg`;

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
  window.addEventListener("storage", onStorageChanged);
  if (state.corrupted) return;
  try {
    await registerServiceWorker({
      onUpdateReady: () => {
        updateReady.value = true;
        state.updateReady = true;
      },
    });
  } catch {
    // 离线能力不可用不影响本地生成。
  }
});

/**
 * 跨标签页最小一致性：另一个页面替换/删除全局配置后，本页不能继续用陈旧配置生成。
 * 一旦检测到持久化配置的指纹或 id 变化，就重载状态并重建生成页（清除主密码与旧结果）。
 */
async function onStorageChanged(event: StorageEvent): Promise<void> {
  if (event.key !== null && event.key !== STORE_KEY) return;
  const tokenBefore = captureStoreToken();
  const before = state.store.profile ? `${state.store.profile.id}:${state.store.profile.fingerprint}` : "";
  await initStore();
  const after = state.store.profile ? `${state.store.profile.id}:${state.store.profile.fingerprint}` : "";
  if (captureStoreToken() !== tokenBefore) {
    // 只提示与刷新展示；不改变任何已捕获的编辑 token，旧草稿保存时会被锁内比较拒绝。
    state.storeConflict = true;
  }
  if (before !== after) {
    state.reloadToken += 1;
    state.generated = null;
    state.updateReady = false;
    setNotice("检测到其他页面修改了全局配置，已重新加载；请重新输入主密码。");
  }
}

onBeforeUnmount(() => {
  window.removeEventListener("storage", onStorageChanged);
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

function openSettings(): void {
  state.view = "settings";
  state.generated = null;
}

function backToGenerate(): void {
  state.view = "generate";
}

function dismissNotice(): void {
  setNotice(null);
}
</script>

<template>
  <div class="page">
    <header
      class="mx-auto mb-4 flex w-full items-center justify-between gap-3"
      :class="state.view === 'settings' ? 'max-w-[560px]' : 'max-w-[480px]'"
    >
      <button
        v-if="state.view === 'settings'"
        type="button"
        class="btn-quiet -ml-1 gap-1.5"
        aria-label="返回生成页"
        data-testid="back-button"
        @click="backToGenerate"
      >
        <Icon name="arrow-left" :size="16" />
        <span>返回</span>
      </button>
      <div v-else class="flex min-w-0 items-center gap-2.5">
        <img :src="logoUrl" alt="" class="h-9 w-9 shrink-0" width="36" height="36" />
        <div class="min-w-0">
          <h1 class="truncate text-[18px] leading-tight font-semibold tracking-[0.01em]">OnePass <span class="text-brand">V1</span></h1>
          <p class="truncate text-[12px] text-muted">本地生成 · 不保存主密码</p>
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-2">
        <span v-if="state.view !== 'settings'" class="badge badge-accent" title="正式版本，协议已冻结">v1.1.0</span>
        <button
          v-if="state.view !== 'settings'"
          type="button"
          class="btn-quiet h-11 w-11 justify-center rounded-full"
          aria-label="打开设置"
          title="设置"
          data-testid="settings-button"
          @click="openSettings"
        >
          <Icon name="gear" :size="19" />
        </button>
      </div>
    </header>

    <div class="flex flex-col gap-2">
      <div v-if="updateReady" class="notice-info" data-testid="sw-update-banner">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span>新版本已下载，刷新后生效。</span>
          <button type="button" class="btn-ghost btn-sm" data-testid="sw-update-reload" @click="applyUpdate">
            <Icon name="refresh" :size="15" /> 刷新
          </button>
        </div>
      </div>

      <div v-if="state.corrupted" class="notice-danger" data-testid="app-corrupted" role="alert">
        <p class="font-medium">本地配置无法解析（{{ state.errorMessage }}）。</p>
        <p class="mt-1">为避免覆盖数据，本标签页已停止写入；可到“设置”下载原始存储文本或重置。</p>
      </div>

      <div v-else-if="state.errorMessage" class="notice-danger" data-testid="app-error" role="alert">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span>{{ state.errorMessage }}</span>
          <button type="button" class="btn-quiet" data-testid="app-error-dismiss" @click="state.errorMessage = ''">关闭</button>
        </div>
      </div>

      <div v-if="state.migratedFromLegacy" class="notice-info" data-testid="migration-banner" role="status">
        检测到旧版数据：已建立新模型并保留原始数据。
        <template v-if="state.store.migration.pending">请在下方先确认使用哪份旧配置。</template>
        <template v-else>旧配置原文可在“设置 → 历史数据”逐条下载。</template>
      </div>

      <div v-if="state.noticeMessage" class="notice-ok" data-testid="app-notice" role="status" aria-live="polite">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span>{{ state.noticeMessage }}</span>
          <button type="button" class="btn-quiet" data-testid="notice-dismiss" @click="dismissNotice">关闭</button>
        </div>
      </div>
    </div>

    <GenerateView v-if="state.view === 'generate'" :key="state.reloadToken" />
    <SettingsView v-else />

    <footer class="mt-5 flex items-center justify-between gap-3 text-[12px] text-muted">
      <span>OnePass V1 · v1.1.0 · 协议已冻结</span>
      <a class="link inline-flex items-center gap-1" href="../"><Icon name="arrow-left" :size="12" /> 返回入口</a>
    </footer>
  </div>
</template>
