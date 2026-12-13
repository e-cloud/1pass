/**
 * 域名规则适配层：把 tldts（固定 7.6.7）注入 Stage 1 已验证的 modern-domain-v1 实现。
 * 不在本层做第二次解析，避免与 V05 的行为出现分叉。
 */
import * as tldts from "tldts";
import { suggestSiteId } from "../crypto/domain.mjs";

export interface DomainSuggestion {
  ok: boolean;
  kind?: string;
  siteId?: string;
  hostname?: string;
  needsConfirmation?: boolean;
  confirmReason?: string;
  reason?: string;
  publicSuffix?: string | null;
  registrableDomain?: string | null;
  isIcann?: boolean;
  isPrivate?: boolean;
  source?: string;
}

export function suggest(rawInput: string): DomainSuggestion {
  return suggestSiteId(rawInput, tldts) as DomainSuggestion;
}

export const CONFIRM_REASON_TEXT: Record<string, string> = {
  "ip-address": "这是 IP 地址：不会自动合并为站点，请确认是否用完整地址作为 Site ID。",
  "unknown-or-private-suffix": "无法识别公共后缀（可能是内网域名或新后缀）：不会自动合并为 eTLD+1，请确认。",
};

export function describeSuggestion(suggestion: DomainSuggestion): string {
  if (!suggestion.ok) return `无法识别：${suggestion.reason ?? "未知原因"}`;
  if (suggestion.kind === "etld1") return `自动合并为 eTLD+1：${suggestion.siteId}`;
  if (suggestion.kind === "localhost") return "localhost 直接作为 Site ID";
  if (suggestion.kind === "ipv4" || suggestion.kind === "ipv6") return "IP 地址：需要确认";
  return `回退为完整主机名：${suggestion.siteId}`;
}
