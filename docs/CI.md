# CI 门禁说明

> 状态：**已定义**（`.github/workflows/ci.yml`、独立的 `.github/workflows/extension-ci.yml` 与独立的 `.github/workflows/deploy.yml`；CI 触发 push / PR / 手动触发，Extension CI 按扩展相关路径独立触发，Deploy 由正式标签 CI 完成事件或手动补发触发。本轮未在远程触发 CI、Extension CI 或部署，正式上线由维护者决定）
> 原则：CI 只验证“已声明的契约”；协议已正式冻结，向量/哈希/WASM 的变更需要新协议标识与授权提交。产物与证据必须可追溯。

## 1. 五个 Job 与独立扩展工作流

| Job | 依赖 | 做什么 | 失败意味着 |
| --- | --- | --- | --- |
| `static` | — | 安装根/v1 依赖；`vue-tsc` 类型检查；v1 单元测试（63 项）；`scripts/ci/check-integrity.mjs`；发布/部署验证脚本单元测试（`npm run test:deploy`）；三处生产依赖 `npm audit --omit=dev` | 类型回归、单元回归、依赖漂移、WASM/向量被改、最终文档缺失、提交了敏感文件、部署验证逻辑回归 |
| `vectors` | `static` | `wasm-poc` 双实现复跑 660 项黄金向量；域名规则 55 例；Python `kat.py` 与 `boundary_v11.py` | 协议实现与已记录向量不一致（必须解释并更新证据，而不是改断言） |
| `build` | `static` | 三处 `npm ci` → `node scripts/build.mjs` → `scripts/ci/verify-dist.mjs`；上传唯一正式产物 `dist-${{ github.run_id }}-${{ github.run_attempt }}`（保留 90 天），并输出 artifact ID | 构建失败，或产物结构/`build-meta` 尺寸/token 替换/缓存命名/重定向页/构建来源不符合约定 |
| `e2e` | `build` | 通过 `needs.build.outputs.dist-artifact-id` 下载正式 artifact；根入口 E2E（72 项，含 V0 历史配置恢复与缓存清理边界）直接验证该 dist；V1 PWA E2E（104 项）因需要 `VITE_E2E=1` 诊断钩子，使用独立 v1 测试构建 `v1/dist-e2e` | 浏览器侧行为回归（SW、离线、隔离、黄金向量 GV-001、例外直出、CSP、根入口、V0 配置恢复） |
| `prod` | `build` | 通过 artifact ID 下载同一份正式 dist；生产冒烟（11 项）针对 `artifacts/dist` 与 `/v1/`；静态托管等价（17 项）验证完整根入口/子路径/SW scope；跨版本更新（13 项）以 `artifacts/dist/v1` 作为构建 A，构建 B 为独立生产构建 | 正式产物被 E2E 钩子污染、静态托管/离线行为回归、SW 更新接管失败 |

**产物链路**：`build` 是唯一正式站点构建；`e2e` 的根入口测试与 `prod` 全部针对下载的同一份 artifact。V1 E2E 的诊断钩子不允许进入生产包，因此单独构建；`test-pwa-update.mjs` 的构建 B 也独立构建，用于验证更新协议，但构建 A 始终是正式 artifact。CI 只读仓库权限，不承担部署职责。

`.github/workflows/extension-ci.yml` 是独立于上述五个 Job 与 Deploy 的工作流：安装根、V1 与扩展依赖，运行扩展类型检查/构建、`test:extension:package`、`package:extension` 与 `verify:extension`，并上传扩展 ZIP/元数据 artifact。扩展直接引用 `v1/src/` 下共享源码，因此必须安装 V1 依赖，保证类型检查与构建能从 V1 源码所在地解析 `vue`、`tldts` 等模块；该工作流不参与 `deploy.yml` 的 `workflow_run` 判定，因此扩展尚未正式发行或人工验收未完成不会阻塞现有 Pages 发布；真实 Chrome/Edge 的物理工具栏、系统剪贴板和安装验收仍按扩展验收总结中的 Windows 人工步骤执行，不在 CI 中执行。

## 2. 本地等价命令

```powershell
# 与 static 对应
npm ci; npm ci --prefix v1
npm --prefix v1 run typecheck
npm --prefix v1 run test:unit      # 63 项（stage4 核心 25 + 派生门 11 + 例外元数据 9 + 存储事务 18）
npm run ci:integrity
npm run test:deploy                # 发布/部署验证脚本单元测试（标签、API、artifact、版本策略、工作流结构）
npm audit --omit=dev --audit-level=high
npm audit --prefix v1 --omit=dev --audit-level=high
npm audit --prefix v0 --omit=dev --audit-level=high

# 与 vectors 对应（首次需安装 Stage 1 验证依赖）
npm run test:vectors
node validation/stage1/wasm-poc/scripts/v05-domains.mjs
cd validation/stage1/reference; python kat.py; python boundary_v11.py

# 与 build 对应
npm ci --prefix v0 --ignore-scripts
npm run build
npm run ci:dist

# 与 e2e 对应（需要 VITE_E2E=1 的测试构建；本地用 Edge/Chrome，CI 用 ubuntu 的 google-chrome）
$env:VITE_E2E = "1"
npm --prefix v1 run build -- --outDir dist-e2e
node scripts/test-pwa.mjs --dist v1/dist-e2e
Remove-Item Env:VITE_E2E
node scripts/test-root.mjs --dist dist   # 验证本地正式构建（等价于 CI 下载的正式 artifact）

# 与 prod 对应（验证同一份正式构建与静态托管/更新语义）
node scripts/test-prod-smoke.mjs --dist dist --base-path /v1/
node scripts/test-static-prod.mjs --dist dist
node scripts/test-pwa-update.mjs --dist-a dist/v1

# 本地补充验证（未全部纳入 CI）
npm run test:expiry                # 10 项（真实 120s 到期）
npm run test:offline-recovery      # 5 项（离线包 + 例外元数据恢复）
npm run test:clipboard             # 6 项（真实系统剪贴板，headless + CDP 授权）
npm run verify:production          # 生产/离线验收（27 项）
npm run test:prod-screens          # 6 项（生产构建关键页面截图与 GV 复核）

# 发行（本地，需要 Chrome；产出写入 gitignored 的 reports/、release/）
node scripts/release/final-gate.mjs
npm run release:package
npm run release:archive
npm run release:verify

# 扩展（独立构建与打包；Windows 本机还可运行 Puppeteer E2E 与人工验收）
npm ci --prefix v1
npm ci --prefix extension
npm run build:extension
npm run test:extension:package
npm run test:extension -- --dist extension/dist --browser=both
npm run package:extension
npm run verify:extension
```

测试与门禁的原始输出（JSON/日志/截图）默认写入本地 `reports/`，该目录被 `.gitignore` 忽略，不进入仓库。历史归档分为两类：Stage 1–5 研发阶段与基线证据在 `e86e213`；发行构建 `mxnfby3e` 的最终门禁与包内验证记录在 `db4f61f`（如 `git show db4f61f:reports/Stage5_FinalClosure/gate-results.json`）。

## 3. 固定哈希（`scripts/ci/check-integrity.mjs`）

| 文件 | SHA-256 |
| --- | --- |
| `v1/node_modules/argon2id/dist/simd.wasm` | `50647e10fc8e0adba4f60726f3f0d77db0e3c73516b05a83ad10390b3a8b4b0e` |
| `v1/node_modules/argon2id/dist/no-simd.wasm` | `1f16d8de5a6d8a3a4fad5885c4784f57713d3626fd7d55f852fd79ecadbc4f8e` |
| `validation/stage1/reference/vectors/golden_vectors.json` | `f299af8dfb450ab49c0b4b3f5a576e1c5feadc4d8bc612d39f40704c22911a78` |
| `validation/stage1/reference/vectors/error_vectors.json` | `16051e5261ae5d3ca94c2c89c7c2fe80703de3ef84c16eca6740247a29ce51f1` |
| `validation/stage1/reference/vectors/kdf_cross.json` | `a67414dbb9112ab2a659ba8ecfb1d40ee37f38ec5e2d239b2657a7c93e105a52` |
| `validation/stage1/reference/vectors/v05_domain.json` | `d4463732d1cf8d150e05b51014dab54491d6478e87fffad48ed14ce1275bece3` |
| `validation/stage1/reference/vectors/v05_domain_inputs.json` | `14400fec6d179dc091bf269f4b903ba27040d8a5957ce1067bc057a66d949f40` |

`check-integrity.mjs` 同时校验：

- 最终文档集齐备：`README.md`、`docs/Technical_Design.md`、`docs/PROTOCOL.md`、`docs/SECURITY_MODEL_V1.md`、`docs/DEPLOY_STRUCTURE.md`、`docs/MIGRATION_v0_to_v1.md`、`docs/CI.md`、`docs/RELEASE.md`、`docs/BROWSER_EXTENSION.md`。
- `docs/PROTOCOL.md` 含 `FROZEN` 与 `onepass-modern-v1`；`golden_vectors.json` 的 `status=FROZEN`、协议标识正确；PF-001 为 `F5C5-70C8-9E20`。
- 四处 `package-lock.json`（根、v0、v1、extension）与依赖锁定一致（扩展的 `argon2id=1.0.1`、`tldts=7.6.7` 精确校验）；WASM 与向量文件哈希未变；未提交 `dist/`、`node_modules/`、`reports/`；`.gitignore` 覆盖上述目录。
- 敏感串扫描（token/私钥等）。

更新规则：**只有**协议冻结、重新生成向量或升级依赖时才能改哈希；同一次提交必须同时更新本文件、`check-integrity.mjs` 与相关验证记录，并在提交信息里写明原因。

**行尾约定**：上表 JSON 向量哈希按 **LF 规范化内容**计算（即 Git blob 与 Linux CI 实际检出的字节）。`check-integrity.mjs` 与 `v1/scripts/verify-vectors.mjs` 会先做 CRLF→LF 归一化再校验，因此在 Windows 工作区也能得到与 CI 相同的哈希；禁止在 CRLF 原始字节上重新计算哈希并回填固定值（历史上正是因此导致 CI 失败）。

## 4. 门禁边界（不做的事）

1. 不跑真机（Android/iOS/Safari/Firefox），相关结论仍为 PARTIAL，不因 CI 变绿而被当作已验证。
2. 协议已冻结：任何协议变更需新协议标识与授权提交，不能只改断言或向量哈希。
3. 不审计 v0 的开发依赖漏洞（2018 年工具链），只审计三处**生产依赖**（`--omit=dev`）。
4. CI 不部署：CI 只产出并验证 `dist` artifact，不推送 `gh-pages`。正式部署由独立的 `Deploy` 工作流完成：它接受 `[v]MAJOR.MINOR.PATCH` 实际标签触发的完整成功 CI（标签名必须与 CI `head_branch`、Git tag 完全一致；版本比较与 `build-meta.version` 使用去掉 `v` 的版本号），按 artifact ID 下载同一份产物，完成来源/完整性校验后交给 GitHub Pages 原生部署；自动模式还要求 CI 为首次 run attempt 且目标标签为仓库当前最高合法正式标签，普通分支、PR、fork、失败/取消 CI 与 CI 重跑不会自动部署；手动部署可指定历史正式标签与成功 CI run ID 补发或回滚，但不会放宽来源与完整性校验。发布与回滚操作见 [`docs/RELEASE.md`](RELEASE.md) 的 GitHub Actions 部署章节。

本轮未在远程触发 CI 或部署：工作流已定义并完成本地等价验证，正式推送与上线由维护者执行，见 [`docs/RELEASE.md`](RELEASE.md)。

## 5. 常见失败与处理

| 失败项 | 原因 | 处理 |
| --- | --- | --- |
| `哈希固定 …` | WASM 版本变化或向量被重新生成 | 确认是升级/冻结导致，再同步更新 pin 与文档 |
| `build-meta 尺寸与磁盘一致` | `build.mjs` 改了产物但 meta 未同步 | 修 `scripts/build.mjs` 或重新构建，不要放宽断言 |
| `未提交 dist/node_modules` | 误把产物加入版本库 | `git rm -r --cached dist`，检查 `.gitignore` |
| `敏感串扫描` | 误提交 token/私钥 | 立即轮换凭据并从历史移除（不要在后续提交里“删除”了事） |
| `e2e` 在 CI 失败、本地通过 | ubuntu Chrome 版本/字体差异 | 记录差异；必要时把断言改为“行为等价”而非像素/文案硬编码 |
| 最终文档缺失 | 文档清理不完整 | 补齐文档集，而不是把它从 `check-integrity.mjs` 移除 |
| `static` 中 `test:deploy` 失败 | 发布/部署验证规则或工作流结构回归 | 先修验证逻辑或工作流，不要降低发布安全约束 |
| Deploy 的 `prepare` / `final-check` 拒绝或跳过 | 非正式标签、CI 未完整成功、run attempt 不完整、artifact 缺失/来源或 digest 不匹配、自动模式下目标不是当前最高合法正式标签、标签已移动 | 按步骤日志核对 CI run、tag、artifact 与当前标签列表；不要用重新构建、移动标签或跳过校验来“修复”；手动部署需指定成功 CI run ID，不回退到旧 attempt |
