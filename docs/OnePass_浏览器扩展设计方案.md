# OnePass 浏览器扩展设计方案

> 状态：原始设计候选（2026-12-15）；已按实施任务书完成本地实现与自动化验收（2026-12-16），人工待验收项见实施验收总结。
> 本文替代此前误解需求所产生的《OnePass Tools 扩展工具集设计方案》。本次仅设计浏览器扩展，作为旧 Bookmarklet 的替代。不是辅助工具集，不是另一个密码管理器。

> **实施核对（2026-12-16）**：本文中的早期候选决策已按实施任务书落地并核对。协议仍为正式冻结的 `onepass-modern-v1`，V1 当前发行版本为 `1.0.1`。实际实现位于同仓库 [`extension/`](../extension/)，安装、使用与恢复说明见 [`docs/BROWSER_EXTENSION.md`](BROWSER_EXTENSION.md)，逐项验收与遗留人工项见 [`docs/OnePass_浏览器扩展实施与验收总结.md`](OnePass_浏览器扩展实施与验收总结.md)，最终 PWA/扩展交叉验证见 [`docs/OnePass_PWA与浏览器扩展交叉验证及最终验收报告.md`](OnePass_PWA与浏览器扩展交叉验证及最终验收报告.md)。与早期文本冲突之处以第 17 节和实际代码为准；历史决策文本保留不删。

## 1. 背景与目标

OnePass 是确定性密码生成器，使用主密码、Salt（盐值）、网站标识、账号标识、轮换编号和密码规则生成可复现的网站密码。旧版 Bookmarklet 提供在当前网站快速打开生成面板、输入主密码、生成并复制密码的体验。新版 PWA 已采用现代密码学实现，不应将核心功能重新塞入目标网页的 JavaScript 上下文。

开发一个真正安装到浏览器的 WebExtension，点击工具栏图标即可获得当前网站的标识，输入主密码，在扩展内部离线生成密码，复制后手工粘贴到网站。使用与 OnePass V1 完全相同的配置文件、域名规则和密码生成协议。普通使用无需切换到 PWA，无需联网，无需存储实际网站密码。

产品边界：

- OnePass V0：保留历史密码恢复用途，不改旧算法或旧构建。
- OnePass V1 PWA：完整密码生成应用与配置、离线恢复入口，继续支持 Android。
- OnePass Browser Extension：桌面浏览器日常快捷入口，使用 V1 协议。
- KeePassXC / KeePass2Android：继续管理账户元数据、特殊生成参数与恢复资料，扩展不接管 KDBX。

本设计以此前已讨论的 V1 设计和发行报告、方案 B 为基础。尚未直接审计当前 fork 的最终源码及发布状态，所有文件路径与 API 名称均须在阶段 0 对照真实代码。公开 upstream 仅用于核实旧 Bookmarklet 的定位，不代表你的新版 fork 的实现。

## 2. 范围与优先级

| 能力 | 首版 | 说明 |
|---|---|---|
| Chrome / Edge 桌面 MV3 | 必须 | 同一 Chromium 源码和构建，实际验收分别记录 |
| 工具栏弹出面板与快捷键 | 必须 | 快捷键可由用户自行设置，默认建议 Ctrl+Shift+Y，冲突时不强占 |
| 自动取得当前顶层页面 URL 并解析 Site ID | 必须 | 只在用户触发时读取；采用 V1 固定域名解析规则 |
| 手动网站标识、账号标识、轮换编号、密码规则 | 必须 | 与 V1 完全一致，默认折叠高级项 |
| 本地密码生成、显示/隐藏、显式复制 | 必须 | 不向目标网页注入主密码或结果 |
| 导入/导出 V1 全局配置 | 必须 | 同一文件格式、相同指纹，不建立扩展私有恢复格式 |
| 导入/导出一次性完整生成参数 | 必须 | 用于特殊网站及双 Salt 方案 B；不替换活动配置 |
| 独立设置页与完整生成页 | 必须 | 文件选择器与高级操作在稳定扩展页面完成，不依赖弹窗保持打开 |
| Firefox | 后续 | 在 Chromium 首版通过后适配 MV3；不承诺未实测兼容性 |
| 显式自动填入密码字段 | 后续可选 | 不属于旧 Bookmarklet 的必要替代功能；须独立评审权限与攻击面 |
| V0 扩展内兼容、Android 原生应用、Safari | 不做 | V0 继续走旧 PWA；移动端继续走 V1 PWA |
| 密码库、自动记录密码、云同步、主密码生成器、LastPass 迁移、Passkey 托管 | 不做 | 避免重复开发与扩大信任面 |

首版的成功标准是“点击图标 → 确认网站标识 → 输入主密码 → 生成并复制 → 手工粘贴”，不追求传统密码管理器的全部功能。浏览器扩展不只是跳转到线上 PWA 的链接；其核心计算、依赖和资源均随扩展安装包交付。

## 3. 同仓库架构与共享边界

建议沿用现有根项目结构，仅增加 extension/ 和必要共享代码。下列目录为逻辑示例，不要求搬动所有既有文件：

```text
OnePass/
├── v0/                         # 保留现状（含原发行归档）
├── v1/                         # PWA，保留现有构建及 UI
│   └── src/...                 # 已有的协议、域名、Worker、文件校验等
├── extension/
│   ├── manifest.json           # Chromium MV3 源模板
│   ├── popup.html
│   ├── options.html
│   ├── generator.html          # 稳定的扩展完整生成页
│   ├── src/
│   │   ├── popup/              # 快捷生成视图
│   │   ├── options/            # 配置管理视图
│   │   ├── generator/          # 独立参数/手动生成视图
│   │   ├── platform/           # tabs、storage、clipboard、资源地址适配
│   │   └── components/         # 扩展特有组件
│   ├── icons/
│   ├── tests/
│   └── vite.config.ts
├── scripts/                    # 扩展独立 build/test/package 门禁
└── docs/
    └── BROWSER_EXTENSION.md
```

共享方式优先级：

1. 若 V1 已有无 UI、无浏览器存储副作用的模块，直接由扩展构建引用其真实入口。让 V1 现有依赖方向不变；扩展不得依赖 PWA App.vue、Service Worker 注册代码或线上资源。
2. 若现有代码耦合较高，仅抽取必要的纯函数或 Worker 模块到一个共享源码目录（如 packages/core），使 PWA 与扩展引用同一份源代码；不复制算法，不发布独立 npm 包，不引入 Nx/Turborepo 等框架。
3. 存储、剪贴板、当前标签页、文件选择和生命周期管理属于宿主适配层；V1 PWA 的存储实现不需要为了扩展而整体重写。

建议延续 Vue 3 + TypeScript + Vite + 已有 Tailwind 构建及视觉令牌。Popup、Options、Generator 使用同一构建的多个 HTML 入口。避免新增路由框架、全局状态管理库或扩展开发框架，除非真实构建验证证明必要。

版本管理：扩展包有独立 manifest version（例如首版 1.0.0，实际由仓库发行策略确定），协议版本仍为 V1。扩展版本升级不等于密码协议升级。根页面只新增安装说明链接（若用户同意），不把扩展当成 `/1pass/extension/` 普通网页运行。保留 `/1pass/v0/`、`/1pass/v1/` 路径及离线包。

## 4. 密码学兼容契约

扩展不得发明新的派生规则。相同主密码、Salt、Site ID、Account ID、轮换编号和密码规则必须与正式 V1 产生逐字符完全相同的结果。

截至前期设计的候选基线（最终以仓库正式冻结协议为准）：

| 项目 | 基线 |
|---|---|
| 协议 | onepass-modern-v1 |
| KDF | Argon2id v1.3，m=65536 KiB，t=3，p=1 |
| Salt | 16 字节，安全随机 |
| 主密钥 | 32 字节 |
| 密码流 | HMAC-SHA256 计数模式，沿用 V1 字节级契约 |
| 字符映射 | 同 V1 拒绝采样和必含规则 |
| 默认密码 | 16 字符，common72 有序字符集，四类必含 |
| 网站规则 | modern-domain-v1，固定 PSL 数据 |
| 文本处理 | NFC + UTF-8，准确保留手动标识语义 |
| 轮换编号 | uint32，默认 0，无自动递增 |

复用 V1 已有的 Argon2id WASM 库、输入限制、错误码、采样上限、字段编码、配置指纹、JSON 校验及黄金向量。不要在扩展独立定义相同名称的常量。PSL 版本、WASM 依赖、协议指纹输入等以最终正式协议核验，不允许单独升级。

扩展必须通过实际安装包执行正式黄金向量，不能仅凭调用同一个函数就宣称一致。测试用旧报告中的虚构 GV001：master 为 `test-only-master-🔒`，Salt 为 0 至 15 的字节，site 为 example.com，account 为空，revision 0，默认规则，既有预期结果 `YFyzkdYua9m$Z6_p`。正式向量集具有优先级；如果仓库基线与报告有差异，应先查明原因，不静默修改预期结果。配置指纹使用正式冻结后的向量，不沿用过时 draft 指纹。

## 5. Manifest V3 与最小权限

首版采用工具栏 action popup。用户主动调用扩展后，`activeTab` 可以临时授予获取当前标签页 URL 的能力，无需 `tabs` 全量访问权限，也无需注入脚本。示意 manifest（开发时以实际构建与浏览器验证为准）：

```json
{
  "manifest_version": 3,
  "name": "OnePass",
  "version": "1.0.0",
  "description": "OnePass 浏览器扩展：离线生成与 OnePass V1 完全一致的快捷密码。",
  "minimum_chrome_version": "102",
  "permissions": ["activeTab", "storage"],
  "action": {
    "default_title": "OnePass",
    "default_popup": "popup.html",
    "default_icon": {"16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png", "128": "icons/icon-128.png"}
  },
  "icons": {"16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png", "128": "icons/icon-128.png"},
  "options_ui": {"page": "options.html", "open_in_tab": true},
  "commands": {
    "_execute_action": {
      "suggested_key": {"default": "Ctrl+Shift+Y", "mac": "Command+Shift+Y"}
    }
  },
  "content_security_policy": {
    "extension_pages": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  }
}
```

说明：上述 CSP 已在 Chrome/Edge 实际加载验证，Worker/WASM 与黄金向量运行正常；不能照搬 PWA 的 meta CSP。`connect-src 'self'` 只用于加载扩展内部 WASM/资源，不代表可访问互联网；禁止网络请求的代码审计与实测仍必要。`minimum_chrome_version` 的 `102` 只是依据 `chrome.storage.local.setAccessLevel` 等 API 确定的声明下限，本次实际验证通过的桌面版本为 Chrome `159.0.8154.58` 与 Edge `159.0.4402.55`（2026-12-16），不得据此宣称 102 已完成完整兼容验证。`permissions` 仅含 `activeTab`、`storage`；`action`、`icons`、`options_ui`、`commands`、`content_security_policy`、`minimum_chrome_version` 都是 manifest 结构字段，不是权限。首版未申请 `tabs`、`host_permissions` 等，并已在实际构建产物中核对。

| 权限 | 决策 |
|---|---|
| activeTab | 必须；只读用户触发时的当前页面 URL |
| storage | 必须；保存非秘密配置 |
| clipboardWrite | 默认不申请；先验证显式点击时的 navigator.clipboard.writeText，确有必要再单独记录并申请 |
| tabs、host_permissions、<all_urls> | 不申请 |
| scripting、content_scripts | 首版不使用 |
| clipboardRead | 不申请 |
| webRequest、cookies、history、bookmarks、nativeMessaging、identity、downloads | 不申请 |
| background、offscreen、externally_connectable、web_accessible_resources | 无必要，首版不配置 |

文件导出使用扩展页面内 Blob 和用户点击保存；无需 downloads 权限，需验证各目标浏览器的实际行为。若自动复制的用户激活过期，不申请过大的权限掩盖问题，使用明确的第二次点击复制或手动选择复制作为降级。

首版无扩展后台 Service Worker，也无 PWA Service Worker：浏览器扩展安装包本身即可离线运行。密码计算使用独立 Dedicated Worker，两者不可混淆。后续若引入后台功能，另行评审。

## 6. 当前网站识别及安全确认

### 6.1 正常流程

在 popup 初始化时调用 `chrome.tabs.query({active: true, currentWindow: true})`，仅使用取得的 tab.id 与 tab.url。验证 URL 是否为合法的 HTTP(S)，交给 V1 同一域名解析器产生 Site ID。保存本次弹窗内的 tabId、origin 与最终 Site ID 快照，不持久化完整 URL、访问历史或查询参数。

示例：

| 当前页面 | 预期行为 |
|---|---|
| https://accounts.google.com/... | 按正式 V1 规则得到 google.com |
| https://www.example.co.uk/... | example.co.uk |
| https://alice.github.io/... | 采用固定 PSL 的 private domain 规则，不能擅自降为 github.io |
| IDN 域名 | 显示实际规范化后的 ASCII/Punycode 标识，避免相似字符误认 |
| IPv4 / IPv6 | 按 V1 规则生成 Site ID，`needsConfirmation=true`，用户确认后才允许生成 |
| localhost | 按 V1 规则 Site ID 为 `localhost`，无需额外确认 |
| 公共后缀本身、未知后缀、内网域名等回退 | 按 V1 规则回退为规范 Hostname，`needsConfirmation=true` 并提示确认；已知 ICANN/私有后缀（如 github.io 租户）按 eTLD+1 规则处理 |
| chrome://、edge://、about:、file:、扩展页等 | 不从不可读/不支持的 URL 推导；提供手动输入 |
| HTTP 页面 | 明确提示站点连接不安全，不自动发送任何密码 |

域名不能根据页面标题、favicon、网页 DOM 或自称品牌推断。不得读取页面输入框、表单、用户名、Cookie、网页正文。不要从第三方 favicon 服务加载资源。UI 用纯文本显示来源站点的 hostname/origin 及最终 Site ID，必要时显示不同端口，区分“实际访问网站”与“密码生成标识”。注意 eTLD+1 只是协议规则，不保证站点或租户值得信任。

### 6.2 手动标识与第三方登录

用户可切换手动 Site ID（如 keepass-personal-vault、同域不同服务等）。实施时已核实：当前 PWA `GenerateView.vue` 的普通手动输入会对首尾空白执行 `.trim()`（不做自动小写或域名转换）；首版扩展的普通手动输入与 PWA 保持一致，同样执行 `.trim()`。**完整生成参数文件不同**：其中的 Site ID 已是确定的派生参数，V1 与扩展均原样保留（不 trim、不 NFC、不转域名、不解析域名），仅拒绝纯空白。手动输入在空/首尾空白等边界上的最终派生输入以实际跨端对照测试为准。自动与手动两种模式明确标识，切换立即使旧结果失效。手动标识与当前站点不同时给出明显提示；这是用户主动覆盖，不是自动映射。SSO、iframe 和跨域登录只采用顶层页面作为自动来源，不自动猜测内部登录框归属。

### 6.3 标签页与导航变化

自动模式下，生成前与复制前重新检查当前 tab 与原快照。若授权已失效、tabId/origin 变化或自动 Site ID 不一致，取消正在进行的计算并清空主密码和结果，要求重新打开或刷新标识后输入。首版实现采用“弹窗打开时的 tab 快照 + 生成前/复制前重查 + 请求失效”的简单机制，不引入后台或复杂导航监听；事件缺失不能当作授权有效，提交时重查仍必须执行。同 origin 下仅路径变化且协议 Site ID 不变，不必重置。手动模式无 URL 绑定时要标明“手动标识，未验证粘贴目标”。手动模式仍不应跨标签页静默继续复制原结果。

复制到剪贴板与用户实际粘贴之间存在时间差；扩展不可能保证最终粘贴目标，尤其无法防范恶意网页读取用户主动粘贴的密码。不宣称能阻止钓鱼或系统级剪贴板攻击。

## 7. UI 与交互

沿用 V1 浅色青蓝风格、已有品牌图标与可访问性原则。Popup 约 360–420px 宽，紧凑排列，内容自适应高度，不强制固定大窗口，不另做网站式导航。

```text
┌─────────────────────────────────┐
│ OnePass                 [设置] │
│ 配置 A · FFFF-FFFF-FFFF         │
│                                 │
│ 当前网站 accounts.example.com   │
│ 网站标识 example.com [手动修改] │
│ 主密码 [••••••••••••••] [眼睛] │
│                                 │
│ 密码规则 16位 · 默认规则   [展开]│
│ 账号 / 轮换编号            [展开]│
│          [生成密码]             │
│ ┌─────────────────────────────┐ │
│ │ •••••••••••••••• [显示] [复制]│ │
│ └─────────────────────────────┘ │
│ [完整生成页]      本地离线生成  │
└─────────────────────────────────┘
```

上图是布局草案，指纹为占位符而非真实配置值。密码规则高级区域复用 V1 允许字符与必含类别的校验，支持自定义有序字符集、长度、账号标识与轮换编号。临时修改不自动写回全局默认。生成中提供取消，不阻塞 UI。结果默认遮蔽，显示与复制为两个显式操作；成功复制仅显示不含秘密的提示。不要自动复制、自动登录或自动提交表单。

无配置时提供“导入现有配置”与“创建新配置”的明确选择。优先引导已使用 PWA 的用户导入，避免误以为安装扩展后自动生成的 Salt 能复现已有密码。缺失、损坏或未知协议必须显示错误；禁止静默随机重置。

Popup 在失焦时可能关闭，文件选择器、备份操作不应依赖其存活。独立设置页完成全局配置管理；独立完整生成页完成手动生成、导入一次性参数及导出本次参数。两者均是本地 extension origin 页面，而不是线上 PWA。打开新页面之前不传递主密码、结果或临时参数；首版完整生成页使用手动标识，必要时让用户再次输入。不要为便利性引入后台秘密交接服务。可复用 V1 组件，但不强迫重用整页。

键盘：主密码自动聚焦（在配置和站点确认完成后），Enter 提交生成；Tab 顺序合理，Esc 遵循浏览器关闭行为。提供快捷键提示但允许用户改键。表单字段关闭 autocorrect/autocapitalize/spellcheck，并设置合理 autocomplete 属性；无法保证其他密码管理器或系统输入法绝不记录，需在文档说明。可访问性：按钮有名称，遮蔽状态有语义，错误与成功消息不读出真实密码，200% 缩放不丢核心操作。

## 8. 本地配置与 PWA 互通

PWA 与扩展处于不同 origin，浏览器不会自然共享 localStorage；不得通过网页注入或消息桥接强行读取 PWA 的存储。

首版明确使用文件导入导出实现互通：

- PWA 导出 V1 全局配置 → 扩展设置页导入 → 显示相同的正式配置指纹。
- 扩展设置页导出 → PWA 可导入，输出仍一致。
- 特殊网站完整生成参数 JSON 双向导入导出，校验格式与字段范围保持相同。
- 文件格式的原始字段、编码、大小限制、版本兼容策略与错误类别完全由 V1 决定。不要因为内部存储实现不同而改变交换格式。
- 不支持自动同步、扫描文件系统、监控剪贴板或读取 KDBX。用户自行决定哪个配置为权威，并在更新后手动导出/导入；指纹用于比较，不是身份认证或签名。

扩展优先采用 `chrome.storage.local` 仅保存非秘密配置、必要的历史配置和极少量 UI 偏好。其本地数据并非自动加密，也可能被拥有设备访问权限的人取得；禁止持久化主密码、派生主密钥、最终密码、主密码校验值、完整 URL、站点历史、临时生成参数。禁用 storage.sync；不使用 storage.session 保存秘密。Chromium 支持时将 storage.local 限制为 TRUSTED_CONTEXTS，首版本身亦无 content scripts。

并发：popup、设置页、完整生成页可能同时存在。所有配置写入统一入口，使用同一 Web Lock（先验证扩展页面支持）并在锁内重读最新状态，比较操作开始时固定的预期版本，再备份、写入、读回校验。旧配置保留遵守 V1 现有备份政策，不自动删历史；扩展仅操作自己的命名空间。禁止先读取新版本并偷偷更新旧编辑快照。发生外部配置改变时取消或丢弃计算结果、提示重新读取；复制前重查配置版本。Web Locks 不可用时，允许基于已有有效配置生成和一次性导入参数生成，但禁用不能安全协调的持久写操作；不要自造不可靠锁。若异步 storage 改造过大，阶段 0 可评估在扩展 origin 使用现有本地存储适配器的低风险方案，但不得同时维护两份权威状态，需明确选择与测试。

首版实现核对：扩展使用 `chrome.storage.local` 的独立存储（`onepass.extension.store`）与备份键（`onepass.extension.backup.*`），不读写 PWA 的 `localStorage` 或 Vue 状态层，PWA 既有存储保持原状。扩展仅持久化一份活动全局配置与必要备份（当前不持久化 UI 偏好），禁用 `storage.sync`；所有持久写操作集中在设置页，经同一 Web Lock 和“操作开始时固定的版本 token”比较，写入后回读校验；无 Web Locks 时禁用持久写操作，只保留读取与临时生成。损坏/未知数据明确报错且不自动覆盖，显式重置前先备份原始值。实际交换文件格式、校验、指纹与错误语义复用 V1 纯函数，扩展内部存储不改变该格式。

清空/替换活动配置需要用户明确确认，备份失败阻止变更。扩展卸载、浏览器重装或扩展 ID 改变可能丢失存储；外部 JSON 是恢复材料，不能把浏览器持久存储当成唯一备份。

## 9. 与密码管理方案 B 的配合

方案 B 仍然采用同一个高熵主密码 M，普通网站使用独立随机 Salt A，KeePass 解锁密码使用另一份独立随机 Salt B。

扩展活动配置默认且只使用 A。具体流程：

1. 从现有可信 OnePass V1 PWA 导出普通网站全局配置 A，导入扩展，核对指纹。
2. 日常网站点击扩展即可按 A 生成密码。
3. KeePass 的独立 Salt B、固定手动标识（例如 keepass-personal-vault）、32 字符长度、完整有序字符集、必含规则、账号标识、轮换编号与协议版本，保存为一份完整的解锁密码生成参数 JSON。使用 V1 已有文件格式，含必要 Salt，但不含主密码与生成结果。
4. 需要解锁 KeePass 时，可使用 PWA 或扩展完整生成页临时导入该文件，输入主密码生成、复制，然后粘贴到 KeePass。不得将 B 保存为第二活动配置或自动覆盖 A；关闭页面即丢弃临时输入。
5. 特殊网站同样可在完整生成页临时导入 KeePass 中保存的对应参数。若无需导入文件，popup 可手动调整该次规则。
6. 继续保有独立离线备份、主密码物理备份及 KDBX 之外的 B 参数备份。V0 未迁移账户仍通过 V0 恢复。

默认不在扩展存储 B，不向云同步或浏览器同步上传 B，不建立额外配置列表、自动匹配网站规则或 KDBX 接口。A/B 共享主密码，并非两个独立秘密；避免把不同 Salt 误认为密码泄漏完全隔离。扩展和 PWA 都是能够接触主密码的可信软件，软件供应链失守可能同时破坏两个环境。

## 10. 密码生命周期与 Worker

计算采用 V1 现有一次性 Dedicated Worker，加载随扩展安装包交付的 JS 和 WASM。不在网页、扩展后台或远程服务器计算；不缓存主密钥。每次计算固定输入快照与请求 ID，防止参数修改、重新生成或配置更新后旧结果覆盖新状态。

| 事件 | 行为 |
|---|---|
| 输入校验未通过，尚未开始计算 | 给出错误，可保留用户当前输入以便纠正 |
| 开始生成 | 清空旧结果，固定参数快照，启动 Worker |
| 成功 | 只接受当前请求结果，终止 Worker，清空主密码，结果遮蔽显示 |
| 失败或取消 | 终止 Worker，清空主密码与结果 |
| 参数/配置/站点失效 | 使旧请求失效，终止 Worker，清除旧结果；安全相关上下文变化时清除主密码 |
| popup 关闭、页面离开/隐藏 | 清理页面内秘密，终止 Worker；不延续到后台 |
| 结果过期 | 沿用 V1 的绝对时间上限（基线 120s）；复制前检查截止时间，不依赖计时器准时运行 |
| 复制 | 显式用户操作；仅在仍有效且检查通过时写入原始密码；失败不得显示成功 |

Clipboard 是系统共享资源。手工粘贴是首版正常操作；不读取剪贴板，不实现后台定时清空或覆盖用户后来复制的内容，不承诺清除 Windows 剪贴板历史、云剪贴板、第三方工具记录。尽量清理可控的 JS/WASM 内存并终止 Worker，但不能保证浏览器/操作系统对所有内存副本进行物理清零。禁止日志、异常字符串、DOM data 属性、遥测或 DevTools 调试钩子泄漏秘密；正式包剔除 E2E 入口和远程调试功能。

## 11. 威胁模型与自动填充边界

| 风险 | 防护与边界 |
|---|---|
| 恶意目标网页读取主密码 | 主密码只在浏览器扩展自有界面，首版不注入代码；仿冒扩展 UI 仍需用户辨别 |
| 恶意网页获得网站密码 | 用户主动粘贴后网页可以读取该密码，这是正常网页模型的限制 |
| 误识别域名/钓鱼 | 显示真实来源与最终 Site ID，固定 V1 规则，显式覆盖警告 |
| 权限过大 | activeTab 最小权限，禁止常驻全站脚本与网页数据采集 |
| 恶意其他扩展/设备恶意软件 | 无法保证抵抗拥有高权限的本地攻击者，不宣称绝对隔离 |
| 扩展供应链/商店账户失守 | 固定依赖、完整构建门禁、可信发布渠道、保存经过验证的安装包 |
| 离线配置泄漏 | Salt 非必须保密，但可帮助离线猜测；主密码高熵，配置文件妥善保存 |
| 恶意 JSON | 文件大小限制、严格字段校验、无任意代码执行、无自动覆盖 |

自动填充不是首版目标。若后续明确需要，另行设计只在用户点击“填入”时使用 `activeTab` + `scripting`，目标限定当前已确认标签页及明确选择的密码输入框，不读已有密码、不自动提交、不发主密码/主密钥给 content script、不向跨域 iframe 静默发送结果。网页能读取被填入的密码，不能把 isolated world 当作秘密隔离边界。该功能需要独立权限、导航竞态、DOM 变动和恶意网页测试；不能与首版捆绑扩大权限。

## 12. 构建、发行及升级

沿用现有 npm lockfile 策略，扩展使用单独 Vite 构建配置，生成可安装的目录和 ZIP（manifest.json 位于 ZIP 根）。WASM 文件、Worker bundle、JS/CSS、图标均为本地资源。资源路径必须适配 `chrome-extension://<id>/`，不沿用 `/1pass/v1/` 公网绝对路径；验证 Worker module、WASM SIMD 与正式依赖的回退路径。不使用 CDN、在线字体、远程脚本、动态下载代码或外部遥测。所有网络请求限定为必要本地包资源。

建议新增脚本（名称按仓库惯例）：build:extension、test:extension、verify:extension、package:extension。不破坏现有 build、test、V0/V1 离线包和 Pages 部署脚本。使用现有锁文件、可重复 npm ci 和独立产物目录；不引入为了扩展而改变冻结协议的依赖版本。

产物示例：`onepass-extension-chromium-1.0.0.zip`、扩展构建报告、SHA256SUMS.txt、安装及迁移说明。记录完整 commit、协议版本、扩展版本、构建 ID、最终 ZIP SHA-256、源文件/依赖锁文件记录和验收日志。测试绑定实际最终解压目录；构建后若改任何安装文件，重新测试和计算校验值。

本地验证：解压 ZIP，通过 chrome://extensions 或 edge://extensions 的开发者模式加载解压后的扩展，不能把 ZIP 当成普通网页。该方式适用于开发与自用验证，受浏览器版本和企业策略限制。Chrome Web Store 与 Microsoft Edge Add-ons 正式发布由用户授权并按商店实际要求提交；ZIP 不等于商店签名包。商店发布后验证实际安装的版本、权限、黄金向量及离线行为。未经用户授权，不进行推送、发 Tag、商店上传或修改生产 Pages。

首版实际实现：源码位于 `extension/`，入口为 `popup.html`、`options.html`、`generator.html`；测试脚本位于 `scripts/test-extension.mjs` 与 `scripts/test-extension-proto.mjs`（Puppeteer 体系），打包与包校验脚本位于 `scripts/extension/`，根命令为 `build:extension`、`test:extension`、`package:extension`、`verify:extension`。直接复用 V1 的密码学与派生模块（`v1/src/crypto/protocol.mjs`、`kdf.mjs`、`domain.mjs`、`v1/src/lib/domain.ts`、`policy.mjs`、`exception.mjs`、`argon2.ts`、`profile.ts` 的纯函数与 `v1/src/worker.ts`）；为完整参数组装抽取了共享纯函数 `buildExceptionDocument`，V1 的 `GenerateView.vue` 也调用同一函数，不再各维护一套格式。扩展不引用 PWA 的状态层、App 或 Service Worker。`extension/package.json` 与 `extension/package-lock.json` 固定扩展依赖与锁文件。

扩展 ID 变更、卸载重装可能导致本地配置无法访问，更新前保留外部配置。升级时不要静默修改配置或协议，保留历史备份，升级失败明确提示而非新建 Salt。自动商店更新机制与 PWA SW 更新不同，不能保证每次更新前用户确认；高安全需求可保留经过验证的自用离线包。回滚不假定商店支持任意降级，优先可验证的修复版本；保存旧产物、外部配置和兼容性记录。SHA-256 校验值须来自可信独立渠道才有来源认证价值；不声称哈希等于数字签名。

Firefox 后续适配尽量共享源码，使用小型宿主 API 适配和目标 manifest 差异。首版无需 background，避免 Chrome/Firefox 后台机制差异；不要为未实现平台提前引入复杂框架。Firefox/Android/Safari 未实测不列为首版 Chromium 的隐性失败，但文档必须明确支持范围。

## 13. 测试与验收矩阵

自动化优先沿用既有 Puppeteer 测试体系（`puppeteer-core` + 本机 Chrome/Edge），不新增 Playwright 或其他浏览器自动化框架。本机 Chrome 159 已忽略旧式 `--load-extension` 参数，测试改用 CDP `Extensions.loadUnpacked` 加载实际最终扩展目录、通过 `Extensions.triggerAction` 自动化工具栏触发与 activeTab 授权；直接打开 popup.html 可验证部分 UI 与计算，但不能替代真实工具栏触发测试。物理鼠标点击工具栏、物理快捷键、系统原生文件选择对话框、下载 UI 与外部应用真实粘贴等仍列明确人工验收步骤。Chrome/Edge 实际安装及剪贴板与快捷键测试分别记录。所有测试使用虚构数据，禁止真实密码。

说明：本文早期矩阵使用 E01–E28 编号；最终实施任务书新增 A01–A26 验收表，覆盖同一风险集合但检查项更贴近交付物。最终以 [`docs/OnePass_浏览器扩展实施与验收总结.md`](OnePass_浏览器扩展实施与验收总结.md) 中的 A01–A26 实际状态为准，E 编号保留用于历史追溯。

| ID | 验收内容 | 通过条件 |
|---|---|---|
| E01 | 正式协议向量 | PWA 与实际扩展产物全部密码向量逐字符一致 |
| E02 | 指纹向量 | 正式冻结 Profile 指纹一致，无 draft 漂移 |
| E03 | 固定域名语料 | 普通域、私有后缀、IDN、IP、localhost、无效输入与 V1 一致 |
| E04 | 真实工具栏 | 正常站点打开 popup，正确取得 URL 与 Site ID，无 tabs/host 权限 |
| E05 | 快捷键 | 用户设定快捷键触发 popup，结果与点击一致 |
| E06 | 受限页面 | 无 URL/内部页安全降级，手动生成可用 |
| E07 | 导航竞态 | 生成/复制期间切换标签或跨 origin 导航，旧结果不可用 |
| E08 | 手动标识 | 保留精确 NFC 语义，显示覆盖提示，不自动规范化 |
| E09 | 临时规则 | 长度、字符集顺序、mask、账号和 revision 正确；不自动写默认 |
| E10 | 双向 Profile 文件 | PWA→扩展→PWA，校验和指纹一致，不出现丢字段 |
| E11 | 完整生成参数 | 无活动配置时可临时生成，文件不含秘密、不持久化 |
| E12 | 方案 B | 测试 Salt B 生成正确 KeePass 密码；关闭后 A 配置原样不变 |
| E13 | 导入错误 | 损坏、超限、未知版本、缺字段等不静默覆盖或初始化 |
| E14 | 并发写入 | 两个设置页并发编辑，陈旧写入拒绝；备份失败不覆盖 |
| E15 | 外部变更 | 正在生成时更新配置，丢弃旧计算；旧结果不能复制 |
| E16 | 秘密生命周期 | 成功/失败/取消/离开/过期按契约清理，Worker 终止 |
| E17 | Popup 关闭 | 失焦关闭不残留后台计算、秘密会话或自动复制 |
| E18 | 剪贴板 | 实际显式复制原始密码，失败不虚报；无读取权限 |
| E19 | 无秘密持久化 | storage、URL、日志、DOM 属性、消息及文件不含测试主密码/结果 |
| E20 | 权限审计 | 安装包 manifest 仅批准权限，无注入、跨域权限、后台秘密处理 |
| E21 | CSP/WASM | 实际安装成功，Worker/WASM 可用，远程脚本/eval 不可用 |
| E22 | 离线冷启动 | 网络断开、重启浏览器后生成/导入/导出均可用，无外部请求 |
| E23 | UI 与可访问性 | 窄窗口、高缩放、键盘、遮蔽状态、错误提示无阻断 |
| E24 | Chrome/Edge | 分别验证安装、工具栏、剪贴板、文件导入与离线生成 |
| E25 | 扩展升级恢复 | 同 ID 更新保留配置；卸载/重装后通过外部文件恢复 |
| E26 | V1/V0 回归 | 现有发行门禁及黄金向量通过，不修改历史输出和 Pages 路径 |
| E27 | 最终包门禁 | ZIP 解包校验，版本/commit/构建 ID/哈希一致，拒绝调试包 |
| E28 | 真实恢复演练 | 用虚构 KDBX 与 A/B 文件，从空浏览器复现并打开测试数据库 |

E28 的 KeePass 测试可使用独立测试工具或真实客户端，扩展不需要 KDBX 读写能力。只完成单元测试、只打开 popup URL、只模拟剪贴板都不能视为对应真实场景通过。未测的目标平台明确标记未验证；不得伪造结果或跳过失败门禁。

## 14. 分阶段实施

### 阶段 0：仓库核查与最小技术验证

读取实际正式协议、核心入口、Worker、域名规则、配置文件交换格式、存储实现、构建及测试脚本、最新发行记录。确认 V1 已冻结或明确待冻结状态。建立最小 MV3 扩展验证 activeTab URL 获取、独立 Worker/WASM、CSP、剪贴板、存储和文件操作；记录 Chrome/Edge 实际限制。输出短报告和真实目录映射，不进行全仓重构。

退出标准：安装后可运行一个正式密码向量，并且没有远程依赖或宽权限；决定共享边界和最小宿主适配。如果正式协议尚未确认，只继续原型验证，不冻结扩展兼容合同。

### 阶段 1：核心快捷生成

完成 popup、自动站点识别、手动标识、主密码、默认规则与高级输入、一次性 Worker、生成取消、复制、失效和关闭清理。共享 V1 的密码学和域名核心。验收 E01–E09、E16–E18、E20–E22 的相关项。

### 阶段 2：配置与方案 B 恢复

完成设置页、完整生成页、双向配置与临时参数导入导出、本地存储与并发保护、历史备份及 A/B 恢复测试。禁止加入多配置常驻、自动网站记录和 KDBX 集成。验收 E10–E15、E19、E25、E28。

### 阶段 3：回归、发行与说明

完成视觉、图标、键盘可访问性、真实 Chrome/Edge 验收、V0/V1 全回归、产物门禁及安装/恢复说明。报告所有 28 项状态，失败阻止正式发行。用户确认后再发布商店或 GitHub Release；不以生成 ZIP 等同已发布。

### 后续（仅有明确需求时）

评估 Firefox 与显式填充功能，独立记录用户价值、权限变化、生命周期和测试。无需为了未来的浏览器或自动填充而复杂化首版。

## 15. 最终交付与验收决策

首版应交付：同仓库 extension 源码、必要最小共享模块、独立构建命令、Chromium 扩展 ZIP、安装说明、PWA 配置迁移指南、方案 B 恢复说明、正式黄金向量测试及完整门禁报告。现有 V0/V1 发行物、路径与密码结果不变。

本设计的默认决策：Chrome/Edge 优先；本地完整计算而非网页跳转；Popup + 设置/完整生成页；只读当前标签页；显式复制，不自动填充；文件互通而非自动同步；单活动配置；B 临时使用；不缓存主密码或主密钥；无后台 Service Worker；无需新协议。上述是为降低权限和维护成本所作的设计选择，首版已完成本地实现；实际结果与人工待验收项见第 17 节及实施验收总结。若用户明确要求不同交互（例如一键填入），应单独修订对应需求，而非隐式增加权限。

判断标准：只要用户在 PWA 中已能恢复原密码，导入相同配置后，扩展应在当前网站用更少步骤生成相同密码；即使扩展停止维护或卸载，仍可用 PWA 与外部恢复材料复现所有密码。扩展是快捷入口，不成为新的恢复单点。

## 16. 参考资料

以下公开资料于本次设计时查阅，用于核实平台约束，不替代实际版本测试：

- 原 OnePass upstream（Bookmarklet 的功能及操作）：https://github.com/e-cloud/1pass
- Chrome activeTab 权限：https://developer.chrome.com/docs/extensions/develop/concepts/activeTab
- Chrome popup：https://developer.chrome.com/docs/extensions/develop/ui/add-popup
- Chrome 扩展 CSP：https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy
- Chrome 本地 Storage：https://developer.chrome.com/docs/extensions/reference/api/storage
- Chrome 远程代码限制：https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code
- MDN popup 生命周期：https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/user_interface/Popups
- MDN Clipboard：https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Interact_with_the_clipboard
- MDN 跨浏览器后台机制：https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background
- Playwright 扩展测试：https://playwright.dev/docs/chrome-extensions
- 内部依据：OnePass V1 现有冻结候选、正式发行报告及《个人密码管理与灾难恢复方案 B》（真实仓库内容待核查）。

## 17. 实施核对记录（2026-12-16）

首版已完成本地实现与自动化验收，源码位于 `extension/`，独立构建产物位于 `extension/dist/`，正式发行候选为 `release/onepass-extension-chromium-1.0.0.zip`。入口为 `popup.html`、`options.html`、`generator.html`；Manifest V3，权限仅为 `activeTab` 与 `storage`，无背景 Service Worker、Content Script、`host_permissions`、`tabs`、剪贴板读写权限或远程资源；`minimum_chrome_version` 为 `102`（依据所用 API 的声明下限，不代表完整兼容验证），实际测试版本为 Chrome `159.0.8154.58` 与 Edge `159.0.4402.55`。CSP 采用扩展 Manifest 的 `extension_pages`，Worker 与 WASM 均随包交付并在实际扩展页面运行。

协议仍为正式冻结的 `onepass-modern-v1`，V1 当前发行版本为 `1.0.1`，V0 为 `0.5.2`。扩展直接复用 V1 的 `protocol.mjs`、`kdf.mjs`、`domain.mjs`、`domain.ts`、`policy.mjs`、`argon2.ts`、`worker.ts`、`profile.ts` 纯函数、主样式与 `PolicyEditor.vue`/`Icon.vue`；为完整生成参数组装在 `v1/src/lib/exception.mjs` 抽取了 `buildExceptionDocument`，V1 `GenerateView.vue` 与扩展共用同一函数，其余 V1 修改仅为该函数的类型声明与 4 条单元测试，未修改冻结算法、黄金向量或历史密码输出。扩展内部使用 `chrome.storage.local` 保存一份活动全局配置与必要备份，写入使用 Web Locks、操作开始版本校验与回读验证；临时完整参数（含方案 B 的 Salt B）不写入存储、不污染活动配置，关闭完整生成页即丢弃。

普通手动 Site ID 与当前 PWA 一致在界面边界执行 `.trim()`；完整生成参数文件的 Site ID 原样保留（不 trim、不转换大小写或域名），两侧行为由 A04/A05 跨端对照测试验证。`localhost`、IP、未知后缀等确认规则直接取用 V1 域名解析器返回值，不另设规则。真实工具栏/快捷键的物理点击与物理按键、系统原生剪贴板的真实写入与外部应用粘贴、手工解压安装/卸载重装及视觉与读屏检查为明确列出的人工验收项；自动化只验证其可测部分，未完成前不把本地发行候选标记为最终正式发行通过。逐项 A01–A26 状态、最终门禁结果与人工步骤见 [`docs/OnePass_浏览器扩展实施与验收总结.md`](OnePass_浏览器扩展实施与验收总结.md)。
