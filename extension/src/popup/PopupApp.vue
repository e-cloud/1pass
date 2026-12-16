<script setup lang="ts">
/** OnePass Popup：紧凑布局，只读当前配置与当前标签页分析结果，不写入任何存储。 */
import Icon from "../../../v1/src/components/Icon.vue";
import GeneratePanel from "../components/GeneratePanel.vue";

function openSettings(): void {
  try {
    void Promise.resolve(chrome.runtime.openOptionsPage()).catch(() => {});
  } catch {
    // 忽略：打开设置页失败不影响当前页面
  }
}

function openGenerator(): void {
  try {
    void Promise.resolve(chrome.tabs.create({ url: chrome.runtime.getURL("generator.html") })).catch(() => {});
  } catch {
    // 忽略：打开完整生成页失败不影响当前页面
  }
}
</script>

<template>
  <main class="popup-shell" data-testid="popup-page">
    <header class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-2">
        <span class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary-soft text-primary">
          <Icon name="key" :size="17" />
        </span>
        <h1 class="text-[17px] font-semibold tracking-[0.01em]">OnePass</h1>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <button
          type="button"
          class="btn-ghost btn-sm"
          aria-label="打开完整生成页面"
          data-testid="open-generator"
          @click="openGenerator"
        >
          <Icon name="external" :size="15" /> 完整生成
        </button>
        <button
          type="button"
          class="btn-quiet"
          aria-label="打开设置"
          data-testid="open-settings"
          @click="openSettings"
        >
          <Icon name="settings" :size="17" />
          <span class="sr-only">设置</span>
        </button>
      </div>
    </header>
    <section class="card popup-card">
      <GeneratePanel variant="popup" @open-settings="openSettings" />
    </section>
  </main>
</template>

<style scoped>
.popup-shell {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  padding: 12px 12px 14px;
}

.popup-card {
  padding: 14px;
  border-radius: 16px;
}
</style>
