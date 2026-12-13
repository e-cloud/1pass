<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { state, activeProfile, clearGenerated, setActiveProfile, persist } from "../lib/state";
import { derivePassword, DeriveError } from "../lib/argon2";
import { getMasterPassword, setMasterPassword } from "../lib/session";

const master = ref(getMasterPassword());
const remember = ref(state.store.preferences.rememberMasterInSession);
const accountIndex = ref(0);
const error = ref("");
const copied = ref(false);
const secondsLeft = ref(0);
let countdown: number | null = null;
let copyTimer: number | null = null;

const profile = computed(() => activeProfile());
const accountId = computed(() => profile.value?.accounts[accountIndex.value]?.accountId ?? "");

const maskText = computed(() => {
  if (!profile.value) return "";
  const names = ["小写字母", "大写字母", "数字", "符号"];
  const required = names.filter((_, bit) => profile.value!.mask & (1 << bit));
  return required.length === 0 ? "不强制字符类" : `必须包含：${required.join("、")}`;
});

const busyLabel = computed(() => {
  const m = profile.value?.kdf.m_kib ?? 65536;
  return `派生中（Argon2id ${Math.round(m / 1024)} MiB）…`;
});

function stopCountdown(): void {
  if (countdown !== null) {
    window.clearInterval(countdown);
    countdown = null;
  }
  secondsLeft.value = 0;
}

function startCountdown(seconds = 120): void {
  stopCountdown();
  secondsLeft.value = seconds;
  countdown = window.setInterval(() => {
    secondsLeft.value -= 1;
    if (secondsLeft.value <= 0) {
      stopCountdown();
      clearGenerated();
      copied.value = false;
    }
  }, 1000);
}

async function generate(): Promise<void> {
  const current = profile.value;
  if (!current) {
    error.value = "请先在“配置”中创建 Profile";
    return;
  }
  if (!master.value) {
    error.value = "请输入主密码";
    return;
  }
  error.value = "";
  state.busy = true;
  clearGenerated();
  setMasterPassword(master.value, remember.value);
  state.store.preferences.rememberMasterInSession = remember.value;
  persist();
  try {
    const result = await derivePassword(
      {
        masterPassword: master.value,
        profileSalt: current.saltB64,
        siteId: current.siteId,
        accountId: accountId.value,
        revision: current.revision,
        length: current.length,
        charset: current.charset,
        requiredMask: current.mask,
      },
      current.kdf,
    );
    state.generated = {
      ...result,
      profileId: current.id,
      profileName: current.name,
      siteId: current.siteId,
      accountId: accountId.value,
      generatedAt: Date.now(),
    };
    startCountdown();
  } catch (cause) {
    error.value = cause instanceof DeriveError ? `${cause.code}：${cause.message}` : (cause as Error).message;
  } finally {
    state.busy = false;
  }
}

async function copyPassword(): Promise<void> {
  if (!state.generated) return;
  try {
    await navigator.clipboard.writeText(state.generated.password);
    copied.value = true;
    if (copyTimer !== null) window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      copied.value = false;
    }, 3000);
  } catch {
    error.value = "复制失败：浏览器未授予剪贴板权限，请手动选择";
  }
}

function onProfileChange(event: Event): void {
  accountIndex.value = 0;
  clearGenerated();
  setActiveProfile((event.target as HTMLSelectElement).value);
}

onBeforeUnmount(() => {
  stopCountdown();
  if (copyTimer !== null) window.clearTimeout(copyTimer);
});
</script>

<template>
  <section class="panel">
    <h2>生成密码</h2>
    <p v-if="!profile" class="hint">
      还没有配置。请先到“配置”创建站点与账号，再生成密码。
    </p>
    <template v-else>
      <div class="grid-2">
        <label class="field">
          <span>站点（Profile）</span>
          <select :value="profile.id" @change="onProfileChange">
            <option v-for="item in state.store.profiles" :key="item.id" :value="item.id">
              {{ item.name }} — {{ item.siteId }}
            </option>
          </select>
        </label>
        <label class="field">
          <span>账号</span>
          <select v-model.number="accountIndex">
            <option v-for="(account, index) in profile.accounts" :key="index" :value="index">
              {{ account.accountId === "" ? "（默认 / 无账号）" : account.accountId }}
            </option>
          </select>
        </label>
      </div>

      <label class="field">
        <span>主密码（仅在本机内存中使用）</span>
        <input
          v-model="master"
          class="secret-input"
          type="password"
          autocomplete="current-password"
          spellcheck="false"
          placeholder="输入主密码，不会保存到 localStorage"
          @keyup.enter="generate"
        />
      </label>

      <label class="row" style="margin-bottom: 12px">
        <input v-model="remember" type="checkbox" />
        <span class="hint">本标签页记住主密码（sessionStorage，关闭标签页即失效）</span>
      </label>

      <div class="row">
        <button class="primary" type="button" :disabled="state.busy" @click="generate">
          {{ state.busy ? busyLabel : "生成密码" }}
        </button>
        <span class="hint">
          {{ profile.siteId }} · {{ profile.length }} 位 · 字符集 {{ [...profile.charset].length }} 个 · {{ maskText }}
          · rev {{ profile.revision }} · {{ state.store.profiles.length }} 个 Profile
        </span>
      </div>

      <p v-if="error" class="error">{{ error }}</p>

      <div v-if="state.generated" class="pw-box">
        <div class="pw-value" data-testid="generated-password">{{ state.generated.password }}</div>
        <button class="ghost" type="button" @click="copyPassword">{{ copied ? "已复制" : "复制" }}</button>
        <button class="ghost" type="button" @click="clearGenerated(); stopCountdown()">清除</button>
      </div>
      <p v-if="state.generated" class="hint">
        {{ state.generated.profileName }} · {{ state.generated.siteId }} ·
        {{ state.generated.accountId === "" ? "无账号" : state.generated.accountId }} ·
        尝试 {{ state.generated.attempts }} 次 · 派生 {{ state.generated.elapsedMs }} ms ·
        {{ secondsLeft }} 秒后自动隐藏
      </p>
      <p class="hint">
        生成结果只显示在内存中，不写入任何存储；复制后请留意剪贴板可能被其它应用读取。
      </p>
    </template>
  </section>
</template>
