<script setup lang="ts">
/**
 * 生成页（Stage 4.1，任务书 T04/T07：单卡片、渐进披露、单一主操作）。
 *
 * 自上而下：当前配置短指纹 → 网站地址 → 站点标识 → 主密码 → 折叠密码规则 →
 * 折叠账号与密码轮换 → 整宽“生成密码” → 结果次级表面 → 例外参数导入/导出 → 版本页脚。
 * 主流程不展示 KDF/协议/耗时等工程信息；技术信息统一在“设置 → 关于 OnePass”。
 *
 * 安全边界不变：一次性 Worker、迟到消息丢弃、成功/失败/取消后终止；主密码只在本页内存中，
 * 结果默认遮蔽、120 秒自动清除，任何影响输出的参数变化都会让旧结果立即消失。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import {
  activeProfile,
  captureStoreToken,
  clearGenerated,
  downloadText,
  importProfile,
  rawStoreText,
  resolveMigration,
  setNotice,
  setProfile,
  state,
} from "../lib/state";
import { buildGlobalProfile, APP_VERSION, DOMAIN_RULE_ID, PROTOCOL_ID } from "../lib/profile";
import { derivePassword, cancelDerivations, terminateWorker } from "../lib/argon2";
import { parseExceptionMetadata } from "../lib/exception.mjs";
import { b64urlDecodeStrict, PRESETS, OnePassError } from "../crypto/protocol.mjs";
import { policySummary as describePolicy } from "../lib/policy.mjs";
import { suggest, describeSuggestion, CONFIRM_REASON_TEXT } from "../lib/domain";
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
/** 上一次生效的 Site ID：仅用于“换站后重置账号/轮换”的判断（必须在 immediate watch 之前声明）。 */
let previousSiteId = "";
/** 派生/计时状态同样必须先于 immediate watch 声明，避免 setup 期间访问未初始化的 let（TDZ）。 */
let epoch = 0;
let countdown: ReturnType<typeof setInterval> | null = null;
let countdownDeadline = 0;
let countdownGeneration = 0;

const policyOpen = ref(false);
const accountOpen = ref(false);
const siteEditOpen = ref(false);
const copyFeedback = ref("");
const exceptionText = ref("");
const exceptionError = ref("");
const exceptionActive = ref(false);
/** 例外模式下的完整自包含参数（含 Salt 覆盖），退出时清空。 */
const exceptionMeta = ref<ReturnType<typeof parseExceptionMetadata>["metadata"] | null>(null);
const restoreText = ref("");
const restoreError = ref("");
const restoreBusy = ref(false);
const restoreOpen = ref(false);
const siteMode = ref<"auto" | "manual">("auto");
const manualSiteId = ref("");
const siteConfirmed = ref(false);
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
const shortFingerprint = computed(() => {
  const fp = profile.value?.fingerprint ?? "";
  return fp ? `${fp.slice(0, 4)}…${fp.slice(-4)}` : "未配置";
});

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
      protocol: PROTOCOL_ID,
      domainRule: DOMAIN_RULE_ID,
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
    protocol: PROTOCOL_ID,
    domainRule: DOMAIN_RULE_ID,
  };
});

const suggestion = computed(() => suggest(form.siteInput));
const needsSiteConfirm = computed(
  () =>
    !exceptionActive.value &&
    siteMode.value === "auto" &&
    suggestion.value.ok === true &&
    suggestion.value.needsConfirmation === true &&
    !siteConfirmed.value,
);
const suggestionText = computed(() => {
  if (siteMode.value === "manual") return "手动指定站点标识";
  if (!form.siteInput.trim()) return "";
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
const accountSummary = computed(() => {
  const account = form.accountId.trim();
  if (!account && form.revision === 0) return "默认";
  return `${account || "无账号"} · 轮换 ${form.revision}`;
});
/** 非默认规则必须在折叠状态下也能被识别，避免“高级设置/已启用”这类模糊提示。 */
const policyAdjusted = computed(() => {
  const base = defaults.value;
  if (!base || exceptionActive.value) return false;
  return base.length !== form.length || base.charset !== form.charset || base.requiredMask !== form.requiredMask;
});
const exceptionSaltDiff = computed(
  () =>
    exceptionActive.value &&
    !!exceptionMeta.value &&
    !!profile.value &&
    exceptionMeta.value.profileSalt !== profile.value.saltB64,
);
const canGenerate = computed(() => {
  if (state.store.migration.pending) return false;
  if (!profile.value && !exceptionActive.value) return false;
  if (!effective.value.saltB64) return false;
  if (!effective.value.siteId) return false;
  if (needsSiteConfirm.value) return false;
  if (policyErrors.value.length > 0) return false;
  return true;
});
const masked = computed(() => (state.generated ? "•".repeat(state.generated.password.length) : ""));

function resetFormToDefaults(): void {
  const base = defaults.value ?? { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 };
  form.length = base.length;
  form.charset = base.charset;
  form.requiredMask = base.requiredMask;
  form.accountId = "";
  form.revision = 0;
  policyOpen.value = false;
  accountOpen.value = false;
  siteEditOpen.value = false;
  siteConfirmed.value = false;
  previousSiteId = "";
  restoreOpen.value = false;
  restoreText.value = "";
  restoreError.value = "";
  exceptionActive.value = false;
  exceptionMeta.value = null;
  exceptionText.value = "";
  exceptionError.value = "";
  invalidate("已切换到新的全局配置");
}

function stopCountdown(): void {
  countdownGeneration += 1;
  if (countdown) {
    clearInterval(countdown);
    countdown = null;
  }
  countdownDeadline = 0;
  remaining.value = 0;
}

/**
 * 结果过期使用绝对截止时间，而不是“每秒减一”：后台标签页的定时器可能被延迟，
 * 恢复可见时按真实时钟重新计算；旧计时器不会清掉新结果（按 generation 判断）。
 */
function startCountdown(): void {
  stopCountdown();
  const generation = ++countdownGeneration;
  countdownDeadline = Date.now() + countdownMs;
  remaining.value = Math.ceil(countdownMs / 1000);
  countdown = setInterval(() => {
    if (generation !== countdownGeneration) return;
    const left = countdownDeadline - Date.now();
    remaining.value = Math.max(0, Math.ceil(left / 1000));
    if (left <= 0) {
      stopCountdown();
      clearGenerated();
      setNotice("生成结果已按时间自动清除。");
    }
  }, 1000);
}

/** 后台标签页的定时器可能被节流；回到前台时按真实截止时间补算一次。 */
function recheckCountdown(): void {
  if (!countdownDeadline) return;
  const left = countdownDeadline - Date.now();
  remaining.value = Math.max(0, Math.ceil(left / 1000));
  if (left <= 0) {
    stopCountdown();
    clearGenerated();
    setNotice("生成结果已按时间自动清除。");
  }
}

/**
 * 读取秘密前必须按真实时钟再检查一次：定时器可能被节流或事件循环阻塞，
 * 不能仅凭“计时器还没触发”认为结果仍有效。
 */
function ensureResultCurrent(): boolean {
  if (!state.generated) return false;
  if (countdownDeadline && Date.now() >= countdownDeadline) {
    clearGenerated();
    stopCountdown();
    revealed.value = false;
    setNotice("生成结果已按时间自动清除。");
    return false;
  }
  return true;
}

function toggleReveal(): void {
  if (revealed.value) {
    revealed.value = false;
    return;
  }
  if (!ensureResultCurrent()) return;
  revealed.value = true;
}

function copyPassword(): void {
  if (!ensureResultCurrent() || !state.generated) return;
  copyToClipboard(state.generated.password, "已复制密码");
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

watch(
  () => [form.siteInput, manualSiteId.value, siteMode.value].join("\u0000"),
  () => {
    siteConfirmed.value = false;
  },
);

/**
 * T03：实际站点标识变化时，恢复默认账户参数（账号、轮换编号）。
 * 同一站点内修改 URL 路径不会触发（siteId 不变）；逐字符输入也不会反复重置，
 * 只在“有效站点标识从 A 变成 B”时执行一次。密码规则属于用户显式调整的临时覆盖，
 * 通过摘要中的“已调整”标记继续可见，不会静默继承。
 */
watch(
  () => effective.value.siteId,
  (next, prev) => {
    const before = prev || previousSiteId;
    previousSiteId = next;
    if (exceptionActive.value) return;
    if (!before || !next || before === next) return;
    const base = defaults.value;
    const customizedAccount = !!form.accountId || form.revision !== 0;
    const customizedPolicy =
      !!base &&
      (form.length !== base.length || form.charset !== base.charset || form.requiredMask !== base.requiredMask);
    if (!customizedAccount && !customizedPolicy) return;
    // 真实 Site ID 变化：账号、轮换与“临时密码规则”一起回到默认，避免静默沿用上一站点的特殊策略。
    form.accountId = "";
    form.revision = 0;
    if (base) {
      form.length = base.length;
      form.charset = base.charset;
      form.requiredMask = base.requiredMask;
    }
    setNotice("站点标识已变化，已恢复默认账号、轮换编号与密码规则。");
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
    error.value = policyErrors.value[0] ?? "缺少全局配置或站点标识";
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
    error.value = "配置中的 Salt 不是合法的 base64url";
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
      protocol: params.protocol,
      domainRule: params.domainRule,
      saltB64: params.saltB64,
      siteId: params.siteId,
      accountId: params.accountId,
      revision: params.revision,
      length: params.length,
      charset: params.charset,
      requiredMask: params.requiredMask,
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
  form.revision = Math.min(0xffffffff, Math.max(0, next));
}

function onRevisionInput(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value);
  form.revision = Number.isFinite(value) ? Math.min(0xffffffff, Math.max(0, Math.trunc(value))) : 0;
}

function onManualSiteInput(event: Event): void {
  siteMode.value = "manual";
  manualSiteId.value = (event.target as HTMLInputElement).value;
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
  form.accountId = "";
  form.revision = 0;
  invalidateResultOnly();
  setNotice("已退出例外模式：Salt 覆盖已清除，恢复使用全局配置。");
}

async function parseAndGenerate(): Promise<void> {
  exceptionError.value = "";
  try {
    const parsed = parseExceptionMetadata(exceptionText.value);
    exceptionMeta.value = parsed.metadata;
    exceptionActive.value = true;
    setNotice(parsed.notes.length > 0 ? parsed.notes.join(" ") : "例外参数校验通过，将使用其自包含参数生成。");
    // 先让 effective 的 watcher 完成旧结果失效（换 Salt/Site 时会触发），再启动新派生，
    // 否则刚创建的 Worker 会被“参数已变化”的失效逻辑立即终止。
    await nextTick();
    void runDerive();
  } catch (err) {
    // 解析失败必须退出例外模式：否则面板仍显示且回退到默认 Salt/Site，来源与参数不一致。
    exceptionActive.value = false;
    exceptionMeta.value = null;
    exceptionError.value = (err as Error).message;
    error.value = `例外参数无效：${(err as Error).message}`;
  }
}

/** 当前完整有效派生参数（默认模式=全局 Salt+当前表单；例外模式=例外参数）。 */
function currentParamsDocument(): Record<string, unknown> | null {
  const params = effective.value;
  if (!params.saltB64 || !params.siteId) return null;
  return {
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
}

/**
 * 导出“当前参数”而不是“最近生成结果的参数”：生成结果在参数变化时会立即失效，
 * 因此二者始终一致；未生成过密码时也允许导出，但界面文案不声称它已经过网站验证。
 */
function exportException(): void {
  const params = effective.value;
  const doc = currentParamsDocument();
  if (!doc) {
    error.value = "当前没有可导出的有效参数（缺少 Salt 或站点标识）";
    return;
  }
  downloadText(`onepass-exception-${params.siteId.replace(/[^a-z0-9.-]+/gi, "_") || "site"}.json`, JSON.stringify(doc, null, 2));
  setNotice("已导出当前完整参数（不是生成历史）；请保存在外部，丢失后只能凭完整输入重建。");
}

async function copyExceptionJson(): Promise<void> {
  const doc = currentParamsDocument();
  if (!doc) {
    error.value = "当前没有可复制的有效参数（缺少 Salt 或站点标识）";
    return;
  }
  copyToClipboard(JSON.stringify(doc), "已复制当前参数 JSON，可直接粘贴到 KeePass 自定义字段");
}

async function restoreFromText(): Promise<void> {
  restoreError.value = "";
  if (!restoreText.value.trim()) {
    restoreError.value = "请先粘贴全局配置 JSON。";
    return;
  }
  restoreBusy.value = true;
  try {
    const outcome = await importProfile(restoreText.value, captureStoreToken());
    restoreText.value = "";
    restoreOpen.value = false;
    setNotice(
      outcome.notes.length > 0
        ? `已恢复全局配置。${outcome.notes.join(" ")}`
        : "已恢复全局配置；相同输入会复现原来的密码。",
    );
  } catch (err) {
    restoreError.value = (err as Error).message;
  } finally {
    restoreBusy.value = false;
  }
}

function downloadRawStoreText(): void {
  const text = rawStoreText();
  if (!text) {
    error.value = "没有可下载的原始存储文本";
    return;
  }
  downloadText("onepass-v1-store-corrupted.json", text);
}

async function chooseMigration(useCandidate: boolean): Promise<void> {
  try {
    await resolveMigration(useCandidate, captureStoreToken());
    setNotice(useCandidate ? "已用候选旧配置建立全局配置。" : "已从空配置开始；旧数据保留在设置页。");
  } catch (err) {
    error.value = (err as Error).message;
  }
}

async function createFirstProfile(): Promise<void> {
  try {
    const created = await buildGlobalProfile({
      name: "全局配置",
      defaults: { length: 16, charset: PRESETS.common72 as string, requiredMask: 15 },
    });
    await setProfile(created, captureStoreToken());
    setNotice("已创建全局配置（Salt 为本地随机生成并保存）；下一步输入主密码即可生成。");
  } catch (err) {
    error.value = (err as Error).message;
  }
}

onMounted(() => {
  document.addEventListener("visibilitychange", recheckCountdown);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
});

onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", recheckCountdown);
  window.removeEventListener("pagehide", onPageHide);
  window.removeEventListener("pageshow", onPageShow);
  epoch += 1;
  terminateWorker("UNMOUNT", "页面已离开");
  stopCountdown();
  master.value = "";
});

/** 离开页面或进入 bfcache：立即丢掉主密码，不给“返回后仍有秘密”的机会。 */
function onPageHide(): void {
  master.value = "";
  terminateWorker("PAGEHIDE", "页面已隐藏");
}

function onPageShow(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  master.value = "";
  clearResult();
  setNotice("页面从后台恢复；主密码与上一个结果已清除，请重新输入。");
}
</script>

<template>
  <div class="stack" data-testid="generate-panel">
    <!-- 配置损坏：不静默生成新 Salt，先保住原始数据 -->
    <section v-if="state.corrupted" class="card card-main border-danger/30" data-testid="generate-corrupted">
      <h2 class="card-title text-danger"><Icon name="alert" :size="17" />本地配置损坏，已停止写入</h2>
      <p class="mt-1 text-[13.5px] leading-relaxed text-muted">
        {{ state.errorMessage }} 为避免覆盖原始数据，本页不会创建新配置或生成密码。可以先下载原始存储文本，再用备份恢复。
      </p>
      <div class="row mt-4">
        <button type="button" class="btn-ghost" data-testid="download-corrupted-store" @click="downloadRawStoreText">
          <Icon name="download" :size="16" /> 下载原始存储
        </button>
        <button type="button" class="btn-primary" data-testid="restore-from-backup" @click="restoreOpen = !restoreOpen">
          <Icon name="upload" :size="16" /> 用备份恢复
        </button>
      </div>
      <div v-if="restoreOpen" class="mt-3 flex flex-col gap-2" data-testid="restore-panel-corrupted">
        <textarea
          v-model="restoreText"
          class="textarea-mono"
          rows="4"
          spellcheck="false"
          placeholder="粘贴 OnePass 导出的完整、自包含配置 JSON（不是主密码）"
          data-testid="restore-text"
        />
        <p v-if="restoreError" class="text-[13px] text-danger" data-testid="restore-error" role="alert">{{ restoreError }}</p>
        <p class="help">至少 8 个字符；必须是完整配置文档，不能只粘贴 Salt 或主密码。</p>
        <button type="button" class="btn-primary self-start" :disabled="restoreBusy" data-testid="restore-confirm" @click="restoreFromText">
          {{ restoreBusy ? "恢复中…" : "导入并恢复" }}
        </button>
      </div>
      <p class="help">损坏数据不会自动删除；只有你显式导入或重置时才会覆盖。</p>
    </section>

    <!-- 迁移待确认：必须由用户显式选择，不静默转换 -->
    <section v-else-if="state.store.migration.pending" class="card card-main border-warn/30" data-testid="migration-panel">
      <h2 class="card-title text-warn"><Icon name="alert" :size="17" />检测到多份可用的旧版配置</h2>
      <p class="help">需要你先做一次选择；原始旧数据全部保留，不会被删除或覆盖。</p>
      <ul class="mt-2 flex flex-col gap-1 text-[13px] text-muted">
        <li v-for="note in state.store.migration.notes" :key="note" class="flex gap-1.5"><span>·</span>{{ note }}</li>
      </ul>
      <div class="row mt-4">
        <button type="button" class="btn-primary" data-testid="migration-use-candidate" @click="chooseMigration(true)">
          用候选旧配置
        </button>
        <button type="button" class="btn-ghost" data-testid="migration-start-empty" @click="chooseMigration(false)">
          从空配置开始
        </button>
      </div>
      <p class="help">旧配置原文在“设置 → 历史数据”可逐条下载。</p>
    </section>

    <!-- 首次使用：没有全局配置，也不在例外模式 -->
    <section v-else-if="!profile && !exceptionActive" class="card card-main" data-testid="no-profile">
      <span class="grid h-11 w-11 place-items-center rounded-full bg-primary-soft text-primary">
        <Icon name="shield" :size="22" />
      </span>
      <h2 class="mt-3 text-[17px] font-semibold">先建立一份全局配置</h2>
      <p class="mt-1 text-[13.5px] leading-relaxed text-muted">
        全局配置只有一份随机 Salt 与默认规则，不包含主密码。建好后输入主密码即可生成；网站每次临时填写，不需要为每个站点建档。
      </p>
      <div class="row mt-4">
        <button type="button" class="btn-primary" data-testid="create-profile" @click="createFirstProfile">
          <Icon name="plus" :size="17" /> 创建全局配置
        </button>
        <button type="button" class="btn-ghost" data-testid="restore-profile" @click="restoreOpen = !restoreOpen">
          <Icon name="upload" :size="16" /> 恢复已有配置
        </button>
        <button type="button" class="btn-quiet" data-testid="exception" @click="openException">已有例外参数？用它恢复</button>
      </div>
      <p class="help">此处无需输入主密码：先建立本地 Salt 与默认规则，之后生成时才输入主密码。</p>
      <div v-if="restoreOpen" class="mt-3 flex flex-col gap-2" data-testid="restore-panel">
        <p class="text-[12.5px] leading-relaxed text-muted">
          换机、清理浏览器数据或重装后，用之前导出的全局配置 JSON 恢复。恢复后相同的网站、账号与轮换编号会得到原来的密码。
        </p>
        <textarea
          v-model="restoreText"
          class="textarea-mono"
          rows="4"
          spellcheck="false"
          placeholder="粘贴 OnePass 导出的完整、自包含配置 JSON（不是主密码）"
          data-testid="restore-text"
        />
        <p v-if="restoreError" class="text-[13px] text-danger" data-testid="restore-error" role="alert">{{ restoreError }}</p>
        <button type="button" class="btn-primary self-start" :disabled="restoreBusy" data-testid="restore-confirm" @click="restoreFromText">
          {{ restoreBusy ? "恢复中…" : "导入并恢复" }}
        </button>
        <p class="help">配置里只有 Salt 与默认规则，不包含主密码。</p>
      </div>
    </section>

    <!-- 主卡片：单卡片、渐进披露、单一主操作 -->
    <section v-else class="card card-main" data-testid="profile-card">
      <div class="flex items-start justify-between gap-3 border-b border-line pb-3.5">
        <div class="min-w-0">
          <p class="text-[12px] text-muted">当前配置</p>
          <p class="flex flex-wrap items-center gap-2 text-[14px] font-medium">
            <span class="truncate">{{ profile?.name ?? "例外参数" }}</span>
            <span v-if="profile" class="mono shrink-0 text-muted" data-testid="profile-short-fingerprint">{{ shortFingerprint }}</span>
            <span v-if="exceptionActive" class="badge badge-warn" data-testid="exception-badge">例外参数</span>
          </p>
          <p class="sr-only" data-testid="profile-status">
            当前配置：{{ profile?.name ?? "例外参数模式" }} · 指纹 {{ profile?.fingerprint ?? "-" }}
          </p>
        </div>
        <button type="button" class="btn-quiet shrink-0" data-testid="copy-fingerprint" aria-label="复制配置指纹" @click="copyFingerprint">
          <Icon name="copy" :size="15" /> 复制
        </button>
      </div>

      <!-- 例外模式 -->
      <div v-if="exceptionActive" class="mt-4 flex flex-col gap-3.5" data-testid="exception-panel">
        <div class="notice-warn text-[12.5px]">
          例外参数是自包含的：Salt、站点标识、账号、轮换编号与密码规则都来自参数本身，不会与全局配置混合。
        </div>
        <p class="notice-warn text-[12.5px]" data-testid="exception-source-note">
          <template v-if="exceptionSaltDiff">
            正在使用例外参数：它的 Salt 与当前全局配置不同，密码只由这段参数重建，不依赖当前配置。
          </template>
          <template v-else>正在使用例外参数：本次密码只由这段参数重建，不读取当前全局配置。</template>
        </p>
        <label class="field">
          <span class="label">例外参数 JSON</span>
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
        <label class="field">
          <span class="label">主密码</span>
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
              class="absolute top-1/2 right-1 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-[10px] text-muted transition-colors hover:bg-primary-soft hover:text-primary"
              :aria-label="masterVisible ? '隐藏主密码' : '显示主密码'"
              data-testid="master-visibility"
              @click="masterVisible = !masterVisible"
            >
              <Icon :name="masterVisible ? 'eye-off' : 'eye'" :size="18" />
            </button>
          </span>
        </label>
        <div class="row">
          <button
            type="button"
            class="btn-primary h-12 flex-1"
            :disabled="busy || !exceptionText.trim()"
            data-testid="exception-generate"
            @click="parseAndGenerate"
          >
            {{ busy ? "生成中…" : "用例外参数生成" }}
          </button>
          <button type="button" class="btn-ghost h-12" data-testid="exception-exit" @click="closeException">退出例外模式</button>
        </div>
        <button v-if="exceptionMeta" type="button" class="btn-quiet self-start" data-testid="exception-copy-json" @click="copyExceptionJson">
          <Icon name="copy" :size="15" /> 复制当前完整参数 JSON
        </button>
        <p v-if="copyFeedback" class="text-[12.5px] text-ok" data-testid="exception-copy-feedback">{{ copyFeedback }}</p>
        <p class="help">退出后恢复全局 Salt；例外参数不会写回全局配置。</p>
      </div>

      <!-- 普通生成表单 -->
      <form v-else class="mt-4 flex flex-col gap-4" @submit.prevent="runDerive">
        <label class="field">
          <span class="label">网站地址</span>
          <input
            v-model="form.siteInput"
            class="input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="example.com 或 https://login.example.com/path"
            data-testid="site-input"
          />
        </label>

        <div class="-mt-2 flex items-center justify-between gap-2">
          <p class="min-w-0 truncate text-[13px] text-muted" data-testid="site-id-display">
            站点标识：<span class="mono text-ink">{{ effective.siteId || "—" }}</span>
          </p>
          <button
            v-if="!siteEditOpen"
            type="button"
            class="btn-quiet shrink-0"
            data-testid="site-edit-toggle"
            @click="siteEditOpen = true"
          >
            修改
          </button>
          <button
            v-else
            type="button"
            class="btn-quiet shrink-0"
            data-testid="site-mode-auto"
            @click="toggleSiteMode('auto'); siteEditOpen = false"
          >
            自动识别
          </button>
        </div>
        <p v-if="suggestionText" class="-mt-2 text-[12px] leading-relaxed text-muted">{{ suggestionText }}</p>
        <div v-if="needsSiteConfirm" class="notice-warn -mt-1" data-testid="site-confirm-note">
          <p class="text-[12.5px]">
            {{ CONFIRM_REASON_TEXT[suggestion.reason ?? ""] ?? "该站点标识需要你确认后才能生成。" }}
          </p>
          <button type="button" class="btn-ghost btn-sm mt-2" data-testid="site-confirm" @click="siteConfirmed = true">
            确认使用「{{ effective.siteId }}」
          </button>
        </div>
        <p v-if="siteEditOpen" class="surface p-3">
          <span class="label">手动站点标识</span>
          <input
            :value="manualSiteId"
            class="input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="例如 github.com"
            data-testid="site-id-manual"
            @input="onManualSiteInput"
          />
          <span class="help">只在你明确知道站点标识时使用；填错会得到不同的密码。留空并点“自动识别”可恢复。</span>
        </p>

        <label class="field">
          <span class="label">主密码</span>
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
              class="absolute top-1/2 right-1 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-[10px] text-muted transition-colors hover:bg-primary-soft hover:text-primary"
              :aria-label="masterVisible ? '隐藏主密码' : '显示主密码'"
              data-testid="master-visibility"
              @click="masterVisible = !masterVisible"
            >
              <Icon :name="masterVisible ? 'eye-off' : 'eye'" :size="18" />
            </button>
          </span>
        <span class="help">本地记忆主密码：关闭、取消或离开本页即清除；只在当前页面内存中使用，不写入存储。</span>
        </label>

        <!-- 折叠：密码规则 -->
        <div class="border-t border-line pt-1">
          <button
            type="button"
            class="fold-btn"
            :aria-expanded="policyOpen"
            aria-controls="rules-panel"
            data-testid="policy-toggle"
            @click="policyOpen = !policyOpen"
          >
            <span class="fold-title"><Icon name="sliders" :size="17" /> 密码规则</span>
            <span class="flex min-w-0 items-center gap-2">
              <span class="fold-summary" data-testid="policy-summary">{{ policySummary }}</span>
              <span v-if="policyAdjusted" class="badge badge-warn" data-testid="policy-adjusted">已调整</span>
              <Icon name="chevron-down" :size="16" :class="policyOpen ? 'rotate-180' : ''" />
            </span>
          </button>
          <div v-if="policyOpen" id="rules-panel" class="mt-2 flex flex-col gap-3 pb-1">
            <PolicyEditor
              :model-value="policyValue"
              :defaults="defaults ?? undefined"
              compact
              @update:model-value="applyPolicyValue"
              @reset="resetPolicy"
            />
            <p class="help">仅影响本次生成，不写回全局配置。</p>
          </div>
          <ul v-if="policyErrors.length > 0" hidden data-testid="policy-errors-main">
            <li v-for="item in policyErrors" :key="item">{{ item }}</li>
          </ul>
        </div>

        <!-- 折叠：账号与密码轮换 -->
        <div class="border-t border-line pt-1">
          <button
            type="button"
            class="fold-btn"
            :aria-expanded="accountOpen"
            aria-controls="account-panel"
            data-testid="account-toggle"
            @click="accountOpen = !accountOpen"
          >
            <span class="fold-title"><Icon name="user" :size="17" /> 账号与密码轮换</span>
            <span class="flex min-w-0 items-center gap-2">
              <span class="fold-summary">{{ accountSummary }}</span>
              <Icon name="chevron-down" :size="16" :class="accountOpen ? 'rotate-180' : ''" />
            </span>
          </button>
          <div v-if="accountOpen" id="account-panel" class="mt-2 flex flex-col gap-3 pb-1">
            <label class="field">
              <span class="label">账号（可选）</span>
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
            <div class="field">
              <span class="label">密码轮换编号</span>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="btn-ghost h-11 w-11 px-0 text-[17px]"
                  aria-label="轮换编号减一"
                  :disabled="form.revision <= 0"
                  data-testid="revision-dec"
                  @click="adjustRevision(-1)"
                >
                  −
                </button>
                <input
                  :value="form.revision"
                  class="input h-11 w-24 text-center font-mono"
                  type="number"
                  min="0"
                  max="4294967295"
                  step="1"
                  inputmode="numeric"
                  aria-label="密码轮换编号"
                  data-testid="revision-input"
                  @input="onRevisionInput"
                />
                <button
                  type="button"
                  class="btn-ghost h-11 w-11 px-0 text-[17px]"
                  aria-label="轮换编号加一"
                  :disabled="form.revision >= 0xffffffff"
                  data-testid="revision-inc"
                  @click="adjustRevision(1)"
                >
                  +
                </button>
              </div>
              <span class="help">轮换编号只参与派生，不代表网站密码已经修改；改回编号即可复现。</span>
            </div>
          </div>
        </div>

        <!-- 单一主操作 -->
        <div class="mt-1 flex flex-col gap-2">
          <button type="submit" class="btn-primary btn-block" :disabled="busy || !canGenerate" data-testid="generate-button">
            {{ busy ? "生成中…" : "生成密码" }}
          </button>
          <button v-if="busy" type="button" class="btn-ghost h-11" data-testid="cancel-button" @click="cancel">取消</button>
          <p v-if="!canGenerate" class="text-[12.5px] text-muted">
            <template v-if="policyErrors.length > 0">{{ policyErrors[0] }}</template>
            <template v-else-if="!effective.siteId">先填写网站地址</template>
            <template v-else>当前不可生成</template>
          </p>
          <p v-if="error" class="text-[13px] text-danger" data-testid="generate-error">{{ error }}</p>
        </div>
      </form>

      <!-- 结果：独立浅色次级表面 -->
      <div v-if="state.generated" class="surface mt-4 p-4" data-testid="result-panel">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-[12.5px] font-medium text-muted">
            生成结果
            <span v-if="state.generated.source === 'exception'" class="badge badge-warn">例外参数</span>
          </span>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="btn-ghost btn-sm"
              aria-label="显示或隐藏密码"
              data-testid="toggle-visibility"
              @click="toggleReveal"
            >
              <Icon :name="revealed ? 'eye-off' : 'eye'" :size="15" /> {{ revealed ? "隐藏" : "显示" }}
            </button>
            <button
              type="button"
              class="btn-ghost btn-sm"
              aria-label="复制密码"
              data-testid="copy-password"
              @click="copyPassword"
            >
              <Icon name="copy" :size="15" /> 复制
            </button>
            <button type="button" class="btn-quiet" data-testid="clear-result" @click="clearResult">清除</button>
          </div>
        </div>
        <code
          class="pw-value mt-2.5 block text-center"
          data-testid="generated-password"
          >{{ revealed ? state.generated.password : masked }}</code
        >
        <p class="mt-2.5 text-center text-[12px] text-muted">结果不会写入本机存储，120 秒后自动清除。</p>
        <p v-if="copyFeedback" class="mt-1.5 text-center text-[12.5px] text-ok" data-testid="copy-feedback">{{ copyFeedback }}</p>
      </div>

      <!-- 例外参数入口：保持在主界面底部，轻量文字操作 -->
      <div v-if="!exceptionActive" class="mt-4 flex items-center justify-between border-t border-line pt-3">
        <button type="button" class="link-quiet" data-testid="open-exception" @click="openException">
          <Icon name="upload" :size="15" /> 导入例外参数
        </button>
        <button type="button" class="link-quiet" data-testid="export-exception" @click="exportException">
          <Icon name="download" :size="15" /> 导出当前参数
        </button>
      </div>
    </section>
  </div>
</template>
