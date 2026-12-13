# Stage 2 实现总结（v0 → v1 迁移与统一发布）

> 本文件记录 Stage 2 的实际执行结果；未完成/未验证部分明确标注 PARTIAL 或未执行。
> 基线：`master@31d6c43`（v0 0.5.0，2018-05-26）+ `validation/stage1/`（Stage 1 证据，已入库）。
> 环境：Windows 10、Node v24.20.0、npm 10.8.1、Chrome/Edge 本机、`v0` 构建用 `node@10.24.1`（npx）。

## 1. 任务完成状态

| ID | 任务 | 状态 | 关键证据 |
| --- | --- | --- | --- |
| T01 | 盘点 v0 现状（源码/构建/部署/测试） | 完成 | `validation/baseline-v0-0.5.0/gh-pages-compare.json`、`reports/Stage2_验证/_raw/build.log`、`v0_mocha.log` |
| T02 | v0 移入 `v0/`、构建产物忽略、基线归档 | 完成 | `7513b35`；`validation/baseline-v0-0.5.0`（32 文件 + `SHA256SUMS.txt`） |
| T03 | v0 基线修复（SW 前缀/存储白名单/模板变量） | 完成 | `f8dd680`、`9390a34`、`5d8d003`；v0 0.5.1 构建成功；`v0_mocha.log` |
| T04 | 根入口壳 + 统一构建 + v0/v1 子目录 | 完成 | `8057a8b`；`dist/` 51 文件；`e2e_root.json` |
| T05 | v1 页内实现（生成/配置/设置） | 完成 | `2b609f7`；`v1/src/` + `v1/vite.config.ts` 构建产物 |
| T06 | v1 E2E（黄金向量、例外直出、配置确认、域/账号、离线、SW 隔离） | 完成 | `fcede39`、`9390a34`；`e2e_v1.json` 27/27 |
| T07 | 根入口数据路径 E2E（导入/导出/损坏容错/缓存/CSP/旧链接重定向） | 完成 | `5d8d003`；`e2e_root.json` 29/29 |
| T08 | 主路径/边界/离线/隔离 | 完成（桌面）；真机 PARTIAL | 同 T06/T07；Android/iOS 真机未测 |
| T09 | 文档（迁移/部署/实现总结） | 完成 | 本文件、`MIGRATION_v0_to_v1.md`、`DEPLOY_STRUCTURE.md`、`Stage2_验证计划.md` |
| T10 | 汇报 | 完成 | 最终答复（本文件 + 2026-12-13 复盘） |
| T11 | 评审决策落实（重定向/缓存命名/Stage 1 收敛） | 完成 | `pwa.html` 重定向 + E2E、缓存名去双前缀、`validation/stage1` 收敛说明 |
| T12 | v1 审阅问题修复（B1–B3、M1–M4、M7、M10）与 CI 门禁 | 完成（M5/M6/M8/M9 见 §8） | 代码 + `e2e_v1.json`/`e2e_root.json`；`.github/workflows/ci.yml` |

## 2. v0（Legacy）基线修复

| 项 | 改动 | 验证 |
| --- | --- | --- |
| SW 命名空间 | `v0/src/pwa/sw.js`：前缀 `1pass` → `onepass-v0`，图片缓存 `onepass-v0-image` | E2E：`/v0/` scope、脚本 `/v0/sw.js`、缓存 `onepass-v0-precache-…` |
| 存储隔离 | `clearCache()` 由 `localStorage.clear()` 改为白名单删除（`onepass.salt/itCount/passOutLen/charset/user-confirm`） | 单元测试 + E2E 入口隔离 |
| PWA 模板 | `mobile:pwa:index` 增补 `$VERSION$/$PASS_OUT_RANGE$/$IT_COUNT$/$SALT$` 替换（`through.obj` 避免多级 replaceStream 的 chunk 错误） | E2E 断言 `pwa.html` 表单值（6–128/100/盐） |
| 书签面板 | `install.js` 替换面板模板 + `escapeHtml(salt)`，版本从 bundle 提取 | 根 E2E：无占位符、链接含 `./pwa.html?` |
| 版本 | `0.5.0` → `0.5.1` | `build-meta.json.v0Version=0.5.1` |
| 空模块 | `v0/src/addon/syntax.js` 确认为无调用方（全仓检索 `syntax` 无 import/require）后保持空导出 | `v0/test/syntax.spec.js` 固定契约 |

v0 自带测试（`npx -y node@10.24.1 node_modules/mocha/bin/mocha --compilers js:babel-core/register --harmony "test/**.spec.js"`）：
**66 passing / 8 failing**，8 个失败全部是 `BaseN.spec.js` 长字符串用例；`v0/src/lib/BaseN.js`
（blob `e4893fbd9f1e3bf1740e5534e402ea0f06b88f56`）与 `v0/test/BaseN.spec.js`（blob `a38dade95f3955a9e5bf5d5696ffcb8a919fcf69`）
与 `master@31d6c43` 完全一致 → **既有缺陷，Stage 2 不修 v0 算法**。原始日志：`reports/Stage2_验证/_raw/v0_mocha.log`。

## 3. 统一构建与目录

```powershell
npm ci; npm ci --prefix v1; npm ci --prefix v0   # 根编排 + v1 + v0 依赖
npm run build      # v1 (vite) → v0 (node@10 + gulp) → 根入口 → dist/
npm run serve      # 127.0.0.1:48100
```

- `scripts/build.mjs`：生成 `<ts>` 构建令牌（可用于 `ONEPASS_BUILD_ID`/`ONEPASS_V1_BUILD_ID` 覆盖），组装
  `dist/v1/`、`dist/v0/`、根入口文件（含旧书签兼容页 `pwa.html`）与 `dist/build-meta.json`，
  并注入两套 SW 的缓存名与根入口 `window.__DSH_BUILD__`。
- `scripts/serve-dist.mjs`：静态服务，支持 `/`、`/v0`、`/v1` 目录索引与 `/v1/*` SPA 回退；
  默认发送 COOP/COEP 头，`isolation:false` 时关闭（供 v0 兼容性排查）。
- 当前产物：`buildId=mxlvbnp5`、`v1BuildId=mxlvbnp5`、`v0Version=0.5.1`、51 文件（根 7 + v1 12 + v0 32）；
  缓存名 `onepass-root-<ts>`、`onepass-v1-<ts>`（无双前缀）。
  v1 主包 386,553 B（gzip ≈158.9 KB），根入口 3,389 B + 5,151 B，v0 353,955 B。

**DOM/入口隔离**：根入口不加载 v0/v1 业务脚本；`/v1/` 与 `/v0/` 各自独立目录与 SW scope；
根 SW 只清理 `onepass-root-*`，v1 SW 不删任何缓存，v0 由 Workbox 管理自身 precache（详见 `DEPLOY_STRUCTURE.md`）。

## 4. v1（Modern）实现（`v1/src/`）

- 栈：Vue 3 + TypeScript + Vite 8；无 Vue Router（`#/generate`、`#/profiles`、`#/settings` 手写 hash 路由）。
- 密码入口：`v1/src/worker.ts`（同源 Worker）+ `v1/src/lib/argon2.ts`（双后端：`argon2id-lib` 与 `hash-wasm`，
  SIMD/非 SIMD wasm 经 Blob URL 动态 import；`nosimd=1` 强制非 SIMD）。KDF 参数由 Profile 决定，预设只保留
  V02 实测矩阵 B（64 MiB/3/1）、A（64 MiB/3/4）、D（256 MiB/2/1），并允许 `custom`（导入保留，不再被静默改写）。
- 派生：`v1/src/crypto/protocol.mjs`（与 Stage 1 参考实现同源的 JS 副本，`derivePassword`/`validatePolicy`/编码函数）
  + `v1/src/crypto/domain.mjs`（`suggestSiteId`，IPv4/IPv6/未知或私有后缀需用户确认）+ `v1/src/crypto/profile.mjs`（指纹）。
- 存储：`v1/src/lib/state.ts`（`onepass.v1.store`、`schemaVersion:1`、save/load 校验、损坏数据原样保留不覆盖；
  `localStorage` 不可用时抛错，由 GenerateView 捕获并提示“存储不可用，仅本次会话”）。
- 界面：`generate`（站点/账号/修订/长度/字符集/必需类/例外 JSON 直出/遮蔽显示与显示切换/清理/取消）；
  `profiles`（列表、编辑、识别域名、KDF/字符集校验、删除；修改已保存 Profile 的密码参数需二次确认）；
  `settings`（导出/导入 JSON、清空、KDF 后端）。**未实现**：PBKDF2 加密备份、导入合并、会话锁定、结果 `frozen` 标记。
- PWA：手写 SW 模板 `v1/public/sw.js`，由 `scripts/build.mjs` 注入 `CACHE_NAME` 与预缓存清单（11 文件）；
  `v1/src/main.ts` 手动 `register('./sw.js',{scope:'./'})`；manifest `start_url:'./'`、`scope:'./'`，图标 192/310/512，
  另用 310 图标生成 `favicon.ico`；wasm 保持独立文件（8083 B，不内联）。
- 安全边界：主密码不进 localStorage/导出/SW 缓存/日志；导出 `schema:'onepass.v1.export'`；导入拒绝含 `masterPassword`、
  错误协议名、未知字段、超过 16 KiB 的文档；worker 崩溃/超时回到 `idle` 并显示错误；错误节点 `role="alert"`；
  本地验收服务对入口与 `/v1/` 注入 CSP（`wasm-unsafe-eval`、`worker-src 'self'`、`frame-ancestors 'none'` 等），
  生产静态托管（GitHub Pages）无法下发响应头，此限制见 `DEPLOY_STRUCTURE.md`。
- 已知偏差（审计确认，待 Stage 3 决策）：实现为“多 Profile 管理器”，设计意图是单一 Profile 配置单元；无跨标签页
  同步；协议层是 `.mjs`，未纳入 `vue-tsc` 严格检查（`checkJs:false`）；v1 只做了桌面 Chrome/Edge 验证。
- UI 细节：结果默认遮蔽（`•••`），可切换显示；复制失败提示手动选择；修订号变化清空旧结果；`beforeunload` 提示。

## 5. 验证结果

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 黄金向量 GV-001 例外 JSON 直出（`YFyzkdYua9m$Z6_p`，charset=`PRESETS.common72`，revision=0） | PASS | `e2e_v1.json` |
| 结果默认遮蔽、点击后显示 | PASS | 同上 |
| 例外表单身份限制：Site ID/Salt 变化需确认；未知字段/超限/非法字符集拒绝 | PASS | 同上 |
| 编辑已保存 Profile 的密码参数需二次确认（取消不写入） | PASS | 同上 |
| 默认输入下生成 16 字符、含四种必需类；无主密码校验机制（错误主密码只会得到不同密码） | PASS | 同上 |
| 域/账号变更使旧结果失效；IP 需要确认（`ip-address`） | PASS | 同上 |
| 离线外壳（SW 控制 + 预缓存 11 文件；断网可加载） | PASS | 同上 |
| 根入口加载 `onepass.v1.store`（指纹重算）/导出 schema/拒绝含主密码、错误协议、未知字段、超 16 KiB | PASS | `e2e_root.json` |
| 损坏存储保留原文、不覆盖 | PASS | 同上 |
| 旧根缓存默认保留 + 显式清理只删 `onepass-root-*`；v0（`onepass-v0-*`）可单独清理 | PASS | 同上 |
| 入口与 `/v1/` 返回 CSP（含 `wasm-unsafe-eval`），v0 不注入 | PASS | 同上 |
| 旧 `/pwa.html` 返回重定向页（meta refresh → `./v0/pwa.html`） | PASS | 同上 |
| v0 安装页标题、`./pwa.html?` 链接、书签面板占位符已替换 | PASS | 同上 |
| v0 SW scope `/v0/`、脚本 `/v0/sw.js`、v1/根/v0 缓存并存且互不影响 | PASS | `e2e_v1.json`、`e2e_root.json` |
| 生产目录（`dist/`）加载、`/v1/` 主包与 manifest 可访问 | PASS | `reports/Stage2_验证/_raw/build.log`、E2E |

E2E 运行方式（单实例串行，避免端口冲突）：

```powershell
npm run test:pwa    # 27/27
npm run test:root   # 29/29
```

## 6. 未覆盖 / PARTIAL

- **Android/iOS 真机**：安装、离线、SW 隔离、存储清理均未在真机验证 → PARTIAL；仅桌面 Chrome/Edge。
- **gh-pages 实际发布**：未推送远端（本阶段约束：不向远端推送）；发布步骤见 `DEPLOY_STRUCTURE.md` §6。
- **v0 浏览器端生成密码比对**：v0 页面需人工交互，E2E 仅验证页面/模板/SW；算法侧由 v0 单元测试与归档保证 → PARTIAL。
- **v1 密码管理器集成**：未做。
- **v0 的 8 个既有测试失败**：未修复（冻结基线），已记录为已知缺陷。

## 7. 决策记录（2026-12-13 确认）

| # | 决策 | 处置 |
| --- | --- | --- |
| 1 | 接受 v0 的 8 个既有 BaseN 长字符串测试失败为“冻结基线”已知缺陷 | 已接受；不修 v0 算法，记录于 §2 与 `MIGRATION_v0_to_v1.md` |
| 2 | 保留旧 `/pwa.html` 重定向 | 已实现 `dist/pwa.html`（meta refresh → `./v0/pwa.html`），并纳入根 SW 预缓存与 E2E |
| 3 | 增加“从 v0 参数导入”的辅助表单 | 不增加（用户决定） |
| 4 | Stage 1 证据目录是否长期保留 | 不长期保留独立目录；证据已收敛到 `validation/stage1/`（111 文件），可从 `2087240` 恢复 |
| 5 | 真机验证排期与责任方 | 用户明确暂不处理；相关结论保持 PARTIAL |
| 6 | 根缓存名双前缀 | 已修复：构建令牌不再带 `root-`/`v1-` 前缀，缓存名为 `onepass-root-<ts>` / `onepass-v1-<ts>` |

## 8. 审计后的补充处置（2026-12-13）

| 问题 | 处置 |
| --- | --- |
| 协议未冻结却用于 v1 产品 | 产品标记 **Beta**（页脚 + README `发布状态`）；`PROTOCOL_DRAFT.md` 保持 `DRAFT-NOT-FROZEN`；冻结仍待 V06 与真机证据 |
| V05 报告过期数字（41/39） | 已统一为 55 例 / 一致 53 / 登记差异 2（V05 报告与 Stage1_总览 §3 同步） |
| Stage1/Stage2 悬空证据引用 | 已改为真实文件（`build.log`、`v0_mocha.log`、`gh-pages-compare.json`、`v04_python.json`/`v04_js.json`、`v04_probability.json`、`poc_browser.json`） |
| v1/入口页无法清理 `onepass-v0-*` 缓存 | 两处 `classifyCache` 增加 `onepass-v0-` 分支；E2E 增加断言 |
| v0 构建依赖运行时下载 Node 10 | `build-v0.mjs` 在 `npx` 前打印 EOL/网络依赖警告；CI 中按失败可重试处理；长期方案见 §6（预构建产物） |
| 证据含机器绝对路径/时间戳 | `v05_domain.json` 移除 `generatedAt`、PSL 快照路径改为 `tldextract/<文件名>`；`test-root.mjs` 的 fixture `exportedAt` 固定 |
| 提交 `b0851bd` 信息写 dist 50 文件 | 实际为 51（根 7 + v1 12 + v0 32）；以本节与 `dist/build-meta.json` 为准，不回改历史提交 |

### 8.1 v1 PWA 审阅修复（2026-12-13，subagent 复审）

| 编号 | 问题 | 处置 |
| --- | --- | --- |
| B1 | 例外 JSON 导入/导出与临时表单缺失 | GenerateView 增加 `<details>` 例外表单：严格白名单、16 KiB/16 B Salt 校验、无 KDF 时用当前 Profile、Salt 不同需确认；E2E 用 GV-001 直出验证 |
| B2 | 编辑 `kdfPreset==="custom"` 被静默降级 | Profile 增加 `kdfM/kdfT/kdfP`；自定义参数原样保留；修改已保存 Profile 的密码参数需二次确认；预设只保留已实测矩阵 A/B/D |
| B3 | 导入不校验协议/版本/未知字段/尺寸 | `importDocument` 增加 UTF-8 字节上限、`app.protocol/domainRule/version` 校验、未知字段拒绝；E2E 增加错误协议/未知字段/超尺寸各一例 |
| M1 | `persist()` 在 try 外导致按钮卡死 | 移入 try，catch 提示“存储不可用”，finally 必回 idle |
| M2 | Worker 不终止、主密码与结果常驻 | 派生完成/失败/取消后 `disposeWorker()`；主密码仅成功路径清空；结果默认遮蔽，可切换显示 |
| M3 | 输入属性反向（`autocomplete=current-password`） | 主密码改 `new-password`，其余输入补 `autocomplete=off`/`autocapitalize=off`/`autocorrect=off`/`spellcheck=false` |
| M4 | 无 CSP/COOP/COEP 且 E2E 放松隔离 | `serve-dist` 对入口与 `/v1/` 注入 CSP/nosniff/referrer-policy；v0 不注入；E2E 断言 CSP；生产静态托管限制见 `DEPLOY_STRUCTURE.md` |
| M5 | 非规范 IPv4 未走 WHATWG | **复核为不成立**：`1.2.3`/`192.168.1.010`/`0x7f.0.0.1` 经 `new URL("http://"+host)` 均规范化为点分四段并走 `ipv4` 分支（确认原因 `ip-address`） |
| M6 | 实现为多 Profile 管理器 | 保留（Stage 2 将 Profile 作为配置单元）；写入“已知偏差”，Stage 3 决定是否收敛为单一 Profile/冻结默认账号 |
| M7 | KDF 预设含未实测参数 | 预设改为矩阵 B/A/D；自定义参数仍可导入但需用户显式选择 |
| M8 | 协议 `.mjs` 绕过 `vue-tsc` | 记录为已知偏差；Stage 3 决定是否迁移到 `.ts` 并开启 `checkJs` |
| M9 | 多标签页不同步 | 记录为已知限制；未在 Stage 2 实现同步，Stage 3 评估 |
| M10 | 实现总结 §4/§5 夸大 | 已按代码重写（无 PBKDF2 备份/会话锁定/导入合并/`frozen`；真实文件 `worker.ts`、`crypto/protocol.mjs`）；E2E 计数改为 27/29 |
