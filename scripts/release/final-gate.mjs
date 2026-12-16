/**
 * FCL-09：执行关键发行阻塞测试并写出 gate-results.json。
 *
 * - 生产构建必须已存在（dist/build-meta.json）。
 * - E2E 使用独立测试构建 v1/dist-e2e，不污染生产 dist。
 * - 任一命令退出码非 0 即 allPassed=false，package.mjs 会拒绝打包。
 *
 * 用法：node scripts/release/final-gate.mjs
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RAW = path.join(ROOT, "reports", "Stage5_FinalClosure", "_raw");
const OUT = path.join(ROOT, "reports", "Stage5_FinalClosure", "gate-results.json");

const meta = JSON.parse(await readFile(path.join(ROOT, "dist", "build-meta.json"), "utf8"));
await mkdir(RAW, { recursive: true });

function run(name, command, args, options = {}) {
  const started = Date.now();
  const useCmd = process.platform === "win32" && command === "npm";
  const spawnCommand = useCmd ? (process.env.ComSpec ?? "cmd.exe") : command;
  const spawnArgs = useCmd ? ["/d", "/s", "/c", "npm", ...args] : args;
  const result = spawnSync(spawnCommand, spawnArgs, {
    cwd: ROOT,
    encoding: "utf8",
    shell: false,
    env: { ...process.env, ...(options.env ?? {}) },
    timeout: 15 * 60 * 1000,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const logPath = path.join(RAW, `${name}.log`);
  writeFileSync(logPath, output, "utf8");
  const status = result.status === 0 ? "PASS" : "FAIL";
  console.log(`[gate] ${name} ${status} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  return { name, command: [command, ...args].join(" "), status, exitCode: result.status ?? -1, log: path.relative(ROOT, logPath) };
}

// E2E 必须针对独立测试构建，生产 dist 不含测试钩子。
const e2eBuild = spawnSync(process.env.ComSpec ?? "cmd.exe", [
  "/d",
  "/s",
  "/c",
  "npm",
  "--prefix",
  "v1",
  "run",
  "build",
  "--",
  "--outDir",
  "dist-e2e",
], {
  cwd: ROOT,
  encoding: "utf8",
  shell: false,
  env: { ...process.env, VITE_E2E: "1" },
  timeout: 10 * 60 * 1000,
});
if (e2eBuild.status !== 0) {
  console.error("[gate] E2E 测试构建失败：");
  console.error(`${e2eBuild.stdout ?? ""}${e2eBuild.stderr ?? ""}`.slice(-3000));
  process.exit(1);
}

const suites = [];
suites.push(run("unit", "npm", ["--prefix", "v1", "run", "test:unit"]));
suites.push(run("e2e", process.execPath, ["scripts/test-pwa.mjs", "--dist", "v1/dist-e2e"]));
suites.push(run("vectors", process.execPath, ["validation/stage1/wasm-poc/scripts/verify-vectors.mjs"]));
suites.push(run("integrity", process.execPath, ["scripts/ci/check-integrity.mjs"]));
suites.push(run("dist", process.execPath, ["scripts/ci/verify-dist.mjs"]));
suites.push(run("verify-production", process.execPath, ["scripts/verify-production.mjs"]));
suites.push(run("root", process.execPath, ["scripts/test-root.mjs"]));
suites.push(run("prod-smoke", process.execPath, ["scripts/test-prod-smoke.mjs"]));
suites.push(run("static-prod", process.execPath, ["scripts/test-static-prod.mjs"]));
suites.push(run("offline-recovery", process.execPath, ["scripts/test-offline-recovery.mjs"]));
suites.push(run("pwa-update", process.execPath, ["scripts/test-pwa-update.mjs"]));
suites.push(run("clipboard", process.execPath, ["scripts/test-clipboard.mjs"]));
suites.push(run("prod-screens", process.execPath, ["scripts/test-prod-screens.mjs"]));

const allPassed = suites.every((suite) => suite.status === "PASS");
const results = {
  schemaVersion: 1,
  buildId: meta.buildId,
  v1BuildId: meta.v1BuildId,
  generatedAt: new Date().toISOString(),
  allPassed,
  suites,
};
await writeFile(OUT, JSON.stringify(results, null, 2) + "\n", "utf8");
console.log(`[gate] ${allPassed ? "全部通过" : "存在失败"} → ${path.relative(ROOT, OUT)}`);
if (!allPassed) process.exit(1);
