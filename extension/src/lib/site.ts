/**
 * 当前标签页站点上下文（Popup 自动模式）。
 *
 * 域名解析只调用 V1 的 suggest()（固定 tldts + PSL 实现），扩展不复制第二套规则。
 * 这里只负责把标签页 URL、activeTab 授权状态和解析结果整理成界面快照。
 */
import { suggest, describeSuggestion, type DomainSuggestion } from "../../../v1/src/lib/domain";

export interface RawTabInfo {
  id?: number;
  url?: string;
}

export interface TabSiteContext {
  tabId: number | null;
  urlAvailable: boolean;
  url: string | null;
  origin: string | null;
  host: string | null;
  insecure: boolean;
  autoOk: boolean;
  siteId: string;
  needsConfirmation: boolean;
  confirmReason: string | null;
  suggestion: DomainSuggestion | null;
  /** 给用户看的说明：为什么不能自动识别，或解析结果说明。 */
  message: string;
  /** 自动识别不可用时作为原因展示；可与 message 合并。 */
  reason: string | null;
}

export async function queryActiveTab(): Promise<RawTabInfo | undefined> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

function emptyContext(reason: string, message: string, tabId: number | null = null): TabSiteContext {
  return {
    tabId,
    urlAvailable: false,
    url: null,
    origin: null,
    host: null,
    insecure: false,
    autoOk: false,
    siteId: "",
    needsConfirmation: false,
    confirmReason: null,
    suggestion: null,
    message,
    reason,
  };
}

/** 把 tabs.query 的结果转换成自动站点上下文；不持久化 URL。 */
export function analyzeTab(tab: RawTabInfo | undefined): TabSiteContext {
  const tabId = typeof tab?.id === "number" ? tab.id : null;
  if (!tab || typeof tab.url !== "string" || tab.url === "") {
    return emptyContext(
      "url-unavailable",
      "无法读取当前标签页地址（未获得 activeTab 授权或地址不可用）。请手动输入站点标识。",
      tabId,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(tab.url);
  } catch {
    return emptyContext("invalid-url", "当前标签页地址不合法，无法自动识别；请手动输入站点标识。", tabId);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ...emptyContext(
        "unsupported-scheme",
        "当前页面不是 HTTP(S) 页面（浏览器内部页面或本地文件），无法自动识别；请手动输入站点标识。",
        tabId,
      ),
      urlAvailable: true,
      host: parsed.hostname || null,
      origin: parsed.origin !== "null" ? parsed.origin : null,
    };
  }
  const suggestion = suggest(tab.url);
  if (!suggestion.ok || !suggestion.siteId) {
    return {
      tabId,
      urlAvailable: true,
      url: tab.url,
      origin: parsed.origin,
      host: parsed.hostname,
      insecure: parsed.protocol === "http:",
      autoOk: false,
      siteId: "",
      needsConfirmation: false,
      confirmReason: null,
      suggestion,
      message: `无法从当前地址识别站点标识（${suggestion.reason ?? "未知原因"}）。请手动输入站点标识。`,
      reason: suggestion.reason ?? "parse-failed",
    };
  }
  const description = describeSuggestion(suggestion);
  return {
    tabId,
    urlAvailable: true,
    url: tab.url,
    origin: parsed.origin,
    host: parsed.hostname,
    insecure: parsed.protocol === "http:",
    autoOk: true,
    siteId: suggestion.siteId,
    needsConfirmation: suggestion.needsConfirmation === true,
    confirmReason: suggestion.confirmReason ?? null,
    suggestion,
    message: description,
    reason: suggestion.reason ?? null,
  };
}

/**
 * 提交前 / 复制前的站点上下文检查。
 * 同一来源站点仅路径变化且生成标识不变时返回 same=true（不无意义重置）；
 * tabId、origin、自动生成标识任一变化，或 URL 授权丢失时返回 same=false。
 */
export function compareSiteContext(
  snapshot: TabSiteContext,
  currentTab: RawTabInfo | undefined,
): { same: boolean; reason: string | null } {
  if (!snapshot.autoOk || snapshot.tabId === null) {
    return { same: false, reason: "当前不是可校验的自动站点上下文" };
  }
  const next = analyzeTab(currentTab);
  if (!next.autoOk) return { same: false, reason: next.message };
  if (next.tabId === null || next.tabId !== snapshot.tabId) {
    return { same: false, reason: "当前活动标签页已切换" };
  }
  if (next.origin !== snapshot.origin) {
    return { same: false, reason: "当前站点来源已变化" };
  }
  if (next.siteId !== snapshot.siteId) {
    return { same: false, reason: "自动站点标识已变化" };
  }
  return { same: true, reason: null };
}
