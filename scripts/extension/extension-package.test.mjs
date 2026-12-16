/**
 * OnePass 浏览器扩展发行包脚本单元测试（node:test + node:assert）。
 *
 * 运行：node --test scripts/extension/extension-package.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  EXTENSION_DOMAIN_RULE,
  EXTENSION_KIND,
  EXTENSION_PROTOCOL,
  METADATA_SCHEMA_VERSION,
  REQUIRED_HTML_FILES,
  REQUIRED_ICON_FILES,
  createExtensionMetadata,
  crc32,
  metadataPathForZip,
  readZip,
  sha256Hex,
  validateExtensionFiles,
  validateManifest,
  verifyExtensionZip,
  writeZip,
} from "./extension-package.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PACKAGE_SCRIPT = path.join(ROOT, "scripts", "extension", "package-extension.mjs");
const VERIFY_SCRIPT = path.join(ROOT, "scripts", "extension", "verify-extension-package.mjs");

const PNG_STUB = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

function baseManifest() {
  return {
    manifest_version: 3,
    name: "OnePass",
    version: "1.0.0",
    description: "OnePass 浏览器扩展：离线生成与 OnePass V1 完全一致的快捷密码。",
    minimum_chrome_version: "102",
    permissions: ["activeTab", "storage"],
    action: {
      default_title: "OnePass",
      default_popup: "popup.html",
      default_icon: {
        16: "icons/icon-16.png",
        32: "icons/icon-32.png",
        48: "icons/icon-48.png",
        128: "icons/icon-128.png",
      },
    },
    icons: {
      16: "icons/icon-16.png",
      32: "icons/icon-32.png",
      48: "icons/icon-48.png",
      128: "icons/icon-128.png",
    },
    options_ui: { page: "options.html", open_in_tab: true },
    commands: {
      _execute_action: {
        suggested_key: { default: "Ctrl+Shift+Y", mac: "Command+Shift+Y" },
        description: "打开 OnePass 密码生成器",
      },
    },
    content_security_policy: {
      extension_pages:
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  };
}

function htmlPage(entry) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <link rel="stylesheet" href="./assets/style-CvLZyziq.css" />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./assets/${entry}-AbCd1234.js"></script>
  </body>
</html>
`;
}

/** 构造符合当前契约的合成 dist 文件集合。 */
function makeFixture() {
  const files = new Map();
  files.set("manifest.json", Buffer.from(`${JSON.stringify(baseManifest(), null, 2)}\n`, "utf8"));
  for (const page of REQUIRED_HTML_FILES) {
    const entry = page.replace(/\.html$/, "");
    files.set(page, Buffer.from(htmlPage(entry), "utf8"));
  }
  for (const icon of REQUIRED_ICON_FILES) files.set(icon, PNG_STUB);
  files.set("assets/popup-AbCd1234.js", Buffer.from('import "./style-CvLZyziq.js";\n', "utf8"));
  files.set("assets/options-AbCd1234.js", Buffer.from("console.log('options');\n", "utf8"));
  files.set("assets/generator-AbCd1234.js", Buffer.from("console.log('generator');\n", "utf8"));
  files.set("assets/style-CvLZyziq.js", Buffer.from("console.log('style');\n", "utf8"));
  files.set("assets/worker-BUSDWEAF.js", Buffer.from("self.onmessage = () => {};\n", "utf8"));
  files.set("assets/style-CvLZyziq.css", Buffer.from("body{margin:0}\n", "utf8"));
  files.set("assets/simd-D3K7xn2B.wasm", Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  files.set("assets/no-simd-ByNQZFmN.wasm", Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  return files;
}

function toEntries(map) {
  return [...map.entries()].map(([entryPath, data]) => ({ path: entryPath, data }));
}

function validateMap(map) {
  return validateExtensionFiles(toEntries(map));
}

function runScript(script, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: "utf8" });
}

function relativeToRoot(target) {
  return path.relative(ROOT, target).split(path.sep).join("/");
}

function corruptDigest(hex) {
  return `${hex.startsWith("0") ? "1" : "0"}${hex.slice(1)}`;
}

test("ZIP 写入/读取往返、固定时间戳与确定性", () => {
  const compressible = Buffer.from("A".repeat(4096), "utf8");
  const noise = Buffer.alloc(4096);
  let state = 0x12345678;
  for (let i = 0; i < noise.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    noise[i] = (state >>> 24) & 0xff;
  }
  const entries = [
    { path: "manifest.json", data: Buffer.from("{}", "utf8") },
    { path: "assets/compressible-AbCd1234.js", data: compressible },
    { path: "assets/noisy-AbCd1234.png", data: noise },
    { path: "z-empty.txt", data: Buffer.alloc(0) },
  ];

  const first = writeZip(entries);
  const second = writeZip([...entries].reverse());
  assert.deepEqual(first, second, "输入顺序不同但内容相同应产生完全相同的 ZIP");

  const expectedOrder = entries.map((entry) => entry.path).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const parsed = readZip(first);
  assert.deepEqual(parsed.entries.map((entry) => entry.path), expectedOrder);
  for (const entry of parsed.entries) {
    const original = entries.find((item) => item.path === entry.path);
    assert.deepEqual(entry.data, original.data, `往返内容应一致：${entry.path}`);
  }
  assert.equal(parsed.entries.find((entry) => entry.path === "manifest.json").method, 0, "不可压缩的小文件应使用 store");
  assert.equal(parsed.entries.find((entry) => entry.path === "assets/compressible-AbCd1234.js").method, 8, "高可压缩文件应使用 deflate");
  assert.equal(parsed.entries.find((entry) => entry.path === "assets/noisy-AbCd1234.png").method, 0, "不可压缩数据应回退 store");

  // 固定 DOS 时间戳 1980-01-01 00:00:00，UTF-8 文件名标志，首个本地文件头在偏移 0。
  assert.equal(first.readUInt32LE(0), 0x04034b50);
  assert.equal(first.readUInt16LE(6), 0x0800);
  assert.equal(first.readUInt16LE(10), 0x0000);
  assert.equal(first.readUInt16LE(12), 0x0021);

  assert.equal(crc32(Buffer.from("123456789", "ascii")), 0xcbf43926, "CRC32 标准测试向量");

  assert.throws(() => writeZip([{ path: "../evil.js", data: Buffer.from("x") }]), /路径非法/);
  assert.throws(() => writeZip([{ path: "/abs.js", data: Buffer.from("x") }]), /路径非法/);
  assert.throws(
    () =>
      writeZip([
        { path: "a.js", data: Buffer.from("1") },
        { path: "a.js", data: Buffer.from("2") },
      ]),
    /重复/,
  );

  // CRC 损坏必须被读取端拒绝。
  const single = writeZip([{ path: "a.txt", data: Buffer.from("hello world", "utf8") }]);
  const dataStart = 30 + Buffer.byteLength("a.txt", "utf8");
  const corrupted = Buffer.from(single);
  corrupted[dataStart] ^= 0xff;
  assert.throws(() => readZip(corrupted), /CRC32 不一致/);
  assert.throws(() => readZip(single.subarray(0, single.length - 5)), /EOCD|截断/);
});

test("manifest 校验：权限、禁止字段与 CSP", () => {
  const valid = baseManifest();
  assert.deepEqual(validateManifest(valid), []);

  function expectError(mutator, pattern) {
    const manifest = structuredClone(valid);
    mutator(manifest);
    const errors = validateManifest(manifest);
    assert.ok(
      errors.some((error) => pattern.test(error)),
      `应匹配 ${pattern}，实际错误：${errors.join(" | ") || "（无）"}`,
    );
  }

  expectError((manifest) => {
    manifest.permissions = ["storage", "activeTab"];
  }, /permissions 必须恰好/);
  expectError((manifest) => {
    manifest.permissions.push("tabs");
  }, /permissions 必须恰好/);
  expectError((manifest) => {
    manifest.permissions = ["activeTab", "scripting"];
  }, /permissions 必须恰好/);
  expectError((manifest) => {
    manifest.background = { service_worker: "sw.js" };
  }, /background/);
  expectError((manifest) => {
    manifest.host_permissions = ["<all_urls>"];
  }, /host_permissions/);
  expectError((manifest) => {
    manifest.content_scripts = [];
  }, /content_scripts/);
  expectError((manifest) => {
    manifest.optional_permissions = ["tabs"];
  }, /optional_permissions/);
  expectError((manifest) => {
    manifest.web_accessible_resources = [];
  }, /web_accessible_resources/);
  expectError((manifest) => {
    manifest.offscreen = true;
  }, /offscreen/);
  expectError((manifest) => {
    delete manifest.commands._execute_action;
  }, /_execute_action/);
  expectError((manifest) => {
    manifest.action.default_popup = "index.html";
  }, /default_popup/);
  expectError((manifest) => {
    manifest.options_ui.page = "index.html";
  }, /options_ui/);
  expectError((manifest) => {
    manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace(
      "style-src 'self'",
      "style-src 'self' 'unsafe-inline'",
    );
  }, /unsafe-inline/);
  expectError((manifest) => {
    manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace(
      "connect-src 'self'",
      "connect-src 'self' https://evil.example",
    );
  }, /https:\/\//);
  expectError((manifest) => {
    manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace(
      "worker-src 'self'",
      "worker-src *",
    );
  }, /通配符/);
  expectError((manifest) => {
    manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace(
      "worker-src 'self';",
      "",
    );
  }, /worker-src/);
  expectError((manifest) => {
    manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace(
      "default-src 'none'; ",
      "",
    );
  }, /default-src/);
  expectError((manifest) => {
    manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace(
      "'wasm-unsafe-eval'",
      "",
    );
  }, /wasm-unsafe-eval/);
  expectError((manifest) => {
    manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages.replace(
      "script-src 'self' 'wasm-unsafe-eval'",
      "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'",
    );
  }, /unsafe-eval/);
  expectError((manifest) => {
    manifest.version = "1.0";
  }, /version/);
  expectError((manifest) => {
    manifest.manifest_version = 2;
  }, /manifest_version/);
  expectError((manifest) => {
    manifest.name = "OtherPass";
  }, /name/);

  // 合法 manifest 含 'wasm-unsafe-eval' 不得被误判为 'unsafe-eval'。
  assert.deepEqual(validateManifest(valid), []);
});

test("扩展文件校验：必需文件、禁止文件/扩展名与哈希名不误杀", () => {
  const baseline = validateMap(makeFixture());
  assert.equal(baseline.ok, true, baseline.errors.join("\n"));

  function expectFailure(map, pattern) {
    const result = validateMap(map);
    assert.equal(result.ok, false, `应校验失败：${pattern}`);
    assert.ok(
      result.errors.some((error) => pattern.test(error)),
      `应匹配 ${pattern}，实际错误：${result.errors.join(" | ")}`,
    );
  }

  const addFile = (name, data = Buffer.from("x", "utf8")) => {
    const files = makeFixture();
    files.set(name, data);
    return files;
  };

  expectFailure(addFile("verify.html"), /verify\.html|禁止标记 "verify"/);
  expectFailure(addFile("assets/verify-D_7wFvc0.js"), /verify/);
  expectFailure(addFile("assets/test-abc12345.js"), /禁止标记 "test"/);
  expectFailure(addFile("assets/prototype-abc12345.js"), /禁止标记 "prototype"/);
  expectFailure(addFile("assets/e2e-helper-AbCd1234.js"), /禁止标记 "e2e"/);
  expectFailure(addFile("assets/popup-AbCd1234.js.map"), /sourcemap/);
  expectFailure(addFile("assets/popup-AbCd1234.ts"), /源码文件/);
  expectFailure(addFile("README.md"), /README|文档文件/);
  expectFailure(addFile("package.json"), /禁止文件/);
  expectFailure(addFile("node_modules/foo/index.js"), /node_modules/);
  expectFailure(addFile("assets/data.bin"), /扩展名/);
  expectFailure(addFile(".hidden.js"), /隐藏文件/);

  // Vite 哈希值里恰好含 "test" 子串时不得误杀。
  const hashedSubstring = addFile("assets/popup-testAb12.js");
  assert.equal(validateMap(hashedSubstring).ok, true, validateMap(hashedSubstring).errors.join("\n"));
  const hashedWithDash = addFile("assets/popup-a-test-b.js");
  assert.equal(validateMap(hashedWithDash).ok, true, validateMap(hashedWithDash).errors.join("\n"));

  // 许可证与字体文件属于明确允许的运行时伴随文件。
  const withLicense = addFile("LICENSE", Buffer.from("MIT License\n", "utf8"));
  assert.equal(validateMap(withLicense).ok, true, validateMap(withLicense).errors.join("\n"));
  const withNotice = addFile("THIRD_PARTY_NOTICES.txt", Buffer.from("notice\n", "utf8"));
  assert.equal(validateMap(withNotice).ok, true, validateMap(withNotice).errors.join("\n"));
  const withFont = addFile("assets/font-AbCd1234.woff2", Buffer.from("font", "utf8"));
  assert.equal(validateMap(withFont).ok, true, validateMap(withFont).errors.join("\n"));

  // 缺少 Worker JS / wasm / 图标。
  const noWorker = makeFixture();
  noWorker.delete("assets/worker-BUSDWEAF.js");
  expectFailure(noWorker, /Worker JS/);
  const oneWasm = makeFixture();
  oneWasm.delete("assets/no-simd-ByNQZFmN.wasm");
  expectFailure(oneWasm, /wasm/);
  const noIcon = makeFixture();
  noIcon.delete("icons/icon-128.png");
  expectFailure(noIcon, /icons\/icon-128\.png/);
  const onlyWorker = makeFixture();
  for (const entry of [
    "assets/popup-AbCd1234.js",
    "assets/options-AbCd1234.js",
    "assets/generator-AbCd1234.js",
    "assets/style-CvLZyziq.js",
  ]) {
    onlyWorker.delete(entry);
  }
  expectFailure(onlyWorker, /入口 JS/);

  // HTML 绝对路径（含 GitHub Pages 前缀）必须拒绝。
  const absoluteHtml = makeFixture();
  absoluteHtml.set(
    "popup.html",
    Buffer.from('<!doctype html><script src="/1pass/assets/popup-AbCd1234.js"></script>', "utf8"),
  );
  expectFailure(absoluteHtml, /绝对路径/);
  const protocolRelativeHtml = makeFixture();
  protocolRelativeHtml.set("popup.html", Buffer.from('<!doctype html><link href="//cdn.example/x.css">', "utf8"));
  expectFailure(protocolRelativeHtml, /绝对路径/);

  // ZIP 根目录被外层目录包裹时必须失败。
  const wrapped = new Map();
  for (const [name, data] of makeFixture()) wrapped.set(`extension/${name}`, data);
  const wrappedResult = validateMap(wrapped);
  assert.equal(wrappedResult.ok, false);
  assert.ok(wrappedResult.errors.some((error) => /manifest\.json/.test(error)), wrappedResult.errors.join(" | "));
});

test("ZIP 根目录无包裹与 metadata 一致性校验", () => {
  const entries = toEntries(makeFixture());
  const validation = validateExtensionFiles(entries);
  assert.equal(validation.ok, true, validation.errors.join("\n"));
  const zipBuffer = writeZip(entries);
  const zipFile = "release/onepass-extension-chromium-1.0.0.zip";
  const metadata = createExtensionMetadata({
    version: "1.0.0",
    manifest: validation.manifest,
    entries,
    zipBuffer,
    zipFile,
    packagedAt: "2026-01-01T00:00:00.000Z",
    gitCommit: "0123456789abcdef0123456789abcdef01234567",
    gitDirty: true,
    node: "v26.0.0",
  });

  assert.equal(metadata.schemaVersion, METADATA_SCHEMA_VERSION);
  assert.equal(metadata.kind, EXTENSION_KIND);
  assert.equal(metadata.name, "OnePass");
  assert.equal(metadata.version, "1.0.0");
  assert.equal(metadata.manifestVersion, 3);
  assert.equal(metadata.protocol, EXTENSION_PROTOCOL);
  assert.equal(metadata.domainRule, EXTENSION_DOMAIN_RULE);
  assert.equal(metadata.zipFile, zipFile);
  assert.equal(metadata.zipSha256, sha256Hex(zipBuffer));
  assert.equal(metadata.zipBytes, zipBuffer.length);
  assert.deepEqual(
    metadata.files.map((item) => item.path),
    [...makeFixture().keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
  );
  assert.deepEqual(
    metadata.files.find((item) => item.path === "manifest.json"),
    { path: "manifest.json", size: makeFixture().get("manifest.json").length, sha256: sha256Hex(makeFixture().get("manifest.json")) },
  );

  const verified = verifyExtensionZip(zipBuffer, metadata);
  assert.equal(verified.ok, true, verified.errors.join("\n"));
  assert.equal(verified.manifest.name, "OnePass");
  assert.equal(verifyExtensionZip(zipBuffer, null).ok, true, "无 metadata 时仅校验 ZIP 本身应通过");

  const tamperedFileHash = structuredClone(metadata);
  tamperedFileHash.files[0].sha256 = corruptDigest(tamperedFileHash.files[0].sha256);
  let result = verifyExtensionZip(zipBuffer, tamperedFileHash);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /文件 SHA-256 不一致/.test(error)), result.errors.join(" | "));

  const tamperedFileSize = structuredClone(metadata);
  tamperedFileSize.files[0].size += 1;
  result = verifyExtensionZip(zipBuffer, tamperedFileSize);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /文件大小不一致/.test(error)), result.errors.join(" | "));

  const tamperedZipHash = structuredClone(metadata);
  tamperedZipHash.zipSha256 = corruptDigest(tamperedZipHash.zipSha256);
  result = verifyExtensionZip(zipBuffer, tamperedZipHash);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /zipSha256/.test(error)), result.errors.join(" | "));

  const tamperedZipBytes = structuredClone(metadata);
  tamperedZipBytes.zipBytes += 1;
  result = verifyExtensionZip(zipBuffer, tamperedZipBytes);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /zipBytes/.test(error)), result.errors.join(" | "));

  const tamperedVersion = structuredClone(metadata);
  tamperedVersion.version = "1.0";
  result = verifyExtensionZip(zipBuffer, tamperedVersion);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /metadata\.version/.test(error)), result.errors.join(" | "));

  const unsortedMetadata = structuredClone(metadata);
  unsortedMetadata.files = [...unsortedMetadata.files].reverse();
  result = verifyExtensionZip(zipBuffer, unsortedMetadata);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /严格升序/.test(error)), result.errors.join(" | "));

  // ZIP 多出文件 / 缺少文件时，metadata.files 必须不一致。
  const extraZip = writeZip([...entries, { path: "assets/extra-AbCd1234.js", data: Buffer.from("x", "utf8") }]);
  result = verifyExtensionZip(extraZip, metadata);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /未列出的文件/.test(error)), result.errors.join(" | "));

  const missingZip = writeZip(entries.filter((entry) => entry.path !== "assets/generator-AbCd1234.js"));
  result = verifyExtensionZip(missingZip, metadata);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /不在 ZIP 中/.test(error)), result.errors.join(" | "));

  // 根目录被包裹的 ZIP：校验必须失败且明确报缺少根 manifest。
  const wrappedEntries = entries.map((entry) => ({ path: `extension/${entry.path}`, data: entry.data }));
  result = verifyExtensionZip(writeZip(wrappedEntries), null);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => /manifest\.json/.test(error)), result.errors.join(" | "));
});

test("CLI：打包、校验、解压与版本覆盖端到端", (t) => {
  const tmpBase = path.join(ROOT, "reports", "extension", "_tmp");
  mkdirSync(tmpBase, { recursive: true });
  const work = mkdtempSync(path.join(tmpBase, "ext-pkg-"));
  t.after(() => {
    rmSync(work, { recursive: true, force: true });
    try {
      rmdirSync(tmpBase);
    } catch {
      // 目录非空或已被其他进程清理，忽略。
    }
  });

  const distDir = path.join(work, "dist");
  const fixture = makeFixture();
  for (const [entryPath, data] of fixture) {
    const dest = path.join(distDir, ...entryPath.split("/"));
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, data);
  }
  const outDir = path.join(work, "out");
  const relDist = relativeToRoot(distDir);
  const relOut = relativeToRoot(outDir);

  const packaged = runScript(PACKAGE_SCRIPT, [`--dist=${relDist}`, `--out=${relOut}`]);
  assert.equal(packaged.status, 0, `打包失败：${packaged.stdout}\n${packaged.stderr}`);
  assert.match(packaged.stdout, /SHA-256：/);
  assert.match(packaged.stdout, /文件数：/);

  const zipPath = path.join(outDir, `${EXTENSION_KIND}-1.0.0.zip`);
  const metaPath = metadataPathForZip(zipPath);
  assert.ok(existsSync(zipPath), "应生成 ZIP");
  assert.ok(existsSync(metaPath), "应生成 metadata 旁文件");
  const zipBuffer = readFileSync(zipPath);
  const parsed = readZip(zipBuffer);
  assert.ok(parsed.entries.some((entry) => entry.path === "manifest.json"));
  assert.ok(!parsed.entries.some((entry) => entry.path.endsWith("/manifest.json")));
  assert.ok(!parsed.entries.some((entry) => entry.path === "verify.html"));

  const metadata = JSON.parse(readFileSync(metaPath, "utf8"));
  const relZip = relativeToRoot(zipPath);
  assert.equal(metadata.schemaVersion, 1);
  assert.equal(metadata.kind, EXTENSION_KIND);
  assert.equal(metadata.name, "OnePass");
  assert.equal(metadata.version, "1.0.0");
  assert.equal(metadata.manifestVersion, 3);
  assert.equal(metadata.protocol, EXTENSION_PROTOCOL);
  assert.equal(metadata.domainRule, EXTENSION_DOMAIN_RULE);
  assert.match(metadata.packagedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(metadata.gitCommit, /^[0-9a-f]{40}$|^unknown$/);
  assert.equal(typeof metadata.gitDirty, "boolean");
  assert.equal(metadata.node, process.version);
  assert.equal(metadata.zipFile, relZip);
  assert.equal(metadata.zipSha256, sha256Hex(zipBuffer));
  assert.equal(metadata.zipBytes, zipBuffer.length);
  assert.deepEqual(
    metadata.files.map((item) => item.path),
    [...fixture.keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
  );

  const verified = runScript(VERIFY_SCRIPT, [`--zip=${relZip}`]);
  assert.equal(verified.status, 0, `校验失败：${verified.stdout}\n${verified.stderr}`);
  assert.match(verified.stdout, /校验通过/);

  // 解压到新目录，内容应与 fixture 完全一致。
  const extractDir = path.join(work, "extracted");
  const verifiedWithExtract = runScript(VERIFY_SCRIPT, [`--zip=${relZip}`, `--extract=${relativeToRoot(extractDir)}`]);
  assert.equal(verifiedWithExtract.status, 0, `解压失败：${verifiedWithExtract.stdout}\n${verifiedWithExtract.stderr}`);
  assert.ok(existsSync(path.join(extractDir, "manifest.json")));
  assert.deepEqual(readFileSync(path.join(extractDir, "manifest.json")), fixture.get("manifest.json"));
  assert.deepEqual(readFileSync(path.join(extractDir, "assets", "simd-D3K7xn2B.wasm")), fixture.get("assets/simd-D3K7xn2B.wasm"));
  assert.deepEqual(readFileSync(path.join(extractDir, "assets", "worker-BUSDWEAF.js")), fixture.get("assets/worker-BUSDWEAF.js"));

  // 非空解压目录必须被拒绝，且不得删除已有文件。
  const existingMarker = path.join(extractDir, "keep.txt");
  writeFileSync(existingMarker, "keep", "utf8");
  const rejectedExtract = runScript(VERIFY_SCRIPT, [`--zip=${relZip}`, `--extract=${relativeToRoot(extractDir)}`]);
  assert.equal(rejectedExtract.status, 1);
  assert.match(`${rejectedExtract.stdout}\n${rejectedExtract.stderr}`, /非空/);
  assert.equal(readFileSync(existingMarker, "utf8"), "keep", "拒绝解压时不得删除已有文件");

  // 无 metadata 的独立 ZIP 应给出警告但仍校验通过。
  const loneDir = path.join(work, "lone");
  mkdirSync(loneDir, { recursive: true });
  const loneZip = path.join(loneDir, `${EXTENSION_KIND}-1.0.0.zip`);
  copyFileSync(zipPath, loneZip);
  const loneResult = runScript(VERIFY_SCRIPT, [`--zip=${relativeToRoot(loneZip)}`]);
  assert.equal(loneResult.status, 0, `无 metadata 校验失败：${loneResult.stdout}\n${loneResult.stderr}`);
  assert.match(`${loneResult.stdout}\n${loneResult.stderr}`, /跳过/);

  // --version 覆盖：ZIP 文件名与 metadata.version 使用覆盖值，manifest.version 不变。
  const packagedOverride = runScript(PACKAGE_SCRIPT, [
    `--dist=${relDist}`,
    `--out=${relOut}`,
    "--version=2.3.4",
  ]);
  assert.equal(packagedOverride.status, 0, `版本覆盖打包失败：${packagedOverride.stdout}\n${packagedOverride.stderr}`);
  const overrideZip = path.join(outDir, `${EXTENSION_KIND}-2.3.4.zip`);
  assert.ok(existsSync(overrideZip));
  const overrideMetadata = JSON.parse(readFileSync(metadataPathForZip(overrideZip), "utf8"));
  assert.equal(overrideMetadata.version, "2.3.4");
  const overrideManifestEntry = readZip(readFileSync(overrideZip)).entries.find((entry) => entry.path === "manifest.json");
  assert.ok(overrideManifestEntry, "覆盖版本的 ZIP 仍应包含根 manifest.json");
  assert.equal(JSON.parse(overrideManifestEntry.data.toString("utf8")).version, "1.0.0");
  const verifiedOverride = runScript(VERIFY_SCRIPT, [`--zip=${relativeToRoot(overrideZip)}`]);
  assert.equal(verifiedOverride.status, 0, `版本覆盖校验失败：${verifiedOverride.stdout}\n${verifiedOverride.stderr}`);

  // metadata 被篡改时校验必须失败。
  const tampered = structuredClone(metadata);
  tampered.zipSha256 = corruptDigest(tampered.zipSha256);
  writeFileSync(metaPath, `${JSON.stringify(tampered, null, 2)}\n`, "utf8");
  const tamperedResult = runScript(VERIFY_SCRIPT, [`--zip=${relZip}`]);
  assert.equal(tamperedResult.status, 1, "metadata 不一致时校验应失败");
  assert.match(`${tamperedResult.stdout}\n${tamperedResult.stderr}`, /zipSha256/);

  // 仓库外 dist 必须拒绝（不读取、不打包）。
  const outside = mkdtempSync(path.join(os.tmpdir(), "onepass-ext-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const outsideResult = runScript(PACKAGE_SCRIPT, [`--dist=${outside}`, `--out=${relOut}`]);
  assert.equal(outsideResult.status, 1);
  assert.match(`${outsideResult.stdout}\n${outsideResult.stderr}`, /必须位于仓库内/);
});
