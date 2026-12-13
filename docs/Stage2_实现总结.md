# Stage 2 实现总结（v0 → v1 迁移与统一发布）

> 本文件记录 Stage 2 的实际执行结果；未完成/未验证部分明确标注 PARTIAL 或未执行。
> 基线：`master@31d6c43`（v0 0.5.0，2018-05-26）+ `validation/stage1/`（Stage 1 证据，已入库）。
> 环境：Windows 10、Node v24.20.0、npm 10.8.1、Chrome/Edge 本机、`v0` 构建用 `node@10.24.1`（npx）。

## 1. 任务完成状态

| ID | 任务 | 状态 | 关键证据 |
| --- | --- | --- | --- |
| T01 | 盘点 v0 现状（源码/构建/部署/测试） | 完成 | `reports/Stage2_验证/_raw/t01_repo.json`、`t01_build.json`、`t01_live.json`、`gh-pages-compare.json` |
| T02 | v0 移入 `v0/`、构建产物忽略、基线归档 | 完成 | `7513b35`；`validation/baseline-v0-0.5.0`（32 文件 + `SHA256SUMS.txt`） |
| T03 | v0 基线修复（SW 前缀/存储白名单/模板变量） | 完成 | `f8dd680`、`9390a34`、`5d8d003`；v0 0.5.1 构建成功；`v0_mocha.log` |
| T04 | 根入口壳 + 统一构建 + v0/v1 子目录 | 完成 | `8057a8b`；`dist/` 51 文件；`e2e_root.json` |
| T05 | v1 页内实现（生成/配置/设置） | 完成 | `2b609f7`；`v1/src/` + `v1/vite.config.ts` 构建产物 |
| T06 | v1 E2E（黄金向量、冻结、域/账号、离线、SW 隔离） | 完成 | `fcede39`、`9390a34`；`e2e_v1.json` 23/23 |
| T07 | 根入口数据路径 E2E（导入/导出/损坏容错/缓存/旧链接重定向） | 完成 | `5d8d003`；`e2e_root.json` 21/21 |
| T08 | 主路径/边界/离线/隔离 | 完成（桌面）；真机 PARTIAL | 同 T06/T07；Android/iOS 真机未测 |
| T09 | 文档（迁移/部署/实现总结） | 完成 | 本文件、`MIGRATION_v0_to_v1.md`、`DEPLOY_STRUCTURE.md`、`Stage2_验证计划.md` |
| T10 | 汇报 | 完成 | 最终答复（本文件 + 2026-12-13 复盘） |
| T11 | 评审决策落实（重定向/缓存命名/Stage 1 收敛） | 完成 | `pwa.html` 重定向 + E2E、缓存名去双前缀、`validation/stage1` 收敛说明 |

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

- 栈：Vue 3 + TypeScript + Vite 8；无 Vue Router（`#/generate`、`#/profiles`、`#/settings` 手写路由）。
- 密码入口：`v1/src/lib/argon2.ts`（双 wasm SIMD/非 SIMD，经 Blob URL 动态导入）+ `v1/src/lib/kdf.worker.ts`
  （Argon2id v=19、m=65536 KiB、t=3、p=1、tag=32，secret=主密码，AD=context）。
- 派生：`v1/src/lib/protocol.ts`（`derivePassword`，与 Stage 1 PoC 同实现）+ `v1/src/lib/domain.ts`
  （site/account 规范化、IP/私有后缀需确认）。
- 存储：`v1/src/lib/state.ts`（`onepass.v1.store` schema、salt 16B、`profileFingerprint`、导入/导出校验、`localStorage` 异常兜底）。
- 界面：`generate`（站点/账号/修订/长度/字符集/必需类/主密码/一次性派生）、`profiles`（列表/搜索/编辑/探测性生成）、
  `settings`（PBKDF2 加密备份、导入合并、清空确认、kdf 后端、会话锁定）。
- PWA：手写 SW 模板 `v1/public/sw.js`，`v1/vite.config.ts` 的 `closeBundle` 注入缓存名与预缓存清单；
  `v1/src/lib/sw.ts` 手动 `register('./sw.js',{scope:'./'})`（`registerType` 语义由 `skipWaiting:false` + 等待激活实现）；
  manifest `start_url:'./'`、`scope:'./'`，图标 192/310/512；产物内 wasm 拆分为独立文件（未内联）。
- 安全边界：主密码不进 localStorage/导出/日志；导出仅 `schema:'onepass.v1.export'`；导入拒绝含 `masterPassword` 的 JSON；
  worker 崩溃/超时回到 `idle` 并显示错误；`title`/`aria-live` 播报错误。
- UI 细节：生成结果提供复制（剪贴板失败提示手动选择）、显示/隐藏、一键清除；修订号步进后旧结果清空；
  `beforeunload` 在有输入时提示；`localStorage` 读写异常时提示“仅本次会话可用”。

## 5. 验证结果

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 黄金向量 GV-001（`YFyzkdYua9m$Z6_p`、attempts=1、len=17） | PASS | `e2e_v1.json` |
| 派生后标记冻结（`frozen`，改输入重新启用） | PASS | 同上 |
| 长度/字符集/必需类一致性 | PASS | 同上 |
| 域/账号变更使结果失效；IP/私有后缀需确认 | PASS | 同上 |
| 离线外壳（SW 控制 + 预缓存 11 文件） | PASS | 同上 |
| 根入口导入（1 配置，指纹重算 `F5C5-70C8-9E20`）/导出（schema 校验）/拒绝含主密码 | PASS | `e2e_root.json` |
| 损坏存储保留原文、不覆盖 | PASS | 同上 |
| 旧根缓存默认保留 + 显式清理只删 `onepass-root-*` | PASS | 同上 |
| 旧 `/pwa.html` 返回重定向页（meta refresh → `./v0/pwa.html`） | PASS | 同上 |
| v0 安装页标题、`./pwa.html?` 链接、书签面板占位符已替换 | PASS | 同上 |
| v0 SW scope `/v0/`、脚本 `/v0/sw.js`、两套 v1/根缓存并存 | PASS | `e2e_v1.json` |
| 生产目录（`dist/`）加载、`/v1/` 主包与 manifest 可访问 | PASS | `t01_build.json`、`e2e_root.json` |

E2E 运行方式（单实例串行，避免端口冲突）：

```powershell
npm run test:pwa    # 23/23
npm run test:root   # 21/21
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
