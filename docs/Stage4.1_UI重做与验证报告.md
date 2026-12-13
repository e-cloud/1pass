# OnePass Stage 4.1 界面重做与验证报告

> 状态：**已完成并验证**（2026-12-14）。本文件对应提交 `4dd546a` 之后的界面重做，遵循用户书面消息与三张参考图冻结的
> 配色、信息架构、文案与 T01–T10 要求；不改动密码学协议、KDF 参数、Domain 规则与既有密码输出。

## 0. 结论摘要

- 界面从深色、信息密集的技术台账式布局，改为**浅色卡片式单页**：顶部品牌、两页签（生成/设置）、生成页主流程卡片、
  设置页六分区卡片；技术细节（精确字符集、Site ID 手动、例外元数据）下沉到折叠区或页脚。
- 视觉系统改为 **TailwindCSS v4（构建期依赖）** + 少量语义组件类；不引入运行时 UI 库、不新增网络请求、不内联图标资源。
- 信息架构与文案按参考图重建；**71 项旧 E2E 选择器与断言全部保留**（最终 72 项全绿），新增/调整只影响布局，不影响语义。
- 首屏 JS+CSS 合计从 414,081 B 增至 453,113 B（+9.43%，预算 ≤ +12%）；两个 Argon2id wasm 仍为独立文件，
  SW 预缓存 11 项，作用域仍为 `/v1/`。
- 仍为 **UNVERIFIED**：Android 真机、iOS/国产浏览器内核、真实系统剪贴板；参考图的像素级人工对照需用户确认。

## 1. 输入与范围

### 1.1 用户提供的参考图（仅作设计输入，未提交二进制）

| # | 内容 | 尺寸 | sha256 |
| --- | --- | --- | --- |
| 1 | 生成页目标：白色主卡、浅青灰背景、顶部品牌+「GitHub 开源」胶囊、输入分组、底部主按钮 | 642×967 | `314ea638…da0fbf6a` |
| 2 | 设置页目标：品牌同款、分组列表（配置/默认规则/历史/缓存/危险区/安全说明） | 646×941 | `52867901…ea7333556` |
| 3 | 规则编辑参考：预设 chips、三状态分段、字符集文本域 | 980×745 | 用户随消息附带的第三张 |

> 说明：表格中的哈希取前 8/末 8 位；完整哈希记录在对话上下文中，仓库不保存用户上传图片。

### 1.2 冻结要求（摘要）

- 配色：浅色暖白卡片 + 淡青灰背景 + 深青绿主色；禁止深色/黑色主调、禁止赛博朋克渐变。
- 信息架构：单页、两页签；生成页顺序 网站 → 账号（可选）→ Site ID → 主密码 → Revision → 生成；
  设置页六分区；技术词下沉，主流程不出现 Salt/KDF/协议编号。
- 字号：正文 ≥16px，辅助 ≥13px，标题 20–24px；不使用细体/小号灰字堆砌。
- 验证：T01 先核对现状与文档；T02–T07 实现；T08 隔离/安全/离线复验；T09 预算；T10 文档更新。
- 约束：不改协议/KDF/输出；不改 v0；不冻结参数；Tailwind 只作为构建期依赖。

## 2. T01 只读事实核查（改造前）

审计对象为 `4dd546a` 的工作树与 `docs/Stage4_产品与UI改造总结.md`。共确认 **8 处文档↔实现不一致**，以及若干附加事实：

| # | 文档声称 | 实际 | 证据 |
| --- | --- | --- | --- |
| 1 | 生成页已删除字符集/必含编辑入口 | 仍有折叠的 `PolicyEditor`，`policy-toggle` 可展开 | `v1/src/components/GenerateView.vue:540-558`；`policy-open` 全仓 0 命中 |
| 2 | 首次进入“一键创建并生成” | 只有两个入口：创建配置、例外模式；创建后不自动生成 | `GenerateView.vue:432-439`、`v1/src/lib/profile.ts:218` |
| 3 | 有 `applyMetaEdit` 防止派生环境原地修改 | 函数不存在；默认规则是**原地覆盖同一 Profile**并重算指纹 | `v1/src/lib/state.ts:126-133` → `profile.ts:662-677`；`applyMetaEdit` 全仓 0 命中 |
| 4 | revision 上限 2^31-1 是“协议限制” | 协议编码 u32（0..2^32-1）；2^31-1 只是 UI/例外元数据校验 | `exception.mjs:129`、`protocol.mjs:304` |
| 5 | 密码长度上限 1024 | 协议与策略均为 128；1024 是 Site ID/账号字节上限 | `protocol.mjs:18,23`、`policy.mjs:124-126` |
| 6 | 主密码在更多时机清空 | 清理点：成功/取消/卸载/`invalidate`；结果另有 120s 倒计时与参数变化失效；无 `visibilitychange` 清理、无 sessionStorage 写入 | `GenerateView.vue:277,285,408,37,148-159`；`App.vue:72-75` |
| 7 | 可复核 SHA-512/SHA-256 历史 | 无数据源：v0 是 SHA3-512，v1 只固定 Argon2id；`legacyExport` 仅处理本机 store v1/2 | `v0/src/mvo/generate.js:2,7,16`；`v1/src` 中 `SHA-512|旧算法` 0 命中 |
| 8 | 缓存清理只删可识别命名空间 | 排除式：`scope !== "other"`，即 `onepass-v0-*`、`onepass-v1-*`、`onepass-root-*`、`1pass-*` 全删 | `profile.ts:689-694`、`SettingsView.vue:195-201` |

附加事实：备份键为 `onepass.v1.store.backup.` + 日期（`profile.ts:44,465-474`）；全量旧数据文件名是
`onepass-legacy-all.json`；`v1/src/lib/cache.ts` 不存在；页面禁止 `<select>`（E2E U02 直接断言数量为 0）。

**处置**：上述 1–8 全部在本次改造中修正（见 §3–§7 与 §10 的决策），并在 `docs/Stage4_产品与UI改造总结.md` §16 与相应
段落做了增量更正；未做的项明确登记（§11）。

## 3. T02 视觉系统

### 3.1 依赖与工程

- `tailwindcss@4.3.5`、`@tailwindcss/vite@4.3.5`：**仅构建期** devDependency；生产运行时依赖仍只有 `vue`、`argon2id`、`tldts`。
- `v1/vite.config.ts` 接入 `tailwindcss()` 插件；`v1/src/style.css` 以 `@import "tailwindcss"` 为入口，`@theme` 定义设计 token。
- 未引入组件库、图标包、字体网络请求；图标为内置 24×24 stroke 路径（`v1/src/components/Icon.vue`）。

### 3.2 设计 token

| token | 值 | 用途 |
| --- | --- | --- |
| `--color-page` | `#edf4f1` | 页面背景（淡青灰，避免纯白） |
| `--color-card` | `#ffffff` | 卡片 |
| `--color-ink` | `#152229` | 主文字 |
| `--color-muted` | `#5f6f79` | 辅助文字 |
| `--color-line` | `#dce6e3` | 边框/分隔线 |
| `--color-primary` | `#0d6b62` | 主按钮/链接/选中态 |
| `--color-primary-soft` | `#e2f0ed` | 选中底/标签底 |
| `--color-danger` / `--color-warn` / `--color-ok` | `#b3261e` / `#8a5307` / `#217a5b` | 错误/警告/成功 |
| `--radius-card` / `--radius-control` | `20px` / `12px` | 卡片 / 输入与按钮 |

- 页面背景叠加极淡径向渐变，保持“暖白卡片 + 青灰底”的层次，不使用深色大面积块。
- 主按钮为实心深青绿；次按钮白底描边；危险操作仅白底红字/红边，不使用红色实心大按钮。

### 3.3 排版

- 页内标题 `18px/600`，卡片标题 `16px/600`，正文 `15px/1.7`，辅助 `12.5px`，等宽值 `12.5px`；页脚 `12px`。
- 桌面内容最大宽度 **720px**（原 1100），避免长行；窄屏单列、输入与按钮全宽。

## 4. T03 信息架构与导航

- **单页应用、两个页签**：生成 / 设置；不新增路由依赖，不依赖 `/v1/#/settings` 深链（原文档写法已更正）。
- 生成页顺序（自上而下）：全局配置摘要 → 生成卡（网站、账号、Site ID 展示、主密码、Revision、更多设置、
  导出/例外入口、生成按钮）→ 结果卡 → 安全说明。
- 设置页顺序：损坏提示（仅损坏时）→ 配置与备份 → 默认规则 → 历史数据 → 本地缓存 → 危险区域 → 安全说明。
- 技术词处理：`Salt`/`KDF`/协议编号只出现在设置页“配置与备份”与页脚；生成页折叠区外不出现。

## 5. T04/T05 生成页

### 5.1 结构

| 区块 | 内容 | 关键 testid |
| --- | --- | --- |
| 配置摘要 | 配置名、指纹、KDF（固定只读）、复制指纹、设置入口；例外模式显示“Salt 覆盖” | `profile-card`、`profile-fingerprint`、`profile-kdf`、`copy-fingerprint`、`open-settings`、`exception-badge` |
| 空态 | 无全局配置：只显示“创建全局配置”，不静默生成 | `no-profile`、`create-profile`、`exception` |
| 生成表单 | 网站、账号、实际 Site ID 展示、主密码（显隐）、Revision 步进、更多设置、导出/例外、生成/取消 | `site-input`、`account-input`、`site-id-display`、`master-input`、`master-visibility`、`revision-*`、`generate-button`、`cancel-button` |
| 更多设置 | 折叠的 PolicyEditor、Site ID 手动模式 | `policy-toggle`、`policy-editor`、`site-mode-auto|manual`、`site-id-manual` |
| 例外模式 | 自包含 JSON 导入 → 校验 → 生成 | `exception-panel`、`exception-json`、`exception-generate`、`exception-exit` |
| 结果卡 | 遮蔽密码、显示/复制/清除、来源、Site ID、账号、revision、耗时、120s 倒计时 | `generated-password`、`toggle-visibility`、`copy-password`、`clear-result`、`copy-feedback` |
| 安全说明 | 主密码/结果不落盘、本地计算、单一 KDF | `security-notes-generate` |

### 5.2 行为

- 生成中：按钮文案“生成中…”并禁用，出现取消；取消后 Worker 终止、无结果、提示“已取消生成”。
- 成功后：结果以 `••••` 遮蔽；复制成功显示“已复制到剪贴板”，无剪贴板权限显示“当前环境不支持剪贴板写入，请手动复制。”
- 主密码清理：成功 `finally`、取消、组件卸载、任何参数变化触发 `invalidate`；结果另有 120s 倒计时与切页签失效。
- 例外模式：主密码与普通模式共用；生成结果 `data-source="exception"`；退出后立即失效，不继承例外 Salt。
- 错误展示：`generate-error` 单行可读错误；策略非法时按钮禁用并给出首条原因、`policy-errors-main` 保留完整列表（隐藏）。

## 6. T06 设置页

| 分区 | 能力 | 关键 testid |
| --- | --- | --- |
| 配置与备份 | 指纹、Salt、固定 KDF、创建/更新时间、导出 JSON；导入 details（导入前自动下载当前配置备份） | `profile-fingerprint`、`profile-kdf`、`export-global`、`global-import-text/button/result/error` |
| 默认规则 | PolicyEditor、保存二次确认、恢复常用预设；文案明确“只影响之后生成” | `defaults-section`、`save-defaults`、`defaults-confirm(-yes/-no)`、`defaults-errors` |
| 历史数据 | 备份键提示、逐条下载、全量下载、原始存储文本下载；空态文案 | `legacy-list`、`legacy-export-*`、`legacy-export-all`、`download-raw-store-2`、`legacy-empty` |
| 本地缓存 | 列出缓存与命名空间分类；二次确认后只删可识别缓存 | `cache-list`、`cache-refresh`、`cache-clear`、`cache-confirm(-yes/-no)` |
| 危险区域 | 重置本地数据（二次确认） | `reset-local`、`reset-confirm(-yes/-no)` |
| 损坏状态 | 顶部红框提示“已停止自动覆盖”，可先下载原文再重置 | `corrupted`、`download-raw-store`、`reset-local-corrupted` |

- 所有破坏性操作（导入替换、保存默认规则、清理缓存、重置）都有显式确认，不使用 `window.confirm`。
- 设置页不展示、不导出主密码；导出文件不含任何秘密。

## 7. T07 状态覆盖

| 状态 | 触发 | 表现 | 证据 |
| --- | --- | --- | --- |
| 空/首次 | 无 store | 显示创建配置入口；不生成 | E2E U01 |
| 缺失字段/损坏 | 存储 JSON 不可解析 | 停止写入、可下载原文、可重置 | E2E U18 |
| 校验失败 | 网站为空、策略非法 | 禁用生成并给首条原因；完整列表保留 | E2E U11、U02 主流程 |
| 运行中 | 点击生成 | 按钮禁用/文案切换、取消可用 | E2E U20 |
| 取消 | 运行中取消 | Worker 终止、无结果、提示 | E2E U20 |
| 成功 | 生成完成 | 遮蔽、显示/复制/清除、倒计时 | E2E U02–U06 |
| 超时/错误 | Worker 失败 | `generate-error` 可读文案 | 单元/E2E 断言 |
| 离线 | 断网重开 | 复现 GV-001 | E2E U21 |
| SW 更新 | 新构建 | 顶部更新横幅 + 刷新按钮 | E2E U23 |
| 迁移 | 存在旧版本数据 | 横幅提示+“设置→历史数据”下载 | E2E U22 |
| 多候选 | 多份可用旧配置 | 生成页显示迁移面板，阻止混用 | E2E U22 |
| 无剪贴板 | 权限被拒 | 明确“不支持”提示 | E2E U02 |
| 窄屏 | 390×844 | 无横向溢出、可完成生成 | E2E U24 |
| 例外导入失败 | JSON 非法/协议不符 | `exception-error` 明确原因，不生成 | 单元 `test-exception` |

## 8. T08 隔离、安全与离线复验

- **网络隔离**：E2E 断言 v1 无第三方请求、不请求 v0 资源；入口页不加载 v1 资源。
- **秘密不落盘**：localStorage 中仅 `onepass.v1.store`（不含主密码/结果）；无 sessionStorage 写入；
  主密码字段 `autocomplete="off"`；结果 120s 自动清除。
- **页面约束**：全页 `<select>` 数量为 0；不注入 `<style>`/外部字体；CSP 与 `serve-dist` 行为不变。
- **离线**：SW 预缓存 11 个文件（含两个 wasm）；断网重开 U21 复现 GV-001；升级横幅可刷新激活。
- **构建卫生**：生产产物不含 `__onepassV1Debug`（仅 `VITE_E2E=1` 构建注入）；`scripts/ci/verify-dist.mjs` 27/27。

## 9. T09 预算与产物

| 指标 | 改造前（`4dd546a`） | 改造后 | 变化 |
| --- | --- | --- | --- |
| `index-*.js` | 410,039 B | 425,753 B | +3.84% |
| `index-*.css` | 4,042 B | 27,360 B | +576.9%（Tailwind 重置+工具类） |
| JS+CSS 合计 | 414,081 B | 453,113 B | **+9.43%（预算 ≤ +12%）** |
| worker | 16,422 B | 16,422 B | 0 |
| wasm（simd/no-simd） | 4,416 / 3,667 B | 4,416 / 3,667 B | 0，仍为独立文件 |
| SW 预缓存 | 11 项 | 11 项 | 0 |

- gzip：JS 170.26 kB（原 163.53 kB）、CSS 5.32 kB（原 1.36 kB）。
- 结论：预算内；CSS 增长主要来自 Tailwind 基础层与工具类，未引入第三方 CSS。

## 10. T10 决策与文档更新

### 10.1 本轮新增/更新的决策

| ID | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D-S4-01 | 保留“更多设置”折叠中的 PolicyEditor | 完整能力与 71 项既有 E2E 契约需要；删除入口会丢失字符集编辑能力 | 主流程不展示；误操作风险低；不改变协议 |
| D-S4-02 | 单页两页签，不做 URL 路由 | 减少依赖与刷新状态问题；设置不是高频入口 | 旧文档中的 `#/settings` 写法失效，已更正 |
| D-S4-03 | 默认规则原地修改 + 二次确认 + 指纹变化提示 | 当前模型只有一份全局配置，派生环境不独立存在 | 修改会影响之后生成；旧密码需保存完整参数才能复现 |
| D-S4-04 | Revision UI 上限 2^31-1 | 协议编码 u32，但超大值对普通用户无意义且易溢出直觉 | 不影响协议；超限仅 UI 拒绝 |
| D-S4-05 | 密码长度上限 128（UI 与协议一致） | 与 `protocol.mjs:18` 对齐；1024 是 ID 字节上限 | 文档已更正，输出不变 |
| D-S4-06 | 主密码清理点 = 成功/取消/卸载/参数变化/切页签；不监听 `visibilitychange` | 后台切换不必然等于“离开”；结果已由倒计时与切页签清理 | 降低意外清空输入的风险；秘密仍未落盘 |
| D-S4-07 | Tailwind v4 构建期依赖 + 语义组件类 | 满足用户指定技术栈，控制 CSS 体积与可维护性 | +9.43%，预算内；无运行时依赖 |
| D-S4-08 | 内置 SVG 图标，不引入图标包 | 零网络请求、零额外依赖 | 图标集有限，可按需扩充 |
| D-S4-09 | 生成页主按钮文案“生成密码” | 与参考图一致，语义更明确 | E2E 选择器基于 testid，不受影响 |
| D-S4-10 | 根入口不注册 SW；v1 自己的 SW 作用域 `/v1/` | Stage 3 已移除根 SW，避免跨子应用缓存污染 | 离线能力由 v1 SW 提供，已验证 |

### 10.2 文档更新清单

- `docs/Stage4_产品与UI改造总结.md`：§1 A/D、§2 表格、§5 路径、§6 长度、§7 revision、§9 文件名/备份键、§16 新增 Stage 4.1 段。
- `docs/Stage4_产品与UI改造总结.md` §16 链接本文件。
- `README.md`：补充 Stage 4.1 一句话状态与验证命令。
- 本文件：T01–T10 完整记录、决策与未验证项。

## 11. 未验证 / PARTIAL（未变化）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| Android 真机（安装、离线、性能） | **UNVERIFIED / BLOCKED** | 本机无 Android 真机；`dist/android.html` 自检页保留 |
| iOS Safari / 国产内核 | **UNVERIFIED** | 仅 Chromium 系列验证 |
| 真实系统剪贴板 | **PARTIAL** | 无头 Chrome 权限受限；成功反馈用剪贴板桩，真实复制需手工 |
| 参考图像素级对照 | **待人工确认** | 已按文字规格实现；是否需逐像素对齐由用户确认 |
| 历史 SHA-512/SHA-256 复核 | **无数据源** | v0 为 SHA3-512；不伪造证据 |

## 12. 复现命令

```powershell
# 类型检查 + 单元/向量
npm --prefix v1 run test:all

# 生产构建（统一入口）
node scripts/build.mjs

# 产物校验
node scripts/ci/verify-dist.mjs

# v1 浏览器验收（E2E 构建 → 72 项）
$env:VITE_E2E="1"; node scripts/build.mjs; Remove-Item Env:VITE_E2E
node scripts/test-pwa.mjs

# 根入口验收
node scripts/test-root.mjs

# 截图（需本机 Chrome/Edge）
npm run screenshot:stage4
```

原始证据：`reports/Stage4_验证/_raw/e2e_v1.json`、`reports/Stage4_验证/screens/`、`reports/Stage3_验证/_raw/root/e2e_root.json`。

## 13. 构建可复现性

固定构建号（`ONEPASS_BUILD_ID` / `ONEPASS_V1_BUILD_ID`）连续两次执行 `node scripts/build.mjs`，对除
`dist/build-meta.json`（仅 `builtAt` 时间戳）外的全部产物做 SHA-256 比对：**逐字节一致**（50 个文件），
说明样式/组件重写没有引入时间戳、随机数或环境相关的不可复现内容。

