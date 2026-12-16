# 部署结构与缓存命名空间

> 事实基线：本仓库当前 `dist/` 由 `node scripts/build.mjs` 生成，`build-meta.json` 记录
> `schemaVersion=2`，V0 源码版本为 `0.5.2`；历史发行构建 `mxnfby3e` 的元数据为
> `buildId=mxnfby3e`、`v1BuildId=mxnfby3e`、`v0Version=0.5.1`、`builtAt=2026-12-14T15:25:13.234Z`；
> 重新构建后的 `buildId`/`v1BuildId`/`builtAt` 以实际文件为准。根入口不生成 `dist/sw.js`，也不注册任何 Service Worker；
> 历史根 SW 由入口页在首次加载时退役（见 §4）。

## 1. 源码目录

```
1pass/
├─ package.json / package-lock.json                             # 根编排依赖（无业务代码）
├─ v1/                                                          # v1（Modern）源码
│  ├─ index.html / src/ / public/ / dist/
│  ├─ vite.config.ts / tsconfig.json / package.json
│  └─ public/sw.js（模板，构建期注入 __CACHE_NAME__/__PRECACHE__/__BUILD_ID__）
├─ site/                                                       # 版本选择页源码（index.html/styles.css/app.js/pwa.html，无 SW 模板）
├─ v0/                                                         # v0（Legacy 冻结基线，0.5.2）
│  ├─ src/ test/ gulpfile.babel.js package.json
├─ scripts/
│  ├─ build.mjs              # 根编排：v1 → v0 → 根入口，产物进 dist/
│  ├─ build-v0.mjs           # 用 node@10 跑 gulp 构建 v0
│  ├─ serve-dist.mjs         # 本地静态服务（默认 127.0.0.1:48100）
│  ├─ test-pwa.mjs           # v1 E2E（Puppeteer；项数以脚本输出为准）
│  ├─ test-root.mjs          # 根入口 E2E（72 项：版本选择页 / 旧入口兼容 / V0 配置恢复 / 根 SW 退役 / 幂等 / 升级死锁回归）
│  ├─ release/               # final-gate / package / archive / verify-package
│  └─ t01_baseline_archive.py# v0 基线归档与 gh-pages 对比
├─ docs/                     # 最终文档集（设计、协议、安全、部署、迁移、CI、发行）
└─ validation/               # 独立复核资产：stage1/reference（向量+Python）、wasm-poc、baseline-v0-0.5.0、legacy-vectors
```

`reports/`、`dist/`、`release/` 均为本地 gitignored 目录：测试输出、构建产物与发行包不入库。

## 2. 构建

```powershell
npm ci                # 根编排依赖（puppeteer-core）
npm ci --prefix v1    # v1 依赖（vue/vite/argon2id/tldts）
npm ci --prefix v0 --ignore-scripts   # v0 依赖（node@10 工具链）
npm run build         # 依次：vite build（v1）→ node@10 gulp（v0）→ 根入口 → 组装 dist/
```

- v0 构建通过 `npx -y node@10.24.1 node_modules/gulp/bin/gulp.js`（`NODE_ENV=Production`）执行；
  若 `v0/node_modules` 不存在会先 `npm ci`（可 `--skip-install` 跳过）。
- 构建 ID 由 `scripts/build.mjs` 生成（base36 时间戳令牌 `<ts>`，可用 `ONEPASS_BUILD_ID`/`ONEPASS_V1_BUILD_ID` 覆盖），
  缓存名前缀由使用方拼接（仅 `onepass-v1-<ts>` 与 v0 的 `onepass-v0-*`），不会出现双前缀；
  根入口元数据只经 `dist/build-meta.json` 暴露（`schemaVersion=2`、`serviceWorker.root="none"`）。
- 根入口是纯静态版本选择页：不预缓存、不注册 Service Worker，`dist/` 中不存在 `sw.js`
  （`scripts/build.mjs` 会显式断言，防止模板或旧逻辑被重新引入）。

## 3. 产物树（`dist/`，当前 53 文件：根 6 + v1 15 + v0 32）

```
dist/
├─ index.html / styles.css / app.js / build-meta.json
├─ pwa.html                   # 旧书签兼容：脚本跳转（保留 query/hash）→ ./v0/pwa.html
├─ favicon.ico                # 根入口无 sw.js
├─ v1/
│  ├─ index.html
│  ├─ site.webmanifest
│  ├─ sw.js
│  ├─ favicon.ico
│  ├─ favicon-16x16.png | favicon-32x32.png | apple-touch-icon.png
│  ├─ android-chrome-192x192.png | android-chrome-512x512.png | logo.svg
│  └─ assets/
│     ├─ index-e5s61xQq.js     (448,042 B)
│     ├─ index-WoQtOXhl.css    (27,757 B)
│     ├─ worker-BUSDWEAF.js    (16,416 B)
│     ├─ simd-D3K7xn2B.wasm    (4,416 B)
│     └─ no-simd-ByNQZFmN.wasm (3,667 B)
└─ v0/                       (v0 0.5.2 完整产物)
   ├─ index.html (11,283 B) / pwa.html (11,061 B) / mobile.html (20,265 B)
   ├─ app.js / mobile.js / bundle.js (19,511 B) / install.js / sw.js / manifest.json
   ├─ libs/workbox-sw/build/workbox-sw.js
   └─ favicon-*.png / browserconfig.xml / icon.ai
```

体积（`build-meta.json`）：根入口 `index.html` 8,013 B（含内联退役脚本）+ `app.js` 1,910 B
（另 `styles.css` 2,890 B、`pwa.html` 1,430 B）；v1 资产 500,298 B；v0 354,165 B（0.5.2 当前源码构建）。

## 4. 缓存命名空间

| 部署位置 | Service Worker scope | Cache Storage 名 | 说明 |
| --- | --- | --- | --- |
| `/`（统一入口） | 无（不注册） | 无（页面不创建缓存） | 只渲染版本选择页与 `build-meta.json`；负责退役旧根 SW（见下） |
| `/v1/` | `/v1/` | `onepass-v1-<ts>`（历史发行包：`onepass-v1-mxnfby3e`） | v1 预缓存自身构建产物（清单以 `sw.js` 的 `PRECACHE` 为准） |
| `/v0/` | `/v0/` | `onepass-v0-precache-<origin>/v0/`（Workbox 2.x 实际名）与 `onepass-v0-image` | v0 原始 Workbox 2.x 前缀已改为 `onepass-v0` |
| 旧 gh-pages 遗留 | `/` | `1pass-precache-*`、`onepass-root-*`、`image-cache`（条件清理） | 由入口页在加载时**自动退役**：删 `1pass-*` 与 `onepass-root-*`；`image-cache` 仅在检测到旧根 SW 注册时删除，绝不触碰其它前缀 |

- 根入口退役逻辑**内联在 `site/index.html`**（0.5.x 的根 SW 用 cacheFirst 返回旧 `/app.js`，
  退役若依赖根脚本会在升级路径上死锁）：`getRegistrations()` 中 scope 等于本页目录、且脚本为该
  目录下 `sw.js` 的注册一律 `unregister()`；随后删除 `1pass-*` 与早期根入口的
  `onepass-root-*` 缓存；`image-cache` 是通用名称，仅在检测到旧根 SW 注册时一并删除，避免误删同源其它应用的缓存。异步执行、失败静默，不阻塞页面；完成后控制台打印一行
  `[root] retired legacy service worker: …`，并在 `<html>` 上写 `data-legacy-root-sw=retired`
  与注销/删除计数（仅排障用）。`/v0/`、`/v1/` 子 scope 的注册与缓存不触碰；重复刷新幂等
  （已退役时计数为 0，不重复注销/删除）；`onepass-v0-*`、`onepass-v1-*` 与其它应用缓存均保留（E2E 已断言）。
- PWA 安装身份：V1 `v1/public/site.webmanifest` 的 `"id": "/1pass/v1/"`；V0
  `v0/src/assets/manifest.json` 显式 `"id": "/1pass/v0/pwa.html"`。`id` 的相对 URL 按 `start_url`
  的 origin 解析，不能写 `"./"`；`scope`/`start_url` 保持相对路径（V1 `./`、V0 `./pwa.html`）。
  构建门禁 `scripts/ci/verify-dist.mjs` 与 `scripts/verify-production.mjs` 会断言这两个 `id`。
- 根入口资源引用带构建号（`./app.js?v=<buildId>`、`./styles.css?v=<buildId>`，由 `build.mjs` 注入）：
  旧根 SW 按完整 URL 预缓存资源，查询串不同即回源，保证脚本与样式不会被旧缓存遮蔽。
- v1 `/v1/` SW：`activate` **不删除**任何缓存（避免误删其它标签页仍依赖的旧版本）。
- v0 `/v0/` SW：旧 precache 由 Workbox 2.x 自身管理（同前缀 `onepass-v0-precache-*`），旧 `1pass-*` 不删。
- 缓存清理只在各版本内部进行（例如 v1 设置页），根入口不再提供任何缓存管理 UI。
- 观察项：v0 Workbox 激活后曾残留 `onepass-v0-precache-<origin>/v0/-temp` 临时缓存（Workbox 2.x 行为），不影响隔离。

## 5. 本地验证

```powershell
npm run build
node scripts/serve-dist.mjs --port 48100          # 或 npm run serve
node scripts/test-pwa.mjs --dist v1/dist-e2e      # 需先 VITE_E2E=1 构建；项数以脚本输出为准
npm run test:root                                 # 72 项
npm run ci:integrity                              # 文档/依赖/向量/WASM 哈希与敏感串
```

- `serve-dist.mjs` 与 GitHub Pages 行为一致：默认**不注入** CSP/COOP/COEP/CORP/Referrer-Policy
  等任何额外响应头，只做静态文件与 MIME；目录缺尾斜杠返回 301。`--isolation` 仅用于
  crossOriginIsolated 实验，不作为验收路径。
- `test-pwa` 自动挑本机 Chrome/Edge（`CHROME_PATH` 可覆盖），并启动/关闭静态服务；原始输出写入
  本地 gitignored 的 `reports/`，不进入仓库。
- `test-root` 覆盖版本选择页结构、构建元数据渲染、`/v0/` `/v1/` 资源可加载、V0 历史配置恢复（localStorage 的 `itCount`/`passOutLen` 回填与历史一致密码）、旧 `/pwa.html`
  跳转保留 query/hash、根入口无 SW、历史根 SW 退役（fixture 站点注册假旧 SW 与
  `1pass-*`/`image-cache`/`onepass-root-*` 缓存、并注册 `/v0/` 子 scope 假 SW；断言根注册被注销、
  旧缓存被删、子 scope 与其它前缀保留、控制台日志可见、二次刷新幂等且不报错；并在无旧根 SW 注册的页面
  断言通用名 `image-cache` 保留）、升级死锁回归（假旧 SW 用
  cacheFirst 遮蔽 `/app.js` 时内联退役仍生效）、无跨 origin 请求；原始输出同样写入本地 `reports/`。
- 两套 E2E 均为**单实例串行**运行（避免端口/浏览器冲突）；`puppeteer` 安装不下载浏览器。
- 历史验证证据（V01–V05 报告、原始 JSON/日志）已归档于 git 历史提交 `e86e213`，不再纳入版本库（本地测试可能重新生成 gitignored 的 `reports/`）；
  可用 `git show e86e213:validation/stage1/reports/...` 查看。

## 6. 发行包

历史发行候选（V0 0.5.1，不含 0.5.2 修复）：`release/onepass-0.5.1-mxnfby3e/`（`buildId=mxnfby3e`），包含：

| 内容 | 文件数 | 体积 |
| --- | --- | --: |
| `site/`（线上站点，根 6 + v1 15 + v0 32） | 53 | 1089.6 KiB |
| `offline-v1/` | 15 | 714.5 KiB |
| `offline-v0/` | 32 | 345.7 KiB |
| `prebuilt-v0/` | 33 | — |
| `RECOVERY.md` | 1 | — |
| `version.json` | 1 | — |
| `SHA256SUMS.txt` | — | 134 条校验和（覆盖 `RECOVERY.md` + `site/` 53 + `offline-v1/` 15 + `offline-v0/` 32 + `prebuilt-v0/` 33；不含 `version.json` 与清单自身） |

发行目录合计 **136 个文件**（100 个站点/离线文件 + `prebuilt-v0/` 33 + `RECOVERY.md` + `version.json` + `SHA256SUMS.txt`）。

归档：`onepass-0.5.1-mxnfby3e.zip`（SHA-256 `57d8aac2…a95cae10`）与
`onepass-0.5.1-mxnfby3e.tar.gz`（SHA-256 `5f44f9ff…3e20358be16ef54`）。
完整发行事实、构建/打包/验证命令与回滚口径见 [`docs/RELEASE.md`](RELEASE.md)。

> 注意：上述 `mxnfby3e` 发行包生成于 V0 历史配置恢复修复之前，其中的 V0 构建不包含该修复；正式上线前需重新构建并重新执行 `npm run release:package` 生成新的发行包与校验和。

正式发布步骤（GitHub Actions 原生 Pages 部署；本轮**未执行**远端推送或生产部署）：

1. CI 的 `build` job 生成唯一正式 `dist`，以 `dist-<run_id>-<run_attempt>` 上传并保留 90 天；`e2e`/`prod` 通过 artifact ID 下载并验证同一份产物。
2. 独立 `Deploy` 工作流由 `[v]MAJOR.MINOR.PATCH` 实际标签的完整成功 CI 触发（实际标签名必须与 CI `head_branch`、Git tag 完全一致；版本比较与 `build-meta.version` 使用去掉 `v` 的版本号），或在 Actions 手动选择 `master` 并输入实际 tag 与成功 CI run ID 补发；自动模式要求该 CI 为首次 run attempt 且目标 tag 是仓库当前最高合法正式标签，手动模式不受最高标签限制但同样不放宽来源与完整性校验；它只下载、校验并封装 CI artifact，不重新构建、不重复执行 CI。
3. 维护者将 Repository → Settings → Pages → Build and deployment → Source 切换为 **GitHub Actions**；`deploy` job 使用 `github-pages` environment 调用官方 `actions/deploy-pages`。`gh-pages` 分支保留为历史记录，不再更新。
4. 首次从历史 V0 站点迁移时不需要初始化参数：先将 Pages Source 切换为 **GitHub Actions** 并确认 `github-pages` environment 允许 `master`，再创建并推送指向包含本契约提交的正式标签；CI 成功后自动 Deploy 会检查目标标签是否为当前最高合法正式标签并部署。若自动部署失败，可在 Deploy 工作流手动输入该正式 tag 与成功 CI run ID 补发；全程不得移动或删除已有历史标签。
5. 已废弃的 `v0/gh-pages-deploy.sh`（checkout gh-pages 并覆盖根目录）**不再是发布方式，禁止用于正式发布**；保留文件仅作历史记录。`v0/`、`v1/` 目录名与相对资源路径仍是路径契约，不可改名。

历史标签 `v1.0.0`（发行快照 `5ef85f3`）与 `v0.5.1`（V0 源码冻结提交 `5122607`）本地与远端均已存在，本次 V0 修复发布另创建 `v0.5.2` 标签，V1 发布版本已同步提升为 `1.0.1`；`v` 前缀在 Deploy 新规则中是合法标签名，但实际标签名、CI `head_branch` 与 `build-meta.source.ref` 必须一致，且同一规范版本只能存在一个标签。`v1.0.0` 早于新 CI/Deploy 契约、其 CI run `49465061085` 失败且无 artifact，`v0.5.2` 是 V0 标签而非站点 `1.0.1` 版本，二者都不能部署当前站点；不得移动、重建或删除既有标签，新的发布标签需指向包含本 CI/Deploy 契约的提交并由维护者按 `docs/RELEASE.md` 操作。

## 7. 风险与待确认

- 从旧 `gh-pages` 静态站点切换到 GitHub Actions Pages 是平台级发布源变更：切换时可能短暂影响线上访问，不能保证零中断；切换前应确认当前线上 V0 状态与历史提交 `174382cc125d6df6f8dce316ee99f763dac5bb89` 可恢复。新根入口复用 `/index.html` 且不生成 `sw.js`，旧根 SW 由入口页退役；旧 `pwa.html` 已改为重定向页（`dist/pwa.html` → `./v0/pwa.html`）。旧的 `/dist/install.html` 路径未保留重定向（历史安装页），如需兼容可后续补。
- `dist/` 未提交（`.gitignore` 已忽略），构建可复现但依赖 `v0/node_modules`（node@10 工具链）。
- Service Worker 更新策略：根入口无 SW；v0/v1 各自注册独立作用域，`skipWaiting: false`，
  新版本需用户刷新后生效（设计如此）。
