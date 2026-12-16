<script setup lang="ts">
/**
 * 扩展设置页：全局配置管理（创建/导入/导出/移除/默认规则）、V1 全局配置双向交换、
 * 自动备份下载与损坏数据显式恢复。
 *
 * 并发约定：
 *   - 页面只显示本页加载（或显式重新加载）得到的快照；外部存储变化只标记 stale，不自动刷新显示；
 *   - 每次写操作在用户操作开始时捕获当前显示的 token，由共享存储库在 Web Lock 内比较并拒绝陈旧写入；
 *   - 写操作成功后显式 refreshStore 更新快照并清除 stale。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import PolicyEditor from "../../../v1/src/components/PolicyEditor.vue";
import Icon from "../../../v1/src/components/Icon.vue";
import { defaultPolicy, policySummary, validateEditor } from "../../../v1/src/lib/policy.mjs";
import {
  APP_VERSION,
  MAX_IMPORT_BYTES,
  PROTOCOL_ID,
  exportGlobalDocument,
  type GlobalProfile,
  type PolicyDefaults,
} from "../../../v1/src/lib/profile";
import {
  EXT_BACKUP_PREFIX,
  createProfile,
  extensionStoreToken,
  importGlobalProfile,
  listBackups,
  loadStore,
  locksAvailable,
  rawStoreToken,
  removeProfile,
  resetCorruptedStore,
  restrictStorageAccess,
  saveDefaults,
  subscribeStore,
  type ExtensionBackup,
  type ExtensionLoadOutcome,
  type ImportGlobalResult,
} from "../lib/extension-store";
import { downloadText, readTextFile } from "../lib/download";

const loading = ref(true);
/** 本页显示的快照；外部存储变化不会修改它，只有 refreshStore 会。 */
const loadOutcome = ref<ExtensionLoadOutcome | null>(null);
/** 本页显示快照的 token；在页面载入或显式重新加载时更新。 */
const token = ref("null");
const externalStale = ref(false);
const locksOk = ref(locksAvailable());
const busy = ref(false);
const errorMessage = ref("");
const noticeMessage = ref("");
const backups = ref<ExtensionBackup[]>([]);
const draft = ref<PolicyDefaults>(clonePolicy(defaultPolicy()));

/** 显式刷新序号：用于忽略刷新期间发起、结果已过时的 storage 事件比较。 */
let displayRevision = 0;
let backupRevision = 0;
let stopStoreSubscription: (() => void) | null = null;
let stopBackupSubscription: (() => void) | null = null;

const profile = computed<GlobalProfile | null>(() => loadOutcome.value?.store.profile ?? null);
const corrupted = computed(() => loadOutcome.value?.corrupted === true);
const corruptedError = computed(() => loadOutcome.value?.error ?? "本地配置无法读取或已损坏");
const corruptedRawMissing = computed(() => corrupted.value && loadOutcome.value?.raw === undefined);
const draftErrors = computed(
  () =>
    validateEditor({
      length: draft.value.length,
      charset: draft.value.charset,
      mask: draft.value.requiredMask,
    }) as string[],
);
const profileDefaultsSummary = computed(() => {
  const defaults = profile.value?.defaults;
  if (!defaults) return "";
  return policySummary({
    length: defaults.length,
    charset: defaults.charset,
    mask: defaults.requiredMask,
  }) as string;
});
const extensionVersion = readExtensionVersion();

function clonePolicy(policy: PolicyDefaults): PolicyDefaults {
  return { length: policy.length, charset: policy.charset, requiredMask: policy.requiredMask };
}

function readExtensionVersion(): string {
  try {
    const version = chrome.runtime.getManifest().version;
    if (typeof version === "string" && version) return version;
  } catch {
    // 清单版本不可读时退回共享数据格式版本，仅用于展示。
  }
  return APP_VERSION;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "操作失败，请重试。";
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

function clearMessages(): void {
  errorMessage.value = "";
  noticeMessage.value = "";
}

function setNotice(message: string): void {
  errorMessage.value = "";
  noticeMessage.value = message;
}

function showFailure(error: unknown): void {
  noticeMessage.value = "";
  errorMessage.value = errorText(error);
  const code = errorCode(error);
  // 陈旧写入被共享库拒绝：标记 stale 并提示重新加载，不自动刷新当前显示。
  if (code === "CONFLICT") externalStale.value = true;
  // 运行时才发现 Web Locks 不可用：同步禁用写操作并显示警告。
  if (code === "LOCK_UNAVAILABLE") locksOk.value = locksAvailable();
}

async function refreshBackups(): Promise<void> {
  const revision = ++backupRevision;
  try {
    const list = await listBackups();
    if (revision === backupRevision) backups.value = list;
  } catch (error) {
    if (revision === backupRevision) {
      noticeMessage.value = "";
      errorMessage.value = `读取历史备份失败：${errorText(error)}`;
    }
  }
}

/** 显式刷新：重新读取存储、更新 token 与默认规则草稿、刷新备份，并清除 stale 与旧提示。 */
async function refreshStore(): Promise<void> {
  const revision = ++displayRevision;
  const outcome = await loadStore();
  if (revision !== displayRevision) return;
  loadOutcome.value = outcome;
  token.value = extensionStoreToken(outcome.store);
  draft.value = clonePolicy(outcome.store.profile?.defaults ?? defaultPolicy());
  externalStale.value = false;
  clearMessages();
  await refreshBackups();
}

/** 外部存储变化：只比对并标记 stale、刷新备份列表；绝不覆盖当前显示或更新 token/草稿。 */
async function handleStoreChanged(): Promise<void> {
  const revision = displayRevision;
  void refreshBackups();
  const current = await loadStore();
  if (revision !== displayRevision) return;
  const shown = loadOutcome.value;
  if (!shown) return;
  if (current.corrupted !== shown.corrupted) {
    externalStale.value = true;
    return;
  }
  if (current.corrupted) {
    if (rawStoreToken(current.raw) !== rawStoreToken(shown.raw)) externalStale.value = true;
    return;
  }
  if (extensionStoreToken(current.store) !== token.value) externalStale.value = true;
}

function handleStorageChanged(changes: Record<string, ChromeStorageChange>, areaName: string): void {
  if (areaName !== "local") return;
  if (Object.keys(changes).some((key) => key.startsWith(EXT_BACKUP_PREFIX))) void refreshBackups();
}

function attachSubscriptions(): void {
  if (!stopStoreSubscription) {
    stopStoreSubscription = subscribeStore(() => {
      void handleStoreChanged();
    });
  }
  if (!stopBackupSubscription) {
    chrome.storage.onChanged.addListener(handleStorageChanged);
    stopBackupSubscription = () => chrome.storage.onChanged.removeListener(handleStorageChanged);
  }
}

onMounted(async () => {
  locksOk.value = locksAvailable();
  // 不阻塞页面加载：限制存储仅可信扩展上下文可访问（浏览器不支持时静默降级）。
  void restrictStorageAccess();
  try {
    await refreshStore();
  } catch (error) {
    showFailure(error);
  } finally {
    // 在 options-page 渲染前完成订阅，避免页面已可见却漏掉外部变化。
    attachSubscriptions();
    loading.value = false;
  }
});

onBeforeUnmount(() => {
  stopStoreSubscription?.();
  stopStoreSubscription = null;
  stopBackupSubscription?.();
  stopBackupSubscription = null;
});

async function withBusy(task: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await task();
  } finally {
    busy.value = false;
  }
}

function onReloadStore(): void {
  if (busy.value) return;
  void withBusy(async () => {
    await refreshStore();
    setNotice("已重新加载本地配置。");
  });
}

function onCreateProfile(): void {
  // 在用户操作开始时从当前显示快照捕获 token。
  const expectedToken = token.value;
  if (!locksOk.value || corrupted.value) return;
  void withBusy(async () => {
    clearMessages();
    try {
      await createProfile(expectedToken, { name: "全局配置", defaults: defaultPolicy() });
      await refreshStore();
      setNotice("已创建新的全局配置（随机 Salt）。请导出备份；导出文件不包含主密码，也不包含生成结果。");
    } catch (error) {
      showFailure(error);
    }
  });
}

function buildImportNotice(outcome: ImportGlobalResult): string {
  const parts = ["已导入全局配置。"];
  if (outcome.notes.length > 0) parts.push(`说明：${outcome.notes.join(" ")}`);
  if (outcome.droppedSiteFields.length > 0) {
    parts.push(`旧版导出中的站点级字段已丢弃：${outcome.droppedSiteFields.join("、")}。`);
  }
  if (outcome.backupKey) parts.push(`替换前的配置已自动备份，备份键：${outcome.backupKey}。`);
  return parts.join(" ");
}

async function onImportFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  // 必须在读取文件之前捕获当前显示的 token。
  const expectedToken = token.value;
  const file = input.files?.[0] ?? null;
  try {
    if (!file) return;
    if (!locksOk.value) {
      showFailure(new Error("当前浏览器不支持 Web Locks，导入全局配置已禁用。"));
      return;
    }
    if (corrupted.value) {
      showFailure(new Error("本地配置已损坏，导入已禁用；请先处理损坏数据或重新加载。"));
      return;
    }
    if (busy.value) {
      showFailure(new Error("已有操作正在进行，请稍后再导入。"));
      return;
    }
    busy.value = true;
    try {
      clearMessages();
      const text = await readTextFile(file, MAX_IMPORT_BYTES);
      const outcome = await importGlobalProfile(text, expectedToken);
      await refreshStore();
      setNotice(buildImportNotice(outcome));
    } finally {
      busy.value = false;
    }
  } catch (error) {
    showFailure(error);
  } finally {
    // 清空选择框，保证同一文件可以再次被选择并触发 change。
    input.value = "";
  }
}

function onExportGlobal(): void {
  const current = profile.value;
  if (!current || corrupted.value) return;
  try {
    // 只导出当前显示的 profile，不静默重新读取存储。
    downloadText("onepass-global.json", exportGlobalDocument(current));
    setNotice("已导出全局配置（不含主密码/密钥/生成结果）。");
  } catch (error) {
    showFailure(error);
  }
}

function onDraftUpdate(next: PolicyDefaults): void {
  draft.value = clonePolicy(next);
}

function onDraftReset(): void {
  // 只重置编辑稿，不写存储；没有配置时回到内置默认策略。
  const defaults = profile.value?.defaults;
  draft.value = clonePolicy(defaults ?? defaultPolicy());
}

function onSaveDefaults(): void {
  // 在用户操作开始时从当前显示快照捕获 token。
  const expectedToken = token.value;
  if (!locksOk.value || corrupted.value || !profile.value) return;
  const errors = draftErrors.value;
  if (errors.length > 0) {
    showFailure(new Error(errors[0]));
    return;
  }
  const next = clonePolicy(draft.value);
  void withBusy(async () => {
    clearMessages();
    try {
      await saveDefaults(expectedToken, next);
      await refreshStore();
      setNotice("默认规则已保存；旧配置已自动备份，可在下方历史备份中下载。");
    } catch (error) {
      showFailure(error);
    }
  });
}

function onRemoveProfile(): void {
  // 在用户操作开始时从当前显示快照捕获 token。
  const expectedToken = token.value;
  if (!locksOk.value || corrupted.value || !profile.value) return;
  void withBusy(async () => {
    clearMessages();
    try {
      const result = await removeProfile(expectedToken);
      await refreshStore();
      setNotice(`已移除当前配置；移除前的配置已自动备份，备份键：${result.backupKey}。`);
    } catch (error) {
      showFailure(error);
    }
  });
}

function onResetCorrupt(): void {
  // 捕获当前显示的损坏原始值 token，确保只清除同一份损坏数据。
  const expectedRawToken = rawStoreToken(loadOutcome.value?.raw);
  if (!locksOk.value || !corrupted.value || corruptedRawMissing.value) return;
  void withBusy(async () => {
    clearMessages();
    try {
      const result = await resetCorruptedStore(expectedRawToken);
      await refreshStore();
      setNotice(
        `已清除损坏的本地配置数据；原始值已自动备份，备份键：${result.backupKey}。不会自动生成新 Salt。`,
      );
    } catch (error) {
      showFailure(error);
    }
  });
}

function onDownloadRawStore(): void {
  const raw = loadOutcome.value?.raw;
  try {
    downloadText("onepass-extension-corrupted-store.json", JSON.stringify(raw ?? null, null, 2));
    setNotice("已下载本地损坏原始数据（JSON），仅用于人工留存。");
  } catch (error) {
    showFailure(error);
  }
}

function onDownloadBackup(item: ExtensionBackup): void {
  const filename = item.kind === "raw" ? "onepass-extension-raw-backup.json" : "onepass-global-backup.json";
  try {
    downloadText(filename, item.text);
    setNotice(
      item.kind === "raw"
        ? "已下载损坏原始数据备份（JSON）。"
        : "已下载全局配置备份（JSON，可在导入处选择该文件恢复）。",
    );
  } catch (error) {
    showFailure(error);
  }
}
</script>

<template>
  <!-- 加载中 -->
  <main v-if="loading" class="page">
    <section class="card card-settings">
      <h1 class="text-[18px] font-semibold">OnePass 设置</h1>
      <p class="help" data-testid="options-loading" role="status">正在加载本地配置…</p>
    </section>
  </main>

  <!-- 设置页 -->
  <main v-else class="page gap-4" data-testid="options-page">
    <header class="flex flex-col gap-2">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <h1 class="text-[20px] font-semibold tracking-[0.01em]">OnePass 设置</h1>
          <p class="mt-0.5 text-[12.5px] text-muted">协议 {{ PROTOCOL_ID }} · 扩展 {{ extensionVersion }} · 离线、本地存储</p>
        </div>
        <button type="button" class="btn-ghost btn-sm" data-testid="reload-store" :disabled="busy" @click="onReloadStore">
          <Icon name="refresh" :size="15" /> 重新加载
        </button>
      </div>
      <p class="text-[13px] leading-relaxed text-muted">
        本页只管理非秘密的全局配置（Salt 与默认规则）；扩展不保存主密码、密钥或生成结果，不与 PWA 自动同步，也不接收 URL 参数中的秘密。
      </p>
    </header>

    <p v-if="errorMessage" class="notice-danger card-settings break-all" data-testid="ext-error" role="alert">{{ errorMessage }}</p>
    <p v-if="noticeMessage" class="notice-ok card-settings break-all" data-testid="ext-notice" role="status">{{ noticeMessage }}</p>

    <section v-if="!locksOk" class="notice-warn card-settings" data-testid="locks-warning">
      当前浏览器不支持 Web Locks：可查看/导出配置与使用临时生成，但无法可靠写配置，写操作已禁用。
    </section>

    <section v-if="externalStale" class="notice-warn card-settings" data-testid="external-stale-notice">
      配置已在其他页面发生变化；当前页面显示可能已过期，写入前会校验版本。请重新加载后再操作。
    </section>

    <!-- 当前配置 -->
    <section class="card card-settings" aria-labelledby="ext-current-title">
      <h2 id="ext-current-title" class="card-title"><Icon name="lock" :size="17" /> 当前配置</h2>

      <div v-if="corrupted" class="notice-danger mt-3">
        <p class="font-medium">本地配置无法读取或已损坏。</p>
        <p class="mt-1 break-all">{{ corruptedError }}</p>
        <p class="mt-1">不会自动覆盖或生成新 Salt；请在下方“损坏数据处理”中查看错误、下载原始值，或显式清除损坏数据后再重新开始。</p>
      </div>

      <div v-else-if="!profile" class="mt-3" data-testid="no-profile-panel">
        <p class="text-[13px] leading-relaxed text-muted">
          当前还没有全局配置。创建新配置会生成随机 Salt，不会复现已用 V1 生成的密码；已有 V1 配置请使用导入。
        </p>
        <button
          type="button"
          class="btn-primary mt-3"
          data-testid="create-profile"
          :disabled="!locksOk || busy"
          @click="onCreateProfile"
        >
          <Icon name="plus" :size="16" /> 创建全局配置
        </button>
        <p v-if="!locksOk" class="help">当前浏览器不支持 Web Locks，创建操作已禁用。</p>
      </div>

      <div v-else class="mt-2">
        <dl class="kv">
          <div class="kv-row">
            <dt class="kv-k">名称</dt>
            <dd class="kv-v" data-testid="profile-name">{{ profile.name }}</dd>
          </div>
          <div class="kv-row">
            <dt class="kv-k">配置指纹</dt>
            <dd class="kv-v mono" data-testid="profile-fingerprint">{{ profile.fingerprint }}</dd>
          </div>
          <div class="kv-row">
            <dt class="kv-k">默认规则</dt>
            <dd class="kv-v">{{ profileDefaultsSummary }}</dd>
          </div>
          <div class="kv-row">
            <dt class="kv-k">协议与版本</dt>
            <dd class="kv-v">{{ profile.protocol }} · 应用数据格式 {{ APP_VERSION }}</dd>
          </div>
        </dl>
      </div>
    </section>

    <!-- 全局配置导入 / 导出 -->
    <section class="card card-settings" aria-labelledby="ext-import-title">
      <h2 id="ext-import-title" class="card-title"><Icon name="upload" :size="17" /> 全局配置导入与导出</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">
        导出的 JSON 只包含公开派生参数（Salt、默认规则与指纹），不含主密码、密钥或生成结果。导入会替换当前全局配置；替换前会自动备份旧配置，备份失败则中止导入。恢复备份即在此选择对应的备份 JSON 文件。
      </p>
      <div class="mt-3">
        <label class="label" for="import-global-file">选择全局配置 JSON 文件导入</label>
        <input
          id="import-global-file"
          class="input"
          type="file"
          accept=".json,application/json"
          data-testid="import-global-file"
          :disabled="!locksOk || corrupted || busy"
          @change="onImportFileChange"
        />
        <p class="help">
          支持本扩展导出的 <span class="mono">onepass.v1.global</span> 以及旧版 V1 单配置导出文档（旧版站点级字段会丢弃并提示）；文件上限
          {{ MAX_IMPORT_BYTES }} 字节，选择后立即处理并清空选择框。
        </p>
        <p v-if="!locksOk" class="help">当前浏览器不支持 Web Locks，导入已禁用。</p>
        <p v-else-if="corrupted" class="help">本地配置已损坏，导入已禁用；请先在下方处理损坏数据。</p>
      </div>
      <div class="row mt-3">
        <button
          type="button"
          class="btn-primary"
          data-testid="export-global"
          :disabled="!profile || corrupted"
          @click="onExportGlobal"
        >
          <Icon name="download" :size="16" /> 导出全局配置
        </button>
      </div>
      <p v-if="!profile && !corrupted" class="help">当前没有可导出的活动配置；请先创建或导入。</p>
    </section>

    <!-- 默认密码规则 -->
    <section
      v-if="profile && !corrupted"
      class="card card-settings"
      data-testid="default-policy-section"
      aria-labelledby="ext-defaults-title"
    >
      <h2 id="ext-defaults-title" class="card-title"><Icon name="sliders" :size="17" /> 默认密码规则</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">
        修改默认规则会改变同一份输入得到的密码；这里只影响之后的生成。保存前会自动备份旧配置。
      </p>
      <div class="mt-3">
        <PolicyEditor
          :model-value="draft"
          :defaults="profile.defaults"
          @update:model-value="onDraftUpdate"
          @reset="onDraftReset"
        />
      </div>
      <div class="row mt-3">
        <button
          type="button"
          class="btn-primary"
          data-testid="save-defaults"
          :disabled="!locksOk || busy"
          @click="onSaveDefaults"
        >
          保存默认规则
        </button>
      </div>
      <p class="help">保存前会校验规则（非法规则会显示错误且不会写入）；“恢复默认规则”只重置编辑稿，点击保存才会写入。旧配置会自动备份到下方“历史备份”。</p>
      <p v-if="!locksOk" class="help">当前浏览器不支持 Web Locks，保存已禁用。</p>
    </section>

    <!-- 历史备份 -->
    <section class="card card-settings" aria-labelledby="ext-backup-title">
      <h2 id="ext-backup-title" class="card-title"><Icon name="history" :size="17" /> 历史备份</h2>
      <p class="mt-1 text-[13px] leading-relaxed text-muted">
        备份在替换配置、修改默认规则、移除配置或清除损坏数据前自动保存；不包含主密码，也不会被自动删除。
      </p>
      <p class="mt-2 text-[13px] font-medium" data-testid="backup-count">本地备份 {{ backups.length }} 份</p>
      <div class="mt-1" data-testid="backup-list">
        <p v-if="backups.length === 0" class="help">暂无备份。</p>
        <ul v-else class="divide-y divide-line">
          <li v-for="item in backups" :key="item.key" class="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <div class="min-w-0">
              <p class="text-[13px] font-medium">{{ item.kind === "raw" ? "损坏原始数据备份" : "可恢复的全局配置备份" }}</p>
              <p class="mono break-all text-[11.5px] text-muted">{{ item.key }}</p>
            </div>
            <button type="button" class="btn-ghost btn-sm" data-testid="backup-download" @click="onDownloadBackup(item)">
              <Icon name="download" :size="15" /> 下载
            </button>
          </li>
        </ul>
      </div>
      <p class="help">下载备份后在“全局配置导入”选择该 JSON 文件即可恢复；本页不会修改或删除备份，也不提供独立恢复按钮。</p>
    </section>

    <!-- 危险操作 / 损坏数据处理 -->
    <section class="card card-settings" aria-labelledby="ext-danger-title">
      <h2 id="ext-danger-title" class="card-title text-danger">
        <Icon name="alert" :size="17" /> {{ corrupted ? "损坏数据处理" : "危险操作" }}
      </h2>

      <div v-if="corrupted" class="notice-danger mt-3" data-testid="corrupted-panel">
        <p class="font-medium">本地配置无法读取或已损坏</p>
        <p class="mt-1 break-all">{{ corruptedError }}</p>
        <p class="mt-1">
          不会自动覆盖或生成新 Salt。原始值可先下载留存；仅在你显式点击“清除损坏数据”后，才会备份并删除损坏的本地数据。清除后回到“无配置”状态，可重新导入配置或创建新配置；已有备份不会被删除。
        </p>
        <div class="row mt-3">
          <button type="button" class="btn-ghost btn-sm" data-testid="download-raw-store" @click="onDownloadRawStore">
            <Icon name="download" :size="15" /> 下载原始数据
          </button>
          <button
            type="button"
            class="btn-danger btn-sm"
            data-testid="reset-corrupt-store"
            :disabled="!locksOk || busy || corruptedRawMissing"
            @click="onResetCorrupt"
          >
            <Icon name="trash" :size="15" /> 清除损坏数据
          </button>
        </div>
        <p v-if="corruptedRawMissing" class="help">未能读取到本地存储的原始值，无法执行清除；请重新加载或检查浏览器的存储访问。</p>
        <p v-else-if="!locksOk" class="help">当前浏览器不支持 Web Locks，清除操作已禁用。</p>
      </div>

      <template v-else-if="profile">
        <p class="mt-2 text-[13px] leading-relaxed text-muted">
          移除当前配置前会自动备份当前配置；不会自动生成新 Salt，也不会删除任何已有备份。
        </p>
        <button
          type="button"
          class="btn-danger mt-3"
          data-testid="remove-profile"
          :disabled="!locksOk || busy"
          @click="onRemoveProfile"
        >
          <Icon name="trash" :size="16" /> 移除当前配置
        </button>
        <p class="help">移除后回到“无配置”状态；如需恢复，请在“全局配置导入”中选择移除前的备份 JSON。</p>
        <p v-if="!locksOk" class="help">当前浏览器不支持 Web Locks，移除操作已禁用。</p>
      </template>

      <template v-else>
        <p class="mt-2 text-[13px] leading-relaxed text-muted">
          当前没有活动配置，无可移除项；本地配置损坏时，这里会显示“损坏数据处理”及下载、清除按钮。
        </p>
      </template>
    </section>
  </main>
</template>
