/**
 * v0（0.5.0 / 0.5.1）页面自动化辅助。
 *
 * 两套页面的 DOM 结构一致：`.onePassPanel > form#onePass`，字段
 * #domain / #name / #pass / #passOutLen(select) / #charset(select) / #itCount / #salt，
 * 提交后由 `view.js` 的 submit 处理器同步写入 output#op_keygen。
 *
 * 说明：
 *   - 0.5.0 归档的 pwa.html 里 $PASS_OUT_RANGE$ / $IT_COUNT$ 是运行时由
 *     `view.initMobile -> preRender` 注入的；0.5.1 的 dist 是构建期替换。
 *   - `storage.recoverFromStorage` 把 localStorage 的字符串原样赋给 state，
 *     导致 preRender 里 `state.passOutLen === val`（字符串 vs 数字）永不成立，
 *     select 会默认选中第一项（6）。因此每次生成前都必须显式设置全部字段。
 */

/** 固定 Salt（任务书指定）。 */
export const FIXED_SALT = "9rjixtK35p091K2glFZWDgueRFqmSNfX";

/** 虚构测试主密码（>=6 位，满足 pattern=".{6,}"）。 */
export const TEST_PASSWORD = "Legacy-Parity-Secret-2026";

/** v0 的 5 个 localStorage 键；preload 后 state 与表单一致，避免 salt 变更确认弹窗。 */
export function v0StorageDump(overrides = {}) {
  return {
    "onepass.salt": FIXED_SALT,
    "onepass.itCount": "100",
    "onepass.passOutLen": "16",
    "onepass.charset": "94",
    "onepass.user-confirm": "true",
    ...overrides,
  };
}

/** 新建页面并挂好日志/对话框处理：自动接受 confirm、禁用 HTTP 缓存（SW 缓存不受影响）。 */
export async function prepareBrowserPage(browser, logs) {
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  await page.setCacheEnabled(false);
  page.on("console", (msg) => {
    const location = msg.location();
    logs.push({ kind: "console", type: msg.type(), text: msg.text(), url: location ? location.url : "" });
  });
  page.on("pageerror", (error) => {
    logs.push({ kind: "pageerror", text: error.message, url: page.url() });
  });
  page.on("requestfailed", (request) => {
    logs.push({ kind: "requestfailed", url: request.url(), error: request.failure()?.errorText || "unknown" });
  });
  page.on("dialog", async (dialog) => {
    logs.push({ kind: "dialog", type: dialog.type(), message: dialog.message(), url: page.url() });
    try {
      await dialog.accept();
    } catch {
      /* 对话框可能已被其它路径关闭 */
    }
  });
  return page;
}

/** 打开 v0 PWA 页面并等待表单就绪。 */
export async function gotoAndWaitForm(page, url) {
  await page.goto(url, { waitUntil: "load", timeout: 30000 });
  await page.waitForSelector("#op_keygen", { timeout: 15000 });
  return page;
}

/** 打开 v0 PWA 页面（组合便捷方法）。 */
export async function preparePage(browser, url, logs) {
  const page = await prepareBrowserPage(browser, logs);
  return gotoAndWaitForm(page, url);
}

/** 在页面内写入 v0 配置后重新加载，让 state 与表单来自同一份配置。 */
export async function preloadStorageAndReload(page, dump) {
  await page.evaluate((storage) => {
    for (const [key, value] of Object.entries(storage)) {
      localStorage.setItem(key, value);
    }
  }, dump);
  await page.reload({ waitUntil: "load", timeout: 30000 });
  await page.waitForSelector("#op_keygen", { timeout: 15000 });
  return pageState(page);
}

/** 页面基础信息（版本标签、salt、可选项数量等）。 */
export async function pageState(page) {
  return page.evaluate(() => {
    const q = (selector) => document.querySelector(selector);
    const versionEl = document.querySelector(".opp-title span:last-child");
    return {
      url: location.href,
      title: document.title,
      versionLabel: versionEl ? versionEl.textContent.trim() : null,
      saltValue: q("#salt") ? q("#salt").value : null,
      passOutLenOptions: q("#passOutLen") ? q("#passOutLen").options.length : 0,
      charsetOptions: q("#charset") ? Array.from(q("#charset").options).map((o) => o.value) : [],
      itCountValue: q("#itCount") ? q("#itCount").value : null,
      hasPanel: !!document.querySelector("#onepass-wrapper"),
    };
  });
}

/**
 * 填写表单并触发 submit。返回生成的密码与字段回显。
 * 用 dispatchEvent 而非 click，避免 required/pattern 的原生校验阻断（真实用户路径仍是同一 submit 处理器）。
 */
export async function fillAndGenerate(page, testCase) {
  return page.evaluate((payload) => {
    const q = (selector) => document.querySelector(selector);
    const form = q("#onePass");
    const set = (selector, value) => {
      const el = q(selector);
      if (!el) throw new Error("缺少元素 " + selector);
      el.value = String(value);
    };

    set("#domain", payload.site);
    set("#name", payload.account);
    set("#pass", payload.password);
    set("#passOutLen", payload.params.passOutLen);
    set("#charset", payload.params.charset);
    set("#itCount", payload.params.itCount);
    set("#salt", payload.params.salt);
    q("#op_keygen").textContent = "";

    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    return {
      output: q("#op_keygen").textContent,
      echo: {
        domain: q("#domain").value,
        name: q("#name").value,
        charset: q("#charset").value,
        passOutLen: q("#passOutLen").value,
        itCount: q("#itCount").value,
        salt: q("#salt").value,
        optionCount: q("#passOutLen").options.length,
      },
    };
  }, testCase);
}

/** 读取同源运行时快照：localStorage、CacheStorage 名称/条目数、SW 注册与控制器、data-* 属性。 */
export async function runtimeSnapshot(page) {
  return page.evaluate(async () => {
    const snapshot = {
      url: location.href,
      title: document.title,
      localStorage: {},
      sessionStorageSize: sessionStorage.length,
      caches: {},
      registrations: [],
      controller: null,
      dataset: { ...document.documentElement.dataset },
      serviceWorkerSupported: "serviceWorker" in navigator,
    };

    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      snapshot.localStorage[key] = localStorage.getItem(key);
    }

    if ("caches" in window) {
      const names = await caches.keys();
      for (const name of names) {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        snapshot.caches[name] = keys.length;
      }
    }

    if ("serviceWorker" in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      snapshot.registrations = await Promise.all(
        registrations.map(async (registration) => {
          const worker = registration.active || registration.waiting || registration.installing;
          return {
            scope: registration.scope,
            scriptURL: worker && worker.scriptURL ? worker.scriptURL : null,
            activeState: registration.active ? registration.active.state : null,
            hasWaiting: !!registration.waiting,
            hasInstalling: !!registration.installing,
          };
        }),
      );
      snapshot.controller = navigator.serviceWorker.controller
        ? navigator.serviceWorker.controller.scriptURL
        : null;
    }

    return snapshot;
  });
}

/** 轮询等待至少一个 scope 匹配的 SW 进入 activated；返回最后一次快照。 */
export async function waitForServiceWorker(page, scopeIncludes = "/", timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = null;
  while (Date.now() < deadline) {
    snapshot = await runtimeSnapshot(page);
    const activated = (snapshot.registrations || []).some(
      (registration) => registration.activeState === "activated" && registration.scope.includes(scopeIncludes),
    );
    if (activated) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return snapshot;
}

/** 断言某个字符集下输出字符是否合法（用于证明页面确实按所选 charset 生成）。 */
export function charsetCheck(output, charset) {
  if (!output) return { valid: false, reason: "空输出" };
  let allowed;
  if (charset === 10) allowed = /^[0-9]+$/;
  else if (charset === 62) allowed = /^[A-Za-z0-9]+$/;
  else if (charset === 64) allowed = /^[A-Za-z0-9+/]+$/;
  else if (charset === 94) allowed = /^[\x21-\x7e]+$/;
  else return { valid: false, reason: "未知字符集" };
  return allowed.test(output)
    ? { valid: true }
    : { valid: false, reason: "出现字符集之外的字符", sample: output };
}
