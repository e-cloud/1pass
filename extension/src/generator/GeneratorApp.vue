<script setup lang="ts">
/**
 * OnePass 完整生成页：独立页面，手动填写站点标识；
 * 不读取任何 URL 查询参数中的秘密，也不把配置或例外参数写入 chrome.storage。
 */
import Icon from "../../../v1/src/components/Icon.vue";
import GeneratePanel from "../components/GeneratePanel.vue";

function openSettings(): void {
  try {
    void Promise.resolve(chrome.runtime.openOptionsPage()).catch(() => {});
  } catch {
    // 忽略：打开设置页失败不影响当前页面
  }
}
</script>

<template>
  <main class="page" data-testid="generator-page">
    <header class="mx-auto mb-4 flex w-full max-w-[480px] flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <h1 class="text-[20px] font-semibold tracking-[0.01em]">OnePass 完整生成</h1>
        <p class="mt-1 text-[13px] leading-relaxed text-muted">
          独立生成页面：手动填写站点标识，不读取当前标签页地址；可导入完整参数文件临时生成。所有输入只保留在本页内存中。
        </p>
      </div>
      <button
        type="button"
        class="btn-ghost btn-sm shrink-0"
        aria-label="打开设置"
        data-testid="open-settings"
        @click="openSettings"
      >
        <Icon name="settings" :size="16" /> 设置
      </button>
    </header>
    <section class="card card-main">
      <GeneratePanel variant="generator" @open-settings="openSettings" />
    </section>
  </main>
</template>
