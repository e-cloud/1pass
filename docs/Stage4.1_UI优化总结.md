# Stage 4.1 UI 优化实施与验证总结

> 范围：仅 OnePass V1 前端的视觉、信息架构与可访问性改造（路线 A + T1 + I2）。
> 未冻结协议、未修改密码派生、未改动 v0 Legacy、未推送 gh-pages、未开发完整密码管理器能力。
> 证据目录：`reports/Stage4.1_验证/`。本文所有结论均可由文末命令复现。

## 0. 结论先行

- 主界面已从“深色工程控制台”改为“浅色、白卡、单任务”的消费级界面；Tailwind v4 统一了颜色、圆角、间距与排版 token。
- 生成页只保留“网站 → 主密码 → 规则（折叠）→ 账号/轮换（折叠）→ 生成 → 结果”；KDF、协议号、Site ID、Revision、eTLD+1、构建号等全部移出主流程。
- 设置页拆为“密码生成环境 / 应用与维护 / 危险操作”三组渐进披露；危险操作独立成卡，不再与生成页混排。
- 结果区只保留 遮蔽/显示、复制、清除 与“120 秒后自动清除”提示，删除 KDF 参数、耗时、协议号、Site、Revision、来源等“工程状态”。
- 可访问性与响应式：320/390/768/1280 宽均无横向溢出；触控目标 ≥44px；表单标签、aria 名称、aria-expanded、键盘焦点（2px solid）均通过程序化检查；`aria-live` 不泄漏密码；生成页不出现 Site ID/Revision/mask/eTLD/Argon2id/KDF/Profile/Service Worker/DRAFT 等工程术语。
- 回归：v1 E2E **72/72**、根入口 E2E **68/68**、生产产物校验 **27 项全部通过**、协议向量 **660/0**、完整性 **21/0**。
- 体积：`dist/v1` 全量 523291 → 567033 字节（+8.36%），gzip 235793 → 245882（+4.28%）。增量来自 Tailwind 工具类 CSS（4.0→27.6 KB）与界面组件 JS（+20.2 KB）；页面首屏传输约 +9.8 KB（gzip），静态资源由 SW 缓存。

## 1. 改造前证据（旧界面）

旧界面为 2026-12-13 Stage 4 交付时的深色双页签版本，取自提交 `5e30694` 的留存截图（未重新运行旧代码，避免改动工作区）：

| 文件 | 来源 | 字节 | SHA-256（前 16 位） |
| --- | --- | --- | --- |
| `reports/Stage4.1_验证/screens-before/before-desktop-generate.png` | `5e30694:reports/Stage4_验证/screens/desktop-generate.png` | 92049 | 27DFB43DB4B36375 |
| `reports/Stage4.1_验证/screens-before/before-desktop-settings.png` | `5e30694:reports/Stage4_验证/screens/desktop-settings.png` | 198033 | E4A9256FC6882B07 |
| `reports/Stage4.1_验证/screens-before/before-narrow-generate.png` | `5e30694:reports/Stage4_验证/screens/narrow-generate.png` | 96579 | CD1092151A0DB559 |

旧界面可观察问题：两个等宽 Tab 占满首屏；“当前配置：Golden · 指纹 … · Argon2id 64 MiB / t=3 / p=1 / 32 字节”直接出现在主任务上方；“自动合并为 eTLD+1”“Site ID”“密码修订号（Revision）”“高级（协议参数与指纹）”等术语混杂；结果行显示“来源、Site ID、账号、revision、耗时”；页脚堆叠协议 ID、域名规则版本、KDF、Service Worker 状态与构建号。

## 2. 目标与约束映射（P1–P8）

| 问题 | 本次处理 | 落地点 | 证据 |
| --- | --- | --- | --- |
| P1 单卡片主任务 + 合理卡片宽度 | 生成页 480px 单卡；设置页 560px 单卡；页头与卡片同宽；卡片左右留白；结果区为卡片内次级表面 | `v1/src/style.css`（`.card-main`/`.card-settings`）、`App.vue` | 01/04/05/06 截图 |
| P2 移除“开发/产品”式双页签 | 删除 Tab；设置改为右上角齿轮入口，设置页提供“返回生成页” | `v1/src/App.vue` | 01、08 截图 |
| P3 删除未定义/负价值术语 | Site ID→“站点标识”；Revision→“密码轮换编号”；mask→“必含”；Profile→“当前配置/全局配置”；KDF/Argon2id/SW/build/协议 ID 移入设置详情与“关于”；删除 eTLD+1 行 | `GenerateView.vue`、`SettingsView.vue`、`domain.ts`、`policy.mjs` | 生成页术语扫描（无命中）；01/09 截图 |
| P4 状态呈现（会话/生成中/错误） | 主密码说明“只在本页内存中使用；生成结束、取消或离开后清空”；结果说明“120 秒后自动清除”；生成中显示可理解的“生成中…”并保持取消；错误就近显示 + 按钮下提示；非法规则时禁用主按钮并给出原因；IP/未知后缀需确认后才可生成 | `GenerateView.vue` | 10 截图、U01/U24 E2E |
| P5 默认值与折叠 | 密码规则、账号与密码轮换、安全参数、缓存明细默认关闭；摘要行显示当前关键值；`<button aria-expanded>` 语义 | `GenerateView.vue`、`SettingsView.vue` | 01/05/09 截图、aria-expanded 检查 |
| P6 结果区简化 | 仅“显示/复制/清除”+ 遮蔽密码 + 120 秒说明；删除 KDF/耗时/协议/Site/Revision 明细 | `GenerateView.vue` | 01、03 截图 |
| P7 设置与危险操作分区 | 三组渐进披露；危险操作独立红框卡片置于最后；历史数据无数据时不渲染空态 | `SettingsView.vue` | 08/09 截图 |
| P8 移动端单列 | 390/320 宽单列无溢出；按钮 48px、输入高 48px、字号 16px（避免 iOS 缩放） | `style.css`、`GenerateView.vue` | 02/03 截图、`longContent` 检查 |

## 3. 视觉与组件系统

- 颜色 token（`@theme`）：`page-start #EAF7F6` / `page-end #E7EEFB`（135° 渐变）、`card #FFFFFF`、`surface #F4F7FA`、`brand #336799`、`brand-strong #285985`、`accent #0F766E`、`ink #0F172A`、`muted #475569`、`line #D8E2EC`、`ok #166534`、`warn #92400E`、`danger #B91C1C`。为兼容旧工具类保留 `--color-primary*` 别名，未使用通用蓝色 `#3b82f6`/`#2563eb`。
- 形态：卡片圆角 18px、控件 11px；输入/主按钮高 48px；正文 14–16px，辅助说明 12.5px；阴影极轻（`0 1px 2px`），无厚阴影与玻璃拟态。
- 组件沿用既有拆分：`Icon.vue`（新增 gear/sliders）、`PolicyEditor.vue`（预设 + 长度 + 三状态分段控件 + 精确字符集折叠）、`GenerateView.vue`、`SettingsView.vue`。未新增设计系统层或抽象框架。
- Tailwind：`tailwindcss@4.3.5` + `@tailwindcss/vite@4.3.5`（仅 `v1` 包安装，根包与 v0 不变），CSS 入口 `@import "tailwindcss";`。

## 4. 关键页面变化

### 4.1 生成页

顺序固定为：品牌头（OnePass V1 / 本地生成 · 不保存主密码 / Beta / 齿轮）→ 当前配置（`全局配置 11DA…BDA1` + 复制）→ 网站地址 → 站点标识（可展开手动指定；IP 与未知后缀显示“需要确认”与确认按钮）→ 主密码 → 密码规则（折叠，摘要 `16 位 · 常用72 · 四类字符必含`）→ 账号与密码轮换（折叠，摘要 `默认`/`无账号 · 轮换 1`）→ 生成密码（整宽）→ 结果（卡片内次级表面）→ 导入/导出例外参数（页尾轻量入口）→ 页脚单行 `OnePass V1 · Beta · 协议尚未冻结` + `返回入口`。

### 4.2 设置页

- 密码生成环境：全局配置（短指纹 + 创建/更新 + “安全参数与原始值（详情）”折叠）→ 默认密码规则（同一 PolicyEditor；“保存默认规则”“恢复常用预设”“恢复默认规则”）→ 备份与恢复（导出/导入全局配置，导入前确认覆盖）。
- 应用与维护：历史数据（无数据不渲染）→ 离线与缓存（缓存明细折叠，仅供诊断）→ 关于 OnePass（版本、协议状态、算法、生成位置、主密码不保存、域名规则版本、构建信息）。
- 危险操作：独立卡片，重置前确认，说明会删除全局配置、历史引用与迁移备份，不删除已得密码但会失去复现条件。

## 5. 截图证据

| 场景 | 文件（`reports/Stage4.1_验证/screens/`） | 尺寸 |
| --- | --- | --- |
| 桌面默认生成（1280×900） | `01-desktop-default-generate.png` | 1280×983 |
| 窄屏默认（390×844） | `02-narrow-default-generate.png` | 390×854 |
| 窄屏结果 | `03-narrow-result.png` | 390×979 |
| 桌面规则展开 | `04-desktop-rules-expanded.png` | 1280×1400 |
| 桌面账号/轮换展开 | `05-desktop-account-expanded.png` | 1280×1084 |
| 桌面例外导入 | `06-desktop-exception-import.png` | 1280×900 |
| 首次使用（无历史数据） | `07-desktop-first-use.png` | 1280×900 |
| 设置首页 | `08-desktop-settings-home.png` | 1280×923 |
| 设置-全局配置 + 默认规则详情 | `09-desktop-settings-config-defaults.png` | 1280×1731 |
| 非法规则错误态 | `10-desktop-invalid-rules.png` | 1280×1437 |

改造前对照见 §1。截图由真实 Chromium（`puppeteer`）在本地 `serve-dist` 上生成，脚本见 `scripts/screenshot-stage4.1.mjs`。

> 说明：截图使用 `VITE_E2E=1` 构建（比生产构建仅多一个只读诊断钩子，用于写入测试配置与读取状态，不改变界面与密码输出）；生产构建另由 `verify:production` 校验（27/27）。

## 6. 可访问性、键盘与响应式（程序化结果）

数据：`reports/Stage4.1_验证/_raw/ui-a11y.json`，检查脚本：`scripts/screenshot-stage4.1.mjs`（真实 Chrome、无 mock）。

### 6.1 对比度（WCAG 相对亮度公式）

| 元素 | 前景/背景 | 对比度 | 结果 |
| --- | --- | --- | --- |
| 表单标签 | `#0F172A` / `#FFFFFF` | 17.85 | 通过 |
| 辅助说明 | `#475569` / `#FFFFFF` | 7.58 | 通过 |
| 站点标识/折叠摘要 | `#475569` / `#FFFFFF` | 7.58 | 通过 |
| 主按钮文字 | `#FFFFFF` / `#336799` | 5.93 | 通过 |
| Beta 徽标 | `#285985` / `#EAF1F8` | 4.84 | 通过 |
| 页脚 | `#475569` / 页面渐变 | 6.90 | 通过 |

### 6.2 视口与触控

- 1280×900、768×1024、390×844、320×640 四档均 `scrollWidth === clientWidth`（无横向滚动）。
- 主要可点元素（生成、取消、复制、显示/隐藏、收起/展开、齿轮、导入/导出）高度 ≥44px；长站点标识（8 段子域 + 路径）与 66 字符自定义字符集不产生横向溢出（`longContent.ok=true`）。

### 6.3 键盘与语义

- 表单控件均有关联 `<label>` 或 `aria-label`；折叠按钮为 `<button aria-expanded>`；危险操作使用强调与图标而非仅颜色。
- Tab 顺序：网站地址 → 站点修改 → 主密码 → 眼睛 → 密码规则 → 账号/轮换 → 生成 → 结果操作 → 导入/导出 → 齿轮 → 返回入口；焦点态 2px `solid` 可见（实测 `outline-width: 2px`）。
- 密码只出现在遮蔽文本与复制按钮的 data 属性；`aria-live` 区域不含密码（`liveLeak=false`）；不自动朗读密码。
- 生成页正文不出现 `Site ID / Revision / mask= / eTLD / Argon2id / KDF / Profile / Service Worker / DRAFT`（`bannedTerms=[]`）；可见主按钮仅 1 个（`primaryButtons=1`）。

## 7. 安全边界（本次改动未放宽）

- 主密码只在生成页内存中存在；生成结束、取消、显式清除、组件卸载、页面离开（`pagehide`/`visibilitychange`）都会清空。**未**写入 localStorage / sessionStorage / IndexedDB / Cookie。
- 生成结果只保存在内存并遮蔽显示；`120 秒`后自动清除，清除后显示“结果已清除，请重新生成”。
- localStorage 仅保存非敏感配置与索引（配置元数据、历史摘要）：配置包含 Salt 与规则参数，但**协议本身规定 Salt 公开可见**；不含主密码、生成结果或可直接还原结果的密钥材料。
- 例外参数由用户显式导出/导入；导入前校验协议、Salt、摘要与尺寸；非法输入拒绝且不写存储。
- Service Worker 只预缓存应用壳（`onepass-v1-*`），不缓存生成结果与表单；更新时清理旧缓存，保留 v0 命名空间。
- 三层响应头保持 Stage 3 结论：根/ v1 启用 COOP/COEP/CORP + `no-store` + `noindex` + CSP（`wasm-unsafe-eval`、`frame-ancestors 'none'`）；v0 不启用隔离头以免破坏 Legacy。
- 无第三方请求、无远端接口、无遥测；`?e2e=1` 诊断钩子只在 `import.meta.env.VITE_E2E` 构建中存在（生产 `verify-dist` 检查断言不存在）。

## 8. 构建体积与性能

基线：提交 `4dd546a` 的生产 `dist/v1`（见 `reports/Stage4.1_验证/before/dist-v1-sizes.json`，12 个文件 523291 字节 / gzip 235793）。

| 文件 | 改造前 字节 / gzip | 改造后 字节 / gzip | 变化 |
| --- | --- | --- | --- |
| 主 JS `index-*.js` | 410039 / 163533 | 430208 / 169577 | +20169 / +6044 |
| 样式 `*.css` | 4042 / 1355 | 27615 / 5399 | +23573 / +4044 |
| Worker `worker-*.js` | 16422 / 6706 | 16422 / 6706 | 0 |
| `sw.js` | 2659 / 1232 | 2659 / 1233 | 0 |
| 图标/清单/HTML/WASM | 90129 / 62967 | 90129 / 62967 | 0 |
| **合计（12 文件）** | **523291 / 235793** | **567033 / 245882** | **+43742（+8.36%）/ +10089（+4.28%）** |

- 首屏关键传输（HTML+JS+CSS，gzip）：约 165.2 KB → 175.0 KB（+9.8 KB，+5.9%）；图标与 WASM 已在首次安装后由 SW 缓存。
- 冷启动生成（Chromium 本机）：既有 Stage 3 证据约 190 ms 冷路径；本次未改 KDF/Worker，未重测，不以体积变化推断性能。

## 9. 验证执行记录（本次，2026-12-14）

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `VITE_E2E=1 node scripts/build.mjs` | 构建通过，50 文件，`onepass-v1-mxm6vx5o` | 控制台 |
| `node scripts/test-pwa.mjs` | **72/72 PASS**（2026-12-14 02:43） | `reports/Stage4.1_验证/_raw/e2e_v1.json` |
| `node scripts/test-root.mjs` | **68/68 PASS**（02:43） | `reports/Stage3_验证/_raw/root/e2e_root.json` |
| `node scripts/build.mjs`（生产） | 50 文件，`onepass-v1-mxm70924` | `dist/build-meta.json` |
| `node scripts/ci/verify-dist.mjs` | **27/27 通过**（02:44） | 控制台 |
| `npm run test:vectors` | **660 项 / 0 失败**（02:46） | `reports/Stage3_验证/_raw/v1/verify-vectors.json` |
| `npm run ci:integrity` | **21 项 / 0 失败**（02:46） | 控制台 |
| `node scripts/screenshot-stage4.1.mjs` | 10 张截图 + `failures: []`（02:42） | `reports/Stage4.1_验证/` |

未复跑且本次未改动：v0 `npm test`（Stage 3 记录 66 pass / 8 fail，均为既有 BaseN 遗留）、Android 真机、Safari/Firefox。

## 10. 已知限制与未验证项（如实标记）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| Android 真机/移动端浏览器适配 | **UNVERIFIED** | 无真机；仅桌面 Chromium 390/320 视口模拟 |
| Safari / Firefox 兼容 | **UNVERIFIED** | 未在真实 Safari/Firefox 上执行 |
| 真实屏幕阅读器（VoiceOver/NVDA） | **PARTIAL** | 仅程序化 aria/标签/焦点检查，无真人朗读验证 |
| 页面缩放 200%/大字体 | **PARTIAL** | 未做缩放验收；布局使用 rem/px 混合，长页面滚动已知 |
| 暗色模式 | 未实现 | 本次按任务书只做浅色 |
| 性能（LCP/INP/内存） | **PARTIAL** | 体积已量化；未做 Lighthouse/真机性能剖析 |
| 生成中/失败态截图 | 缺失 | 10 张清单未覆盖“生成中”“生成失败”，行为由 E2E 覆盖 |

## 11. 回答任务书 8 个问题

1. **这个工具叫什么？** 界面品牌位为 “OnePass V1”，副标题“本地生成 · 不保存主密码”；工程与协议仍称 `onepass-modern`。是否把 “OnePass V1（Modern）” 作为对外正式名，需用户确认。
2. **Modern 与 V0 是什么关系？** 同一站点的并列入口（`/v1` 与 `/v0`）；Modern 不读取、不桥接 Legacy 数据，二者协议不兼容但可并行过渡；本阶段未做迁移导入。
3. **数据边界在哪里？** 主密码与结果只在内存；120 秒后结果自动清除；持久化仅限非敏感配置/索引与用户主动导出的例外参数；SW 只缓存应用壳；无远端与第三方请求。
4. **这个 UI 是否算专业、简洁、清晰？** 达到“可评审的 B 级”：单任务、浅色、渐进披露已成立；仍缺图标体系一致性、细节间距打磨、空态/动效、暗色与国际化，不能称“完成品”。
5. **当前主界面是否能获得真实使用信任？** 部分：文案与视觉已可交给非工程用户试用；但域名规则确认、例外参数语义、历史数据边界与 Android 真机表现仍需真实验证后才能称“可长期使用”。
6. **视觉风格能否继续扩展？** 可以。token + 两组组件已足够扩展新页面（历史、导入导出、关于），不建议引入 UI 框架或设计系统依赖。
7. **P0/P1 改造是否改变协议、密码输出、兼容性或部署？** 否。派生算法、协议版本、KDF 参数、站点/账号/轮换语义均未变；仅前端信息架构、文案与体积变化；部署结构沿用 Stage 3。
8. **是否建议按标准密码管理器方式长期维护？** 建议：协议层冻结后独立版本、UI 按季度审视、v0 仅只读过渡；但不建议把完整密码管理器（同步、分享、自动填充）塞进当前 v1，当前定位仍是“确定性密码生成器”。

## 12. 复现命令

```bat
cd /d E:\github\group-e-cloud\1pass
set VITE_E2E=1
node scripts\build.mjs
node scripts\test-pwa.mjs
node scripts\screenshot-stage4.1.mjs
node scripts\test-root.mjs
set VITE_E2E=
node scripts\build.mjs
node scripts\ci\verify-dist.mjs
npm run test:vectors
npm run ci:integrity
```

证据索引：

- 截图（改造后）：`reports/Stage4.1_验证/screens/`（10 张）。
- 截图（改造前）：`reports/Stage4.1_验证/screens-before/`（3 张，来自 `5e30694`）。
- 可访问性原始数据：`reports/Stage4.1_验证/_raw/ui-a11y.json`。
- E2E 原始结果：`reports/Stage4.1_验证/_raw/e2e_v1.json`、`reports/Stage3_验证/_raw/root/e2e_root.json`。
- 体积基线：`reports/Stage4.1_验证/before/dist-v1-sizes.json`。
- 本文件：`docs/Stage4.1_UI优化总结.md`。
