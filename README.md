# OnePass

OnePass 是一个纯静态、无服务器的确定性密码生成器：在本地用主密码派生站点密码，不在任何服务器保存主密码、账户数据或生成结果。

当前仓库是「三代同源」部署：

- **V1（Modern，`1.1.1`）**：`v1/`，Vue 3 + TypeScript + Vite，Argon2id（Worker + WASM）派生，协议已 **正式冻结**。
- **V0（Legacy，`0.5.2`）**：`v0/`，冻结基线，仅缺陷修复，不再演进。
- **根入口**：`site/`，版本选择页；无 Service Worker，不加载任何 v0/v1 业务脚本。
- **浏览器扩展（可选，`1.1.1`）**：`extension/`，Chromium Manifest V3 快捷生成入口，使用 V1 冻结协议与共享模块，最小权限、离线运行；独立构建，不改变 PWA 与 Pages 发行物。

> 本仓库源自 [1pass4all](https://github.com/hzheng/1pass4all) 的早期 OnePass 实现，新的 V1 已重写算法与交互。

## 状态

- 协议：`onepass-modern-v1`，**FROZEN**（正式冻结），规范见 [`docs/PROTOCOL.md`](docs/PROTOCOL.md)。
- 历史离线发行包：`release/onepass-0.5.1-mxnfby3e/`（Build ID `mxnfby3e`，134 条校验和，基于 V0 `0.5.1`；仅作冻结时归档，不含后续 V0 `0.5.2` 修复与 V1 `1.1.x` 版本）。正式站点由 GitHub Actions CI/Deploy 构建并部署，当前线上版本以 `https://e-cloud.github.io/1pass/build-meta.json` 为准。
- 版本：V1 `1.1.1`（当前发行版本），V0 `0.5.2`（Legacy 缺陷修复版本；协议、算法与存储键与 `0.5.1` 兼容）。历史发行包目录名沿用其打包时的 V0 版本 `0.5.1`。
- 标签：历史标签 `v1.0.0`（发行快照 `5ef85f3`）、`v1.1.0`（`9058f9d`）与 `v0.5.1`（V0 源码冻结提交 `5122607`）均已存在；V1 当前版本为 `1.1.1`，V0 修复发布使用 `v0.5.2` 标签。Deploy 接受 `vMAJOR.MINOR.PATCH` 或无 `v` 的实际发布标签，但输入标签必须与 Git tag、CI `head_branch` 完全一致，版本比较和 `build-meta.version` 使用去掉 `v` 的版本号；同一规范版本不得同时存在两个标签。`v1.0.0` 的 CI run `49465061085` 失败且无 artifact，`v0.5.2` 是 V0 标签而站点当前为 `1.1.1`，二者均不能部署当前站点；既有标签不得移动或删除。旧的 gh-pages 发布方式已废弃，正式站点由独立 `Deploy` 工作流通过 GitHub Pages 原生 Actions 部署；自动部署只处理首次成功 CI 且要求目标为当前最高合法正式标签，补发与回滚通过手动部署完成。上线、补发、回滚与归档操作见 [`docs/RELEASE.md`](docs/RELEASE.md) §9。
- 详细发行事实、哈希与未验证项见 [`docs/RELEASE.md`](docs/RELEASE.md)。

## 快速开始

环境：Node.js 24+（本次发行使用 Node `v26.15.0`）；仅复核 Python 参考实现时需要 Python 3.11+。

```pwsh
npm ci
npm ci --prefix v1
npm ci --prefix v0 --ignore-scripts
npm ci --prefix extension

npm run build        # 依次构建 v1 → v0 → 根入口，产物在 dist/
npm run build:extension  # 可选：构建 Chromium 扩展，产物在 extension/dist/
npm run serve        # http://127.0.0.1:48100
```

常用验证命令（产物写入本地 gitignored 的 `reports/`）：

```pwsh
npm --prefix v1 run test:unit   # 63 项单元测试
npm run test:vectors            # 25 条密码向量 + 5 条指纹
$env:VITE_E2E = "1"; npm --prefix v1 run build -- --outDir dist-e2e
node scripts/test-pwa.mjs --dist v1/dist-e2e   # V1 E2E 104 项
Remove-Item Env:VITE_E2E
npm run test:root               # 根入口 E2E 72 项
npm run ci:dist                 # 产物结构与 build-meta 校验
npm run ci:integrity            # 文档/依赖锁定/WASM/向量哈希/敏感串
npm run test:deploy             # 发布/部署验证脚本单元测试
npm run release:package         # 生成发行包（需先有门禁结果）
npm run release:verify          # 解包复验（134 条校验和）
npm run bump:version -- <版本>   # 同步 V1 与扩展的版本字段（不修改文档/历史记录）
npm run test:version            # 版本同步脚本单元测试
npm run test:extension          # 扩展 Puppeteer 测试（需先构建扩展；Chrome/Edge）
npm run package:extension       # 生成扩展发行候选 ZIP
npm run verify:extension        # 校验扩展 ZIP 结构/权限/CSP/元数据
```

完整命令、门禁与固定哈希见 [`docs/CI.md`](docs/CI.md)；构建/打包/验证的发行流程见 [`docs/RELEASE.md`](docs/RELEASE.md)。

## 目录结构

```text
1pass/
├─ v1/                  # Modern 1.1.1：Vue 3 + TS + Vite，Argon2id Worker/WASM
├─ v0/                  # Legacy 0.5.2 冻结基线（仅缺陷修复）
├─ extension/           # Chromium 浏览器扩展（独立构建，V1 共享密码学/域名/配置纯函数）
├─ site/                # 根入口版本选择页（无 SW、无业务脚本）
├─ scripts/             # 构建、测试、发布与 CI 脚本
├─ docs/                # 最终文档集（见下）
├─ validation/          # stage1 参考实现与向量、v0 基线、legacy 向量
├─ .github/workflows/   # CI（static / vectors / build / e2e / prod）与独立 Deploy 工作流
├─ dist/                # 构建产物（gitignored）
├─ reports/             # 本地测试输出（gitignored，不进入仓库）
└─ release/             # 本地发行包与归档（gitignored）
```

测试默认把原始结果写入本地 `reports/`（以及 `v1/dist-prod` 等构建目录），这些内容均被 `.gitignore` 忽略，不进入仓库。

## 文档索引（最终文档集）

| 文档 | 内容 |
| --- | --- |
| [`docs/Technical_Design.md`](docs/Technical_Design.md) | 技术设计基线（架构、存储、派生、迁移） |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | **算法规范（FROZEN）**：KDF、HMAC 流、字符构造、域名规则、向量与哈希 |
| [`docs/SECURITY_MODEL_V1.md`](docs/SECURITY_MODEL_V1.md) | V1 安全模型与真实边界 |
| [`docs/DEPLOY_STRUCTURE.md`](docs/DEPLOY_STRUCTURE.md) | 部署结构、缓存命名空间、构建与 GitHub Pages Actions 发布 |
| [`docs/MIGRATION_v0_to_v1.md`](docs/MIGRATION_v0_to_v1.md) | V0 → V1 数据迁移规则与兼容结论 |
| [`docs/CI.md`](docs/CI.md) | CI 门禁、本地等价命令与固定哈希 |
| [`docs/RELEASE.md`](docs/RELEASE.md) | 发行事实、产物、哈希、验证矩阵、回滚与 GitHub Actions 正式部署操作（§9） |
| [`docs/OnePass_浏览器扩展设计方案.md`](docs/OnePass_浏览器扩展设计方案.md) | 浏览器扩展设计与实施核对（权限、协议共享、存储、验收矩阵） |
| [`docs/BROWSER_EXTENSION.md`](docs/BROWSER_EXTENSION.md) | 扩展安装、使用、恢复与双 Salt 方案 B 操作说明 |
| [`docs/OnePass_浏览器扩展实施与验收总结.md`](docs/OnePass_浏览器扩展实施与验收总结.md) | 扩展实际实施结果、平台验证、A01–A26 状态与发行候选信息 |
| [`validation/stage1/README.md`](validation/stage1/README.md) | Stage 1 独立复核入口（向量 / Python 参考实现 / wasm-poc） |

## 验证摘要

冻结时的验证结果（同一 Build ID `mxnfby3e`）：

- 本地质量门禁 13/13 套；V1 E2E 104/104；根入口 E2E 68/68；V1 单元 63/63。
- V0 历史配置恢复修复后（当前源码）另行复验：根入口 E2E 70/70；历史 `gh-pages` 与新 `/v0/` 的 V0 配置/密码对比 5/5。
- 密码算法向量 25 条 + 指纹 5 条；完整性门禁 24/24；静态生产检查 15/15；生产冒烟 11/11；PWA 更新 13/13；结果过期 10/10（2026-12-15 在最终构建上复跑）；离线恢复 5/5。
- 产物静态校验 30/30；生产静态校验 27/27；发行包一致性 3/3（136 个文件中的 134 条校验和）。
- GitHub Actions 工作流已启用（CI：static / vectors / build / e2e / prod；Deploy：独立验证 + 原生 Pages 部署）；正式站点由 tag push 触发的 CI 与 Deploy 上线，当前线上版本以 `build-meta.json` 为准。

## 安全边界

- V1 不把主密码或派生结果写入 localStorage / IndexedDB / 导出文件 / 日志 / 网络；主密码仅在页面与一次性 Worker 内存中，主密码在生成结束/取消/离开页面时清空；结果默认遮蔽，120 秒后自动清除，复制与显示是用户明确动作。
- V1 派生在 Web Worker 中完成，页面无法直接访问 WASM 线程堆；KDF 输出不暴露给 UI 层。
- 纯静态托管无法设置 `frame-ancestors`、`report-uri` 等响应头；V1 使用 Meta CSP 作为兜底，完整边界见安全模型文档。
- 真实跨应用剪贴板粘贴、Android/iOS 真机、Safari/Firefox 全量、真实屏幕阅读器为未验证或 PARTIAL，清单见 [`docs/RELEASE.md`](docs/RELEASE.md) §7。

## 历史证据

研发阶段证据（V01–V05 复核报告、`PROTOCOL_DRAFT.md`、冻结前审计快照与 Stage 1–5 原始输出）已从版本库移除，归档于历史提交 `e86e213`；发行构建 `mxnfby3e` 的最终门禁与包内验证记录归档于提交 `db4f61f`：

```pwsh
git show e86e213:reports/Stage2_验证/_raw/e2e_v1.json
git show e86e213:validation/stage1/reports/
git show e86e213:validation/stage1/PROTOCOL_DRAFT.md
git show db4f61f:reports/Stage5_FinalClosure/gate-results.json
git show db4f61f:reports/Stage5_FinalClosure/_raw/prod_smoke_package.json
```

仍在工作区的复核资产：`validation/stage1/reference/`（向量 + Python 参考实现）、`validation/stage1/wasm-poc/`（WASM 与复核脚本）、`validation/baseline-v0-0.5.0/`、`validation/legacy-vectors/`。

## License

Copyright 2017 e-cloud，基于 [MIT License](http://www.opensource.org/licenses/mit-license.php) 发布。
