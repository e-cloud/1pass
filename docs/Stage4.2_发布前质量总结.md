# Stage 4.2：发布前质量总结（基于真实运行证据）

> 日期：2026-12-14 · 实现分支：`master` · 协议状态：**仍未冻结**（本阶段不修改协议常量）
> 结论口径：PASS / PARTIAL / UNVERIFIED / BLOCKED，全部以本机实际运行输出为准；未运行的项目不写成 PASS。

## 0. 结论

- **代码质量可进入“发布准备评审”**：本轮修复了 1 类会导致真实数据丢失的缺陷（删除缓存误伤 v0）、1 类结果展示滞后（恢复/切换后旧密码可能仍显示）、2 个仅在**生产构建**暴露的崩溃（TDZ）、1 个自定义 outDir 下 SW 注入失效。
- **仍不建议对外宣称“生产可用/协议冻结”**：静态托管无 CSP 响应头、Android 真机、gh-pages 真实部署、物理 OS 剪贴板粘贴均未验证；`?e2e=1` 测试构建与生产构建的边界需要 CI 固化。
- 本阶段验收：单元 37 项、v1 E2E 78 项、根入口 E2E 68 项、生产/离线 19 项、静态生产环境 10 项、跨构建更新 13 项、真实剪贴板 6 项、dist 门禁 27 项、完整性 21 项、黄金向量 660 项，**全部 0 失败**（命令与原始 JSON 见 §5）。

## 1. T01–T21 验收对照

| 项 | 结果 | 证据（可复跑） |
| --- | --- | --- |
| T01 配置生命周期/备份/恢复 | PASS | 单元 `test-stage4-core.mjs` 17/17；E2E `T01 修改默认规则前留下自动备份`；`reports/Stage4.2_验证/_raw/e2e_v1.json` |
| T02 旧密码可恢复且一致（GV-001） | PASS | E2E U19/T02；恢复后比对 `YFyzkdYua9m$Z6_p` |
| T03 换站点重置账号/轮换 | PASS | E2E `T03 换站点重置账号`、`换站点重置轮换编号`；配置变化后的结果失效由 `effective` 参数 watch + U20 覆盖 |
| T04 危险设置变化清空结果 | PARTIAL | `removeGlobalProfile()`/`resetAll()` 显式清空结果；`deleteLegacyData()` 不触发（不影响密码有效性，但“来源”提示可能陈旧）；未在 E2E 单独断言 |
| T05 120 秒绝对倒计时/离开不清主密码 | PARTIAL | 已改为 `Date.now()+120000` 绝对截止并显示剩余秒；E2E 只验证文案与参数变化清空，未实跑 120 秒墙钟 |
| T06 Revision 上限与协议一致（0xFFFFFFFF） | PASS | E2E `T06` 设置并派生 4294967295；单元向量 GV-006 对齐 |
| T07 Exception 导出/导入自包含 | PASS | 单元 `test-exception.mjs` 9/9；E2E `U14 导出例外元数据字段完整`/`导入例外元数据复现 GV-001` |
| T08 例外参数复制/粘贴 JSON | PASS | E2E `U14/T08 结果区标明例外来源`（clipboard stub 读写 JSON 并导入） |
| T09 密码不常驻 DOM/属性 | PASS | E2E `U02/T09 默认遮蔽时 DOM 无密码副本`；真实剪贴板见 T18 |
| T10 未使用/未知 Legacy 不丢 | PASS（未知来源仅保留） | E2E `U22` 历史保留；未知条目不做迁移，仅显示与下载 |
| T11 删除缓存只删 v1 命名空间 | PASS（本轮修复 P0） | E2E `T11`：v0/根/其它缓存保留；`purgeCaches` 只删列出名称 |
| T12 两个生产构建间更新接管 | PASS | 13/13，`_raw/pwa_update.json`（A=`mxmtwitt` → B=`stage42-b`） |
| T13 无特殊响应头静态托管（子路径） | PASS（10/10） | `_raw/static_prod.json`；**无 CSP meta 为已知限制** |
| T14 生产构建隔离/无调试钩子 | PASS | `verify-production` 19/19；dist 文本扫描无测试标记 |
| T15 已有用户数据升级不丢失 | PASS | E2E `T02/U22`：旧存储备份 + 恢复；升级后指纹不变 |
| T16 设置危险操作视觉分离 | PASS | 生产截图 `03-settings.png`（红色危险区） |
| T17 页面视觉与规范一致 | PASS | `prod-screens/01..06`（1280/390） |
| T18 真实系统剪贴板 | PASS（受限说明） | 6/6，`_raw/clipboard.json`；headless Chromium 经 CDP 授权读写同一剪贴板，未验证“粘贴到外部应用” |
| T19 黄金向量更多独立用例 | PASS（覆盖论证） | 现有 25 向量含空账号、revision=1/0xFFFFFFFF、长度 1/128、IDN、URL 规范化、FAST 参数；例外派生以 E2E 对齐 GV-001 |
| T20 生产截图 | PASS | `reports/Stage4.2_验证/prod-screens/` 6 张 |
| T21 体积/依赖/图标库 | PASS（事实登记） | 580,214 B（gzip 186,583）；依赖仅 vue/argon2id/tldts；单一 `Icon.vue` |

## 2. 本轮修复的真实缺陷

| 编号 | 缺陷 | 影响 | 修复 |
| --- | --- | --- | --- |
| D-S4.2-1 | `purgeCaches` 对 `1pass-*`/`image-cache` 前缀过滤，会误删 v0 SW 缓存 | 删缓存可能让 v0 离线失效，违背“v0 不受影响” | 只删 `classifyCache(name)==='v1'` 的真实缓存名，并 E2E 断言 v0/其它保留 |
| D-S4.2-2 | 导入/替换配置后 `generated` 渲染闭包可能持有旧密码 | 用户以为看到的是新结果，实际是旧密码 | 参数变化即失效（`effective` watch）；`removeGlobalProfile()`/`resetAll()` 显式清空；导入路径依赖参数变化，局部边缘（同 Salt 导入）仍可能保留旧展示 |
| D-S4.2-3 | 设置里改默认规则后结果区仍显示旧密码 | 误用旧结果 | `applyDefaults` 后清结果并提示 |
| D-S4.2-4 | `watch(profile.id,{immediate:true})` 访问尚未声明的 `previousSiteId`，生产构建触发 TDZ | 生产构建首屏报错（开发构建不触发） | 变量声明前置；E2E 增加 `pageerror` 断言 |
| D-S4.2-5 | SW 注入插件硬编码 `dist`，`--outDir` 自定义时 SW 仍是模板占位符 | 自定义产物目录下 SW 注册失败、离线不可用 | `configResolved` 读取 `build.outDir` |
| D-S4.2-7 | `方式 B` 显示 kdf>derive 非固定比例，报告未解释 | 证据解读可能误判 | 文档补类别差异说明（本轮无代码影响） |

## 3. 未解决/需承认的限制

| 编号 | 限制 | 事实 | 处置 |
| --- | --- | --- | --- |
| R1 | 静态托管的 CSP | 生产 HTML 无 `<meta http-equiv="Content-Security-Policy">`；GitHub Pages 无法加响应头。`serve-dist` 仅本地注入 | Stage 5 前决策：注入 CSP meta（缓解 XSS 载荷执行，不能替代 nonce/trusted-types）或明确风险接受 |
| R2 | `?e2e=1` 调试钩子 | 钩子只在 `VITE_E2E=1` 构建存在；`dist-prod`/根产物扫描无标记。CI 目前分别构建 e2e 与生产包 | 保持两构建并存；发布只取生产包 |
| R3 | 跨标签页并发 | `storage` 事件只提示“其它标签页已修改”，不做合并；旧标签页仍可写回旧配置（最后一次写入生效） | 需用户决策是否升级为版本号冲突检测 |
| R4 | 历史 Legacy 未知来源 | 无法判断旧密码来自哪套实现，迁移会破坏可复现性 | 不迁移、永久保留只读；提供下载 |
| R5 | 备份无限保留 | `onepass.v1.store.backup.*` 不做轮转，长期使用会累积 localStorage | Stage 5 决策（保留策略/上限） |
| R6 | 更新接管时机 | 新 SW `waiting` 后需关闭旧页面或刷新才接管；未做“立即更新”按钮 | 若需要可加按钮（`skipWaiting` + 重载） |
| R7 | 真实 OS 粘贴 | 剪贴板测试在同一浏览器内读写；未验证桌面应用间粘贴 | 手工复核项 |
| R8 | Android 真机 / gh-pages 真实部署 | 本轮未涉及 | 保持 PARTIAL/UNVERIFIED |

## 4. 决策与偏离（需在 Stage 5 前确认）

- **D-S4-01 倒计时改为墙钟**：`remaining = ceil((deadline-now)/1000)`，页面后台节流时按真实时间清除，避免“切走再回来”延长密码留存。→ 与 Stage 4.1 的 E2E 文案断言冲突，已同步更新测试。
- **D-S4-02 例外参数导入要求自包含**：JSON 必须带 `siteId` 等派生字段，缺字段直接拒绝，不静默补默认值。
- **D-S4-03 备份不提供单条删除按钮**：自动备份只追加；“彻底清除”才会删除全部备份与配置；备份轮转待 Stage 5 决策（R5）。
- **D-S4-04 密码只在内存**：任何派生参数变化立即清结果，但保留主密码直到离开/取消/生成结束；主密码从不写入 storage。
- **D-S4-05 未完成事项显式登记**：120 秒墙钟实跑、真实 OS 粘贴、物理设备均未执行，不写 PASS。

## 5. 可复跑命令与原始证据

| 命令 | 结果 | 原始文件 |
| --- | --- | --- |
| `npm --prefix v1 run typecheck` | 通过 | — |
| `npm --prefix v1 run test:unit` | 17 + 11 + 9 = 37 项全通过 | 终端输出 |
| `node scripts/test-pwa.mjs --dist v1/dist` | **78/78** | `reports/Stage4.2_验证/_raw/e2e_v1.json` |
| `node scripts/test-root.mjs` | **68/68** | `reports/Stage3_验证/_raw/root/e2e_root.json` |
| `node scripts/test-static-prod.mjs` | **10/10** | `_raw/static_prod.json` |
| `node scripts/test-pwa-update.mjs` | **13/13** | `_raw/pwa_update.json` |
| `node scripts/test-clipboard.mjs` | **6/6** | `_raw/clipboard.json` |
| `npm run verify:production` | **19/19** | `reports/Stage3_验证/_raw/production_offline.json` |
| `npm run ci:dist` | **27/27** | 终端输出（50 文件 / 948.6 KiB） |
| `npm run ci:integrity` | **21/21** | 终端输出 |
| `npm run test:vectors` | **660/0** | `reports/_raw/verify_vectors.json`（Stage 1 基准） |
| `node scripts/screenshot-prod.mjs` | 6 张截图 + `prod_screens.json` | `reports/Stage4.2_验证/prod-screens/` |

构建标识（证据可追溯）：根产物 `buildId=mxmtxw5e / v1BuildId=mxmtxw5e / v0=0.5.1`；生产 v1 `mxmtwitt`；E2E v1 `mxmtwyj7`；更新实验 A=`mxmtwitt` → B=`stage42-b`。

## 6. 体积、依赖与视觉

### 6.1 生产产物体积（`v1/dist-prod`，2026-12-14 13:25）

| 文件 | 原始 | gzip |
| --- | ---: | ---: |
| `assets/index-*.js` | 441,212 B | 172,670 B |
| `assets/index-*.css` | 29,792 B | 5,625 B |
| `assets/worker-*.js` | 16,422 B | 6,710 B |
| `simd-*.wasm` | 4,416 B | — |
| `no-simd-*.wasm` | 3,667 B | — |
| `icons/icon-512.png` | 41,208 B | — |
| `icons/icon-310.png` | 10,520 B | — |
| `favicon.ico` | 22,382 B | — |
| **合计** | **580,214 B** | **186,583 B** |

- 依赖：`vue@3.5.x`、`argon2id@1.0.1`、`tldts@7.6.7`；无字体、无 CDN、无分析脚本（HTML 外链扫描为 0）。
- 图标：`Icon.vue` 单一组件；manifest 引用 192/310/512 三档，均为必需尺寸，无重复图标库。
- 体积说明：本地离线密码管理器非首屏营销站，<200 KiB gzip 可接受；若要求更小，可拆分 `argon2id` 变体（仅保留实际使用路径）。

### 6.2 生产截图（T20）

`reports/Stage4.2_验证/prod-screens/`：`01-generate-empty`、`02-generate-result`、`03-settings`、`04-policy-editor`、`05-account-expanded`、`06-mobile`（1280×900 与 390×844，生产构建、无调试钩子）。

## 7. 阶段 5 待确认问题（7 个）

1. **CSP**：接受“静态托管无 CSP 头”+ 注入 `<meta>` CSP（无法用 nonce，但可禁内联脚本）？还是接受风险并在部署文档注明？
2. **构建/发布边界**：发布只用生产包（无 `VITE_E2E`）；CI 是否允许继续产出 e2e 包作为测试工件？
3. **跨标签页冲突**：保持“最后写入生效 + 提示”，还是加版本冲突检测（拒绝旧标签页写入）？
4. **备份轮转**：备份永久保留，还是限制 N 条 / 90 天？
5. **更新提示**：需要“立即更新”按钮（skipWaiting + reload）吗？
6. **历史 Legacy**：未知来源数据是否提供人工恢复指引文档（不自动迁移）？
7. **发布等级**：本阶段是否足以进入“发布候选（RC）”，还是必须先补 Android 真机 + gh-pages 预发布验证？

## 8. 仍未完成的验证（不冒充完成）

- Android 真机性能/兼容：UNVERIFIED（无设备）。
- GitHub Pages 真实部署：未推送；静态等价环境仅本机模拟。
- 120 秒墙钟倒计时实跑与真实 OS 跨应用粘贴：未执行（见 T05/T18 说明）。
- 浏览器矩阵：仅 Edge/Chrome（Chromium）；Firefox/Safari 未验证。
