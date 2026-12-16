# OnePass V1 发行说明（Release）

> 本文记录 Modern V1 正式冻结后的发行事实、可复现构建/打包/验证流程、验证矩阵、离线恢复与回滚口径。
> 协议规范以 [`docs/PROTOCOL.md`](PROTOCOL.md)（`FROZEN`）为准，部署结构见 [`docs/DEPLOY_STRUCTURE.md`](DEPLOY_STRUCTURE.md)，发布前质量与门禁体系见 [`docs/CI.md`](CI.md)。正式上线、补发、回滚与归档操作见本文 §9“GitHub Actions 正式部署操作”。

## 1. 版本与状态

| 项 | 值 |
| --- | --- |
| 协议状态 | **FROZEN**（`onepass-modern-v1`，正式冻结；审计与边界见 `docs/SECURITY_MODEL_V1.md`） |
| V1（Modern） | `1.1.1`，正式冻结协议实现，当前发布版本 |
| V0（Legacy） | `0.5.2`，冻结基线，仅缺陷修复，不演进 |
| 根入口 | 版本选择页（**无 Service Worker**，不加载 v0/v1 业务脚本） |
| Build ID（历史发行包） | `mxnfby3e` |
| 历史发行包身份 | `release/onepass-0.5.1-mxnfby3e/`（基于 V0 `0.5.1`；包目录名沿用打包时的 V0 版本，`0.5.1` 不是 V1 的版本号） |
| Tag | 历史标签 `v1.0.0` 指向发行快照 `5ef85f3`，`v0.5.1` 指向 Legacy V0 0.5.1 源码冻结提交 `5122607`（其 `v0/` 树与 `5ef85f3` 完全一致），本次 V0 修复发布创建 `v0.5.2` 标签。`v1.0.0` 指向新 CI/Deploy 契约之前的提交，其 CI run `49465061085` 在 `static` 失败且无 artifact，不能用于新 Deploy；所有历史标签均不得移动或删除。新的发布标签由维护者按 §9 创建，必须指向包含新 CI/Deploy 契约的提交 |

说明：V1 当前发布版本号是 `1.1.1`（历史 `v1.0.0` 对应 `5ef85f3`，`v1.0.1` 标签保留，`v1.1.0` 对应 `9058f9d`）；发行包目录名 `onepass-0.5.1-<buildId>` 中的 `0.5.1` 来自打包脚本使用的 `v0Version`，用于同时承载离线 v0 与 v1 两套产物，不代表 V1 版本。当前源码的 Legacy V0 版本为 `0.5.2`（修复 `initMobile` 忽略 localStorage 历史 `passOutLen`/`itCount` 的问题）；既有 `mxnfby3e` 发行包（V0 `0.5.1`）是历史归档，不含该修复，正式发行请使用基于当前源码的 CI/Deploy 与发行包。`v0.5.2` 是 V0 的发布标签，不是站点 `1.1.1` 的发布版本，不能用于部署当前站点。

构建来源说明：`release/onepass-0.5.1-mxnfby3e/version.json` 记录 `gitCommit=f6ba2f69bae4b371ae776c04248d445970ec90c4`（冻结提交 `2f17564` 的改写前哈希）与 `gitDirty=true`。构建与打包发生在品牌 logo/favicon 改动已进入工作树但尚未提交时（这些改动随后提交为 `db4f61f`）；`version.json` 的 `gitCommit` 不是包含全部构建内容的提交，复现时以 `db4f61f`（或其后直至 `5ef85f3` 的源码）为准。`buildId` 默认由构建时间生成（`ONEPASS_BUILD_ID` 可显式覆盖），因此发行构建号本身不能仅从源码重复得到；在同一 Node 版本与相同源码下，资源内容哈希应可重复，`build-meta.json` 与 `version.json` 的构建时间戳会不同。

## 2. 最终产物

`release/onepass-0.5.1-mxnfby3e/`（`buildId=mxnfby3e`，`builtAt=2026-12-14T15:25:13.234Z`）：

| 内容 | 文件数 | 体积 | 说明 |
| --- | --- | --: | --- |
| `site/` | 53 | 1089.6 KiB | 线上站点：根 6 + `v1/` 15 + `v0/` 32 |
| `offline-v1/` | 15 | 714.5 KiB | V1 离线独立部署，可挂载于 `<BASE>/v1/` |
| `offline-v0/` | 32 | 345.7 KiB | V0 离线独立部署，可挂载于 `<BASE>/v0/` |
| `prebuilt-v0/` | 33 | — | 32 个 v0 产物 + `V0_PREBUILT.json` |
| `SHA256SUMS.txt` | — | — | 覆盖 134 个文件的 134 条校验和：`RECOVERY.md` + `site/` 53 + `offline-v1/` 15 + `offline-v0/` 32 + `prebuilt-v0/` 33；不含 `version.json` 自身与该清单 |
| `RECOVERY.md` | 1 | — | 备份/恢复与离线恢复步骤 |
| `version.json` | 1 | — | 发行元数据 |

发行目录合计 **136 个文件**：站点/离线目录 100 个（`site/` 53 + `offline-v1/` 15 + `offline-v0/` 32）+ `prebuilt-v0/` 33 + `RECOVERY.md` 1 + `version.json` 1 + `SHA256SUMS.txt` 1。

`site/` 的关键文件：

| 文件 | 字节 | 说明 |
| --- | --: | --- |
| `site/index.html` | 8013 | 根版本选择页 |
| `site/build-meta.json` | 529 | 构建元数据（`buildId=mxnfby3e`） |
| `site/v1/index.html` | — | V1 入口 |
| `site/v1/assets/index-Cf32rQ4x.js` | 448042 | V1 主包 |
| `site/v1/assets/index-WoQtOXhl.css` | 27757 | V1 样式 |
| `site/v1/assets/worker-BUSDWEAF.js` | 16416 | Argon2id Worker |
| `site/v1/assets/simd-D3K7xn2B.wasm` | 4416 | SIMD WASM |
| `site/v1/assets/no-simd-ByNQZFmN.wasm` | 3667 | 非 SIMD 兜底 WASM |

关键文件哈希：`site/index.html` SHA-256 `31a1fc8c29796428a051d505a5c2b7cbc1139195dd8473323ca5ed38dddf0f05`；
`site/build-meta.json` SHA-256 `d0c936488ef557ef8c5303a8447b525f61bdb254b172edda8f4d41132a01c5ae`。

架构与关键文件名说明见 `docs/DEPLOY_STRUCTURE.md`；用户操作说明在包内 `RECOVERY.md` 与站点 v1 页面。

### 归档哈希（SHA-256）

| 归档 | 字节 | SHA-256 |
| --- | --: | --- |
| `onepass-0.5.1-mxnfby3e.zip` | 1,519,992 | `57d8aac226780800366826b640de6e950cad63a44d47dbdd70100e55a95cae10` |
| `onepass-0.5.1-mxnfby3e.tar.gz` | 1,452,641 | `5f44f9ff6af0583b38f778be606840530a354eaba40a4264f3e20358be16ef54` |

## 3. 可复现构建与打包

环境要求：Node.js 24+（本次发行构建使用 Node `v26.15.0`）、Python 3.11+（仅复核 Python 参考实现时使用）。

```pwsh
# 1) 依赖
npm ci
npm ci --prefix v1
npm ci --prefix v0 --ignore-scripts

# 2) 构建（生成 dist/，含 build-meta.json）
npm run build

# 3) 本地质量门禁（可选：同时产出 E2E 构建与门禁结果）
node scripts/release/final-gate.mjs

# 4) 打包（读取 reports/Stage5_FinalClosure/gate-results.json 并校验 buildId）
npm run release:package

# 5) 归档（zip + tar.gz）
npm run release:archive

# 6) 发行包校验（解包到 release/onepass-verify，校验 134 条校验和、离线挂载与生产验收 27 项）
npm run release:verify
```

说明：

- `npm run build` 由 `scripts/build.mjs` 统一构建根入口、`v1/` 与 `v0/`，写入 `dist/build-meta.json`（`buildId`、大小、SW 缓存名）。
- E2E 专用构建设置 `VITE_E2E=1`，并输出到独立目录，例如：
  ```pwsh
  $env:VITE_E2E = "1"
  npm --prefix v1 run build -- --outDir dist-e2e
  node scripts/test-pwa.mjs --dist v1/dist-e2e
  Remove-Item Env:VITE_E2E
  ```
- `final-gate.mjs` 自身会以 `VITE_E2E=1` 构建 `v1/dist-e2e` 再跑 E2E；生产产物不能带 E2E 调试钩子，`gate.mjs` 与 `verify-dist.mjs` 会拒绝 `__onepassV1Debug` / `VITE_E2E` 构建。
- 表格中标注“配合 E2E 构建”的项（V1 E2E、PWA 更新、剪贴板）需要先用 `VITE_E2E=1` 构建对应目录：E2E 为 `v1/dist-e2e`，PWA 更新为 `v1/dist-prod` 与 `v1/dist-prodB`，剪贴板为 `v1/dist-prod`；推荐直接用 `node scripts/release/final-gate.mjs` 一并生成并执行。
- 打包前必须先有可用的 `dist/build-meta.json` 与门禁结果；`package.mjs` 会拒绝门禁未通过或 `buildId` 不一致的产物。
- 本地检查产生的 `reports/`、`release/`、`dist/` 均被 `.gitignore` 忽略，不进入仓库。
- 在清洁工作树上复跑 `final-gate.mjs` 会重新生成 `reports/Stage5_FinalClosure/gate-results.json`；它与 `db4f61f` 中归档的发行构建记录内容等价但时间戳不同（本地复跑记录不入库）。

## 4. 验证矩阵与结果

以下结果是冻结时执行的验证记录（同一 Build ID `mxnfby3e`；数字为通过项/总项）：

| 验证项 | 结果 | 入口 |
| --- | --- | --- |
| 本地质量门禁 `final-gate.mjs` | 13/13 套通过 | `node scripts/release/final-gate.mjs` |
| V1 E2E（`v1/dist-e2e`） | 104/104 | `node scripts/test-pwa.mjs --dist v1/dist-e2e`（配合 `VITE_E2E=1` 构建；根 `test:pwa` 默认测根 `dist`，不用于本矩阵） |
| 根入口 E2E（历史构建 `mxnfby3e`） | 68/68 | `npm run test:root` |
| V1 单元测试 | 63/63（stage4 核心 25 + 派生门 11 + 例外元数据 9 + 存储事务 18） | `npm --prefix v1 run test:unit` |
| 协议完整性门禁 | 24/24 | `npm run ci:integrity` |
| 密码算法向量 | 25 | `npm run test:vectors` |
| profile 指纹 | 5 | 同上 / Python 参考实现复算 |
| 静态生产检查（含 Meta CSP） | 15/15 | `npm run test:static:prod` |
| 生产冒烟 | 11/11 | `npm run test:prod-smoke` |
| PWA 更新/回滚（E2E 环境） | 13/13 | `npm run test:pwa:update`（配合 E2E 构建） |
| 结果过期 | 10/10 | `node scripts/test-expiry.mjs --dist dist/v1`（2026-12-15 在最终生产构建 `mxnfby3e` 上复跑，真实等待约 120.5 秒；报告在本地 `reports/Stage5_FinalClosure/_raw/expiry_mxnfby3e.json`，不入库） |
| 离线恢复 | 5/5 | `npm run test:offline-recovery` |
| 剪贴板 E2E | 6/6（真实跨应用粘贴 PARTIAL） | `npm run test:clipboard`（配合 E2E 构建） |
| 产物静态校验 | 30/30 | `npm run ci:dist` |
| 生产/离线验收（子路径，无额外响应头） | 27/27 | `npm run verify:production` |
| 发行包一致性 | 3/3 | `npm run release:verify` |
| TypeScript 类型检查 | 通过 | `npm --prefix v1 run typecheck` |

> V0 历史配置恢复修复后（当前源码，2026-12-15）复验：根入口 E2E 70/70（`scripts/test-root.mjs` 新增 V0 localStorage 配置恢复与密码一致性检查）；历史 `gh-pages` 与新 `/v0/` 的定向对比 5/5（合成配置）。修复未包含在 `mxnfby3e` 发行包中；当前源码版本为 V0 `0.5.2`，正式发布前需重新构建与打包。

Python 参考实现复核：

```pwsh
cd validation/stage1/reference
python kat.py
python boundary_v11.py
```

Python 侧使用 `argon2-cffi`（绑定官方 C 参考实现）+ `hashlib/hmac`，与 Node 侧共享同一批向量，用于独立复核 KDF 与字符构造，不进入前端、不用于真实账户。

CI 定义见 `.github/workflows/ci.yml`（job：static / vectors / build / e2e / prod），说明见 `docs/CI.md`。

## 5. 离线部署与配置恢复

OnePass 是确定性密码生成器，不保存密码历史、没有“记录”或“解密”概念；这里说的“恢复”指**在没有线上站点时重新部署静态快照并导入配置参数**，不是恢复旧密码记录。

- **V1（Modern）恢复**：
  1. 解压归档并按 `SHA256SUMS.txt` 校验文件完整性；
  2. 将 `offline-v1/` 放到静态服务器子路径 `<BASE>/v1/`，用浏览器经 HTTP(S) 访问（不要直接 `file://` 双击 `index.html`；模块脚本与 Service Worker 依赖 HTTP 环境）；
  3. 导入此前导出的全局配置（`onepass.v1.global` / 备份 JSON），或在没有全局配置时粘贴例外参数 JSON（例外自带 Salt，可独立恢复单个站点）；
  4. 输入主密码，按原参数生成密码并人工核对。
- **V0（Legacy）恢复**：`offline-v0/` 与 `prebuilt-v0/` 是静态快照，放到 `<BASE>/v0/` 即可访问；v0（`0.5.1`/`0.5.2`）**没有**导入/导出/备份界面，配置只存在浏览器本地 localStorage，因此“恢复”只能是重新部署快照后按旧参数手工填写。v0 与 v1 算法不兼容，v0 已生成的密码不会迁移到 v1。
- **离线包部署**：`offline-v1/` 与 `offline-v0/` 可独立挂载在任意静态服务器子路径（`<BASE>/v1/`、`<BASE>/v0/`）。V1 不依赖根入口即可离线打开；根入口只负责版本选择与旧根 SW 退役。
- **公开托管注意**：公开托管无法表达 `frame-ancestors` 等响应头策略，这是平台边界而非实现缺陷；操作细节见发行包内 `RECOVERY.md` 与 `docs/Technical_Design.md` §12.4。

## 6. 回滚与证据

- **代码回滚点**：`5ef85f3`（当前发行快照，本地标签 `v1.0.0` 指向此处）。V1 1.0.0 是首个正式发行版，不存在更早的 V1 生产版本可回退；回滚时检查该提交可达、工作树干净、所需产物可重建。`e86e213` 只作为研发阶段证据归档（其界面显示的是冻结前的草案指纹，派生密码不变），不得作为生产回滚点。
- **历史证据**：V01–V05 复核报告、原始测试输出、`PROTOCOL_DRAFT.md` 等研发期证据不再纳入版本库（本地测试可能重新生成 gitignored 的 `reports/`），归档于历史提交 `e86e213`：
  - `git show e86e213:reports/...`
  - `git show e86e213:validation/stage1/reports/...`
  - `git show e86e213:validation/stage1/PROTOCOL_DRAFT.md`
  - `git show e86e213:docs/PROTOCOL_FREEZE_CANDIDATE.md`
- **门禁与验证记录的留存**：`final-gate.mjs` 每次运行都会把结果写入本地 `reports/Stage5_FinalClosure/gate-results.json`（`reports/` 自最终清理提交 `5ef85f3` 起不再入库，本地复跑不入库）。发行构建 `mxnfby3e` 的结构化门禁与包内验证记录归档在提交 **`db4f61f`**：`git show db4f61f:reports/Stage5_FinalClosure/gate-results.json`（`buildId=mxnfby3e`、`generatedAt=2026-12-14T15:29:25.398Z`、`allPassed=true`、13 个 suite），以及同提交的 `reports/Stage5_FinalClosure/_raw/offline_recovery_package.json`（5/5）、`prod_smoke_package.json`（11/11）、`static_prod_package.json`（15/15）等。`e86e213` 是更早的基线/研发阶段证据归档，其中同名 `gate-results.json` 属于更早候选 `mxn8f2di`；可用 `git show e86e213:reports/Stage5_FinalClosure/gate-results.json` 对照。2026-12-15 本地复跑（`generatedAt=2026-12-14T16:36:42.511Z`）仅在本地、不在 git 历史。
- **线上回滚**：新部署体系使用 GitHub Pages 原生部署。artifact 保留期内（90 天），通过 `Deploy` 工作流手动输入历史正式 tag、对应成功 CI run ID，复用原始 CI artifact 回滚；不重新构建。手动部署不比较最高正式标签，但必须通过标签、CI、job、artifact 与提交校验。历史 `gh-pages` 分支（旧提交 `174382cc125d6df6f8dce316ee99f763dac5bb89`）仅作历史保留，`v0/gh-pages-deploy.sh` 已废弃，不能作为正式回滚方式。超出 artifact 保留期的恢复边界见 §9；客户端 PWA 缓存版本与线上服务端版本并非同一时刻切换，回滚不会立即撤销已安装客户端缓存。

### 推送与线上验收（由维护者执行；本轮未执行）

历史 `v1.0.0`/`v0.5.1` 标签已在远端，不得为新的上线流程推送或改写这些标签；旧 gh-pages 发布命令已废弃。新的正式上线步骤、自动/手动部署与回滚见 §9。未执行远程工作流与生产部署前，不得宣称已上线；上线后至少核验 `https://e-cloud.github.io/1pass/`、`/v1/`、`/v0/` 三入口与公开 `build-meta.json` 对应本次发布版本，并记录 CI run ID、artifact ID、部署 URL 与日期。

## 7. 未验证项与已知限制

- Android / iOS 真机未做完整短密码 E2E（JIT 与 WASM 行为需实测）。
- Safari / Firefox 全量 E2E 未覆盖（开发与验证以 Chromium 为主）。
- 非 SIMD 运行环境（旧 CPU/浏览器的 `no-simd` WASM 路径）未在真实设备上实测；构建与向量对两套目标同值，但缺真机运行证据。
- 屏幕阅读器为结构性检查，未做真实读屏软件全流程验证。
- 真实跨应用剪贴板粘贴（如 KeePass）为 **PARTIAL**：安全触发时序未在真实应用组合上复测，复制路径的浏览器拦截无法自动化。
- 根 PWA 正式安装、商店签名分发不在本轮范围；`/pwa.html` 仅为兼容跳转。
- GitHub Actions 远程 CI、Deploy 工作流与 Pages Source 切换尚未在仓库实际运行；本轮完成本地等价验证与单元/结构测试，远程平台行为待维护者首次上线时验证并回填。
- 自动部署不读取线上 `build-meta.json` 或 Pages API 来判断线上版本；它要求目标 tag 是仓库当前最高合法正式版本标签，并要求本次 CI 为首次 attempt。这只能减少旧版本自动覆盖，不是线上版本的严格单调性保证：已创建但尚未通过 CI 的更高正式标签可能阻止较低版本自动部署；手动回滚后也需检查可能让更高版本重新上线的待部署任务。真实平台行为仍未在远程验证。
- **V0 历史配置迁移（已修复）**：历史 `gh-pages` 的 `pwa.html` 通过运行时 `view.js` 恢复 localStorage 中的 `salt`/`itCount`/`passOutLen`；0.5.1 构建将 `$PASS_OUT_RANGE$`/`$IT_COUNT$` 预渲染后，`v0/src/mvo/view.js` 的 `initMobile` 现会在 `preRender` 后显式回填 `passOutLen` 与 `itCount`（`salt` 原已回填），因此新 `/v0/` 不再被模板默认值覆盖（修复前实测：历史 `itCount=50`、`passOutLen=16` → 新页面 `100`、`6` 且密码不一致；修复后两处一致）。回归测试：`scripts/test-root.mjs` 新增 V0 历史配置恢复用例，根入口 E2E 70/70；历史站点与新 `/v0/` 定向对比 5/5（合成配置，密码一致）。旧、新 V0 仍均未在表单恢复 `charset`（历史行为，保持兼容，本修复不改变该行为）。**注意**：既有 `release/onepass-0.5.1-mxnfby3e/` 发行包生成于修复前，正式上线前需重新构建并重新打包生成新的构建号与校验和；V1 算法、协议与存储未改动。

## 8. 版本与 Tag 口径

- `v1` = Modern `1.1.1`（当前发行版本）；`v0` = Legacy `0.5.2`（仅维护）。
- 历史标签 `v1.0.0` 指向**发行快照 `5ef85f3`**；`v0.5.1` 指向 V0 源码冻结提交 `5122607`（该提交的 `v0/` 树与 `5ef85f3` 一致）。两者本地与远端均已存在；本次 V0 修复发布使用 `v0.5.2` 标签。`v1.0.0` 的 CI run `49465061085` 在 `static` 阶段失败且没有 artifact，且该提交早于新 CI/Deploy 契约，因此现有 `v1.0.0` 不能用于新 Deploy；需要新的发布版本。
- 正式部署标签接受 `vMAJOR.MINOR.PATCH` 或 `MAJOR.MINOR.PATCH`（严格 ASCII 数字、无前导零、无预发布后缀），由 `Deploy` 工作流严格校验；**实际标签名**必须与 Git tag、CI `run.head_branch`、`build-meta.source.ref` 完全一致，版本比较和 `build-meta.version` 使用去掉 `v` 的规范版本。同一规范版本不得同时存在 `v` 前缀与无前缀两个标签。
- 标记之后仅可能追加文档校正提交（不改协议、不改发行包与构建号），`v1.0.0` 仍指向 `5ef85f3` 的发行快照。
- 不再使用“冻结候选 / 不冻结”等状态措辞：协议已**正式冻结**，产物是**发行候选**，二者不矛盾。

## 9. GitHub Actions 正式部署操作

> 本节是新的正式发布操作指南；在维护者完成仓库配置与首次迁移前，以下步骤均**尚未执行**。操作时不要创建、移动或删除历史标签 `v1.0.0`/`v0.5.1`/`v0.5.2`，不要推送 `gh-pages`。

### 9.1 工作流与权限边界

- `.github/workflows/ci.yml`（名称 `CI`）在普通 push、PR、手动触发与正式 tag push 时运行 `static`/`vectors`/`build`/`e2e`/`prod` 五个检查；`build` 生成唯一正式站点并上传 `dist-<run_id>-<run_attempt>`（保留 90 天）；`e2e`/`prod` 按 artifact ID 下载并验证同一份产物。CI 只读仓库，不部署。
- `.github/workflows/deploy.yml`（名称 `Deploy`）由 `workflow_run`（CI completed）或 `workflow_dispatch` 触发。`prepare` 只读核验触发资格、CI run/attempt、五个 job、tag 与提交关系、artifact 来源、下载并做轻量目录/来源检查，再封装 GitHub Pages artifact；`deploy` 在 `github-pages` environment 与 `concurrency: {group: pages, cancel-in-progress: false, queue: max}` 下，持有部署锁后复核 tag 仍指向目标提交（自动模式同时检查目标是否仍为最高正式标签），再调用官方 `actions/deploy-pages` 并执行简单上线探测。它不执行 `npm ci`、`npm run build`、E2E 或 artifact 内脚本。
- 自动模式只接受本仓库 `push` 触发的成功 CI，且原始构建引用对应正式标签、CI 为首次运行 attempt（`run_attempt=1`）、实际 tag 仍指向 CI 提交、artifact 来源与构建元数据匹配、目标提交属于 `master` 历史、目标 tag 是仓库当前最高合法正式版本标签；普通分支、PR、fork、失败/取消 CI、非正式标签、CI 重跑均不会自动部署，CI 重跑需由维护者手动部署。手动部署不受最高标签限制，也不要求首次 attempt，但复用相同的 CI、job、artifact、tag 与提交校验。
- 标签解引用同时支持 lightweight 与 annotated tag（annotated tag 经 Git refs/tags API 逐层解引用到 commit）；平台公开运行行为中 annotated tag push 的 CI `head_sha`/`GITHUB_SHA` 为 peeled commit，若实际取值不一致则验证会保守失败。GitHub API 不提供 CI run 的完整原始 ref，因此若同名分支与正式标签指向同一提交，自动模式会拒绝并要求确认来源后手动部署，artifact 的 `source.ref` 仍必须严格等于 `refs/tags/<tag>`。
- 自动部署不维护线上发布状态、历史最高部署版本或回滚黑名单；最高 tag 检查只在部署 job 取得并发锁后执行。GitHub API 不提供 CI run 的完整原始 ref，因此若同名分支与正式标签指向同一提交，自动模式会保守拒绝，手动模式仍由 artifact 的 `source.ref` 校验兜底。

### 9.2 一次性仓库配置（维护者执行）

1. **Pages Source**：Repository → Settings → Pages → Build and deployment → Source 选择 **GitHub Actions**。切换是平台发布源变更，可能短暂影响现有站点，不能保证零中断；切换前确认 `gh-pages` 历史提交 `174382cc125d6df6f8dce316ee99f763dac5bb89` 及当前线上 V0 状态可恢复。
2. **github-pages Environment**：保留或创建 `github-pages` environment；Deployment branches and tags 允许 `master`（用于限制部署工作流来源）。当前个人维护阶段不要求 required reviewers、不设置 wait timer、不添加 secrets。该分支限制保护的是 Deploy 工作流执行来源，**不能单独证明上游 artifact 来源可信**；artifact 与 CI 来源仍由 `prepare` 校验。
3. **Actions 权限**：确保仓库允许 GitHub Actions 创建 artifact 并调用 GitHub Pages；工作流自身保持 `permissions: {}` + job 级只读/最小权限（`prepare`：`contents: read`、`actions: read`；`deploy`：`contents: read`、`pages: write`、`id-token: write`）。不要添加 PAT、长期部署凭据或扩大 `contents: write`。
4. **Rulesets / 保护（推荐）**：建议保护 `master`（限制直接推送/删除与强制更新），并限制正式标签的创建、更新和删除；标签模式仅支持 glob/有限语法，不能表达完整 SemVer 正则，严格的 `[v]MAJOR.MINOR.PATCH` 校验由 Deploy 验证逻辑负责。建议将 `.github/workflows/ci.yml`、`.github/workflows/deploy.yml`、`scripts/deploy/**` 纳入审核保护；当前维护阶段不要求多级人工审批或 Environment 人工批准。若仓库已有更严格保护，保持不变，不要削弱。
5. **发布经验**：仓库既有发布标签均为 `v` 前缀（`v1.0.0`、`v0.5.1`、`v0.5.2` 等），Deploy 同时接受 `vMAJOR.MINOR.PATCH` 与 `MAJOR.MINOR.PATCH` 形式，但输入、Git tag 与 CI `head_branch` 必须使用同一个实际标签名；同一规范版本不得创建两个不同前缀的标签。
6. **不可变发行版（推荐）**：GitHub 文档说明可在 Repository → Settings → Releases 中选择 **Enable release immutability**（组织也可统一设置策略）；启用后仅对**之后发布的** Release 生效，正式 Release 的标签与资产发布后不可更改，并自动生成 release attestation。建议启用；本任务未登录仓库设置界面核实当前是否已提供/启用该选项，启用前以实际界面为准。

### 9.3 首次上线与历史 V0 站点迁移

1. 将包含本 CI/Deploy 契约的改动合并进 `master`，确认普通 `CI` 在 `master` 上通过，并确认 `Deploy` 工作流文件已在默认分支。
2. 完成 §9.2 的仓库配置：将 Pages Source 切换为 **GitHub Actions**，并确认 `github-pages` Environment 允许从 `master` 运行。切换发布源可能短暂影响当前历史 V0 站点，不能保证零中断；切换前确认 `gh-pages` 历史提交 `174382cc125d6df6f8dce316ee99f763dac5bb89` 可恢复。
3. 确认计划使用的发布标签尚不存在，且其目标提交包含本契约并通过 CI。若标签已存在，**不得重建、移动或删除**；先核实该 tag 指向的提交及其是否存在符合本契约的成功 CI run/artifact。当前 `v1.0.0` 指向 `5ef85f3`，CI run `49465061085` 失败且无 artifact，不能作为首个部署版本；也不要在 `v1.0.0` 仍存在时再创建同版本的 `1.0.0`。本轮已将 V1 版本同步提升到 `1.0.1`，首个新部署版本使用 `v1.0.1`。
4. 在包含该契约的发布提交上创建并推送新的发布标签（示例，由维护者执行；当前 V1 版本已同步提升为 `1.0.1`）：
   ```bash
   git tag -a v1.0.1 -m "OnePass 1.0.1"
   git push origin refs/tags/v1.0.1
   ```
5. 该 tag push 触发完整 CI。等待五个 job 全部成功；记录 CI run ID 与 artifact 名称 `dist-<run_id>-<run_attempt>`，确认 artifact 未过期。成功后 `workflow_run` 自动触发 Deploy；首次迁移不需要任何初始化参数。
6. 若自动部署没有触发、失败或不满足自动条件，在 Actions → **Deploy** → Run workflow 选择 `master`，输入正式标签与该次成功 CI 的 run ID 执行手动部署；手动部署仍执行所有 CI/artifact/tag 校验，但不受最高标签限制。
7. 部署成功后检查 Actions 日志中的部署 URL 与 `post-deploy` 探测结果；人工确认 `https://e-cloud.github.io/1pass/`、`/1pass/v1/`、`/1pass/v0/` 可访问，公开 `build-meta.json` 的 `version`、`commit`、`source.ref` 与本次 tag 一致。若部署成功但上线探测失败，工作流会报告 `Deployment completed, post-deployment verification failed.`，不会自动回滚，也不会声称线上未变；由维护者排查 CDN/Pages 状态。

### 9.4 创建新的正式版本

1. 确认待发布提交已在 `master`，版本一致性检查通过（推荐先运行 `npm run bump:version -- <版本>` 同步 `v1/package.json`、`v1/package-lock.json`、`APP_VERSION`、`App.vue`、根入口 pill、`extension/` 版本字段与扩展 E2E 夹具，再按需更新 README 与 docs 中的当前版本引用；脚本不修改文档与历史记录），且工作流与验证脚本未被绕过。
2. 创建并推送新的发布标签（示例，维护者执行；不要重复创建已存在的 tag；`v` 前缀与无前缀形式使用实际标签名，版本一致性以去掉 `v` 的版本号为准）：
   ```bash
   git tag -a v1.0.1 -m "OnePass 1.0.1"
   git push origin refs/tags/v1.0.1
   ```
3. CI 对 tag push 自动运行五个 job；成功后 Deploy 自动事件只有在目标 tag 是仓库当前最高合法正式标签、本次为 CI 首次 attempt，且来源/提交/artifact 校验全部通过时才会部署。若存在更高正式标签（即使其 CI 尚未成功），较低版本自动部署会跳过；可先处理更高标签，或由维护者手动部署该较低版本。同版本重复部署通过手动流程完成。
4. 不要通过强制移动标签、跳过 job 或重跑部分 job 来重发；CI 重跑本身不会自动上线。若需要重新部署，必须完整重新运行 CI（使五个 job 在当前 attempt 都实际成功并产生对应 artifact），再由维护者手动指定该 run ID。

### 9.5 手动补发（同版本或部署失败修复）

在 Actions → Deploy → Run workflow 中选择 `master`，只需填写：

- `tag`：已存在的实际发布标签（例如 `v1.0.1`；若仓库使用无 `v` 标签则填写实际标签名，不能自动转换）；
- `run_id`：该标签 push 对应的成功 CI run ID。

工作流会从指定 CI run 的当前最新 attempt 校验五个必要 job 与 artifact；若该 attempt 是部分重跑、资料缺失或 artifact 已过期，会明确失败，不会静默回退到旧 attempt。手动部署不比较最高标签，也不要求首次 attempt，但不会放宽标签、CI、job、artifact 或提交校验。手动输入值只会通过环境变量传入验证脚本，不拼接进 shell。

### 9.6 回滚到历史正式版本

1. 确认历史正式 tag 存在、对应 CI run 成功、artifact 仍在 90 天保留期内。
2. 检查并取消可能重新上线撤回版本的待执行 Deploy 任务（包括排队中的自动部署）。系统不查询线上版本、不维护历史最高部署或回滚黑名单；手动回滚不会阻止之后符合条件的自动部署。
3. Actions → Deploy → Run workflow：选择 `master`，输入历史 tag 与对应 CI run ID。手动部署不比较最高正式标签，但不会放宽标签、CI、job、artifact 或提交校验。
4. 部署成功后确认部署 URL 与 `build-meta.json`；同时注意 PWA 客户端边界：V1 Service Worker 不使用无条件 `skipWaiting`，新部署/回滚不会立刻替换所有已安装浏览器中的缓存版本，用户可能需要刷新/重开页面；`/v0/` 与 `/v1/` 同源共享 localStorage 但使用不同存储键，回滚服务端不会回滚用户本地配置或已安装的 Service Worker 缓存。
5. 如果 artifact 已过期或不存在，当前 Deploy 会失败；**不得**用本地重新构建或 GitHub Release ZIP 冒充原始 CI artifact。若仍在 GitHub 的工作流重跑允许窗口内，维护者可完整重新运行该 tag 的 CI 以生成新 attempt 的 artifact，再手动部署；超出保留期或重跑窗口后，当前流程不支持从 Release ZIP 直接恢复，只能以代码快照和新版本/新 CI 处理，且不应声称一定可通过重跑历史 CI 恢复。

### 9.7 长期归档（GitHub Release）

现有 `scripts/release/package.mjs` 生成的是包含 `site/`、`offline-v1/`、`offline-v0/`、`prebuilt-v0/`、`RECOVERY.md`、`version.json`、`SHA256SUMS.txt` 的离线发行包，目录结构与 Pages 部署根目录不同，**不能直接当作 Pages 回滚 artifact**。长期归档建议由维护者在 GitHub Release 中保存：

- `onepass-<version>-dist.zip`：从成功 CI run 下载的原始 artifact（根目录即站点根，含根入口、`v1/`、`v0/`、`build-meta.json`）；
- `build-meta.json`：从该 artifact 解出的构建来源元数据（不含 secrets；其内容来自 CI 上下文，仍需与 CI run/tag 核对）；
- `SHA256SUMS.txt`：至少记录上述 ZIP 与 `build-meta.json` 的 SHA-256，由维护者本地生成并复核。示例（Linux/macOS）：`sha256sum onepass-1.0.1-dist.zip build-meta.json > SHA256SUMS.txt`；PowerShell 可用 `Get-FileHash -Algorithm SHA256` 生成同等校验值。

建议流程：先创建 Draft Release（标签使用正式 tag），附加以上资产、核对 ZIP 哈希与 CI artifact digest 的来源记录后，再发布 Release；如启用不可变发行版，在发布前确认设置。归档资产只作长期保存与审计，**不会自动成为 Deploy 的输入**；GitHub Release 保存长期归档包不代表当前 Deploy 支持从 Release assets 部署，归档 ZIP 也不能替代原始 CI artifact 的可信来源。Deploy 只能使用 90 天保留期内、来自成功 CI run 的原始 artifact。不要为常规部署扩大工作流权限或添加 PAT/长期 secrets 来自动上传 Release。

### 9.8 运维与故障排查

- Deploy 的 `prepare` 在 `should-deploy=false` 时跳过下载/部署，记录跳过原因；`deploy` 的 final-check 在自动模式下可能因目标不是当前最高正式标签而跳过。检查日志中的 tag、CI run、attempt、artifact ID 与最终检查结果；不再查询线上 build-meta 或 GitHub Pages 状态作为部署前提。
- 任何 GitHub API 失败、分页读取失败、响应字段缺失/类型异常、tag 解引用失败、artifact digest 不匹配、artifact 过期或名称不唯一，均会阻断部署；禁止通过修改脚本默认值、添加 `force` 参数或忽略错误来绕过。
- 发布资格核验使用 GitHub API 的 run/job/artifact 元数据与部署验证脚本；workflow 路径按官方契约归一化（可带 `owner/repo/` 前缀与 `@ref` 后缀）。GitHub API 不提供 CI run 的完整原始 ref 字段，因此 `refs/tags/<tag>` 与 `refs/heads/<tag>` 的区分由 CI 写入 artifact 的 `source.ref` 结合实际 Git tag/API 提交联合验证，并由标签保护与 `master` 工作流保护作为信任边界。若同名分支与正式标签指向同一提交，自动模式保守拒绝，手动部署也必须通过 `source.ref` 校验。
- 手动部署输入的 `tag` 必须与 Git 中的实际标签名和 CI run 的 `head_branch` 完全一致，不能自动添加或去除 `v`。例如 `v1.0.1` 必须输入 `v1.0.1`；输入 `1.0.1` 会因不存在该标签或同名版本标签不一致而失败。当前 `v1.0.0` 的 CI run `49465061085` 已在 `static` 失败且无 artifact，`v0.5.2` 是 V0 版本（当前站点构建元数据 `version` 为 `1.0.1`），二者都不能部署当前站点；请按 §9.3 使用包含新契约且版本号同步的新发布标签。
- `actions/download-artifact` 的 `digest-mismatch: error` 失败属于完整性阻断；Actions artifact ZIP 的 SHA-256、站点内部文件哈希、GitHub Release ZIP 的 SHA-256 以及 Pages 重新封装后的 artifact digest 是不同封装层的哈希，不要混用。
