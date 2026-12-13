/**
 * v0（Legacy）构建：2018 年的 gulp 3 + Babel 工具链只能在 Node 10 下运行。
 *
 * 约束：
 *   - 只对本目录执行构建，不碰 v1、入口与生产 dist；
 *   - 不升级 v0 依赖，不改密码算法；
 *   - 产物路径固定为 v0/dist（后续由 scripts/build.mjs 复制到 dist/v0）。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const V0_DIR = path.join(ROOT, "v0");
const V0_DIST = path.join(V0_DIR, "dist");
const NODE10 = "10.24.1";
const args = new Set(process.argv.slice(2));
const skipInstall = args.has("--skip-install");

function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      stdio: "inherit",
      shell: process.platform === "win32",
      ...options,
    });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} 退出码 ${code}`))));
  });
}

async function ensureNodeModules() {
  if (existsSync(path.join(V0_DIR, "node_modules", "gulp"))) return;
  if (skipInstall) throw new Error("v0/node_modules 缺失，且指定了 --skip-install");
  console.log("[v0] node_modules 缺失，先执行 npm ci（安装脚本已被忽略，仅用于构建）");
  await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: V0_DIR });
}

async function build() {
  console.log(`[v0] 使用 Node ${NODE10} 执行 gulp build（NODE_ENV=Production）`);
  console.log(
    `[v0] 警告：该构建会通过 npx 运行时下载 Node ${NODE10}（2021 年已 EOL），离线环境将失败；`,
  );
  try {
    await run(
      "npx",
      ["-y", `node@${NODE10}`, path.join("node_modules", "gulp", "bin", "gulp.js"), "build"],
      { cwd: V0_DIR, env: { ...process.env, NODE_ENV: "Production" } },
    );
  } catch (error) {
    throw new Error(
      `${error.message}\n[v0] 构建失败。若为网络/registry 问题：请确认 npx 可访问 registry，` +
        `或改为预置 Node ${NODE10} 的 tarball/容器（见 docs/DEPLOY_STRUCTURE.md §6）。`,
    );
  }
  const version = JSON.parse(readFileSync(path.join(V0_DIR, "package.json"), "utf8")).version;
  for (const required of ["index.html", "sw.js", "app.js", "pwa.html"]) {
    if (!existsSync(path.join(V0_DIST, required))) {
      throw new Error(`v0 构建产物缺失：dist/${required}`);
    }
  }
  console.log(`[v0] build ok · version ${version} · ${V0_DIST}`);
}

await ensureNodeModules();
await build();
