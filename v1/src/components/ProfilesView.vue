<script setup lang="ts">
/**
 * 配置页（Stage 3 §三-C）：收敛为“当前配置”视图。
 *
 * - 只展示当前唯一活动配置，可编辑的只有名称与站点输入（不影响派生结果）；
 * - 长度/字符集/必需字符类/Site ID/账号/修订号/Salt 只读展示，修改入口被移除，
 *   并通过提示引导用户“创建或导入新配置”；
 * - 历史配置以归档形式只读保留（迁移自 v1），不提供切换；
 * - 导入/导出仅支持单文档。
 */
import { computed, reactive, ref, watch } from "vue";
import {
  activeProfile,
  archivedProfiles,
  createConfig,
  exportActive,
  importConfig,
  saveActiveMeta,
  setNotice,
  state,
} from "../lib/state";
import {
  CHARSET_PRESETS,
  ARCHIVE_REASON,
  exportDocument,
  fixedKdfLabel,
  type Profile,
} from "../lib/profile";
import { CONFIRM_REASON_TEXT, describeSuggestion, suggest } from "../lib/domain";

const current = computed<Profile | null>(() => activeProfile());
const history = computed<Profile[]>(() => archivedProfiles());
const charsetLabel = computed(() => {
  const profile = current.value;
  if (!profile) return "";
  return CHARSET_PRESETS.find((preset) => preset.id === profile.charsetId)?.label ?? "自定义字符集";
});

const meta = reactive({ name: "", siteInput: "" });
const metaBusy = ref(false);
const error = ref("");
const notice = ref("");
const importText = ref("");
const importing = ref(false);
const showImport = ref(false);

watch(
  current,
  (profile) => {
    meta.name = profile?.name ?? "";
    meta.siteInput = profile?.siteInput ?? "";
  },
  { immediate: true },
);

function archiveReasonText(profile: Profile): string {
  if (profile.archivedReason === ARCHIVE_REASON.legacyKdf) return "旧版自定义 KDF（无法生成）";
  if (profile.archivedReason === ARCHIVE_REASON.replaced) return "被新配置替换";
  if (profile.archivedReason === ARCHIVE_REASON.migratedInactive) return "历史配置（迁移时未选中）";
  return "已归档";
}

async function saveMeta(): Promise<void> {
  error.value = "";
  notice.value = "";
  if (!current.value) return;
  metaBusy.value = true;
  try {
    saveActiveMeta({ name: meta.name, siteInput: meta.siteInput });
    notice.value = "展示字段已保存（长度/字符集/掩码/Salt 不受影响）。";
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    metaBusy.value = false;
  }
}

// ---------------------------------------------------------------------------
// 新建配置
// ---------------------------------------------------------------------------
const showCreate = ref(false);
const createBusy = ref(false);
const draft = reactive({
  siteInput: "",
  manualSiteId: false,
  siteId: "",
  length: 16,
  charsetId: "common72",
  customCharset: "",
  maskLower: true,
  maskUpper: true,
  maskDigits: true,
  maskSymbol: true,
  accountId: "",
});

const suggestion = computed(() => (draft.siteInput.trim() ? suggest(draft.siteInput) : null));
const effectiveSiteId = computed(() => {
  if (draft.manualSiteId) return draft.siteId.trim();
  const suggested = suggestion.value;
  return suggested?.ok && suggested.siteId ? suggested.siteId : draft.siteInput.trim();
});
const charset = computed(() => {
  if (draft.charsetId === "custom") return draft.customCharset;
  return CHARSET_PRESETS.find((preset) => preset.id === draft.charsetId)?.value ?? "";
});
const mask = computed(
  () =>
    (draft.maskLower ? 1 : 0) | (draft.maskUpper ? 2 : 0) | (draft.maskDigits ? 4 : 0) | (draft.maskSymbol ? 8 : 0),
);

function resetDraft(): void {
  draft.siteInput = "";
  draft.manualSiteId = false;
  draft.siteId = "";
  draft.length = 16;
  draft.charsetId = "common72";
  draft.customCharset = "";
  draft.maskLower = true;
  draft.maskUpper = true;
  draft.maskDigits = true;
  draft.maskSymbol = true;
  draft.accountId = "";
  error.value = "";
}

async function submitCreate(): Promise<void> {
  error.value = "";
  notice.value = "";
  createBusy.value = true;
  try {
    const siteId = effectiveSiteId.value;
    if (!siteId) throw new Error("请先填写可识别的站点输入，或手动填写 Site ID");
    const profile = await createConfig({
      name: draft.siteInput.trim() || siteId,
      siteInput: draft.siteInput,
      siteId,
      domainSource: draft.manualSiteId ? "manual" : "auto",
      accounts: [{ accountId: draft.accountId }],
      revision: 0,
      length: draft.length,
      charset: charset.value,
      mask: mask.value,
    });
    showCreate.value = false;
    setNotice(`已创建配置「${profile.name}」并设为当前配置。`);
    resetDraft();
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    createBusy.value = false;
  }
}

// ---------------------------------------------------------------------------
// 导入 / 导出
// ---------------------------------------------------------------------------
async function importFromText(text: string): Promise<void> {
  error.value = "";
  notice.value = "";
  if (!text.trim()) {
    error.value = "请先粘贴配置 JSON 或选择文件";
    return;
  }
  importing.value = true;
  try {
    const outcome = await importConfig(text);
    const issues = outcome.fingerprintIssues.length;
    const notes = [...outcome.notes];
    if (issues > 0) notes.push(`${issues} 条配置的指纹不一致，已按内容重算。`);
    setNotice(`已导入配置「${outcome.profile.name}」并设为当前配置。${notes.length > 0 ? " " + notes.join(" ") : ""}`);
    importText.value = "";
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    importing.value = false;
  }
}

async function onImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    await importFromText(await file.text());
  } finally {
    input.value = "";
  }
}

function download(name: string, text: string): void {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function exportCurrentConfig(): void {
  error.value = "";
  try {
    const profile = current.value;
    if (!profile) throw new Error("当前没有活动配置");
    download(`onepass-v1-${profile.siteId.replace(/[^a-z0-9.-]/gi, "_")}.json`, exportActive());
    setNotice("已导出当前配置（单文档，含固定 KDF 参数）。");
  } catch (err) {
    error.value = (err as Error).message;
  }
}

function exportArchived(profile: Profile): void {
  error.value = "";
  try {
    download(`onepass-v1-${profile.siteId.replace(/[^a-z0-9.-]/gi, "_")}-archived.json`, exportDocument(profile));
    setNotice("已导出归档配置；导入后会成为新的当前配置。");
  } catch (err) {
    error.value = (err as Error).message;
  }
}
</script>

<template>
  <section class="panel" data-testid="current-config">
    <h2>当前配置</h2>
    <p v-if="state.migratedFromV1" class="hint" data-testid="migrated-notice">
      本地存储已从 v1 迁移：仅保留一条活动配置，其余配置归档保留（数据未删除）。
    </p>
    <p v-if="!current" class="warn" data-testid="no-config">
      当前没有可用配置。请创建或导入新配置后再生成密码。
    </p>

    <template v-else>
      <dl class="kv">
        <dt>名称</dt>
        <dd>
          <input v-model="meta.name" type="text" data-testid="current-name" />
        </dd>
        <dt>站点输入</dt>
        <dd>
          <input v-model="meta.siteInput" type="text" data-testid="current-site-input" />
        </dd>
        <dt>Site ID（只读）</dt>
        <dd data-testid="current-site-id">{{ current.siteId }}</dd>
        <dt>长度（只读）</dt>
        <dd data-testid="current-length">{{ current.length }}</dd>
        <dt>字符集（只读）</dt>
        <dd data-testid="current-charset">
          {{ charsetLabel }}
          <code>{{ current.charset }}</code>
        </dd>
        <dt>必需字符类（只读）</dt>
        <dd data-testid="current-mask">
          {{ [current.mask & 1 ? "小写" : "", current.mask & 2 ? "大写" : "", current.mask & 4 ? "数字" : "", current.mask & 8 ? "符号" : ""].filter(Boolean).join(" / ") || "无" }}
        </dd>
        <dt>修订号（只读）</dt>
        <dd data-testid="current-revision">{{ current.revision }}</dd>
        <dt>账号（只读）</dt>
        <dd data-testid="current-accounts">{{ current.accounts.map((account) => account.accountId || "（空）").join("、") }}</dd>
        <dt>profileSalt（只读）</dt>
        <dd data-testid="current-salt"><code>{{ current.saltB64 }}</code></dd>
        <dt>指纹（只读）</dt>
        <dd data-testid="current-fingerprint"><code>{{ current.fingerprint }}</code></dd>
        <dt>KDF</dt>
        <dd data-testid="current-kdf">{{ fixedKdfLabel() }}</dd>
        <dt>创建时间</dt>
        <dd>{{ current.createdAt }}</dd>
      </dl>

      <p class="warn" data-testid="edit-blocked-hint">
        已投入使用的 Site ID、长度、字符集、必需字符类、账号、修订号与 Salt 不能在此修改；如需更换，
        请创建或导入新配置（新配置会替换当前配置，旧配置归档保留）。
      </p>

      <div class="row">
        <button class="primary" type="button" :disabled="metaBusy" data-testid="save-meta" @click="saveMeta">
          保存名称与站点输入
        </button>
        <button class="ghost" type="button" data-testid="export-config" @click="exportCurrentConfig">导出当前配置</button>
      </div>
    </template>

    <p v-if="error" class="error" data-testid="profile-error">{{ error }}</p>
    <p v-if="notice" class="ok" data-testid="profile-notice">{{ notice }}</p>

    <div class="row" style="margin-top: 14px">
      <button class="ghost" type="button" data-testid="new-config" @click="showCreate = !showCreate">
        {{ showCreate ? "收起新建表单" : "新建配置" }}
      </button>
      <button class="ghost" type="button" data-testid="import-config" @click="showImport = !showImport">
        导入配置
      </button>
    </div>
  </section>

  <section v-if="showCreate" class="panel" data-testid="create-form">
    <h2>新建配置</h2>
    <p class="hint">
      新建并保存后，当前配置会被替换为这条新配置（旧配置归档保留）。KDF 参数固定为
      {{ fixedKdfLabel() }}，没有后端或参数选择项。
    </p>

    <label class="field">
      <span>站点输入（可填 URL / 主机名 / Site ID）</span>
      <input v-model="draft.siteInput" type="text" data-testid="create-site-input" placeholder="例如 login.example.com" />
    </label>
    <p v-if="suggestion" class="hint" data-testid="create-suggestion">
      {{ describeSuggestion(suggestion) }}
      <span v-if="suggestion.needsConfirmation"> {{ CONFIRM_REASON_TEXT[suggestion.confirmReason ?? ""] ?? "" }}</span>
    </p>

    <div class="row" style="margin-bottom: 12px">
      <label style="display: inline-flex; gap: 6px; align-items: center">
        <input v-model="draft.manualSiteId" type="checkbox" data-testid="create-manual" />
        手动指定 Site ID
      </label>
    </div>
    <label v-if="draft.manualSiteId" class="field">
      <span>Site ID</span>
      <input v-model="draft.siteId" type="text" data-testid="create-site-id" />
    </label>

    <div class="grid-2">
      <label class="field">
        <span>长度（1–128）</span>
        <input v-model.number="draft.length" type="number" min="1" max="128" data-testid="create-length" />
      </label>
      <label class="field">
        <span>字符集</span>
        <select v-model="draft.charsetId" data-testid="create-charset">
          <option v-for="preset in CHARSET_PRESETS" :key="preset.id" :value="preset.id">{{ preset.label }}</option>
        </select>
      </label>
    </div>

    <label v-if="draft.charsetId === 'custom'" class="field">
      <span>自定义字符集（可打印 ASCII 0x21–0x7E，2–94 个且不重复）</span>
      <textarea v-model="draft.customCharset" data-testid="create-custom-charset"></textarea>
    </label>

    <div class="field">
      <span class="field-title">必需字符类</span>
      <div class="row">
        <label><input v-model="draft.maskLower" type="checkbox" /> 小写</label>
        <label><input v-model="draft.maskUpper" type="checkbox" /> 大写</label>
        <label><input v-model="draft.maskDigits" type="checkbox" /> 数字</label>
        <label><input v-model="draft.maskSymbol" type="checkbox" /> 符号</label>
      </div>
    </div>

    <label class="field">
      <span>账号（可选，默认空）</span>
      <input v-model="draft.accountId" type="text" data-testid="create-account" />
    </label>

    <p class="hint">将使用新的随机 16 字节 profileSalt；KDF 固定 {{ fixedKdfLabel() }}。</p>
    <div class="row">
      <button class="primary" type="button" :disabled="createBusy" data-testid="create-submit" @click="submitCreate">
        创建并设为当前配置
      </button>
      <button class="ghost" type="button" @click="resetDraft">清空</button>
    </div>
  </section>

  <section v-if="showImport" class="panel" data-testid="import-form">
    <h2>导入配置（单文档）</h2>
    <p class="hint">
      仅接受本版本导出的单配置文档。文档中的 KDF 必须等于固定参数 {{ fixedKdfLabel() }}，否则会被明确拒绝；
      多配置文档需要逐个导出后分别导入。
    </p>
    <textarea v-model="importText" data-testid="import-text" placeholder="粘贴 onepass.v1.export 文档…"></textarea>
    <div class="row" style="margin-top: 10px">
      <button class="primary" type="button" :disabled="importing || !importText.trim()" data-testid="import-submit" @click="importFromText(importText)">
        导入并设为当前配置
      </button>
      <label class="ghost" style="padding: 10px 14px; border: 1px solid var(--border); border-radius: 10px; cursor: pointer">
        选择文件
        <input type="file" accept="application/json,.json" style="display: none" data-testid="import-file" @change="onImportFile" />
      </label>
      <button class="ghost" type="button" @click="importText = ''">清空</button>
    </div>
  </section>

  <section v-if="history.length > 0" class="panel" data-testid="archived-list">
    <h2>历史配置（只读归档，{{ history.length }} 条）</h2>
    <p class="hint">
      迁移或替换后的配置只保留数据、不参与生成，也不能切换为当前配置。需要继续使用时，请导出后重新导入为新配置。
    </p>
    <table>
      <thead>
        <tr>
          <th>名称</th>
          <th>Site ID</th>
          <th>长度</th>
          <th>归档原因</th>
          <th>创建时间</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="profile in history" :key="profile.id" :data-testid="`archived-${profile.id}`">
          <td>{{ profile.name }}</td>
          <td><code>{{ profile.siteId }}</code></td>
          <td>{{ profile.length }}</td>
          <td>{{ archiveReasonText(profile) }}</td>
          <td>{{ profile.createdAt }}</td>
          <td><button class="ghost" type="button" @click="exportArchived(profile)">导出</button></td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
