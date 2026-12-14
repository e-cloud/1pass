# OnePass V1 发行说明（Release）

> 本文记录 Modern V1 正式冻结后的发行事实、可复现构建/打包/验证流程、验证矩阵、离线恢复与回滚口径。
> 协议规范以 [`docs/PROTOCOL.md`](PROTOCOL.md)（`FROZEN`）为准，部署细节见 [`docs/DEPLOY_STRUCTURE.md`](DEPLOY_STRUCTURE.md)，发布前质量与门禁体系见 [`docs/CI.md`](CI.md)。

## 1. 版本与状态

| 项 | 值 |
| --- | --- |
| 协议状态 | **FROZEN**（`onepass-modern-v1`，正式冻结；审计与边界见 `docs/SECURITY_MODEL_V1.md`） |
| V1（Modern） | `1.0.0`，正式冻结协议实现，当前发布候选 |
| V0（Legacy） | `0.5.1`，冻结基线，仅缺陷修复，不演进 |
| 根入口 | 版本选择页（**无 Service Worker**，不加载 v0/v1 业务脚本） |
| Build ID | `mxnfby3e` |
| 发行包身份 | `release/onepass-0.5.1-mxnfby3e/`（包目录名沿用 V0 的 `v0Version` 口径，`0.5.1` 不是 V1 的版本号） |
| Tag | 本地标签 `v1.0.0` 指向发行快照 `5ef85f3`，`v0.5.1` 指向 Legacy V0 0.5.1 源码冻结提交 `5122607`（其 `v0/` 树与 `5ef85f3` 完全一致，`git diff 5122607 5ef85f3 -- v0` 为空）；两者均仅本地、未推送；线上验证待用户推送后回填 |

说明：V1 的版本号是 `1.0.0`；发行包目录名 `onepass-0.5.1-<buildId>` 中的 `0.5.1` 来自打包脚本使用的 `v0Version`，用于同时承载离线 v0 与 v1 两套产物，不代表 V1 版本。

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
| 根入口 E2E | 68/68 | `npm run test:root` |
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
- **V0（Legacy）恢复**：`offline-v0/` 与 `prebuilt-v0/` 是静态快照，放到 `<BASE>/v0/` 即可访问；v0 0.5.1 **没有**导入/导出/备份界面，配置只存在浏览器本地 localStorage，因此“恢复”只能是重新部署快照后按旧参数手工填写。v0 与 v1 算法不兼容，v0 已生成的密码不会迁移到 v1。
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
- **线上回滚**：若已发布到 gh-pages，可用上一版站点产物重新发布（发布前记录的旧提交为 `174382cc125d6df6f8dce316ee99f763dac5bb89`）；本轮未推送远端，线上回滚尚未实际演练。

### 推送与线上验收（由用户执行；本轮未执行）

推送到远端前请确认工作区干净、`HEAD` 为最终清理提交（或其后仅追加的文档校正提交）、本地 tag `v1.0.0` 指向发行快照 `5ef85f3`、`v0.5.1` 指向 `5122607`。按用户指令，本轮只做本地提交与本地 tag，**未推送**代码、tag 或 gh-pages：

```pwsh
# 1) 推送 master 与本地 tag（由用户执行）
git push origin master
git push origin v1.0.0
git push origin v0.5.1

# 2) 发布站点到 gh-pages（由用户按仓库方式执行；当前 gh-pages 旧提交为 174382cc）
#    需要发布的是 dist/ 的内容（根 index.html、app.js、styles.css、pwa.html、favicon.ico、build-meta.json + v1/ + v0/；根目录不生成也不注册 sw.js，旧根 SW 由入口页退役）

# 3) 线上只读验收：确认三个入口可达，并回填本节结果
#    https://e-cloud.github.io/1pass/
#    https://e-cloud.github.io/1pass/v1/
#    https://e-cloud.github.io/1pass/v0/
```

线上验收需覆盖（未执行前不得宣称已上线）：三入口返回 200 且资源完整；根入口不加载 v0/v1 业务脚本；V1 离线重载与生成冒烟；刷新后 Service Worker 注册/更新正常。执行完成后，在此处勾选并附上日期与提交号。

## 7. 未验证项与已知限制

- Android / iOS 真机未做完整短密码 E2E（JIT 与 WASM 行为需实测）。
- Safari / Firefox 全量 E2E 未覆盖（开发与验证以 Chromium 为主）。
- 非 SIMD 运行环境（旧 CPU/浏览器的 `no-simd` WASM 路径）未在真实设备上实测；构建与向量对两套目标同值，但缺真机运行证据。
- 屏幕阅读器为结构性检查，未做真实读屏软件全流程验证。
- 真实跨应用剪贴板粘贴（如 KeePass）为 **PARTIAL**：安全触发时序未在真实应用组合上复测，复制路径的浏览器拦截无法自动化。
- 根 PWA 正式安装、商店签名分发不在本轮范围；`/pwa.html` 仅为兼容跳转。
- gh-pages 线上验收未执行（未推送），待用户推送后回填结果。
- 本仓库的 CI 工作流已定义（触发器已配置）但本轮未启用远程运行；本地验证与 CI 定义等价，未在 GitHub Actions 上实际执行。

## 8. 版本与 Tag 口径

- `v1` = Modern `1.0.0`；`v0` = Legacy `0.5.1`（仅维护）。
- 标签 `v1.0.0` 指向**发行快照 `5ef85f3`**；`v0.5.1` 指向 V0 源码冻结提交 `5122607`（该提交的 `v0/` 树与 `5ef85f3` 一致）。两者均仅在本地；推送与线上发布由用户决定后执行（推送命令见本节上方）。
- 标记之后仅可能追加文档校正提交（不改协议、不改发行包与构建号），`v1.0.0` 仍指向 `5ef85f3` 的发行快照。
- 不再使用“冻结候选 / 不冻结”等状态措辞：协议已**正式冻结**，产物是**发行候选**，二者不矛盾。
