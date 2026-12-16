/**
 * 阶段 0 最小平台验证入口（仅原型构建，不进入正式发行包）。
 *
 * 验证项：Manifest/CSP 被浏览器接受、Worker+本地 WASM、GV-001、storage.local、
 * Web Locks、setAccessLevel、clipboard、Blob 下载、文件读取、Popup 关闭行为。
 * 真实工具栏/快捷键与系统剪贴板由人工验收步骤覆盖。
 */
import { derivePassword, terminateWorker } from "../../../v1/src/lib/argon2";

const GOLDEN_SALT_B64 = "AAECAwQFBgcICQoLDA0ODw";
const GOLDEN_MASTER = "test-only-master-🔒";
const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";
const GOLDEN_CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";

type ProtoResults = Record<string, unknown>;
const results: ProtoResults = {};

function publish(): void {
  (window as unknown as { __protoResults: ProtoResults }).__protoResults = results;
  const output = document.querySelector<HTMLPreElement>("#proto-output");
  if (output) output.textContent = JSON.stringify(results, null, 2);
}

async function runCore(): Promise<void> {
  results.startedAt = new Date().toISOString();
  const manifest = chrome.runtime.getManifest();
  results.manifest = {
    permissions: manifest.permissions ?? [],
    csp: manifest.content_security_policy?.extension_pages ?? null,
  };

  let evalBlocked = false;
  try {
    // eslint-disable-next-line no-new-func
    new Function("return 1")();
  } catch {
    evalBlocked = true;
  }
  results.cspEvalBlocked = evalBlocked;

  try {
    await chrome.storage.local.set({ "proto.test": { value: 1 } });
    const got = await chrome.storage.local.get("proto.test");
    results.storageLocal = (got["proto.test"] as { value?: number } | undefined)?.value === 1;
    await chrome.storage.local.remove("proto.test");
  } catch (error) {
    results.storageLocal = { ok: false, error: (error as Error).message };
  }

  const setAccessLevel = chrome.storage.local.setAccessLevel;
  results.setAccessLevel = { available: typeof setAccessLevel === "function" };
  if (typeof setAccessLevel === "function") {
    try {
      await setAccessLevel.call(chrome.storage.local, { accessLevel: "TRUSTED_CONTEXTS" });
      results.setAccessLevel = { available: true, called: true };
    } catch (error) {
      results.setAccessLevel = { available: true, called: false, error: (error as Error).message };
    }
  }

  if (navigator.locks?.request) {
    const acquired = await navigator.locks.request("onepass-proto-lock", async () => true);
    results.webLocks = { available: true, acquired };
  } else {
    results.webLocks = { available: false };
  }

  try {
    const t0 = performance.now();
    const derived = await derivePassword({
      masterPassword: GOLDEN_MASTER,
      profileSalt: GOLDEN_SALT_B64,
      siteId: "example.com",
      accountId: "",
      revision: 0,
      length: 16,
      charset: GOLDEN_CHARSET,
      requiredMask: 15,
    });
    terminateWorker("SETTLED", "原型验证结束，终止 Worker");
    results.worker = {
      ok: derived.password === GOLDEN_PASSWORD,
      password: derived.password,
      attempts: derived.attempts,
      bytesConsumed: derived.bytesConsumed,
      elapsedMs: Math.round(performance.now() - t0),
    };
  } catch (error) {
    results.worker = { ok: false, error: (error as Error).message };
  }

  results.manifestFetchedFromOrigin = location.origin;
  publish();
}

function attachClipboard(): void {
  document.querySelector<HTMLButtonElement>('[data-testid="proto-clipboard"]')?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText("onepass-extension-proto-clipboard");
      results.clipboard = { ok: true };
    } catch (error) {
      results.clipboard = { ok: false, error: (error as Error).message };
    }
    publish();
  });
}

function attachDownload(): void {
  document.querySelector<HTMLButtonElement>('[data-testid="proto-download"]')?.addEventListener("click", () => {
    try {
      const blob = new Blob(["onepass-extension-proto-download\n"], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "onepass-proto-download.json";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      results.download = { ok: true, name: anchor.download };
    } catch (error) {
      results.download = { ok: false, error: (error as Error).message };
    }
    publish();
  });
}

function attachFile(): void {
  document.querySelector<HTMLInputElement>('[data-testid="proto-file"]')?.addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      results.file = { ok: false, error: "未选择文件" };
      publish();
      return;
    }
    void file.text().then((text) => {
      results.file = { ok: true, name: file.name, text };
      publish();
    });
  });
}

document.querySelector<HTMLElement>("#app")!.innerHTML = `
  <main class="page">
    <section class="card card-settings">
      <h1 class="text-[18px] font-semibold">OnePass 扩展平台验证（仅原型构建）</h1>
      <p class="help">此页面不会出现在正式扩展发行包中。</p>
      <div class="row mt-4">
        <button type="button" class="btn-primary" data-testid="proto-run">运行核心验证</button>
        <button type="button" class="btn-ghost" data-testid="proto-clipboard">复制测试文本</button>
        <button type="button" class="btn-ghost" data-testid="proto-download">下载测试文件</button>
      </div>
      <input class="input mt-3" type="file" data-testid="proto-file" />
      <pre id="proto-output" class="textarea-mono mt-3 min-h-32 whitespace-pre-wrap"></pre>
    </section>
  </main>
`;

attachClipboard();
attachDownload();
attachFile();
document.querySelector<HTMLButtonElement>('[data-testid="proto-run"]')?.addEventListener("click", () => void runCore());
