import { launchBrowser } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const server = await startServer({ port: 48114, isolation: false });
const { browser } = await launchBrowser();
const page = await browser.newPage();
page.on("console", (m) => console.log("console:", m.type(), m.text()));
page.on("pageerror", (e) => console.log("pageerror:", e.message));
page.on("requestfailed", (r) => console.log("requestfailed:", r.url(), r.failure()?.errorText));
page.on("workercreated", (w) => console.log("workercreated:", w.url()));
page.on("workerdestroyed", (w) => console.log("workerdestroyed:", w.url()));
await page.goto(server.url + "/v1/", { waitUntil: "networkidle0" });
const store = {
  schema: "onepass.v1.store",
  version: 1,
  profiles: [{
    id: "p", name: "E2E", siteInput: "example.com", siteId: "example.com", domainSource: "auto",
    saltB64: "AAECAwQFBgcICQoLDA0ODw", accounts: [{ accountId: "" }], revision: 0, length: 16,
    charsetId: "common72",
    charset: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
    mask: 15, kdf: { m_kib: 65536, t: 3, p: 1 }, kdfPreset: "recommended", fingerprint: "E2E0-E2E0-E2E0",
    createdAt: "2026-12-13T00:00:00.000Z", updatedAt: "2026-12-13T00:00:00.000Z",
  }],
  preferences: { activeProfileId: "p", rememberMasterInSession: false },
};
await page.evaluate((s) => localStorage.setItem("onepass.v1.store", JSON.stringify(s)), store);
await page.reload({ waitUntil: "networkidle0" });
await page.type("input.secret-input", "test-only-master-🔒");
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "生成密码").click());
await new Promise((r) => setTimeout(r, 9000));
const out = await page.evaluate(() => ({
  error: document.querySelector("p.error")?.textContent ?? null,
  pw: document.querySelector('[data-testid="generated-password"]')?.textContent ?? null,
  hints: [...document.querySelectorAll("p.hint")].map((n) => n.textContent).join(" | ").slice(0, 500),
}));
console.log(JSON.stringify(out, null, 2));
await browser.close();
await server.close();
