/**
 * OnePass 浏览器扩展发行包共享库。
 *
 * 纯 Node 实现，无第三方依赖，包含以下能力：
 * - 确定性 ZIP 写入（固定时间戳、路径排序、UTF-8 文件名、deflate/store）；
 * - 严格 ZIP 读取（解析中央目录、校验本地文件头、CRC32、解压）；
 * - Manifest / CSP / 扩展运行时文件白名单校验；
 * - 发行 metadata 生成与一致性校验。
 *
 * 说明：ZIP 的压缩字节由 Node 内置 zlib 产生，同一 Node/zlib 环境下相同输入
 * 始终得到完全相同的 ZIP；跨 Node 版本时 deflate 输出理论上有差异可能，
 * 但时间戳、条目顺序、标志位与权限字段均固定，不受文件系统 mtime 影响。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { TextDecoder } from "node:util";
import { deflateRawSync, inflateRawSync } from "node:zlib";

export const EXTENSION_KIND = "onepass-extension-chromium";
export const METADATA_SCHEMA_VERSION = 1;
export const EXTENSION_PROTOCOL = "onepass-modern-v1";
export const EXTENSION_DOMAIN_RULE = "modern-domain-v1";

/** 固定 ZIP 时间戳：1980-01-01 00:00:00（DOS 日期/时间），避免每次打包 SHA 变化。 */
export const ZIP_DOS_DATE = 0x0021;
export const ZIP_DOS_TIME = 0x0000;

const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_VERSION = 20;
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;
const UINT16_MAX = 0xffff;
const UINT32_MAX = 0xffffffff;

export const REQUIRED_HTML_FILES = ["popup.html", "options.html", "generator.html"];
export const REQUIRED_ICON_FILES = [
  "icons/icon-16.png",
  "icons/icon-32.png",
  "icons/icon-48.png",
  "icons/icon-128.png",
];

/** 运行时扩展包明确允许的扩展名（不含点号时按无扩展名规则处理）。 */
export const ALLOWED_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".wasm",
  ".png",
  ".svg",
  ".ico",
  ".json",
  ".txt",
  ".woff2",
  ".woff",
]);

/** 无扩展名文件只允许许可证/声明类文件名。 */
export const ALLOWED_EXTENSIONLESS_BASENAMES = new Set([
  "license",
  "licence",
  "notice",
  "copying",
  "third_party_notices",
  "third-party-notices",
  "authors",
]);

/** 明确禁止出现在发行包中的文件名（小写 basename）。 */
export const FORBIDDEN_BASENAMES = new Set([
  "verify.html",
  "package.json",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "tsconfig.json",
  "build-meta.json",
]);

/**
 * 禁止的文件名/目录名标记（按 . _ - 切分后的完整单词匹配）。
 * 这样既能拦截 test-xxx.js、xxx.spec.js、verify.html 等，又不会因为 Vite
 * 哈希子串里恰好出现 "test" 而误杀；带 8 位哈希后缀的 Vite 产物会先剥离哈希再检查。
 */
export const FORBIDDEN_NAME_TOKENS = new Set([
  "prototype",
  "proto",
  "test",
  "tests",
  "e2e",
  "spec",
  "specs",
  "verify",
]);

/** 禁止的目录路径段（小写）。 */
export const FORBIDDEN_PATH_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "prototype",
  "proto",
  "test",
  "tests",
  "__tests__",
  "e2e",
  "spec",
  "specs",
]);

/** 首版范围之外的 manifest 字段（含任务列出的全部危险字段）。 */
export const FORBIDDEN_MANIFEST_KEYS = [
  "background",
  "service_worker",
  "content_scripts",
  "host_permissions",
  "optional_permissions",
  "optional_host_permissions",
  "scripting",
  "webRequest",
  "cookies",
  "history",
  "nativeMessaging",
  "offscreen",
  "externally_connectable",
  "web_accessible_resources",
  "declarativeNetRequest",
  "declarative_net_request",
  "update_url",
  "key",
  "sandbox",
  "chrome_url_overrides",
  "devtools_page",
  "page_action",
  "sidebar_action",
  "side_panel",
];

export const EXTENSION_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** 计算 CRC32（ZIP 使用的 IEEE 802.3 多项式，无符号 32 位）。 */
export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function isValidVersion(value) {
  return typeof value === "string" && EXTENSION_VERSION_PATTERN.test(value);
}

/** child 是否严格位于 parent 目录内部（不含 parent 本身）。 */
export function isPathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function toPosixRelative(target, root) {
  return path.relative(root, target).split(path.sep).join("/");
}

function comparePath(a, b) {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitNameTokens(value) {
  return value
    .toLowerCase()
    .split(/[._-]+/)
    .filter(Boolean);
}

/**
 * 取 basename 中用于“禁止标记”检查的单词集合。
 * Vite 产物形如 name-<8位哈希>.ext，先剥离末尾 8 位哈希再切词，
 * 避免哈希或哈希中的分隔符造成 "test" 等误报；非哈希命名则直接切词。
 */
function forbiddenCheckTokens(basename) {
  const dot = basename.lastIndexOf(".");
  const stem = dot > 0 ? basename.slice(0, dot) : basename;
  const hashMatch = /^(.*)-[A-Za-z0-9_-]{8}$/.exec(stem);
  const inspect = hashMatch && hashMatch[1] ? hashMatch[1] : stem;
  return new Set(splitNameTokens(inspect));
}

function zipEntryNameError(name) {
  if (typeof name !== "string" || name.length === 0) return "路径为空";
  if (name.includes("\0")) return "包含 NUL 字符";
  if (name.includes("\\")) return "包含反斜杠";
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return "是绝对路径";
  if (name.endsWith("/")) return "是目录条目";
  for (const segment of name.split("/")) {
    if (segment === "" || segment === "." || segment === "..") return "包含空路径段、. 或 ..";
    if (/[\u0000-\u001f\u007f]/.test(segment)) return "包含控制字符";
  }
  return null;
}

/**
 * 确定性 ZIP 写入。
 * @param {Array<{path: string, data: Buffer|Uint8Array}>} entries
 * @returns {Buffer}
 */
export function writeZip(entries) {
  if (!Array.isArray(entries)) throw new TypeError("writeZip 的 entries 必须是数组");
  const normalized = entries.map((entry) => {
    const nameError = zipEntryNameError(entry?.path);
    if (nameError) throw new Error(`ZIP 条目路径非法（${String(entry?.path)}）：${nameError}`);
    if (entry.data === undefined || entry.data === null) throw new Error(`ZIP 条目缺少 data：${entry.path}`);
    return {
      path: entry.path,
      data: Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data),
    };
  });
  normalized.sort((a, b) => comparePath(a.path, b.path));
  for (let i = 1; i < normalized.length; i++) {
    if (normalized[i].path === normalized[i - 1].path) throw new Error(`ZIP 条目重复：${normalized[i].path}`);
  }
  if (normalized.length > UINT16_MAX) throw new Error("ZIP 条目数超过 65535，当前实现不支持 ZIP64");

  const localParts = [];
  const centralRecords = [];
  let offset = 0;

  for (const entry of normalized) {
    if (entry.data.length > UINT32_MAX) throw new Error(`ZIP 条目过大（超过 4 GiB）：${entry.path}`);
    const nameBuffer = Buffer.from(entry.path, "utf8");
    if (nameBuffer.length > UINT16_MAX) throw new Error(`ZIP 条目路径过长：${entry.path}`);

    const checksum = crc32(entry.data);
    let method = ZIP_METHOD_STORE;
    let payload = entry.data;
    if (entry.data.length > 0) {
      const compressed = deflateRawSync(entry.data, { level: 9 });
      if (compressed.length < entry.data.length) {
        method = ZIP_METHOD_DEFLATE;
        payload = compressed;
      }
    }
    if (payload.length > UINT32_MAX) throw new Error(`ZIP 条目压缩后过大：${entry.path}`);
    if (offset > UINT32_MAX) throw new Error("ZIP 偏移超过 4 GiB，当前实现不支持 ZIP64");

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(ZIP_LOCAL_SIGNATURE, 0);
    localHeader.writeUInt16LE(ZIP_VERSION, 4);
    localHeader.writeUInt16LE(ZIP_FLAG_UTF8, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(ZIP_DOS_TIME, 10);
    localHeader.writeUInt16LE(ZIP_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(ZIP_CENTRAL_SIGNATURE, 0);
    centralHeader.writeUInt16LE(ZIP_VERSION, 4);
    centralHeader.writeUInt16LE(ZIP_VERSION, 6);
    centralHeader.writeUInt16LE(ZIP_FLAG_UTF8, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(ZIP_DOS_TIME, 12);
    centralHeader.writeUInt16LE(ZIP_DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuffer, payload);
    centralRecords.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + payload.length;
  }

  const centralDirectory = Buffer.concat(centralRecords);
  if (offset > UINT32_MAX || centralDirectory.length > UINT32_MAX) {
    throw new Error("ZIP 超过 4 GiB 或中央目录过大，当前实现不支持 ZIP64");
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(ZIP_EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(normalized.length, 8);
  eocd.writeUInt16LE(normalized.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

/**
 * 严格解析 ZIP（仅支持单卷、无加密、无数据描述符、store/deflate、非 ZIP64）。
 * 逐条校验本地文件头、中央目录一致性与 CRC32。
 * @param {Buffer} input
 * @returns {{entries: Array<{path: string, data: Buffer, method: number, crc32: number, compressedSize: number, uncompressedSize: number, localHeaderOffset: number}>}}
 */
export function readZip(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < 22) throw new Error("ZIP 校验失败：文件过小，不是有效的 ZIP");

  const minEocdOffset = Math.max(0, buffer.length - 22 - UINT16_MAX);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocdOffset; i--) {
    if (buffer.readUInt32LE(i) !== ZIP_EOCD_SIGNATURE) continue;
    const commentLength = buffer.readUInt16LE(i + 20);
    if (i + 22 + commentLength === buffer.length) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("ZIP 校验失败：找不到 EOCD（或文件末尾存在多余/缺失数据）");

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const centralDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error("ZIP 校验失败：不支持多卷 ZIP 或条目计数不一致");
  }
  if (totalEntries === UINT16_MAX || centralSize === UINT32_MAX || centralOffset === UINT32_MAX) {
    throw new Error("ZIP 校验失败：不支持 ZIP64");
  }
  if (centralOffset + centralSize !== eocdOffset) {
    throw new Error("ZIP 校验失败：中央目录范围与 EOCD 不一致（可能包含额外数据或被截断）");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const seenNames = new Set();
  const seenLocalOffsets = new Set();
  const entries = [];
  let pos = centralOffset;

  for (let index = 0; index < totalEntries; index++) {
    if (pos + 46 > eocdOffset || buffer.readUInt32LE(pos) !== ZIP_CENTRAL_SIGNATURE) {
      throw new Error(`ZIP 校验失败：中央目录第 ${index + 1} 条记录损坏`);
    }
    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const checksum = buffer.readUInt32LE(pos + 16);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const diskStart = buffer.readUInt16LE(pos + 34);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const recordEnd = pos + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > eocdOffset) throw new Error(`ZIP 校验失败：中央目录第 ${index + 1} 条记录越界`);

    if (diskStart !== 0) throw new Error("ZIP 校验失败：不支持多卷 ZIP");
    if (flags & 0x0001 || flags & 0x0040) throw new Error("ZIP 校验失败：不支持加密 ZIP 条目");
    if (flags & 0x0008) throw new Error("ZIP 校验失败：不支持带数据描述符的 ZIP 条目");
    if (method !== ZIP_METHOD_STORE && method !== ZIP_METHOD_DEFLATE) {
      throw new Error(`ZIP 校验失败：不支持的压缩方法 ${method}`);
    }
    if (compressedSize === UINT32_MAX || uncompressedSize === UINT32_MAX) {
      throw new Error("ZIP 校验失败：不支持 ZIP64 条目");
    }

    const nameBytes = buffer.subarray(pos + 46, pos + 46 + nameLength);
    let name;
    try {
      name = decoder.decode(nameBytes);
    } catch {
      throw new Error(`ZIP 校验失败：第 ${index + 1} 条记录文件名不是合法 UTF-8`);
    }
    const nameError = zipEntryNameError(name);
    if (nameError) throw new Error(`ZIP 校验失败：条目路径非法（${name}）：${nameError}`);
    if (seenNames.has(name)) throw new Error(`ZIP 校验失败：条目重复：${name}`);
    seenNames.add(name);
    if (seenLocalOffsets.has(localOffset)) throw new Error(`ZIP 校验失败：多个条目引用同一本地文件头（${name}）`);
    seenLocalOffsets.add(localOffset);

    if (localOffset + 30 > centralOffset) throw new Error(`ZIP 校验失败：本地文件头越界（${name}）`);
    if (buffer.readUInt32LE(localOffset) !== ZIP_LOCAL_SIGNATURE) {
      throw new Error(`ZIP 校验失败：本地文件头签名损坏（${name}）`);
    }
    const localFlags = buffer.readUInt16LE(localOffset + 6);
    const localMethod = buffer.readUInt16LE(localOffset + 8);
    const localChecksum = buffer.readUInt32LE(localOffset + 14);
    const localCompressedSize = buffer.readUInt32LE(localOffset + 18);
    const localUncompressedSize = buffer.readUInt32LE(localOffset + 22);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const localNameStart = localOffset + 30;
    const dataStart = localNameStart + localNameLength + localExtraLength;
    const localNameBytes = buffer.subarray(localNameStart, localNameStart + localNameLength);
    if (!localNameBytes.equals(nameBytes)) throw new Error(`ZIP 校验失败：本地文件名与中央目录不一致（${name}）`);
    if (localFlags !== flags || localMethod !== method) {
      throw new Error(`ZIP 校验失败：本地文件头标志或压缩方法与中央目录不一致（${name}）`);
    }
    if (
      localChecksum !== checksum ||
      localCompressedSize !== compressedSize ||
      localUncompressedSize !== uncompressedSize
    ) {
      throw new Error(`ZIP 校验失败：本地文件头 CRC/大小与中央目录不一致（${name}）`);
    }
    if (dataStart + compressedSize > centralOffset) {
      throw new Error(`ZIP 校验失败：条目数据越界（${name}）`);
    }

    const compressedData = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === ZIP_METHOD_STORE) {
      if (compressedSize !== uncompressedSize) {
        throw new Error(`ZIP 校验失败：store 条目的压缩/未压缩大小不一致（${name}）`);
      }
      data = Buffer.from(compressedData);
    } else {
      try {
        data = inflateRawSync(compressedData, { maxOutputLength: Math.max(1, uncompressedSize) });
      } catch (error) {
        throw new Error(`ZIP 校验失败：条目解压失败（${name}）：${error.message}`);
      }
      if (data.length !== uncompressedSize) {
        throw new Error(`ZIP 校验失败：解压后大小与声明不一致（${name}）`);
      }
    }
    if (crc32(data) !== checksum) throw new Error(`ZIP 校验失败：CRC32 不一致（${name}）`);

    entries.push({
      path: name,
      data,
      method,
      crc32: checksum,
      compressedSize,
      uncompressedSize,
      localHeaderOffset: localOffset,
    });
    pos = recordEnd;
  }

  if (pos !== centralOffset + centralSize) {
    throw new Error("ZIP 校验失败：中央目录实际长度与 EOCD 声明不一致");
  }
  return { entries };
}

/**
 * 读取扩展 dist 目录为 {path, data} 列表（路径使用 /，按路径排序）。
 * 拒绝符号链接/特殊文件。
 */
export async function readDistFiles(distDir) {
  const root = path.resolve(distDir);
  const info = await lstat(root).catch(() => null);
  if (!info) throw new Error(`扩展 dist 目录不存在：${distDir}`);
  if (!info.isDirectory()) throw new Error(`扩展 dist 不是目录：${distDir}`);

  const files = [];
  async function walk(absDir, relDir) {
    const children = await readdir(absDir, { withFileTypes: true });
    for (const child of children) {
      const absPath = path.join(absDir, child.name);
      const relPath = relDir ? `${relDir}/${child.name}` : child.name;
      if (child.isSymbolicLink()) throw new Error(`扩展 dist 不允许符号链接：${relPath}`);
      if (child.isDirectory()) {
        await walk(absPath, relPath);
      } else if (child.isFile()) {
        files.push({ path: relPath, data: await readFile(absPath) });
      } else {
        throw new Error(`扩展 dist 包含不支持的文件类型：${relPath}`);
      }
    }
  }
  await walk(root, "");
  files.sort((a, b) => comparePath(a.path, b.path));
  return files;
}

function validateExtensionCsp(policy) {
  const errors = [];
  const directives = new Map();
  for (const rawDirective of policy.split(";")) {
    const parts = rawDirective.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const name = parts[0].toLowerCase();
    const sources = parts.slice(1).map((item) => item.toLowerCase());
    if (directives.has(name)) errors.push(`CSP 指令重复：${name}`);
    directives.set(name, sources);
  }

  for (const [name, sources] of directives) {
    for (const source of sources) {
      const unquoted = source.replace(/^'(.*)'$/, "$1");
      if (unquoted === "unsafe-eval" || unquoted === "unsafe-inline") {
        errors.push(`CSP 不得包含不安全的来源：${source}（指令 ${name}）`);
      }
      if (source.includes("http://") || source.includes("https://")) {
        errors.push(`CSP 不得包含远程来源：${source}（指令 ${name}）`);
      }
      if (source.includes("*")) errors.push(`CSP 不得包含通配符来源：${source}（指令 ${name}）`);
    }
  }

  const defaultSrc = directives.get("default-src");
  if (!defaultSrc) errors.push("CSP 缺少 default-src 指令");
  else if (defaultSrc.length !== 1 || defaultSrc[0] !== "'none'") {
    errors.push("CSP 的 default-src 必须为 'none'");
  }

  const scriptSrc = directives.get("script-src");
  if (!scriptSrc) {
    errors.push("CSP 缺少 script-src 指令");
  } else {
    if (!scriptSrc.includes("'self'")) errors.push("CSP 的 script-src 必须包含 'self'");
    if (!scriptSrc.includes("'wasm-unsafe-eval'")) {
      errors.push("CSP 的 script-src 必须包含 'wasm-unsafe-eval'（argon2id WASM 需要）");
    }
    const unexpected = scriptSrc.filter((item) => item !== "'self'" && item !== "'wasm-unsafe-eval'");
    if (unexpected.length > 0) {
      errors.push(`CSP 的 script-src 含超出首版范围的来源：${unexpected.join(" ")}`);
    }
  }

  for (const directive of ["worker-src", "connect-src", "style-src"]) {
    const sources = directives.get(directive);
    if (!sources) errors.push(`CSP 缺少 ${directive} 指令`);
    else if (!sources.includes("'self'")) errors.push(`CSP 的 ${directive} 必须包含 'self'`);
  }
  return errors;
}

/** 校验 manifest 对象，返回错误列表（空数组表示通过）。 */
export function validateManifest(manifest) {
  if (!isPlainObject(manifest)) return ["manifest.json 顶层必须是 JSON 对象"];
  const errors = [];
  if (manifest.manifest_version !== 3) {
    errors.push(`manifest_version 必须为 3（当前 ${JSON.stringify(manifest.manifest_version)}）`);
  }
  if (manifest.name !== "OnePass") {
    errors.push(`manifest.name 必须为 "OnePass"（当前 ${JSON.stringify(manifest.name)}）`);
  }
  if (!isValidVersion(manifest.version)) {
    errors.push(`manifest.version 必须为 semver 风格（如 1.0.0，当前 ${JSON.stringify(manifest.version)}）`);
  }
  const permissions = manifest.permissions;
  if (
    !Array.isArray(permissions) ||
    permissions.length !== 2 ||
    permissions[0] !== "activeTab" ||
    permissions[1] !== "storage"
  ) {
    errors.push(`permissions 必须恰好为 ["activeTab","storage"]（当前 ${JSON.stringify(permissions)}）`);
  }
  for (const key of FORBIDDEN_MANIFEST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(manifest, key)) {
      errors.push(`manifest 不得包含超出首版范围的字段：${key}`);
    }
  }
  if (!isPlainObject(manifest.commands)) {
    errors.push("manifest.commands 必须存在且为对象");
  } else if (!Object.prototype.hasOwnProperty.call(manifest.commands, "_execute_action")) {
    errors.push('manifest.commands 必须包含 "_execute_action"');
  }
  if (!isPlainObject(manifest.action)) {
    errors.push("manifest.action 必须存在且为对象");
  } else if (manifest.action.default_popup !== "popup.html") {
    errors.push(`manifest.action.default_popup 必须为 "popup.html"（当前 ${JSON.stringify(manifest.action.default_popup)}）`);
  }
  if (!isPlainObject(manifest.options_ui)) {
    errors.push("manifest.options_ui 必须存在且为对象");
  } else if (manifest.options_ui.page !== "options.html") {
    errors.push(`manifest.options_ui.page 必须为 "options.html"（当前 ${JSON.stringify(manifest.options_ui.page)}）`);
  }
  const csp = manifest.content_security_policy;
  if (!isPlainObject(csp) || typeof csp.extension_pages !== "string" || csp.extension_pages.trim() === "") {
    errors.push("manifest.content_security_policy.extension_pages 必须存在且为非空字符串");
  } else {
    errors.push(...validateExtensionCsp(csp.extension_pages));
  }
  return errors;
}

function toEntryArray(input) {
  if (Array.isArray(input)) {
    return input.map((entry) => ({
      path: entry.path,
      data: Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data),
    }));
  }
  if (input instanceof Map) {
    return [...input.entries()].map(([entryPath, data]) => ({
      path: entryPath,
      data: Buffer.isBuffer(data) ? data : Buffer.from(data),
    }));
  }
  throw new TypeError("扩展文件列表必须是数组或 Map");
}

/**
 * 校验扩展运行时文件集合（dist 目录内容或 ZIP 解压内容均可）。
 * @param {Array<{path: string, data: Buffer}>|Map<string, Buffer>} input
 * @returns {{ok: boolean, errors: string[], manifest: object|null, files: Array<{path: string, size: number, sha256: string}>}}
 */
export function validateExtensionFiles(input) {
  const errors = [];
  const entries = toEntryArray(input);
  const fileMap = new Map();
  for (const entry of entries) {
    const nameError = zipEntryNameError(entry.path);
    if (nameError) {
      errors.push(`文件路径非法：${entry.path}（${nameError}）`);
      continue;
    }
    if (fileMap.has(entry.path)) errors.push(`文件重复：${entry.path}`);
    fileMap.set(entry.path, entry.data);
  }
  const paths = [...fileMap.keys()].sort(comparePath);

  let manifest = null;
  if (!fileMap.has("manifest.json")) {
    errors.push("缺少 manifest.json（扩展文件必须直接位于根目录，不得有外层包裹目录）");
  } else {
    try {
      const text = fileMap.get("manifest.json").toString("utf8").replace(/^\uFEFF/, "");
      manifest = JSON.parse(text);
    } catch (error) {
      errors.push(`manifest.json 不是合法 JSON：${error.message}`);
      manifest = null;
    }
    if (manifest !== null && !isPlainObject(manifest)) {
      errors.push("manifest.json 顶层必须是 JSON 对象");
      manifest = null;
    }
    if (manifest) errors.push(...validateManifest(manifest));
  }

  for (const required of [...REQUIRED_HTML_FILES, ...REQUIRED_ICON_FILES]) {
    if (!fileMap.has(required)) errors.push(`缺少必需文件：${required}`);
  }

  for (const relPath of paths) {
    const basename = path.posix.basename(relPath);
    const lowerBasename = basename.toLowerCase();
    const ext = path.posix.extname(lowerBasename);

    if (basename.startsWith(".")) errors.push(`禁止隐藏文件：${relPath}`);
    if (FORBIDDEN_BASENAMES.has(lowerBasename)) {
      errors.push(`禁止文件：${relPath}`);
    } else if (lowerBasename === "readme" || lowerBasename.startsWith("readme.")) {
      errors.push(`禁止非运行文件（README）：${relPath}`);
    }
    for (const token of forbiddenCheckTokens(basename)) {
      if (FORBIDDEN_NAME_TOKENS.has(token)) {
        errors.push(`禁止文件：${relPath}（文件名包含禁止标记 "${token}"）`);
        break;
      }
    }

    const directorySegments = relPath.split("/").slice(0, -1);
    for (const rawSegment of directorySegments) {
      const segment = rawSegment.toLowerCase();
      if (FORBIDDEN_PATH_SEGMENTS.has(segment)) {
        errors.push(`禁止目录：${relPath}（路径段 "${segment}"）`);
        break;
      }
      let hitToken = "";
      for (const token of splitNameTokens(segment)) {
        if (FORBIDDEN_NAME_TOKENS.has(token)) {
          hitToken = token;
          break;
        }
      }
      if (hitToken) {
        errors.push(`禁止目录：${relPath}（路径段 "${rawSegment}" 含禁止标记 "${hitToken}"）`);
        break;
      }
    }

    if (ext === ".map" || lowerBasename.includes("sourcemap")) {
      errors.push(`禁止 sourcemap 文件：${relPath}`);
    } else if (ext === ".ts" || ext === ".tsx" || ext === ".vue") {
      errors.push(`禁止源码文件：${relPath}`);
    } else if (ext === ".md") {
      errors.push(`禁止文档文件：${relPath}`);
    } else if (ext === "") {
      if (!ALLOWED_EXTENSIONLESS_BASENAMES.has(lowerBasename)) {
        errors.push(`不允许的无扩展名文件：${relPath}`);
      }
    } else if (!ALLOWED_EXTENSIONS.has(ext)) {
      errors.push(`不允许的文件扩展名（${ext}）：${relPath}`);
    }
  }

  const jsFiles = paths.filter((item) => item.endsWith(".js"));
  const cssFiles = paths.filter((item) => item.endsWith(".css"));
  const wasmFiles = paths.filter((item) => item.endsWith(".wasm"));
  if (jsFiles.length === 0) errors.push("缺少入口 JS 文件（.js）");
  if (cssFiles.length === 0) errors.push("缺少 CSS 文件（.css）");
  if (wasmFiles.length < 2) {
    errors.push(`至少需要 2 个 argon2id wasm 文件（simd / no-simd，当前 ${wasmFiles.length} 个）`);
  }
  const hasWorker = jsFiles.some((item) => forbiddenCheckTokens(path.posix.basename(item)).has("worker"));
  if (!hasWorker) {
    errors.push('缺少 Worker JS（期望 assets/worker-<hash>.js 等文件名含 "worker" 标记的 .js）');
  }
  const hasEntryJs = jsFiles.some((item) => !forbiddenCheckTokens(path.posix.basename(item)).has("worker"));
  if (jsFiles.length > 0 && !hasEntryJs) {
    errors.push("缺少入口 JS 文件（除 Worker 外至少需要一个 .js）");
  }

  const attributePattern = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  for (const relPath of paths.filter((item) => item.toLowerCase().endsWith(".html"))) {
    const html = fileMap.get(relPath).toString("utf8");
    attributePattern.lastIndex = 0;
    let match;
    while ((match = attributePattern.exec(html)) !== null) {
      const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (value.startsWith("/")) {
        errors.push(`HTML 资源引用不得使用绝对路径（如 /v1/、/1pass/）：${relPath} → ${value}`);
      }
    }
  }

  const files = paths.map((relPath) => {
    const data = fileMap.get(relPath);
    return { path: relPath, size: data.length, sha256: sha256Hex(data) };
  });
  return { ok: errors.length === 0, errors, manifest, files };
}

function toDigestList(input) {
  return toEntryArray(input)
    .map((entry) => ({ path: entry.path, size: entry.data.length, sha256: sha256Hex(entry.data) }))
    .sort((a, b) => comparePath(a.path, b.path));
}

/** 读取仓库 git 状态；不记录任何具体文件路径，只输出提交号与是否脏。 */
export function getGitInfo(repoRoot) {
  try {
    const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
    const status = spawnSync("git", ["status", "--porcelain"], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    return {
      gitCommit: commit.status === 0 && commit.stdout.trim() ? commit.stdout.trim() : "unknown",
      gitDirty: status.status === 0 && status.stdout.trim().length > 0,
    };
  } catch {
    return { gitCommit: "unknown", gitDirty: false };
  }
}

/** 生成发行 metadata 对象（不写入 ZIP，仅作旁文件）。 */
export function createExtensionMetadata(options) {
  const {
    version,
    manifest,
    entries,
    zipBuffer,
    zipFile,
    packagedAt = new Date().toISOString(),
    gitCommit = "unknown",
    gitDirty = false,
    node = process.version,
  } = options ?? {};
  if (!isPlainObject(manifest)) throw new Error("createExtensionMetadata 需要 manifest 对象");
  if (!isValidVersion(version)) throw new Error(`metadata.version 不是合法的 semver 版本：${String(version)}`);
  if (!Buffer.isBuffer(zipBuffer)) throw new Error("createExtensionMetadata 需要 zipBuffer（Buffer）");
  if (typeof zipFile !== "string" || zipFile.length === 0) throw new Error("createExtensionMetadata 需要 zipFile");

  return {
    schemaVersion: METADATA_SCHEMA_VERSION,
    kind: EXTENSION_KIND,
    name: manifest.name,
    version,
    manifestVersion: manifest.manifest_version,
    protocol: EXTENSION_PROTOCOL,
    domainRule: EXTENSION_DOMAIN_RULE,
    packagedAt,
    gitCommit,
    gitDirty: Boolean(gitDirty),
    node,
    zipFile,
    zipSha256: sha256Hex(zipBuffer),
    zipBytes: zipBuffer.length,
    files: toDigestList(entries),
  };
}

/** 校验 metadata 与实际 ZIP 内容/哈希是否一致，返回错误列表。 */
export function validateExtensionMetadata(metadata, actual) {
  const errors = [];
  if (!isPlainObject(metadata)) return ["metadata 必须是 JSON 对象"];
  if (metadata.schemaVersion !== METADATA_SCHEMA_VERSION) {
    errors.push(`metadata.schemaVersion 必须为 ${METADATA_SCHEMA_VERSION}（当前 ${JSON.stringify(metadata.schemaVersion)}）`);
  }
  if (metadata.kind !== EXTENSION_KIND) {
    errors.push(`metadata.kind 必须为 "${EXTENSION_KIND}"（当前 ${JSON.stringify(metadata.kind)}）`);
  }
  if (metadata.name !== "OnePass") {
    errors.push(`metadata.name 必须为 "OnePass"（当前 ${JSON.stringify(metadata.name)}）`);
  }
  if (!isValidVersion(metadata.version)) {
    errors.push(`metadata.version 不是合法的 semver 版本：${JSON.stringify(metadata.version)}`);
  }
  if (metadata.manifestVersion !== 3) {
    errors.push(`metadata.manifestVersion 必须为 3（当前 ${JSON.stringify(metadata.manifestVersion)}）`);
  }
  if (metadata.protocol !== EXTENSION_PROTOCOL) {
    errors.push(`metadata.protocol 必须为 "${EXTENSION_PROTOCOL}"（当前 ${JSON.stringify(metadata.protocol)}）`);
  }
  if (metadata.domainRule !== EXTENSION_DOMAIN_RULE) {
    errors.push(`metadata.domainRule 必须为 "${EXTENSION_DOMAIN_RULE}"（当前 ${JSON.stringify(metadata.domainRule)}）`);
  }
  if (typeof metadata.packagedAt !== "string" || Number.isNaN(Date.parse(metadata.packagedAt))) {
    errors.push("metadata.packagedAt 必须是合法的 ISO 时间字符串");
  }
  if (typeof metadata.gitCommit !== "string" || metadata.gitCommit.length === 0) {
    errors.push("metadata.gitCommit 必须是非空字符串");
  }
  if (typeof metadata.gitDirty !== "boolean") errors.push("metadata.gitDirty 必须是布尔值");
  if (typeof metadata.node !== "string" || metadata.node.length === 0) {
    errors.push("metadata.node 必须是非空字符串");
  }
  if (typeof metadata.zipFile !== "string" || metadata.zipFile.length === 0) {
    errors.push("metadata.zipFile 必须是非空字符串");
  }
  if (metadata.zipSha256 !== actual.zipSha256) {
    errors.push(`metadata.zipSha256 与 ZIP 实际 SHA-256 不一致（metadata=${metadata.zipSha256}，实际=${actual.zipSha256}）`);
  }
  if (metadata.zipBytes !== actual.zipBytes) {
    errors.push(`metadata.zipBytes 与 ZIP 实际大小不一致（metadata=${metadata.zipBytes}，实际=${actual.zipBytes}）`);
  }

  if (!Array.isArray(metadata.files)) {
    errors.push("metadata.files 必须是数组");
    return errors;
  }
  const actualByPath = new Map(actual.files.map((item) => [item.path, item]));
  const seen = new Set();
  let previousPath = null;
  for (let index = 0; index < metadata.files.length; index++) {
    const item = metadata.files[index];
    if (!isPlainObject(item)) {
      errors.push(`metadata.files[${index}] 必须是对象`);
      continue;
    }
    if (typeof item.path !== "string" || item.path.length === 0) {
      errors.push(`metadata.files[${index}].path 必须是非空字符串`);
      continue;
    }
    if (seen.has(item.path)) errors.push(`metadata.files 存在重复路径：${item.path}`);
    seen.add(item.path);
    if (!Number.isInteger(item.size) || item.size < 0) {
      errors.push(`metadata.files 中 ${item.path} 的 size 非法：${JSON.stringify(item.size)}`);
    }
    if (typeof item.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(item.sha256)) {
      errors.push(`metadata.files 中 ${item.path} 的 sha256 不是 64 位小写十六进制`);
    }
    if (previousPath !== null && comparePath(previousPath, item.path) >= 0) {
      errors.push("metadata.files 必须按路径严格升序排列且不重复");
    }
    previousPath = item.path;
    const actualItem = actualByPath.get(item.path);
    if (!actualItem) {
      errors.push(`metadata 列出的文件不在 ZIP 中：${item.path}`);
      continue;
    }
    if (item.size !== actualItem.size) {
      errors.push(`文件大小不一致：${item.path}（metadata=${item.size}，ZIP=${actualItem.size}）`);
    }
    if (item.sha256 !== actualItem.sha256) {
      errors.push(`文件 SHA-256 不一致：${item.path}`);
    }
  }
  for (const item of actual.files) {
    if (!seen.has(item.path)) errors.push(`ZIP 中存在 metadata 未列出的文件：${item.path}`);
  }
  return errors;
}

/**
 * 校验 ZIP 缓冲区（可选同时校验 metadata）。
 * @param {Buffer} zipBuffer
 * @param {object|null} metadata
 */
export function verifyExtensionZip(zipBuffer, metadata = null) {
  const buffer = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  const zipSha256 = sha256Hex(buffer);
  let parsed;
  try {
    parsed = readZip(buffer);
  } catch (error) {
    return {
      ok: false,
      errors: [error.message],
      manifest: null,
      files: [],
      entries: [],
      zipSha256,
      zipBytes: buffer.length,
    };
  }
  const validation = validateExtensionFiles(parsed.entries);
  const errors = [...validation.errors];
  if (metadata !== null && metadata !== undefined) {
    errors.push(
      ...validateExtensionMetadata(metadata, {
        zipSha256,
        zipBytes: buffer.length,
        files: validation.files,
      }),
    );
  }
  return {
    ok: errors.length === 0,
    errors,
    manifest: validation.manifest,
    files: validation.files,
    entries: parsed.entries,
    zipSha256,
    zipBytes: buffer.length,
  };
}

/** 与 ZIP 同目录同名的 metadata 路径（.zip → .json）。 */
export function metadataPathForZip(zipPath) {
  return zipPath.endsWith(".zip") ? `${zipPath.slice(0, -4)}.json` : `${zipPath}.json`;
}

export { toPosixRelative };
