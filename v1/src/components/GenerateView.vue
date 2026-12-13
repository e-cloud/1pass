<script setup lang="ts">
/**
 * 生成页（Stage 4 T02/T04/T05/T07）。
 *
 * 模型：全局 Profile 只提供默认规则与 Salt；网站、账号、修订号与本次规则都是页面内临时状态。
 * 换站不需要创建/归档任何配置；只有例外元数据（特殊策略、多账号之外的恢复场景）才引入额外 Salt。
 *
 * 安全生命周期保持 Stage 3 已验证的行为：一次性 Worker、迟到消息丢弃、成功/失败/取消后终止，
 * 主密码不落任何持久化存储，结果默认遮蔽并自动清除。
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { activeProfile, clearGenerated, downloadText, resolveMigration, setNotice, setProfile, state } from "../lib/state";
import { buildGlobalProfile, fixedKdfLabel, APP_VERSION } from "../lib/profile";
import { derivePassword, cancelDerivations, terminateWorker } from "../lib/argon2";
import { parseExceptionMetadata } from "../lib/exception.mjs";
import { b64urlDecodeStrict, PRESETS, OnePassError } from "../crypto/protocol.mjs";
import { policySummary as describePolicy } from "../lib/policy.mjs";
import { suggest, describeSuggestion } from "../lib/domain";
import { validateEditor } from "../lib/policy.mjs";
import PolicyEditor from "./PolicyEditor.vue";

const profile = computed(() => activeProfile());
const master = ref("");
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
  if (!form.siteInput.trim()) return "输入网站地址后自动识别（只会取 eTLD+1，不含路径与查询串）";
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

function copyToClipboard(text: string): void {
  if (!navigator.clipboard?.writeText) {
    error.value = "当前环境不支持剪贴板写入，请手动复制。";
    return;
  }
  void navigator.clipboard
    .writeText(text)
    .then(() => {
      copyFeedback.value = "已复制到剪贴板";
    })
    .catch((err: Error) => {
      error.value = `复制失败：${err.message}`;
    });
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
  policyOpen.value = false;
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
  setNotice("已导出例外元数据；请保存在外部（如 KeePass 条目附件），丢失后只能凭完整输入重建。");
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
    setNotice("已创建全局配置（Salt 为本地随机生成并保存）。");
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
  <section class="card generate" data-testid="generate-panel">
    <!-- 迁移待确认 -->
    <div v-if="state.store.migration.pending" class="banner danger" data-testid="migration-panel">
      <p><strong>检测到多份可用的旧版配置，需要你先做一次选择：</strong></p>
      <ul>
        <li v-for="note in state.store.migration.notes" :key="note">{{ note }}</li>
      </ul>
      <div class="row">
        <button type="button" class="primary" data-testid="migration-use-candidate" @click="chooseMigration(true)">
          用候选旧配置的 Salt 与默认规则
        </button>
        <button type="button" class="ghost" data-testid="migration-start-empty" @click="chooseMigration(false)">
          从空配置开始
        </button>
      </div>
      <p class="muted small">旧配置原文全部保留在“设置 → 历史数据”，可逐条导出；本步骤不会删除任何数据。</p>
    </div>

    <!-- 没有全局配置 -->
    <div v-else-if="!profile && !exceptionActive" class="empty" data-testid="no-profile">
      <h2>还没有全局配置</h2>
      <p class="muted">OnePass 使用一份固定的全局配置生成密码；先创建或恢复它，或直接用例外元数据恢复单个密码。</p>
      <div class="row">
        <button type="button" class="primary" data-testid="create-profile" @click="createFirstProfile">创建全局配置</button>
        <button type="button" class="ghost" data-testid="exception" @click="openException">用例外元数据恢复密码</button>
      </div>
    </div>

    <template v-else>
      <header class="gen-head">
        <div>
          <h2>生成密码</h2>
          <p class="muted small" data-testid="profile-status">
            当前配置：{{ profile?.name ?? "（例外模式）" }} · 指纹 {{ profile?.fingerprint ?? "-" }} ·
            {{ fixedKdfLabel() }}
          </p>
        </div>
        <span v-if="exceptionActive" class="badge warn" data-testid="exception-badge">例外模式（Salt 覆盖）</span>
      </header>

      <!-- 例外模式 -->
      <div v-if="exceptionActive" class="exception-box" data-testid="exception-panel">
        <p class="muted small">
          例外元数据是自包含的：Salt、Site ID、账号、修订号与密码规则都来自元数据本身，不会与全局配置混合。
        </p>
        <textarea
          v-model="exceptionText"
          rows="6"
          spellcheck="false"
          placeholder="粘贴例外元数据 JSON（protocol / profileSalt / siteId / accountId / revision / length / charset / requiredMask）"
          data-testid="exception-json"
        />
        <p v-if="exceptionError" class="error" data-testid="exception-error">{{ exceptionError }}</p>
        <div class="row">
          <button type="button" class="primary" data-testid="exception-generate" @click="parseAndGenerate">校验并生成</button>
          <button type="button" class="ghost" data-testid="exception-exit" @click="closeException">退出例外模式</button>
        </div>
      </div>

      <template v-else>
        <div class="field">
          <label for="site-input">网站地址</label>
          <input
            id="site-input"
            v-model="form.siteInput"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="例如 example.com 或 https://login.example.com/path"
            data-testid="site-input"
          />
          <p class="muted small" data-testid="site-suggestion">{{ suggestionText }}</p>
        </div>

        <div class="field">
          <span class="label">Site ID</span>
          <div class="row">
            <label class="radio">
              <input type="radio" :checked="siteMode === 'auto'" data-testid="site-mode-auto" @change="toggleSiteMode('auto')" />
              自动识别
            </label>
            <label class="radio">
              <input type="radio" :checked="siteMode === 'manual'" data-testid="site-mode-manual" @change="toggleSiteMode('manual')" />
              手动指定
            </label>
          </div>
          <input
            v-if="siteMode === 'manual'"
            v-model="manualSiteId"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="手动输入参与计算的 Site ID"
            data-testid="site-id-manual"
          />
          <p class="muted small" data-testid="site-id-display">
            实际参与计算：<code>{{ effective.siteId || "（空）" }}</code>
          </p>
        </div>

        <div class="row wrap">
          <label class="field inline">
            <span>账号（可选）</span>
            <input v-model="form.accountId" type="text" autocomplete="off" spellcheck="false" data-testid="account-input" />
          </label>
          <label class="field inline">
            <span>密码修订号（Revision）</span>
            <span class="revision">
              <button type="button" class="ghost" data-testid="revision-dec" @click="adjustRevision(-1)">−</button>
              <input
                :value="form.revision"
                type="number"
                min="0"
                max="2147483647"
                step="1"
                data-testid="revision-input"
                @input="onRevisionInput"
              />
              <button type="button" class="ghost" data-testid="revision-inc" @click="adjustRevision(1)">+</button>
            </span>
          </label>
        </div>
        <p class="muted small">
          修订号用于密码轮换：保持其它参数不变，改一个编号就能得到另一组密码；改回原编号可复现原密码。
          它不改变 KDF 参数，也不会自动递增。
        </p>

        <div class="field">
          <div class="row space">
            <span class="label">密码规则（仅本次）</span>
            <button type="button" class="ghost" data-testid="policy-toggle" @click="policyOpen = !policyOpen">
              {{ policyOpen ? "收起" : "调整规则" }}
            </button>
          </div>
          <p class="muted small" data-testid="policy-summary">{{ policySummary }}</p>
          <PolicyEditor
            v-if="policyOpen"
            :model-value="policyValue"
            :defaults="defaults ?? undefined"
            @update:model-value="applyPolicyValue"
            @reset="resetPolicy"
          />
          <ul v-if="policyErrors.length > 0" class="errors" data-testid="policy-errors-main">
            <li v-for="item in policyErrors" :key="item">{{ item }}</li>
          </ul>
        </div>

        <details class="details">
          <summary>高级（协议参数与指纹）</summary>
          <p class="muted small" data-testid="kdf-info">KDF：{{ fixedKdfLabel() }}</p>
          <p class="muted small">profileSalt：<code>{{ profile?.saltB64 }}</code></p>
          <p class="muted small">配置指纹：<code>{{ profile?.fingerprint }}</code></p>
        </details>
      </template>

      <div class="field">
        <label for="master">主密码</label>
        <input
          id="master"
          v-model="master"
          type="password"
          autocomplete="off"
          spellcheck="false"
          data-testid="master-input"
          @input="onMasterInput"
        />
        <p class="muted small">主密码只在当前页面内存中使用；生成结束、取消或页面离开后立即清空，不写入任何存储。</p>
      </div>

      <div class="row">
        <button type="button" class="primary" :disabled="busy || !canGenerate" data-testid="generate-button" @click="runDerive">
          {{ busy ? "生成中…" : "生成密码" }}
        </button>
        <button v-if="busy" type="button" class="ghost" data-testid="cancel-button" @click="cancel">取消</button>
        <button type="button" class="ghost" data-testid="export-exception" @click="exportException">
          导出当前参数（例外元数据）
        </button>
        <button v-if="!exceptionActive" type="button" class="ghost" data-testid="open-exception" @click="openException">
          例外元数据…
        </button>
      </div>

      <p v-if="error" class="error" data-testid="generate-error">{{ error }}</p>
      <p v-if="copyFeedback" class="ok small" data-testid="copy-feedback">{{ copyFeedback }}</p>

      <div v-if="state.generated" class="result" data-testid="result-panel">
        <div class="row space">
          <code
            class="password"
            data-testid="generated-password"
            :data-password="state.generated.password"
            :data-source="state.generated.source"
          >{{ revealed ? state.generated.password : masked }}</code>
          <div class="row">
            <button type="button" class="ghost" data-testid="toggle-visibility" @click="revealed = !revealed">
              {{ revealed ? "隐藏" : "显示" }}
            </button>
            <button type="button" class="ghost" data-testid="copy-password" @click="copyToClipboard(state.generated.password)">
              复制
            </button>
            <button type="button" class="ghost" data-testid="clear-result" @click="clearResult">清除</button>
          </div>
        </div>
        <p class="muted small">
          来源：{{ state.generated.source === "exception" ? "例外元数据" : "全局配置" }} · Site ID
          <code>{{ state.generated.siteId }}</code> · 账号 <code>{{ state.generated.accountId || "（空）" }}</code> ·
          revision {{ state.generated.revision }} · {{ state.generated.elapsedMs.toFixed(0) }} ms ·
          {{ remaining }}s 后自动清除
        </p>
      </div>
    </template>
  </section>
</template>
