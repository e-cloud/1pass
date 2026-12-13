<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { state, activeProfile, clearGenerated, setActiveProfile, persist } from "../lib/state";
import { derivePassword, disposeWorker, DeriveError } from "../lib/argon2";
import { getMasterPassword, setMasterPassword } from "../lib/session";
import { b64urlDecodeStrict, OnePassError, validateCharset, validatePolicy } from "../crypto/protocol.mjs";
import { PROTOCOL_ID } from "../lib/profile";

const master = ref(getMasterPassword());
const remember = ref(state.store.preferences.rememberMasterInSession);
const accountIndex = ref(0);
const error = ref("");
const notice = ref("");
const copied = ref(false);
const secondsLeft = ref(0);
const showPassword = ref(false);
const exceptionText = ref("");
const exceptionBusy = ref(false);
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
      showPassword.value = false;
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
  notice.value = "";
  state.busy = true;
  clearGenerated();
  setMasterPassword(master.value, remember.value);
  state.store.preferences.rememberMasterInSession = remember.value;
  try {
    persist();
  } catch {
    notice.value = "存储不可用：本次仍可生成，但“记住主密码”偏好未能保存。";
  }
  let derived = false;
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
    derived = true;
    startCountdown();
  } catch (cause) {
    error.value = cause instanceof DeriveError ? `${cause.code}：${cause.message}` : (cause as Error).message;
  } finally {
    state.busy = false;
    // §9.1：拿到结果后立即丢弃 Worker（释放 WASM 堆中的主密码副本），并清除输入框引用。
    disposeWorker();
    if (derived) master.value = "";
  }
}

const EXCEPTION_KEYS = [
  "protocol",
  "profileSalt",
  "siteId",
  "accountId",
  "revision",
  "length",
  "charset",
  "requiredMask",
  "kdf",
  "appVersion",
];

function parseException(text: string): {
  saltB64: string;
  siteId: string;
  accountId: string;
  revision: number;
  length: number;
  charset: string;
  requiredMask: number;
  kdf: { m_kib: number; t: number; p: number } | null;
} {
  if (new TextEncoder().encode(text).length > 16 * 1024) {
    throw new OnePassError("INVALID_INPUT", "例外 JSON 超过 16 KiB 上限");
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new OnePassError("INVALID_INPUT", "例外 JSON 不是合法 JSON");
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new OnePassError("INVALID_INPUT", "例外 JSON 必须是对象");
  const record = doc as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => !EXCEPTION_KEYS.includes(key));
  if (unknown.length > 0) throw new OnePassError("INVALID_METADATA", `未知字段：${unknown.join(", ")}`);
  if (record.protocol !== PROTOCOL_ID) throw new OnePassError("UNSUPPORTED_PROTOCOL", `不支持的协议：${String(record.protocol)}`);
  if (typeof record.profileSalt !== "string") throw new OnePassError("INVALID_METADATA", "profileSalt 必须是字符串");
  if (b64urlDecodeStrict(record.profileSalt).length !== 16) throw new OnePassError("INVALID_METADATA", "profileSalt 必须是 16 字节");
  if (typeof record.siteId !== "string" || record.siteId === "") throw new OnePassError("INVALID_METADATA", "siteId 必须是非空字符串");
  if (typeof record.accountId !== "string") throw new OnePassError("INVALID_METADATA", "accountId 必须是字符串");
  const revision = record.revision as number;
  if (!Number.isInteger(revision) || revision < 0 || revision > 0xffffffff) {
    throw new OnePassError("INVALID_METADATA", "revision 必须是 0–4294967295 的整数");
  }
  const length = record.length as number;
  const requiredMask = record.requiredMask as number;
  if (typeof record.charset !== "string") throw new OnePassError("INVALID_METADATA", "charset 必须是字符串");
  validateCharset(record.charset);
  validatePolicy(record.charset, length, requiredMask);
  let kdf: { m_kib: number; t: number; p: number } | null = null;
  if (record.kdf !== undefined) {
    const raw = record.kdf as Record<string, unknown>;
    if (!raw || typeof raw !== "object") throw new OnePassError("INVALID_METADATA", "kdf 必须是对象");
    for (const key of Object.keys(raw)) if (!["m_kib", "t", "p"].includes(key)) throw new OnePassError("INVALID_METADATA", `kdf 未知字段：${key}`);
    const m_kib = raw.m_kib as number;
    const t = raw.t as number;
    const p = raw.p as number;
    if (!Number.isInteger(m_kib) || !Number.isInteger(t) || !Number.isInteger(p) || m_kib < 8192 || t < 1 || p < 1) {
      throw new OnePassError("INVALID_METADATA", "kdf 参数非法");
    }
    kdf = { m_kib, t, p };
  }
  return {
    saltB64: record.profileSalt,
    siteId: record.siteId,
    accountId: record.accountId,
    revision,
    length,
    charset: record.charset,
    requiredMask,
    kdf,
  };
}

async function generateException(): Promise<void> {
  exceptionBusy.value = true;
  error.value = "";
  notice.value = "";
  let derived = false;
  try {
    const parsed = parseException(exceptionText.value);
    if (!master.value) throw new OnePassError("INVALID_INPUT", "请输入主密码");
    const fallback = profile.value?.kdf ?? { m_kib: 65536, t: 3, p: 1 };
    const kdf = parsed.kdf ?? fallback;
    if (profile.value && parsed.saltB64 !== profile.value.saltB64) {
      const ok = window.confirm(
        `该例外使用的 Salt 与当前 Profile 不同。请确认它来自正确的备份，并使用与该备份匹配的主密码。\n\n继续生成？`,
      );
      if (!ok) {
        notice.value = "已取消：Salt 不同，未生成。";
        return;
      }
    }
    const result = await derivePassword(
      {
        masterPassword: master.value,
        profileSalt: parsed.saltB64,
        siteId: parsed.siteId,
        accountId: parsed.accountId,
        revision: parsed.revision,
        length: parsed.length,
        charset: parsed.charset,
        requiredMask: parsed.requiredMask,
      },
      kdf,
    );
    state.generated = {
      ...result,
      profileId: "exception",
      profileName: "例外（临时）",
      siteId: parsed.siteId,
      accountId: parsed.accountId,
      generatedAt: Date.now(),
    };
    derived = true;
    startCountdown();
  } catch (cause) {
    error.value = cause instanceof OnePassError || cause instanceof DeriveError ? `${cause.code}：${cause.message}` : (cause as Error).message;
  } finally {
    exceptionBusy.value = false;
    disposeWorker();
    if (derived) master.value = "";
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
          autocomplete="new-password"
          autocapitalize="off"
          autocorrect="off"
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

      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="notice" class="hint" role="status">{{ notice }}</p>

      <details class="exception">
        <summary>例外参数（临时表单，不修改全局 Profile）</summary>
        <p class="hint">
          粘贴自包含的例外 JSON（protocol / profileSalt / siteId / accountId / revision / length / charset / requiredMask，可选 kdf）。
          该操作只替换本次临时表单，不保存、不改变默认 Profile。
        </p>
        <textarea
          v-model="exceptionText"
          rows="8"
          spellcheck="false"
          autocapitalize="off"
          autocorrect="off"
          placeholder='{"protocol":"onepass-modern-v1","profileSalt":"…","siteId":"example.com","accountId":"","revision":1,"length":16,"charset":"…","requiredMask":15}'
        ></textarea>
        <div class="row">
          <button class="ghost" type="button" :disabled="exceptionBusy || state.busy" @click="generateException">
            {{ exceptionBusy ? "派生中…" : "解析并生成" }}
          </button>
          <span class="hint">不同的 Salt 会先要求确认；主密码必须与产生该备份时一致。</span>
        </div>
      </details>

      <div v-if="state.generated" class="pw-box">
        <div class="pw-value" data-testid="generated-password" :data-password="state.generated.password">
          {{ showPassword ? state.generated.password : "•".repeat(state.generated.password.length) }}
        </div>
        <button class="ghost" type="button" @click="showPassword = !showPassword">{{ showPassword ? "隐藏" : "显示" }}</button>
        <button class="ghost" type="button" @click="copyPassword">{{ copied ? "已复制" : "复制" }}</button>
        <button class="ghost" type="button" @click="clearGenerated(); stopCountdown(); showPassword = false">清除</button>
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
