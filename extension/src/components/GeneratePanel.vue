<script setup lang="ts">
/**
 * 共享密码生成面板（Popup 与完整生成页共用）。
 *
 * 安全边界：
 *   - 配置只读（loadStore），绝不写回 chrome.storage；站点 URL 只存在页面内存；
 *   - 主密码与生成结果只存在组件内存，页面隐藏/卸载、配置变化、取消与过期都会清除；
 *   - 派生使用 V1 的一次性 Worker 客户端，任何在途结果写回前都必须通过 epoch 校验；
 *   - 结果默认遮蔽，120 秒按绝对截止时间自动清除，显示/复制前按真实时钟复核；
 *   - 例外参数（仅完整生成页）完全自包含，不依赖也不写回当前全局配置。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import PolicyEditor from "../../../v1/src/components/PolicyEditor.vue";
import Icon from "../../../v1/src/components/Icon.vue";
import {
  loadStore,
  restrictStorageAccess,
  subscribeStore,
  type ExtensionLoadOutcome,
} from "../lib/extension-store";
import {
  analyzeTab,
  compareSiteContext,
  queryActiveTab,
  type RawTabInfo,
  type TabSiteContext,
} from "../lib/site";
import { downloadText, readTextFile, safeFileSegment } from "../lib/download";
import { cancelDerivations, derivePassword, terminateWorker } from "../../../v1/src/lib/argon2";
import { EXCEPTION_MAX_BYTES, buildExceptionDocument, parseExceptionMetadata } from "../../../v1/src/lib/exception.mjs";
import { APP_VERSION, profileSignature, type GlobalProfile, type PolicyDefaults } from "../../../v1/src/lib/profile";
import { CONFIRM_REASON_TEXT } from "../../../v1/src/lib/domain";
import { defaultPolicy, policySummary as describePolicy, validateEditor } from "../../../v1/src/lib/policy.mjs";
import { OnePassError, b64urlDecodeStrict } from "../../../v1/src/crypto/protocol.mjs";

/** 结果展示总时长（毫秒），与 V1 一致。 */
const RESULT_TTL_MS = 120_000;
const MAX_REVISION = 0xffffffff;
const REVISION_ERROR = "密码轮换编号必须是 0–4294967295 的整数";

const props = defineProps<{ variant: "popup" | "generator" }>();
const emit = defineEmits<{ "open-settings": [] }>();

const isPopup = computed(() => props.variant === "popup");
const isGenerator = computed(() => props.variant === "generator");

interface ExceptionMeta {
  profileSalt: string;
  siteId: string;
  accountId: string;
  revision: number;
  length: number;
  charset: string;
  requiredMask: number;
}

type ResultSource = "default" | "exception";

interface EffectiveParams {
  saltB64: string;
  siteId: string;
  accountId: string;
  revision: number;
  length: number;
  charset: string;
  requiredMask: number;
  source: ResultSource;
}

interface GenerateResult {
  password: string;
  deadline: number;
  paramsSignature: string;
  profileSignature: string | null;
  source: ResultSource;
}

type RevisionParse = { ok: true; value: number } | { ok: false; error: string };

function parseRevision(raw: string): RevisionParse {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return { ok: false, error: REVISION_ERROR };
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_REVISION) {
    return { ok: false, error: REVISION_ERROR };
  }
  return { ok: true, value };
}

function clonePolicy(base: PolicyDefaults): PolicyDefaults {
  return { length: base.length, charset: base.charset, requiredMask: base.requiredMask };
}

const initialPolicy = clonePolicy(defaultPolicy() as PolicyDefaults);

const loading = ref(true);
const profile = ref<GlobalProfile | null>(null);
const corrupted = ref(false);
const storeError = ref<string | null>(null);
/** 当前生效的配置内容签名；用于检测订阅到的配置是否真正变化。 */
let currentProfileSignature: string | null = null;

const policy = reactive<PolicyDefaults>({
  length: initialPolicy.length,
  charset: initialPolicy.charset,
  requiredMask: initialPolicy.requiredMask,
});
const policyOpen = ref(false);
const accountOpen = ref(false);
const accountId = ref("");
const revisionInput = ref("0");

// 站点输入（Generator 手动 / Popup 手动）与 Popup 的标签页快照，全部只存在内存中。
const siteInput = ref("");
const tabCtx = ref<TabSiteContext | null>(null);
const siteMode = ref<"auto" | "manual">("auto");
const manualSiteId = ref("");
const siteConfirmed = ref(false);

// 例外参数（仅 Generator 使用）。
const exceptionActive = ref(false);
const exceptionMeta = ref<ExceptionMeta | null>(null);
const exceptionNotes = ref<string[]>([]);
const exceptionFileEl = ref<HTMLInputElement | null>(null);

// 秘密与结果。
const master = ref("");
const masterVisible = ref(false);
const masterInputEl = ref<HTMLInputElement | null>(null);
const busy = ref(false);
const error = ref("");
const notice = ref("");
const revealed = ref(false);
const result = ref<GenerateResult | null>(null);
const remaining = ref(0);
const copyFeedback = ref("");

// 竞态与生命周期控制（必须为普通变量，不能进入响应式系统）。
let epoch = 0;
let countdownTimer: number | null = null;
let countdownGeneration = 0;
let exceptionLoadSeq = 0;
let storeRefreshSeq = 0;
let pendingStoreRefresh = false;
let disposed = false;
let unsubscribeStore: (() => void) | null = null;
let tabRefreshSeq = 0;
let unbindTabEvents: (() => void) | null = null;

const revisionParse = computed<RevisionParse>(() => parseRevision(revisionInput.value));
const revisionError = computed(() => {
  if (loading.value || exceptionActive.value) return "";
  if (corrupted.value || !profile.value) return "";
  const parsed = revisionParse.value;
  return parsed.ok ? "" : parsed.error;
});

const policyErrors = computed<string[]>(() => {
  if (exceptionActive.value) return [];
  return validateEditor({ length: policy.length, charset: policy.charset, mask: policy.requiredMask }) as string[];
});
const policyValue = computed<PolicyDefaults>(() => ({
  length: policy.length,
  charset: policy.charset,
  requiredMask: policy.requiredMask,
}));
const profileDefaults = computed<PolicyDefaults | undefined>(() => profile.value?.defaults);
const policySummaryText = computed(() => {
  if (exceptionActive.value && exceptionMeta.value) {
    const meta = exceptionMeta.value;
    return `例外参数：${describePolicy({ length: meta.length, charset: meta.charset, mask: meta.requiredMask }) as string}`;
  }
  return describePolicy({ length: policy.length, charset: policy.charset, mask: policy.requiredMask }) as string;
});
const accountSummaryText = computed(() => {
  if (exceptionActive.value && exceptionMeta.value) {
    const meta = exceptionMeta.value;
    return `${meta.accountId || "无账号"} · 轮换 ${meta.revision}`;
  }
  const account = accountId.value.trim();
  const revision: number | string = revisionParse.value.ok ? revisionParse.value.value : revisionInput.value;
  if (!account && revision === 0) return "默认";
  return `${account || "无账号"} · 轮换 ${revision}`;
});

/** 最终参与派生的站点标识：手动输入一律 trim；例外参数保留原文。 */
const effectiveSiteId = computed(() => {
  if (exceptionActive.value && exceptionMeta.value) return exceptionMeta.value.siteId;
  if (isPopup.value) {
    if (siteMode.value === "auto") {
      return tabCtx.value && tabCtx.value.autoOk ? tabCtx.value.siteId : "";
    }
    return manualSiteId.value.trim();
  }
  return siteInput.value.trim();
});

const needsSiteConfirm = computed(
  () =>
    isPopup.value &&
    !exceptionActive.value &&
    siteMode.value === "auto" &&
    !!tabCtx.value &&
    tabCtx.value.autoOk &&
    tabCtx.value.needsConfirmation &&
    !siteConfirmed.value,
);
const siteConfirmText = computed(() => {
  const reason = tabCtx.value?.confirmReason ?? "";
  return CONFIRM_REASON_TEXT[reason] ?? "该站点标识需要你确认后才能生成。";
});

const exceptionSaltDiff = computed(
  () =>
    exceptionActive.value &&
    !!exceptionMeta.value &&
    !!profile.value &&
    exceptionMeta.value.profileSalt !== profile.value.saltB64,
);
const exceptionSourceNote = computed(() =>
  exceptionSaltDiff.value
    ? "正在使用例外参数：它的 Salt 与当前全局配置不同，密码只由这段参数重建，不依赖当前配置"
    : "正在使用例外参数：本次密码只由这段参数重建，不读取当前全局配置",
);
const exceptionPolicySummary = computed(() => {
  const meta = exceptionMeta.value;
  if (!meta) return "";
  return describePolicy({ length: meta.length, charset: meta.charset, mask: meta.requiredMask }) as string;
});

/** 当前有效派生参数（例外模式完全自包含，不与全局配置混合）。 */
const effectiveParams = computed<EffectiveParams>(() => {
  const ex = exceptionActive.value && exceptionMeta.value ? exceptionMeta.value : null;
  if (ex) {
    return {
      saltB64: ex.profileSalt,
      siteId: ex.siteId,
      accountId: ex.accountId,
      revision: ex.revision,
      length: ex.length,
      charset: ex.charset,
      requiredMask: ex.requiredMask,
      source: "exception",
    };
  }
  const parsed = revisionParse.value;
  return {
    saltB64: profile.value?.saltB64 ?? "",
    siteId: effectiveSiteId.value,
    accountId: accountId.value,
    revision: parsed.ok ? parsed.value : -1,
    length: policy.length,
    charset: policy.charset,
    requiredMask: policy.requiredMask,
    source: "default",
  };
});

/** 参数稳定序列化：仅用于检测影响密码输出的输入变化并让旧结果失效。 */
const paramsSignature = computed(() => {
  const params = effectiveParams.value;
  return JSON.stringify([
    params.saltB64,
    params.siteId,
    params.accountId,
    params.revision,
    params.length,
    params.charset,
    params.requiredMask,
    params.source,
  ]);
});

const maskedPassword = computed(() => (result.value ? "•".repeat(result.value.password.length) : ""));
const showForm = computed(
  () => !loading.value && (exceptionActive.value ? !!exceptionMeta.value : !!profile.value && !corrupted.value),
);

const canGenerate = computed(() => {
  if (loading.value) return false;
  if (exceptionActive.value) {
    if (!exceptionMeta.value) return false;
  } else {
    if (corrupted.value || !profile.value) return false;
    if (!profile.value.saltB64) return false;
    if (policyErrors.value.length > 0) return false;
    if (revisionError.value) return false;
    if (isPopup.value) {
      if (siteMode.value === "auto") {
        if (!tabCtx.value || !tabCtx.value.autoOk) return false;
        if (tabCtx.value.needsConfirmation && !siteConfirmed.value) return false;
      } else if (!manualSiteId.value.trim()) {
        return false;
      }
    } else if (!siteInput.value.trim()) {
      return false;
    }
  }
  const params = effectiveParams.value;
  return !!params.saltB64 && !!params.siteId;
});

const displayError = computed(() => error.value || revisionError.value);

const disabledReason = computed(() => {
  if (loading.value || canGenerate.value || busy.value) return "";
  if (exceptionActive.value) return exceptionMeta.value ? "" : "请先导入完整参数文件";
  if (corrupted.value) return "本地配置损坏，无法生成密码";
  if (!profile.value) return "尚无全局配置，无法生成密码";
  if (policyErrors.value.length > 0) return policyErrors.value[0] ?? "密码规则无效";
  if (revisionError.value) return revisionError.value;
  if (isPopup.value) {
    if (siteMode.value === "auto") {
      if (!tabCtx.value || !tabCtx.value.autoOk) return "当前标签页无法自动识别站点，请切换为手动输入站点标识";
      if (tabCtx.value.needsConfirmation && !siteConfirmed.value) return "请先确认站点标识后再生成";
    } else if (!manualSiteId.value.trim()) {
      return "请填写手动站点标识";
    }
  } else if (!siteInput.value.trim()) {
    return "请填写站点标识";
  }
  if (!effectiveParams.value.saltB64) return "缺少配置中的 Salt";
  return "当前不可生成";
});

function requestOpenSettings(): void {
  emit("open-settings");
}

function resetPolicyAndAccount(): void {
  const base = profile.value?.defaults ?? (defaultPolicy() as PolicyDefaults);
  policy.length = base.length;
  policy.charset = base.charset;
  policy.requiredMask = base.requiredMask;
  accountId.value = "";
  revisionInput.value = "0";
}

function applyTabContext(tab: RawTabInfo | undefined): void {
  const ctx = analyzeTab(tab);
  tabCtx.value = ctx;
  siteMode.value = ctx.autoOk ? "auto" : "manual";
  manualSiteId.value = "";
  siteConfirmed.value = false;
}

function switchToManual(): void {
  if (!isPopup.value) return;
  const current = effectiveSiteId.value;
  copyFeedback.value = "";
  invalidateResultOnly();
  siteMode.value = "manual";
  manualSiteId.value = current;
  siteConfirmed.value = false;
}

async function switchToAuto(): Promise<void> {
  if (!isPopup.value) return;
  copyFeedback.value = "";
  invalidateResultOnly();
  siteMode.value = "auto";
  manualSiteId.value = "";
  siteConfirmed.value = false;
  // 手动模式期间可能已切换标签页，切回自动模式时必须重新读取当前标签页。
  const tab = await readActiveTab();
  if (disposed || siteMode.value !== "auto") return;
  const same = tabCtx.value ? compareSiteContext(tabCtx.value, tab).same : false;
  if (!same) handleTabChanged(tab);
}

function focusMasterAfterSiteInput(): void {
  if (loading.value || !showForm.value || exceptionActive.value) return;
  if (!effectiveSiteId.value || busy.value) return;
  void nextTick(() => {
    if (disposed || !effectiveSiteId.value || busy.value) return;
    masterInputEl.value?.focus();
  });
}

function confirmSite(): void {
  siteConfirmed.value = true;
}

function stopCountdown(): void {
  countdownGeneration += 1;
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
  remaining.value = 0;
}

function clearGenerated(): void {
  stopCountdown();
  result.value = null;
  revealed.value = false;
  copyFeedback.value = "";
}

function startCountdown(deadline: number): void {
  stopCountdown();
  const generation = ++countdownGeneration;
  remaining.value = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  countdownTimer = window.setInterval(() => {
    if (generation !== countdownGeneration) return;
    const left = deadline - Date.now();
    remaining.value = Math.max(0, Math.ceil(left / 1000));
    if (left <= 0) expireResult();
  }, 1000);
}

function expireResult(): void {
  if (!result.value) return;
  clearGenerated();
  notice.value = "生成结果已按时间自动清除。";
}

/** 读取/复制前按真实截止时间复核，不能只依赖可能被节流的计时器。 */
function ensureResultCurrent(): boolean {
  const current = result.value;
  if (!current) return false;
  if (Date.now() >= current.deadline) {
    expireResult();
    return false;
  }
  remaining.value = Math.max(0, Math.ceil((current.deadline - Date.now()) / 1000));
  return true;
}

function recheckCountdown(): void {
  const current = result.value;
  if (!current) return;
  const left = current.deadline - Date.now();
  remaining.value = Math.max(0, Math.ceil(left / 1000));
  if (left <= 0) expireResult();
}

/** 只是参数变了：终止在途、旧结果失效，但保留已输入的主密码。 */
function invalidateResultOnly(): void {
  if (!result.value && !busy.value) return;
  epoch += 1;
  terminateWorker("INVALIDATED", "参数已变化");
  clearGenerated();
  busy.value = false;
}

/** 清空秘密并终止任何在途计算；不清空 notice/error 与例外参数元数据。 */
function clearSecretsAndCancel(code: string, message: string): void {
  epoch += 1;
  cancelDerivations(code, message);
  terminateWorker(code, message);
  master.value = "";
  masterVisible.value = false;
  clearGenerated();
  busy.value = false;
}

function clearExceptionFileInput(): void {
  if (exceptionFileEl.value) exceptionFileEl.value.value = "";
}

function applyConfigChange(outcome: ExtensionLoadOutcome): void {
  profile.value = outcome.store.profile;
  corrupted.value = outcome.corrupted;
  storeError.value = outcome.error;
  currentProfileSignature = profileSignature(outcome.store.profile);
  epoch += 1;
  terminateWorker("CONFIG_CHANGED", "配置已变更");
  master.value = "";
  masterVisible.value = false;
  clearGenerated();
  busy.value = false;
  error.value = "";
  resetPolicyAndAccount();
  notice.value = "配置已变更，已清空主密码与结果，请重新输入";
}

function applyStoreOutcome(outcome: ExtensionLoadOutcome): void {
  if (disposed) return;
  const nextSig = profileSignature(outcome.store.profile);
  const changed = outcome.corrupted !== corrupted.value || nextSig !== currentProfileSignature;
  if (!changed) {
    profile.value = outcome.store.profile;
    corrupted.value = outcome.corrupted;
    storeError.value = outcome.error;
    currentProfileSignature = nextSig;
    return;
  }
  if (isGenerator.value && exceptionActive.value) {
    // 例外模式自包含：配置变化只更新展示，不清除例外参数、主密码或结果。
    profile.value = outcome.store.profile;
    corrupted.value = outcome.corrupted;
    storeError.value = outcome.error;
    currentProfileSignature = nextSig;
    return;
  }
  applyConfigChange(outcome);
}

async function handleStoreChanged(): Promise<void> {
  if (disposed) return;
  if (loading.value) {
    pendingStoreRefresh = true;
    return;
  }
  const seq = ++storeRefreshSeq;
  const outcome = await loadStore();
  if (disposed || seq !== storeRefreshSeq) return;
  if (loading.value) {
    pendingStoreRefresh = true;
    return;
  }
  applyStoreOutcome(outcome);
}

async function readActiveTab(): Promise<RawTabInfo | undefined> {
  try {
    return await queryActiveTab();
  } catch {
    return undefined;
  }
}

/** 当前标签页或自动站点上下文变化：清空输入与秘密并刷新快照。 */
function handleTabChanged(tab: RawTabInfo | undefined): void {
  epoch += 1;
  terminateWorker("TAB_CHANGED", "当前标签页或站点已变化");
  master.value = "";
  masterVisible.value = false;
  clearGenerated();
  busy.value = false;
  applyTabContext(tab);
  notice.value = "当前标签页或站点已变化，已清空输入，请重新确认后生成";
}

/** Popup 自动模式监听标签页切换、导航与关闭；手动模式不绑定当前 URL。 */
async function refreshTabContext(): Promise<void> {
  if (disposed || loading.value || !isPopup.value || siteMode.value !== "auto") return;
  const seq = ++tabRefreshSeq;
  const tab = await readActiveTab();
  if (disposed || seq !== tabRefreshSeq || siteMode.value !== "auto") return;
  const same = tabCtx.value ? compareSiteContext(tabCtx.value, tab).same : false;
  if (!same) handleTabChanged(tab);
}

function bindTabEvents(): void {
  if (!isPopup.value || typeof chrome === "undefined" || !chrome.tabs) return;
  const handler = () => {
    void refreshTabContext();
  };
  chrome.tabs.onActivated.addListener(handler);
  chrome.tabs.onUpdated.addListener(handler);
  chrome.tabs.onRemoved.addListener(handler);
  unbindTabEvents = () => {
    chrome.tabs.onActivated.removeListener(handler);
    chrome.tabs.onUpdated.removeListener(handler);
    chrome.tabs.onRemoved.removeListener(handler);
  };
}

/**
 * 页面隐藏/卸载时清除页面内秘密并终止计算。
 * dropException 为 true 时（pagehide/unmount）同时丢弃临时例外参数。
 */
function clearPageSecrets(dropException: boolean, code: string): void {
  epoch += 1;
  cancelDerivations(code, "页面已隐藏或卸载");
  terminateWorker(code, "页面已隐藏或卸载");
  master.value = "";
  masterVisible.value = false;
  clearGenerated();
  busy.value = false;
  if (dropException && isGenerator.value) {
    exceptionLoadSeq += 1;
    exceptionActive.value = false;
    exceptionMeta.value = null;
    exceptionNotes.value = [];
    clearExceptionFileInput();
  }
}

function onMasterInput(): void {
  copyFeedback.value = "";
  invalidateResultOnly();
}

function toggleReveal(): void {
  if (revealed.value) {
    revealed.value = false;
    return;
  }
  if (!ensureResultCurrent()) return;
  revealed.value = true;
}

function applyPolicyValue(next: PolicyDefaults): void {
  policy.length = next.length;
  policy.charset = next.charset;
  policy.requiredMask = next.requiredMask;
}

function resetPolicy(): void {
  const base = profile.value?.defaults;
  if (!base) return;
  policy.length = base.length;
  policy.charset = base.charset;
  policy.requiredMask = base.requiredMask;
  notice.value = "已恢复全局默认密码规则（仅作用于本次生成）。";
}

function onRevisionInput(event: Event): void {
  revisionInput.value = (event.target as HTMLInputElement).value;
  error.value = "";
  copyFeedback.value = "";
}

async function runDerive(): Promise<void> {
  if (busy.value) return;
  error.value = "";
  if (!canGenerate.value) {
    if (exceptionActive.value && !exceptionMeta.value) {
      error.value = "请先导入完整的例外参数文件";
    } else if (!exceptionActive.value && corrupted.value) {
      error.value = "本地配置损坏，无法生成密码";
    } else if (!exceptionActive.value && !profile.value) {
      error.value = "尚无全局配置，无法生成密码";
    } else if (!exceptionActive.value && policyErrors.value.length > 0) {
      error.value = policyErrors.value[0] ?? "密码规则无效";
    } else if (!exceptionActive.value && revisionError.value) {
      error.value = revisionError.value;
    } else if (isPopup.value && siteMode.value === "auto" && (!tabCtx.value || !tabCtx.value.autoOk)) {
      error.value = "当前标签页无法自动识别站点，请切换为手动输入站点标识";
    } else if (isPopup.value && needsSiteConfirm.value) {
      error.value = "请先确认站点标识后再生成";
    } else if (!effectiveSiteId.value) {
      error.value = isPopup.value ? "请填写手动站点标识" : "请填写站点标识";
    } else if (!effectiveParams.value.saltB64) {
      error.value = "缺少配置中的 Salt";
    } else {
      error.value = "当前不可生成";
    }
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
  const params = effectiveParams.value;
  if (!exceptionActive.value) {
    if (!revisionParse.value.ok) {
      error.value = revisionParse.value.error;
      return;
    }
    if (policyErrors.value.length > 0) {
      error.value = policyErrors.value[0] ?? "密码规则无效";
      return;
    }
  }
  try {
    b64urlDecodeStrict(params.saltB64);
  } catch {
    error.value = "配置中的 Salt 不是合法的 base64url";
    return;
  }

  const requestEpoch = ++epoch;
  const requestSignature = paramsSignature.value;
  busy.value = true;
  notice.value = "";
  stopCountdown();
  clearGenerated();
  try {
    // 默认模式生成前复核存储：配置已变化时不允许继续使用旧快照。
    if (!exceptionActive.value) {
      const fresh = await loadStore();
      if (requestEpoch !== epoch) return;
      if (fresh.corrupted !== corrupted.value || profileSignature(fresh.store.profile) !== currentProfileSignature) {
        applyConfigChange(fresh);
        return;
      }
    }
    // Popup 自动模式生成前复核标签页与自动站点上下文；手动模式不绑定 URL。
    if (isPopup.value && siteMode.value === "auto") {
      const tab = await readActiveTab();
      if (requestEpoch !== epoch) return;
      const same = tabCtx.value ? compareSiteContext(tabCtx.value, tab).same : false;
      if (!same) {
        handleTabChanged(tab);
        return;
      }
    }
    if (requestEpoch !== epoch) return;
    const derived = await derivePassword({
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
    // Popup 自动模式在展示结果前再次复核标签页，防止派生期间目标页重定向或切换。
    if (isPopup.value && siteMode.value === "auto") {
      const freshTab = await readActiveTab();
      if (requestEpoch !== epoch) return;
      const same = tabCtx.value ? compareSiteContext(tabCtx.value, freshTab).same : false;
      if (!same) {
        handleTabChanged(freshTab);
        return;
      }
    }
    const deadline = Date.now() + RESULT_TTL_MS;
    result.value = {
      password: derived.password,
      deadline,
      paramsSignature: requestSignature,
      profileSignature: exceptionActive.value ? null : currentProfileSignature,
      source: params.source,
    };
    revealed.value = false;
    copyFeedback.value = "";
    startCountdown(deadline);
  } catch (err) {
    if (requestEpoch !== epoch) return;
    error.value = err instanceof OnePassError ? err.message : (err as Error).message;
  } finally {
    // 只有本请求仍是最新请求时才清理 busy 与主密码；被取消/作废的请求已由调用方清理。
    if (requestEpoch === epoch) {
      busy.value = false;
      terminateWorker("SETTLED", "派生结束，已终止 Worker");
      master.value = "";
      masterVisible.value = false;
    }
  }
}

function cancel(): void {
  if (!busy.value) return;
  epoch += 1;
  cancelDerivations("CANCELLED", "派生已取消");
  terminateWorker("CANCELLED", "已取消生成");
  master.value = "";
  masterVisible.value = false;
  clearGenerated();
  busy.value = false;
  error.value = "";
  notice.value = "已取消生成";
}

function clearResult(): void {
  epoch += 1;
  terminateWorker("CLEARED", "结果已清除");
  master.value = "";
  masterVisible.value = false;
  clearGenerated();
  busy.value = false;
}

async function copyPassword(): Promise<void> {
  error.value = "";
  copyFeedback.value = "";
  if (!ensureResultCurrent()) return;
  const target = result.value;
  if (!target) return;
  const startEpoch = epoch;

  // 默认模式复制前复核配置。
  if (target.source === "default") {
    const fresh = await loadStore();
    if (startEpoch !== epoch || result.value !== target) return;
    const freshSig = profileSignature(fresh.store.profile);
    if (
      fresh.corrupted !== corrupted.value ||
      freshSig !== currentProfileSignature ||
      freshSig !== target.profileSignature
    ) {
      applyConfigChange(fresh);
      return;
    }
  }
  // Popup 自动模式复制前复核标签页；手动模式不绑定 URL。
  if (isPopup.value && siteMode.value === "auto") {
    const tab = await readActiveTab();
    if (startEpoch !== epoch || result.value !== target) return;
    const same = tabCtx.value ? compareSiteContext(tabCtx.value, tab).same : false;
    if (!same) {
      handleTabChanged(tab);
      return;
    }
  }
  if (startEpoch !== epoch || result.value !== target) return;
  if (!ensureResultCurrent()) return;
  if (result.value !== target) return;

  const password = target.password;
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      throw new Error("当前环境不支持剪贴板写入");
    }
    await navigator.clipboard.writeText(password);
  } catch (err) {
    if (startEpoch !== epoch || result.value !== target) return;
    const message = err instanceof Error ? err.message : String(err);
    copyFeedback.value = "";
    error.value = `复制失败：${message} 请再次点击复制或手动选择复制`;
    return;
  }
  if (startEpoch !== epoch || result.value !== target) return;
  if (Date.now() >= target.deadline) {
    expireResult();
    return;
  }
  copyFeedback.value = "已复制密码";
}

async function onExceptionFileChange(event: Event): Promise<void> {
  if (!isGenerator.value) return;
  const inputEl = event.target as HTMLInputElement;
  const file = inputEl.files && inputEl.files.length > 0 ? inputEl.files[0] : null;
  // 立即清空，保证再次选择同一文件也能触发 change。
  inputEl.value = "";
  if (!file) return;
  const seq = ++exceptionLoadSeq;
  error.value = "";
  try {
    const text = await readTextFile(file, EXCEPTION_MAX_BYTES);
    if (disposed || seq !== exceptionLoadSeq) return;
    const parsed = parseExceptionMetadata(text);
    if (disposed || seq !== exceptionLoadSeq) return;
    exceptionActive.value = true;
    exceptionMeta.value = parsed.metadata as ExceptionMeta;
    exceptionNotes.value = Array.isArray(parsed.notes) ? (parsed.notes as string[]) : [];
    error.value = "";
    notice.value =
      exceptionNotes.value.length > 0
        ? `例外参数校验通过。${exceptionNotes.value.join(" ")}`
        : "例外参数校验通过，将使用其自包含参数生成。";
    // 成功导入后立即清空主密码与旧结果并终止在途计算。
    clearSecretsAndCancel("INVALIDATED", "例外参数已更新");
  } catch (err) {
    if (disposed || seq !== exceptionLoadSeq) return;
    // 失败时退出例外模式，避免保留旧参数造成来源混淆。
    exceptionActive.value = false;
    exceptionMeta.value = null;
    exceptionNotes.value = [];
    clearSecretsAndCancel("INVALIDATED", "例外参数无效");
    notice.value = "";
    error.value = `例外参数无效：${err instanceof Error ? err.message : String(err)}`;
  }
}

function exitException(): void {
  exceptionLoadSeq += 1;
  clearSecretsAndCancel("INVALIDATED", "退出例外模式");
  exceptionActive.value = false;
  exceptionMeta.value = null;
  exceptionNotes.value = [];
  clearExceptionFileInput();
  siteConfirmed.value = false;
  error.value = "";
  if (profile.value) {
    resetPolicyAndAccount();
    notice.value = "已退出例外模式：例外参数已清除，恢复使用当前全局配置。";
  } else {
    notice.value = "已退出例外模式：例外参数已清除；当前没有全局配置。";
  }
}

function exportException(): void {
  error.value = "";
  notice.value = "";
  try {
    let params: {
      saltB64: string;
      siteId: string;
      accountId: string;
      revision: number;
      length: number;
      charset: string;
      requiredMask: number;
    };
    if (exceptionActive.value && exceptionMeta.value) {
      const meta = exceptionMeta.value;
      params = {
        saltB64: meta.profileSalt,
        siteId: meta.siteId,
        accountId: meta.accountId,
        revision: meta.revision,
        length: meta.length,
        charset: meta.charset,
        requiredMask: meta.requiredMask,
      };
    } else {
      if (!profile.value || corrupted.value) {
        error.value = "当前没有可导出的有效参数（缺少活动配置的 Salt）";
        return;
      }
      if (!profile.value.saltB64) {
        error.value = "当前没有可导出的有效参数（缺少活动配置的 Salt）";
        return;
      }
      try {
        b64urlDecodeStrict(profile.value.saltB64);
      } catch {
        error.value = "配置中的 Salt 不是合法的 base64url";
        return;
      }
      const siteId = siteInput.value.trim();
      if (!siteId) {
        error.value = "当前没有可导出的有效参数（缺少站点标识）";
        return;
      }
      if (!revisionParse.value.ok) {
        error.value = revisionParse.value.error;
        return;
      }
      if (policyErrors.value.length > 0) {
        error.value = policyErrors.value[0] ?? "密码规则无效，无法导出";
        return;
      }
      params = {
        saltB64: profile.value.saltB64,
        siteId,
        accountId: accountId.value,
        revision: revisionParse.value.value,
        length: policy.length,
        charset: policy.charset,
        requiredMask: policy.requiredMask,
      };
    }
    const doc = buildExceptionDocument(params, APP_VERSION);
    const filename = `onepass-exception-${safeFileSegment(params.siteId || "site", "site")}.json`;
    downloadText(filename, JSON.stringify(doc, null, 2));
    notice.value = "已导出当前完整参数（不是生成历史）；请保存在外部，丢失后只能凭完整输入重建。";
  } catch (err) {
    error.value = `导出失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

function onVisibilityChange(): void {
  if (document.visibilityState === "hidden") {
    clearPageSecrets(false, "PAGE_HIDDEN");
  } else {
    recheckCountdown();
  }
}

function onPageHide(): void {
  clearPageSecrets(true, "PAGE_HIDE");
}

function onPageShow(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  void loadInitialView(true);
}

async function loadInitialView(showRestoreNotice: boolean): Promise<void> {
  storeRefreshSeq += 1;
  if (showRestoreNotice) {
    // bfcache 恢复：先确保页面内没有残留秘密，再重新载入配置与标签页上下文。
    clearPageSecrets(true, "PAGE_RESTORE");
    error.value = "";
  }
  loading.value = true;
  try {
    const [outcome, tab] = await Promise.all([
      loadStore(),
      isPopup.value ? readActiveTab() : Promise.resolve<RawTabInfo | undefined>(undefined),
    ]);
    if (disposed) return;
    profile.value = outcome.store.profile;
    corrupted.value = outcome.corrupted;
    storeError.value = outcome.error;
    currentProfileSignature = profileSignature(outcome.store.profile);
    if (isGenerator.value) {
      exceptionLoadSeq += 1;
      exceptionActive.value = false;
      exceptionMeta.value = null;
      exceptionNotes.value = [];
      clearExceptionFileInput();
    }
    resetPolicyAndAccount();
    if (isPopup.value) applyTabContext(tab);
    if (showRestoreNotice) notice.value = "页面从后台恢复；主密码与上一个结果已清除，请重新输入。";
    loading.value = false;
    await nextTick();
    if (disposed) return;
    // 只有配置已加载且有效站点标识非空时才聚焦主密码，避免抢焦点。
    if (profile.value && !corrupted.value && effectiveSiteId.value && !exceptionActive.value) {
      masterInputEl.value?.focus();
    }
  } catch (err) {
    if (disposed) return;
    profile.value = null;
    corrupted.value = true;
    storeError.value = `读取配置失败：${(err as Error).message}`;
    currentProfileSignature = null;
    loading.value = false;
  }
}

watch(paramsSignature, () => {
  copyFeedback.value = "";
  invalidateResultOnly();
});

watch(
  () => `${siteMode.value}\u0000${effectiveSiteId.value}`,
  () => {
    siteConfirmed.value = false;
  },
);

onMounted(() => {
  void restrictStorageAccess();
  bindTabEvents();
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  unsubscribeStore = subscribeStore(() => {
    void handleStoreChanged();
  });
  void loadInitialView(false).then(() => {
    if (!disposed && pendingStoreRefresh && !loading.value) {
      pendingStoreRefresh = false;
      void handleStoreChanged();
    }
  });
});

onBeforeUnmount(() => {
  disposed = true;
  unbindTabEvents?.();
  unbindTabEvents = null;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("pagehide", onPageHide);
  window.removeEventListener("pageshow", onPageShow);
  unsubscribeStore?.();
  unsubscribeStore = null;
  clearPageSecrets(true, "UNMOUNT");
});
</script>

<template>
  <div class="stack" data-testid="generate-panel">
    <div v-if="loading" class="flex items-center gap-2 text-[13px] text-muted" data-testid="ext-loading">
      正在加载配置…
    </div>

    <template v-else>
      <!-- 配置状态：存在配置时展示名称与完整指纹 -->
      <section v-if="profile" class="flex flex-col gap-0.5 border-b border-line pb-2.5">
        <p class="text-[12px] text-muted">当前全局配置</p>
        <p class="text-[14px] font-medium break-all" data-testid="profile-name">{{ profile.name }}</p>
        <p class="mono text-[11.5px] leading-relaxed text-muted break-all" data-testid="profile-fingerprint">{{ profile.fingerprint }}</p>
      </section>
      <section
        v-else-if="corrupted && !exceptionActive"
        class="notice-danger flex flex-col gap-2"
        data-testid="corrupted-panel"
        role="alert"
      >
        <p class="flex items-start gap-2 text-[13px] font-medium">
          <Icon name="alert" :size="17" class="mt-0.5 shrink-0" />
          <span>本地配置损坏，无法生成密码</span>
        </p>
        <p class="text-[12.5px] leading-relaxed">
          {{ storeError || "扩展本地配置无法通过校验。" }}
          为避免覆盖原始数据，本页不会写入或自动修复配置；请前往设置页导出原始数据或恢复备份。
        </p>
        <button type="button" class="btn-ghost btn-sm self-start" @click="requestOpenSettings">
          前往设置处理
        </button>
      </section>
      <section v-else-if="!exceptionActive" class="notice-info flex flex-col gap-2" data-testid="no-profile">
        <p class="text-[13px] leading-relaxed">
          <template v-if="isGenerator">
            尚无全局配置，请到设置页创建/导入，或导入完整参数文件临时生成
          </template>
          <template v-else>尚无全局配置，请到设置页创建或导入全局配置后再生成。</template>
        </p>
        <button type="button" class="btn-ghost btn-sm self-start" @click="requestOpenSettings">前往设置</button>
      </section>

      <!-- 错误与非错误提示 -->
      <p
        v-if="displayError"
        class="notice-danger text-[12.5px] leading-relaxed"
        data-testid="ext-error"
        role="alert"
      >{{ displayError }}</p>
      <p
        v-if="notice"
        class="notice-info text-[12.5px] leading-relaxed"
        data-testid="ext-notice"
        role="status"
      >{{ notice }}</p>

      <!-- 完整参数（仅 Generator，始终可用） -->
      <section v-if="isGenerator" class="flex flex-col gap-2 border-t border-line pt-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-[13px] font-medium">完整参数（例外模式）</span>
          <button
            type="button"
            class="btn-quiet"
            data-testid="exception-export"
            @click="exportException"
          >
            <Icon name="download" :size="15" /> 导出当前完整参数
          </button>
        </div>
        <label class="field">
          <span class="label text-[12.5px]">导入完整参数文件（JSON，≤ 8 KiB）</span>
          <input
            ref="exceptionFileEl"
            class="block w-full text-[12.5px] text-muted"
            type="file"
            accept=".json,application/json"
            data-testid="exception-import-file"
            @change="onExceptionFileChange"
          />
        </label>
        <template v-if="exceptionActive && exceptionMeta">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge badge-warn" data-testid="exception-badge">例外参数</span>
            <span class="text-[12px] text-muted">参数由文件自包含，不写回全局配置，也不保存到存储。</span>
          </div>
          <p class="notice-warn text-[12.5px] leading-relaxed" data-testid="exception-source-note">{{ exceptionSourceNote }}</p>
          <dl class="kv surface px-3" data-testid="exception-params-summary">
            <div class="kv-row">
              <dt class="kv-k">站点标识（原样）</dt>
              <dd class="kv-v mono whitespace-pre-wrap">{{ exceptionMeta.siteId }}</dd>
            </div>
            <div class="kv-row">
              <dt class="kv-k">账号</dt>
              <dd class="kv-v mono whitespace-pre-wrap">{{ exceptionMeta.accountId || "（空）" }}</dd>
            </div>
            <div class="kv-row">
              <dt class="kv-k">轮换编号</dt>
              <dd class="kv-v mono">{{ exceptionMeta.revision }}</dd>
            </div>
            <div class="kv-row">
              <dt class="kv-k">长度</dt>
              <dd class="kv-v mono">{{ exceptionMeta.length }}</dd>
            </div>
            <div class="kv-row">
              <dt class="kv-k">密码规则摘要</dt>
              <dd class="kv-v">{{ exceptionPolicySummary }}</dd>
            </div>
            <div class="kv-row">
              <dt class="kv-k">字符集（精确）</dt>
              <dd class="kv-v mono whitespace-pre-wrap">{{ exceptionMeta.charset }}</dd>
            </div>
            <div class="kv-row">
              <dt class="kv-k">必含掩码</dt>
              <dd class="kv-v mono">{{ exceptionMeta.requiredMask }}</dd>
            </div>
          </dl>
          <button
            type="button"
            class="btn-ghost btn-sm self-start"
            data-testid="exception-exit"
            @click="exitException"
          >
            退出例外模式
          </button>
        </template>
        <p v-else class="help">
          导入后可临时用这段自包含参数生成密码；参数只在当前页面内存中使用，页面离开时丢弃。
        </p>
      </section>

      <!-- 主生成区域：无配置且非例外模式时不渲染表单 -->
      <template v-if="showForm">
        <form class="flex flex-col gap-3.5" data-testid="generate-form" novalidate @submit.prevent="runDerive">
        <!-- 站点区（例外模式下隐藏） -->
        <section v-if="!exceptionActive && isGenerator" class="flex flex-col gap-1.5">
          <label class="field">
            <span class="label">手动站点标识</span>
            <input
              v-model="siteInput"
              class="input"
              type="text"
              autocomplete="off"
              spellcheck="false"
              placeholder="例如 github.com"
              data-testid="site-input"
              @change="focusMasterAfterSiteInput"
            />
          </label>
          <p class="text-[12.5px] text-muted">
            最终站点标识：
            <span class="mono text-ink break-all" data-testid="site-id-display">{{ effectiveSiteId || "—" }}</span>
          </p>
          <p class="notice-warn text-[12.5px] leading-relaxed" data-testid="site-manual-note">
            手动标识（未验证目标网站）：完整生成页不读取当前标签页地址，请自行确认站点标识；填错会得到不同的密码。
          </p>
        </section>

        <section v-else-if="!exceptionActive && isPopup" class="flex flex-col gap-2">
          <p class="text-[12.5px] text-muted">
            最终站点标识：
            <span class="mono text-ink break-all" data-testid="site-id-display">{{ effectiveSiteId || "—" }}</span>
          </p>
          <template v-if="siteMode === 'auto'">
            <div class="surface flex flex-col gap-1.5 px-3 py-2.5">
              <div class="flex items-center justify-between gap-2">
                <p class="min-w-0 text-[12.5px] text-muted">
                  当前页面主机：
                  <span class="mono text-ink break-all" data-testid="site-host">{{ tabCtx?.host || "—" }}</span>
                </p>
                <button
                  type="button"
                  class="shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-brand transition-colors hover:bg-primary-soft"
                  data-testid="site-mode-manual"
                  @click="switchToManual"
                >
                  手动输入站点标识
                </button>
              </div>
              <p
                v-if="tabCtx?.message"
                class="text-[12px] leading-relaxed text-muted"
                data-testid="site-description"
              >
                {{ tabCtx.message }}
              </p>
              <div v-if="needsSiteConfirm" class="notice-warn flex flex-col gap-2" data-testid="site-confirm-note">
                <p class="text-[12.5px] leading-relaxed">{{ siteConfirmText }}</p>
                <button
                  type="button"
                  class="btn-ghost btn-sm self-start"
                  data-testid="site-confirm"
                  @click="confirmSite"
                >
                  确认使用「{{ effectiveSiteId }}」
                </button>
              </div>
            </div>
          </template>
          <template v-else>
            <label class="field">
              <span class="label">手动站点标识</span>
              <input
                v-model="manualSiteId"
                class="input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="例如 github.com"
                data-testid="manual-site-input"
                @change="focusMasterAfterSiteInput"
              />
            </label>
            <p class="notice-warn text-[12.5px] leading-relaxed" data-testid="site-manual-note">
              手动标识（未验证目标网站）：请自行确认站点标识与目标网站一致；填错会得到不同的密码。
            </p>
            <p
              v-if="tabCtx?.message"
              class="text-[12px] leading-relaxed text-muted"
              data-testid="site-description"
            >
              {{ tabCtx.message }}
            </p>
            <div v-if="tabCtx?.autoOk">
              <button type="button" class="btn-quiet" data-testid="site-mode-auto" @click="switchToAuto">
                恢复自动识别（{{ tabCtx.host || "当前标签页" }}）
              </button>
            </div>
          </template>
          <p
            v-if="tabCtx?.insecure"
            class="notice-warn text-[12.5px] leading-relaxed"
            data-testid="site-http-warning"
          >
            当前页面通过 HTTP 访问，连接不安全；请确认是否信任该页面后再生成。
          </p>
        </section>

          <label class="field">
            <span class="label">主密码</span>
            <span class="relative block">
              <input
                ref="masterInputEl"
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
            <span class="help">
              本地记忆主密码：关闭、取消、切换页面或离开本页即清除；只在当前页面内存中使用，不写入存储。
            </span>
          </label>

          <template v-if="!exceptionActive">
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
                  <span class="fold-summary" data-testid="policy-summary">{{ policySummaryText }}</span>
                  <Icon name="chevron-down" :size="16" :class="policyOpen ? 'rotate-180' : ''" />
                </span>
              </button>
              <div v-if="policyOpen" id="rules-panel" class="mt-2 flex flex-col gap-3 pb-1">
                <PolicyEditor
                  :model-value="policyValue"
                  :defaults="profileDefaults"
                  compact
                  @update:model-value="applyPolicyValue"
                  @reset="resetPolicy"
                />
                <p class="help">仅影响本次生成，不写回全局配置。</p>
              </div>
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
                  <span class="fold-summary">{{ accountSummaryText }}</span>
                  <Icon name="chevron-down" :size="16" :class="accountOpen ? 'rotate-180' : ''" />
                </span>
              </button>
              <div v-if="accountOpen" id="account-panel" class="mt-2 flex flex-col gap-3 pb-1">
                <label class="field">
                  <span class="label">账号（可选）</span>
                  <input
                    v-model="accountId"
                    class="input"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="同一网站的不同登录名"
                    data-testid="account-input"
                  />
                  <span class="help">不同账号得到不同密码，不需要新建配置。</span>
                </label>
                <label class="field">
                  <span class="label">密码轮换编号</span>
                  <input
                    :value="revisionInput"
                    class="input h-11 w-40 text-center font-mono"
                    type="number"
                    min="0"
                    max="4294967295"
                    step="1"
                    inputmode="numeric"
                    autocomplete="off"
                    aria-label="密码轮换编号"
                    data-testid="revision-input"
                    @input="onRevisionInput"
                  />
                  <span class="help">
                    0–4294967295 的整数；轮换编号只参与派生，不代表网站密码已经修改；改回编号即可复现。
                  </span>
                </label>
              </div>
            </div>
          </template>

          <!-- 单一主操作 -->
          <div class="mt-0.5 flex flex-col gap-2">
            <button
              v-if="busy"
              type="button"
              class="btn-ghost btn-block h-11"
              data-testid="cancel-button"
              @click="cancel"
            >
              取消生成
            </button>
            <button
              v-else
              type="submit"
              class="btn-primary btn-block"
              :disabled="!canGenerate"
              data-testid="generate-button"
            >
              生成密码
            </button>
            <p v-if="!busy && !canGenerate && disabledReason" class="text-[12.5px] leading-relaxed text-muted">
              {{ disabledReason }}
            </p>
          </div>
        </form>

        <!-- 结果：独立浅色次级表面，隐藏时不渲染真实密码 -->
        <div
          v-if="result"
          class="surface flex flex-col gap-2 p-3.5"
          data-testid="result-panel"
          aria-live="polite"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-[12.5px] font-medium text-muted">
              生成结果
              <span v-if="result.source === 'exception'" class="badge badge-warn">例外参数</span>
            </span>
            <span class="text-[12px] text-muted" data-testid="result-remaining">剩余 {{ remaining }} 秒</span>
          </div>
          <code class="pw-value block text-center" data-testid="generated-password">{{
            revealed ? result.password : maskedPassword
          }}</code>
          <div class="flex flex-wrap items-center justify-center gap-1.5">
            <button
              type="button"
              class="btn-ghost btn-sm"
              :aria-label="revealed ? '隐藏密码' : '显示密码'"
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
            <button type="button" class="btn-quiet" data-testid="clear-result" @click="clearResult">
              清除结果
            </button>
          </div>
          <p
            v-if="copyFeedback"
            class="text-center text-[12.5px] text-ok"
            data-testid="copy-feedback"
            role="status"
          >
            {{ copyFeedback }}
          </p>
          <p class="text-center text-[12px] text-muted">结果不会写入本机存储，120 秒后自动清除。</p>
        </div>
      </template>
    </template>
  </div>
</template>
