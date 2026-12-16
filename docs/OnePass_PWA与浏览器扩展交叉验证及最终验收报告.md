# OnePass PWA 与浏览器扩展交叉验证及最终验收报告

- 日期：2026-12-16（Asia/Shanghai）
- 任务依据：OnePass V1 PWA 与浏览器扩展最终交叉验证及技术收尾任务书
- 验证对象：本地生产模式 V1 PWA、GitHub Pages 已部署 V1 PWA、正式扩展 ZIP 解压安装后的 Chrome/Edge 扩展
- 结论摘要：**PASS（本轮自动化交叉验证通过；未发现 FAIL）**。最终产品侧修复 3 个扩展上下文失效边界缺陷；未修改冻结协议、历史黄金向量或既有密码输出。真实操作系统剪贴板、物理工具栏点击/快捷键等人工项按本轮范围记录限制，不冒充已完成。

## 1. 最终验证结论

本轮以实际运行验证而非源码推断完成交叉验证，最终测试对象与交付产物一致：

- **密码生成一致性**：本地最终生产 PWA（`1.0.1`，`buildId=mxpqbdhd`）与最终 ZIP 解压扩展在 Chrome、Edge 上共 **49/49 PASS**；线上已部署 PWA（`https://e-cloud.github.io/1pass/`，`1.0.1`，`buildId=mxorqanr`）与同一最终扩展共 **48/48 PASS**；线上 PWA 独立版本/黄金向量/配置导入项 **1/1 PASS**。
- **互操作与方案 B**：全局配置双向往返、非法配置拒绝、完整生成参数文件双向往返（含特殊 Site ID）及双 Salt 方案 B 在本地/线上 PWA × Chrome/Edge 全部 PASS。
- **运行时专项**：参数/配置失效、在途 Worker 失效、取消后立即重生成、popup 自动/手动模式切换、标签页切换/重定向、无 URL 时复制前复核、Web Locks 不可用降级、离线、生命周期、更新模拟和静态安全共 **13/13 PASS**（Chrome/Edge 各覆盖）。
- **扩展 E2E 最终对象**：最终解压目录上运行双浏览器 E2E，跳过 120 秒等待时为 41 PASS / 0 FAIL / 9 PENDING / 2 NOT-COVERED；随后在最终对象上单独实测 A17（Chrome 122.0 秒、Edge 122.8 秒）均 PASS，Edge A09 单测复跑 PASS，A25 外部 ZIP 校验 PASS，A26 最终门禁 PASS。合并后的剩余项仅为 A07 物理工具栏/快捷键人工项与 A18 真实系统剪贴板人工项。
- **回归与门禁**：V1 类型检查、扩展类型检查、扩展打包单测（5/5）及最终发行门禁 **13/13 套件 PASS**；V1 单元测试 67 项、V1 PWA E2E 104 项、冻结向量 660 项、根入口 E2E 70 项等均由门禁实际执行通过。
- **生产代码变化**：仅修复扩展 `GeneratePanel.vue` 的三类上下文失效边界并补充 `env.d.ts` 类型；未修改 `v1/` 源码、`onepass-modern-v1` 协议、历史黄金向量或既有密码输出。PWA 本轮未改代码，仅重建最终生产 `dist` 并重跑验证。
- **限制**：当前工作区相对基线提交 `5722215` 仍为未提交脏状态，未提交、未推送、未创建 Tag、未发布 Release、未修改线上部署；线上 PWA 对应当前基线 Tag `v1.0.1` 的构建，本地候选包含未提交源码，不能把基线 Commit 描述为完整本地发行源码。

## 2. 本地及线上验证环境、版本与构建标识

### 2.1 环境

- 系统：Windows 10（10.0.19045.6456，Asia/Shanghai）
- 浏览器：Google Chrome `159.0.8154.58`；Microsoft Edge `159.0.4402.55`
- 运行时：Node.js `v26.15.0`，npm `10.8.1`
- 自动化：复用仓库现有 `puppeteer-core`、CDP、冻结向量、PWA 测试辅助和扩展浏览器辅助；未新增浏览器测试框架

### 2.2 版本与构建标识

| 对象 | 版本 | 构建标识 | 源码/来源状态 | 验证方式 |
|---|---|---|---|---|
| 本地生产 PWA（最终） | `1.0.1`（V0 `0.5.2`） | `buildId=v1BuildId=mxpqbdhd`，`builtAt=2026-12-16T06:08:13.799Z` | 当前基线 `5722215` + 未提交工作区改动；最终 `npm run build` 产物 | 本地生产 `dist/`，双浏览器实机 |
| 线上 GitHub Pages PWA | `1.0.1`（V0 `0.5.2`） | `buildId=v1BuildId=mxorqanr`，`builtAt=2026-12-15T13:59:57.799Z` | `source.commit=5722215f72f305f848849beee77eabcdc6cdd5e1`，`ref=refs/tags/v1.0.1`，`runId=49557185491` | `https://e-cloud.github.io/1pass/`，双浏览器实机 |
| 最终扩展 ZIP 解压目录 | 扩展 `1.0.0`，Manifest V3，协议 `onepass-modern-v1` | ZIP SHA-256 `218b2ad0a3cee5c349d158fed34dc64aec1e67ff2330e32ac377d9418267615d`，18 个文件 | `packagedAt=2026-12-16T05:50:34.184Z`，`gitCommit=5722215...`，`gitDirty=true` | 解压到 `reports/extension/unpacked-final` 后加载真实扩展 |

- 本地 PWA 服务：测试进程在本机 loopback 临时端口提供 `/v1/` 生产构建；扩展从最终 ZIP 解压目录通过 CDP `Extensions.loadUnpacked` 加载。
- 线上 PWA：独立验证读取实际 `build-meta.json`，确认版本、构建标识与源码信息；本地与线上版本号同为 `1.0.1`，构建 ID 不同，密码输出与交换格式经实际跨端比较一致。
- 构建元数据：本地 `dist/build-meta.json` 与线上站点 `build-meta.json` 均为 `schemaVersion=2`，V1 入口均为 `/v1/`，V0 均为 `0.5.2`，Service Worker 命名空间分别为 `onepass-v1-mxpqbdhd` 与 `onepass-v1-mxorqanr`。
- 工作区状态：`HEAD=5722215f72f305f848849beee77eabcdc6cdd5e1`（master）；`git status` 有先前实施与本次验证产生的未提交修改和未跟踪文件；本轮未执行提交、推送、Tag、Release 或部署。

## 3. PWA 与扩展的密码一致性测试矩阵

### 3.1 方法

- 两端均通过真实运行 UI 和生成流程输入参数，由 PWA 生产构建与扩展最终 ZIP 解压目录各自实际派生，再逐字符比较最终密码；不以共享模块或源码相同替代运行一致性验证。
- 每个可独立验证的用例同时与冻结黄金向量或 `validation/stage1/reference/vectors` 中的独立参考值比较，避免两端共享代码造成相同错误而虚假一致。
- 双浏览器各自独立执行完整矩阵；本地最终构建与线上站点各执行一轮。矩阵结果：本地最终 **49/49 PASS**，线上 **48/48 PASS**（线上轮不重复独立在线版本自检项；该项在本地轮为 1 PASS）。

### 3.2 矩阵用例与结果

每个浏览器执行 17 个矩阵用例（16 个功能用例 + 1 个会话汇总用例），Chrome 与 Edge 共 34 项，本地最终与线上均全部 PASS：

| 用例组 | 覆盖内容 | 独立预期/判据 | 本地最终 | 线上 |
|---|---|---|---|---|
| `GV-001`、`PF-001` | 冻结正式黄金向量、配置指纹、默认规则、空账号 | `YFyzkdYua9m$Z6_p`；指纹 `F5C5-70C8-9E20` | 2 浏览器 PASS | 2 浏览器 PASS |
| `S5-LEN11`、`S5-UNICODE`、`S5-INTERLEAVED`、`S5-MASK-ONLY`、`S5-EXCEPTION-DIGITS`、`S5-REV-7-UNICODE` | 长度、Unicode、字符集顺序/必含字符、例外 Salt、轮换编号与账号边界 | 独立参考值分别为 `lE@tw7W2Bus`、`18UX2*vtOpNlsKke`、`hED$%d$67E3cB)68c2hf`、`$6KC0&$6i47!2EEIbc%E`、`293036797964`、`cmLbo*!l3vC1!tgN` | 2 浏览器 PASS | 2 浏览器 PASS |
| `FORM-REV7-UNICODE` | 普通表单账号、Revision 7、Unicode 主密码 | 与 `S5-REV-7-UNICODE` 独立值一致 | 2 浏览器 PASS | 2 浏览器 PASS |
| `FORM-MASTER-WS` | 主密码首尾空白保留 | 与无空白版本输出不同，两端一致 | 2 浏览器 PASS | 2 浏览器 PASS |
| `FORM-MASTER-COMBINING` | 主密码组合字符/预组合字符 | 依据冻结协议 NFC 归一后两端输出等价 | 2 浏览器 PASS | 2 浏览器 PASS |
| `EX-LEN1`、`EX-LEN128` | 例外参数长度 1/128、mask 边界、common72 | 两端与独立边界参考一致 | 2 浏览器 PASS | 2 浏览器 PASS |
| `EX-SITE-SPACES`、`EX-SITE-TRIMMED` | 完整参数文件 Site ID 首尾空白保留，与无空白对照 | 两端均原样保留；输出分别不同 | 2 浏览器 PASS | 2 浏览器 PASS |
| `FORM-MANUAL-SITE`、`PAIR-FORM-MANUAL-SITE-EXCEPTION` | 普通手动 Site ID 首尾空白 trim；手动 trim 与完整参数保留空白语义差异 | 两端语义一致且差异可复现 | 2 浏览器 PASS | 2 浏览器 PASS |
| `MATRIX-SESSION-<browser>` | 整个矩阵会话完整性、页面错误与请求边界 | 无未捕获错误、无第三方请求 | 2 浏览器 PASS | 2 浏览器 PASS |

### 3.3 域名与 Site ID 一致性

- 扩展 popup 使用真实 `activeTab` 自动识别当前标签页，以 V1 冻结 `modern-domain-v1` 规则生成 Site ID；PWA 使用自身自动模式对同一 URL 执行同一规则。两端比较 Site ID、确认状态和最终派生密码。
- 覆盖并通过：普通域名与多级子域、多级公共后缀、私有后缀、IDN 国际化域名（`bücher.de` 与 Punycode 写法）、`localhost`、IPv4、IPv4-mapped IPv6（`[::ffff:127.0.0.1]`）、端口/路径/Query/Fragment 忽略、主机大小写、公共后缀本身、未知内网后缀、`chrome://version` 受限页降级手动。
- 结果：Chrome、Edge 的本地最终与线上验证均 PASS；两端对确认规则（`localhost` 不需确认；IP、未知后缀等需确认；受限页面降级手动）一致。
- 环境限制：本机测试环境无法让 Node HTTP 服务在纯 `::1` 回环地址接受连接（`EACCES`/浏览器 `ERR_CONNECTION_REFUSED`），IPv6 字面量规则使用 IPv4-mapped IPv6 地址完成两端验证，未把纯 `::1` 记为已验证。
- 证据：`reports/extension/final-cross-local-final`（PASS=49）、`reports/extension/final-cross-online`（PASS=48）、`reports/extension/final-cross-local-final.log`、`reports/extension/final-cross-online.log`。

## 4. 全局配置及完整生成参数双向互操作结果

### 4.1 验证流程

- PWA 创建全局配置 A → 导出 → 扩展导入 → 两端生成并比较 → 扩展导出 → PWA 导入，重复两轮往返。
- 扩展创建全局配置 → 导出 → PWA 导入 → 两端生成并比较 → PWA 导出 → 扩展导入，重复两轮往返。
- 比较派生语义：Profile Salt、协议标识、域名规则、默认密码规则和配置指纹一致；导出文件可被对方导入；不要求不影响派生的元数据或序列化字节完全相同。
- 非法配置/非法文件/不支持协议/损坏内容导入：两端均拒绝，现有活动配置的 Salt、指纹与存储内容保持不变，不静默重置。
- 完整生成参数文件双向导出/导入：含特殊 Site ID（保留首尾空白，如 `"  exa mple.com  "`）、账号、轮换编号与例外密码规则；无活动配置时合法自包含文件可独立生成；完整参数导入不覆盖活动全局配置。
- 每个浏览器执行 `CONFIG-ROUNDTRIP-PWA-TO-EXT`、`CONFIG-ROUNDTRIP-EXT-TO-PWA`、`CONFIG-INVALID-REJECT`、`EXCEPTION-ROUNDTRIP-BIDIRECTIONAL` 共 4 项；Chrome/Edge 合计 8 项/轮，本地最终与线上均全部 PASS。

### 4.2 结果摘要

| 用例 | 验证点 | 本地最终（Chrome/Edge） | 线上（Chrome/Edge） |
|---|---|---|---|
| `CONFIG-ROUNDTRIP-PWA-TO-EXT-<browser>` | 两轮 PWA→扩展→PWA，Salt/规则/指纹不变，两轮密码一致 | PASS / PASS | PASS / PASS |
| `CONFIG-ROUNDTRIP-EXT-TO-PWA-<browser>` | 两轮扩展→PWA→扩展，Salt/规则/指纹不变，两轮密码一致 | PASS / PASS | PASS / PASS |
| `CONFIG-INVALID-REJECT-<browser>` | 多类非法配置显式拒绝，活动配置与指纹不被改写 | PASS / PASS | PASS / PASS |
| `EXCEPTION-ROUNDTRIP-BIDIRECTIONAL-<browser>` | 完整生成参数双向导入导出，特殊 Site ID/账号/Revision/规则保留，密码复现 | PASS / PASS | PASS / PASS |

补充验证：PWA 例外模式与扩展例外模式均只临时消费完整参数；离开页面、关闭扩展或退出例外模式后 B 参数不恢复；完整参数模式与普通手动表单的 Site ID trim/NFC 边界分别验证（见第 3、5 节）。证据与第 3 节相同。

## 5. 双 Salt 方案 B 验证结果

- 使用独立测试 Salt A（活动全局配置）与 Salt B（完整生成参数临时文件）；PWA 与扩展分别复现 A、B 对应密码，逐字符与独立参考/对方输出一致。
- 临时使用 B 前后：A 的 Profile Salt、默认规则、指纹和 A 的生成输出保持不变；B 不写入 `localStorage`/`chrome.storage.local`；关闭、重新打开页面或扩展后不恢复 B 临时状态。
- 无活动全局配置时，B 文件仍可独立生成密码；不污染存储、不改变后续配置状态。
- 每个浏览器执行 `SCHEME-B-PWA-AND-EXT`、`SCHEME-B-NO-ACTIVE-PROFILE` 共 2 项；本地最终与线上 Chrome/Edge 共 4 项/轮全部 PASS。未涉及 KDBX/KeePass 集成（本轮明确排除）。

证据：`reports/extension/final-cross-local-final`、`reports/extension/final-cross-online`。

## 6. 剩余技术核查及自动化验收结果

### 6.1 运行时专项（最终扩展，双浏览器）

执行 `scripts/extension/runtime-safety.mjs --browser=both --extension-dist=reports/extension/unpacked-final`，结果 **13 PASS / 0 FAIL**，报告 `reports/extension/final-runtime-safety.json`、日志 `reports/extension/final-runtime-safety.log`。

| 用例 | 核查内容 | 结果与关键证据 |
|---|---|---|
| `PARAM-INVALIDATION-chrome/edge` | 主密码、Site ID、账号/轮换、密码规则、配置变化；在途计算中修改参数；取消后立即重新生成；旧 Worker 延迟返回 | 两端 PASS；基础 Site/账号/主密码/规则变化均清结果；在途改参数压制旧结果并正确重生成黄金向量；取消后立即重生成无旧结果覆盖（约 0.45–0.57 秒完成） |
| `POPUP-CONTEXT-chrome/edge` | 自动/手动模式切换、标签页切换、计算期间重定向、复制前无法取得当前 URL、失效 activeTab | 两端 PASS；模式切换旧结果清除且保持/重读当前站点；标签页切换或重定向使旧结果不可用（popup 关闭或结果清除）；`chrome.tabs.query` 无 URL 时复制调用 0 次、结果清除并提示 |
| `LOCK-FALLBACK-chrome/edge` | Web Locks 不可用时读取与生成仍可用；设置页保存拒绝且不改写存储 | 两端 PASS；设置页提示“当前浏览器不支持 Web Locks，无法可靠协调配置写入”，存储不变；生成器仍可读取并生成黄金向量 |
| `OFFLINE-chrome/edge` | 扩展完全离线生成；PWA 完成初始加载后离线重开生成；在线/离线输出一致 | 两端 PASS；扩展离线黄金向量、无外部 HTTP 请求；PWA 离线黄金向量、离线重载成功、在线/离线输出一致 |
| `LIFECYCLE-chrome/edge` | 浏览器重启、扩展重新加载、卸载重装后配置保留与外部文件恢复 | 两端 PASS；区分重启、经扩展管理页开发者模式+重载按钮、以及卸载重装后从外部配置恢复三种路径；密码均复现黄金向量 |
| `UPDATE-chrome/edge` | 同一路径替换构建产物模拟扩展更新 | 两端 PASS；旧产物 `GeneratePanel-Q5XVgGfF.js` 更新为 `GeneratePanel-Ja9H3eFO.js` 后配置保留、更新前后黄金向量一致 |
| `STATIC-SAFETY` | 生产扩展权限/CSP/测试秘密/调试入口静态核查 | PASS；Manifest 仅 `activeTab`、`storage`，版本 1.0.0，文件 18，无 sourcemap、测试入口或黄金秘密；Worker/WASM 资源齐备 |

### 6.2 已有 E2E 对剩余边界的覆盖

- 最终解压目录上运行 `scripts/test-extension.mjs --browser=both --dist=reports/extension/unpacked-final --skip-slow`，结果 **41 PASS / 0 FAIL / 9 PENDING / 2 NOT-COVERED**（`reports/extension/final-e2e-cross/extension-e2e-summary.json`）。
- 在同一最终解压目录上单独按真实时间运行 `--only=A17 --slow-browser=both`：Chrome 122.0 秒、Edge 122.8 秒均 PASS，结果 120 秒后结果清除、复制入口消失、复制前检查不被绕过（`reports/extension/final-a17-both/extension-e2e-summary.json`）。
- Edge A09 在全量套件中因浏览器在 `history.pushState` 后关闭 action popup 记 PENDING；在最终解压目录上单独复跑 `--browser=edge --only=A09` **PASS**（`reports/extension/final-a09-edge/extension-e2e-summary.json`）；Chrome 全量 A09 PASS。A09 的安全属性（旧结果不可复制）由关闭 popup 与运行时 `POPUP-CONTEXT` 双重覆盖。
- 既有 A04–A06、A10–A16、A19–A21、A23、A24 在最终构建上均 PASS；A13/A14/A19 等对存储并发、损坏配置与不持久化约束的实际行为由 E2E 实际验证。
- Web Locks 降级源码核查结论：`extension/src/lib/extension-store.ts` 在没有 `navigator.locks` 时拒绝对配置的持久化写入，但允许读取和内存生成，符合“无锁时拒绝不安全写入”的简单安全策略，本轮无需修改。

### 6.3 安装、更新与恢复

- 正式 ZIP（18 文件）解压到 `reports/extension/unpacked-final` 后在 Chrome/Edge 实际加载运行；全部扩展 E2E、交叉矩阵、运行时专项均以该解压目录为对象。
- 生命周期专项分别验证浏览器重启、扩展重载、卸载重装+外部配置导入恢复；更新专项使用同一路径替换构建产物模拟更新。它们不等同于商店自动更新（本轮不处理商店上架及发布流程）。
- 最终门禁后生产 `dist` 已重建；本地 PWA 的最终交叉验证使用重建后的 `dist`（`mxpqbdhd`），不是 E2E 专用 `v1/dist-e2e`。

### 6.4 存储、离线与安全边界

- 持久化检查：PWA `localStorage` 与扩展 `chrome.storage.local` 均未保存主密码、密钥、生成结果、临时完整参数或 Salt B；扩展仅保存活动配置/必要备份；无 `storage.sync`、无内容脚本、无自动填充。
- 离线检查：扩展无远程请求且 Worker/WASM 离线生成通过；PWA 在加载并缓存后离线重开仍可生成；两侧输出与在线一致。
- CSP 与权限：扩展生产 manifest 仅 `activeTab`、`storage`，无 `scripting`/`tabs`/`clipboardRead`/`clipboardWrite` 等权限；扩展页 CSP 与设计方案一致，WASM 使用 `'wasm-unsafe-eval'` 且无内联脚本；静态秘密扫描无命中。
- 未将测试专用构建 `VITE_E2E=1` / `v1/dist-e2e` 当作生产产物；生产 `dist` 经 `dist`、`verify-production`、`prod-smoke` 等门禁检查无 E2E 调试钩子。

### 6.5 CI 触发覆盖审查

- 审查 `.github/workflows/extension-ci.yml`：它是独立工作流，`.github/workflows/deploy.yml` 的 `workflow_run.workflows` 仅包含 `CI`，因此扩展 CI 不参与且不阻塞 GitHub Pages 部署。
- 发现并修复触发路径遗漏：为 `push` 与 `pull_request` 两处同时补充 `v1/src/env.d.ts`、`v1/package.json`、`v1/package-lock.json`、`package-lock.json`、`scripts/test-extension.mjs`、`scripts/lib/extension-browser.mjs`、`scripts/lib/browser.mjs`；既有规则已覆盖 `extension/**`、`v1/src/crypto/**`、`v1/src/lib/**`、被扩展直接复用的 V1 组件/worker、`scripts/extension/**`、完整性和工作流自身。
- 本轮未在 GitHub 远端实际触发该工作流；本地等价构建、打包单元测试（5/5）、`ci:integrity`（27/27）及扩展 E2E 均已执行通过。

## 7. 发现的问题、根因及实际修复内容

### 7.1 产品侧缺陷（均最小修复）

| 编号 | 问题与复现 | 根因 | 实际修复 | 回归证据 |
|---|---|---|---|---|
| F1 | popup 已有结果时，自动模式与手动模式切换（即使当前有效 Site ID 文本相同）旧密码仍保留；自动→手动后生成仍按旧模式风险；手动→自动未重新读取当前标签页 | `GeneratePanel.vue` 的 `switchToManual`/`switchToAuto` 只改模式变量，未使旧结果失效；`switchToAuto` 未重读活动标签页；参数签名无法覆盖模式/标签页上下文身份 | 两种切换均调用 `invalidateResultOnly()` 清除旧结果与 Worker；`switchToAuto` 清站点/账号敏感状态后调用 `readActiveTab()`，再用 `handleTabChanged` 更新或保留；保持原手动值行为仅在明确手动模式 | `POPUP-CONTEXT-chrome/edge` PASS；E2E A09/A15 通过 |
| F2 | 保持 popup 打开时切换标签页或发生导航，旧结果可能继续显示/可复制；此前只在生成前和复制前查询活动标签页 | GeneratePanel 未监听 `chrome.tabs` 事件；popup 生命周期被浏览器保持时，无事件驱动重读上下文 | 在 `GeneratePanel.vue` 增加 `bindTabEvents`：监听 `tabs.onActivated`、`tabs.onUpdated`、`tabs.onRemoved`，通过 `refreshTabContext` 以 `compareSiteContext` 检查活动标签页/URL 语义；上下文不一致时 `handleTabChanged` 清空输入与结果；组件卸载解绑，防止 disposed/加载中/非 popup/非自动模式误触发 | `POPUP-CONTEXT-chrome/edge` PASS；E2E A09/A16 通过 |
| F3 | 自动模式下生成计算期间目标标签页发生重定向/切换，计算完成后旧上下文结果仍可能显示 | `runDerive` 只在调用 Worker 前核对一次活动标签页，未在 Worker 返回后、写入结果前再次核对 | `runDerive` 在派生返回且请求代际仍有效后，如为 popup 自动模式，重新 `readActiveTab()` 并 `compareSiteContext`；上下文变化时 `handleTabChanged` 并返回，不展示旧结果；原有复制前复核继续保留 | `POPUP-CONTEXT-chrome/edge` 中重定向/无 URL 子项 PASS；A17 复制前检查 PASS |
| F4 | 扩展类型检查缺少新增 tabs 事件声明 | 修改 F2 后 `chrome.tabs` 事件类型未在 `extension/src/env.d.ts` 声明 | 补充 `ChromeTabEvent` 及 `tabs.onActivated/onUpdated/onRemoved`、TAB 状态常量声明；`npm --prefix extension run typecheck` 与生产构建通过 | 类型检查、构建、E2E 均通过 |

- 源码改动文件：`extension/src/components/GeneratePanel.vue`、`extension/src/env.d.ts`。
- 本轮未修改冻结协议、域名规则、黄金向量、V1 PWA 源码；未改动 `extension/src/lib/extension-store.ts`（核查后确认其无锁拒绝写入逻辑已正确）。
- 测试基础设施修复（不属于产品缺陷）：`scripts/extension/e2e/pwa.mjs` 补充浏览器参数/视图准备（`setAccountRevision` 前准备生成视图、导入等待指纹）；`scripts/lib/browser.mjs` 支持传入指定可执行文件/headless 选项；新增/修正 `scripts/extension/cross-validation.mjs` 与 `scripts/extension/runtime-safety.mjs`；Edge 扩展管理页使用 `dev-switch` 与 `edge-card` 的 `fluent-button` 重载；域/IDN 测试使用本机代理绕过、host-resolver 规则、映射 IPv6 与 URL 规范化比较；主密码组合字符测试按冻结协议修正为 NFC 等价预期。
- CI 配置修复：`.github/workflows/extension-ci.yml` 补充遗漏触发路径（见 6.5）。

## 8. V0/V1 回归及扩展最终测试结果

### 8.1 扩展最终 E2E 与专项

- 最终解压扩展双浏览器 E2E（`--skip-slow`）：41 PASS、0 FAIL、9 PENDING、2 NOT-COVERED；其中 PENDING 为 A07/A18 人工项（各两端）、A17（当场被跳过）、A25（脚本外部项）及 Edge A09（浏览器关闭 popup）；NOT-COVERED 为 A26（脚本外部门禁）。
- 独立补跑后：A17 Chrome/Edge 实测 PASS；Edge A09 单测 PASS；A25 ZIP 打包/校验/解压并在解压目录跑 E2E PASS；A26 由最终门禁 PASS。合并后 A01–A26 中仅 A07、A18 保留人工/范围外状态。
- 运行时专项 13/13 PASS（见 6.1）。
- 类型检查与打包单测：`npm --prefix extension run typecheck` PASS；`npm run test:extension:package` 5/5 PASS。

### 8.2 最终发行门禁（13 套件）

`node scripts/release/final-gate.mjs` 结果 **全部通过**（`reports/Stage5_FinalClosure/gate-results.json`、`reports/extension/final-gate.log`），其中包括：

| 套件 | 结果/规模 |
|---|---|
| V1 unit（`test-stage4-core` + `derive-gate` + `test-exception` + `stage5-store`） | PASS（25 + 11 + 13 + 18 = 67 项） |
| V1 PWA E2E（`v1/dist-e2e`，`VITE_E2E=1` 专用测试构建） | PASS，104 项 |
| 冻结向量（`verify-vectors.mjs`） | PASS，660 项检查，0 失败 |
| 完整性（`check-integrity.mjs`） | PASS，27 项 |
| 生产产物校验（`verify-dist.mjs`） | PASS，31 项；53 个文件，无 sourcemap/E2E 钩子 |
| 生产验证（`verify-production.mjs`） | PASS |
| 根入口 E2E（`test-root.mjs`） | PASS，70 项 |
| 生产冒烟（`test-prod-smoke.mjs`） | PASS，11 项 |
| 静态生产页（`test-static-prod.mjs`） | PASS，15 项 |
| 离线恢复（`test-offline-recovery.mjs`） | PASS，5 项 |
| PWA 更新（`test-pwa-update.mjs`） | PASS，13 项 |
| 系统剪贴板（PWA，`test-clipboard.mjs`） | PASS，6 项（仅 PWA 页，不覆盖扩展真实 OS 剪贴板，见第 10 节） |
| 生产截图（`test-prod-screens.mjs`） | PASS，6 项 |

另单独执行：`npm --prefix v1 run typecheck` PASS、`npm --prefix extension run typecheck` PASS、`npm run test:extension:package` 5/5 PASS、`npm run build` 成功生成最终 `dist`（53 文件 / 1089.8 KiB）。

### 8.3 A01–A26 本轮更新状态

状态口径：PASS=本轮实际运行验证通过；PARTIAL=自动化部分通过但仍有明确人工/范围外分支；OUT OF SCOPE=本轮任务明确排除；FAIL=实际失败；NOT TESTED=未执行。初始人工体验验收来自此前用户确认，不替代本轮 Agent 的自动化结果。

| 编号 | 验收项 | 本轮状态 | 说明/证据 |
|---|---|---|---|
| A01 | 正式密码黄金向量一致 | PASS | 双浏览器双端 `GV-001` 一致 `YFyzkdYua9m$Z6_p`（矩阵、E2E、门禁） |
| A02 | 正式配置指纹一致 | PASS | `PF-001` / 指纹 `F5C5-70C8-9E20`，双端一致 |
| A03 | V1 域名解析语料一致 | PASS | 双端复用 V1 规则；DOMAIN 用例与 E2E A03 通过 |
| A04 | 普通手动输入与 PWA 一致 | PASS | `FORM-MANUAL-SITE`、`PAIR-FORM-MANUAL-SITE-EXCEPTION` 双浏览器 PASS |
| A05 | 完整参数文件准确复现 | PASS | `EXCEPTION-ROUNDTRIP-BIDIRECTIONAL` 双浏览器及线上 PASS |
| A06 | 默认及特殊密码规则一致 | PASS | `S5-*`、`EX-LEN1/128`、规则用例双浏览器 PASS |
| A07 | 真实工具栏点击与快捷键 | **PARTIAL** | CDP `Extensions.triggerAction` 与 activeTab 自动化通过（A07 证据含按钮同行/单行/高度 25.25px）；物理工具栏点击、物理快捷键及不支持页人工提示仍需人工，本轮不重复人工 UI 验收；E2E A07 仍列 PENDING 人工 |
| A08 | 受限页面手动生成 | PASS | 受限页/无法取 URL 降级手动；E2E A08 与域用例通过 |
| A09 | 相关标签页或站点变化使旧结果失效 | PASS | Chrome 全量 PASS；Edge 全量因浏览器关闭 popup 记 pending，最终解压目录单测 Edge A09 PASS；`POPUP-CONTEXT` 双端通过 |
| A10 | PWA 与扩展配置双向导入导出 | PASS | 两端配置往返两轮，双浏览器/线上 PASS |
| A11 | 无活动配置时完整参数临时生成 | PASS | `SCHEME-B-NO-ACTIVE-PROFILE` 双端 PASS |
| A12 | 双 Salt 方案 B 不污染配置 A | PASS | `SCHEME-B-PWA-AND-EXT` 双端/线上 PASS，A 指纹和密码不变，B 不落盘 |
| A13 | 损坏配置及非法文件安全拒绝 | PASS | `CONFIG-INVALID-REJECT` 与 E2E A13 PASS，存储不被覆盖 |
| A14 | 两个设置页的陈旧写入冲突 | PASS | Web Lock + 版本/令牌冲突 E2E A14 PASS；无锁写入拒绝亦验证 |
| A15 | 配置变化期间旧结果失效 | PASS | E2E A15、`PARAM-INVALIDATION` 双端 PASS |
| A16 | Worker 成功、失败、取消、关闭清理 | PASS | E2E A16、`PARAM-INVALIDATION` 取消/延迟返回双端 PASS |
| A17 | 120 秒结果过期及复制前检查 | PASS | 最终构建上 Chrome 122.0 秒、Edge 122.8 秒实测通过（`final-a17-both`） |
| A18 | 实际系统剪贴板复制 | **OUT OF SCOPE（本轮）/ PARTIAL 历史** | 本轮任务明确排除真实操作系统剪贴板写入与外部粘贴；既有 E2E 仍验证 `writeText` 收到黄金密码且 resolve、模拟失败提示路径；当前自动化会话读系统剪贴板不可用，人工粘贴未执行 |
| A19 | 无主密码、主密钥或结果持久化 | PASS | E2E A19、runtime 静态/存储检查与方案 B 存储检查 PASS |
| A20 | Manifest 权限与 CSP | PASS | E2E A20、`STATIC-SAFETY`、静态安全扫描 PASS；仅 activeTab/storage |
| A21 | 完全离线生成 | PASS | E2E A21、`OFFLINE-chrome/edge`（扩展与 PWA 离线）PASS |
| A22 | Chrome、Edge 分别实际安装验证 | PASS（自动化加载） | 双浏览器 CDP `Extensions.loadUnpacked` 与生命周期/卸载重装恢复 PASS；不重复物理 GUI 点击烟测 |
| A23 | 配置更新、重装及外部文件恢复 | PASS | E2E A23、`LIFECYCLE`/`UPDATE` 双端 PASS；商店更新不在范围 |
| A24 | 扩展 UI、键盘操作及基本可访问性 | PASS（自动化） | E2E A24（标签、焦点、aria-live、键盘 Enter、布局）双端 PASS；人工视觉/读屏复核不重复（初始体验已有确认） |
| A25 | 正式扩展安装包完整性 | PASS（外部） | 最终 ZIP 打包、metadata SHA/清单 18 文件、解压、解压目录双浏览器 E2E 全部通过 |
| A26 | V0/V1 既有行为及门禁回归 | PASS（外部） | 最终门禁 13/13、V1 typecheck、扩展 typecheck、打包单测 5/5 全通过 |

## 9. 最终产物信息及 SHA-256

### 9.1 扩展发行候选 ZIP

- 路径：`release/onepass-extension-chromium-1.0.0.zip`
- 大小：`216824` 字节；文件数：`18`
- SHA-256：`218b2ad0a3cee5c349d158fed34dc64aec1e67ff2330e32ac377d9418267615d`
- 元数据：`release/onepass-extension-chromium-1.0.0.json`；`packagedAt=2026-12-16T05:50:34.184Z`；`version=1.0.0`；`manifestVersion=3`；`protocol=onepass-modern-v1`；`domainRule=modern-domain-v1`；`gitCommit=5722215f72f305f848849beee77eabcdc6cdd5e1`；`gitDirty=true`；`node=v26.15.0`
- 解压验证目录：`reports/extension/unpacked-final`（18 文件，由最终 ZIP 实际解压；最终交叉验证、运行时专项、E2E 均以此为测试对象）
- 关键文件：`manifest.json`、`popup.html`、`options.html`、`generator.html`、`assets/GeneratePanel-Ja9H3eFO.js`、`assets/worker-BUSDWEAF.js`、`assets/simd-D3K7xn2B.wasm`、`assets/no-simd-ByNQZFmN.wasm`、4 个图标；无 sourcemap、无测试文件/测试秘密。
- 产物权限/边界：Manifest V3，`permissions=["activeTab","storage"]`，`minimum_chrome_version="102"`，无后台 service_worker、无 content_scripts、无 host_permissions、无外部连接。

### 9.2 PWA 生产产物

- 本地最终生产 `dist/`：`version=1.0.1`，`buildId=v1BuildId=mxpqbdhd`，`v0Version=0.5.2`，`builtAt=2026-12-16T06:08:13.799Z`，Service Worker `onepass-v1-mxpqbdhd`，53 个文件 / 1089.8 KiB。
- 线上已部署 PWA：`https://e-cloud.github.io/1pass/`；`version=1.0.1`，`buildId=v1BuildId=mxorqanr`，`builtAt=2026-12-15T13:59:57.799Z`，源码 `5722215...`（`refs/tags/v1.0.1`，run `49557185491`）；本轮未做部署、未改线上版本。
- 本地与线上版本号相同但构建 ID 不同；原因是本地为当前未提交源码的生产重建，线上为基线提交的既有部署。二者密码、互操作与方案 B 结果经实际双端验证一致。

### 9.3 验证报告与日志索引

| 内容 | 路径 |
|---|---|
| 本地最终 PWA × 最终扩展交叉验证（49 PASS） | `reports/extension/final-cross-local-final`、`reports/extension/final-cross-local-final.log` |
| 线上 PWA × 最终扩展交叉验证（48 PASS） | `reports/extension/final-cross-online`、`reports/extension/final-cross-online.log` |
| 运行时安全/生命周期/离线/静态专项（13 PASS） | `reports/extension/final-runtime-safety.json`、`reports/extension/final-runtime-safety.log` |
| 最终扩展 E2E 双浏览器（skip-slow） | `reports/extension/final-e2e-cross/extension-e2e-summary.json`、`reports/extension/final-e2e-cross.log` |
| A17 真实 120 秒双浏览器复验 | `reports/extension/final-a17-both/extension-e2e-summary.json`、`reports/extension/final-a17-both.log` |
| Edge A09 最终对象单独复验 | `reports/extension/final-a09-edge/extension-e2e-summary.json`、`reports/extension/final-a09-edge.log` |
| 最终发行门禁（13/13 套件） | `reports/Stage5_FinalClosure/gate-results.json`、`reports/extension/final-gate.log` |
| 最终构建/类型检查/打包单测 | `reports/extension/final-root-build.log`、`reports/extension/final-runtime-build.log`、`reports/extension/final-v1-typecheck.log`、`reports/extension/final-extension-typecheck.log`、`reports/extension/final-extension-package-tests.log` |
| 最终扩展 ZIP 打包与校验 | `reports/extension/final-package-runtime.log`、`reports/extension/final-verify-ext-runtime.log` |

## 10. 未覆盖事项、明确排除事项及剩余风险

### 10.1 本轮未覆盖或无法完整自动化的项目

| 项目 | 本轮状态 | 说明 |
|---|---|---|
| A07 物理工具栏点击、物理快捷键、不支持页面人工提示 | PARTIAL / 人工 | 自动 CDP `Extensions.triggerAction`、真实 activeTab、popup 自动模式及按钮布局已验证；物理点击/快捷键未做，不重复人工 UI 验收 |
| A18 真实系统剪贴板写入与外部应用粘贴 | OUT OF SCOPE（本轮） | 任务明确排除真实 OS 剪贴板写入、外部粘贴、历史/同步安全；既有自动化仅证明传参正确、`writeText` resolve 与失败提示；当前自动化桌面会话无法读取系统剪贴板，人工粘贴未执行 |
| 纯 `::1` IPv6 回环服务 | 未验证 | 本机 Node 绑定/浏览器访问受限；使用 IPv4-mapped IPv6 验证 IPv6 字面量/确认与两端一致性 |
| Edge A09 全量套件同源路径分支 | 自动记录 PENDING | 浏览器在全量路径变化时关闭 action popup；单独复跑 PASS，且关闭 popup 本身不会让旧结果可复制 |
| 扩展商店安装/自动更新/卸载 GUI | NOT TESTED / OUT OF SCOPE | 更新使用同路径替换构建产物模拟；生命周期用独立 profile 与重装恢复验证；不处理商店上架、企业签名、发布流程 |
| 浏览器 102 等最低版本全量兼容 | NOT TESTED / OUT OF SCOPE | Manifest 声明 `minimum_chrome_version=102` 是 API 下限，不宣称覆盖历史 Chromium 大规模兼容 |
| 远端 GitHub Actions 实际运行 | 未触发 | 本轮只修改工作流触发路径并本地核查；未 push，不冒充远端 CI 已运行 |
| OS 层面断网/系统重启 | 未单独执行 | 使用浏览器/测试上下文断网、HTTP 观测与进程重启模拟，非物理拔网/系统重启 |

### 10.2 明确排除范围（按任务书）

- KeePass、KeePassXC、KDBX 及相关客户端集成或恢复演练
- 真实操作系统剪贴板外部粘贴、历史记录、剪贴板同步安全
- 重复开展已初步通过的人工 UI 体验验收
- 自动填充、自动登录、后台主密码缓存
- 新增扩展权限（包括为扩展增加 clipboardRead/Write 等）
- Firefox、Safari、Android 浏览器扩展适配
- 历史 Chromium 版本大规模兼容性测试
- 浏览器商店上架、企业级发布及供应链安全体系

### 10.3 剩余风险与保留事项

- **工作区未提交**：本地最终 ZIP 与本地 PWA 构建包含未提交源码；基线提交 `5722215` 只对应线上已部署版本与部分既往实现。正式发布前必须先提交并确认线上/本地构建同源。
- **构建可复现性**：`buildId`、时间戳与 ZIP 打包时间使字节级制品不同；本报告以密码语义、协议格式、文件清单校验和哈希为准，不要求本地/线上字节相同。
- **测试环境依赖**：剪贴板、物理工具栏/快捷键、浏览器 UI 弹窗关闭时机受 Windows 桌面会话和浏览器行为影响；这些项目未被自动化结果冒充为通过。
- **安全边界**：扩展不防护恶意网页钓鱼、系统级剪贴板攻击、已妥协浏览器或本地账号；`chrome.storage.local` 非加密，设计仅保存非秘密配置，已按边界检查并通过。
- **未改动协议与输出**：冻结向量、协议标识、域名规则未变化；若未来修改共享模块，必须重新执行本报告中的交叉矩阵、方案 B、门禁和扩展打包验证。

## 11. 是否满足本轮最终技术验收条件

**满足本轮最终技术验收条件（自动化交叉验证范围）**：

1. 本地生产 PWA 与最终扩展 ZIP 解压目录在 Chrome/Edge 真实 UI 链路中通过全部 49 项交叉验证；线上已部署 PWA 与同一扩展通过 48 项（构建标识、版本、源码元数据已记录且版本一致）。
2. 全局配置双向互操作、完整生成参数双向互操作、双 Salt 方案 B 全部通过；非法配置拒绝且不覆盖，B 不持久化，无活动配置时 B 可独立生成。
3. 运行时安全与生命周期专项 13/13 PASS，无实际 FAIL；发现的产品侧 3 个上下文失效缺陷已最小修复并在最终 ZIP 解压产物上回归通过。
4. 最终扩展 E2E 无 FAIL；A17 双浏览器真实 120 秒通过；A09 Edge 单测通过；A25 最终 ZIP 校验/解压/解压目录测试通过；A26 最终门禁 13/13 通过；V0/V1、黄金向量、完整性、生产冒烟、静态 CSP、离线恢复等均 PASS。
5. 未修改冻结协议、历史黄金向量或既有密码输出；未擅自推送、打 Tag、发布 Release 或更新线上部署。

**保留条件（不构成本轮自动化技术结论失败，但正式发行前必须处理）**：

- A07 物理工具栏/快捷键人工项、A18 真实系统剪贴板外部粘贴按范围未完成；不能把此前人工体验当作本轮重新完成的人工验收。
- 当前工作区仍未提交；正式发行前需提交并重建确认最终源码与制品对应关系，且由授权人员决定是否推送、打 Tag 和发布。
- 扩展 ZIP 为未打包浏览器商店签名的本地发行候选，不是商店签名包；上线商店或企业分发需另行完成签名、商店审核及发布流程。

**结论：本轮最终交叉验证 PASS（自动化），无 FAIL；在明确保留人工项与未提交状态的前提下，可作为后续正式发行审批的技术验收依据，不自动等同于生产发布。**
