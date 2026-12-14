// OnePass Modern · modern-domain-v1 正式规则（2026-12-14 随协议冻结，PSL 快照 2026-05-24）
//
// 本模块只做“自动域名 → 建议 Site ID”的纯函数计算，不发送任何网络请求、不保存 URL。
// 设计文档 §7.1 的候选规范在此实现为可执行定义，供 JS（浏览器/Node）、Python 独立参考实现对比。
//
// 调用约定：suggestSiteId(rawInput, psl)，其中 psl 需提供 parse(hostname, { allowPrivateDomains })。
// 之所以注入 psl 而不在此直接 import tldts：Node 端用 createRequire 载入同一版本、浏览器端由
// Vite 打包同一版本，保证两侧跑的是同一份 PSL 快照，而不是两套传递依赖。

export const DOMAIN_RULE_ID = "modern-domain-v1";
export const MAX_INPUT_UTF16_UNITS = 16384; // §5.2 候选原始上限，V05 一并覆盖
const TRIM_ASCII_WS = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g;
const SCHEME_PREFIX = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
const IPV4_CANONICAL = /^\d{1,3}(\.\d{1,3}){3}$/;

const fail = (reason, extra = {}) => ({ ok: false, kind: "reject", reason, ...extra });

function classify(hostname, psl, meta) {
  const plainBase = { publicSuffix: null, registrableDomain: null, isIcann: false, isPrivate: false };
  // IPv6：WHATWG URL.hostname 保留方括号（如 [::1]），按文档要求原样保留
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    // T03：IP 一律要求用户确认，不自动合并为“站点”；同时给出稳定的机器可读原因。
    return { ok: true, kind: "ipv6", siteId: hostname, hostname, needsConfirmation: true, confirmReason: "ip-address", ...meta, ...plainBase };
  }
  if (IPV4_CANONICAL.test(hostname)) {
    return { ok: true, kind: "ipv4", siteId: hostname, hostname, needsConfirmation: true, confirmReason: "ip-address", ...meta, ...plainBase };
  }
  if (hostname === "localhost") {
    return { ok: true, kind: "localhost", siteId: "localhost", hostname, needsConfirmation: false, ...meta, ...plainBase };
  }
  const p = psl.parse(hostname, { allowPrivateDomains: true });
  const suffixKnown = p.isIcann === true || p.isPrivate === true;
  const base = {
    ...meta,
    hostname,
    publicSuffix: p.publicSuffix ?? null,
    registrableDomain: p.domain ?? null,
    isIcann: p.isIcann === true,
    isPrivate: p.isPrivate === true,
  };
  // 公共后缀本身、未知后缀、内网域名：tldts 也会切出 domain，但不得盲目合并成 eTLD+1
  if (p.domain && suffixKnown) {
    return { ok: true, kind: "etld1", siteId: p.domain, needsConfirmation: false, ...base };
  }
    return { ok: true, kind: "fallback", siteId: hostname, needsConfirmation: true, confirmReason: "unknown-or-private-suffix", ...base };
}

/**
 * @param {unknown} rawInput 用户粘贴的 URL 或裸主机名
 * @param {{parse: (h: string, o: {allowPrivateDomains: boolean}) => any}} psl tldts 兼容对象
 */
export function suggestSiteId(rawInput, psl) {
  if (typeof rawInput !== "string") return fail("input_not_string", { got: rawInput === undefined ? "undefined" : typeof rawInput });
  if (rawInput.length > MAX_INPUT_UTF16_UNITS) {
    return fail("input_too_long", { utf16Units: rawInput.length, limit: MAX_INPUT_UTF16_UNITS });
  }
  const input = rawInput.replace(TRIM_ASCII_WS, "");
  if (input === "") return fail("empty_input");

  const scheme = SCHEME_PREFIX.exec(input);
  if (scheme) {
    let url;
    try {
      url = new URL(input);
    } catch {
      return fail("invalid_url");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return fail("unsupported_scheme", { scheme: url.protocol });
    }
    if (url.username !== "" || url.password !== "") return fail("url_has_credentials");
    if (url.hostname === "") return fail("url_missing_host");
    // WHATWG URL.hostname 保留末尾根标签点；按文档要求先去掉单个末尾点再做 PSL 解析
    let host = url.hostname;
    if (!host.startsWith("[") && host.endsWith(".")) {
      if (host.endsWith("..")) return fail("url_trailing_multiple_dots");
      host = host.slice(0, -1);
      if (host === "") return fail("url_trailing_dot_only");
    }
    return classify(host, psl, { source: "url", input });
  }

  // 裸主机名：明确拒绝各种歧义写法，不自行猜测
  if (/\s/.test(input)) return fail("bare_whitespace_in_host");
  if (/[/?#@\\%]/.test(input)) return fail("bare_contains_delimiter");
  const bracketed = input.startsWith("[");
  if (bracketed !== input.endsWith("]")) return fail("bare_unbalanced_brackets");
  if (!bracketed && input.includes(":")) return fail("bare_port_or_ipv6_not_allowed");

  let host = input;
  if (!bracketed && host.endsWith(".")) {
    if (host.endsWith("..")) return fail("bare_trailing_multiple_dots");
    host = host.slice(0, -1); // 单个末尾根标签点允许移除
    if (host === "") return fail("bare_trailing_dot_only");
  }
  if (!bracketed) {
    const labels = host.split(".");
    if (labels.length > 1 && labels.some((label) => label === "")) return fail("bare_empty_label");
    if (labels.some((label) => label.length > 63)) return fail("bare_label_too_long");
    if (labels.some((label) => label.length === 0)) return fail("bare_empty_label");
  }

  let hostname;
  try {
    // 借 WHATWG URL 完成 UTS46/大小写规范化，再取 hostname；解析后必须与输入语义一致
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return fail("invalid_hostname");
  }
  if (hostname === "") return fail("bare_empty_host");
  return classify(hostname, psl, { source: "bare", input });
}

// 供 Python 参考实现对齐的显式规范化步骤说明（不参与计算，仅用于报告引用）
export const DOMAIN_RULE_STEPS = Object.freeze([
  "1. 字符串类型校验；原始上限 16384 UTF-16 码元",
  "2. 仅裁剪首尾 ASCII 空白（空格、TAB、LF、FF、CR），内部空白拒绝",
  "3. 形如 <scheme>:// 按 WHATWG URL 解析：仅接受 http/https，拒绝携带用户凭据",
  "4. 裸主机名：拒绝空白、/ ? # @ \\ %、未配对方括号、非方括号内的冒号（端口/裸 IPv6 歧义）",
  "5. 裸主机名允许单个末尾根标签点并移除；多个末尾点、空标签、超 63 字节标签拒绝",
  "6. 借 WHATWG URL 完成 ASCII 小写与 UTS46 到 Punycode 的转换，取 URL.hostname",
  "7. IPv6 保留方括号；IPv4 采用 WHATWG 规范化后的 4 段十进制形式；两者都需要用户显式确认（confirmReason=ip-address）",
  "8. localhost（ASCII 小写精确匹配）直接作为 Site ID",
  "9. 其余交给 tldts(固定版本, allowPrivateDomains:true)：仅当 isIcann 或 isPrivate 命中时取 eTLD+1",
  "10. 公共后缀本身、未知后缀、内网域名回退为完整规范 Hostname，并标记 needsConfirmation=true（confirmReason=unknown-or-private-suffix）",
]);
