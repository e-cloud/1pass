/**
 * 密码规则编辑器的纯函数层（Stage 4 T03）。
 *
 * 只有这一处把“用户意图”翻译成协议参数（charset + requiredMask），
 * UI 与测试共用，避免两套映射逻辑分叉。
 *
 * 约束（与 docs/PROTOCOL_DRAFT.md §5.1 一致）：
 *   - charset 是完整、有序、去重后的字符串，协议对其顺序敏感（密码输出依赖顺序）；
 *   - requiredMask 位序固定：bit0 小写、bit1 大写、bit2 数字、bit3 特殊符号；
 *   - 本模块只做编辑/校验/展示，不做密码学计算。
 */
import { CLASS_CHARS, PRESETS, MASKS, OnePassError } from "../crypto/protocol.mjs";

export const CLASS_DEFS = Object.freeze([
  { key: "lower", bit: 1, label: "小写字母", short: "a–z", chars: CLASS_CHARS[0] },
  { key: "upper", bit: 2, label: "大写字母", short: "A–Z", chars: CLASS_CHARS[1] },
  { key: "digits", bit: 4, label: "数字", short: "0–9", chars: CLASS_CHARS[2] },
  { key: "symbols", bit: 8, label: "特殊符号", short: "标点", chars: CLASS_CHARS[3] },
]);

export const PRESET_DEFS = Object.freeze([
  {
    id: "common72",
    label: "通用密码",
    hint: "72 个字符：大小写 + 数字 + 10 个符号，四类必含",
    charset: PRESETS.common72,
    mask: 15,
  },
  {
    id: "alnum62",
    label: "字母与数字",
    hint: "62 个字符：大小写 + 数字，三类必含，不含符号",
    charset: PRESETS.alphanumeric,
    mask: 7,
  },
  {
    id: "digits10",
    label: "纯数字",
    hint: "10 个数字，只允许数字",
    charset: PRESETS.digits,
    mask: 4,
  },
  {
    id: "ascii94",
    label: "完整字符集",
    hint: "94 个可打印非空格 ASCII，四类必含",
    charset: PRESETS.ascii94,
    mask: 15,
  },
]);

export const STATE_LABELS = Object.freeze({
  forbidden: "禁止",
  allowed: "允许",
  required: "必含",
});

/** 找出某个字符属于哪一类；不在任何类别内返回 null。 */
export function classifyChar(char) {
  for (const def of CLASS_DEFS) {
    if (def.chars.includes(char)) return def;
  }
  return null;
}

export function categoryChars(charset, key) {
  const def = CLASS_DEFS.find((item) => item.key === key);
  if (!def) throw new Error(`未知字符类别：${key}`);
  return [...charset].filter((char) => def.chars.includes(char)).length;
}

/** 三类状态：字体是否出现由 charset 决定，“必含”由 mask 决定。 */
export function categoryState(charset, mask, key) {
  const def = CLASS_DEFS.find((item) => item.key === key);
  if (!def) throw new Error(`未知字符类别：${key}`);
  if (categoryChars(charset, key) === 0) return "forbidden";
  return (mask & def.bit) !== 0 ? "required" : "allowed";
}

/**
 * 切换某类别的三状态。
 *
 * - forbidden：从有序字符集中删除该类别字符，并清除对应必含位；
 * - allowed：若字符集缺少该类字符，按协议固定类别字符表补到末尾（不改动已有顺序），清除必含位；
 * - required：同上补齐字符，再置必含位。
 *
 * 返回新的 { charset, mask }，不修改入参；删除后字符集不足 2 个时不在这里拒绝，
 * 由 validateEditor 给出面向用户的错误（避免按钮静默失效）。
 */
export function setCategory(charset, mask, key, next) {
  const def = CLASS_DEFS.find((item) => item.key === key);
  if (!def) throw new Error(`未知字符类别：${key}`);
  if (!["forbidden", "allowed", "required"].includes(next)) throw new Error(`未知状态：${String(next)}`);
  let outCharset = charset;
  let outMask = mask;
  if (next === "forbidden") {
    outCharset = [...charset].filter((char) => !def.chars.includes(char)).join("");
    outMask = mask & ~def.bit;
  } else {
    if (categoryChars(charset, key) === 0) outCharset = `${charset}${def.chars}`;
    outMask = next === "required" ? mask | def.bit : mask & ~def.bit;
  }
  return { charset: outCharset, mask: outMask & MASKS };
}

/** 预设匹配：字符集与掩码同时相等才算命中所选预设。 */
export function matchPreset(charset, mask) {
  const found = PRESET_DEFS.find((preset) => preset.charset === charset && preset.mask === mask);
  return found ? found.id : "custom";
}

export function applyPreset(id) {
  const preset = PRESET_DEFS.find((item) => item.id === id);
  if (!preset) throw new Error(`未知预设：${id}`);
  return { charset: preset.charset, mask: preset.mask };
}

/**
 * 校验密码规则，返回面向用户的中文错误列表（空数组 = 合法）。
 * 与 protocol.validateCharset / validatePolicy 的语义保持一致，但错误措辞写给用户看。
 */
export function validateEditor({ length, charset, mask }) {
  const errors = [];
  if (!Number.isInteger(length) || length < 1 || length > 128) {
    errors.push("密码长度必须是 1–128 的整数");
  }
  if (typeof charset !== "string" || charset.length < 2) {
    errors.push("字符集至少需要 2 个字符");
  } else {
    const chars = [...charset];
    for (const char of chars) {
      const code = char.codePointAt(0);
      if (char.length !== 1 || code < 0x21 || code > 0x7e) {
        errors.push(`字符集中包含不允许的字符：${JSON.stringify(char)}（只允许可打印非空格 ASCII）`);
        break;
      }
    }
    if (new Set(chars).size !== chars.length) {
      errors.push("字符集中存在重复字符；顺序必须保留，不能自动去重");
    }
    if (chars.length > 94) errors.push("字符集最多 94 个字符");
  }
  if (!Number.isInteger(mask) || mask < 0 || mask > MASKS) {
    errors.push("必需字符类掩码必须在 0–15 之间");
  } else if (typeof charset === "string") {
    for (const def of CLASS_DEFS) {
      if ((mask & def.bit) !== 0 && categoryChars(charset, def.key) === 0) {
        errors.push(`已勾选“必含${def.label}”，但字符集中没有该类字符`);
      }
    }
    const requiredCount = [1, 2, 4, 8].filter((bit) => (mask & bit) !== 0).length;
    if (Number.isInteger(length) && length < requiredCount) {
      errors.push(`长度 ${length} 小于必含类别数量 ${requiredCount}`);
    }
  }
  return errors;
}

/** 供界面展示的一行策略摘要（不含秘密）：位长 · 预设 · 必含类别。 */
export function policySummary({ length, charset, mask }) {
  const preset = matchPreset(charset, mask);
  const presetLabel =
    preset === "custom" ? "自定义字符" : PRESET_DEFS.find((item) => item.id === preset)?.label ?? "自定义字符";
  const requiredCount = [1, 2, 4, 8].filter((bit) => (mask & bit) !== 0).length;
  const requiredText =
    requiredCount === 0 ? "无必含" : requiredCount === 4 ? "四类字符必含" : `${requiredCount} 类字符必含`;
  return `${length} 位 · ${presetLabel} · ${requiredText}`;
}

/** 首次进入时允许直接调用的默认规则（与全局 Profile defaults 结构一致）。 */
export function defaultPolicy() {
  return { length: 16, charset: PRESETS.common72, requiredMask: 15 };
}

/**
 * 把规则转换为协议参数（仅字段改名），供 worker 调用。
 * 保持独立函数：以后 UI 想改数据结构时只需改这里，密码学参数不变。
 */
export function toDerivePolicy({ length, charset, mask }) {
  return { length, charset, requiredMask: mask };
}

export { OnePassError };
