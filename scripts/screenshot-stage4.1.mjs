/**
 * Stage 4.1 真实浏览器截图与可访问性检查。
 *
 * 产出任务书要求的 10 张截图 + 改造前对照（改造前由 git 历史单独提取），
 * 并在 1280×900 / 768 / 390×844 / 320 宽度下检查：
 *   - 无横向溢出；主要触控目标 ≥44px；输入框有明确 Label；
 *   - 文字对比度 ≥4.5:1（关键文本）；键盘焦点可见；折叠按钮 aria-expanded 可读；
 *   - aria-live 区域不包含实际密码。
 *
 * 用法：node scripts/screenshot-stage4.1.mjs [--dist dist]
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "reports", "Stage4.1_验证");
const SHOTS = path.join(OUT, "screens");
const GOLDEN_SALT_B64 = "AAECAwQFBgcICQoLDA0ODw";
const GOLDEN_CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";
const GOLDEN_FP = "F5C5-70C8-9E20";
const GOLDEN_MASTER = "test-only-master-🔒";

const store = {
  schema: "onepass.v1.store",
  version: 3,
  profile: {
    id: "p-golden",
    name: "全局配置",
    protocol: "onepass-modern-v1",
    saltB64: GOLDEN_SALT_B64,
    domainRule: "modern-domain-v1",
    defaults: { length: 16, charset: GOLDEN_CHARSET, requiredMask: 15 },
    fingerprint: GOLDEN_FP,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  },
  legacy: [],
  migration: { pending: false, candidateId: null, notes: [] },
  preferences: {},
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await mkdir(SHOTS, { recursive: true });

const server = await startServer({ root: "dist", port: 48121, isolation: false });
const { browser, version } = await launchBrowser();
const report = { stage: "stage4.1", browser: version, shots: [], a11y: {}, startedAt: new Date().toISOString() };

async function setValue(page, id, text) {
  await page.evaluate(
    (testId, value) => {
      const el = document.querySelector(`[data-testid="${testId}"]`);
      if (!el) throw new Error(`缺少元素 ${testId}`);
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    id,
    text,
  );
}

async function click(page, id) {
  await page.evaluate((testId) => {
    const el = document.querySelector(`[data-testid="${testId}"]`);
    if (!el) throw new Error(`缺少元素 ${testId}`);
    el.click();
  }, id);
}

async function seed(page, value = store) {
  await page.evaluate((v) => localStorage.setItem("onepass.v1.store", JSON.stringify(v)), value);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="generate-panel"]', { timeout: 15000 });
}

async function generate(page) {
  await setValue(page, "site-input", "example.com");
  await sleep(80);
  await setValue(page, "master-input", GOLDEN_MASTER);
  await click(page, "generate-button");
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  await sleep(350);
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
  report.shots.push(`${name}.png`);
}

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });

  // 1. 桌面默认生成页（单卡片、两个折叠、单一主操作）
  await page.goto(`${server.url}/v1/?e2e=1`, { waitUntil: "networkidle0" });
  await seed(page);
  await generate(page);
  await shot(page, "01-desktop-default-generate");

  // 2/3. 窄屏默认与结果
  await page.setViewport({ width: 390, height: 844 });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="generate-panel"]');
  await shot(page, "02-narrow-default-generate");
  await generate(page);
  await shot(page, "03-narrow-result");

  // 4. 展开的密码规则编辑器
  await page.setViewport({ width: 1280, height: 900 });
  await page.reload({ waitUntil: "networkidle0" });
  await seed(page);
  await click(page, "policy-toggle");
  await page.waitForSelector('[data-testid="policy-editor"]');
  await shot(page, "04-desktop-rules-expanded");

  // 5. 展开的账号与密码轮换
  await click(page, "policy-toggle");
  await click(page, "account-toggle");
  await click(page, "revision-inc");
  await sleep(80);
  await shot(page, "05-desktop-account-expanded");

  // 6. 例外参数导入状态
  await click(page, "account-toggle");
  await click(page, "open-exception");
  await page.waitForSelector('[data-testid="exception-json"]');
  await setValue(
    page,
    "exception-json",
    JSON.stringify(
      {
        protocol: "onepass-modern-v1",
        profileSalt: GOLDEN_SALT_B64,
        siteId: "example.com",
        accountId: "",
        revision: 0,
        length: 16,
        charset: GOLDEN_CHARSET,
        requiredMask: 15,
      },
      null,
      2,
    ),
  );
  await shot(page, "06-desktop-exception-import");

  // 7. 首次使用（无全局配置）
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="no-profile"]');
  await shot(page, "07-desktop-first-use");

  // 8. 设置首页
  await seed(page);
  await click(page, "settings-button");
  await page.waitForSelector('[data-testid="settings-panel"]', { timeout: 8000 });
  await shot(page, "08-desktop-settings-home");

  // 9. 全局配置与默认规则详情（展开两个折叠）
  await page.evaluate(() => {
    document.querySelector('[data-testid="global-profile"]').open = true;
    document.querySelector('[data-testid="defaults-section"]').open = true;
  });
  await sleep(120);
  await shot(page, "09-desktop-settings-config-defaults");

  // 10. 代表性错误状态：规则非法 → 明确原因且主按钮禁用
  await click(page, "back-button");
  await page.waitForSelector('[data-testid="generate-panel"]');
  await click(page, "policy-toggle");
  await page.waitForSelector('[data-testid="policy-editor"]');
  await setValue(page, "policy-length", "3");
  await sleep(150);
  await shot(page, "10-desktop-invalid-rules");

  // ---------- 可访问性与响应式检查 ----------
  const contrastScript = () => {
    const parse = (value) => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const parts = m[1].split(/[,/\s]+/).filter(Boolean).map(Number);
      return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
    };
    const blend = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
    });
    const luminance = ({ r, g, b }) => {
      const channel = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const ratio = (fg, bg) => {
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const backgroundOf = (element) => {
      let node = element;
      const layers = [];
      while (node && node !== document.documentElement) {
        const cs = getComputedStyle(node);
        if (cs.backgroundImage && cs.backgroundImage !== "none") {
          return { r: 234, g: 247, b: 246, a: 1 };
        }
        const color = parse(cs.backgroundColor);
        if (color && color.a > 0) layers.push(color);
        if (color && color.a === 1) break;
        node = node.parentElement;
      }
      let base = { r: 255, g: 255, b: 255, a: 1 };
      for (let i = layers.length - 1; i >= 0; i -= 1) base = blend(layers[i], base);
      return base;
    };
    const samples = [
      [".label", "表单标签"],
      [".help", "辅助说明"],
      ["[data-testid='site-id-display']", "站点标识"],
      [".fold-summary", "折叠摘要"],
      ["[data-testid='generate-button']", "主按钮"],
      [".badge", "状态徽标"],
      ["footer", "页脚"],
    ];
    return samples.map(([selector, name]) => {
      const element = document.querySelector(selector);
      if (!element) return { name, ok: false, detail: "missing" };
      const cs = getComputedStyle(element);
      const color = parse(cs.color);
      if (!color) return { name, ok: false, detail: "no color" };
      const result = ratio(blend(color, backgroundOf(element)), backgroundOf(element));
      return { name, selector, ratio: Math.round(result * 100) / 100, ok: result >= 4.5 };
    });
  };

  const a11yAt = async (width, height) => {
    await page.setViewport({ width, height });
    await page.reload({ waitUntil: "networkidle0" });
    await seed(page);
    await generate(page);
    const data = await page.evaluate(() => {
      const overflow = {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
      const targets = [
        "generate-button",
        "site-input",
        "master-input",
        "settings-button",
        "policy-toggle",
        "account-toggle",
        "master-visibility",
        "open-exception",
        "export-exception",
      ];
      const touch = targets.map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!el) return { id, ok: true, skipped: true };
        const rect = el.getBoundingClientRect();
        return { id, height: Math.round(rect.height), width: Math.round(rect.width), ok: rect.height >= 44 };
      });
      const labelled = ["site-input", "master-input", "policy-length", "revision-input"].map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!el) return { id, ok: true, skipped: true };
        const label = el.closest("label")?.innerText?.trim() ?? el.getAttribute("aria-label") ?? "";
        return { id, label, ok: label.length > 0 };
      });
      const ariaNames = ["settings-button", "master-visibility", "copy-fingerprint", "toggle-visibility", "copy-password"].map(
        (id) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          if (!el) return { id, ok: false, detail: "missing" };
          const name = el.getAttribute("aria-label") ?? el.getAttribute("title") ?? el.innerText.trim();
          return { id, name, ok: name.length > 0 };
        },
      );
      const folds = ["policy-toggle", "account-toggle"].map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        return { id, ariaExpanded: el?.getAttribute("aria-expanded") ?? null, ok: el?.hasAttribute("aria-expanded") === true };
      });
      const password = document.querySelector('[data-testid="generated-password"]')?.getAttribute("data-password") ?? "";
      const live = [...document.querySelectorAll("[aria-live]")].map((el) => el.textContent ?? "");
      const bodyText = document.body.innerText;
      const banned = ["Site ID", "Revision", "mask=", "eTLD", "Argon2id", "KDF", "Profile", "Service Worker", "DRAFT"]
        .filter((term) => bodyText.includes(term));
      const primaryButtons = [...document.querySelectorAll(".btn-primary")].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }).length;
      return {
        overflow,
        touch,
        labelled,
        ariaNames,
        folds,
        liveLeak: password.length > 0 && live.some((text) => text.includes(password)),
        bannedTerms: banned,
        primaryButtons,
      };
    });
    const contrast = await page.evaluate(contrastScript);
    return { viewport: `${width}x${height}`, ...data, contrast };
  };

  report.a11y.desktop = await a11yAt(1280, 900);
  report.a11y.tablet = await a11yAt(768, 1024);
  report.a11y.phone = await a11yAt(390, 844);
  report.a11y.minimum = await a11yAt(320, 640);

  // 长站点标识 / 长字符集不破坏布局
  await page.setViewport({ width: 390, height: 844 });
  await page.reload({ waitUntil: "networkidle0" });
  await seed(page);
  await setValue(page, "site-input", `${"very-long-subdomain-".repeat(8)}example.com/path`);
  await click(page, "policy-toggle");
  await setValue(page, "policy-charset", "ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkjihgfedcba0123456789!@#$%^&*_-");
  await sleep(150);
  report.a11y.longContent = await page.evaluate(() => {
    const overflow = {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
    return { overflow, ok: overflow.scrollWidth <= overflow.clientWidth + 1 };
  });

  // 键盘焦点可见性
  await page.setViewport({ width: 1280, height: 900 });
  await page.reload({ waitUntil: "networkidle0" });
  await seed(page);
  await page.keyboard.press("Tab");
  report.a11y.keyboard = await page.evaluate(() => {
    const el = document.activeElement;
    const cs = getComputedStyle(el);
    return {
      tag: el?.tagName ?? "",
      testid: el?.getAttribute?.("data-testid") ?? "",
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
      ok: Boolean(el) && cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2,
    };
  });
} finally {
  report.finishedAt = new Date().toISOString();
  await mkdir(path.join(OUT, "_raw"), { recursive: true });
  await writeFile(path.join(OUT, "_raw", "ui-a11y.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await browser.close();
  await server.close();
}

const failures = [];
for (const [name, data] of Object.entries(report.a11y)) {
  if (name === "keyboard") continue;
  if (!data) continue;
  if (name === "longContent") continue;
  if (data.overflow.scrollWidth > data.overflow.clientWidth + 1) failures.push(`${name} 横向溢出`);
  for (const item of data.touch) if (!item.ok) failures.push(`${name} 触控高度不足: ${item.id}`);
  for (const item of data.labelled) if (!item.ok) failures.push(`${name} 缺少 Label: ${item.id}`);
  for (const item of data.ariaNames) if (!item.ok) failures.push(`${name} 缺少可访问名称: ${item.id}`);
  for (const item of data.folds) if (!item.ok) failures.push(`${name} 折叠缺少 aria-expanded: ${item.id}`);
  if (data.liveLeak) failures.push(`${name} aria-live 泄漏密码`);
  for (const item of data.contrast) if (!item.ok) failures.push(`${name} 对比度不足: ${item.name} ${item.ratio ?? item.detail}`);
  if (data.bannedTerms.length > 0) failures.push(`${name} 出现工程术语: ${data.bannedTerms.join(",")}`);
  if (data.primaryButtons > 1) failures.push(`${name} 存在多个主操作按钮: ${data.primaryButtons}`);
}
if (report.a11y.longContent && !report.a11y.longContent.ok) failures.push("长输入导致横向溢出");
if (!report.a11y.keyboard?.ok) failures.push("键盘焦点不可见");
console.log(JSON.stringify({ shots: report.shots.length, failures }, null, 2));
if (failures.length > 0) process.exitCode = 1;
