/**
 * OnePass 浏览器扩展发行包打包脚本（跨平台，纯 Node，无第三方依赖）。
 *
 * 用法：
 *   node scripts/extension/package-extension.mjs [--dist=extension/dist] [--out=release] [--version=1.0.0]
 *
 * 产物：
 *   <out>/onepass-extension-chromium-<version>.zip
 *   <out>/onepass-extension-chromium-<version>.json   （metadata 旁文件，不进入 ZIP）
 */
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXTENSION_KIND,
  createExtensionMetadata,
  getGitInfo,
  isPathInside,
  isValidVersion,
  metadataPathForZip,
  readDistFiles,
  sha256Hex,
  toPosixRelative,
  validateExtensionFiles,
  writeZip,
} from "./extension-package.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function parseArgs(argv) {
  const args = new Map();
  for (const item of argv) {
    if (!item.startsWith("--")) throw new Error(`无法识别的参数：${item}`);
    const [key, ...rest] = item.slice(2).split("=");
    if (!key) throw new Error(`无法识别的参数：${item}`);
    args.set(key, rest.join("="));
  }
  return args;
}

function relativeToRoot(target) {
  const rel = toPosixRelative(target, ROOT);
  return rel === "" ? "." : rel;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const allowedKeys = new Set(["dist", "out", "version"]);
  for (const key of args.keys()) {
    if (!allowedKeys.has(key)) throw new Error(`未知参数：--${key}（支持 --dist、--out、--version）`);
  }

  const distDir = path.resolve(ROOT, args.get("dist") ?? "extension/dist");
  const outDir = path.resolve(ROOT, args.get("out") ?? "release");
  if (!isPathInside(ROOT, distDir)) throw new Error(`--dist 必须位于仓库内：${distDir}`);
  if (!isPathInside(ROOT, outDir)) throw new Error(`--out 必须位于仓库内：${outDir}`);

  const distInfo = await stat(distDir).catch(() => null);
  if (!distInfo || !distInfo.isDirectory()) {
    throw new Error(
      `扩展 dist 目录不存在或不是目录：${relativeToRoot(distDir)}（请先运行 npm run build:extension）`,
    );
  }

  const entries = await readDistFiles(distDir);
  const validation = validateExtensionFiles(entries);
  if (!validation.ok) {
    console.error(`[package-extension] 扩展 dist 校验失败（${validation.errors.length} 项）：`);
    for (const error of validation.errors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return;
  }

  const overrideVersion = args.get("version");
  const version = overrideVersion === undefined ? validation.manifest.version : overrideVersion;
  if (!isValidVersion(version)) {
    throw new Error(`--version 不是合法的 semver 版本：${JSON.stringify(version)}`);
  }

  const zipBuffer = writeZip(entries);
  const zipSha256 = sha256Hex(zipBuffer);
  const zipPath = path.join(outDir, `${EXTENSION_KIND}-${version}.zip`);
  const metadataPath = metadataPathForZip(zipPath);
  const zipFile = relativeToRoot(zipPath);
  const git = getGitInfo(ROOT);
  const metadata = createExtensionMetadata({
    version,
    manifest: validation.manifest,
    entries,
    zipBuffer,
    zipFile,
    packagedAt: new Date().toISOString(),
    gitCommit: git.gitCommit,
    gitDirty: git.gitDirty,
  });

  await mkdir(outDir, { recursive: true });
  await writeFile(zipPath, zipBuffer);
  await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");

  console.log(`[package-extension] ZIP：${zipFile}`);
  console.log(`[package-extension] 大小：${zipBuffer.length} 字节`);
  console.log(`[package-extension] SHA-256：${zipSha256}`);
  console.log(`[package-extension] 文件数：${entries.length}`);
  console.log(`[package-extension] metadata：${relativeToRoot(metadataPath)}`);
}

try {
  await main();
} catch (error) {
  console.error(`[package-extension] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
