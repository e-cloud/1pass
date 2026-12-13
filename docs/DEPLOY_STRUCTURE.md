# 部署结构与缓存命名空间（Stage 2）

> 事实基线：本仓库当前 `dist/` 由 `npm run build` 生成，`build-meta.json` 记录
> `buildId=mxlvbnp5`、`v1BuildId=mxlvbnp5`、`v0Version=0.5.1`、
> `builtAt=2026-12-13T13:17:18.978Z`。以下目录、缓存名均以该产物为准。

## 1. 源码目录

```
1pass/
├─ package.json / package-lock.json                             # 根编排依赖（无业务代码）
├─ v1/                                                          # v1（Modern）源码
│  ├─ index.html / src/ / public/ / dist/
│  ├─ vite.config.ts / tsconfig.json / package.json
│  └─ public/sw.js（模板，构建期注入 __CACHE_NAME__/__PRECACHE__/__BUILD_ID__）
├─ site/                                                       # 统一入口页源码（index.html/styles.css/app.js）
├─ v0/                                                         # v0（Legacy 冻结基线，0.5.1）
│  ├─ src/ test/ gulpfile.babel.js package.json
├─ scripts/
│  ├─ build.mjs              # 根编排：v1 → v0 → 根入口，产物进 dist/
│  ├─ build-v0.mjs           # 用 node@10 跑 gulp 构建 v0
│  ├─ serve-dist.mjs         # 本地静态服务（默认 127.0.0.1:48100）
│  ├─ test-pwa.mjs           # v1 E2E（Puppeteer，23 项）
│  ├─ test-root.mjs          # 根数据路径 E2E（21 项）
│  └─ t01_baseline_archive.py# v0 基线归档与 gh-pages 对比
├─ docs/                     # 设计基线、迁移说明、部署结构、验证计划
├─ validation/               # 基线归档（baseline-v0-0.5.0）与 Stage 1 证据（validation/stage1）
└─ reports/Stage2_验证/_raw/ # E2E 原始 JSON、v0 测试日志
```

## 2. 构建

```powershell
npm ci                # 根编排依赖（puppeteer-core）
npm ci --prefix v1    # v1 依赖（vue/vite/argon2id/tldts）
npm ci --prefix v0    # v0 依赖（node@10 工具链；可加 --ignore-scripts）
npm run build         # 依次：vite build（v1）→ node@10 gulp（v0）→ 根入口 → 组装 dist/
```

- v0 构建通过 `npx -y node@10.24.1 node_modules/gulp/bin/gulp.js`（`NODE_ENV=Production`）执行；
  若 `v0/node_modules` 不存在会先 `npm ci`（可 `--skip-install` 跳过）。
- 构建 ID 由 `scripts/build.mjs` 生成（base36 时间戳令牌 `<ts>`，可用 `ONEPASS_BUILD_ID`/`ONEPASS_V1_BUILD_ID` 覆盖），
  缓存名前缀由使用方拼接（`onepass-root-<ts>`、`onepass-v1-<ts>`），不会出现双前缀；
  根入口的 `window.__DSH_BUILD__`、`dist/build-meta.json` 与该令牌一致。

## 3. 产物树（`dist/`，当前 51 文件：根 7 + v1 12 + v0 32）

```
dist/
├─ index.html / styles.css / app.js / sw.js / build-meta.json
├─ pwa.html                   # 旧书签兼容：meta refresh → ./v0/pwa.html
├─ favicon.ico
├─ v1/
│  ├─ index.html
│  ├─ manifest.webmanifest
│  ├─ sw.js
│  ├─ favicon.ico
│  ├─ icons/icon-192.png | icon-310.png | icon-512.png
│  └─ assets/
│     ├─ index-<hash>.js     (386,553 B，gzip ≈158.9 KB)
│     ├─ index-<hash>.css    (3,498 B)
│     ├─ worker-<hash>.js    (15,246 B)
│     ├─ simd-<hash>.wasm    (4,416 B)
│     └─ no-simd-<hash>.wasm (3,667 B)
└─ v0/                       (v0 0.5.1 完整产物)
   ├─ index.html (11,283 B) / pwa.html (11,061 B) / mobile.html (20,265 B)
   ├─ app.js / mobile.js / bundle.js (19,511 B) / install.js / sw.js / manifest.json
   ├─ libs/workbox-sw/build/workbox-sw.js
   └─ favicon-*.png / browserconfig.xml / icon.ai
```

体积（`build-meta.json`）：根入口 3,389 B + 5,151 B（+ `pwa.html` 921 B）；v1 资产 413,380 B；v0 353,955 B。

## 4. 缓存命名空间

| 部署位置 | Service Worker scope | Cache Storage 名 | 说明 |
| --- | --- | --- | --- |
| `/`（统一入口） | `/` | `onepass-root-<ts>`（当前：`onepass-root-mxlvbnp5`） | 入口壳预缓存 `./`、`./index.html`、`./styles.css`、`./app.js`、`./pwa.html`、`./build-meta.json`、`./favicon.ico` |
| `/v1/` | `/v1/` | `onepass-v1-<ts>`（当前：`onepass-v1-mxlvbnp5`） | v1 预缓存 11 个文件（见构建日志） |
| `/v0/` | `/v0/` | `onepass-v0-precache-<origin>/v0/`（Workbox 2.x 实际名）与 `onepass-v0-image` | v0 原始 Workbox 2.x 前缀已改为 `onepass-v0` |
| 旧 gh-pages 遗留 | `/` | `1pass-precache-*`、`image-cache` | 不自动删除，由入口页显式清理 |

- 根 `/` SW：`activate` 删除**同命名空间**的旧 `onepass-root-*`（`!== CACHE_NAME`），不触碰其它前缀。
- v1 `/v1/` SW：`activate` **不删除**任何缓存（避免误删其它标签页仍依赖的旧版本）。
- v0 `/v0/` SW：旧 precache 由 Workbox 2.x 自身管理（同前缀 `onepass-v0-precache-*`），旧 `1pass-*` 不删。
- 根入口与 v1 设置页提供显式清理；根入口清理仅删除 `onepass-root-*`，拒绝触碰 `onepass-v1-*`、`onepass-v0-*`、`1pass-*`（E2E 已断言）。
- 观察项：v0 Workbox 激活后曾残留 `onepass-v0-precache-<origin>/v0/-temp` 临时缓存（Workbox 2.x 行为），不影响隔离。

## 5. 本地验证

```powershell
npm run build
node scripts/serve-dist.mjs --port 48100          # 或 npm run serve
npm run test:pwa                                  # 需要本机 Chrome/Edge；23 项
npm run test:root                                 # 21 项
```

- `test:pwa` 自动挑本机 Chrome/Edge（`CHROME_PATH` 可覆盖），并启动/关闭静态服务；原始输出
  `reports/Stage2_验证/_raw/e2e_v1.json`。
- `test:root` 覆盖入口隔离、导入/导出、损坏存储、缓存清理、旧 `/pwa.html` 重定向、v0 安装页与书签面板；原始输出
  `reports/Stage2_验证/_raw/e2e_root.json`。
- 两套 E2E 均为**单实例串行**运行（避免端口/浏览器冲突）；`puppeteer` 安装不下载浏览器。

## 6. 发布（本阶段未执行）

1. `npm run build` 生成 `dist/`。
2. 将 `dist/` 内容发布到 `gh-pages` 分支根目录（`index.html` 在根，`v0/`、`v1/` 为其子目录）。
3. 首次发布前确认根目录不再有旧的 `sw.js`/`app.js` 冲突文件；`v0/`、`v1/` 目录名即路径契约，不可改名。
4. 已废弃的 `v0/gh-pages-deploy.sh` 会 checkout gh-pages 并 `cp -rf dist/** ./`，
   **会覆盖根目录历史文件**；若坚持使用，必须先备份分支并在提交前人工 diff。

未执行原因：本阶段禁止向远端推送、禁止冻结参数；部署动作等待评审确认。

## 7. 风险与待确认

- gh-pages 根目录与旧版同名文件（`app.js`、`sw.js`、`index.html`）会冲突：新版根入口复用 `/index.html`，
  旧 `pwa.html` 已改为重定向页（`dist/pwa.html` → `./v0/pwa.html`），旧书签不会 404；
  旧的 `/dist/install.html` 路径未保留重定向（历史安装页），如需兼容可后续补。
- `dist/` 未提交（`.gitignore` 已忽略），构建可复现但依赖 `v0/node_modules`（node@10 工具链）。
- Service Worker 更新策略：`skipWaiting: false`，新版本需用户刷新后生效（设计如此）。
