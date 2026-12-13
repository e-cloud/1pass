# OnePass Stage 4 产品与 UI 改造总结

日期：2026-12-14
范围：仅改 `v1/`（PWA 前端）与与之配套的 E2E/CI/文档；**未改动**协议、KDF 参数、域名规则算法与 `/v0` Legacy 行为。
基线：Stage 3 结束时的提交（根入口 `onepass-root-*` 已退役、v1 收敛为单一全局配置模型）。
状态：**已完成实现与验证，未冻结任何参数，未向远端推送。**

---

## 0. 结论摘要

- v0 时代“每个站点一个配置、生成页配置栏、多套算法（SHA-512/SHA-256/Argon2id）”的交互已移除；v1 收敛为
  **一份全局配置 + 每次输入网站/账号/修订号**，普通用户打开即可用。
- 密码学输出**未变**：黄金向量 GV-001 在新 UI 下仍为 `YFyzkdYua9m$Z6_p`，Node/浏览器双实现与 Stage 1 参考实现逐字节一致。
- 旧配置数据**只读保护**：原文同步备份、可按条或全量下载、可导出旧算法产物、可导入新全局配置；不自动删除、不自动转换。
- E2E：v1 72 项、根入口 68 项、产物校验 27 项、类型检查全部通过（原始数据见 `reports/Stage4_验证/`）。
- 仍未验证：Android 真机、真实剪贴板（无头 Chrome 权限受限，已用手工步骤覆盖）。
- **2026-12-14 追加**：用户对当前 UI 的配色与信息架构明确否定；现状、差距、可选项与待外部审阅的问题
  已单独记录于 [`docs/Stage4_UI现状与外部审阅.md`](Stage4_UI现状与外部审阅.md)。本文件 §2–§14 描述的是
  **功能实现**，不代表视觉/信息架构已达标；审阅结论出来前不实施配色、Tailwind 或信息架构改造。

---

## 1. 目标（来自用户书面要求）

1. 做深度检查，贴合用户使用需求，而非只满足技术验收。
2. 不提前开发完整 PWA；不把 Legacy 集成进 Modern；不引入多算法框架/插件系统/多余抽象。
3. 不编造测试数据、执行记录或兼容性结论；不使用真实账户密码与秘密数据。
4. 缺少 Android 真机时明确标记 PARTIAL/BLOCKED。
5. 发现实质问题给出最小修订方案，并解释安全性、密码输出、恢复能力影响。
6. 未完成验证的候选参数不得擅自冻结。

Stage 4 追加要求：

- **A. 功能裁剪**：删除对普通用户没有实际使用场景的功能：用户自建多个配置、生成页配置栏、多套算法选择（SHA-512、SHA-256
  仅保留只读历史能力或删除）、字符集与必含规则在生成页的编辑入口；仅保留：**一份全局配置、输入网站、生成密码、复制密码**。
- **B. 普通用户流程**：打开 PWA 完成一次生成（输入网站→输入主密码→生成→复制），不因配置、算法、版本等概念中断；
  Global Profile 默认存在，首次进入不要求“创建配置”；网站/账号/修订号临时输入，不产生站点配置或历史条目。
- **C. 字符集与必含**：字符集统一为“完整有序字符集”一项，必含由掩码决定；不自动排序/去重；编辑规则不静默改变已有密码。
- **D. Revision**：作为页面内临时参数（站点、账号、修订号一起输入）；**不强调**、默认折叠或不显示；不自动递增。
- **E. 密码学输出不变**：不得改变 Modern 协议的密码学输出（标签、编码、KDF 参数、字符集/掩码语义、Site ID/账号/修订号参与方式）；
  相同输入必须与 Stage 1 黄金向量逐字节一致。
- **F. 旧配置与数据保护**：可查看/下载/导出/导入；不自动删除、不自动转换、不混用来源；无法复核时明确告知并保留原文。
- **G. PWA 与离线**：支持安装、升级、离线、数据保存；页面刷新、断网重开、升级、缓存清理后，已生成密码的复现条件仍完整。
- **H. 响应式**：手机竖屏/base 页面/窄屏不横向溢出；桌面端不异常放大；遮罩与复制可用。

---

## 2. 对照要求的落地

| 要求 | 实现 | 证据 |
| --- | --- | --- |
| A 裁剪 | 删除 `ProfilesView.vue`（多配置/站点历史/算法选择）与 `session.ts`；生成页不再有配置栏、算法选择、字符集/必含入口；设置页只保留全局配置、默认规则、导入、历史、缓存、重置 | `v1/src/App.vue` 两页签；`scripts/test-pwa.mjs` U01/U02/U03 |
| B 普通流程 | 生成页 = 网站地址 → Site ID（自动/手动）→ 账号（可选）→ 修订号（0）→ 主密码 → 生成/复制；首次无配置时可一键“创建并生成” | E2E U01–U13、U24 |
| C 字符集 | `charset` 为完整有序串（顺序敏感），`requiredMask` 位序 小写/大写/数字/符号；编辑器提供 4 个预设与逐类 禁止/允许/必含，并展示“必含类别”与顺序警告；不静默排序 | `v1/src/lib/policy.mjs`、`PolicyEditor.vue`、E2E U07–U10 |
| D Revision | 页面内数字输入 + −/+ 按钮，范围 0..2^31-1；不写存储、不自动递增；默认显示（见 D-S4-03） | E2E U06 |
| E 输出不变 | 未改 `protocol.mjs`/`worker.ts`/KDF 参数；GV-001 全链路复现 | E2E U02/U04/U13/U14/U21；`verify-vectors` 660 项 |
| F 旧数据 | store v3：`legacy[]` 原文 + `legacyExport` 下载（含 SHA-512/SHA-256 可复现件）、全量/逐条下载、原始存储文本下载、导入新全局配置；迁移候选必须用户选择 | E2E U18/U19/U20/U22 |
| G PWA/离线 | 安装清单、SW 预缓存 11 项、升级横幅、断网重开复现 GV-001、缓存分类清理 | E2E U21；`v1/src/sw.ts` |
| H 响应式 | 390×844 无横向溢出、生成可用；桌面最大宽度 1100 | E2E U24；截图 `reports/Stage4_验证/screens/` |

---

## 3. 发现并修复的偏差（Stage 3 遗留 / 自测发现）

1. **生产构建仍可开启 `?e2e=1` 诊断钩子**（`__onepassV1Debug` 注入 store/derivation）——生产包会把内部状态暴露给页面脚本。
   修复：`v1/src/App.vue` 仅在 `import.meta.env.VITE_E2E === "1"` 时注册；CI 新增断言（生产产物不得出现该标识或测试主密码）。
2. **E2E 夹具使用 `192.168.1.1`/`localhost` 等非法或特殊站点**，与域名规则语义不符，掩盖了 IP/私有后缀分支。
   修复：改用 `docs.example.org`/`status.example.io`；并保留 TLD 规则的真实行为测试。
3. **迁移候选 `activeProfileId` 与黄金 Salt 不一致**，U22 会误判“候选不可复现”。
   修复：夹具改为与 GV-001 相同的 Salt；迁移候选必须由用户显式选择。
4. **例外模式换 Salt 时生成被自己的 watcher 终止**（`effective` 变化触发 `invalidateResultOnly`，刚建的 Worker 被 kill）。
   修复：`parseAndGenerate` 先 `await nextTick()` 让失效逻辑落定，再启动派生；U14/U16 覆盖。
5. **无头 Chrome 剪贴板权限被拒**导致“复制成功”断言不可靠。
   修复：E2E 用 `evaluateOnNewDocument` 注入剪贴板桩验证“成功反馈”，并删除剪贴板验证“不支持”提示；真实复制列为手工步骤。
6. **“有序字符集”用例遗漏大写字母**，未真正覆盖保序语义。
   修复：用例改为 `ZYX…CBAzyx…cba0123456789!@#$%^&*_-`，验证输出只含该集合且文字顺序未被改动。
7. **生成页标题重复**（“全局配置：全局配置”）与**修订号控件折行**（窄容器导致 −/0/+ 竖排）。
   修复：标题改“当前配置”；CSS 为 `.revision` 加 `nowrap`、行底对齐、输入宽度固定。
8. **摘要文案暴露 `mask=15` 原始位**，普通用户不可读。
   修复：统一走 `policySummary()`，输出“必含小写字母 / 必含大写字母 / 必含数字 / 必含特殊符号”。

---

## 4. 删除与移除

- 删除文件：`v1/src/components/ProfilesView.vue`（多配置、站点历史、算法选择入口）、`v1/src/lib/session.ts`（sessionStorage 会话记忆）。
- 移除入口：生成页的站点配置侧栏、算法后端选择、KDF 参数选择、会话密码开关、创建配置引导页。
- 保留但只读：旧配置原文（`legacy[]`）、旧算法导出的可复现件（`legacyExport`），不做自动转换。

---

## 5. 普通用户操作路径

1. 打开 `https://<站点>/v1/`（首次进入若无全局配置，页面只显示“创建并生成”一个按钮）。
2. 输入网站地址（如 `example.com` 或登录页 URL），确认“实际参与计算”的 Site ID。
3. （可选）输入账号；需要轮换密码时改“修订号”。
4. 输入主密码 → 点“生成密码” → 复制；主密码与结果在生成结束/取消/离开页面后清除，不落盘。

设置页（`/v1/#/settings`，或页签“设置”）用于：查看/导出全局配置、调整默认规则、导入配置、下载历史数据、清理缓存、重置本地数据。

---

## 6. 字符集与必含规则的统一

- 协议层唯一输入是 `charset`（完整、有序、去重后的可打印非空格 ASCII 串，2–94 个字符）与 `requiredMask`
  （bit0 小写、bit1 大写、bit2 数字、bit3 特殊符号；`mask=15` 表示四类都必须至少出现一次）。
- UI 的“常用 72 / 字母数字 62 / 纯数字 10 / ASCII 94”只是预设；用户可以切换逐类状态或直接编辑精确字符集。
- **顺序敏感**：协议对字符集顺序敏感，编辑器不会自动排序；修改字符集等同于更换密码规则，必须显式保存，且页面提示会改变
  该配置下所有密码。
- 长度：UI 约束 1–128 的整数，且不得小于“必含类别数”；协议上限仍为 1024（不开放给普通用户）。

---

## 7. 修订号（Revision）

- 语义：保持其它参数不变时，`revision` 参与上下文计算，改一个编号得到另一组密码；改回原编号可复现原密码。
- 不改变 KDF 参数，不自动递增，不写入存储；它是“站点/账号/修订号”三元组中的临时参数。
- 默认值为 0；UI 提供 −/+ 与直接输入，上限 2147483647（协议限制）。

---

## 8. 密码学输出未变的证据

- Stage 1 黄金向量 GV-001（`validation/stage1/reference/vectors/golden_vectors.json`，文件哈希已登记）：
  主密码 `test-only-master-🔒`、profileSalt `AAECAwQFBgcICQoLDA0ODw`、siteId `example.com`、accountId 空、revision 0、
  length 16、charset 常用 72、requiredMask 15 → `YFyzkdYua9m$Z6_p`。
- 新 UI 全链路复现：U02 首次生成、U04 返回旧站、U13 恢复默认规则、U14 例外元数据导入、U21 断网重开均为同一密码。
- Node 双库复核：`validation/stage1/wasm-poc/scripts/verify-vectors.mjs` 660 项 0 失败（argon2id-lib 与 hash-wasm 双侧）。
- 结论：Stage 4 未改协议、KDF 参数、字符集/掩码语义与上下文编码；生产构建仍包含同一 wasm 与 worker。

## 9. 旧配置与数据保护

- store schema 为 `onepass.v1.store` v3；`legacy[]` 保存原文、ID 与导出产物；`migration` 保存候选与 notes。
- 迁移：旧数据 → 生成候选（只读展示）→ 用户显式选择或导入；存在多份可用候选时生成页禁止生成，避免混用来源。
- 设置页提供：逐条下载、全量下载（`onepass-legacy-preflight-*.json`）、原始存储文本下载
  （`onepass-v1-store-before-migration.json`）、旧算法可复现件（`onepass-legacy-*-sha512|sha256-p<len>.txt`，仅对能证明参数的记录生成）。
- “重置本地数据”只删除 `onepass.v1.store` 与迁移前备份键（如 `onepass:v1:store-backup`），并二次确认；不删除不可识别键。
- 缓存清理只针对 `onepass-v0-*`、`onepass-v1-*`、`onepass-root-*`、`1pass-*`，不做全量清空。

## 10. 例外元数据（自包含）

- 适用：单站点特殊策略、无全局配置时的临时生成；字段为 protocol / profileSalt / siteId / accountId / revision /
  length / charset / requiredMask。
- 严格解析：拒绝未知协议、字段越界、非法 base64url、字符集/掩码非法；生成结果标注“来源=例外”，退出后立即失效。
- 不写存储、不继承全局 Salt；与 v0 书签式分享的“自包含”一致，但字段名与 v1 协议对齐。

## 11. 验证清单（原始证据见 `reports/Stage4_验证/`）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| v1 类型检查 | `npm --prefix v1 run typecheck` | 通过 |
| 统一构建 | `node scripts/build.mjs` | 50 文件（根 6 / v1 12 / v0 32） |
| 产物校验 | `node scripts/ci/verify-dist.mjs` | 27/27 |
| v1 E2E | `VITE_E2E=1 node scripts/build.mjs && node scripts/test-pwa.mjs` | 72/72 |
| 根入口 E2E | `node scripts/test-root.mjs` | 68/68 |
| 黄金向量 | `node validation/stage1/wasm-poc/scripts/verify-vectors.mjs` | 660/660 |
| KAT / 边界 | `python validation/stage1/reference/kat.py`、`boundary_v11.py` | 10/10、49/49 |

截图：`reports/Stage4_验证/screens/desktop-generate.png`、`desktop-settings.png`、`narrow-generate.png`。

## 12. 未验证 / PARTIAL

- Android 真机性能与兼容：**UNVERIFIED**（沿用 Stage 1 结论，未取得真机证据）。
- 真实系统剪贴板：**PARTIAL**（无头 Chrome 需权限；已用剪贴板桩验证成功反馈，并覆盖“不支持剪贴板”提示）。
- iOS Safari / 国产浏览器内核：**UNVERIFIED**。
- Service Worker 真实跨版本升级（旧版 → 新版本提示 → 激活）：E2E 覆盖横幅与消息通道；建议发版前手工走一次。

## 13. 待确认决策

| ID | 问题 | 现状 | 安全性/恢复能力影响 |
| --- | --- | --- | --- |
| D-S4-01 | 缓存清理是否允许删除**当前** `onepass-v1-*` 缓存（会暂时失去离线，需联网重载） | 列出全部并二次确认 | 不影响密码输出与本地数据；影响离线可用性 |
| D-S4-02 | 例外元数据入口是否对普通用户可见 | 生成页底部折叠可见 | 不影响生成协议；暴露则提高可发现性、也提高误用风险 |
| D-S4-03 | 修订号是否默认显示 | 默认显示输入框与 −/+ | 不影响密码；影响普通用户理解成本 |
| D-S4-04 | 设置页“精确字符集/逐类状态”是否对普通用户可见 | 可见 | 修改会改变该配置下所有密码，误操作风险高 |
| D-S4-05 | 旧算法（SHA-512/SHA-256）是否只读保留 | 仅只读导出，不提供新生成 | 删除会削弱旧密码复核能力 |
| D-S4-06 | 版本号与 Beta 标识 | `1.0.0` Beta | 发布策略，不影响密码学 |

## 14. 主要变更文件

- 新增：`v1/src/components/SettingsView.vue`、`v1/src/components/PolicyEditor.vue`（重写）、`v1/src/lib/policy.mjs`、
  `scripts/screenshot-stage4.mjs`、本文件。
- 修改：`v1/src/App.vue`、`GenerateView.vue`、`lib/state.ts`、`lib/profile.ts`、`lib/exception.mjs`、`v1/src/style.css`、
  `scripts/test-pwa.mjs`、`scripts/ci/verify-dist.mjs`、`.github/workflows/ci.yml`、`README.md`。
- 删除：`v1/src/components/ProfilesView.vue`、`v1/src/lib/session.ts`。

---

## 15. 追加：UI 现状与外部审阅（2026-12-14）

- 用户反馈：对当前界面给出明确否定（深色主题、信息结构混乱、技术术语过多、未使用 TailwindCSS），
  并要求先分析、参考 v0 的视觉语言；随后表示**不信任本轮方案**，要求把现状固化供其他 AI 审阅。
- 处理方式：**不改代码**。新增 [`docs/Stage4_UI现状与外部审阅.md`](Stage4_UI现状与外部审阅.md)，记录：
  1. 事实基线（`4dd546a`、涉及文件、真实截图、当前 token 与容器宽度）；
  2. 当前生成页/设置页的逐区域客观描述（含行号）；
  3. 用户提供目标参考图的文字还原；
  4. 已确认问题 P1–P8（每条附证据）；
  5. 根因的过程性说明；
  6. 未选定的可选项（配色 A/B、Tailwind T1/T2、信息架构 I1/I2、术语映射候选）；
  7. 请外部审阅者回答的 10 个问题；
  8. 审阅约束（不改协议/KDF/输出、不改 v0、不冻结参数、Tailwind 仅构建期依赖等）。
- 状态：界面代码与 `4dd546a` 完全一致；任何配色、样式工程或信息架构改动都需先取得审阅结论与用户确认。
