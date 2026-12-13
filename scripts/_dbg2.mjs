import { launchBrowser } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const server = await startServer({ port: 48115, isolation: false });
const { browser } = await launchBrowser();
const page = await browser.newPage();
page.on("console", (m) => console.log("console:", m.type(), m.text()));
page.on("pageerror", (e) => console.log("pageerror:", e.message));
page.on("requestfailed", (r) => console.log("requestfailed:", r.url(), r.failure()?.errorText));
await page.goto(server.url + "/v0/pwa.html", { waitUntil: "networkidle0" });
await new Promise((r) => setTimeout(r, 3000));
const info = await page.evaluate(async () => {
  const regs = await navigator.serviceWorker.getRegistrations();
  const own = await navigator.serviceWorker.getRegistration();
  return {
    title: document.title,
    scripts: [...document.scripts].map((s) => s.src),
    regs: regs.map((r) => ({ scope: r.scope, script: r.active?.scriptURL ?? r.installing?.scriptURL ?? null, state: r.active?.state ?? null })),
    own: own ? { scope: own.scope, script: own.active?.scriptURL ?? null } : null,
    controller: navigator.serviceWorker.controller?.scriptURL ?? null,
  };
});
console.log(JSON.stringify(info, null, 2));
await browser.close();
await server.close();
