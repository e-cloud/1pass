#!/usr/bin/env node
/**
 * 发布版本号同步脚本：把 V1 与浏览器扩展的版本字段统一提升到目标 SemVer。
 *
 * 用法：
 *   node scripts/release/bump-version.mjs 1.1.1 [--dry-run] [--root <dir>]
 *   npm run bump:version -- 1.1.1
 *
 * 同步范围（只处理版本字段与构建所需的显示字面量，不改 README/历史文档）：
 *   - v1/package.json、v1/package-lock.json（顶层与 packages[""].version）
 *   - v1/src/lib/profile.ts（APP_VERSION）
 *   - v1/src/App.vue（v<version> 显示）
 *   - site/index.html（版本 pill）
 *   - extension/package.json、extension/package-lock.json
 *   - extension/manifest.json
 *   - scripts/extension/e2e/fixtures.mjs（APP_VERSION）
 * 所有文件先完成校验与内存改写，再统一写盘；任一文件不一致即失败且不修改任何文件。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readText(rootDir, rel) {
  return readFileSync(path.join(rootDir, rel), "utf8");
}

function parseJson(rel, text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${rel} 不是合法 JSON：${error.message}`);
  }
}

function replaceVersionLine(rel, text, oldVersion, newVersion, indent) {
  const linePattern = new RegExp(`^${indent}"version": "${escapeRegExp(oldVersion)}",$`, "m");
  const matches = text.match(new RegExp(linePattern.source, "gm"));
  if (!matches || matches.length !== 1) {
    throw new Error(`${rel}: 顶层 version 行应恰好 1 处，实际 ${matches?.length ?? 0} 处`);
  }
  return text.replace(linePattern, `${indent}"version": "${newVersion}",`);
}

function replaceLockRootPackageVersion(rel, text, oldVersion, newVersion) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const packagesIndex = lines.findIndex((line) => line === '  "packages": {');
  if (packagesIndex < 0) throw new Error(`${rel}: 未找到顶层 packages 对象`);
  const rootIndex = lines.findIndex((line, index) => index > packagesIndex && line === '    "": {');
  if (rootIndex < 0) throw new Error(`${rel}: 未找到 packages[""] 根包条目`);
  const oldLine = `      "version": "${oldVersion}",`;
  const versionIndex = lines.findIndex((line, index) => index > rootIndex && line === oldLine);
  if (versionIndex < 0) throw new Error(`${rel}: 未找到 packages[""].version`);
  // 只替换 packages[""] 下的第一处版本行，后续依赖包即使版本号相同也不会被改动。
  lines[versionIndex] = `      "version": "${newVersion}",`;
  return lines.join(eol);
}

function planJsonVersion(rootDir, rel, oldVersion, newVersion, lockfile = false) {
  const text = readText(rootDir, rel);
  const json = parseJson(rel, text);
  if (json.version !== oldVersion) {
    throw new Error(`${rel}: 当前版本 ${JSON.stringify(json.version)} 与 v1/package.json 的 ${oldVersion} 不一致`);
  }
  let next = replaceVersionLine(rel, text, oldVersion, newVersion, "  ");
  if (lockfile) {
    if (json.packages?.[""]?.version !== oldVersion) {
      throw new Error(`${rel}: packages[""].version 与当前版本不一致`);
    }
    next = replaceLockRootPackageVersion(rel, next, oldVersion, newVersion);
  }
  const after = parseJson(rel, next);
  if (after.version !== newVersion || (lockfile && after.packages?.[""]?.version !== newVersion)) {
    throw new Error(`${rel}: 写入后版本校验失败`);
  }
  return next;
}

function planNamedVersion(rootDir, rel, oldVersion, newVersion, pattern) {
  const text = readText(rootDir, rel);
  const matches = text.match(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`));
  if (!matches || matches.length !== 1) {
    throw new Error(`${rel}: 期望恰好命中 1 处版本字段，实际 ${matches?.length ?? 0} 处`);
  }
  const next = text.replace(pattern, (match) => match.replace(oldVersion, newVersion));
  if (next.includes(oldVersion)) {
    throw new Error(`${rel}: 写入后仍残留旧版本 ${oldVersion}`);
  }
  return next;
}

function planAppVue(rootDir, rel, oldVersion, newVersion) {
  const text = readText(rootDir, rel);
  const oldToken = `v${oldVersion}`;
  const count = text.split(oldToken).length - 1;
  if (count < 1) throw new Error(`${rel}: 未找到显示版本 v${oldVersion}`);
  return text.split(oldToken).join(`v${newVersion}`);
}

function planSitePill(rootDir, rel, oldVersion, newVersion) {
  const text = readText(rootDir, rel);
  const pattern = new RegExp(`(<span class="pill">v)${escapeRegExp(oldVersion)}(</span>)`);
  const matches = text.match(new RegExp(pattern.source, "g"));
  if (!matches || matches.length !== 1) {
    throw new Error(`${rel}: 根入口版本 pill 应恰好 1 处，实际 ${matches?.length ?? 0} 处`);
  }
  return text.replace(pattern, `$1${newVersion}$2`);
}

export function bumpVersion({ rootDir = DEFAULT_ROOT, nextVersion, dryRun = false } = {}) {
  if (typeof nextVersion !== "string" || !SEMVER_RE.test(nextVersion)) {
    throw new Error("目标版本必须是 MAJOR.MINOR.PATCH（例如 1.1.1），不接受 v 前缀或非数字段");
  }
  const root = path.resolve(rootDir);
  const current = parseJson("v1/package.json", readText(root, "v1/package.json")).version;
  if (typeof current !== "string" || !SEMVER_RE.test(current)) {
    throw new Error(`v1/package.json: 当前版本 ${JSON.stringify(current)} 不是合法 SemVer`);
  }
  if (current === nextVersion) throw new Error(`目标版本 ${nextVersion} 与当前版本相同，没有需要更新的字段`);

  const plans = new Map();
  plans.set("v1/package.json", planJsonVersion(root, "v1/package.json", current, nextVersion));
  plans.set("v1/package-lock.json", planJsonVersion(root, "v1/package-lock.json", current, nextVersion, true));
  plans.set(
    "v1/src/lib/profile.ts",
    planNamedVersion(
      root,
      "v1/src/lib/profile.ts",
      current,
      nextVersion,
      new RegExp(`(export const APP_VERSION = ")${escapeRegExp(current)}(";)`),
    ),
  );
  plans.set("v1/src/App.vue", planAppVue(root, "v1/src/App.vue", current, nextVersion));
  plans.set("site/index.html", planSitePill(root, "site/index.html", current, nextVersion));
  plans.set("extension/package.json", planJsonVersion(root, "extension/package.json", current, nextVersion));
  plans.set("extension/package-lock.json", planJsonVersion(root, "extension/package-lock.json", current, nextVersion, true));
  plans.set("extension/manifest.json", planJsonVersion(root, "extension/manifest.json", current, nextVersion));
  plans.set(
    "scripts/extension/e2e/fixtures.mjs",
    planNamedVersion(
      root,
      "scripts/extension/e2e/fixtures.mjs",
      current,
      nextVersion,
      new RegExp(`(export const APP_VERSION = ")${escapeRegExp(current)}(";)`),
    ),
  );

  if (!dryRun) {
    for (const [rel, text] of plans) writeFileSync(path.join(root, rel), text, "utf8");
  }
  return { from: current, to: nextVersion, files: [...plans.keys()], dryRun };
}

function parseArgs(argv) {
  let version = null;
  let dryRun = false;
  let rootDir = DEFAULT_ROOT;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--root") {
      if (!argv[index + 1]) throw new Error("--root 需要一个目录参数");
      rootDir = argv[(index += 1)];
    } else if (arg.startsWith("--root=")) {
      rootDir = arg.slice("--root=".length);
    } else if (arg.startsWith("-")) {
      throw new Error(`未知参数：${arg}`);
    } else if (version === null) {
      version = arg;
    } else {
      throw new Error(`多余参数：${arg}`);
    }
  }
  if (!version) throw new Error("用法：node scripts/release/bump-version.mjs <MAJOR.MINOR.PATCH> [--dry-run] [--root <dir>]");
  return { version, dryRun, rootDir };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
    const result = bumpVersion({ rootDir: args.rootDir, nextVersion: args.version, dryRun: args.dryRun });
    console.log(`[bump] ${result.from} -> ${result.to}${result.dryRun ? " (dry-run)" : ""}`);
    for (const rel of result.files) console.log(`  - ${rel}`);
    if (!result.dryRun) {
      console.log("[bump] 已更新版本字段。README 与 docs 中的当前版本引用需按需人工复核；提交前请检查 git diff。");
    }
  } catch (error) {
    console.error(`[bump] 失败：${error.message}`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) await main();
