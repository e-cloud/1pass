<script setup lang="ts">
/**
 * 生成页（Stage 4.1 T03 重构，保留 Stage 4 已验收的密码生命周期）。
 *
 * 结构：当前配置 → 生成密码 → 安全说明。主流程只放网站、账号、主密码、修订号与生成按钮；
 * 规则编辑、Site ID 手动覆盖、例外元数据等低频能力折叠在“更多设置”里，不占据默认视野。
 *
 * 安全边界不变：一次性 Worker、迟到消息丢弃、成功/失败/取消后终止；主密码只在本页内存中，
 * 结果默认遮蔽、120 秒自动清除，任何影响输出的参数变化都会让旧结果立即消失。
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import {
  activeProfile,
  clearGenerated,
  downloadText,
  resolveMigration,
  setNotice,
  setProfile,
  setView,
  state,
} from "../lib/state";
import { buildGlobalProfile, fixedKdfLabel, APP_VERSION } from "../lib/profile";
import { derivePassword, cancelDerivations, terminateWorker } from "../lib/argon2";
import { parseExceptionMetadata } from "../lib/exception.mjs";
import { b64urlDecodeStrict, PRESETS, OnePassError } from "../crypto/protocol.mjs";
import { policySummary as describePolicy } from "../lib/policy.mjs";
import { suggest, describeSuggestion } from "../lib/domain";
import { validateEditor } from "../lib/policy.mjs";
import PolicyEditor from "./PolicyEditor.vue";
import Icon from "./Icon.vue";

const profile = computed(() => activeProfile());
const master = ref("");
const masterVisible = ref(false);
const busy = ref(false);
const error = ref("");
const revealed = ref(false);
const remaining = ref(0);
const policyOpen = ref(false);
const copyFeedback = ref("");
const exceptionText = ref("");
const exceptionError = ref("");
const exceptionActive = ref(false);
/** 例外模式下的完整自包含参数（含 Salt 覆盖），退出时清空。 */
const exceptionMeta = ref<ReturnType<typeof parseExceptionMetadata>["metadata"] | null>(null);
const siteMode = ref<"auto" | "manual">("auto");
const manualSiteId = ref("");
const countdownMs = 120_000;

const form = reactive({
  siteInput: "",
  accountId: "",
  revision: 0,
  length: 16,
  charset: PRESETS.common72 as string,
  requiredMask: 15,
});

const defaults = computed(() => profile.value?.defaults ?? null);

watch(
  () => profile.value?.id,
  () => {
    resetFormToDefaults();
  },
  { immediate: true },
);

/** 参数快照：任何会影响密码输出的输入变化都让旧结果失效。 */
const effective = computed(() => {
  if (exceptionActive.value && exceptionMeta.value) {
    const meta = exceptionMeta.value;
    return {
      saltB64: meta.profileSalt,
      siteId: meta.siteId,
      accountId: meta.accountId,
      revision: meta.revision,
      length: meta.length,
      charset: meta.charset,
      requiredMask: meta.requiredMask,
      source: "exception" as const,
    };
  }
  const suggestion = suggest(form.siteInput);
  const siteId = siteMode.value === "manual" ? manualSiteId.value.trim() : suggestion.ok ? suggestion.siteId ?? "" : "";
  return {
    saltB64: profile.value?.saltB64 ?? "",
    siteId,
    accountId: form.accountId,
    revision: form.revision,
    length: form.length,
    charset: form.charset,
    requiredMask: form.requiredMask,
    source: "default" as const,
  };
});

const suggestion = computed(() => suggest(form.siteInput));
const suggestionText = computed(() => {
  if (siteMode.value === "manual") return "手动指定 Site ID";
  if (!form.siteInput.trim()) return "支持 example.com 或 https://login.example.com/path，只取注册域";
  return describeSuggestion(suggestion.value);
});

const policyErrors = computed(() =>
  exceptionActive.value
    ? []
    : (validateEditor({ length: form.length, charset: form.charset, mask: form.requiredMask }) as string[]),
);
const policyValue = computed(() => ({ length: form.length, charset: form.charset, requiredMask: form.requiredMask }));

function applyPolicyValue(next: { length: number; charset: string; requiredMask: number }): void {
  form.length = next.length;
  form.charset = next.charset;
  form.requiredMask = next.requiredMask;
}

const policySummary = computed(() => {
  if (exceptionActive.value && exceptionMeta.value) {
    const meta = exceptionMeta.value;
    return `例外参数：${describePolicy({ length: meta.length, charset: meta.charset, mask: meta.requiredMask })}`;
  }
  return describePolicy({ length: form.length, charset: form.charset, mask: form.requiredMask });
});
const canGenerate = computed(() => {
  if (state.store.migration.pending) return false;
  if (!profile.value && !exceptionActive.value) return false;
  if (!effective.value.saltB64) return false;
  if (!effective.value.siteId) return false;
  if (policyErrors.value.length > 0) return false;
  return true;
});
const masked = computed(() => (state.generated ? "•".repeat(state.generated.password.length) : ""));
const resultSource = computed(() => (state.generated?.source === "exception" ? "例外元数据" : "全局配置"));

let epoch = 0;
let countdown: ReturnType<typeof setInterval> | null = null;

function resetFormToDefaults(): void {
  const base = defaults.value ?? { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 };
  form.length = base.length;
  form.charset = base.charset;
  form.requiredMask = base.requiredMask;
  policyOpen.value = false;
  exceptionActive.value = false;
  exceptionMeta.value = null;
  exceptionText.value = "";
  exceptionError.value = "";
  invalidate("已切换到新的全局配置");
}

function stopCountdown(): void {
  if (countdown) {
    clearInterval(countdown);
    countdown = null;
  }
  remaining.value = 0;
}

function startCountdown(): void {
  stopCountdown();
  remaining.value = countdownMs / 1000;
  countdown = setInterval(() => {
    remaining.value -= 1;
    if (remaining.value <= 0) {
      stopCountdown();
      clearGenerated();
      setNotice("生成结果已按时间自动清除。");
    }
  }, 1000);
}

/** 终止 Worker + 清空主密码 + 旧结果失效；不清空用户正在编辑的其它输入。 */
function invalidate(reason: string): void {
  epoch += 1;
  terminateWorker("INVALIDATED", reason);
  master.value = "";
  clearGenerated();
  stopCountdown();
  revealed.value = false;
}

/** 只是参数变了：终止在途、旧结果失效，但保留已输入的主密码。 */
function invalidateResultOnly(): void {
  if (!state.generated && !busy.value) return;
  epoch += 1;
  terminateWorker("INVALIDATED", "参数已变化");
  clearGenerated();
  stopCountdown();
  revealed.value = false;
  busy.value = false;
}

watch(
  () => [
    effective.value.saltB64,
    effective.value.siteId,
    effective.value.accountId,
    effective.value.revision,
    effective.value.length,
    effective.value.charset,
    effective.value.requiredMask,
  ].join("\u0000"),
  () => {
    copyFeedback.value = "";
    invalidateResultOnly();
  },
);

function onMasterInput(): void {
  copyFeedback.value = "";
  invalidateResultOnly();
}

/** 主密码在例外模式下不属于主表单；回车只在普通模式下触发生成。 */
function onMasterEnter(): void {
  if (!exceptionActive.value && canGenerate.value && !busy.value) void runDerive();
}

function copyToClipboard(text: string, successText = "已复制到剪贴板"): void {
  if (!navigator.clipboard?.writeText) {
    error.value = "当前环境不支持剪贴板写入，请手动复制。";
    return;
  }
  void navigator.clipboard
    .writeText(text)
    .then(() => {
      copyFeedback.value = successText;
    })
    .catch((err: Error) => {
      error.value = `复制失败：${err.message}`;
    });
}

function copyFingerprint(): void {
  if (!profile.value?.fingerprint) return;
  copyToClipboard(profile.value.fingerprint, "指纹已复制");
}

async function runDerive(): Promise<void> {
  error.value = "";
  setNotice(null);
  if (!canGenerate.value) {
    error.value = policyErrors.value[0] ?? "缺少全局配置或 Site ID";
    return;
  }
  if (!master.value) {
    error.value = "请先输入主密码";
    return;
  }
  if (master.value.length < 8) {
    error.value = "主密码过短：请至少输入 8 个字符";
    return;
  }
  const params = effective.value;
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
      requiredMask: params.requiredMask,
    });
    if (requestEpoch !== epoch) return;
    state.generated = {
      password: result.password,
      attempts: result.attempts,
      bytesConsumed: result.bytesConsumed,
      elapsedMs: result.elapsedMs,
      siteId: params.siteId,
      accountId: params.accountId,
      revision: params.revision,
      source: params.source,
      generatedAt: new Date().toISOString(),
    };
    revealed.value = false;
    startCountdown();
  } catch (err) {
    if (requestEpoch !== epoch) return;
    const message = err instanceof OnePassError ? err.message : (err as Error).message;
    error.value = message;
  } finally {
    if (requestEpoch === epoch) {
      busy.value = false;
      terminateWorker("SETTLED", "派生结束，已终止 Worker");
      master.value = "";
    }
  }
}

function cancel(): void {
  epoch += 1;
  const killed = cancelDerivations();
  master.value = "";
  clearGenerated();
  revealed.value = false;
  busy.value = false;
  error.value = "";
  setNotice(`已取消生成（终止 Worker：${killed} 个）。`);
}

function clearResult(): void {
  epoch += 1;
  clearGenerated();
  stopCountdown();
  revealed.value = false;
  terminateWorker("CLEARED", "结果已清除");
}

function adjustRevision(delta: number): void {
  const next = Math.trunc(form.revision) + delta;
  form.revision = Math.min(0x7fffffff, Math.max(0, next));
}

function onRevisionInput(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value);
  form.revision = Number.isFinite(value) ? Math.min(0x7fffffff, Math.max(0, Math.trunc(value))) : 0;
}

function resetPolicy(): void {
  const base = defaults.value;
  if (!base) return;
  form.length = base.length;
  form.charset = base.charset;
  form.requiredMask = base.requiredMask;
  setNotice("已恢复全局默认密码规则（仅作用于本次生成）。");
}

function toggleSiteMode(mode: "auto" | "manual"): void {
  siteMode.value = mode;
  if (mode === "auto") manualSiteId.value = "";
}

function openException(): void {
  exceptionActive.value = true;
  exceptionMeta.value = null;
  exceptionText.value = "";
  exceptionError.value = "";
  invalidateResultOnly();
}

function closeException(): void {
  exceptionActive.value = false;
  exceptionMeta.value = null;
  exceptionText.value = "";
  exceptionError.value = "";
  invalidateResultOnly();
  setNotice("已退出例外模式：Salt 覆盖已清除，恢复使用全局配置。");
}

async function parseAndGenerate(): Promise<void> {
  exceptionError.value = "";
  try {
    const parsed = parseExceptionMetadata(exceptionText.value);
    exceptionMeta.value = parsed.metadata;
    exceptionActive.value = true;
    setNotice(parsed.notes.length > 0 ? parsed.notes.join(" ") : "例外元数据校验通过，将使用其自包含参数生成。");
    // 先让 effective 的 watcher 完成旧结果失效（换 Salt/Site 时会触发），再启动新派生，
    // 否则刚创建的 Worker 会被“参数已变化”的失效逻辑立即终止。
    await nextTick();
    void runDerive();
  } catch (err) {
    exceptionMeta.value = null;
    exceptionError.value = (err as Error).message;
  }
}

/** 导出当前完整有效参数（默认模式=全局 Salt+当前表单；例外模式=例外参数）。 */
function exportException(): void {
  const params = effective.value;
  if (!params.saltB64 || !params.siteId) {
    error.value = "当前没有可导出的有效参数（缺少 Salt 或 Site ID）";
    return;
  }
  const doc = {
    protocol: "onepass-modern-v1",
    profileSalt: params.saltB64,
    siteId: params.siteId,
    accountId: params.accountId,
    revision: params.revision,
    length: params.length,
    charset: params.charset,
    requiredMask: params.requiredMask,
    appVersion: APP_VERSION,
  };
  downloadText(`onepass-exception-${params.siteId.replace(/[^a-z0-9.-]+/gi, "_") || "site"}.json`, JSON.stringify(doc, null, 2));
  setNotice("已导出例外元数据；请保存在外部（如密码管理器条目附件），丢失后只能凭完整输入重建。");
}

async function chooseMigration(useCandidate: boolean): Promise<void> {
  try {
    await resolveMigration(useCandidate);
    setNotice(useCandidate ? "已用候选旧配置建立全局配置。" : "已从空配置开始；旧数据保留在设置页。");
  } catch (err) {
    error.value = (err as Error).message;
  }
}

async function createFirstProfile(): Promise<void> {
  try {
    const profile = await buildGlobalProfile({
      name: "全局配置",
      defaults: { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 },
    });
    setProfile(profile);
    setNotice("已创建全局配置（Salt 为本地随机生成并保存）；下一步输入主密码即可生成。");
  } catch (err) {
    error.value = (err as Error).message;
  }
}

onBeforeUnmount(() => {
  epoch += 1;
  terminateWorker("UNMOUNT", "页面已离开");
  stopCountdown();
  master.value = "";
});
</script>

<template>
  <div class="stack" data-testid="generate-panel">
    <!-- 迁移待确认：必须由用户显式选择，不静默转换 -->
    <section v-if="state.store.migration.pending" class="card border-warn/30" data-testid="migration-panel">
      <h2 class="card-title text-warn"><Icon name="alert" />检测到多份可用的旧版配置</h2>
      <p class="help">需要你先做一次选择；原始旧数据全部保留，不会被删除或覆盖。</p>
      <ul class="mt-2 flex flex-col gap-1 text-[13px] text-muted">
        <li v-for="note in state.store.migration.notes" :key="note" class="flex gap-1.5"><span>·</span>{{ note }}</li>
      </ul>
      <div class="row mt-4">
        <button type="button" class="btn-primary" data-testid="migration-use-candidate" @click="chooseMigration(true)">
          用候选旧配置的 Salt 与默认规则
        </button>
        <button type="button" class="btn-ghost" data-testid="migration-start-empty" @click="chooseMigration(false)">
          从空配置开始
        </button>
      </div>
      <p class="help">旧配置原文在“设置 → 历史数据”可逐条下载。</p>
    </section>

    <!-- 没有全局配置：只保留一个主操作，例外恢复降级为次要链接 -->
    <section v-else-if="!profile && !exceptionActive" class="card" data-testid="no-profile">
      <span class="grid h-10 w-10 place-items-center rounded-full bg-primary-soft text-primary">
        <Icon name="shield" :size="22" />
      </span>
      <h2 class="mt-3 text-[17px] font-semibold">先建立一份全局配置</h2>
      <p class="mt-1 text-[13.5px] leading-relaxed text-muted">
        全局配置只包含一份随机 Salt 与默认规则，不包含主密码。建好后输入主密码即可生成；
        网站在每次生成时临时填写，不需要为每个站点建档。
      </p>
      <div class="row mt-4">
        <button type="button" class="btn-primary" data-testid="create-profile" @click="createFirstProfile">
          <Icon name="plus" :size="17" /> 创建全局配置
        </button>
        <button type="button" class="btn-quiet" data-testid="exception" @click="openException">
          已有例外元数据？用它恢复
        </button>
      </div>
    </section>

    <template v-else>
      <!-- 当前配置 -->
      <section class="card" data-testid="profile-card">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-2.5">
            <span class="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary-soft text-primary">
              <Icon name="shield" :size="18" />
            </span>
            <div class="min-w-0">
              <p class="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
                {{ profile?.name ?? "例外模式" }}
                <span v-if="exceptionActive" class="badge badge-warn" data-testid="exception-badge">Salt 覆盖</span>
              </p>
              <p class="mt-0.5 text-[12px] text-muted">全局配置 · {{ fixedKdfLabel() }}</p>
            </div>
          </div>
          <div class="flex items-center gap-1">
            <button type="button" class="btn-quiet" data-testid="copy-fingerprint" @click="copyFingerprint">
              <Icon name="copy" :size="15" /> 复制指纹
            </button>
            <button type="button" class="btn-quiet" data-testid="open-settings" @click="setView('settings')">
              <Icon name="settings" :size="15" /> 设置
            </button>
          </div>
        </div>
        <dl class="kv mt-3">
          <div class="kv-row">
            <dt class="kv-k">配置指纹</dt>
            <dd class="kv-v mono" data-testid="profile-fingerprint">{{ profile?.fingerprint ?? "-" }}</dd>
          </div>
          <div class="kv-row">
            <dt class="kv-k">KDF</dt>
            <dd class="kv-v" data-testid="kdf-info">{{ fixedKdfLabel() }}</dd>
          </div>
        </dl>
        <p class="sr-only" data-testid="profile-status">
          当前配置：{{ profile?.name ?? "（例外模式）" }} · 指纹 {{ profile?.fingerprint ?? "-" }} · {{ fixedKdfLabel() }}
        </p>
      </section>

      <!-- 生成密码 -->
      <section class="card">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 class="card-title"><Icon name="key" />生成密码</h2>
            <p class="mt-1 text-[13px] text-muted">默认 16 位；网站、账号与修订号只影响本次结果，不写回配置。</p>
          </div>
          <span class="badge">本地计算</span>
        </div>

        <!-- 例外模式 -->
        <div v-if="exceptionActive" class="mt-4 flex flex-col gap-3" data-testid="exception-panel">
          <div class="notice-warn text-[12.5px]">
            例外元数据是自包含的：Salt、Site ID、账号、修订号与密码规则都来自元数据本身，不会与全局配置混合。
          </div>
          <label class="field">
            <span class="label"><Icon name="lock" :size="16" /> 主密码</span>
            <span class="relative block">
              <input
                v-model="master"
                class="input pr-12"
                :type="masterVisible ? 'text' : 'password'"
                autocomplete="off"
                spellcheck="false"
                data-testid="master-input"
                @input="onMasterInput"
              />
              <button
                type="button"
                class="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-lg p-2 text-muted transition-colors hover:bg-primary-soft hover:text-primary"
                :aria-label="masterVisible ? '隐藏主密码' : '显示主密码'"
                data-testid="master-visibility"
                @click="masterVisible = !masterVisible"
              >
                <Icon :name="masterVisible ? 'eye-off' : 'eye'" :size="17" />
              </button>
            </span>
            <span class="help">只在本页内存中使用；生成结束、取消或离开页面后立即清空，不写入任何存储。</span>
          </label>
          <label class="field">
            <span class="label">例外元数据 JSON</span>
            <textarea
              v-model="exceptionText"
              class="textarea-mono"
              rows="6"
              spellcheck="false"
              placeholder='{"protocol":"onepass-modern-v1","profileSalt":"…","siteId":"…","accountId":"","revision":0,"length":16,"charset":"…","requiredMask":15}'
              data-testid="exception-json"
            />
          </label>
          <p v-if="exceptionError" class="text-[13px] text-danger" data-testid="exception-error">{{ exceptionError }}</p>
          <div class="row">
            <button type="button" class="btn-primary" data-testid="exception-generate" @click="parseAndGenerate">
              校验并生成
            </button>
            <button type="button" class="btn-ghost" data-testid="exception-exit" @click="closeException">
              退出例外模式
            </button>
          </div>
        </div>

        <form v-else class="mt-4 flex flex-col gap-4" @submit.prevent="runDerive">
          <div class="grid-2">
            <label class="field">
              <span class="label"><Icon name="globe" :size="16" /> 网站地址</span>
              <input
                v-model="form.siteInput"
                class="input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="example.com 或 https://login.example.com/path"
                data-testid="site-input"
              />
              <span class="help" data-testid="site-suggestion">{{ suggestionText }}</span>
            </label>
            <label class="field">
              <span class="label"><Icon name="user" :size="16" /> 账号（可选）</span>
              <input
                v-model="form.accountId"
                class="input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="同一网站的不同登录名"
                data-testid="account-input"
              />
              <span class="help">不同账号得到不同密码，不需要新建配置。</span>
            </label>
          </div>

          <p class="help -mt-1" data-testid="site-id-display">
            实际参与计算：<code class="mono text-ink">{{ effective.siteId || "（空）" }}</code>
          </p>

          <label class="field">
            <span class="label"><Icon name="lock" :size="16" /> 主密码</span>
            <span class="relative block">
              <input
                v-model="master"
                class="input pr-12"
                :type="masterVisible ? 'text' : 'password'"
                autocomplete="off"
                spellcheck="false"
                data-testid="master-input"
                @input="onMasterInput"
                @keydown.enter.prevent="onMasterEnter"
              />
              <button
                type="button"
                class="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-lg p-2 text-muted transition-colors hover:bg-primary-soft hover:text-primary"
                :aria-label="masterVisible ? '隐藏主密码' : '显示主密码'"
                data-testid="master-visibility"
                @click="masterVisible = !masterVisible"
              >
                <Icon :name="masterVisible ? 'eye-off' : 'eye'" :size="17" />
              </button>
            </span>
            <span class="help">只在本页内存中使用；生成结束、取消或离开页面后立即清空，不写入任何存储。</span>
          </label>

          <div class="flex flex-wrap items-end justify-between gap-3">
            <div class="field">
              <span class="label">密码修订号（Revision）</span>
              <span class="inline-flex h-11 items-center rounded-control border border-line bg-card">
                <button
                  type="button"
                  class="grid h-10 w-10 place-items-center text-muted transition-colors hover:text-primary"
                  aria-label="修订号减一"
                  data-testid="revision-dec"
                  @click="adjustRevision(-1)"
                >
                  <Icon name="minus" :size="16" />
                </button>
                <input
                  :value="form.revision"
                  class="h-10 w-20 border-x border-line bg-transparent text-center font-mono text-[14px] tabular-nums focus:outline-none"
                  type="number"
                  min="0"
                  max="2147483647"
                  step="1"
                  inputmode="numeric"
                  data-testid="revision-input"
                  @input="onRevisionInput"
                />
                <button
                  type="button"
                  class="grid h-10 w-10 place-items-center text-muted transition-colors hover:text-primary"
                  aria-label="修订号加一"
                  data-testid="revision-inc"
                  @click="adjustRevision(1)"
                >
                  <Icon name="plus" :size="16" />
                </button>
              </span>
              <span class="help">用于轮换：改一个编号得到另一组密码，改回即可复现。</span>
            </div>
            <div class="flex items-center gap-1.5 text-[12.5px] text-muted">
              <Icon name="info" :size="15" />
              <span data-testid="policy-summary">{{ policySummary }}</span>
            </div>
          </div>

          <!-- 高级能力折叠：不占据主流程，但保留完整能力与测试入口 -->
          <div class="rounded-[14px] border border-line bg-[#f8fbfa]">
            <button
              type="button"
              class="flex w-full items-center justify-between gap-2 rounded-[14px] px-3.5 py-2.5 text-left text-[13px] font-medium text-muted transition-colors hover:text-primary"
              :aria-expanded="policyOpen"
              data-testid="policy-toggle"
              @click="policyOpen = !policyOpen"
            >
              <span class="inline-flex items-center gap-1.5"><Icon name="settings" :size="15" /> 更多设置</span>
              <Icon :name="policyOpen ? 'chevron-down' : 'chevron-right'" :size="16" />
            </button>
            <div v-if="policyOpen" class="flex flex-col gap-4 border-t border-line px-3.5 py-4">
              <p class="help -mt-1">这里的规则只对本次生效；默认规则请在“设置 → 默认规则”里修改。</p>
              <PolicyEditor
                :model-value="policyValue"
                :defaults="defaults ?? undefined"
                compact
                @update:model-value="applyPolicyValue"
                @reset="resetPolicy"
              />
              <div class="field">
                <span class="label">Site ID 识别方式</span>
                <div class="flex flex-wrap gap-4 text-[13px]">
                  <label class="inline-flex items-center gap-1.5">
                    <input
                      type="radio"
                      :checked="siteMode === 'auto'"
                      data-testid="site-mode-auto"
                      @change="toggleSiteMode('auto')"
                    />
                    自动识别（注册域）
                  </label>
                  <label class="inline-flex items-center gap-1.5">
                    <input
                      type="radio"
                      :checked="siteMode === 'manual'"
                      data-testid="site-mode-manual"
                      @change="toggleSiteMode('manual')"
                    />
                    手动指定
                  </label>
                </div>
                <input
                  v-if="siteMode === 'manual'"
                  v-model="manualSiteId"
                  class="input mt-2"
                  type="text"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="手动输入参与计算的 Site ID"
                  data-testid="site-id-manual"
                />
              </div>
            </div>
          </div>

          <!-- 例外元数据是恢复手段而不是主流程：保持可见但降级为轻量文字入口 -->
          <div class="flex flex-wrap gap-x-1 gap-y-1">
            <button type="button" class="btn-quiet" data-testid="export-exception" @click="exportException">
              <Icon name="download" :size="14" /> 导出当前参数
            </button>
            <button type="button" class="btn-quiet" data-testid="open-exception" @click="openException">
              <Icon name="upload" :size="14" /> 用例外元数据生成
            </button>
          </div>

          <div class="row">
            <button type="submit" class="btn-primary h-12 w-full sm:w-auto sm:px-6" :disabled="busy || !canGenerate" data-testid="generate-button">
              <Icon name="key" :size="17" />
              {{ busy ? "生成中…" : "生成密码" }}
            </button>
            <button v-if="busy" type="button" class="btn-ghost h-12" data-testid="cancel-button" @click="cancel">取消</button>
            <span v-if="!canGenerate" class="text-[12.5px] text-muted">
              <template v-if="policyErrors.length > 0">{{ policyErrors[0] }}</template>
              <template v-else-if="!effective.siteId">先填写网站地址</template>
              <template v-else>当前不可生成</template>
            </span>
          </div>
          <ul v-if="policyErrors.length > 0" class="errors" data-testid="policy-errors-main" hidden>
            <li v-for="item in policyErrors" :key="item">{{ item }}</li>
          </ul>

          <p v-if="error" class="text-[13px] text-danger" data-testid="generate-error">{{ error }}</p>
          <p v-if="copyFeedback" class="text-[13px] text-ok" data-testid="copy-feedback">{{ copyFeedback }}</p>
        </form>

        <div v-if="state.generated" class="card-soft mt-4" data-testid="result-panel">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <code
              class="pw-value"
              data-testid="generated-password"
              :data-password="state.generated.password"
              :data-source="state.generated.source"
            >{{ revealed ? state.generated.password : masked }}</code>
            <div class="flex items-center gap-1">
              <button type="button" class="btn-ghost btn-sm" data-testid="toggle-visibility" @click="revealed = !revealed">
                <Icon :name="revealed ? 'eye-off' : 'eye'" :size="15" /> {{ revealed ? "隐藏" : "显示" }}
              </button>
              <button type="button" class="btn-ghost btn-sm" data-testid="copy-password" @click="copyToClipboard(state.generated.password)">
                <Icon name="copy" :size="15" /> 复制
              </button>
              <button type="button" class="btn-quiet" data-testid="clear-result" @click="clearResult">清除</button>
            </div>
          </div>
          <p class="help mt-2">
            来源 {{ resultSource }} · Site ID <code class="mono">{{ state.generated.siteId }}</code> · 账号
            <code class="mono">{{ state.generated.accountId || "（空）" }}</code> · revision {{ state.generated.revision }} ·
            {{ state.generated.elapsedMs.toFixed(0) }} ms · {{ remaining }}s 后自动清除
          </p>
        </div>
      </section>
    </template>

    <!-- 安全说明：常态可见，不放进折叠区 -->
    <section class="card-soft" data-testid="security-notes-generate">
      <h3 class="flex items-center gap-1.5 text-[13px] font-semibold text-ink"><Icon name="shield" :size="15" /> 安全说明</h3>
      <ul class="mt-2 flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-muted">
        <li>主密码只在生成期间存在于本页内存，生成结束、取消或离开即清空；不写入 localStorage、sessionStorage 或 IndexedDB。</li>
        <li>生成结果不落盘，刷新即丢失；OnePass 不保存任何可用于校验主密码的信息。</li>
        <li>密码本地计算，不上传、不需要账号；同一份配置、网站、账号与修订号总是得到同一个密码。</li>
        <li>当前只提供一种固定 KDF，不提供算法或参数选择。</li>
      </ul>
    </section>
  </div>
</template>
