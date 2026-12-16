# OnePass Modern（V1）技术设计

> 状态：**最终设计基线（FROZEN 配套文档）** · 适用版本：v1 = 1.1.1 · 协议标识：`onepass-modern-v1`
> 基线提交：`e86e213`（研发阶段的历史验证报告、截图与原始数据；最终门禁与包内验证记录另见 `db4f61f`） · 冻结时发行构建：Build ID `mxnfby3e`（当前线上构建以 `build-meta.json` 为准）
> 本文用简体中文撰写；凡涉及密码学输出、域名派生与恢复格式的规范表述，一律以 `docs/PROTOCOL.md` 为唯一权威，本文只做摘要与工程侧实现说明。

## 1. 文档定位、状态与权威性

### 1.1 本文是什么

本文是 OnePass Modern V1 的**最终设计基线**：描述冻结后的系统边界、架构、数据模型、有效参数契约、秘密生命周期、并发与恢复策略、构建发布方式，以及实测验证结论。它面向后续维护者、审计者与需要复现构建/恢复密码的使用者，回答"这套系统在 2026-12 冻结时到底被设计成什么样、依据什么证据"。

本文**不是**规范文本。规范位阶如下：

| 主题 | 权威文档 | 说明 |
| --- | --- | --- |
| 密码生成协议、指纹算法、域名规则、向量清单 | `docs/PROTOCOL.md`（FROZEN） | 唯一权威；文件头状态为"状态：FROZEN（正式冻结）" |
| 威胁模型与安全边界 | `docs/SECURITY_MODEL_V1.md` | 与本文第 11 章口径一致 |
| 构建产物与部署路径契约 | `docs/DEPLOY_STRUCTURE.md` | 目录名即路径契约 |
| Legacy 与 V1 的关系、迁移步骤 | `docs/MIGRATION_v0_to_v1.md` | v0→v1 无自动迁移 |
| CI 门禁、固定哈希、本地等价命令 | `docs/CI.md` | 门禁范围与非目标 |
| 发行物、归档、恢复与回滚 | `docs/RELEASE.md` | 发行事实的唯一出处；历史证据归档于 `e86e213`（研发阶段）与 `db4f61f`（最终构建门禁/包内验证） |
| 本文 | 设计基线与实现对照 | 与权威文档冲突时以权威文档为准 |

### 1.2 过程文档的归档位置

Stage 1–5 的实施过程文档、验证报告、截图与原始数据**不再在版本库中保留**：研发阶段证据归档于 git 历史提交 `e86e213`（例如 `git show e86e213:reports/...`），发行构建 `mxnfby3e` 的最终门禁与包内验证记录归档于 `db4f61f`（例如 `git show db4f61f:reports/Stage5_FinalClosure/gate-results.json`）。本地 `reports/` 是被 `.gitignore` 忽略的测试输出目录，可能随本地测试重新生成；任何文档都不得把 `reports/` 下的路径当作受版本控制或必然存在的文件引用。同样，协议冻结前的 `PROTOCOL_DRAFT.md`、`PROTOCOL_FREEZE_CANDIDATE.md` 只作为历史文件存在于旧提交中，不是当前可引用的规格。

留在工作区的验证资产是**可执行的**那部分：`validation/stage1/reference/`（独立参考实现与黄金向量）、`validation/stage1/wasm-poc/`（WASM 双实现对照与批处理脚本）。它们是冻结证据的载体，而不是过程报告。

### 1.3 状态口径

- 协议**已冻结**，冻结日期 2026-12-14，冻结范围见 `docs/PROTOCOL.md` 第 15 章：密码学输出契约、域名派生与恢复格式契约。
- 不属于冻结范围（属于实现细节，可随产品迭代）：交互与视觉、备份与历史清理策略、构建与发布流程、托管方式、缓存清理范围、UI 文案。
- 运行时不显示 Draft/Beta/候选字样；界面徽章为 `v1.1.1`，页脚为"协议已冻结"。

## 2. 产品目标、范围与非目标

### 2.1 产品目标

OnePass 是一个**纯本地、确定性**的密码生成器：给定主密码、一份公开的全局配置（Profile）与站点上下文，输出固定且可复现的密码。它不联网、不注册、无后端、无订阅，也不需要保存任何机密。

核心恒等式：

```
全局 Profile（Salt + 默认规则）+ 主密码 + 站点标识 + 账号 + 轮换编号 → 最终密码
```

设计目标按优先级：

1. **可复现**：同一组输入在任意设备、任意实现（V1 生产代码 / 独立参考实现）上产生同一结果；由 25 条密码向量与 5 条指纹向量钉住。
2. **最小化机密面**：主密码只存在于内存，绝不进入 localStorage / IndexedDB / URL / 日志 / 错误信息；系统不保存任何可用于校验主密码的信息。
3. **常态零管理**：日常使用只需输入域名和主密码；仅两类情况需要外部材料——例外账户（网站规则与默认不同）与灾难恢复（换机、清缓存、需要重建配置）。
4. **可恢复**：全局配置、例外参数、离线包都可导出为自包含 JSON / 静态文件，并在离线环境中复现。

### 2.2 范围内

- 单一全局 Profile：一份 16 字节随机 Salt + 默认密码规则（长度 / 有序字符集 / 必含掩码），可导出 `onepass.v1.global` JSON。
- 站点/账号例外：为个别站点覆盖 Salt 与参数，元数据自包含并可导出（9 键 JSON，上限 8 KiB）。
- 域名 → Site ID 的确定性归一化（注册域提取、IP/IDN/端口/路径/fail-closed 行为），规则标识 `modern-domain-v1`。
- 由专用 Web Worker + WASM Argon2id 派生密码；结果可显示（默认遮蔽）、复制、写入剪贴板，并在 120 秒后强制失效。
- 本地状态管理：单一存储键、版本化 schema、写前备份、Expected Revision Token 冲突检测、损坏不覆盖。
- 多版本静态站点：根入口版本选择页、`/v1/` Modern、`/v0/` Legacy 0.5.2（仅维护）。
- 可离线恢复的发行包与构建/发布门禁。

### 2.3 非目标（明确不做）

| 非目标 | 原因 / 边界 |
| --- | --- |
| 完整 PWA / 应用商店分发 / 安装引导 | 只用 Service Worker 提供离线可用性，不做安装化产品；离线能力描述见第 12.4 节 |
| 跨设备同步、账号体系、云端备份 | 会引入服务器与机密传输，破坏纯本地前提 |
| 多算法框架、插件系统、算法可插拔 | 协议只冻结一条 `onepass-modern-v1` 路径，避免"参数漂移导致密码不可复现" |
| 多 Profile 管理 / 组织级策略 | V1 单一全局 Profile；例外只做参数覆盖，不做 Profile 集合 |
| 自动填充、书签小工具、自动访问目标站点 | 会引入域名误判与注入面；恢复与例外靠手动粘贴 |
| 浏览器扩展的自动填充、网页注入、后台缓存主密码等能力 | 首版浏览器扩展仅作为独立、最小权限的快捷生成入口（见 `docs/OnePass_浏览器扩展设计方案.md` 与 `docs/BROWSER_EXTENSION.md`），不注入页面、不自动填充、不改协议；扩展不再整体列为非目标 |
| 与 Legacy（v0）互通或自动迁移 | 两套协议的输入、KDF、编码完全不同；v0 配置无法推出 v1 密码（详见 `docs/MIGRATION_v0_to_v1.md`） |
| 主密码校验、密码强度评分、"安全等级" | 系统不保存可用于校验主密码的信息，**错误主密码只会得到另一个合法密码**；任何"已解锁/已校验"提示都是虚假承诺 |
| 恢复码 / 找回 / 客服重置 | 没有服务端，也就没有找回路径；恢复材料就是用户自己导出的 JSON |
| 真机与浏览器矩阵的全面支持承诺 | 已验证范围见第 13 章，未验证项必须显式标注，不得推定 |

### 2.4 几个容易误解的边界

- **"本地生成"不等于"完全离线可用"**：生成过程确实不依赖网络；但页面本身需要先加载。首次访问、缓存被清理、或新版本发布后（Service Worker 等待激活），仍需要联网才能打开页面。离线可用性是"访问过并缓存后的附加能力"，不是产品前提。
- **不联网不等于不泄露**：密码生成后可被复制到剪贴板、被页面显示，此时机密离开应用边界。系统能做的只是缩短窗口期（默认遮蔽、120 秒绝对截止、离开页面清空）。
- **指纹不是密码校验器**：Profile 指纹只用于人眼比对配置是否一致，与主密码无关，不能用来验证主密码。
- **协议冻结不等于实现冻结**：冻结的是"输入→输出"的映射与恢复格式；界面、备份策略、构建流水线仍可演进。
- **域名规则是 fail-closed 的**：无法可靠提取注册域时，系统回退为完整主机名并要求用户确认，而不是猜测一个"大概正确"的注册域（见第 8 章）。

## 3. 系统架构与仓库布局

### 3.1 部署形态：一个站点，三个入口

静态托管在 `https://e-cloud.github.io/1pass/`（历史上由 `gh-pages` 根发布；新流程改为 GitHub Pages 原生 Actions，部署结构见 §12.2），目录名即路径契约：

```
/            → 版本选择页（site/ 构建产物，6 个文件）       无 Service Worker
/v1/         → OnePass Modern（Vue 3 SPA，15 个文件）        SW scope=/v1/，cache=onepass-v1-<buildId>
/v0/         → OnePass Legacy 0.5.2（gulp 构建，32 个文件）   SW scope=/v0/，cache=onepass-v0-precache-<origin>/v0/
```

三者共用同一个源（same-origin），因此**共享** localStorage、IndexedDB、CacheStorage 与 Service Worker 注册表。隔离依靠**命名空间约定**而非浏览器强隔离：

- v1 只读写 `onepass.v1.store` 及 `onepass.v1.store.backup.*`；
- v0 只读写 `onepass.*`（Legacy 自有键）；
- 根入口不写任何业务键（`pwa.html` 仅用于旧链接跳转）。

这一边界在 `docs/SECURITY_MODEL_V1.md` 中作为已知限制记录：同源的 V1 与 V0 之间不构成强隔离，任何同源脚本都可读取另一侧的公开配置。真正隔离 V1 的手段是独立 Origin 部署，属于"未来可选强化"，不是 V1 的既有承诺。

### 3.2 V1 运行时架构

```
┌──────────────────────────── 主线程（Vue 3 SPA，/v1/） ────────────────────────────┐
│ App.vue：品牌/更新横幅/损坏提示/页面切换；storage 事件只提示冲突                      │
│  ├─ GenerateView.vue：输入表单、例外弹层、生成/取消、结果遮蔽与倒计时、导出参数       │
│  └─ SettingsView.vue：全局配置、默认规则、备份与恢复、历史数据、缓存、关于、危险操作   │
│ 状态层：lib/state.ts（单一 store + 事务 + Web Locks + 令牌）                        │
│ 规则层：lib/policy.mjs（四类三状态编辑器语义）、lib/profile.ts（校验/导入导出）        │
│ 域名层：lib/domain.ts + crypto/domain.mjs（tldts 7.6.7 + PSL 快照）                 │
│ 派生门：lib/derive-gate.mjs（generation/requestId 时序控制）                        │
│ 派生客户端：lib/argon2.ts（单飞、超时、迟到结果丢弃、terminate）                      │
└───────────────────────────────────┬──────────────────────────────────────────────┘
                                    │ postMessage（结构化克隆，仅传公开参数 + 主密码）
                                    ▼
┌──────────────────── Dedicated Worker（type=module，名 onepass-derive） ────────────┐
│ worker.ts：固定 KDF 参数校验 → crypto/protocol.mjs 规范化与 Context 构造 →            │
│ argon2id@1.0.1（WASM: simd / no-simd）→ HMAC-SHA256 计数器流 → 拒绝采样 → 掩码筛选     │
│ 回传：{ password, attempts, bytesConsumed } 或 { name, code, message }（不回显输入）   │
└───────────────────────────────────────────────────────────────────────────────────┘
```

关键约束：

- **Worker 是一次性的**：每次生成新建；成功、失败、取消、参数变更、页面离开、pagehide、卸载都会 `terminate()`。不存在"常驻派生进程"。
- **主线程不接触中间密钥**：Worker 只回传最终密码与统计量；派生密钥 K 的生命周期止于 Worker 内部，且不写入任何持久化位置。
- **派生是串行的**：同一时刻只有一个在途请求（单飞）；新请求到来会先终止旧 Worker，并以 `generation` 丢弃迟到消息。
- **协议模块可在主线程与 Worker 复用**：`crypto/protocol.mjs` 不依赖 DOM，纯函数式；测试与向量复核在 Node 中直接调用它。

### 3.3 技术栈

| 层 | 选择 | 版本/事实 |
| --- | --- | --- |
| UI 框架 | Vue 3 + `<script setup>` + TypeScript | `vue ^3.5.13`、`typescript ~5.9.2`、`vue-tsc ^3.1.0` |
| 构建 | Vite | `vite ^8.4.2`，构建前先 `vue-tsc --noEmit` |
| 样式 | Tailwind CSS（CSS-first 配置） | `tailwindcss 4.3.5`、`@tailwindcss/vite 4.3.5` |
| KDF | `argon2id`（WASM，Argon2 官方 C 实现编译） | `argon2id 1.0.1`；双构建 `dist/simd.wasm` + `dist/no-simd.wasm` |
| 域名注册域提取 | `tldts` + PSL 快照 | `tldts 7.6.7`，PSL 快照日期 2026-05-24 |
| 测试辅助 | puppeteer-core / hash-wasm（仅测试对照） | `puppeteer-core 26.1.0`、`hash-wasm ^4.13.0` |
| 站点编排 | Node 脚本 + 根 `package.json` 脚本 | `onepass-site@2.0.0`（编排包，不参与发行版本号） |
| Legacy 构建 | gulp + node@10.24.1 | 通过 `npx -y node@10.24.1` 锁定旧运行时 |

WASM 双构建的选择只影响性能：`simd.wasm` 与 `no-simd.wasm` 输出必须完全一致，两者哈希固定在 `docs/CI.md`。选择逻辑不涉及协议参数，也不改变任何输出字节。

### 3.4 仓库布局（实际）

```
1pass/
├─ README.md                     使用、构建、验证命令索引
├─ package.json                  站点编排脚本（build/serve/test/release/ci）
├─ site/                         根版本选择页源码（index.html/app.js/styles.css/pwa.html）
├─ v1/                           OnePass Modern 源码与构建
│  ├─ index.html                 Meta CSP、图标、manifest 引用
│  ├─ public/                    sw.js、manifest、图标、logo.svg
│  ├─ src/                       App.vue、views/、components/、lib/、crypto/、worker.ts
│  └─ scripts/                   verify-vectors.mjs、check-fingerprints.mjs、单测脚本
├─ v0/                           Legacy 0.5.2（仅维护）：gulp 构建、PWA 资源
├─ scripts/                      build.mjs、build-v0.mjs、serve-dist.mjs、test-*.mjs、
│                                verify-production.mjs、ci/、release/
├─ docs/                         协议、安全、部署、迁移、CI、发行与本文
├─ validation/stage1/
│  ├─ reference/                 独立 Python 参考实现 + 黄金向量/错误向量/KDF 交叉/域名用例
│  └─ wasm-poc/                  WASM 双实现批处理与向量复跑
├─ release/                      发行包（历史 onepass-0.5.1-mxnfby3e/ 等；0.5.2 需重新构建打包）
└─ dist/                         构建产物（site/ + v1/ + v0/），发布到 gh-pages 根
```

关于根目录 `index.html`：根入口页由 `site/index.html` 经 `scripts/build.mjs` 注入构建号后写入 `dist/index.html`，仓库根目录不是入口源码目录。构建时刻意**不产出** `dist/sw.js`，并在构建中显式断言 `dist/sw.js` 不存在（根入口不再注册 Service Worker）。

### 3.5 构建链路与产物

一次完整构建：`npm ci`（根）→ `npm ci --prefix v1` → `npm ci --prefix v0` → `npm run build`。`scripts/build.mjs` 依次：

1. 生成构建号（base36 时间戳，可用 `ONEPASS_BUILD_ID` / `ONEPASS_V1_BUILD_ID` 覆盖），从 `v1/package.json` 读取正式版本并校验 `APP_VERSION`、界面版本与根入口标识一致，从 `v0/package.json` 读取 Legacy 版本；在 GitHub Actions 中从可信 CI 环境记录构建来源（commit/ref/event/repository/runId/runAttempt）；
2. 调用 v1 的 Vite 构建（注入 `ONEPASS_V1_BUILD_ID` 作为 v1 构建号与 SW 缓存名）；
3. 调用 v0 的 gulp 构建（node@10，`NODE_ENV=Production`，替换版本/参数占位符）；
4. 复制根入口静态文件、注入 `__BUILD_ID__`、断言无 `dist/sw.js`；
5. 写 `dist/build-meta.json`（`schemaVersion: 2`，含 `version`、`buildId`、`v1BuildId`、`v0Version`、`builtAt`、`serviceWorker`、`entry` 与 `sizes`；GitHub Actions 构建额外含 `source`，本地构建不伪造来源字段）。

产物规模（`mxnfby3e`，共 53 个文件 / 1089.6 KiB）：根 6 文件、v1 15 文件（含 `assets/index-*.js` 448042 B、`index-*.css` 27757 B、`worker-*.js` 16416 B、`simd.wasm` 4416 B、`no-simd.wasm` 3667 B，v1 资产合计 500298 B）、v0 32 文件（353955 B）。`dist/index.html` 与 `dist/build-meta.json` 的 SHA-256 记录在 `docs/RELEASE.md`，发行构建 `mxnfby3e` 的验证记录归档于提交 `db4f61f`（`dist/` 本身不入库），供发布前比对。

### 3.6 缓存命名空间与离线包

- 根入口：不注册 Service Worker；同时负责**退役**旧版遗留 SW —— 读取 `navigator.serviceWorker.getRegistrations()`，对"scope 等于本页目录且脚本为本页目录的 sw.js"的注册执行 `unregister()`，并删除 `1pass-*` 与 `onepass-root-*` 旧缓存；`image-cache` 是通用名称，仅在检测到旧根 SW 注册时才一并删除，避免误删同源其它应用的缓存。完成后写入 `data-legacy-root-sw="retired"` 作为幂等标记；`/v0/`、`/v1/` 子 scope 的注册不触碰。
- PWA 安装身份：V1 的 `v1/public/site.webmanifest` 固定 `"id": "/1pass/v1/"`，V0 的 `v0/src/assets/manifest.json` 显式固定 `"id": "/1pass/v0/pwa.html"`。按 Web App Manifest 规范，`id` 的相对 URL 以 `start_url` 的 origin（而非 manifest URL 目录）为基准解析，因此不得写 `"./"`（会解析为 origin 根，与同源其它 PWA 冲突）；`scope` 与 `start_url` 保持相对路径（V1 `./`、V0 `./pwa.html`），构建门禁与生产验证脚本会断言这两个 `id`。
- `/v1/`：`v1/public/sw.js`，缓存名 `onepass-v1-<buildId>`，预缓存清单与构建号在构建时由 `vite.config.ts` 注入（当前 14 个文件：图标 4 个、`logo.svg`、`site.webmanifest`、`index.html` 与 7 个 `assets/` 文件，具体以构建生成的 `sw.js` PRECACHE 为准）。`install` 只写新命名空间；`activate` 只 `clients.claim()`，**不删除任何旧缓存**（升级期间旧标签页仍依赖它们）；旧版本缓存由设置页在用户确认后按命名空间清理。导航请求 network-first，失败回退 `./index.html`；同源 GET 资源 cache-first，未命中再走网络并回填。响应 `v1:skip-waiting` 时 `skipWaiting()`；响应 `v1:ping` 时回 `{type:"v1:pong", buildId, cacheName}`（供更新检测使用）。
- `/v0/`：Legacy 自有 Workbox 2.x 预缓存 `onepass-v0-precache-<origin>/v0/` 与图片缓存 `onepass-v0-image`。
- 三套 SW 的 `activate` 都只管理自己的命名空间，不自动删除他人缓存。

历史离线包与站点包同源生成：`release/onepass-0.5.1-mxnfby3e/` 内含 `site/`（53 文件，可直接托管）、`offline-v1/`（15 文件，v1 静态快照）、`offline-v0/`（32 文件）、`prebuilt-v0/`（33 文件，含 `V0_PREBUILT.json`）、`RECOVERY.md`、`version.json` 与 `SHA256SUMS.txt`（134 条校验和，覆盖 `RECOVERY.md` + `site/` 53 + `offline-v1/` 15 + `offline-v0/` 32 + `prebuilt-v0/` 33；不含 `version.json` 与清单自身，目录合计 136 个文件）。V0 `0.5.2` 源码包含历史配置恢复修复，正式上线前需重新构建与打包。`offline-v1/` 以相对路径引用资源，其 Service Worker 的 scope 由自身路径决定，需经 HTTP(S) 静态服务器在任意子路径下打开（不要 `file://` 双击），用于在站点不可达时恢复配置并重新生成密码。

## 4. 数据模型

### 4.1 全局 Profile（GlobalProfile）

一份 V1 只有一个全局 Profile，保存在 `onepass.v1.store` 的 `profile` 字段中。字段定义（`v1/src/lib/profile.ts`）：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `id` | string | 本地随机标识（8 字节十六进制）；仅用于本地引用，不进入派生 |
| `name` | string | 显示名称，可改；不影响任何输出 |
| `protocol` | string | 必须等于 `onepass-modern-v1`，否则拒绝加载 |
| `saltB64` | string | **Profile Salt**：16 字节随机数，base64url 无填充；派生的唯一机密性输入 |
| `domainRule` | string | 必须等于 `modern-domain-v1`，表示 Site ID 的生成规则版本 |
| `defaults` | object | 默认密码规则 `{ length, charset, requiredMask }` |
| `fingerprint` | string | 12 位大写十六进制、显示为 `XXXX-XXXX-XXXX` 的配置指纹 |
| `createdAt` / `updatedAt` | string | ISO 时间戳；`updatedAt` 在修改默认规则时刷新 |

其中真正影响密码输出的只有 `saltB64`、`domainRule` 与 `defaults`；`name`、时间戳、`id` 都是展示或本地位记信息。修改 `saltB64` 或 `defaults` 必然改变该 Profile 下所有密码，因此这两类修改在设置页都会先写自动备份。

### 4.2 例外元数据（Exception）

例外用于"某个站点的规则或 Salt 与全局不同"的场景（旧站、特殊字符要求、需要独立轮换）。它**完全自包含**，导出为 9 个键的 JSON，上限 8 KiB：

```json
{
  "protocol": "onepass-modern-v1",
  "profileSalt": "<base64url，16 字节>",
  "siteId": "example.com",
  "accountId": "",
  "revision": 0,
  "length": 16,
  "charset": "<有序字符集>",
  "requiredMask": 15,
  "appVersion": "1.0.0"
}
```

约束与行为（`v1/src/lib/exception.mjs` 与 `docs/PROTOCOL.md` §12）：

- `profileSalt` 必填，必须是 16 字节的严格 base64url；`siteId` 必填非空且 ≤1024 UTF-8 字节；`accountId` **必须显式给出**（允许空串）且 ≤1024 字节；`revision` 为 0–0xFFFFFFFF 整数；`length` 1–128；字符集与掩码必须满足协议策略。
- `protocol` 可省略（省略时按 `onepass-modern-v1` 处理并给出提示），但一旦出现必须相等，否则 `UNSUPPORTED_PROTOCOL`。
- `kdf` 可省略；若出现必须等于固定参数（65536/3/1/32），否则拒绝。导出时**不写** `kdf` —— KDF 参数不属于可覆盖项。
- 未知键直接拒绝；重复键取后值（JSON 解析语义）；孤立代理项等非法文本拒绝。
- 导入例外的语义是"把当前表单切到例外模式"，不是"写入全局配置"；它只替换临时表单并显式展示 Salt / 规则差异，Salt 不同必须由用户确认。

这意味着例外参数**不依赖**全局 Profile 的现状：即使全局 Salt 被更换、默认规则被修改，只要例外 JSON 还在，就能复现该站点的旧密码。反过来，例外 JSON 一旦丢失且没有其他记录，就只能靠记忆中的完整输入重建。

### 4.3 本地存储 Store V3

单一存储键 `onepass.v1.store`，结构（`StoreV3`）：

```ts
{
  schema: "onepass.v1.store",
  version: 3,
  profile: GlobalProfile | null,
  legacy: LegacyEntry[],
  migration: { pending: boolean, candidateId: string | null, notes: string[] },
  preferences: Record<string, never>   // 保留空对象；旧的会话记忆偏好不再持久化
}
```

设计要点：

- **schema/version 严格匹配**：`schema` 或 `version` 不等于期望值时抛 `INVALID_INPUT`，不猜测、不部分接受。
- **损坏不覆盖**：加载失败时保留原始文本在内存中，界面进入"损坏"状态，停止一切持久化写入，只提供"下载原始存储"与"重置"两条出路（后者需用户确认）。
- **备份键独立于主键**：前缀 `onepass.v1.store.backup.`，包括 `backup.profile-*`（每次替换配置或修改默认规则前写入，按派生内容去重，不自动删除）与迁移前整份原始文本备份。
- **`preferences` 为空对象**：V1 不持久化任何"记住主密码 / 会话内保存"类偏好，字段保留只是为了让旧结构升级时不必破坏性重写。
- **legacy 数组**：保存旧版 V1 实验配置（store v1/v2）的原文条目，仅用于导出/核对与一次性迁移，不是运行期输入。

### 4.4 导入、导出与校验

- 全局配置导出 schema 为 `onepass.v1.global`：

  ```json
  {
    "schema": "onepass.v1.global",
    "exportedAt": "<ISO 时间>",
    "app": { "protocol": "onepass-modern-v1", "domainRule": "modern-domain-v1", "version": "1.0.0" },
    "kdf": { "m_kib": 65536, "t": 3, "p": 1, "hash_len": 32 },
    "profile": { "name": "...", "protocol": "...", "saltB64": "...", "domainRule": "...",
                 "defaults": { "length": 16, "charset": "...", "requiredMask": 15 },
                 "fingerprint": "XXXX-XXXX-XXXX" }
  }
  ```

  导出**不含**主密码、派生密钥或历史结果；`profile` 内部只写白名单字段（`name/protocol/saltB64/domainRule/defaults/fingerprint`），`id` 与时间戳不导出，导入时重新生成。

- 旧版单配置导出 schema `onepass.v1.export` 仍可导入：站点级字段（`siteId`、`accounts`、`accountId`、`revision`、`length`、`charset`、`mask` 等）会被丢弃，并在导入结果中用 `droppedSiteFields` 列出，让用户知道哪些信息没有进入全局 Profile。
- 导入上限 **16 KiB**（按 UTF-8 字节计）；超出直接拒绝。顶层与 `profile` 内均只接受白名单键，未知字段抛 `INVALID_METADATA` —— 避免把第三方字段静默带进运行时配置。
- `app.protocol` 必须等于 `onepass-modern-v1`，`app.domainRule` 必须等于 `modern-domain-v1`，否则 `UNSUPPORTED_PROTOCOL`。
- 文件里的 `fingerprint` 只是"声称值"：导入时按实际内容重算，若与文件不一致，以重算结果为准并提示（`文件指纹 X 与按内容重算的 Y 不一致，已按内容重算。`）。
- **替换配置前必然先备份**：锁内读取当前 Profile → 写 `backup.profile-*` → 才写主键；备份失败则**中止导入**（不会出现"新配置已生效、旧配置已丢失"的中间态）。导入成功后提示"修改前的配置已自动持久备份，可在自动备份下载"。

### 4.5 旧 V1 存储（v1/v2）到 V3 的单向迁移

V1 自身在 Stage 2/3 期间用过两种存储版本（多配置 + 可自定义 KDF 的 v1，固定 KDF + 单一活动配置的 v2）。现行版本对它们做**单向、只升不降**的迁移：

1. 读到 `version` 为 1 或 2 的旧存储时，先把**原始文本整体备份**到 `onepass.v1.store.backup.*`（备份失败则整次迁移放弃，不写主键）；界面提示"迁移前原始存储备份键"。
2. 把旧条目转成 `legacy[]`（每条记录 `sourceVersion`、`label`、`usable`、`reason`、原始 `raw`）；`usable=false` 表示该条目的 KDF 参数与当前固定值不符，无法直接使用。
3. 若恰好只有一条可用条目，自动提升为全局 Profile；若有多条可用条目，置 `migration.pending=true` 与 `candidateId=null`，由用户在界面上显式选择（`resolveMigration`），**不替用户挑一份配置**。
4. 迁移完成后 `version=3`，`legacy` 仅在"历史数据"折叠区展示与导出；用户可单独导出某条、导出全部，或删除历史数据（只清 `legacy` 与迁移前原始备份，不动当前 Profile 与自动备份）。

这里的"迁移"与 `docs/MIGRATION_v0_to_v1.md` 说的 v0→v1 是**两件事**：前者是同一协议内部的存储格式升级，后者是两套完全不同协议之间的手工重建，不存在自动路径。

### 4.6 配置指纹

指纹用于人眼比对"两台设备上的 Profile 是否是同一份"，不参与派生、不参与校验主密码：

- 域分离标签 `onepass-profile-fingerprint-v1`；输入为 `protocol`、原始 16 字节 Salt、`domainRule`、`defaults.length`、有序 `charset`、`requiredMask`；用 **SHA-256** 摘要，取十六进制前 12 位大写，格式化为 `XXXX-XXXX-XXXX`。
- 不影响指纹的字段：`name`、`exportedAt`、`app.version`、UI 偏好、临时生成参数、例外里的 `appVersion`。
- 正式向量：PF-001 `F5C5-70C8-9E20`、PF-002 `AED7-F2B6-5D7D`、PF-003 `3B47-B04D-4BDA`、PF-004 `8930-40B6-30F2`、PF-005 `1391-8D20-D167`（见 5.6）。
- 权威表述为 `docs/PROTOCOL.md` §11.1 与 `v1/src/crypto/protocol.mjs` 的实现（SHA-256 + 二进制 LP 编码）；早期草案中曾出现 HKDF 的写法，属历史笔误，现行文档与实现均已不含该算法。

### 4.7 限额一览

| 对象 | 上限 | 说明 |
| --- | --- | --- |
| 全局配置导入 | 16 KiB（UTF-8 字节） | 超出拒绝 |
| 例外元数据导入 | 8 KiB | 超出拒绝 |
| 主密码 | 16384 UTF-16 码元且 4096 UTF-8 字节 | 两个条件同时满足 |
| Site ID / 账号 | 各 4096 码元且 1024 UTF-8 字节 | 域名字段另有 16384 码元输入上限 |
| 密码长度 | 1–128 | 且必须 ≥ 必含掩码的位数 |
| 字符集 | 2–94 个互异字符 | 全部落在 ASCII 0x21–0x7E |
| revision | uint32 | 0–4294967295 |

## 5. 密码生成协议摘要（冻结）

> 本节只是可读摘要。任何参数、字段顺序、错误码的最终解释权在 `docs/PROTOCOL.md`；实现以 `v1/src/crypto/protocol.mjs` 与 `validation/stage1/reference/onepass_ref.py` 为准。

### 5.1 冻结参数

| 项 | 值 |
| --- | --- |
| 协议标识 | `onepass-modern-v1` |
| KDF | Argon2id，Argon2 版本 0x13（v1.3），RFC 9106 |
| 内存 `m_kib` | 65536（64 MiB） |
| 迭代 `t` | 3 |
| 并行度 `p` | 1 |
| 输出长度 | 32 字节 |
| 盐 | Profile Salt 原始 16 字节 |
| 密码输入 | `UTF8(NFC(masterPassword))` 的原始字节 |
| 密码流 | 单层 HMAC-SHA256 计数器模式 |
| 标签 | `onepass-modern-v1/password-stream`（标签文本 33 字节） |
| 流长度 | `L_bits = 8388608`（1 MiB） |
| 块大小 | 32 字节（HMAC-SHA256 输出），计数器从 1 起 |
| 采样 | 确定性拒绝采样（字节取模 + 整串掩码筛选） |
| 尝试预算 | 4096 次 |
| 消费预算 | 1048576 字节 |
| revision | uint32 |
| length | 1–128 |
| charset | 2–94 个互异的可打印非空格 ASCII 字符，有序且顺序影响输出 |
| requiredMask | 0–15，bit0 小写 / bit1 大写 / bit2 数字 / bit3 其他可打印 |
| 域名规则 | `modern-domain-v1`（tldts 7.6.7 + PSL 快照 2026-05-24） |

### 5.2 规范化与 Context 构造

规范化顺序固定：类型检查 → 空值检查 → 原始 UTF-16 码元上限 → 拒绝孤立代理项 → NFC 归一化 → UTF-8 字节上限。注意这是**NFC 而非 trim**：前导/尾随空格属于输入的一部分，V1 不会替用户裁掉。

Context 的字节序（`buildContext`）：

```
LP(UTF8(NFC(siteId))) || LP(UTF8(NFC(accountId))) || U32BE(revision)
  || U32BE(length) || LP(UTF8(charset)) || BYTE(requiredMask)
```

`LP` 为"4 字节大端长度 + 载荷"，空串为 4 个零字节。字符集顺序是这个串的一部分，因此"重排字符集"会改变所有输出。

### 5.3 KDF 与密码流

- KDF 在 Worker 内执行：输入主密码 UTF-8 字节、16 字节 Salt、固定 m/t/p，输出 32 字节密钥 K；K 不离开 Worker、不缓存、不写任何存储。
- 密码流：`K_i = HMAC-SHA256(K, U32BE(i) || Label(33B) || 0x00 || Context || U32BE(8388608))`，i 从 1 递增；字段顺序固定为"计数器 → 标签 → 分隔符 → Context → 流长度"，最后对这段输入做一次 32 字节块的 HMAC。按需生成密钥流前缀，不预生成全部。
- 采样：对字符集大小 n，令 `limit = floor(256 / n) * n`，字节值 `< limit` 时取 `charset[byte % n]`，否则丢弃该字节；候选凑满 `length` 后检查 `requiredMask`，不满足则**整串丢弃**并从同一字节流继续，`attempts += 1`。
- 失败语义：`attempts >= 4096` → `POLICY_EXHAUSTED(reason="attempt_limit")`；累计消费 `>= 1048576` 字节 → `POLICY_EXHAUSTED(reason="byte_limit")`。绝不降级（例如"截断到能生成的长度"）、绝不改用非拒绝采样。
- 运行期不生成、不记录、不外传中间密钥或字节流；仅在测试向量里保留"消费字节流的 SHA-256"作为复核锚点。

### 5.4 错误模型

统一错误对象 `{ code, message, field?, reason?, detail? }`：

| code | 触发 |
| --- | --- |
| `INVALID_INPUT` | 类型/长度/编码/缺失字段等输入问题，含导入超限、未知 schema/version |
| `INVALID_POLICY` | 字符集、掩码、长度组合不可满足 |
| `POLICY_EXHAUSTED` | 达到尝试或字节预算 |
| `KDF_FAILED` | KDF 计算失败 |
| `UNSUPPORTED_PROTOCOL` | 协议/域名规则/schema 不被本实现接受 |
| `INVALID_METADATA` | 未知字段、字段结构非法 |
| `CANCELLED` / `SUPERSEDED` / `INVALIDATED` / `PAGEHIDE` / `UNMOUNT` / `WORKER_DISPOSED` | 客户端侧生命周期终止原因，不是协议错误码 |

所有输入与策略校验必须在 KDF 之前完成：错误的主密码不会因为格式问题而"提前失败"，也不会通过错误码泄露任何关于主密码的信息（错误信息只描述公开参数问题）。

### 5.5 向量与冻结证据

| 资产 | 数量 | 文件 SHA-256 |
| --- | --- | --- |
| 黄金向量（25 密码 + 5 指纹） | 30 | `f299af8d…2911a78` |
| 错误向量 | 28 | `16051e52…29ce51f1` |
| KDF 交叉验证 | 8 | `a67414db…93e105a52` |
| 域名用例 | 55 | `d4463732…5bece3` |

`v1/scripts/verify-vectors.mjs` 在运行前先校验向量文件哈希（防止静默替换），再逐条比对密码、`masterPasswordUtf8Hex`、`streamConsumedSha256` 与产品路径结果；`v1/scripts/check-fingerprints.mjs` 校验 5 条指纹向量。黄金向量文件的 `status` 必须为 `FROZEN`，`check-integrity` 门禁会把这一点作为断言。

字符集与预设的实测对照（`PRESET_DEFS`）：`common72`（62 个字母数字 + `!@#$%^&*_-`，掩码 15）、`alnum62`（掩码 7）、`digits10`（掩码 4）、`ascii94`（0x21–0x7E 全部，掩码 15）。预设不是"另一套算法"，只是字符集与掩码的固定组合；自定义字符集只要满足协议约束，与预设等价。

## 6. 有效参数契约与规则

### 6.1 两个参数来源

生成时的"有效参数"只有两个来源，二者互斥且有明确优先级：

| 参数 | 默认模式（source = `default`） | 例外模式（source = `exception`） |
| --- | --- | --- |
| Profile Salt | 全局 Profile 的 `saltB64` | 例外 JSON 的 `profileSalt` |
| Site ID | 由域名输入归一化得到，或手动填写 | 例外 JSON 的 `siteId`，**不再做域名解析** |
| 账号 `accountId` | 表单（默认空串） | 例外 JSON 的 `accountId`（必须显式存在） |
| 轮换 `revision` | 表单（默认 0） | 例外 JSON 的 `revision` |
| `length` / `charset` / `requiredMask` | 表单（初值取自全局 `defaults`） | 例外 JSON 的同名字段 |
| `protocol` | 固定 `onepass-modern-v1` | 固定，不可覆盖 |
| `domainRule` | 固定 `modern-domain-v1` | 固定，不可覆盖 |
| KDF 参数 | 固定 65536/3/1/32 | 固定；例外里的可选 `kdf` 若出现必须相等 |

要点：

- 例外**只覆盖上表列出的项**。它不能改协议、不能改 KDF 参数、不能引入第二个 Salt 之类的新概念；这是"自包含"的含义——拿着这份 JSON 就能复现，不依赖全局配置的当前状态。
- 生成结果记录（`GeneratedRecord`）保存完整参数快照：`password`、`attempts`、`bytesConsumed`、`elapsedMs`、`protocol`、`domainRule`、`saltB64`、`siteId`、`accountId`、`revision`、`length`、`charset`、`requiredMask`、`source`、`generatedAt`。界面据此显示"这次结果究竟用了哪套参数"，而不是让用户凭记忆推断。
- 结果的 `source` 会显示在结果区；例外结果在退出例外模式后立即失效，避免"看起来是默认参数、实际是例外 Salt"的错配。

### 6.2 输入与选择器

- **站点输入双模式**：自动模式接受 URL 或域名（交给 `suggest()` 归一化并给出注册域建议），手动模式直接填写 Site ID。切换模式会清空另一侧的输入，并复位"站点确认"状态。
- **站点确认**：归一化结果带 `needsConfirmation` 时（IP 字面量、未知/私有后缀回退为完整主机名），必须由用户显式确认才能生成；这个确认不是装饰性提示，而是 fail-closed 设计的一部分。
- **账号与轮换**：折叠区内编辑，`revision` 支持 0–4294967295 的整数输入与 ±1 调节。
- **密码规则**：折叠区内的统一规则编辑器（6.5）。
- **主密码显隐**：输入框可切换明文/密文，切换不影响任何校验与生命周期。
- **例外入口**：粘贴 JSON 后解析并生成；解析成功会展示与当前配置的差异（尤其 Salt 与规则），解析失败则**退出例外模式**并报错（避免面板还开着、实际已回退到默认 Salt/Site 的不一致状态）。

### 6.3 生成的前置条件

只有以下条件全部满足才允许发起派生（`canGenerate`）：没有待处理的迁移选择、存在可用的全局配置或有效例外、Salt 是严格的 16 字节 base64url、Site ID 非空、无需站点确认、密码规则无校验错误。此外界面层要求主密码非空且至少 8 个字符（"主密码过短：请至少输入 8 个字符"）。

注意"至少 8 字符"是**产品侧提醒**，不是协议约束——协议只规定了 UTF-16/UTF-8 上限。真正的强度来自 KDF 成本与主密码本身，系统无法也不应替用户判断"够不够强"。

### 6.4 参数与上下文变化时的失效规则

| 变化 | 行为 |
| --- | --- |
| Salt / Site ID / 账号 / 轮换 / 长度 / 字符集 / 掩码任一变化 | 终止在途 Worker、清除旧结果、停止计时、隐藏明文；**保留已输入的主密码**（用户通常只是微调参数） |
| 主密码输入变化 | 同上（旧结果已与当前输入不匹配） |
| 站点标识从 A 变成 B，且用户自定义过账号/轮换/规则 | 恢复默认的账号、轮换与密码规则，并提示"站点标识已变化，已恢复默认账号、轮换编号与密码规则。"（同一站点内改 URL 路径不触发） |
| 切换到另一份全局配置（`profile.id` 变化） | 重置整个表单、清空主密码、失效结果，提示"已切换到新的全局配置" |
| 在其他标签页修改了全局配置 | 当前页重挂载生成视图、结果清除、要求重新输入主密码（见第 10 章） |
| 进入设置页 | 清空当前结果（不保留后台明文） |
| 结果到期 / 手动清除 / 取消生成 | 终止 Worker、清空结果、停止计时 |
| 页面隐藏、从往返缓存恢复、卸载 | 见第 7 章 |

"密码规则是本次生成的临时覆盖"这一点在界面摘要中始终可见（带"已调整"标记），不会被静默继承为默认值，也不会在切站后悄悄沿用。

### 6.5 密码规则编辑器的语义与无损性

底层只有三个协议参数（长度、有序字符集、必含掩码），但直接编辑"94 个字符的字符串"对用户不友好。编辑器（`components/PolicyEditor.vue` + `lib/policy.mjs`）的做法是：

- **四类三状态**：小写、大写、数字、其他可打印符号，每类可选"禁止 / 允许 / 必含"。
  - 设为"禁止"：从字符集中**删除**该类字符，并清掉掩码对应位。
  - 设为"允许"：掩码位清零；若字符集缺少该类字符，则按固定类别表把该类字符补到**末尾**（不改变已有字符的相对顺序）。
  - 设为"必含"：置掩码位；同样只在缺失时补齐，不改动已有顺序。
- **预设**：`common72` / `alnum62` / `digits10` / `ascii94` 一键填充字符集与掩码。只有当字符集与掩码**同时**与某预设相等时才显示该预设为选中，否则显示"自定义字符"。
- **精确字符集**：折叠区内的文本域直接显示与编辑有序字符集，顺序原样保留，**不自动排序、不自动去重**；说明文字明确"协议要求 2–94 个互异的可打印非空格 ASCII 字符"。
- **无损性**：编辑器不对用户输入做任何"贴心修正"。重复字符、非法字符、非法掩码、长度与必含位冲突都会以中文错误逐条列出（例如"字符集含重复字符……顺序必须保留，不能自动去重"），由用户自己改；不会静默去重、静默排序、静默截断。这是密码可复现性的前提：任何静默修改都会让"看起来一样的规则"产出不同密码。
- **默认值**：新配置的默认规则为 16 位 / `common72` / 掩码 15（四类必含），与协议示例一致。

### 6.6 全局默认 vs 临时覆盖

设置页修改的是**全局默认规则**，会影响所有"未单独调整"的生成；修改前自动备份旧配置，修改后提示"此后按新规则生成；之前用旧默认规则得到的网站密码，需要导入上方自动备份（或旧参数）才能复现"。生成页对规则的调整只是**本次生成的临时覆盖**，"恢复默认规则"按钮只把表单拉回全局默认，不写回存储。

这条边界必须在文档与界面里都保持一致：**只有设置页会改变长期输出，生成页的任何调整都不改变默认值**。

## 7. 秘密生命周期与状态机

### 7.1 秘密清单与存放位置

| 数据 | 性质 | 存放位置 | 生命周期 |
| --- | --- | --- | --- |
| 主密码 | 机密 | 生成页内存中的响应式字段 | 生成结束、取消、切换配置、pagehide、从往返缓存恢复、组件卸载时清空 |
| 派生密钥 K（32 字节） | 机密 | 仅在 Worker 调用栈内 | 随 Worker 终止消失；不返回主线程、不缓存、不写存储 |
| 最终密码 | 机密 | 内存中的 `state.generated` | 默认遮蔽；120 秒绝对截止；任何失效事件立即清除 |
| Profile Salt | 公开 | `onepass.v1.store` / 导出 JSON | 长期保存；它是派生输入但不是秘密 |
| 例外元数据 | 公开 | 用户自行保存的 JSON（可复制到外部密码管理器） | 由用户负责；丢失后需凭完整输入重建 |
| 派生统计（attempts / bytesConsumed / elapsedMs） | 非敏感 | 内存 | 随结果清除 |

明确不进入的位置：localStorage / IndexedDB / CacheStorage、URL 与 `history`、日志与 `console`、错误消息、Profile 指纹、导出文件、Service Worker 缓存。测试可执行文件中的调试接口（仅 `VITE_E2E=1` 构建存在）也只暴露派生状态与存储状态，不含主密码与结果。

### 7.2 状态机

```
                 ┌──────────── 参数/主密码变化：清结果、保留主密码 ────────────┐
                 ▼                                                              │
idle ──输入完整──► ready ──点击生成──► deriving ──成功──► result(masked)
                                          │                    │  ▲
                                          │ 失败               │  │ 显示（先复核是否过期）
                                          ▼                    ▼  │
                                        error            revealed ┘
                                          │                    │
                                          └── 取消/参数变化 ────┤
                                                               ▼
                    过期(120s) / 手动清除 / 切换配置 / pagehide / 卸载 ──► idle（机密清空）
```

### 7.3 主密码的清空点

主密码的清空是**显式、可枚举**的，不存在"等垃圾回收"的模糊承诺：

1. 生成结束后（无论成功或失败）：`finally` 中 `terminateWorker("SETTLED")` 并清空主密码。
2. 取消生成：终止 Worker、清空主密码与结果，提示已取消。
3. `invalidate()` 路径：切换全局配置（表单重置）、页面离开等，都会清空主密码。
4. `pagehide`：清空主密码并终止 Worker（覆盖关闭标签页、前进后退、移动端切后台等场景）。
5. 从往返缓存恢复（`pageshow` 且 `persisted=true`）：清空主密码与上一个结果，提示"页面从后台恢复；主密码与上一个结果已清除，请重新输入。"。
6. 组件卸载（`onBeforeUnmount`）：递增代际、终止 Worker、停止计时、清空主密码。

保留主密码的唯一常见场景是"只改了参数"（`invalidateResultOnly`）——此时旧的派生结果已失效，但用户不必重新输入主密码。这是有意的可用性取舍，代价是主密码在内存中多存活几秒到几分钟，用户可通过"清除结果"或离开页面随时结束。

### 7.4 结果的生命周期

- **默认遮蔽**：结果显示为与密码等长的 `•`，必须点击"显示"才展开明文。
- **读取前复核**：显示与复制都会先按真实时钟检查结果是否已过期（`ensureResultCurrent`）；过期则先清除，再拒绝操作。
- **120 秒绝对截止**：从结果写入时开始计算绝对截止时刻，倒计时每秒按真实时间重算，不采用"每秒减一"（后台标签页的定时器会被节流）。到点清除并提示"生成结果已按时间自动清除。"。
- **标签页切换不立即清除**：`visibilitychange` 只按真实截止时间补算一次过期检查；简单地切走再切回同一标签页不会立刻丢结果，但若实际已超过 120 秒，回来时会被立即清掉。
- **旧计时器不误伤新结果**：计时器带代际编号，新结果会作废旧计时器。
- **离开即清**：`pagehide` 清主密码并终止 Worker；卸载时同样清理；`pageshow(persisted)` 清结果。
- 结果**不写入**任何持久化位置，刷新页面即丢失。

### 7.5 剪贴板边界

- 复制使用 `navigator.clipboard.writeText`，需要安全上下文；不支持时提示"当前环境不支持剪贴板写入，请手动复制。"，写入失败时显示失败原因。
- 例外参数 JSON 也支持复制，便于粘贴到外部密码管理器的自定义字段（用户名之外的一格）。
- 剪贴板是**应用边界之外**的通道：写入后系统剪贴板由操作系统与其他应用管理，OnePass 不能自动清除、不能感知被谁读取。安全模型的结论是"复制会扩大暴露面，用户应尽快粘贴并覆盖剪贴板"，而不是"已安全擦除"。

### 7.6 生命周期能力的边界

JavaScript 无法保证：

- 物理内存被覆写（GC 与引擎可能留有副本，换页/休眠可能落盘）；
- 浏览器表单自动填充、撤销栈、输入法候选、开发者工具中的残留；
- 系统剪贴板、屏幕录制、远程协助、恶意扩展的读取；
- 已渲染到屏幕上的像素被"收回"。

因此界面不提供"已锁定""内存已擦除""安全等级"这类无法兑现的表述。V1 的承诺只有可验证的部分：不持久化机密、缩短内存与显示窗口、在明确的生命周期事件上清空。

## 8. 域名规则与站点标识

### 8.1 为什么需要规则

Site ID 是派生输入的一部分。如果同一网站在不同设备上得到不同的 Site ID，密码就无法复现。因此规则必须确定、可版本化、失败时保守。V1 的规则标识是 `modern-domain-v1`，实现位于 `v1/src/crypto/domain.mjs`（纯函数，Node 与浏览器通用）+ `v1/src/lib/domain.ts`（UI 适配）。

### 8.2 解析流程（与 `docs/PROTOCOL.md` §10 一致）

1. 类型检查与长度上限（原始输入 ≤16384 UTF-16 码元），空输入拒绝。
2. 只裁剪 ASCII 首尾空白（空格、TAB、LF、FF、CR）；内部空白视为非法（域名不能含空格）。
3. 若以 `<scheme>://` 开头：用 WHATWG `URL` 解析，只接受 `http`/`https`，拒绝带凭据（username/password）的 URL，拒绝空主机名。
4. 裸主机名形态：拒绝空白字符与 `/ ? # @ \ %`、未配对的方括号、方括号外出现的冒号（端口或裸 IPv6 都属歧义输入）。
5. 允许**单个**末尾根标签点并移除；多个末尾点、空标签、单标签超过 63 字节一律拒绝。
6. 借 `URL` 完成小写化与 UTS46/IDNA 处理，取 `hostname`；IPv6 保留方括号形式，IPv4 使用四段十进制点分形式。
7. IP 字面量（IPv4 / IPv6）直接作为 Site ID，但标记 `needsConfirmation=true`，`confirmReason="ip-address"`。
8. `localhost` 直接作为 Site ID，不需确认。
9. 其余主机名交给 `tldts@7.6.7`（`allowPrivateDomains: true`），仅当命中 ICANN 后缀或私有后缀（`isIcann || isPrivate`）时取 eTLD+1 作为 Site ID。
10. 否则（公共后缀本身、未知后缀、内网域名、单标签主机）**回退为完整主机名**，并标记 `needsConfirmation=true`，`confirmReason="unknown-or-private-suffix"`。

### 8.3 fail-closed 的含义

"失败时保守"具体表现为：宁可让用户确认一个完整主机名，也不猜一个可能错误的注册域。错误的注册域比"多一次确认"危险得多——它会让用户在 A 站生成的密码出现在 B 站，或者让同一站点在不同设备上得到不同密码。

因此：

- 需要确认的输入**不能直接生成**，必须勾选确认（见 6.3）。
- 例外 JSON 里的 `siteId` **永不被重新解析**：它按字面作为 Site ID 使用。这样即使用户当年用的是完整主机名或 IP，规则升级也不会改变已保存例外的输出。
- 域名规则本身是版本化常量，见 8.5。

### 8.4 行为边界表

| 输入 | 结果 | 需要确认 |
| --- | --- | --- |
| `https://mail.example.co.uk/inbox?x=1` | `example.co.uk` | 否 |
| `mail.example.co.uk` | `example.co.uk` | 否 |
| `example.co.uk:8443` | 拒绝（裸主机名含冒号 = 歧义） | — |
| `https://example.co.uk:8443/path` | `example.co.uk`（端口与路径不进入 Site ID） | 否 |
| `https://user:pw@example.com` | 拒绝（带凭据） | — |
| `192.168.1.10` / `[2001:db8::1]` | IP 字面量本身 | 是（`ip-address`） |
| `localhost` / `http://localhost:5173` | `localhost` | 否 |
| `例え.テスト` 等 IDN | UTS46/Punycode 后的主机名参与后缀判断 | 视后缀是否命中 |
| `example.invalid`（未知后缀） | 完整主机名 `example.invalid` | 是（`unknown-or-private-suffix`） |
| `intranet` / `host.docker.internal` | 完整主机名 | 是（同上） |
| `co.uk`（公共后缀本身） | 完整主机名 `co.uk` | 是（同上） |
| `example.com.`（单个末尾点） | `example.com` | 否 |
| `example.com..` | 拒绝（多个末尾点） | — |
| 空串 / 全空白 / 超长 | 拒绝 | — |
| `javascript:alert(1)` / `file:///etc/passwd` | 拒绝（非 http/https） | — |

### 8.5 规则冻结与更新政策

- `tldts` 固定为 `7.6.7`，PSL 快照日期 `2026-05-24`；升级依赖会改变注册域判断，属于**协议级变更**。
- 一旦需要改变注册域提取语义，必须引入新的域名规则标识（类似 `modern-domain-v2`），并在文档与 Profile 的 `domainRule` 字段中显式体现；不允许在保持同一标识的情况下静默升级。
- 已保存的例外不受规则变化影响（8.3）。
- 已登记的实现差异（不改变生产行为，仅供审计对照）：
  1. 非规范 IPv4 写法（如 `1.2.3`、`192.168.1.010`）由 WHATWG URL 先行规范化（`1.2.3`→`1.2.0.3`，`192.168.1.010`→`192.168.1.8`），因此 JS 实现会接受并强制确认，而参考实现直接拒绝；
  2. 参考实现与生产实现使用的 PSL 快照日期不同；
  3. 私有后缀标记字段的表达方式不同。
- 覆盖用例：`validation/stage1/reference/vectors/v05_domain.json` 共 55 组，输入清单 `v05_domain_inputs.json` 的哈希固定在 CI（`14400fec…949f40`），防止用例被静默替换。

## 9. 界面与交互

### 9.1 信息架构

V1 是单卡片式浅色界面：顶部品牌与版本徽章（`v1.1.1`）、设置入口；主体按视图切换生成页 / 设置页；底部版本与协议状态；另有全局横幅位（更新可用、配置损坏、存储冲突）与提示位（notice / error / migration）。

视觉与文案遵循"技术信息收敛"原则：原始 Salt、协议标识、KDF 参数、构建号只出现在设置页的"配置详情 / 关于 OnePass"与结果详情中，不铺在首屏。

### 9.2 生成页

主流程：

1. 输入站点（自动识别或手动填写）；需要确认时出现确认勾选与原因说明。
2. 可选：展开账号与轮换、密码规则、例外参数、从文本恢复配置。
3. 输入主密码（可显隐）。
4. 点击生成：按钮进入忙碌态，可取消。
5. 结果显示区：密码（默认遮蔽）、来源（默认/例外）、参数摘要、尝试次数/耗时；"显示/隐藏""复制""清除"；120 秒倒计时提示。
6. 结果失效后回到可生成状态，界面提示原因（按时间清除 / 参数变化 / 已取消 / 已切换配置等）。

失败与异常路径都有明确文案，而不是静默失败：主密码过短、Salt 非法、规则错误、派生失败、剪贴板不可用、需要站点确认、存在待处理的迁移选择。

### 9.3 设置页

分三组 + 危险操作：

- **密码生成环境**：全局配置（名称、Salt、配置指纹、KDF、协议、域名规则）、默认密码规则编辑器、备份与恢复（导出全局配置、导入并替换、自动备份列表与下载）。
- **应用与维护**：历史数据（旧版 V1 实验配置原文、迁移前原始存储备份键、逐条/整体导出、删除）、离线与缓存（列出 OnePass 缓存、按命名空间清理、确认步骤）、关于 OnePass（软件版本 1.1.1、协议、安全参数、域名规则、指纹协议、构建版本、安全边界说明）。
- **危险操作**：移除当前全局配置（保留自动备份）、删除历史数据与迁移前备份（不影响当前配置与自动备份）、彻底清除 V1 数据（配置 + 历史 + 全部备份）。三者的影响范围在界面上逐条写明，并要求二次确认。

### 9.4 折叠与渐进披露

所有"低频但必须保留"的区域都用原生 `<details>/<summary>` 折叠：账户与轮换、密码规则、例外参数、从文本恢复、备份与恢复、历史数据、离线与缓存、关于。这样首屏只保留日常必需的输入，同时不牺牲可发现性——折叠标题始终带一句摘要（例如"导出 / 导入全局配置"、"离线支持已就绪"）。

### 9.5 可访问性与响应式

- 交互元素使用原生 `button` / `input` / `textarea` / `details`，避免自造控件的键盘陷阱；三状态按钮组带 `role="group"` + `aria-label`，每个按钮用 `aria-pressed` 反映当前状态。
- 折叠标题点击区高度不小于 40px（`min-h-10`），便于触屏与触控板操作。
- 布局以 `flex-wrap` 与流式宽度适配窄屏；长字符串（Salt、JSON、构建号）使用等宽字体与断行。
- 已验证的范围：无头 Chrome 下的 6 项生产界面截图检查（`test:prod-screens` 6/6）与 104 项端到端用例；**未验证**真实屏幕阅读器、真实移动端手势与 Safari/Firefox 的表现（见第 13 章）。

### 9.6 界面状态的诚实性

- 损坏态：明确"已停止写入"，只给"下载原始存储"与"重置"两条路，不显示可能误导的"已自动修复"。
- 冲突态：提示"检测到其他页面修改了全局配置"，并说明本页没有写入。
- 无配置态：区分"没有配置"与"配置损坏"，前者引导新建，后者引导恢复。
- 任何"成功"提示都以实际校验为前提（例如清除数据后会回读确认存储键为空，才显示成功）。

## 10. 并发、事务与配置恢复

### 10.1 并发模型与问题

V1 的持久化只有一处：`localStorage` 的 `onepass.v1.store`。它没有原生的多标签页事务或乐观锁，因此会出现两类典型竞态：

1. 两个标签页都打开设置页，各自基于旧配置修改并保存 → 后写者静默覆盖先写者；
2. 一个标签页正在编辑（或正在导入），另一标签页已修改了配置 → 当前页的"旧草稿"被误当成基于最新配置提交。

V1 用三层机制处理：**写前备份 + Expected Revision Token + Web Locks**。

### 10.2 Expected Revision Token（FCL-01）

- 令牌（`storeToken(store)`）是存储内容中"会互相覆盖的字段"的稳定序列化：Profile 的派生签名（salt/规则等）、`legacy` 条目（含原始 `raw`）、`migration` 状态。展示性字段（如导出时间、名称之外不影响覆盖的元数据）不参与，避免"改了显示信息"被误判成配置变更。
- 令牌必须在**用户开始编辑或点击操作的同步阶段**捕获（`captureStoreToken()`），之后即使 `storage` 事件刷新了内存中的配置，也**不自动更新**这个值 —— 否则旧草稿会被误认为基于最新配置。
- 写入口在锁内**重新读取**最新存储，比较 `storeToken(fresh) !== expected` 时抛出冲突错误（"全局配置已在其他页面变更；为防止覆盖，本页没有写入。请刷新页面后重试。"），不写入任何内容。
- 冲突后界面只做提示，不自动合并、不自动覆盖；用户点"重新加载"后重新拉取配置。
- 两条**以原始文本为基线**的特殊路径：损坏态修复导入与"彻底清除"——此时存储可能已无法解析，因此比较 `rawStoreText()` 而不是令牌；原文变化同样判为冲突并中止。普通导入先做纯解析校验（失败不触碰存储），再进锁内按令牌比较并备份旧配置。

### 10.3 Web Locks 与降级

- 写入临界区使用 `navigator.locks.request("onepass.v1.store", { mode: "exclusive" }, …)` 命名锁，保证同一源下同一标签页/跨标签页的写事务串行。
- **无 Web Locks 时的降级**：三个破坏性操作——移除当前全局配置、删除历史数据、彻底清除 V1 数据——在 `navigator.locks` 不可用时**直接禁用**并提示先导出配置（"当前浏览器不支持跨标签页互斥，已禁用……；请先导出配置……"）。原因是不在"既不原子又检测不到冲突"的环境里做不可逆写入。首次创建配置（`setProfile`）只允许在尚无配置时写入，导入与保存默认规则则依赖令牌比较——它们不冒充强并发保证。

### 10.4 写后回读与回滚

- `saveStore()` 写入后立即 `localStorage.getItem(STORE_KEY)` 回读并与写入文本逐字节比较；不一致（配额不足、隐私模式静默丢弃）时报 `STORAGE_FAILED`（"写入本地存储失败：…"），调用方必须看到失败。
- 备份同样回读确认：`backupProfileDocument` 失败报 `BACKUP_FAILED`（"旧配置备份失败，已中止修改：…"），`backupRawText` 失败报 "损坏原文备份失败，已中止覆盖：…"。
- 顺序固定为 **先备份、后写主键**；任一步失败都中止整次修改。`saveDefaults` 在写主键失败时回滚内存中的 Profile，不留下"界面显示已改、存储仍是旧值"的错位。

### 10.5 备份策略

- 触发点：导入替换配置、修改默认规则、迁移/修复旧配置、重建（从旧导出恢复）等会改变长期输出的操作。
- 键名：`onepass.v1.store.backup.profile-*`（全局配置备份）、`onepass.v1.store.backup.raw-*`（原始文本备份）；后者用于迁移与损坏恢复，含时间戳与短随机后缀。
- **按派生内容去重**：同一派生环境（salt + 规则）的备份只保留一份，仅改显示名不会累积备份。
- **不自动删除**：备份一直保留，直到用户执行"彻底清除 V1 数据"或逐项清理（`removeLegacyBackups` 只清历史相关备份）。
- 界面只显示备份键后缀，可逐个下载，下载文件名为 `onepass-global-backup-<后缀>.json`。

### 10.6 `storage` 事件：只提示，不改写

- 其他标签页写入存储时，本页收到 `storage` 事件：只关心 `onepass.v1.store`（或 `key === null` 的清空事件），其他键忽略。
- 处理逻辑：先捕获当前令牌与 Profile 身份（`id:fingerprint`），重新加载存储；若令牌变化则置 `storeConflict=true`（仅提示），若 Profile 身份变化则递增 `reloadToken` 重挂载生成视图、清除结果、提示"检测到其他页面修改了全局配置，已重新加载；请重新输入主密码。"。
- 本页**不会**因为收到事件就自动保存、自动合并或自动清除用户正在编辑的草稿。

### 10.7 恢复路径

| 场景 | 恢复方式 | 校验与保护 |
| --- | --- | --- |
| 有导出文件（`onepass.v1.global`） | 设置页"导入并替换全局配置"，或生成页"从文本恢复" | 16 KiB 上限、白名单字段、协议/域名规则校验、重算指纹；替换前自动备份旧配置 |
| 有自动备份 | 在"备份与恢复"下载后按上一条导入 | 备份写入时已回读校验 |
| 存储损坏 | 界面进入损坏态，先"下载原始存储"，再"重置" | 损坏原文不覆盖；重置需确认 |
| 有旧版导出（`onepass.v1.export`） | 直接导入，站点级字段被丢弃并列出（`droppedSiteFields`） | 同上 |
| 有旧 V1 存储（v1/v2） | 自动迁移，先备份原文；多条可用时由用户选择 | 备份失败则迁移中止 |
| 有例外 JSON | 生成页"例外参数"粘贴解析 | 自包含参数；Salt 差异显式展示与确认 |
| 需要清空 | 彻底清除 V1 数据（配置 + 历史 + 全部备份）或移除配置（保留备份） | 锁内比对令牌；删除后回读确认存储键为空，否则报错且不显示成功 |

### 10.8 派生侧的并发

- 派生请求单飞：新请求会先终止旧 Worker，迟到消息按 `generation`/`requestEpoch` 丢弃，不会把旧参数的结果写进当前结果区。
- 每次生命周期终止都会 `terminate()` Worker，不存在两个 Worker 并行派生同一结果的情况。
- 双标签页同时派生的实测结果：一个成功、另一个明确失败（第 13 章），失败方有可见错误，不会显示错误结果。

## 11. 安全模型摘要

> 完整威胁模型见 `docs/SECURITY_MODEL_V1.md`。本节只列结论，并明确"承诺了什么"与"不承诺什么"。

### 11.1 资产与信任边界

- **机密**：主密码、派生密钥、最终密码。**公开**：Profile Salt、规则、指纹、例外元数据、构建产物。
- 信任的根是"浏览器的同源策略与运行环境未被攻破"。V1 不引入服务端，因此没有服务器信任问题，但也因此**没有任何服务端侧的安全控制**（无频率限制、无找回、无审计日志）。

### 11.2 威胁与应对

| 威胁 | 说明与应对 | 是否完全防御 |
| --- | --- | --- |
| 设备/浏览器被控（键盘记录、恶意扩展、DevTools） | 页面内无法防御；只能通过不持久化机密、缩短生命周期减少残留 | **否** |
| XSS / 同源恶意脚本 | Meta CSP 限制资源来源（`default-src 'none'`，`script-src 'self' 'wasm-unsafe-eval'` 等）+ 无内联脚本；但 CSP 有解析前的宽松期，且不能设 `frame-ancestors` | **部分** |
| 恶意扩展 | 能读 DOM 与存储，应用层无法阻止 | **否** |
| 剪贴板 | 复制后由系统与其他应用管理，OnePass 不能清除或感知读取 | **否** |
| 共享电脑/未关闭页面 | 主密码与结果留在内存、结果最多显示 120 秒；但页面未关闭时 DevTools 可见 | **部分** |
| 密码泄露后果 | 攻击者可离线猜测主密码（已知参数下），Argon2id 提高每次成本，但若主密码弱/复用仍可能被攻破 | **否（算法不能补救弱口令）** |
| 错误主密码 | 系统不保存校验信息，错误主密码只会得到另一个"合法"密码，没有错误提示 | 设计使然，**无法检测** |
| 钓鱼 / 域名误判 | 显示归一化后的 Hostname 与实际 Site ID；IP 与未知后缀强制确认；不自动访问目标站点、不自动填充 | **部分**（依赖用户核对） |
| 同源 V0 与 V1 混部 | 共用 localStorage/Cache/SW，命名空间约定隔离，不是强隔离；真正隔离需独立 Origin | **否（已知限制）** |
| 静态托管缺少安全响应头 | 只能提供 Meta CSP；无法表达 `frame-ancestors`、`report-uri` 等 | **已知局限** |
| 供应链 | 依赖锁定版本 + `npm ci` + 构建产物哈希固定 + 发行包 SHA256SUMS | **部分**（校验和证明完整性，不证明来源；无签名） |

### 11.3 不做虚假承诺

- 不说"已锁定""已加密存储""安全等级"——主密码不存储，因此没有"解锁"概念；配置是公开的，不加密保存。
- 不说"错误主密码会被拒绝"——无法验证，也不会尝试验证。
- 不说"内存已安全擦除"——只能保证清空引用、终止 Worker，不能保证物理内存覆写。
- 不说"离线包绝对可信"——SHA-256 清单只证明"与生成时一致"，来源仍需用户自己确认（从可信渠道获取）。
- 不说"同源部署等于隔离"——v0/v1 同源是部署便利，不是安全边界。

### 11.4 可恢复与不可恢复

**可恢复**：有全局配置导出（含 Salt 与默认规则）+ 主密码 + 站点/账号/轮换/规则，即可在任何设备复现；例外有 JSON 即可复现；离线包 + 校验和可在站点不可达时复现；旧版导出可恢复为全局配置（丢弃站点级字段）。

**不可恢复**：丢失全局配置且没有备份；忘记主密码；忘记站点标识/账号/轮换编号/字符集或掩码中的任何一项；丢失例外 JSON（且无其他记录）；规则被修改后未保留旧参数（旧密码无法复现）。这些情况下没有"客服重置"或"恢复码"。

## 12. 构建、发布与版本

### 12.1 构建

```powershell
# 依赖（三处）
npm ci
npm ci --prefix v1
npm ci --prefix v0
# 构建（根入口 + v1 + v0 → dist/）
npm run build
# 本地预览
npm run serve        # http://127.0.0.1:48100
```

- `scripts/build.mjs` 生成构建号（base36 时间戳，`ONEPASS_BUILD_ID` / `ONEPASS_V1_BUILD_ID` 可覆盖）、调用 v1 Vite 构建（注入 `ONEPASS_V1_BUILD_ID`）、调用 v0 gulp 构建（node@10）、复制并注入根入口、断言无 `dist/sw.js`、写 `build-meta.json`。
- 构建环境（冻结实测）：Windows 10、Node v26.15.0、Chrome 159、无头 Puppeteer；**生产构建不启用 `VITE_E2E`**，调试钩子（`window.__onepassV1Debug`）不得出现在生产产物中（门禁会检查）。
- 产物文件数：53（根 6 / v1 15 / v0 32）；总大小 1089.6 KiB。
- `docs/CI.md` 记录了全部固定哈希（WASM、向量文件、域名输入清单等）；任何协议级或依赖级变更必须同步更新并走完门禁，不能只改一处。

### 12.2 CSP 与静态托管

V1 在 `v1/index.html` 提供 Meta CSP（静态托管无法设置响应头，这是唯一可用的纵深防御）：

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self';
manifest-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'
```

边界（已在 `docs/DEPLOY_STRUCTURE.md` 与安全模型中记录）：Meta CSP 只能约束本文件加载之后的资源；不能设置 `frame-ancestors` 与 `report-uri`；Worker 与 WebAssembly 的加载策略由各脚本自身的响应决定，不能仅凭该标签推断。`scripts/serve-dist.mjs` 默认**不注入** CSP/COOP/COEP/CORP 等响应头，`--isolation` 仅用于实验。

部署形态：CI 生成完整 `dist/`（`index.html` 在根，`v0/`、`v1/` 为其子目录）并上传为带 run/attempt 的唯一 artifact；正式标签触发的独立 `Deploy` 工作流按 artifact ID 下载同一份产物，校验后用 GitHub Pages 原生 Actions 部署（`github-pages` environment）。目录名即路径契约，不可改名；历史 `gh-pages` 分支仅作保留，`v0/gh-pages-deploy.sh` 已废弃（它会覆盖根目录历史文件），不得再用于正式发布。根资源带 `?v=<buildId>` 作为缓存破坏参数。详细操作见 `docs/RELEASE.md` §9。

### 12.3 版本口径

| 对象 | 版本/标识 | 说明 |
| --- | --- | --- |
| 协议 | `onepass-modern-v1` | 与实现版本解耦；协议变更需新标识 |
| V1 实现（`v1/package.json`、界面） | `1.1.1` | `APP_VERSION`，界面徽章与页脚一致 |
| Legacy V0（`v0/package.json`） | `0.5.2` | 仅维护；历史发行目录名中的 `0.5.1` 指打包时的 V0 版本 |
| 根站点编排包（`onepass-site`） | `2.0.0` | 只是仓库编排包，不参与发行版本号 |
| 构建号（Build ID） | `mxnfby3e`（历史发行包）；当前以 `dist/build-meta.json` 为准 | v1 缓存名 `onepass-v1-<v1BuildId>` 由 v1 构建号决定（`build-meta.json` 同时记录 `buildId` 与 `v1BuildId`） |
| Git Tag | 历史 `v1.0.0`、`v0.5.1`、`v0.5.2`；发布标签 `[v]MAJOR.MINOR.PATCH` | `v1.0.0` → 发行快照 `5ef85f3`；`v0.5.1` → Legacy 源码冻结提交 `5122607`（`v0/` 树与 `5ef85f3` 一致）；`v0.5.2` → V0 历史配置恢复修复发布；既有标签不得移动。Deploy 接受 `v` 前缀或无前缀的实际标签，但实际标签名必须与 CI `head_branch`、Git tag 一致，版本比较与 `build-meta.version` 使用去掉 `v` 的版本号；`v1.0.0` 的 CI run `49465061085` 失败且无 artifact，不能部署当前站点。新的发布标签由维护者在包含新 CI/Deploy 契约的提交上创建 |
| 域名规则 | `modern-domain-v1` | 见第 8 章 |
| 指纹协议 | `onepass-modern-v1` | 与派生协议标识统一（正式采用） |

### 12.4 发行包与离线恢复

`release/onepass-0.5.1-mxnfby3e/` 是历史发行目录（V0 `0.5.1`；当前 V0 `0.5.2` 需重新打包）：

```
release/onepass-0.5.1-mxnfby3e/
├─ site/           53 个文件（与 dist/ 一致，可直接静态托管）
├─ offline-v1/     15 个文件（V1 静态快照，用于离线恢复）
├─ offline-v0/     32 个文件（Legacy 静态快照）
├─ prebuilt-v0/    33 个文件（v0 预构建 + V0_PREBUILT.json）
├─ RECOVERY.md     部署与恢复说明
├─ version.json    构建/打包元数据
└─ SHA256SUMS.txt  134 条校验和（覆盖 RECOVERY.md、site/、offline-v1/、offline-v0/、prebuilt-v0/；不含 version.json 与清单自身）
```

发行目录合计 136 个文件。`version.json` 记录 `gitCommit=f6ba2f69bae4b371ae776c04248d445970ec90c4`（冻结提交 `2f17564` 的改写前哈希）与 `gitDirty=true`：构建/打包发生在 logo 与 favicon 资源已进入工作树但尚未提交时（这些改动随后提交为 `db4f61f`）。复现时以 `db4f61f`（或其后直至 `5ef85f3` 的源码）为准；`buildId` 默认按构建时间生成（`ONEPASS_BUILD_ID` 可显式覆盖），因此构建号不可仅由源码重复，资源内容哈希可在相同 Node 版本与相同源码下复现。

归档：`onepass-0.5.1-mxnfby3e.zip`（1484.4 KiB，SHA-256 `57d8aac2…95cae10`）与 `onepass-0.5.1-mxnfby3e.tar.gz`（1418.6 KiB，SHA-256 `5f44f9ff…e16ef54`）。完整哈希与 `dist/index.html`、`dist/build-meta.json` 的哈希记录在 `docs/RELEASE.md`。

离线恢复（在站内不可达或用户希望不依赖线上站点时）：

1. 解压归档，按 `SHA256SUMS.txt` 校验文件完整性；
2. 将 `offline-v1/` 放到本地静态服务器的子路径（例如 `<BASE>/v1/`）并用浏览器经 HTTP 打开；不要直接 `file://` 双击 `index.html`（模块脚本与 Service Worker 需要 HTTP 环境）；
3. 用此前导出的全局配置（`onepass.v1.global`）或备份 JSON 导入，必要时粘贴例外 JSON；
4. 输入主密码按原参数生成密码。

### 12.5 发布状态与回滚

- **已确认**：本地提交已完成，历史发行包与校验和已生成，`final-gate` 13/13 绑定构建 `mxnfby3e`；标签 `v1.0.0` 指向发行快照 `5ef85f3`，`v0.5.1` 指向 Legacy 源码冻结提交 `5122607`；本次 V0 修复发布使用 `v0.5.2` 标签。Deploy 接受 `[v]MAJOR.MINOR.PATCH` 实际标签，但实际标签名必须与 CI `head_branch`、Git tag 一致，版本比较与 `build-meta.version` 使用去掉 `v` 的版本号。`v1.0.0` 的 CI run `49465061085` 失败且无 artifact，且早于新契约，不能部署当前站点；既有标签不得移动或删除。V0 `0.5.2` 源码包含历史配置恢复修复，既有 `mxnfby3e` 发行包不含该修复。
- **未确认 / 待维护者**：线上当前仍由历史 `gh-pages` 站点提供（2026-12-15 只读核实根入口为旧 V0 站点，`/v1/` 与 `/build-meta.json` 为 404）；新的 GitHub Actions 部署与线上验收**尚未执行**。在看到新版本根入口、`/v1/`、`/v0/` 实际可达并完成线上冒烟之前，不得宣称新版本已上线；线上验收结果待维护者首次发布后回填到 `docs/RELEASE.md`。
- 回滚点：当前发行快照 `5ef85f3`（标签 `v1.0.0`）；V1 1.0.0 是首个正式发行版，没有更早的 V1 生产版本可回退；`gh-pages` 旧提交为 `174382cc125d6df6f8dce316ee99f763dac5bb89`。`e86e213` 只作为研发证据归档，不是生产回滚点。
- 回滚注意：若回滚到冻结前代码（`e86e213`），界面会显示旧的“草案”指纹（派生密码不变），且缺少冻结后的文档；正式指纹生效后再回滚到旧代码同样会造成指纹显示变化。不得静默回滚，应以 `git revert` 或新提交方式留痕，并同步文档。

## 13. 验证结论与未验证项

> 以下均为实测事实。发行构建 `mxnfby3e` 的门禁与包内验证记录归档在提交 `db4f61f`（`reports/Stage5_FinalClosure/gate-results.json` 及 `_raw/`）；2026-12-15 的过期测试补充复核记录保存在本地 `reports/Stage5_FinalClosure/_raw/expiry_mxnfby3e.json`（不入库）；Stage 1–5 研发阶段证据归档在 `e86e213`。`reports/` 不再纳入版本库（本地测试可能重新生成该 gitignored 目录）。数字口径以 `docs/CI.md` 与 `docs/RELEASE.md` 为准。

### 13.1 已验证（发行构建 `mxnfby3e`）

| 项目 | 结果 | 命令/说明 |
| --- | --- | --- |
| TypeScript 类型检查 | 通过 | `vue-tsc --noEmit`（构建前置） |
| 单元测试 | 63/63 | `npm --prefix v1 run test:unit`（stage4 核心 25 + 派生门 11 + 例外元数据 9 + 存储事务 18） |
| 黄金向量（密码） | 25/25 | `v1/scripts/verify-vectors.mjs`；候选 B 路径 21/21 |
| 指纹向量 | 5/5 | `v1/scripts/check-fingerprints.mjs`；含 PF-001 `F5C5-70C8-9E20` |
| 协议完整性门禁 | 24/24 | `npm run ci:integrity`：断言 PROTOCOL 为 FROZEN、向量 status=FROZEN、协议标识与 PF-001、最终文档集与仓库卫生等 |
| 端到端（v1 构建） | 104/104 | `VITE_E2E=1` 构建 `v1/dist-e2e` 后 `node scripts/test-pwa.mjs --dist v1/dist-e2e` |
| 根站点端到端 | 68/68 | `npm run test:root`（版本选择页、退役旧 SW、路由） |
| 双标签页并发 | 1 成功 / 1 明确失败 | 并发写入冲突被拒绝，不产生静默覆盖 |
| 生产构建校验 | 30/30 | `npm run ci:dist` |
| 生产验证 | 27/27 | `npm run verify:production` |
| 生产冒烟 | 11/11 | `npm run test:prod-smoke` |
| 静态 CSP 检查 | 15/15 | `npm run test:static:prod`（Meta CSP 正/负向） |
| 剪贴板 | 6/6 | `npm run test:clipboard`（真实跨应用粘贴仍为 PARTIAL） |
| 生产界面截图 | 6/6 | `npm run test:prod-screens` |
| 结果过期 | 10/10 | `node scripts/test-expiry.mjs --dist dist/v1`（2026-12-15 在最终生产构建 `mxnfby3e` 上复跑，真实等待约 120.5 秒；本地报告 `reports/Stage5_FinalClosure/_raw/expiry_mxnfby3e.json`） |
| PWA 更新 | 13/13 | `npm run test:pwa:update` |
| 离线恢复 | 5/5 | `npm run test:offline-recovery` |
| 发行包生成 | 136 个文件（站点/离线 100 + prebuilt-v0 33 + RECOVERY.md + version.json + SHA256SUMS.txt）+ 134 条校验和 | `npm run release:package` |
| 发行包校验 | 3/3（`verify-package`）+ 包内离线恢复 5/5 + 包内冒烟 11/11 + 包内静态 15/15 | `npm run release:verify` 等 |
| 最终门禁 | 13/13 | `final-gate`，绑定构建 `mxnfby3e` |

> V0 历史配置恢复修复后（当前源码，2026-12-15）：根入口 E2E 70/70（新增 V0 历史 localStorage 配置恢复与密码一致性断言）；历史 `gh-pages` 与新 `/v0/` 的定向对比 5/5。该修复未包含在 `mxnfby3e` 发行包中，正式发布前需重新构建发行包。

### 13.2 未验证 / 仅部分验证（不得推定）

- **Android / iOS 真机**：未验证（含移动端后台休眠、往返缓存行为、真实触摸交互）。
- **Safari / Firefox 矩阵**：未做全量验证；当前实测只在无头 Chromium（Chrome 159）上完成。
- **非 SIMD 运行环境**：`no-simd` WASM 路径未在真实旧设备/浏览器上实测；仅有构建产物与向量覆盖，缺真机运行证据。
- **真实屏幕阅读器**：未验证；只做了语义属性层面的实现，没有用 NVDA/JAWS/VoiceOver 实测。
- **真实跨应用剪贴板**：仅 PARTIAL —— 自动化测试验证了页面侧复制路径，没有验证"粘贴到外部应用（如 KeePass）并读取"的完整链路。
- **线上新部署体系**：GitHub Pages 当前仍提供历史 `gh-pages` V0 站点；新的 CI/Deploy 工作流未在远程执行，Actions 原生部署与线上验收未验证，`https://e-cloud.github.io/1pass/` 目前不是新 V1 站点。
- **静态托管的安全响应头**：无法通过仓库验证（取决于托管平台）；项目只提供 Meta CSP。
- **完整 PWA / 安装 / 应用商店分发**：不在范围内，未验证。
- **第三方密码学审计**：未进行；当前证据是双实现对照（JS/WASM 与 Python 参考实现）与冻结向量。
- **真实设备上的 KDF 耗时分布**：未做系统化基准；只记录单次生成的耗时展示。

## 14. 文档索引与维护约定

### 14.1 当前留存文档

| 文档 | 内容 |
| --- | --- |
| `README.md` | 使用说明、命令索引、发布状态摘要 |
| `docs/Technical_Design.md` | 本文：最终设计基线 |
| `docs/PROTOCOL.md` | 协议规范（FROZEN，唯一权威） |
| `docs/SECURITY_MODEL_V1.md` | 威胁模型与安全边界（指纹算法以 PROTOCOL 为准） |
| `docs/DEPLOY_STRUCTURE.md` | 部署结构、路径契约、缓存命名空间 |
| `docs/MIGRATION_v0_to_v1.md` | Legacy 关系与手工迁移步骤 |
| `docs/CI.md` | CI 门禁、固定哈希、本地等价命令 |
| `docs/RELEASE.md` | 发行事实：构建号、归档哈希、恢复与回滚、线上验收回填 |
| `validation/stage1/reference/` | 独立参考实现、黄金/错误/KDF/域名向量 |
| `validation/stage1/wasm-poc/` | WASM 双实现对照与批处理复跑脚本 |

不在版本库留存的内容：Stage 1–5 过程文档与研发阶段 `reports/` 归档于 `e86e213`；发行构建 `mxnfby3e` 的门禁与包内验证记录归档于 `db4f61f`；`PROTOCOL_DRAFT.md`、`PROTOCOL_FREEZE_CANDIDATE.md` 等冻结前文件仅存在于 `e86e213`。任何文档都不得把这些路径当作受版本控制的现存文件引用（本地 `reports/` 为 gitignored 运行产物）。

### 14.2 维护约定

- **改协议 = 改一套东西**：修改密码学输出/恢复格式必须先更新 `docs/PROTOCOL.md`（并说明是否升协议标识），再重生成全部向量、更新 `docs/CI.md` 中的固定哈希，最后跑完整门禁。不得只改代码或只改文档。
- **保持文档与实现一致**：本文描述的行为都有对应源码位置；改行为时同步改本文对应章节。凡"未验证"的结论不能因为"代码看起来没问题"改成已验证。
- **不静默变更域名规则或 KDF 参数**：两者都是输出契约的一部分，变更需要新版本标识与迁移说明。
- **不引用已删除路径**：历史证据按归档提交引用——研发阶段证据指向 `e86e213`，发行构建 `mxnfby3e` 的门禁/包内验证指向 `db4f61f`；不写工作区中不存在的 `reports/` 或 Stage 文档。
- **令牌与回滚**：正式指纹发布后回滚会造成指纹显示变化（密码不变），需以可追溯的方式回滚并记录在 `docs/RELEASE.md`。
- **文档状态词**：描述当前能力时使用"已实现 / 已冻结 / 已实测 / 未验证"；不写"冻结候选 / 协议候选 / 待定 / 计划中"这类已失效的措辞；"发行候选"仅用于描述尚未线上发布的发行产物。
