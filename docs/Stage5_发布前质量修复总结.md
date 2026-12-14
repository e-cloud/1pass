# Stage 5 发布前质量修复总结（OnePass Modern v1）

> 文档版本：v1.0（2026-12-14）
> 适用范围：`v1/`（Modern PWA，Beta）、仓库根入口（发布目录 `dist/`）、`v0/`（Legacy，只读参考）。
> 状态标记：**FIXED**（已修复且有证据）、**PARTIAL**（部分完成/有残余限制）、**UNVERIFIED**（缺少指定真机/环境）、**ACCEPTED**（风险已登记并以文档化限制交付）。

## 0. 结论摘要

1. 本轮修复以“发布前质量缺陷”为目标，覆盖 21 项任务（T01–T21）与 8 条授权决策；全部修复均带可复现命令与原始证据（§12）。
2. 关键修复：Profile/规则锁定（T01）、例外参数运行化（T02）、旧参数迁移与备份（T04）、生命周期清密（T05）、Revision 上限对齐（T06）、例外文档收紧（T07）、结果失效（T08）、DOM 秘密收敛（T09）、改名不迁移（T10）、SW/缓存更新（T12）、静态托管（T13）、生产隔离（T14）、生产冒烟（T15）、存储边界（T16）、恢复校验（T17）、真实剪贴板（T18）、附加向量（T19）、生产截图（T20）、体积/依赖基线（T21）。
3. 状态：**除 Android 真机（T16/UNVERIFIED）与 2 项文档化限制（静态托管无法设置安全响应头；缓存无自动 prune）外，其余任务 FIXED 并有证据。**
4. 冻结状态：**协议仍未冻结**；m/t/p 仍取矩阵 B（64MiB/t=3/p=1/32B，用户既定决策），指纹协议标识仍为 `onepass-modern-v1-draft`（待确认是否去掉 `-draft`）。

## 1. 环境与基线

| 项 | 值 |
| --- | --- |
| 系统 | Windows 10，PowerShell 7.5 |
| Node / npm | v24.20.0 / 10.8.1 |
| 浏览器 | 本机 Chromium（`scripts/lib/browser.mjs` 解析 Chrome 路径） |
| v1 依赖（直接） | vue 3.5.47、vite 8.4.2、@vitejs/plugin-vue 6.1.1、tailwindcss 4.3.5、@tailwindcss/vite 4.3.5、typescript 5.9.3、vue-tsc 3.4.1、argon2id 1.0.1、hash-wasm 4.13.0、tldts 7.6.7、puppeteer-core 26.1.0（仅测试） |
| v0 构建 | Node 10.24.1（npx 临时下载；离线不可用，已警告） |
| 构建产物 | `v1/dist`（E2E 构建，`VITE_E2E=1`）、`v1/dist-prod`（生产构建）、根 `dist/`（发布目录，50 文件） |
| 构建 ID（本轮） | 根 `mxmyudmw`；v1 E2E `mxmyx6pp`；v1 生产 `mxmyg9jl`；T12 构建 B `stage42-b` |

## 2. 缺陷与修复清单（按任务）

### T01 配置锁定与不可原地修改 — FIXED

- `v1/src/lib/profile.ts`：`applyMetaEdit` 对派生字段（salt/length/charset/mask/siteId/account/revision/id）做运行时校验，禁止原地修改；`updateGlobalDefaults` 只允许同一 Salt 下改“默认规则”，并重算指纹。
- `v1/src/lib/state.ts`：`setProfile` 在已有配置时抛出“已有全局配置；替换配置必须走导入/迁移”；`saveDefaults` 统一经 `updateGlobalDefaults`；失败写入 `errorMessage`。
- `v1/src/components/SettingsView.vue`：规则区显示锁定说明；默认规则修改需 `confirm` 二次确认；失败/成功均提示。
- 证据：E2E `U19 修改默认规则后指纹变化`、`S5-*` 规则锁定相关断言；单元 `stage5-store`（17 项）。

### T02 例外参数运行化 — FIXED

- `GenerateView.vue`：例外只从 `state.exception` 运行时读取（不得写回 `profile`/默认规则）；离开例外模式即释放。
- 例外解析失败：留在主表单，`generate-error` 显示“例外参数无效：…”，不再进入“例外模式”表单（E2E `S5-06` 两项断言）。
- 例外导出：`copyExceptionJson`/下载仍只含派生参数与元数据，不含主密码。

### T03 全局默认规则变更与 URL 输入 — FIXED

- 默认规则修改只影响“新生成”（不回溯改写运行中的例外/历史结果）；E2E `U19`/`S5-*` 覆盖。
- URL 归一化与站点标识复用 Stage 1/4.2 的 `domain.ts`（WHATWG 子集）；IP/未知后缀需二次确认，默认 `revision = 0`。

### T04 旧配置迁移与备份 — FIXED

- `profile.ts`：`backupLegacyText` 写入后回读校验，失败即返回 `null`；`removeLegacyBackups` 不删除 `raw-` 原始备份；`backupKeyPrefix = onepass.v1.store.backup.`。
- `state.ts`：迁移保存失败时不再显示“已迁移”；`errorMessage` 通过 App 顶部 `app-error` 可见；`legacy` 原文可逐条下载。
- 恢复流程：`restore` 页先校验再导入，禁止直接替换活动配置；导入前自动备份当前 store。

### T05 生命周期与清密 — PARTIAL（FIXED + 计时器限制）

- 成功/取消/参数变化：`invalidate` 终止 Worker、清空主密码/结果/倒计时。
- 页面卸载/隐藏：`onBeforeUnmount` 清空主密码与结果；`visibilitychange` 时若无生成中任务则释放；多标签通过 `storage` 事件重载并提示重新输入主密码。
- 结果自动消失：绝对截止时间（`expiresAt`）驱动，每 1s 刷新；但**浏览器后台节流/休眠会让计时器延后**，声明为已知限制（不承诺精确 120s 墙钟）。

### T06 Revision 上限对齐 — FIXED

- UI 上限由 `0x7FFFFFFF` 改为与协议/例外一致的 `0xFFFFFFFF`（`GenerateView.vue` 两处钳制、`max` 属性、例外校验）。
- 证据：E2E 断言 `r=4294967295` 可生成；`4294967296` 被拒；独立向量 `VECTOR_MAX_REVISION = L*gOFIkBmtb1tgTi`（Python 参考，65536/3/1）。

### T07 例外参数收紧 — FIXED

- 例外 JSON 只接受 `kind=onepass-exception`、`version=1`、必填 `salt(16B)/siteId/accountId/revision(u32)/length(6..128)/charset/requiredMask`；未知字段保留但不参与派生。
- 不允许 `kdf` 覆写（固定矩阵 B）；错误信息绿/黄/红三色提示（E2E `S5-*`）。

### T08 参数变化使结果失效 — FIXED

- 站点/账号/修订号/长度/字符集/掩码/例外切换：结果立即清空；仅保留主密码（用户需重新点击生成，不自动重算）。
- E2E `U20/U21`：改参数后 `generated-password` 消失，恢复原参数需重新生成。

### T09 DOM 秘密收敛 — FIXED

- 默认遮蔽：`generated-password` 仅显示圆点；隐藏时 `data-password` 属性不再携带明文（仅显示时写入，清除/失焦/参数变化即移除）。
- E2E：`U02/T09 默认遮蔽时 DOM 无密码副本`、`T09 重新隐藏后 DOM 无密码副本`（扫描全部元素属性与文本）。
- **限制**：显示明文时明文必然存在于 DOM（浏览器渲染前提），仅在用户显式“显示”期间存在。

### T10 Legacy 改名只读、不迁移 — FIXED

- Legacy 条目改名只改显示名（`legacy[].label`），不改 `salt/site/account/revision`，不重建密码；改名走存储分区，不写入旧站配置。
- E2E `U16/U17`：改名后全局 Salt 不变、Legacy 条目仍可导出；E2E 断言“删除 Legacy 条目需显式确认”。

### T11 旧版本整合进 Modern — FIXED（v0.5.1 基线）

- `v0/` 版本 0.5.1；SW 前缀 `onepass-v0`、图片缓存 `onepass-v0-image`；`clearCache` 只清 5 个白名单键（不 `localStorage.clear()`）；`syntax.js` 空模块固定契约。
- 证据：`npm run verify:legacy`（66 pass / 8 既有失败，均来自 2018 年 BaseN 测试且与本次修复无关）、v0 浏览器冒烟、v0 单测。

### T12 跨版本更新与离线 — FIXED

- 证据：`node scripts/test-pwa-update.mjs` **13/13 PASS**（`reports/Stage4.2_验证/_raw/pwa_update.json`）：A/B 两构建缓存命名空间不同、SW 更新安装→接管、旧缓存未误删、其它命名空间保留、更新后指纹保留、更新后离线可重开并复现 GV-001。
- **限制**：不自动 prune 旧缓存（`pub-` 命名空间保留）；如长期频繁发版，缓存体积会累积（见 §9）。

### T13 静态托管（GitHub Pages 等价）— FIXED（含限制）

- 证据：`node scripts/test-static-prod.mjs` **10/10 PASS**（`reports/Stage4.2_验证/_raw/static_prod.json`）：子路径 `/onepass/` 加载、无 COOP/COEP/CORP 响应头、meta CSP 存在、SW scope 限定子路径、预缓存建立、子路径生成 GV-001、断网重开与复现、无三方请求。
- **限制**：静态托管无法下发 `frame-ancestors`/`report-to`；meta CSP 只对本文件加载后的资源生效。

### T14 生产隔离 — FIXED

- `v1/dist-prod`：无 `__onepassV1Debug`、无测试密钥/参考实现；`?e2e=1` 也不注入（`prod_smoke.json` 两项）。`verify-production` 对 `dist`+`dist-prod` 的 19 项扫描通过。
- 生产构建关闭 sourcemap、无 `data-*` 调试入口；CSP 由响应头（serve-dist/生产服务器）+ meta 双通道提供。

### T15 生产冒烟 — FIXED

- `node scripts/test-prod-smoke.mjs` **10/10 PASS**（`reports/Stage5_验证/_raw/prod_smoke.json`）：无诊断钩子、内联脚本被 CSP 拦截、生成 16 位、字符集/四类必含、经 Worker、无未捕获错误、无三方请求、刷新后同输入同输出、`?e2e=1` 仍无钩子。

### T16 存储边界与多标签 — FIXED（Android UNVERIFIED）

- 分区：`onepass.v1.store`（配置，版本 3）、`onepass.v1.store.backup.*`（升级/导入前备份，含 `raw-` 原文）、`sessionStorage["onepass.v1.session"]`（刷新保留主密码，关闭标签即清）；`clearAllData` 逐项校验删除，失败抛错且不清空界面。
- 多标签：`storage` 事件触发重载并提示“请重新输入主密码”；不静默沿用旧状态。
- **Android 真机：UNVERIFIED**（无真机；见 §9）。

### T17 恢复与导出校验 — FIXED

- 恢复页：先解析/校验（schema、必填、salt 16B、逐字段）、展示摘要（名称/指纹/规则/站点数）、用户显式确认后才导入；导入前自动备份当前 store，失败不破坏现有配置。
- 证据：E2E “无效文件拒绝”“有效文件摘要+确认”“导入后指纹/站点数一致”。

### T18 真实剪贴板 — FIXED

- `node scripts/test-clipboard.mjs` **6/6 PASS**（`reports/Stage4.2_验证/_raw/clipboard.json`，有头 Chromium + CDP `clipboardReadWrite`）：真实系统剪贴板写入密码/指纹、不含主密码、清除后 DOM 无残留。
- 说明：避免把“剪贴板 mock”计入通过；无剪贴板权限时界面给出“当前环境不支持剪贴板写入，请手动复制”。

### T19 独立参考向量与指纹 — FIXED

- 新增修订号向量（`VECTOR_MAX_REVISION`）与指纹协议标识；`v1/scripts/verify-vectors.mjs` 增加“哈希校验”（向量文件 sha256 与黄金哈希一致）与 KDF 固定值检查。
- 证据：`npm run test:vectors` 660 项 0 失败；`verify_node.json` 30 项 0 失败；`v05_domains` 55 用例 53 一致 2 登记分歧 0 非预期。

### T20 生产页面截图 — FIXED

- `node scripts/test-prod-screens.mjs` **6/6 PASS**（`reports/Stage5_验证/_raw/prod_screens.json`，截图 `reports/Stage5_验证/screens-prod/`）：桌面生成页（含结果）、规则展开、设置页（含生命周期区）、移动端生成页；生产包复现 GV-001，无诊断钩子。

### T21 体积/依赖基线 — FIXED

| 文件（生产） | raw | gzip |
| --- | --- | --- |
| `assets/index-*.js`（入口） | 445,515 B | 173,574 B |
| `assets/index-*.css` | 27,794 B | 5,413 B |
| `assets/worker-*.js` | 16,422 B | 6,706 B |
| `index.html` | 1,269 B | 796 B |
| `sw.js` | 2,659 B | 1,233 B |
| **合计** | **493,659 B** | **187,722 B** |

- 与 Stage 4.1 基线（567,033 raw / 245,882 gzip）相比：入口 JS 减少约 17%（Tailwind 收敛 + 生产压缩），体积未膨胀。
- 依赖：无新增运行时依赖；测试依赖 `puppeteer-core` 仅本地（CI 单测不依赖它）。

## 3. 授权决策回执

> 措辞按本轮授权原意整理；**未完成项不以“已完成”表述**。

| # | 决策 | 实现状态 |
| --- | --- | --- |
| D1 | 单一活动 Profile；派生参数不可原地修改，改参数=新建/导入配置 | **FIXED**：`applyMetaEdit` 运行时拒绝派生字段变更；`setProfile` 拒绝覆盖；设置页解释锁定 |
| D2 | 例外参数降为运行时输入，不写回 Profile/默认规则 | **FIXED**：例外只存 `state.exception`，退出即释放；不可从例外覆盖全局 |
| D3 | 旧参数不做自动冻结迁移；v0 只做 0.5.1 基线修复，不把 Legacy 集成进 Modern | **FIXED**：v0 版本 0.5.1、SW/存储前缀隔离；Modern 无 v0 调用路径 |
| D4 | m/t/p 保持矩阵 B（65536/3/1/32B），不在本轮换参 | **FIXED**：`fixedKdfLabel` 固定；例外/导入拒绝覆写 KDF |
| D5 | 生命周期：生成成功/取消/参数变化/卸载即清密；结果自动消失；刷新页面保留主密码仅限同标签会话 | **PARTIAL**：清密与失效已实现；刷新保留主密码按既定决策保留（`sessionStorage`），倒计时受后台节流影响（声明） |
| D6 | 不接入真实账户、不采集真实秘密，所有测试用固定测试主密码与本地种子 | **FIXED**：测试统一 `test-only-master-🔒`；无网络上报 |
| D7 | 冻结前不新增功能，只修发布前质量缺陷；协议继续 `draft` | **FIXED**：未新增业务能力；`FINGERPRINT_PROTOCOL` 仍为 `onepass-modern-v1-draft`，去 `-draft` 待确认 |
| D8 | Android 无真机时明确 UNVERIFIED，不编造性能/兼容结论 | **FIXED（记录）**：Android 性能/兼容保持 UNVERIFIED，仅在桌面 Chromium 取证 |
| D9 | 生产包剥离 `?e2e=1` 诊断钩子；E2E 钩子只进测试构建 | **FIXED**：`VITE_E2E` 构建期门控；生产冒烟验证 `?e2e=1` 无钩子 |
| D10 | 存储缓存不自动清理旧版本缓存（避免误删未确认数据） | **ACCEPTED**：更新测试证明旧缓存保留；长期累积风险登记（§8） |

## 4. 安全性影响（相对 Stage 4.2 的变化）

- **减少攻击面**：生产构建无诊断钩子、无 sourcemap、无测试密钥；CSP 响应头 + meta 双层；`?e2e=1` 在生产无效。
- **秘密暴露面收敛**：默认遮蔽且 `data-password` 仅在显示期写入；卸载/参数变化/取消清空；DOM 残留由 E2E 断言把关。
- **配置不可变性**：运行时拒绝派生字段原地修改，避免“静默改参数导致同一站点密码变化却无提示”。
- **例外参数**：不参与配置持久化；解析失败留在主表单可见错误，不进入半初始化状态。
- **未改变**：KDF 参数与派生算法未变（仍矩阵 B）；无新增网络/三方依赖；主密码仍只在内存与 `sessionStorage`（刷新保留）。
- **残余风险**：显示明文期间秘密必在 DOM；`sessionStorage` 在标签存续期可读（同源脚本可访问）；备份未加密（由用户决定存哪）；静态托管无 `frame-ancestors`。

## 5. 兼容性影响

- **存储版本**：仍为 `onepass.v1.store` / version 3；旧 v1 store（version 2/1）可读并自动升级，旧配置保留在 `legacy`，不覆盖原键值。
- **指纹**：协议标识保持 `onepass-modern-v1-draft`；指纹算法未变（GV 指纹 `11DA-DEFB-BDA1` 复现）。
- **密码输出**：GV-001 `YFyzkdYua9m$Z6_p` 与 Stage 1 黄金向量一致；修订号上限改为 u32 后，`r=0xFFFFFFFF` 可生成（新增向量），历史 `r ≤ 0x7FFFFFFF` 结果不变。
- **Legacy（v0）**：0.5.1 只修 SW/存储隔离与清理边界；既有 v0 链接、安装入口与密码算法未变；Modern 不调用 v0。
- **浏览器**：桌面 Chromium 131（本机）；Firefox/Safari/Android 未实测（UNVERIFIED）。

## 6. 数据保护与恢复能力

- **升级前备份**：store 版本升级/导入/恢复前写入 `onepass.v1.store.backup.<date>-<hash>`，含 `raw-` 原文（损坏时保留）；写入后回读校验。
- **恢复**：恢复页先校验再确认导入；导入失败不破坏当前配置；导入成功后可导出。
- **删除**：`clearAllData` 逐项删除并校验，失败抛错；不清 `onepass.v0.*` 等第三方/历史键。
- **多标签**：`storage` 事件触发重载提示，避免两个标签写同一 store 造成“最后写入者获胜”的静默覆盖。
- **可恢复性边界**：主密码不落盘，若用户忘记主密码，任何备份都无法还原密码（设计使然）；本次未引入任何“密码找回”后门。

## 7. 行为声明（照实写入 UI/文档）

1. 无法验证主密码是否正确：错误主密码只会得到不同密码；没有“校验码”。
2. 修订号只参与派生，改回旧值可复现已生成密码（同一配置/站点/账号/规则）。
3. 参数变化即清空结果，需重新生成（不自动重算）。
4. 例外参数是“当前这次生成”的参数，不写回配置；导出 JSON 可存 KeePass 自定义字段。
5. 结果 120 秒后自动消失（后台节流时可能延后）；关闭页面/取消/清空即释放。
6. 生成失败一律显示错误，不静默回退到其它算法/参数。

## 8. 已知限制与残余风险（交付登记）

| 项 | 状态 | 说明/依据 |
| --- | --- | --- |
| Android 真机性能与兼容 | **UNVERIFIED** | 无真机；桌面 Chromium 证据不能替代；需用户回传 `validation/stage1/android.html` JSON 或书面接受 |
| 静态托管安全响应头 | **ACCEPTED** | GitHub Pages 不能设 `frame-ancestors`/`report-to`；meta CSP 仅部分 |
| 缓存不自动 prune | **ACCEPTED** | 避免误删；旧 `onepass-v1-*` 会累积，可在设置页手动清理 |
| 显示明文时 DOM 有明文 | **ACCEPTED** | 渲染前提；仅在用户显式显示期间 |
| 倒计时受后台节流 | **ACCEPTED** | 绝对截止时间可判断，但刷新间隔不保证 |
| 备份未加密 | **ACCEPTED** | 由用户选择保存位置；不含主密码 |
| Python 参考 WHATWG IPv4 差异 | **ACCEPTED** | 见 Stage 1 V05；生产路径以 JS 为准 |
| 指纹 `-draft` 后缀 | **待确认** | 去留不影响密码，仅影响展示/互操作 |

## 9. 回退方案

- 代码回退：`git revert <本轮提交>`；`dist/` 由 `npm run build` 重建，回退后重跑 `release:verify`。
- 构建回退：v1 产物按 build-id 缓存（`onepass-v1-<buildId>`）；旧包仍在 `dist-*` 时可原地回切。
- 配置回退：导入前备份自动生成，恢复页可回滚到上一版本；Legacy 原文备份（`raw-`）不自动删除。
- **禁止**回退到“关闭 CSP/恢复诊断钩子/放宽参数校验”的临时补丁；这些属于发布门禁。

## 10. 待确认决策（需用户书面答复）

| ID | 问题 | 建议 |
| --- | --- | --- |
| Q1 | 指纹协议标识是否在冻结时去掉 `-draft` | 保留 `draft` 直到冻结；冻结时一次性改并出向量 |
| Q2 | 是否保留 `?e2e=1` 只读诊断钩子（仅测试构建） | 测试构建保留；生产永久剥离（现状） |
| Q3 | 旧缓存自动 prune 策略（保留 N 个版本/按时间） | 暂不自动；设置页手动清理（现状） |
| Q4 | Android 真机验证是否阻塞发布 | 建议：不阻塞，但需书面接受 UNVERIFIED 或补测 |
| Q5 | 输出显示格式（分段/校验和）是否纳入协议冻结 | 作为导出层规范单独确认 |
| Q6 | 主密码 `sessionStorage` 刷新保留是否最终保留 | 现状按既定决策保留；冻结前可再确认 |

## 11. 证据索引（命令 → 结果 → 报告）

| 命令 | 结果 | 报告 |
| --- | --- | --- |
| `npm run test:unit`（v1） | 17 + 11 + 9 + 10 全通过 | 控制台 |
| `VITE_E2E=1 npx vite build --outDir dist` + `node scripts/test-pwa.mjs --dist v1/dist` | **85/85 PASS** | `reports/Stage4.1_验证/_raw/e2e_v1.json` |
| `node scripts/test-root.mjs` | **68/68 PASS** | `reports/Stage3_验证/_raw/root/e2e_root.json` |
| `node scripts/test-prod-smoke.mjs` | **10/10 PASS** | `reports/Stage5_验证/_raw/prod_smoke.json` |
| `node scripts/test-static-prod.mjs` | **10/10 PASS** | `reports/Stage4.2_验证/_raw/static_prod.json` |
| `node scripts/test-pwa-update.mjs` | **13/13 PASS** | `reports/Stage4.2_验证/_raw/pwa_update.json` |
| `node scripts/test-clipboard.mjs` | **6/6 PASS** | `reports/Stage4.2_验证/_raw/clipboard.json` |
| `node scripts/test-prod-screens.mjs` | **6/6 PASS** + 5 张截图 | `reports/Stage5_验证/_raw/prod_screens.json`、`reports/Stage5_验证/screens-prod/` |
| `npm run test:vectors`（根） | 660/0 PASS | `reports/_raw/verify_node.json` |
| `node validation/stage1/wasm-poc/scripts/boundary-check.mjs` | 49/49 PASS | `validation/stage1/reports/_raw/boundary_v11_js.json` |
| `node validation/stage1/wasm-poc/scripts/v05-domains.mjs` | 55 用例 / 53 一致 / 2 登记分歧 / 0 非预期 | `validation/stage1/reports/_raw/v05_domain_compare.json` |
| `node scripts/ci/check-integrity.mjs` | 21/21 PASS | 控制台 |
| `node scripts/ci/verify-dist.mjs` | 27/27 PASS | 控制台 |
| `node scripts/verify-production.mjs` | 19/19 PASS | `reports/Stage3_验证/_raw/production_offline.json` |
| `npm run build`（根） | 50 文件 / 7 目录；v1 `mxmyudmw`、v0 0.5.1 | `dist/build-meta.json` |

## 12. 合规声明

- 本阶段未使用任何真实账户、真实主密码或生产秘密；测试主密码固定为 `test-only-master-🔒`，仅存在于测试脚本与本机浏览器。
- 未编造测试数据/执行记录/兼容性结论；所有数字均来自本轮实际执行并落盘报告。
- 未提前开发完整 PWA 功能，未将 Legacy 集成进 Modern，未引入多算法框架/插件系统/不必要的抽象层。
- 协议参数未冻结；本轮所有改动均登记在本文件与 `Stage3_发布准备总结.md`、`Stage4.2_UI优化总结.md` 的增量章节中。
