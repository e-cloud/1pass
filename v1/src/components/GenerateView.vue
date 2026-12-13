<script setup lang="ts">
/**
 * 生成页（Stage 3 §四：生命周期约束在本组件内集中实现）。
 *
 * 关键规则：
 *   - 只用唯一的活动配置，没有 Profile 下拉、没有后端选择、没有 KDF 预设；
 *   - 生成成功、失败、取消、参数变化、配置切换时都会终止 Worker、清空主密码、
 *     让旧结果失效；并用自增的本地纪元丢弃迟到结果（Worker 侧的 generation 再兜一层）；
 *   - 例外元数据必须自包含（见 lib/exception.mjs），绝不用当前配置补齐影响密码的字段。
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { activeProfile, clearGenerated, setNotice, state } from "../lib/state";
import { derivePassword, cancelDerivations, terminateWorker } from "../lib/argon2";
import { clearMasterPassword, getMasterPassword, hasMasterPassword, setMasterPassword } from "../lib/session";
import { parseExceptionMetadata, EXCEPTION_MAX_BYTES } from "../lib/exception.mjs";
import { b64urlDecodeStrict } from "../crypto/protocol.mjs";
import { fixedKdfLabel } from "../lib/profile";

const profile = computed(() => activeProfile());
const master = ref("");
const remember = computed({
  get: () => state.store.preferences.rememberMasterInSession,
  set: (value: boolean) => {
    state.store.preferences.rememberMasterInSession = value;
  },
});
const accountIndex = ref(0);
const busy = ref(false);
const error = ref("");
const revealed = ref(false);
const remaining = ref(0);
const exceptionText = ref("");
const exceptionError = ref("");
const exceptionInfo = ref("");
const generatedFrom = ref<"profile" | "exception">("profile");

/** 本地纪元：任何失效操作都会自增，用来丢弃迟到结果。 */
let epoch = 0;
let countdown: ReturnType<typeof setInterval> | null = null;

const accounts = computed(() => profile.value?.accounts ?? []);
const accountId = computed(() => accounts.value[accountIndex.value]?.accountId ?? "");
const masked = computed(() => (state.generated ? "•".repeat(state.generated.password.length) : ""));

watch(
  () => profile.value?.id,
  () => {
    accountIndex.value = 0;
    invalidate("配置已切换，已终止 Worker 并清空主密码与旧结果");
  },
);

watch(accountIndex, () => {
  invalidate("账号参数已变化，已终止 Worker 并清空主密码与旧结果");
});

watch(remember, (value) => {
  if (!value) {
    clearMasterPassword();
  } else if (master.value) {
    setMasterPassword(master.value, true);
  }
});

watch(master, (value) => {
  // 会话内“记住主密码”只同步到内存/sessionStorage。
  if (!remember.value) return;
  if (value) setMasterPassword(value, true);
  else clearMasterPassword();
});

/**
 * 用户改动主密码：旧结果立即失效（参数变化）。
 *
 * 注意与 invalidate() 的区别：这里不清空输入框本身——用户正在键入，
 * 清空会吞掉刚输入的字符；但必须终止在途 Worker 并让迟到结果作废。
 */
function onMasterInput(): void {
  if (!state.generated && !busy.value) return;
  epoch += 1;
  terminateWorker("INVALIDATED", "主密码变化，旧结果失效");
  clearGenerated();
  stopCountdown();
  revealed.value = false;
  busy.value = false;
}

function stopCountdown(): void {
  if (countdown) {
    clearInterval(countdown);
    countdown = null;
  }
  remaining.value = 0;
}

function startCountdown(seconds: number): void {
  stopCountdown();
  remaining.value = seconds;
  countdown = setInterval(() => {
    remaining.value -= 1;
    if (remaining.value <= 0) {
      stopCountdown();
      clearGenerated();
      setNotice("生成结果已按时间自动清除。");
    }
  }, 1000);
}

/** 终止 Worker + 清空主密码 + 旧结果失效（§四 的统一入口）。 */
function invalidate(reason: string): void {
  epoch += 1;
  terminateWorker("INVALIDATED", reason);
  clearMasterPassword();
  master.value = "";
  clearGenerated();
  stopCountdown();
  revealed.value = false;
}

function copyToClipboard(text: string): void {
  const clipboard = navigator.clipboard;
  if (!clipboard?.writeText) {
    error.value = "当前环境不支持剪贴板写入，请手动复制。";
    return;
  }
  void clipboard.writeText(text).catch((err: Error) => {
    error.value = `复制失败：${err.message}`;
  });
}

function generatedClear(): void {
  epoch += 1;
  clearGenerated();
  stopCountdown();
  revealed.value = false;
  terminateWorker("CLEARED", "结果已清除，已终止 Worker");
}

interface DeriveParams {
  saltB64: string;
  siteId: string;
  accountId: string;
  revision: number;
  length: number;
  charset: string;
  mask: number;
  profileId: string;
  profileName: string;
}

async function runDerive(params: DeriveParams, source: "profile" | "exception"): Promise<void> {
  error.value = "";
  setNotice(null);
  if (!master.value) {
    error.value = "请先输入主密码";
    return;
  }
  if (master.value.length < 8) {
    error.value = "主密码过短：请至少输入 8 个字符";
    return;
  }
  try {
    b64urlDecodeStrict(params.saltB64);
  } catch {
    error.value = "profileSalt 不是合法的 base64url";
    return;
  }
  const requestEpoch = ++epoch;
  busy.value = true;
  stopCountdown();
  clearGenerated();
  try {
    const result = await derivePassword({
      masterPassword: master.value,
      profileSalt: params.saltB64,
      siteId: params.siteId,
      accountId: params.accountId,
      revision: params.revision,
      length: params.length,
      charset: params.charset,
      requiredMask: params.mask,
    });
    // 迟到消息：期间发生过失效/取消，直接丢弃。
    if (requestEpoch !== epoch) return;
    state.generated = {
      password: result.password,
      attempts: result.attempts,
      bytesConsumed: result.bytesConsumed,
      elapsedMs: result.elapsedMs,
      profileId: params.profileId,
      profileName: params.profileName,
      siteId: params.siteId,
      accountId: params.accountId,
      generatedAt: new Date().toISOString(),
    };
    generatedFrom.value = source;
    revealed.value = false;
    startCountdown(120);
  } catch (err) {
    if (requestEpoch !== epoch) return;
    error.value = (err as Error).message;
  } finally {
    // 已被取消/失效/新请求取代时，清理责任在取代方（invalidate/cancel/下一次 runDerive），
    // 这里再清一次会把用户正在输入的主密码吞掉，也可能误杀新的 Worker。
    if (requestEpoch === epoch) {
      busy.value = false;
      // §四：无论成功或失败都终止 Worker，并清空主密码。
      terminateWorker("SETTLED", "派生结束，已终止 Worker");
      master.value = "";
      clearMasterPassword();
    }
  }
}

async function generate(): Promise<void> {
  const current = profile.value;
  if (!current) {
    error.value = "当前没有活动配置，请先创建或导入新配置";
    return;
  }
  await runDerive(
    {
      saltB64: current.saltB64,
      siteId: current.siteId,
      accountId: accountId.value,
      revision: current.revision,
      length: current.length,
      charset: current.charset,
      mask: current.mask,
      profileId: current.id,
      profileName: current.name,
    },
    "profile",
  );
}

function cancel(): void {
  epoch += 1;
  const killed = cancelDerivations();
  clearMasterPassword();
  master.value = "";
  clearGenerated();
  revealed.value = false;
  busy.value = false;
  error.value = "";
  setNotice(`已取消生成（终止 Worker：${killed} 个）。`);
}

async function generateFromException(): Promise<void> {
  exceptionError.value = "";
  exceptionInfo.value = "";
  if (exceptionText.value.length > EXCEPTION_MAX_BYTES) {
    exceptionError.value = `例外元数据超过 ${EXCEPTION_MAX_BYTES} 字节上限`;
    return;
  }
  let parsed: ReturnType<typeof parseExceptionMetadata>;
  try {
    parsed = parseExceptionMetadata(exceptionText.value);
  } catch (err) {
    exceptionError.value = (err as Error).message;
    return;
  }
  const current = profile.value;
  const sameSalt = current ? parsed.metadata.profileSalt === current.saltB64 : false;
  if (!sameSalt) {
    const ok = window.confirm(
      "例外元数据的 profileSalt 与当前配置不同：这意味着它是另一套派生参数。是否继续用元数据自身的参数生成？",
    );
    if (!ok) return;
  }
  exceptionInfo.value = `例外元数据自包含：siteId=${parsed.metadata.siteId}，长度=${parsed.metadata.length}，mask=${parsed.metadata.requiredMask}，KDF 固定。`;
  await runDerive(
    {
      saltB64: parsed.metadata.profileSalt,
      siteId: parsed.metadata.siteId,
      accountId: parsed.metadata.accountId,
      revision: parsed.metadata.revision,
      length: parsed.metadata.length,
      charset: parsed.metadata.charset,
      mask: parsed.metadata.requiredMask,
      profileId: current?.id ?? "exception",
      profileName: `例外：${parsed.metadata.siteId}`,
    },
    "exception",
  );
}

onBeforeUnmount(() => {
  epoch += 1;
  terminateWorker("UNMOUNT", "页面已离开");
  stopCountdown();
  clearMasterPassword();
});

// 会话内记住主密码时，回填输入框（仅内存/sessionStorage，不落 localStorage）。
if (hasMasterPassword()) {
  const cached = getMasterPassword();
  if (cached) master.value = cached;
}
</script>

<template>
  <section class="panel" data-testid="generate-panel">
    <h2>生成密码</h2>
    <p v-if="!profile" class="warn" data-testid="generate-no-profile">
      当前没有活动配置，请到“配置”页创建或导入新配置。
    </p>

    <label class="field">
      <span>主密码（只在本机内存中使用，不上传、不落盘）</span>
      <input
        v-model="master"
        class="secret-input"
        type="password"
        autocomplete="current-password"
        data-testid="master-input"
        placeholder="输入主密码"
        @input="onMasterInput"
      />
    </label>

    <label class="field">
      <span>当前配置（唯一活动配置，不可在此切换）</span>
      <div data-testid="current-profile-label">
        {{ profile ? `${profile.name} · ${profile.siteId} · 长度 ${profile.length}` : "（无）" }}
      </div>
    </label>

    <label class="field">
      <span>账号</span>
      <select v-model.number="accountIndex" data-testid="account-select" :disabled="accounts.length === 0">
        <option v-for="(account, index) in accounts" :key="index" :value="index">
          {{ account.accountId || "（空账号）" }}
        </option>
      </select>
    </label>

    <p class="hint" data-testid="kdf-info">KDF：{{ fixedKdfLabel() }}；没有后端或参数选择项。</p>

    <div class="row">
      <button class="primary" type="button" :disabled="busy || !profile" data-testid="generate-button" @click="generate">
        生成
      </button>
      <button class="ghost" type="button" :disabled="!busy" data-testid="cancel-button" @click="cancel">取消</button>
      <label style="display: inline-flex; gap: 6px; align-items: center">
        <input v-model="remember" type="checkbox" data-testid="remember-master" />
        本标签页记住主密码（仅内存/会话）
      </label>
    </div>

    <p v-if="error" class="error" data-testid="derive-error">{{ error }}</p>

    <div v-if="state.generated" class="pw-box">
      <div
        class="pw-value"
        data-testid="generated-password"
        :data-password="state.generated.password"
        :data-source="generatedFrom"
      >
        {{ revealed ? state.generated.password : masked }}
      </div>
      <button class="ghost" type="button" data-testid="toggle-visibility" @click="revealed = !revealed">
        {{ revealed ? "隐藏" : "显示" }}
      </button>
      <button class="ghost" type="button" data-testid="copy-password" @click="copyToClipboard(state.generated.password)">
        复制
      </button>
      <button class="ghost" type="button" data-testid="clear-password" @click="generatedClear">清除</button>
    </div>

    <p v-if="state.generated" class="hint" data-testid="generated-meta">
      配置：{{ state.generated.profileName }} · Site ID：{{ state.generated.siteId }} · 账号：{{ state.generated.accountId || "（空）" }}
      · 长度 {{ state.generated.password.length }} · {{ (state.generated.elapsedMs / 1000).toFixed(2) }}s
      <span v-if="remaining > 0">· {{ remaining }} 秒后自动清除</span>
    </p>

    <details class="exception" data-testid="exception">
      <summary>例外 / 迁移：粘贴自包含元数据直出</summary>
      <p class="hint">
        元数据必须自带 profileSalt、siteId、accountId、revision、length、charset、requiredMask；
        若携带 kdf，必须等于固定参数，否则拒绝。不会用当前配置补齐任何字段。
      </p>
      <textarea v-model="exceptionText" data-testid="exception-json" placeholder='{"protocol":"onepass-modern-v1", ...}'></textarea>
      <div class="row">
        <button class="ghost" type="button" :disabled="busy" data-testid="exception-generate" @click="generateFromException">
          解析并生成
        </button>
      </div>
      <p v-if="exceptionError" class="error" data-testid="exception-error">{{ exceptionError }}</p>
      <p v-if="exceptionInfo" class="ok" data-testid="exception-info">{{ exceptionInfo }}</p>
    </details>
  </section>
</template>
