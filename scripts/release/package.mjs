/**
 * Stage 3 §七：发行包组装。
 *
 * 产物（release/onepass-<v0Version>-<buildId>/）：
 *   site/           完整站点快照（根入口 + /v0/ + /v1/），按 BASE 子路径部署
 *   offline-v1/     仅 Modern v1，可独立放到 <BASE>/v1/
 *   offline-v0/     仅 Legacy v0，可独立放到 <BASE>/v0/
 *   prebuilt-v0/    v0 预构建产物 + 清单（供后续发布复用，避免重复跑 Node 10）
 *   version.json    构建元数据 + git commit + 各包体积
 *   SHA256SUMS.txt  全包文件校验和（相对路径排序，LF）
 *   RECOVERY.md     部署与恢复说明
 *
 * 用法：node scripts/release/package.mjs [--out=release] [--build-id=xxx]
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runGate } from "./gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST = path.join(ROOT, "dist");

const args = new Map(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith("--"))
    .map((item) => {
      const [key, ...rest] = item.slice(2).split("=");
      return [key, rest.join("=")];
    }),
);

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function listFiles(root, prefix = "") {
  const entries = await readdir(path.join(root, prefix), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listFiles(root, rel)));
    else if (entry.isFile()) files.push(rel);
  }
  return files.sort();
}

async function copyTree(from, to) {
  await mkdir(to, { recursive: true });
  const files = await listFiles(from);
  for (const rel of files) {
    await mkdir(path.dirname(path.join(to, rel)), { recursive: true });
    await copyFile(path.join(from, rel), path.join(to, rel));
  }
  return files;
}

async function dirSize(root) {
  const files = await listFiles(root);
  let total = 0;
  for (const rel of files) total += (await stat(path.join(root, rel))).size;
  return { files: files.length, bytes: total };
}

const metaPath = path.join(DIST, "build-meta.json");
const meta = JSON.parse(await readFile(metaPath, "utf8"));
if (meta.schemaVersion !== 2) {
  throw new Error(`dist/build-meta.json schemaVersion=${meta.schemaVersion}，需要先运行 Stage 3 的 npm run build`);
}

const buildId = (args.get("build-id") ?? meta.buildId).trim();
const outRoot = path.resolve(ROOT, args.get("out") ?? "release");
const target = path.join(outRoot, `onepass-${meta.v0Version}-${buildId}`);

const gate = await runGate({
  dist: "dist",
  testsPath: args.get("tests") ?? "reports/Stage5_FinalClosure/gate-results.json",
});
if (!gate.ok) {
  console.error("[package] 发行门禁拒绝：");
  for (const error of gate.errors) console.error(`  - ${error}`);
  process.exit(1);
}

const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
const gitCommit = git.status === 0 ? git.stdout.trim() : "unknown";
const gitDirty = spawnSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).stdout.trim().length > 0;

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });

const siteFiles = await copyTree(DIST, path.join(target, "site"));
const v1Files = await copyTree(path.join(DIST, "v1"), path.join(target, "offline-v1"));
const v0Files = await copyTree(path.join(DIST, "v0"), path.join(target, "offline-v0"));
const prebuiltFiles = await copyTree(path.join(DIST, "v0"), path.join(target, "prebuilt-v0"));

const v0Sha = {};
for (const rel of v0Files) {
  v0Sha[rel] = sha256(await readFile(path.join(DIST, "v0", rel)));
}
const prebuiltManifest = {
  kind: "onepass-v0-prebuilt",
  version: meta.v0Version,
  builtAt: meta.builtAt,
  sourceBuildId: buildId,
  files: v0Sha,
};
await writeFile(path.join(target, "prebuilt-v0", "V0_PREBUILT.json"), JSON.stringify(prebuiltManifest, null, 2) + "\n", "utf8");

const sizes = {
  site: await dirSize(path.join(target, "site")),
  offlineV1: await dirSize(path.join(target, "offline-v1")),
  offlineV0: await dirSize(path.join(target, "offline-v0")),
};

const version = {
  schemaVersion: 1,
  buildId,
  v1BuildId: meta.v1BuildId,
  v0Version: meta.v0Version,
  builtAt: meta.builtAt,
  packagedAt: new Date().toISOString(),
  gitCommit,
  gitDirty,
  node: process.version,
  entries: meta.entry ?? {},
  serviceWorker: meta.serviceWorker ?? {},
  counts: { siteFiles: siteFiles.length, v1Files: v1Files.length, v0Files: v0Files.length, prebuiltFiles: prebuiltFiles.length },
  sizes,
};
await writeFile(path.join(target, "version.json"), JSON.stringify(version, null, 2) + "\n", "utf8");

const allFiles = await listFiles(target);
const sums = [];
for (const rel of allFiles) {
  if (rel === "SHA256SUMS.txt") continue;
  sums.push(`${sha256(await readFile(path.join(target, rel)))}  ${rel}`);
}
await writeFile(path.join(target, "SHA256SUMS.txt"), sums.join("\n") + "\n", "utf8");

const recovery = `# OnePass 发行包恢复说明（${meta.v0Version} / build ${buildId}）

本包是静态站点快照，不含任何主密码、密码、密钥或用户配置。

## 1. 部署到 GitHub Pages 等价子路径

站点必须整体放在同一个子路径下（例如 \`https://<user>.github.io/1pass/\`）：

\`\`\`text
<BASE>/            site/ 的内容（index.html、styles.css、app.js、v0/、v1/）
<BASE>/v0/         Legacy 0.5.x（独立 SW，scope=<BASE>/v0/）
<BASE>/v1/         Modern v1（独立 SW，scope=<BASE>/v1/）
\`\`\`

- 不要移动 \`v0/\`、\`v1/\` 的相对位置；两个子应用都以相对路径加载自身资源与 WASM。
- 根入口不注册 Service Worker；旧的根 SW（0.5.x 时代）会在首次加载新根页时被提示退役。
- 服务器不要添加 COOP/COEP；生产按普通（非跨源隔离）环境运行，CSP 由页面自身 \`meta\` 或托管方按需配置。

## 2. 仅恢复 Modern v1

把 \`offline-v1/\` 放到 \`<BASE>/v1/\`，保证同源、子路径不变即可；离线能力来自 \`v1/sw.js\` 的预缓存。

## 3. 仅恢复 Legacy v0

把 \`offline-v0/\` 放到 \`<BASE>/v0/\`。\`prebuilt-v0/\` 是可复用的 v0 预构建（含 \`V0_PREBUILT.json\` 哈希清单），后续发布可直接复用，不需要 Node 10 重新构建。

## 4. 校验

\`\`\`powershell
Get-FileHash -Algorithm SHA256 -Path <文件>   # 与 SHA256SUMS.txt 对照
\`\`\`

整个目录可整体比对；任一文件不一致即不要部署。

## 5. 缓存与“恢复出厂”

- v1：设置页可清理旧 \`onepass-v1-*\` 缓存；当前版本缓存不要手动删除。
- v0：v0 页面的“重置”只清理 v0 自己的键；不会删除 v1 或其它同源应用的缓存。
- 浏览器 DevTools → Application → Clear storage 会清掉全部同源数据，属于最后手段。

## 6. 已知限制

- 离线能力依赖首次在线加载完成 Service Worker 预缓存；从未在线打开过的设备无法离线。
- Android/iOS 真机性能仍是 UNVERIFIED；iOS 对 PWA 存储有清理策略，长期离线不保证。
`;
await writeFile(path.join(target, "RECOVERY.md"), recovery, "utf8");

console.log(`[package] ${path.relative(ROOT, target)}`);
console.log(`[package] site ${sizes.site.files} 文件 / ${(sizes.site.bytes / 1024).toFixed(1)} KiB`);
console.log(`[package] offline-v1 ${sizes.offlineV1.files} 文件 / ${(sizes.offlineV1.bytes / 1024).toFixed(1)} KiB`);
console.log(`[package] offline-v0 ${sizes.offlineV0.files} 文件 / ${(sizes.offlineV0.bytes / 1024).toFixed(1)} KiB`);
console.log(`[package] 校验和 ${sums.length} 条 · SHA256SUMS.txt`);
