/**
 * OnePass 浏览器扩展发行包校验脚本（跨平台，纯 Node，无第三方依赖）。
 *
 * 用法：
 *   node scripts/extension/verify-extension-package.mjs [--zip=release/onepass-extension-chromium-1.0.0.zip]
 *                                                     [--extract=reports/extension/extracted]
 *
 * 说明：
 * - 不传 --zip 时自动选择 release/ 下最新的 onepass-extension-chromium-*.zip；
 * - 同目录存在同名 .json metadata 时校验 ZIP SHA-256、大小与逐文件清单；
 * - --extract 目标目录必须位于仓库内或系统临时目录内，且必须不存在或为空；
 *   脚本不会删除任何已有文件。
 */
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXTENSION_KIND,
  isPathInside,
  metadataPathForZip,
  toPosixRelative,
  verifyExtensionZip,
} from "./extension-package.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RELEASE_DIR = path.join(ROOT, "release");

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

async function findLatestZip() {
  const names = await readdir(RELEASE_DIR).catch(() => []);
  const candidates = [];
  for (const name of names) {
    if (!name.startsWith(`${EXTENSION_KIND}-`) || !name.endsWith(".zip")) continue;
    const absPath = path.join(RELEASE_DIR, name);
    const info = await lstat(absPath).catch(() => null);
    if (!info?.isFile()) continue;
    candidates.push({ name, absPath, mtimeMs: info.mtimeMs });
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  if (candidates.length === 0) {
    throw new Error("release/ 下没有扩展发行 ZIP，请先运行 npm run package:extension");
  }
  return candidates[0].absPath;
}

/** 校验并准备解压目录：仅允许仓库内或系统临时目录，且目标必须不存在或为空目录。 */
async function prepareExtractDir(target) {
  if (!isPathInside(ROOT, target) && !isPathInside(os.tmpdir(), target)) {
    throw new Error(`--extract 目录必须位于仓库内或系统临时目录内：${target}`);
  }
  const info = await lstat(target).catch(() => null);
  if (info) {
    if (info.isSymbolicLink()) throw new Error(`--extract 目标不能是符号链接：${target}`);
    if (!info.isDirectory()) throw new Error(`--extract 目标已存在且不是目录：${target}`);
    const existing = await readdir(target);
    if (existing.length > 0) {
      throw new Error(`--extract 目录已存在且非空，请先清空或换一个新目录：${target}`);
    }
  } else {
    await mkdir(target, { recursive: true });
  }
}

async function extractEntries(entries, target) {
  for (const entry of entries) {
    const dest = path.resolve(target, ...entry.path.split("/"));
    if (!isPathInside(target, dest)) throw new Error(`ZIP 条目路径逃逸，拒绝解压：${entry.path}`);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, entry.data);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const allowedKeys = new Set(["zip", "extract"]);
  for (const key of args.keys()) {
    if (!allowedKeys.has(key)) throw new Error(`未知参数：--${key}（支持 --zip、--extract）`);
  }

  const zipPath = args.has("zip") ? path.resolve(ROOT, args.get("zip")) : await findLatestZip();
  const zipInfo = await lstat(zipPath).catch(() => null);
  if (!zipInfo?.isFile()) throw new Error(`ZIP 不存在或不是文件：${relativeToRoot(zipPath)}`);
  const zipBuffer = await readFile(zipPath);

  const metadataPath = metadataPathForZip(zipPath);
  const metadataInfo = await lstat(metadataPath).catch(() => null);
  let metadata = null;
  const metadataPresent = Boolean(metadataInfo?.isFile());
  if (metadataPresent) {
    let metadataText;
    try {
      metadataText = await readFile(metadataPath, "utf8");
    } catch (error) {
      throw new Error(`读取 metadata 失败：${relativeToRoot(metadataPath)}：${error.message}`);
    }
    try {
      metadata = JSON.parse(metadataText);
    } catch (error) {
      throw new Error(`metadata 不是合法 JSON：${relativeToRoot(metadataPath)}：${error.message}`);
    }
  } else {
    console.warn(
      `[verify-extension-package] 警告：未找到 metadata（${relativeToRoot(metadataPath)}），跳过文件清单与 ZIP 哈希一致性校验`,
    );
  }

  const result = verifyExtensionZip(zipBuffer, metadata);
  const errors = [...result.errors];

  if (metadata !== null) {
    const fileName = path.basename(zipPath);
    const prefix = `${EXTENSION_KIND}-`;
    if (fileName.startsWith(prefix) && fileName.endsWith(".zip")) {
      const fileVersion = fileName.slice(prefix.length, -4);
      if (metadata.version !== fileVersion) {
        errors.push(`metadata.version（${metadata.version}）与 ZIP 文件名版本（${fileVersion}）不一致`);
      }
    }
    if (isPathInside(ROOT, zipPath)) {
      const expectedZipFile = relativeToRoot(zipPath);
      if (metadata.zipFile !== expectedZipFile) {
        errors.push(`metadata.zipFile（${metadata.zipFile}）与实际相对路径（${expectedZipFile}）不一致`);
      }
    }
  }

  if (errors.length > 0) {
    console.error(`[verify-extension-package] 校验失败（${errors.length} 项）：`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return;
  }

  console.log(`[verify-extension-package] ZIP：${relativeToRoot(zipPath)}`);
  console.log(`[verify-extension-package] 大小：${result.zipBytes} 字节`);
  console.log(`[verify-extension-package] SHA-256：${result.zipSha256}`);
  console.log(`[verify-extension-package] 文件数：${result.files.length}`);
  console.log(
    `[verify-extension-package] manifest：name=${result.manifest.name} version=${result.manifest.version} manifest_version=${result.manifest.manifest_version}`,
  );
  console.log(
    `[verify-extension-package] metadata：${metadataPresent ? `已校验（${relativeToRoot(metadataPath)}）` : "不存在，已跳过"}`,
  );

  if (args.has("extract")) {
    const extractArg = args.get("extract");
    if (!extractArg) throw new Error("--extract 需要指定目标目录");
    const target = path.resolve(ROOT, extractArg);
    await prepareExtractDir(target);
    await extractEntries(result.entries, target);
    console.log(`[verify-extension-package] 已解压 ${result.files.length} 个文件到：${relativeToRoot(target)}`);
  }
  console.log("[verify-extension-package] 校验通过");
}

try {
  await main();
} catch (error) {
  console.error(`[verify-extension-package] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
