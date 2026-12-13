<script setup lang="ts">
/**
 * 统一密码规则编辑器（Stage 4 T03）。
 *
 * 底层仍只有 length / charset / requiredMask 三个协议参数：
 *   - 四个类别各给“禁止 / 允许 / 必含”三状态；
 *   - 预设一键填充（字符序列与协议已验证测试向量一致）；
 *   - 高级区直接查看与编辑有序字符集，顺序原样保留、不自动排序或去重。
 */
import { computed } from "vue";
import {
  CLASS_DEFS,
  PRESET_DEFS,
  STATE_LABELS,
  applyPreset,
  categoryState,
  matchPreset,
  policySummary,
  setCategory,
  validateEditor,
} from "../lib/policy.mjs";

interface Policy {
  length: number;
  charset: string;
  requiredMask: number;
}

const props = defineProps<{
  modelValue: Policy;
  /** “恢复默认规则”要恢复到的全局默认值。 */
  defaults?: Policy;
  compact?: boolean;
}>();
const emit = defineEmits<{ "update:modelValue": [Policy]; reset: [] }>();

/** validateEditor/policySummary 使用协议字段名 mask，这里做一处字段映射，避免两套命名扩散。 */
const editorValue = computed(() => ({
  length: props.modelValue.length,
  charset: props.modelValue.charset,
  mask: props.modelValue.requiredMask,
}));
const errors = computed(() => validateEditor(editorValue.value) as string[]);
const preset = computed(() => matchPreset(props.modelValue.charset, props.modelValue.requiredMask) as string);
const states = computed(() =>
  CLASS_DEFS.map((def: any) => ({
    ...def,
    state: categoryState(props.modelValue.charset, props.modelValue.requiredMask, def.key) as string,
  })),
);
const summary = computed(() => policySummary(editorValue.value) as string);

function update(next: Partial<Policy>): void {
  emit("update:modelValue", { ...props.modelValue, ...next });
}

function choosePreset(id: string): void {
  const applied = applyPreset(id);
  update({ charset: applied.charset, requiredMask: applied.mask });
}

function toggleClass(key: string, state: "forbidden" | "allowed" | "required"): void {
  const next = setCategory(props.modelValue.charset, props.modelValue.requiredMask, key, state);
  update({ charset: next.charset, requiredMask: next.mask });
}

function onLength(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value);
  update({ length: Number.isFinite(value) ? Math.trunc(value) : 0 });
}

function onCharset(event: Event): void {
  update({ charset: (event.target as HTMLTextAreaElement).value });
}
</script>

<template>
  <section class="policy" data-testid="policy-editor">
    <div class="policy-row presets" role="group" aria-label="密码规则预设">
      <button
        v-for="item in PRESET_DEFS"
        :key="item.id"
        type="button"
        class="chip"
        :class="{ active: preset === item.id }"
        :title="item.hint"
        :data-testid="`preset-${item.id}`"
        @click="choosePreset(item.id)"
      >
        {{ item.label }}
      </button>
      <span v-if="preset === 'custom'" class="chip active" data-testid="preset-custom">自定义</span>
    </div>

    <div class="policy-row">
      <label class="field inline">
        <span>长度</span>
        <input
          :value="modelValue.length"
          type="number"
          min="1"
          max="128"
          step="1"
          inputmode="numeric"
          data-testid="policy-length"
          @input="onLength"
        />
      </label>
      <p class="muted small" data-testid="policy-summary">{{ summary }}</p>
    </div>

    <div class="class-grid">
      <div v-for="item in states" :key="item.key" class="class-row" :data-testid="`class-row-${item.key}`">
        <span class="class-name">{{ item.label }} <code>{{ item.short }}</code></span>
        <div class="seg" role="group" :aria-label="`${item.label}状态`">
          <button
            v-for="state in ['forbidden', 'allowed', 'required']"
            :key="state"
            type="button"
            :class="{ active: item.state === state }"
            :aria-pressed="item.state === state"
            :data-testid="`class-${item.key}-${state}`"
            @click="toggleClass(item.key, state as 'forbidden' | 'allowed' | 'required')"
          >
            {{ STATE_LABELS[state] }}
          </button>
        </div>
      </div>
    </div>

    <details class="advanced" :open="!compact">
      <summary>精确字符集（顺序敏感，不会自动排序或去重）</summary>
      <textarea
        :value="modelValue.charset"
        rows="3"
        spellcheck="false"
        data-testid="policy-charset"
        @input="onCharset"
      />
      <p class="muted small">
        共 {{ [...modelValue.charset].length }} 个字符。协议要求 2–94 个互异的可打印非空格 ASCII 字符；
        “允许”只表示可以出现，“必含”才会保证至少出现一次。
      </p>
    </details>

    <ul v-if="errors.length > 0" class="errors" data-testid="policy-errors">
      <li v-for="error in errors" :key="error">{{ error }}</li>
    </ul>

    <div class="policy-row">
      <button v-if="defaults" type="button" class="ghost" data-testid="policy-reset-defaults" @click="emit('reset')">
        恢复默认规则
      </button>
    </div>
  </section>
</template>
