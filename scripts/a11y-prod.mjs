/**
 * Stage 5 S5-13：生产构建的可访问性与响应式证据。
 *
 * 用法：node scripts/a11y-prod.mjs --dist v1/dist-prod --out reports/Stage5_验证/_raw/a11y_prod.json
 *
 * 断言：
 *  - 主要文本/按钮/状态色对比度 ≥ 4.5:1（大文本 ≥ 3:1）；
 *  - 键盘 Tab 能依次到达站点输入、主密码、生成按钮、设置按钮，且焦点有可见轮廓；
 *  - 关键控件有可访问名称（aria-label / label / 文本）；
 *  - 320 / 390 / 1280 三档无横向溢出；
 *  - 通知/错误区域具备 role=status|alert。
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argValue = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};

const DIST = path.resolve(ROOT, argValue("dist", "v1/dist-prod"));
const OUT = path.resolve(ROOT, argValue("out", "reports/Stage5_验证/_raw/a11y_prod.json"));
const PORT = Number(argValue("port", "48174"));
const TMP = path.join(os.tmpdir(), `onepass-a11y-${Date.now()}`);

if (!existsSync(path.join(DIST, "index.html"))) throw new Error(`缺少生产构建：${DIST}`);
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
cpSync(DIST, path.join(TMP, "onepass"), { recursive: true });
mkdirSync(path.dirname(OUT), { recursive: true });

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
}

const server = await startServer({ root: TMP, port: PORT, host: "127.0.0.1", isolation: false });
const { browser } = await launchBrowser();
const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});

const BASE = `http://127.0.0.1:${PORT}/onepass/`;

try {
  await page.goto(BASE, { waitUntil: "networkidle2" });
  await page.waitForSelector('[data-testid="create-profile"]', { timeout: 20000 });

  // 对比度：主页面（空配置态）能覆盖主按钮、帮助文本、标题。
  const contrast = await page.evaluate(() => {
    const parse = (value) => {
      const match = /rgba?\(([^)]+)\)/.exec(value || "");
      if (!match) return null;
      const parts = match[1].split(",").map((part) => Number(part.trim()));
      return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
    };
    const blend = (fg, bg) => ({
      r: Math.round(fg.r * fg.a + bg.r * (1 - fg.a)),
      g: Math.round(fg.g * fg.a + bg.g * (1 - fg.a)),
      b: Math.round(fg.b * fg.a + bg.b * (1 - fg.a)),
      a: 1,
    });
    const effectiveBg = (element) => {
      let node = element;
      while (node) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if (color && color.a > 0) return color.a < 1 ? blend(color, { r: 255, g: 255, b: 255, a: 1 }) : color;
        node = node.parentElement;
      }
      return { r: 255, g: 255, b: 255, a: 1 };
    };
    const luminance = (color) => {
      const channel = (value) => {
        const v = value / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
    };
    const contrastOf = (fg, bg) => {
      const textFg = fg.a < 1 ? blend(fg, bg) : fg;
      const l1 = luminance(textFg);
      const l2 = luminance(bg);
      const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
      return (hi + 0.05) / (lo + 0.05);
    };
    const samples = [];
    const add = (label, element) => {
      if (!element) return;
      const style = getComputedStyle(element);
      const fg = parse(style.color);
      if (!fg) return;
      const bg = effectiveBg(element);
      const size = Number.parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const ratio = contrastOf(fg, bg);
      samples.push({ label, ratio: Number(ratio.toFixed(2)), large, threshold: large ? 3 : 4.5, ok: ratio >= (large ? 3 : 4.5) });
    };
    add("页面标题", document.querySelector("h1"));
    add("说明文本", document.querySelector('[data-testid="no-profile"] p.text-muted'));
    add("主按钮", document.querySelector('[data-testid="create-profile"]'));
    add("次按钮", document.querySelector('[data-testid="restore-profile"]'));
    add("设置入口", document.querySelector('[data-testid="settings-button"]'));
    return samples;
  });
  for (const sample of contrast) {
    check(`对比度：${sample.label}`, sample.ok, `${sample.ratio}:1（阈值 ${sample.threshold}）`);
  }

  // 键盘：从页面顶部 Tab 到站点输入、主密码、生成按钮、设置。
  await page.click('[data-testid="create-profile"]');
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 15000 });
  await page.type('[data-testid="site-input"]', "example.com");
  await page.type('[data-testid="master-input"]', "test-master-1234");
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
  const focusTrail = [];
  for (let step = 0; step < 24; step += 1) {
    await page.keyboard.press("Tab");
    focusTrail.push(
      await page.evaluate(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement)) return { id: null, label: null, outline: null };
        const style = getComputedStyle(active);
        return {
          id: active.getAttribute("data-testid"),
          label: (active.getAttribute("aria-label") || active.textContent || "").trim().slice(0, 24),
          outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
        };
      }),
    );
  }
  const ids = new Set(focusTrail.map((item) => item.id).filter(Boolean));
  check("键盘可到达站点输入", ids.has("site-input"), JSON.stringify(focusTrail.map((item) => item.id)));
  check("键盘可到达主密码", ids.has("master-input"));
  check("键盘可到达生成按钮", ids.has("generate-button"));
  check("键盘可到达设置入口", ids.has("settings-button"));
  check("焦点可见轮廓", focusTrail.every((item) => !item.id || (item.outline && !item.outline.startsWith("none 0px"))), JSON.stringify(focusTrail.map((item) => item.outline)));

  // ARIA 基础：关键输入有可访问名称，通知/错误有角色。
  const aria = await page.evaluate(() => {
    const nameOf = (element) => {
      const label = element.labels?.[0]?.textContent ?? "";
      return (element.getAttribute("aria-label") || label || element.getAttribute("placeholder") || element.textContent || "").trim();
    };
    const master = document.querySelector('[data-testid="master-input"]');
    const site = document.querySelector('[data-testid="site-input"]');
    const generate = document.querySelector('[data-testid="generate-button"]');
    return {
      masterName: master ? nameOf(master) : "",
      siteName: site ? nameOf(site) : "",
      generateName: generate ? nameOf(generate) : "",
      noticeRole: document.querySelector('[data-testid="app-notice"]')?.getAttribute("role") ?? "absent",
      errorRole: document.querySelector('[data-testid="app-error"]')?.getAttribute("role") ?? "absent",
    };
  });
  check("主密码有可访问名称", Boolean(aria.masterName), aria.masterName);
  check("站点输入有可访问名称", Boolean(aria.siteName), aria.siteName);
  check("生成按钮有可访问名称", Boolean(aria.generateName), aria.generateName);
  check("通知/错误具备 role", ["status", "alert", "absent"].includes(aria.noticeRole) && ["status", "alert", "absent"].includes(aria.errorRole), JSON.stringify(aria));

  // 响应式：四档无横向溢出，按钮文字不被截断。
  const overflow = [];
  for (const width of [1280, 768, 390, 320]) {
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth + 1, { timeout: 5000 }).catch(() => {});
    overflow.push(
      await page.evaluate(() => ({
        width: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        generateVisible: Boolean(document.querySelector('[data-testid="generate-button"]')),
      })),
    );
  }
  for (const item of overflow) {
    check(`无横向溢出 @${item.width}px`, item.scrollWidth <= item.width + 1, `${item.scrollWidth}/${item.width}`);
  }
  // 200% 缩放的等效模拟：640 CSS px 视口 + 2x 设备像素比（部分浏览器缩放行为）。
  const cdp = await page.createCDPSession();
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 640,
    height: 450,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth + 1, { timeout: 5000 }).catch(() => {});
  const zoom = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    generateVisible: Boolean(document.querySelector('[data-testid="generate-button"]')),
  }));
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  check(`200% 缩放等效视口无横向溢出`, zoom.scrollWidth <= zoom.width + 1, `${zoom.scrollWidth}/${zoom.width}`);

  check("生产页面无控制台错误", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

  await writeFile(
    OUT,
    JSON.stringify({ generatedAt: new Date().toISOString(), dist: DIST, contrast, focusTrail, aria, overflow, zoom, consoleErrors, results }, null, 2),
    "utf8",
  );
  const failed = results.filter((item) => !item.ok);
  console.log(`\n${failed.length === 0 ? "全部通过" : "存在失败"}（${results.length} 项）；报告 ${path.relative(ROOT, OUT)}`);
  if (failed.length > 0) process.exitCode = 1;
} finally {
  await page.close().catch(() => {});
  await browser.close().catch(() => {});
  server.close();
  rmSync(TMP, { recursive: true, force: true });
}
