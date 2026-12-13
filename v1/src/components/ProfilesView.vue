<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import {
  CHARSET_PRESETS,
  KDF_PRESETS,
  type Profile,
  type KdfPresetId,
} from "../lib/profile";
import {
  state,
  activeProfile,
  createProfile,
  replaceProfile,
  deleteProfile,
  setActiveProfile,
} from "../lib/state";
import { suggest, describeSuggestion, CONFIRM_REASON_TEXT, type DomainSuggestion } from "../lib/domain";
import { OnePassError } from "../crypto/protocol.mjs";

interface Draft {
  id: string | null;
  name: string;
  siteInput: string;
  siteId: string;
  domainSource: "auto" | "manual";
  accounts: string[];
  revision: number;
  length: number;
  charsetId: string;
  customCharset: string;
  mask: number;
  kdfPreset: string;
  kdfM: number;
  kdfT: number;
  kdfP: number;
}

const draft = reactive<Draft>(emptyDraft());
const error = ref("");
const notice = ref("");
const suggestion = ref<DomainSuggestion | null>(null);

const currentCharset = computed(() => {
  if (draft.charsetId === "custom") return draft.customCharset;
  return CHARSET_PRESETS.find((preset) => preset.id === draft.charsetId)?.value ?? "";
});

const kdf = computed(() => {
  if (draft.kdfPreset === "custom") {
    return { m_kib: draft.kdfM, t: draft.kdfT, p: draft.kdfP };
  }
  const preset = KDF_PRESETS[draft.kdfPreset as KdfPresetId] ?? KDF_PRESETS.recommended;
  return { m_kib: preset.m_kib, t: preset.t, p: preset.p };
});

const editing = computed(() => draft.id !== null);

function emptyDraft(): Draft {
  return {
    id: null,
    name: "",
    siteInput: "",
    siteId: "",
    domainSource: "manual",
    accounts: [""],
    revision: 0,
    length: 16,
    charsetId: "common72",
    customCharset: "",
    mask: 15,
    kdfPreset: "recommended",
    kdfM: KDF_PRESETS.recommended.m_kib,
    kdfT: KDF_PRESETS.recommended.t,
    kdfP: KDF_PRESETS.recommended.p,
  };
}

function resetDraft(): void {
  Object.assign(draft, emptyDraft());
  suggestion.value = null;
  error.value = "";
  notice.value = "";
}

function editProfile(profile: Profile): void {
  Object.assign(draft, {
    id: profile.id,
    name: profile.name,
    siteInput: profile.siteInput,
    siteId: profile.siteId,
    domainSource: profile.domainSource,
    accounts: profile.accounts.map((account) => account.accountId),
    revision: profile.revision,
    length: profile.length,
    charsetId: profile.charsetId,
    customCharset: profile.charsetId === "custom" ? profile.charset : "",
    mask: profile.mask,
    kdfPreset: profile.kdfPreset,
    kdfM: profile.kdf.m_kib,
    kdfT: profile.kdf.t,
    kdfP: profile.kdf.p,
  });
  suggestion.value = null;
  error.value = "";
  notice.value = "";
}

function analyze(): void {
  error.value = "";
  notice.value = "";
  const result = suggest(draft.siteInput);
  suggestion.value = result;
  if (!result.ok) {
    error.value = `无法识别：${result.reason ?? "未知原因"}`;
    return;
  }
  if (!result.needsConfirmation && result.siteId) {
    draft.siteId = result.siteId;
    draft.domainSource = "auto";
    notice.value = describeSuggestion(result);
  }
}

function acceptSuggestion(): void {
  const result = suggestion.value;
  if (!result?.ok || !result.siteId) return;
  draft.siteId = result.siteId;
  draft.domainSource = "auto";
  notice.value = describeSuggestion(result);
  suggestion.value = null;
}

function toggleMask(bit: number): void {
  draft.mask = draft.mask & (1 << bit) ? draft.mask & ~(1 << bit) : draft.mask | (1 << bit);
}

function addAccount(): void {
  if (draft.accounts.length >= 20) return;
  draft.accounts.push("");
}

function removeAccount(index: number): void {
  if (draft.accounts.length <= 1) return;
  draft.accounts.splice(index, 1);
}

async function save(): Promise<void> {
  error.value = "";
  notice.value = "";
  try {
    if (!draft.siteId.trim()) throw new OnePassError("INVALID_INPUT", "请先识别或填写 Site ID");
    // 已投入使用的 Profile 一旦改变派生参数，该 Profile 下所有账户的密码都会变化，必须显式确认。
    if (draft.id) {
      const existing = state.store.profiles.find((profile) => profile.id === draft.id);
      if (existing) {
        const changes: string[] = [];
        if (existing.length !== draft.length) changes.push(`长度 ${existing.length}→${draft.length}`);
        if (existing.charset !== currentCharset.value) changes.push("字符集");
        if (existing.mask !== draft.mask) changes.push(`必含掩码 ${existing.mask}→${draft.mask}`);
        const nextKdf = kdf.value;
        if (existing.kdf.m_kib !== nextKdf.m_kib || existing.kdf.t !== nextKdf.t || existing.kdf.p !== nextKdf.p) {
          changes.push(`KDF ${existing.kdf.m_kib}/${existing.kdf.t}/${existing.kdf.p}→${nextKdf.m_kib}/${nextKdf.t}/${nextKdf.p}`);
        }
        if (changes.length > 0) {
          const count = existing.accounts.length;
          const ok = window.confirm(
            `将改变该 Profile 下全部 ${count} 个账号的密码：${changes.join("、")}。\n\n` +
              `这会同时使已保存的旧密码失效，且没有自动回退。确认保存？`,
          );
          if (!ok) {
            notice.value = "已取消保存（派生参数未变化）";
            return;
          }
        }
      }
    }
    const args = {
      name: draft.name || draft.siteId,
      siteInput: draft.siteInput,
      siteId: draft.siteId.trim(),
      domainSource: draft.domainSource,
      accounts: draft.accounts.map((accountId) => ({ accountId })),
      revision: draft.revision,
      length: draft.length,
      charset: currentCharset.value,
      mask: draft.mask,
      kdf: kdf.value,
    };
    const saved = draft.id ? await replaceProfile(draft.id, args) : await createProfile(args);
    notice.value = `已保存：${saved.name} · 指纹 ${saved.fingerprint}`;
    resetDraft();
  } catch (cause) {
    error.value = cause instanceof OnePassError ? `${cause.code}：${cause.message}` : (cause as Error).message;
  }
}

function remove(profile: Profile): void {
  if (!window.confirm(`删除 Profile「${profile.name}」？该操作不可撤销。`)) return;
  deleteProfile(profile.id);
  if (draft.id === profile.id) resetDraft();
}
</script>

<template>
  <section class="panel">
    <h2>配置（Profiles）</h2>
    <p v-if="state.store.profiles.length === 0" class="hint">暂无配置，使用下方表单创建第一个。</p>
    <div
      v-for="profile in state.store.profiles"
      :key="profile.id"
      class="profile-item"
      :class="{ active: activeProfile()?.id === profile.id }"
    >
      <div>
        <strong>{{ profile.name }}</strong>
        <div class="hint">
          siteId <code>{{ profile.siteId }}</code> · 账号
          {{ profile.accounts.map((account) => account.accountId || "（默认）").join(" / ") }} ·
          {{ profile.length }} 位 · rev {{ profile.revision }} ·
          {{ profile.kdf.m_kib }} KiB/t{{ profile.kdf.t }}/p{{ profile.kdf.p }}
        </div>
        <div class="hint">指纹 <code>{{ profile.fingerprint }}</code></div>
      </div>
      <div class="row">
        <button v-if="activeProfile()?.id !== profile.id" class="ghost" type="button" @click="setActiveProfile(profile.id)">
          设为当前
        </button>
        <button class="ghost" type="button" @click="editProfile(profile)">编辑</button>
        <button class="danger" type="button" @click="remove(profile)">删除</button>
      </div>
    </div>

    <h2 style="margin-top: 18px">{{ editing ? "编辑配置" : "新建配置" }}</h2>

    <label class="field">
      <span>站点输入（粘贴网址或域名）</span>
      <div class="row">
        <input
          v-model="draft.siteInput"
          type="text"
          style="flex: 1"
          placeholder="https://example.com/login"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
        />
        <button class="ghost" type="button" @click="analyze">识别域名</button>
      </div>
    </label>
    <p v-if="suggestion && suggestion.ok" class="hint">
      {{ describeSuggestion(suggestion) }}
      <template v-if="suggestion.needsConfirmation">
        <br />{{ CONFIRM_REASON_TEXT[suggestion.confirmReason ?? ""] ?? "请确认" }}
        <button class="ghost" type="button" style="margin-left: 8px" @click="acceptSuggestion">
          使用 {{ suggestion.siteId }}
        </button>
      </template>
    </p>

    <div class="grid-2">
      <label class="field">
        <span>Site ID（派生输入，确认后可手改）</span>
        <input
          v-model="draft.siteId"
          type="text"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          @input="draft.domainSource = 'manual'"
        />
      </label>
      <label class="field">
        <span>显示名称</span>
        <input v-model="draft.name" type="text" placeholder="留空则使用 Site ID" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
      </label>
    </div>

    <div class="field">
      <span class="field-title">账号（同一站点多账号；留空表示默认账号）</span>
      <div v-for="(_, index) in draft.accounts" :key="index" class="account-row">
        <input
          v-model="draft.accounts[index]"
          type="text"
          placeholder="账号 ID（会进入派生输入）"
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
        />
        <button class="ghost" type="button" @click="removeAccount(index)">移除</button>
      </div>
      <button class="ghost" type="button" @click="addAccount">添加账号</button>
    </div>

    <div class="grid-2">
      <label class="field">
        <span>密码长度（1–128）</span>
        <input v-model.number="draft.length" type="number" min="1" max="128" />
      </label>
      <label class="field">
        <span>修订号 revision（同站点轮换时递增）</span>
        <input v-model.number="draft.revision" type="number" min="0" max="4294967295" />
      </label>
    </div>

    <label class="field">
      <span>字符集</span>
      <select v-model="draft.charsetId">
        <option v-for="preset in CHARSET_PRESETS" :key="preset.id" :value="preset.id">{{ preset.label }}</option>
      </select>
    </label>
    <label v-if="draft.charsetId === 'custom'" class="field">
      <span>自定义字符集（2–94 个可打印 ASCII，不可重复）</span>
      <input
        v-model="draft.customCharset"
        class="secret-input"
        type="text"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
      />
    </label>

    <div class="field">
      <span class="field-title">必需字符类（生成结果必须同时包含勾选的类别）</span>
      <div class="row">
        <label v-for="(name, bit) in ['小写字母', '大写字母', '数字', '符号']" :key="name" class="row">
          <input type="checkbox" :checked="Boolean(draft.mask & (1 << bit))" @change="toggleMask(bit)" />
          {{ name }}
        </label>
      </div>
    </div>

    <label class="field">
      <span>Argon2id 参数（仅允许实测集合）</span>
      <select v-model="draft.kdfPreset">
        <option v-for="(preset, id) in KDF_PRESETS" :key="id" :value="id">{{ preset.label }}</option>
        <option value="custom">自定义（导入保留；修改会改变密码）</option>
      </select>
    </label>
    <div v-if="draft.kdfPreset === 'custom'" class="grid-3">
      <label class="field">
        <span>内存 m（KiB）</span>
        <input v-model.number="draft.kdfM" type="number" min="8192" max="1048576" />
      </label>
      <label class="field">
        <span>迭代 t</span>
        <input v-model.number="draft.kdfT" type="number" min="1" max="16" />
      </label>
      <label class="field">
        <span>并行 p</span>
        <input v-model.number="draft.kdfP" type="number" min="1" max="8" />
      </label>
    </div>
    <p class="hint">
      当前字符集 {{ [...currentCharset].length }} 个字符 · 预计 KDF：{{ kdf.m_kib }} KiB / t={{ kdf.t }} / p={{ kdf.p }}
      <template v-if="draft.charsetId === 'custom'"> · 自定义字符集会在保存时校验</template>
    </p>

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="notice" class="ok">{{ notice }}</p>

    <div class="row">
      <button class="primary" type="button" @click="save">{{ editing ? "保存修改" : "创建配置" }}</button>
      <button class="ghost" type="button" @click="resetDraft">{{ editing ? "取消编辑" : "清空表单" }}</button>
    </div>

    <p class="hint" style="margin-top: 12px">
      自动识别规则：<code>modern-domain-v1</code>（tldts 7.6.7 + 固定 PSL）。IP 地址、内网域名、未知后缀一律要求显式确认，
      不会自动合并为 eTLD+1。Profile 指纹 = SHA-256(协议 + salt + 规则 + 长度 + 字符集 + 掩码)，用于导入/导出完整性核对。
    </p>
  </section>
</template>
