// V05 浏览器侧入口：把 modern-domain-v1 的纯函数暴露给 puppeteer/
// 页面不发起任何跨源请求；tldts 由 Vite 打包进同源 bundle（固定 7.6.7 版本与 PSL 快照）。
import * as tldts from "tldts";
import { DOMAIN_RULE_ID, DOMAIN_RULE_STEPS, suggestSiteId } from "../shared/domain.mjs";

// tldts 的 es6 构建不导出 packageVersion（Vite 会报 IMPORT_IS_UNDEFINED），
// 这里固定为 package.json 中锁定的版本，避免运行期读取不存在的导出。
const TLDTS_VERSION = "7.6.7";

const status = document.getElementById("status");
const output = document.getElementById("output");

const api = {
  ruleId: DOMAIN_RULE_ID,
  steps: DOMAIN_RULE_STEPS,
  psl: () => ({ name: "tldts", version: TLDTS_VERSION }),
  env: () => ({
    userAgent: navigator.userAgent,
    language: navigator.language,
    location: location.href,
    secureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated === true,
  }),
  suggest: (input) => suggestSiteId(input, tldts),
  suggestAll: (cases) =>
    cases.map((c) => ({ id: c.id, input: c.input, result: suggestSiteId(c.input, tldts) })),
};

window.v05 = api;
if (status && output) {
  status.textContent = `modern-domain-v1 就绪（tldts ${TLDTS_VERSION}）`;
  output.textContent = DOMAIN_RULE_STEPS.join("\n");
}
