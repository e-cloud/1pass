# OnePass 浏览器扩展实施与验收总结

> 日期：2026-12-16（Asia/Shanghai）  
> 实施依据：本次实施与验收任务书（阶段 0–3）、`docs/OnePass_浏览器扩展设计方案.md`、`docs/PROTOCOL.md`、`docs/Technical_Design.md`、`docs/RELEASE.md`。  
> 基线：源码 commit `5722215f72f305f848849beee77eabcdc6cdd5e1`（V1 `1.0.1`、V0 `0.5.2`、根 `2.0.0`）；本次改动保留在工作树中，未提交、未推送、未改标签。  
> 结论：**已完成本地发行候选**（可安装 ZIP、自动化/外部验证、V0/V1 回归均通过）；**尚未达到最终正式发行通过条件**，A07（物理工具栏/快捷键）与 A18（真实系统剪贴板外部粘贴）仍为待人工验收项，详细见 §F。
>
> 后续最终交叉验证与收尾结果（含本地/线上 PWA × 最终扩展验证、运行时专项、最终 ZIP SHA-256 与本轮 A01–A26 更新状态）见 [`docs/OnePass_PWA与浏览器扩展交叉验证及最终验收报告.md`](OnePass_PWA与浏览器扩展交叉验证及最终验收报告.md)。

## A. 实施结果

### A.1 实际新增功能

- Chromium Manifest V3 扩展（Chrome/Edge）及工具栏 Popup：当前标签页自动站点识别、手动标识、临时密码规则/账号标识/轮换编号、主密码输入、本地一次性 Dedicated Worker 派生、结果遮蔽/显示/复制、取消、120 秒有效期及上下文/配置变化失效。
- 独立设置页 `options.html`：活动全局配置创建、与 V1 双向兼容的全局配置导入导出、配置指纹显示、默认规则维护、替换/移除前备份、损坏配置显式处理与本地备份下载；所有持久写操作使用同一个 Web Lock 并对操作开始版本做校验。
- 独立完整生成页 `generator.html`：手动 Site ID 生成、完整生成参数（例外参数）文件导入/导出、无活动配置时临时生成、方案 B 临时导入（Salt B 自包含生成）。
- 扩展存储：仅使用 `chrome.storage.local` 保存一份活动全局配置与必要备份；不使用 `storage.sync`，不使用扩展页面 `localStorage`，不持久化主密码、主密钥、生成结果、完整 URL、临时站点/账号输入、临时完整参数或 Salt B。
- 其他：扩展图标、`_execute_action` 可改快捷键、审计过的 Manifest CSP、独立 Vite 构建、扩展 ZIP 打包/校验脚本、独立 CI 工作流、安装/使用/恢复说明与设计文档更新。

### A.2 首版未实施功能

自动填充/自动登录、网页 DOM 注入、Content Script、后台主密码或主密钥缓存、后台 Service Worker、Offscreen Document、Native Messaging、KeePass/KDBX 读写、浏览器密码库、网站/密码生成历史、多活动配置管理、PWA 与扩展自动同步、云同步、主密码生成器等辅助工具集、V0 扩展兼容、Firefox/Safari/Android 浏览器扩展、商店安装链接与 GitHub Pages 根入口改动。

### A.3 最终目录结构（新增/相关部分）

```text
extension/
├── manifest.json
├── popup.html / options.html / generator.html
├── public/icons/                  # 16/32/48/128 图标
├── src/
│   ├── popup/PopupApp.vue
│   ├── options/OptionsApp.vue
│   ├── generator/GeneratorApp.vue
│   ├── components/GeneratePanel.vue
│   ├── lib/{extension-store.ts,site.ts,download.ts}
│   ├── style.css / env.d.ts
│   └── proto/main.ts              # 阶段 0 原型页脚本，仅用于 dist-proto，不在正式 ZIP
├── verify.html                    # 阶段 0 原型页，仅用于 dist-proto，不在正式 ZIP
├── package.json / package-lock.json / tsconfig.json / vite.config.ts
scripts/
├── test-extension.mjs             # 扩展 Puppeteer E2E
├── test-extension-proto.mjs       # 阶段 0 平台验证
├── lib/extension-browser.mjs      # CDP 扩展加载/action popup 适配
├── extension/e2e/{fixtures.mjs,pwa.mjs}
└── extension/{package-extension,verify-extension-package,extension-package,extension-package.test}.mjs
.github/workflows/extension-ci.yml # 独立扩展 CI
docs/BROWSER_EXTENSION.md           # 安装、使用、恢复与方案 B
docs/OnePass_浏览器扩展设计方案.md # 实施核对（§17）
docs/OnePass_浏览器扩展实施与验收总结.md
```

### A.4 实际使用的权限

正式 ZIP 内 `manifest.json` 的权限与相关字段：

- `permissions`: `["activeTab", "storage"]`。
- 无 `host_permissions`、`tabs`、`scripting`、`clipboardRead`、`clipboardWrite`、`downloads`、`webRequest`、`cookies`、`history`、`nativeMessaging`、`offscreen` 等权限；无 `background`、`content_scripts`、`externally_connectable`、`web_accessible_resources`。
- `action.default_popup` 为 `popup.html`；`options_ui.page` 为 `options.html`；`commands._execute_action` 的建议快捷键为 `Ctrl+Shift+Y`（macOS `Command+Shift+Y`），用户可自行修改。
- `minimum_chrome_version`: `102`（按实际使用 API 确定的声明下限；完整兼容仅验证到测试版本）。
- `content_security_policy.extension_pages`: `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`。

## B. 代码共享情况

- **直接复用的 V1 模块**：`v1/src/crypto/protocol.mjs`、`v1/src/crypto/kdf.mjs`、`v1/src/crypto/domain.mjs`（经 `domain.ts`）、`v1/src/lib/domain.ts`、`v1/src/lib/policy.mjs`、`v1/src/lib/exception.mjs`、`v1/src/lib/argon2.ts`、`v1/src/worker.ts`、`v1/src/lib/profile.ts` 的纯配置模型/校验/指纹/导入导出函数、`v1/src/components/PolicyEditor.vue`、`v1/src/components/Icon.vue`、`v1/src/style.css`。扩展不引用 V1 的 `state.ts`、`App.vue`、PWA Service Worker 或 `localStorage` 存储函数。
- **实际抽取的共享纯函数**：在 `v1/src/lib/exception.mjs` 新增 `buildExceptionDocument(params, appVersion?)`，统一组装完整生成参数的 9 键 JSON；扩展与 V1 `GenerateView.vue` 调用同一函数，避免各维护一套格式。
- **修改过的 V1 文件及必要性**：
  - `v1/src/lib/exception.mjs`：新增并导出 `buildExceptionDocument`（格式共享）。
  - `v1/src/components/GenerateView.vue`：完整参数导出改用共享函数（行为不变）。
  - `v1/src/env.d.ts`：为 `*.mjs` 模块补充该函数类型声明（类型检查）。
  - `v1/scripts/test-exception.mjs`：新增 4 条共享函数测试（键集合/键序/空白保留/入参不修改）。
- **协议不变**：未修改冻结协议、Argon2id 参数、黄金向量、域名规则、V1 历史密码输出或 V0 行为；V1 类型检查、67 项单元测试、104 项 PWA E2E 及 13/13 发行门禁均通过（见 §E）。

## C. 平台验证

- **实际浏览器版本**：Chrome `159.0.8154.58`；Microsoft Edge `159.0.4402.55`（2026-12-16 本机验证）。声明下限 `minimum_chrome_version=102`，尚未在 102 或更早版本做完整扩展兼容验证，因此不作完整兼容声明。
- **CSP / Worker / WASM**：Manifest CSP 被 Chrome 与 Edge 接受；正式构建把 `worker-*.js`（16416 字节）、`simd-*.wasm`（4416 字节）与 `no-simd-*.wasm`（3667 字节）全部随包交付；实际扩展页面中一次性 Dedicated Worker 可启动并加载本地 WASM，GV-001 在两端通过（A01/A20）。测试了动态内联脚本与内联事件处理器在当前 CSP 下被阻止。
- **activeTab / 工具栏**：阶段 0 与最终 E2E 均使用 CDP `Extensions.loadUnpacked` 加载真实扩展目录，并通过 `Extensions.triggerAction` 触发 action popup、验证 activeTab 下取得当前 HTTP(S) 标签页 URL 并自动生成 Site ID；物理鼠标点击工具栏与物理快捷键属于待人工验收项（A07）。
- **Web Locks / Storage API**：`chrome.storage.local` 正常读写；`navigator.locks` 可用，A14 两设置页陈旧写入冲突通过；`storage.local.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"})` 在阶段 0 两端验证通过；Web Locks 不可用时的读写降级也已实现并列出边界。
- **剪贴板与文件操作**：`navigator.clipboard.writeText` 由用户点击触发；A18 自动化验证扩展传入的文本等于黄金密码且写入 Promise resolved，但当前自动化桌面会话的系统剪贴板无法被 PowerShell/.NET 读取，故真实系统剪贴板写入与外部应用粘贴仍需人工验收。文件导入（文件选择器控件）与 Blob 下载在 A10/A13/A23 自动化中通过；原生文件选择对话框与下载保存 UI 的操作需人工查看。
- **格式与平台范围**：首版只支持 Chromium 桌面扩展；Firefox、Safari、Android 浏览器扩展未实现。

## D. 密码兼容性

- **正式黄金向量**：A01 在实际 Chrome/Edge 扩展环境（最终解压目录）通过；GV-001 使用任务测试主密码与 Salt 生成 `YFyzkdYua9m$Z6_p`，与冻结向量逐字符一致。A02 配置指纹为 `F5C5-70C8-9E20`，与 PF-001 及 V1 默认规则一致。
- **手动 Site ID 兼容**：已核实当前 PWA `GenerateView.vue` 的普通手动输入执行 `.trim()`；扩展普通手动输入同样在界面边界执行 `.trim()`，内部字符、大小写与组合字符保持原样交由冻结协议处理。完整生成参数文件中的 Site ID 是既定的派生参数：V1 与扩展均原样保留（不 trim、不转小写、不转域名、不解析域名），仅拒绝空或纯空白字符串。A04（手动输入跨端）与 A05（完整参数文件跨端复现）均通过，包含首尾空白、内部空格、组合字符、大小写与非域名手动标识用例；没有为解决兼容而改动冻结向量或额外规范化派生输入。
- **全局配置双向互通**：A10 验证 PWA → 扩展 → PWA 的全局配置导入导出，双方指纹与默认规则一致；正式文件格式、输入限制、校验与指纹计算使用 V1 共享逻辑。
- **完整生成参数双向互通**：A05/A11 验证完整参数文件在 PWA 与扩展间准确复现；扩展在无活动配置时也能用合法自包含参数文件临时生成，且不依赖活动配置。
- **双 Salt 方案 B**：A12 使用虚构主密码及彼此不同的测试 Salt A/Salt B 验证 PWA 与扩展生成结果一致；使用 B 前后扩展活动配置 A 的内容与指纹不变，B 不被持久化。A19 进一步检查 `chrome.storage.local` 与页面状态中无测试主密码、密钥或生成结果持久化。真实 KDBX 读写不在扩展范围，未执行真实客户端恢复演练（见 §F）。

## E. 测试与产物

### E.1 A01–A26 实际验收结果

最终 E2E 在重新打包后的 ZIP 解压目录上对 Chrome 与 Edge 分别运行（2026-12-16）：完整运行结果为 **43 PASS / 0 FAIL / 7 PENDING / 2 NOT-COVERED**，其中 Edge A09 因测试期间浏览器关闭 action popup 记为 PENDING；随后用同一解压目录单独复跑 `--browser=edge --only=A09` 通过，合并为 **44 PASS / 0 FAIL / 6 PENDING / 2 NOT-COVERED**。其中脚本内 A25（ZIP 校验）与 A26（V0/V1 门禁）按设计由外部命令覆盖；下表给出合并外部证据后的逐项状态。**A07 与 A18 仍为待人工验收。**

| 编号 | 验收内容 | 结果 | 证据/说明 |
|---|---|---|---|
| A01 | 正式密码黄金向量一致 | PASS | Chrome/Edge 实际扩展页面通过 GV-001/PF-001；输出 `YFyzkdYua9m$Z6_p` |
| A02 | 正式配置指纹一致 | PASS | 指纹 `F5C5-70C8-9E20`，与 PF-001 一致 |
| A03 | V1 域名解析语料一致 | PASS | 直接复用 V1 域名解析模块，语料对照通过 |
| A04 | 普通手动输入与 PWA 一致 | PASS | 含空白/组合字符/大小写/非域名输入的跨端对照 |
| A05 | 完整参数文件准确复现 | PASS | 文件 Site ID 原样保留，双向导入导出与密码复现 |
| A06 | 默认及特殊密码规则一致 | PASS | 长度、有序字符集、必含字符规则跨端一致 |
| A07 | 真实工具栏及快捷键 | **PENDING** | CDP `Extensions.triggerAction` 与 activeTab 自动化在两端通过；同时断言“手动输入站点标识”按钮与主机同行、保持单行且高度不超过 32px；物理工具栏点击、物理快捷键仍待人工验收 |
| A08 | 受限页面手动生成 | PASS | 无法取 URL/浏览器内部页降级手动标识 |
| A09 | 相关标签页或站点变化使旧结果失效 | PASS | Chrome 全量通过；Edge 全量因浏览器关闭 action popup 记 PENDING，同一产物单独复跑通过；测试使用 `history.pushState` 模拟同源路径变化 |
| A10 | PWA 与扩展配置双向导入导出 | PASS | 全局配置往返、指纹与默认规则一致 |
| A11 | 无活动配置时完整参数临时生成 | PASS | 自包含参数文件可直接生成 |
| A12 | 双 Salt 方案 B 不污染配置 A | PASS | A/B 分别生成一致；A 指纹与存储不变；B 不持久化 |
| A13 | 损坏配置及非法文件安全拒绝 | PASS | 损坏存储/超限/未知字段等显式拒绝，不静默重置 Salt |
| A14 | 两个设置页的陈旧写入冲突 | PASS | Web Lock + 操作开始版本比较拒绝陈旧写入 |
| A15 | 配置变化期间旧结果失效 | PASS | 外部配置变化期间计算/旧结果失效，不能继续复制 |
| A16 | Worker 成功、失败、取消、关闭清理 | PASS | 成功/失败/取消/页面隐藏与关闭路径清理并终止 Worker |
| A17 | 120 秒结果过期及复制前检查 | PASS | Chrome 与 Edge 均以真实时间等待约 122.6 秒后失效 |
| A18 | 实际剪贴板复制行为 | **PENDING** | 已验证 UI 传参等于黄金密码、写入 Promise resolved；当前自动化会话无法读取系统剪贴板，真实系统粘贴待人工验收 |
| A19 | 无主密码、主密钥或结果持久化 | PASS | `chrome.storage.local`/页面状态检查无测试秘密或结果持久化 |
| A20 | Manifest 权限与 CSP 检查 | PASS | 仅 `activeTab`/`storage`；无禁止字段；CSP 实际加载并阻断内联脚本 |
| A21 | 完全离线生成 | PASS | 生成阶段无远程请求依赖，离线场景通过 |
| A22 | Chrome、Edge 分别实际安装验证 | PASS（自动化加载） | CDP `Extensions.loadUnpacked` 在两端加载真实解压目录；人工卸载/重装与商店安装见 §F |
| A23 | 配置更新、重装及外部文件恢复 | PASS | 外部文件导入恢复与备份/更新测试通过；物理重装操作见 §F |
| A24 | 扩展 UI、键盘操作及基本可访问性 | PASS（自动化） | 标签、错误提示、键盘 Enter/焦点等自动化项通过；视觉/读屏/真实 popup 宽度见 §F |
| A25 | 正式扩展安装包完整性 | PASS（外部） | ZIP 校验、解包校验、解压目录全量 E2E 通过；E2E 脚本内 A25 子项本身为 PENDING（脚本不检查 ZIP） |
| A26 | V0/V1 既有行为及门禁回归 | PASS（外部） | V1 类型检查、67 项单元测试、104 项 PWA E2E、13/13 最终门禁通过 |

### E.2 V0/V1 回归结果

- `npm --prefix v1 run typecheck`：PASS。
- `npm --prefix v1 run test:unit`：PASS，67 项（`test-stage4-core` 25 + `test-derive-gate` 11 + `test-exception` 13 + `test-stage5-store` 18）。
- `node scripts/release/final-gate.mjs`：**13/13 PASS**（`unit`、`e2e`、`vectors`、`integrity`、`dist`、`verify-production`、`root`、`prod-smoke`、`static-prod`、`offline-recovery`、`pwa-update`、`clipboard`、`prod-screens`），`buildId=mxp3gxw0`、`v1BuildId=mxp3gxw0`，结果文件 `reports/Stage5_FinalClosure/gate-results.json`；其中 PWA E2E 全部通过（104 项）。
- 黄金向量、冻结协议、V0 历史配置恢复与 V1 历史行为均未被修改。

### E.3 执行过的构建和测试命令

| 命令 | 结果 |
|---|---|
| `npm --prefix extension run build` | PASS（`vue-tsc` 类型检查 + Vite 生产构建，56 个模块） |
| `npm run test:extension:package` | PASS（5/5 打包/校验单元测试） |
| `npm run package:extension` | PASS，生成 `release/onepass-extension-chromium-1.0.0.zip` 与同名 `.json` 元数据 |
| `node scripts/extension/verify-extension-package.mjs --extract=reports/extension/unpacked-final` | PASS（18 个文件，解压目录通过校验） |
| `node scripts/test-extension.mjs --browser=both --dist=reports/extension/unpacked-final --slow-browser=both --out=reports/extension/final-e2e` | 完整运行 43 PASS / 0 FAIL / 7 PENDING / 2 NOT-COVERED（A07/A18/A25 各浏览器；A26 由外部覆盖；A17 两端均通过；Edge A09 因 action popup 关闭记 PENDING） |
| `node scripts/test-extension.mjs --browser=edge --dist=reports/extension/unpacked-final --only=A09 --skip-slow --out=reports/extension/focus-ui-fix-a09-edge` | PASS（同一解压产物聚焦复跑 A09，合并后全量为 44 PASS / 0 FAIL / 6 PENDING / 2 NOT-COVERED） |
| `node scripts/test-extension.mjs --browser=chrome --dist=reports/extension/unpacked-final --only=A07 --skip-slow --out=reports/extension/focus-ui-fix-a07` | 自动化 PASS、用例 PENDING（activeTab、生成与“手动输入站点标识”按钮同行布局断言均通过；物理工具栏/快捷键仍待人工） |
| `npm run verify:extension` | PASS（ZIP 216669 字节、18 个文件、manifest 名称 OnePass/版本 1.0.0/MV3、metadata 通过） |
| `npm --prefix v1 run typecheck` | PASS |
| `npm --prefix v1 run test:unit` | PASS（67 项） |
| `npm run build` | PASS（V0 `0.5.2`、V1 `1.0.1`、根 `2.0.0`；V1 缓存 `onepass-v1-mxp3gxw0`） |
| `node scripts/release/final-gate.mjs` | PASS（13/13，`buildId=mxp3gxw0`） |
| `npm run ci:integrity` | PASS（27 项通过，0 项失败） |

交付后根据 UI 反馈做了最小修正：`extension/src/components/GeneratePanel.vue` 将“手动输入站点标识”从独占一行的 `btn-quiet` 改为与“当前页面主机”同行的紧凑按钮（`whitespace-nowrap`）；并在 `scripts/test-extension.mjs` 的 A07 自动化部分加入同行、不换行与高度断言。随后重新执行扩展构建、打包、ZIP 解压校验及新解压目录上的全量 E2E；本节数值与产物信息均对应修正后的最新产物。

日志位于被 `.gitignore` 忽略的本地目录：`reports/extension/ui-fix-build.log`、`reports/extension/final-build.log`、`reports/extension/final-package.log`、`reports/extension/final-verify-ext.log`、`reports/extension/final-e2e.log`、`reports/extension/final-e2e/`、`reports/extension/focus-ui-fix-a07.log`、`reports/extension/focus-ui-fix-a09-edge.log`、`reports/extension/a26-v1-typecheck.log`、`reports/extension/a26-v1-unit.log`、`reports/extension/a26-root-build.log`、`reports/extension/a26-final-gate.log`、`reports/extension/final-integrity.log`；最终门禁原始日志在 `reports/Stage5_FinalClosure/_raw/`。

### E.4 最终产物信息

- **扩展版本**：`1.0.0`；Manifest V3；协议 `onepass-modern-v1`；域名规则 `modern-domain-v1`。
- **ZIP**：`release/onepass-extension-chromium-1.0.0.zip`（ZIP 根目录直接含 `manifest.json`，共 18 个文件：manifest、3 个 HTML、JS/CSS 资源、Worker、2 个 WASM、4 个图标；无测试入口、测试秘密或调试钩子）。
- **ZIP 大小 / SHA-256**：`216669` 字节 / `0e3ce0d0a69f6e96e32e3d1f3dd0a441a7cd7bc97d55c78b5c819c1e31d1ef15`。
- **元数据**：`release/onepass-extension-chromium-1.0.0.json`（记录文件清单、尺寸、SHA-256、打包时间、Node `v26.15.0`、源码 `gitCommit=5722215f72f305f848849beee77eabcdc6cdd5e1`、`gitDirty=true`）。
- **源码状态**：commit `5722215f72f305f848849beee77eabcdc6cdd5e1` 加上本次未提交的扩展、测试、CI 与文档工作树改动；未推送、未创建/修改 Tag、未发布 GitHub Release、未提交商店。
- **本地安装方法**：将 ZIP 解压到固定目录（不要改名或移动路径），Chrome 打开 `chrome://extensions` / Edge 打开 `edge://extensions`，启用开发者模式，点击“加载已解压的扩展程序”，选择含 `manifest.json` 的目录；随后在设置页创建或导入全局配置。完整步骤与方案 B 见 [`BROWSER_EXTENSION.md`](BROWSER_EXTENSION.md)。

## F. 未完成事项

### F.1 真实限制

- 扩展是 OnePass V1 的浏览器快捷入口，不是完整密码管理器：无自动填充、无网页注入、无后台主密码缓存、无 KDBX 读写、无多活动配置、无云同步。
- 不宣称能保证 JavaScript 或操作系统物理内存清零；不防止恶意网页读取用户主动粘贴的密码，也不防御被控制的浏览器、设备或恶意扩展。
- 未打包扩展的 ID 依赖目录路径；移动/改名解压目录可能导致原本地配置不可达，需保留外部全局配置与完整参数恢复材料。ZIP 是本地发行候选，不是商店签名包。
- manifest 声明的最低版本 `102` 只是所用 API 的理论下限；本次仅实际验证 Chrome/Edge `159` 版本，未验证更低版本、Firefox、Safari、Android 或企业策略环境。
- 阶段 0 的 `extension/verify.html` 与 `extension/src/proto/main.ts` 只用于独立原型验证，未进入 `extension/dist` 与正式 ZIP（ZIP 为 18 个生产文件）。

### F.2 尚未执行的人工验收

以下项目在自动化中只验证了可测部分，**未执行即不得标记为 PASS**：

1. **A07 物理工具栏与快捷键**：分别在 Chrome 与 Edge 以物理鼠标点击工具栏 OnePass 图标、按物理快捷键 `Ctrl+Shift+Y`，确认 action popup 自动识别 HTTP(S) 当前站点并生成密码；在不支持页面确认出现手动模式提示。
2. **A18 真实系统剪贴板**：点击“复制”后粘贴到记事本或外部应用，确认系统剪贴板实际为本次生成的密码；自动化桌面会话中 Chrome 持有的剪贴板无法被 PowerShell/.NET 回读，只能验证扩展调用参数与写入成功。
3. **A22/A25 手工安装与重装**：在 Chrome/Edge 的扩展管理页手工“加载已解压的扩展程序”选择 ZIP 解压目录，确认无加载错误；完成一次真实卸载、重新加载/重装并烟测 popup/generator/options。
4. **A24 视觉与可访问性**：人工检查 popup 真实宽度、文字溢出、焦点顺序、读屏走查与必要的对比度检查（自动化已验证 DOM 状态与回车/焦点逻辑）。
5. **原生交互与恢复演练**：人工查看文件选择器与 Blob 下载的保存 UI；可选地使用虚构 KDBX 与虚构主密码做一次方案 B 的真实恢复演练（本次未执行 KDBX 客户端演练，仅验证 PWA/扩展双端密码一致与 A 配置不被污染）。

### F.3 剩余缺陷与风险

- 自动化环境无法回读系统剪贴板（F.2 第 2 项），不是扩展 API 调用失败；因此 A18 保持 PENDING。
- 物理工具栏点击/快捷键与手工扩展管理页操作无法由当前 Puppeteer/CDP 运行器可靠代替，A07 保持 PENDING；已通过 `Extensions.triggerAction` 验证 activeTab 授权与自动识别链路。
- ZIP 与元数据产物位于被 `.gitignore` 忽略的 `release/` 目录，不写入版本控制（打包/校验脚本位于 `scripts/extension/`）；最终发布时必须保留 ZIP 与元数据并核对 SHA-256；若修改任一安装文件需重新构建、重新打包并重跑受影响测试。
- 未提交/未推送的工作树状态是当前发行业务边界：本次没有创建 Git 提交、Tag、Release 或商店提交。

### F.4 发行判断

- **是否满足本地发行候选条件：是。** 已生成可安装的扩展 ZIP，自动化 E2E 44 PASS / 0 FAIL（剩余为明确标记的 PENDING/外部项），ZIP 校验与解压产物全量 E2E 通过，V0/V1 回归与现有 13/13 发行门禁通过。
- **是否满足最终正式发行通过条件：否。** A07、A18 等待人工验收项尚未执行；在这些项完成前，本地发行候选明确保持“待验收”，不得当作最终正式发行通过，也不得据此提交商店或公开 Release。
- **是否仍需用户确认才能正式发行：是。** 推送远端、创建/修改发行 Tag、发布 GitHub Release、提交 Chrome Web Store / Microsoft Edge Add-ons、修改生产 GitHub Pages 均未授权且未执行，需用户在人工验收和发行决策后再进行。

## 附：人工验收记录栏（由验收人填写）

| 项目 | 环境/版本 | 操作人 | 日期 | 结果 | 证据/备注 |
|---|---|---|---|---|---|
| A07 物理工具栏与快捷键 |  |  |  | 待验收 |  |
| A18 真实系统剪贴板粘贴 |  |  |  | 待验收 |  |
| A22/A25 手工安装、卸载、重装 |  |  |  | 待验收 |  |
| A24 视觉与可访问性复核 |  |  |  | 待验收 |  |
