/**
 * FCL-09 发行门禁：拒绝测试模式产物、诊断钩子、构建标识缺失或关键测试未通过的包。
 *
 * 用法：
 *   node scripts/release/gate.mjs [--dist=dist] [--tests=reports/Stage5_FinalClosure/gate-results.json]
 *
 * 作为库导出 runGate({ dist, testsPath })，package.mjs 在组装前调用。
 */
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

async function listFiles(root, prefix = "") {
  const entries = await readdir(path.join(root, prefix), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listFiles(root, rel)));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

/**
 * @param {{ dist?: string, testsPath?: string | null }} options
 * @returns {Promise<{ ok: boolean, errors: string[], meta: any }>}
 */
export async function runGate(options = {}) {
  const dist = path.resolve(ROOT, options.dist ?? "dist");
  const errors = [];
  const metaPath = path.join(dist, "build-meta.json");
  let meta = null;
  try {
    meta = JSON.parse(await readFile(metaPath, "utf8"));
  } catch {
    errors.push(`缺少 ${path.relative(ROOT, metaPath)}，拒绝打包`);
  }
  if (meta) {
    if (meta.schemaVersion !== 2) errors.push(`build-meta schemaVersion=${meta.schemaVersion}，需要 2`);
    for (const key of ["buildId", "v1BuildId", "v0Version"]) {
      if (!meta[key] || typeof meta[key] !== "string") errors.push(`build-meta 缺少 ${key}`);
    }
  }

  const files = await listFiles(dist);
  for (const rel of files) {
    if (!rel.endsWith(".js")) continue;
    const text = await readFile(path.join(dist, rel), "utf8");
    if (text.includes("__onepassV1Debug")) errors.push(`${rel} 含生产诊断钩子 __onepassV1Debug`);
    if (text.includes("VITE_E2E")) errors.push(`${rel} 含测试构建开关 VITE_E2E`);
    if (text.includes("onepass-e2e")) errors.push(`${rel} 含 E2E 标识`);
  }
  if (meta?.buildId) {
    try {
      const sw = await readFile(path.join(dist, "v1", "sw.js"), "utf8");
      if (!sw.includes(`onepass-v1-${meta.buildId}`)) errors.push(`v1/sw.js 缓存名与 buildId ${meta.buildId} 不一致`);
    } catch {
      errors.push("缺少 dist/v1/sw.js");
    }
  }

  if (!options.testsPath) {
    errors.push("未提供关键测试结果（--tests），按门禁拒绝打包");
  } else {
    const testsFile = path.resolve(ROOT, options.testsPath);
    try {
      const results = JSON.parse(await readFile(testsFile, "utf8"));
      if (results.buildId !== meta?.buildId) {
        errors.push(`测试结果 buildId=${results.buildId} 与当前构建 ${meta?.buildId} 不一致`);
      }
      const failed = (results.suites ?? []).filter((suite) => suite.status !== "PASS");
      if (failed.length > 0) errors.push(`关键测试未通过：${failed.map((item) => item.name).join(", ")}`);
      if (!results.allPassed) errors.push("测试结果 allPassed=false");
      const st = await stat(testsFile).catch(() => null);
      if (!st) errors.push("测试结果文件不存在");
    } catch (error) {
      errors.push(`无法读取测试结果：${String(error)}`);
    }
  }

  return { ok: errors.length === 0, errors, meta };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = new Map(
    process.argv
      .slice(2)
      .filter((item) => item.startsWith("--"))
      .map((item) => {
        const [key, ...rest] = item.slice(2).split("=");
        return [key, rest.join("=")];
      }),
  );
  const result = await runGate({ dist: args.get("dist") ?? "dist", testsPath: args.get("tests") ?? null });
  if (!result.ok) {
    console.error("[gate] 拒绝发行：");
    for (const error of result.errors) console.error(`  - ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`[gate] 通过 · buildId=${result.meta.buildId}`);
  }
}
