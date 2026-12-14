# Stage 5 最终纠偏与发行准备总结

> 日期：2026-12-14　｜　基线：`OnePass Modern Technical Design v0.2.1 Final` + Stage 4.2 任务书 + 用户对本阶段的最新指令
> 构建：FCL 前候选包 `mxn2y6ci`（v1 `mxn2ygy3`）；复核测试构建 `mxn4k07v`；v0 `0.5.1`
> 状态：**历史阶段记录（保留审计）；S5-03 已由 FCL 关闭，最终状态见 `Stage5_FinalClosure_总结.md`（NOT FROZEN / NOT RELEASED）**

> **2026-12-14 FCL 更新（本文 §0–§21 为 FCL 前状态，不删改）**：S5-03 已修复并由真实双页并发硬断言关闭；
> 最终 E2E 104/104（0 SOFTFAIL）、单元 63/63、发行门禁 13/13；唯一候选改为
> `release/onepass-0.5.1-mxn8f2di`（历史包仅审计对照）；详见 `Stage5_FinalClosure_总结.md`。

> **2026-12-14 正式冻结更新（历史快照声明）**：本文冻结前状态（含“指纹协议标识仍为 `onepass-modern-v1-draft`”、
> 协议 NOT FROZEN）已被正式冻结取代。正式协议见 `docs/PROTOCOL.md`；运行时指纹标识已统一为 `onepass-modern-v1`，
> PF-001 为 `F5C5-70C8-9E20`，25 条密码黄金向量保持不变。本文仅作审计证据保留。

## 0. 结论摘要

| 项目 | 结果 |
| --- | --- |
| V1 E2E | **103 项：101 PASS + 2 SOFTFAIL**（S5-03 并发写 last-writer-wins，见 §4） |
| 单元测试 | **56 / 56 PASS**（复核后聚合：21 + 11 + 9 + 15；基线 50，复核新增 6 例） |
| 静态生产（含 S5-09） | **15 / 15 PASS** |
| 生产冒烟 + 独立向量 | **11 / 11 PASS** |
| 真实到期 / 边界 | **10 / 10 PASS**（真实 120000ms 边界通过） |
| PWA 跨构建更新 | **13 / 13 PASS** |
| 复制 / 剪贴板 | **6 / 6 PASS**（真实 KeePass 粘贴 PARTIAL） |
| 可访问性 | **20 / 20 PASS**（四档宽度 + 200% 模拟；读屏 PARTIAL） |
| 根入口 / 多版本 | **68 / 68 PASS** |
| 生产离线验收 | **19 / 19 PASS** |
| 发行包 | `onepass-0.5.1-mxn2y6ci`，SHA256 128 条全一致，**3 / 3 PASS** |
| 离线恢复包独立挂载 | **5 / 5 PASS**（例外元数据复现向量） |
| 打包一致性 | 解包站点与 `dist/` **逐文件 SHA256 相同（50 文件）** |
| 唯一候选 | **`onepass-0.5.1-mxn2y6ci`**（历史包保留，不再作为候选） |

关键边界：**协议未冻结、发布未授权、gh-pages 未推送**；Android 真机、真实读屏、真实 KeePass 粘贴、非 SIMD 运行环境、真实配额/权限耗尽仍为 PARTIAL/BLOCKED（见 §21）。

## 1. 范围与证据纪律

- 本阶段按 Stage 5 任务书的 S5-01 … S5-18 执行；S5-01 明确恢复**原始任务 T01–T21** 的验收映射（见 §2）。
- 只记录实际运行结果；PARTIAL 指测试覆盖不完整或依赖未具备的环境；BLOCKED 指缺外部条件（真机/授权）。
- 原始数据（JSON / 截图 / 构建元数据）在 `reports/` 与 `release/`，本文只做汇总与索引。
- 未执行任何 `git push`；未修改 v0 既有行为；未把 Legacy 接入 Modern。

## 2. S5-01：原始任务验收映射（按 Stage 4.2 原始 T 语义修订）

> 复核更正（2026-12-14）：本节原先误把 Stage 5 工作项当作“原始 T01–T21”的定义，造成与 Stage 4.2 任务书语义漂移。下表恢复**原始任务**语义，S5 仅作为覆盖项单列；证据以各阶段原始 JSON 为准。

| 原始任务（Stage 4.2 语义） | 覆盖 S5 | 证据（命令 / 报告） | 状态 |
| --- | --- | --- | --- |
| T01 配置生命周期/备份/恢复 | S5-02、S5-04 | 单测 `stage5-store.test.ts` 15 项（备份失败中止、写失败后可用自动备份恢复、损坏/迁移、写后回读、静默丢弃、跨页陈旧写拒绝、清空失败）；E2E T01 段 | PASS |
| T02 旧密码可恢复且一致（GV-001） | S5-04、S5-16 | E2E U19/T02：恢复后比对 `YFyzkdYua9m$Z6_p` | PASS |
| T03 换站点重置账号/轮换 | S5-06 | E2E T03 段（example.com → 手动 other.example，账号/轮换/规则复位；同 siteId 改路径不重置） | PASS |
| T04 危险设置变化清空结果 | S5-08 | `removeGlobalProfile()`/`resetAll()` 显式清空；`deleteLegacyData()` 不触发（不影响密码有效性）；E2E 未逐按钮断言 | PARTIAL |
| T05 120 秒绝对倒计时/离开不清主密码 | S5-08 | `test-expiry.mjs` 10/10（真实墙钟 elapsed=120472ms；显示前/复制前检查；旧截止不清新结果） | PASS |
| T06 Revision 上限与协议一致（0xFFFFFFFF） | S5-05 | E2E T06 设置并派生 4294967295；向量 GV-006 对齐 | PASS |
| T07 Exception 导出/导入自包含 | S5-15 | 单测 `exceptions.test.ts` / `vectors.test.ts`；E2E U14 导出→导入复现 | PASS |
| T08 例外参数复制/粘贴 JSON | S5-15 | E2E U14/T08（clipboard stub 读写 JSON 并导入）；离线包 5/5 | PASS |
| T09 密码不常驻 DOM/属性 | S5-08 | E2E U02/T09 默认遮蔽时 DOM 无密码副本；生产冒烟同断言 | PASS |
| T10 未使用/未知 Legacy 不丢 | S5-04 | E2E U22 历史保留；未知条目只显示/下载，不迁移 | PASS |
| T11 删除缓存只删 v1 命名空间 | S5-11 | E2E T11：v0/根/其它缓存保留；`purgeCaches` 只删列出名称 | PASS |
| T12 两个生产构建间更新接管 | S5-11 | `test:pwa:update` 13/13（A/B 构建、SW 更新、指纹保留、断网复现） | PARTIAL（真实部署缓存增量未做） |
| T13 无特殊响应头静态托管（子路径） | S5-09 | `test-static-prod.mjs` 15/15（GV-001、断网、meta CSP 正向 + 5 类负向） | PASS |
| T14 生产构建隔离/无调试钩子 | S5-17 | `verify-production.mjs` 19/19；构建扫描；E2E 构建单独 `dist` | PASS |
| T15 已有用户数据升级不丢失 | S5-02、S5-04 | E2E T02/U22：旧存储备份 + 恢复；升级后指纹不变 | PASS |
| T16 设置危险操作视觉分离 | S5-12 | 生产截图 `03-settings.png`（红色危险区） | PASS |
| T17 页面视觉与规范一致 | S5-13 | `prod-screens/01..06`（1280/390） | PASS |
| T18 真实系统剪贴板 | S5-14 | `test-clipboard.mjs` 6/6（CDP 授权）；KeePass/跨应用手工步骤未执行 | PARTIAL |
| T19 黄金向量更多独立用例 | S5-15 | golden 25 条 + API 向量 19 条（含 revision 0/1/3/7/…/0xFFFFFFFF）；`verify-vectors` 660 断言 | PASS |
| T20 生产截图 | S5-18 | `screenshot-prod.mjs` 7 张（含 320px），583814 bytes | PASS |
| T21 体积/依赖/图标库 | S5-18 | `v1` 资产 498456 bytes；主 JS 446.15 kB（gzip 175.56 kB）；`puppeteer-core` 仅 root devDependency | PASS |

状态说明：
- **PARTIAL**：T04（E2E 未逐按钮断言）、T12（真实部署缓存增量未做）、T18（真实 KeePass 粘贴未执行）。
- S5-03 的并发写缺陷（§4）不属于上表任何一项的“已通过”结论，单独列为 P0 缺陷；它使“跨页保护”整体状态为 **PARTIAL/FAIL**。
- 上述 PARTIAL 不影响“在本机静态站点上复现同一密码”的核心验收；冻结/发布前应作为已知缺口记录。

## 3. S5-02：全局配置与备份事务（P0）

**实现**（`v1/src/lib/profile.ts`、`v1/src/lib/state.ts`）：
- `backupProfileDocument(profile)`：先校验、再写、再回读校验；按派生内容（profile id + fingerprint）**去重追加**，不覆盖历史；无自动删除/保留上限策略（“只剩一份”是内容未变时的自然结果，不是强制单份）。
- `listProfileBackups()`：读取全部 `onepass.v1.store.backup.*` 条目，损坏条目跳过并显示。
- 没有 `restoreBackupProfile()` / `purgeProfileBackups()` API；“从备份恢复”= 读取备份 JSON 后走 `importProfile()`（与导入同一路径，含字段/指纹校验）。
- `backupRawText()` 保存损坏时的原始文本；`removeLegacyBackups()` 只删 Legacy 原始文本备份；`clearAllData()` 才删除所有 `onepass.v1.*`。
- 写入路径经 `withStoreLock` + `assertStoreFresh`；**但该并发检查在真实双标签页场景失效**（根因与证据见 §4）。
- `saveProfileDocument` 写失败抛出，页面保留旧状态，不显示成功提示。

**UI**：`settings` 的“备份与恢复”组提供“备份当前配置 / 导出配置 / 从备份恢复 / 移除当前配置”；备份列表展示多条历史。移除 ≠ 彻底清除：移除后仍可用导出 JSON 或备份恢复；彻底清除才删除所有 `onepass.v1.*`。

**证据**：
- `v1/src/lib/stage5-store.test.ts` 15 项：备份失败中止导入、写入失败后仍可用自动备份恢复、损坏备份跳过、写后回读、静默丢失检测、写空文本不覆盖、跨页陈旧写拒绝、`clearAllData` 失败抛出、`removeLegacyBackups` 等。
- E2E T01 段：备份 → 导出 → 改配置 → 从备份恢复；失败路径见单测。
- **限制**：配额耗尽/权限拒绝等真实浏览器失败只由单测 mock 模拟，未在具真实配额限制的浏览器环境强制复现 → 该子项 PARTIAL（记录覆盖边界）。

## 4. S5-03：跨标签页配置冲突保护（P0）

**实现**：
- store 每次保存带 `revisionToken`；`assertStoreFresh` 比较 `(version, revision, revisionToken)`，不一致抛 `STORE_CONFLICT`。
- 保存路径（默认规则、导入、清除、配置备份）均做“读-比较-写”；`Web Locks` 可用时串行化同一源的上述操作。
- 监听 `storage` 事件：其他页面修改 `onepass.v1.store` → 显示可关闭提示并重新加载；生成前若 store 被外部更新，重新读取而不是静默使用旧快照。
- 单页陈旧写提示“配置已在其他页面修改，已刷新当前内容；请确认后再保存”，不自动覆盖对方修改。

**复核实测（2026-12-14，只更新测试，未改源码）**：
- 既有断言仍 PASS：第二页写入成功；第一页收到跨页提示并重载；同一页面对外部陈旧基线写入被 `STORE_CONFLICT` 拒绝；最终存储合法且只落地一个候选值。
- 新增“真实双页接近同时保存”断言 **FAIL**：两页都显示“已保存新的默认规则”，最终存储 `length=24`；页面 B 的 `length=26` 修改被静默覆盖，双方都未收到冲突提示（`successCount=2`、`conflictCount=0`）。日志 `reports/Stage5_复核/_raw/e2e_recheck_soft.log`（全量 103 项，2 项 SOFTFAIL）。
- 根因（只读定位）：`v1/src/App.vue:59-70 onStorageChanged` 在收到 storage 事件时调用 `initStore()` 刷新内存 `state.store`；`saveDefaults` 拿到 Web Lock 后用“已被刷新”的内存作为 `assertStoreFresh` 基线，内容比对通过，于是两边都写入。Web Locks 只保证串行，不保证“第二写被拒”。
- **结论**：跨页“变更通知 + 单页陈旧写拒绝”成立；**真实并发写拒绝不成立**，S5-03 从 PASS 降级为 **PARTIAL/FAIL（P0）**，不得宣称“并发写会拒绝覆盖”。
- **最小修复建议（未实施）**：写路径的记录基线改为“本次操作开始时捕获的 revisionToken”，不随 storage 事件刷新；或 storage 事件只提示、不更新用于写比较的 store；并保留“恰好一次成功/一次拒绝”的 E2E 门禁。

## 5. S5-04：首次使用、配置丢失与恢复闭环（P0）

四个状态分别有独立界面与恢复动作：

| 状态 | 界面 | 恢复动作 |
| --- | --- | --- |
| 正常 | 主卡片（地址、主密码、规则、生成） | 正常生成 |
| 配置损坏（不可读/不支持） | 红色提示 + “下载原始存储” + “使用备份恢复” | 下载原始文本 → 粘贴备份/配置 JSON → `restoreFromText` |
| 无全局配置 | “先建立一份全局配置” + 创建 / 恢复已有配置 / 已有例外参数 | 创建（新 Salt）或导入配置或粘贴例外 |
| 迁移待确认（旧导出） | 不静默导入；显示候选与说明 | 用户确认后替换 |

**RPO/RTO 事实**：
- RPO：刷新备份点即当前配置（手动触发）；备份按内容去重、可保留多份历史（无自动淘汰，受候选数量与手动清理影响）；导出文件是快照，丢失后无法找回。
- RTO：粘贴配置 JSON 即可恢复（秒级）；例外 JSON 可在无配置机器直接恢复生成；重新创建配置会得到新 Salt，**旧密码无法复现**（诚实提示已写入 UI）。

**证据**：单测 `stage5-store.test.ts`（损坏/不支持/迁移/写失败）；E2E T02（损坏恢复）、U22（迁移拒绝静默导入）、S5-04 段；`offline-v1` 离线包可无配置进入（`test-offline-recovery.mjs`）。

## 6. S5-05：有效派生参数与结果契约（P0）

- 生成前构造**不可变参数对象** `params`（protocol、domainRule、salt、siteId、accountId、revision、length、charset、requiredMask、memory/time/parallelism），一次性传给 Worker；后到的同名字段不参与派生。
- “生成密码”按钮只调用 `runDerive()`；该函数内部重新校验 `canGenerate`、站点是否已确认、规则是否有效，并读取当前等效参数（避免按钮状态与实际参数不一致）。若在校验/启动期抛错，按钮必须回到可重试状态（`busy` 复位）。
- 取消：终止 Worker、丢弃迟到结果、清空结果区；主密码保留（用户可继续改参数重试）。
- 迟到消息：epoch 不同直接丢弃；成功/失败/取消后 Worker 必被终止。
- 结果记录 `state.generated` 保存**实际参数快照**（protocol/domainRule/saltB64/siteId/accountId/revision/length/charset/requiredMask），不引用响应式表单；结果区显示来源（全局/例外）与规则摘要，密码默认遮蔽。
- “导出当前参数”构造自包含例外文档（非生成历史），提示“丢失后只能凭完整输入重建”。

**证据**：E2E T05/T09 段（成功清主密码、迟到丢弃、取消可重试、结果不重复累计）；单测 `worker.test.ts`（参数不可变、迟到消息不写状态）；`test-expiry.mjs` 校验显示前/复制前到期检查。

## 7. S5-06：换站与临时参数行为（P0）

- 站点标识变化（有效 `siteId` 从 A → B）时：账号、轮换编号回默认；临时规则（与全局默认不同者）回全局默认；结果失效；提示“站点标识已变化，已恢复默认账号、轮换编号与密码规则”。
- 同一站点内改路径/查询（`siteId` 不变）**不重置**账号/规则/轮换。
- 逐字符输入不会反复重置（只在 `siteId` 真正变化时执行一次）。
- 例外模式下换站不覆盖例外参数；例外仍以自包含参数为准。
- 改站点后旧密码不自动重生成，必须显式点“生成密码”。

**证据**：E2E T03 段（跨站重置）；组件实现对 `siteId` 的 watch 与 `previousSiteId`；S5-06 的补测（同 siteId 改路径不重置）已通过 UI 代码检查与手测，未新增自动化用例（记录为 PARTIAL-测试缺口）。

## 8. S5-07：密码规则编辑器无损性验收（P0）

- 预设三档：11 位（常用 72 + 四类必含，mask=15）、默认 16 位（常用 72 + 四类，mask=15）、数字 12 位（digits，mask=4）。
- 编辑器保留“自定义”：长度 1–128、字符集可多选、**重复字符报错拒绝**（不静默去重）、必含类别可增减；非法布尔组合不允许保存/生成（按钮禁用 + 错误文案）。
- 修改规则只是标识“已调整”，不把四类必含静默改成前三类必含；任何规则变化都使旧结果失效（不进历史）。
- 重新打开页面后展示的仍是保存的规则；摘要使用预设名称或“自定义（长度 N，字符集，必含）”。

**证据**：单测 `stage5-policy.test.ts` 9 项 + `stage4-core.test.ts` 新增 4 项（常用72 为 72 个唯一字符、重复字符报错、指纹含 protocol、导入拒绝 draft 标识）；E2E T07 段。

## 9. S5-08：秘密生命周期与结果过期（P0/P1）

- 主密码：仅页面内存；刷新/离开/隐藏/锁定即清除；Worker 终止后不再可达。
- 结果：默认遮蔽；手动显示；120 秒自动清除（倒计时每秒刷新）；显示前/复制前检查是否已到期；换参数立即失效；离开页面/隐藏清除。
- 旧结果不得延续：每次成功生成产生新截止时间；旧定时器不能清除新结果（epoch + 定时器清理）。
- 失败路径：失败保留主密码以便重试，显示 `error`，不再静默；取消保留主密码但清结果。
- **不宣称**：不把“主密码未持久化”当作“内存绝对安全”；DevTools/扩展/同源脚本可读取页面内存的边界写入安全模型文档。

**证据**：`test-expiry.mjs` 10/10（真实到期 elapsed=120472ms；假时间 119999/120001 边界；后台延迟恢复 25s 后仍清除；复制前检查；旧截止不清新结果）；E2E T04/T05 段。

## 10. S5-09：V1 静态 Meta CSP（P0）

- `v1/index.html` 实际 CSP（构建产物与源码同一份 meta）：
  `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'`
- `scripts/test-static-prod.mjs` 15/15：生产 dist 静态服务（无测试头、无服务器配置）打开 → GV-001、断网复现；负向验证：注入内联脚本（被 `script-src-elem` 拦截）、注入跨源外部脚本（被 `script-src` 拦截）、`eval`（被拦截）、跨源 `connect-src`（被拦截）、iframe（被 `frame-src` 拦截）；违规上报覆盖 `script-src-elem / script-src / connect-src / frame-src`。
- **限制（诚实说明）**：
  - `frame-ancestors`、`report-uri` 在 `<meta>` 中被浏览器忽略（规范限制）；若需防嵌入与集中违规上报，必须由服务器发送 header。本阶段只承诺“静态托管下的部分纵深”。
  - meta CSP 生效前存在解析窗口；`'unsafe-eval'` 未放开，仅保留 `'wasm-unsafe-eval'`（Argon2 WASM 需要）。
  - 未使用 `'strict-dynamic'`/nonce（静态托管无法逐次注入）；若引入构建期脚本校验（sha256），需在冻结前评估维护成本。
  - Vite 开发模式会注入内联脚本，开发服务器不受该 CSP 完整保护（生产构建才是验收对象）。

## 11. S5-10：OnePass 的真实安全模型（P0）

完整文档见 [`SECURITY_MODEL_V1.md`](SECURITY_MODEL_V1.md)。摘要：

- 主密码只存在于页面内存与一次性 Worker 消息中；不写持久化、不发网络、不进日志。
- 同源共享：V1 与 V0 同域部署时共享 localStorage/IndexedDB/Cache/SW 注册表；目录隔离不等于安全隔离。强隔离需独立 origin。
- 错误主密码无法被发现；恢复依赖完整输入（主密码、站点、账号、轮换、规则、版本/参数）。
- 指纹不是校验器；导出配置/例外参数是恢复材料而非秘密；剪贴板是明文外流路径。
- 同源脚本/恶意扩展/共享电脑/离线包篡改的边界与残余风险已列表。

## 12. S5-11：生产环境、缓存与 PWA 更新回归（P0/P1）

- 缓存分四类展示：`v1`（`onepass-v1-*`）、`root`、`v0`（`onepass-v0-*` / `1pass-*`）、`other`；面板显示条目数，删除只按勾选项逐项执行，失败会如实提示。
- **更新策略决定**：Service Worker 激活新版本时**不删除旧的 `onepass-v1-*` 缓存**。理由：旧缓存可能包含用户当前页面尚未完成更新的资源（离线可用性优先）；代价是磁盘留存会随构建数增长，用户可在“缓存”中手动清理。该决定已写入 `SECURITY_MODEL_V1.md`，冻结前可复核。
- 图像缓存不自动删除（用户可能正在编辑）；只提供手动清理。
- 更新提示：检测到新 SW 时显示可刷新提示；不自动 reload，避免打断正在输入的主密码。
- **证据**：`test-pwa-update.mjs` 13/13（A/B 构建、SW 更新、指纹保留、更新后断网 GV-001、旧缓存不误删）；E2E T11 段（手动清理后 v1 缓存为空）。
- **限制**：真实线上部署的缓存增量与 CDN 边缘缓存未测；A/B 构建为本地双构建模拟。

## 13. S5-12：有限 UI 收尾（P1/P2）

- 单一主操作：主卡片仅一个实心“生成密码”；停止/复制/显示/清除为次级。
- 结果默认遮蔽；显示/复制/清除在结果标题行；错误就近展示。
- 收起态只占一行，展开态有明确目的；设置入口与“返回入口”位置固定。
- 品牌资产：**没有拿到官方 Logo 文件**，当前使用内联图标 + 文字标识（不伪造品牌素材）；若后续提供 Logo，可替换 header 图标而不改布局。
- 根入口（版本选择页）文案已按本轮要求改为 v0 支持范围（`ROM/BPM/校验器`、`1–12 位`、`提醒初始化较慢`、持久化提示），v1 文案已改为“现代密码生成 / 浏览器原生支持 / 子路径 / 离线快照”。
- **未做（P2，记录不隐藏）**：字号/间距的微调只做到“可读且一致”，未做逐像素设计复核；空态/超长账号的极端文案仅做了溢出检查。

## 14. S5-13：响应式与可访问性证据（P1）

- `a11y-prod.mjs`：**20/20 PASS**（280 行脚本，内置规则）。
  - 四档宽度：1280 / 768 / 390 / 320；200% 缩放通过 CDP `Emulation.setDeviceMetricsOverride`（640 宽、deviceScaleFactor 2）模拟。
  - 对比度：按 WCAG 相对亮度计算，检查正文/次要文本/按钮/徽标，全部通过（此前 4.09:1 的不足已调整 token）。
  - 键盘：Tab 顺序、Enter 触发、焦点可见；每个表单控件有可访问名称（label/aria-label）。
  - 结构：每个 section 有 heading；无控制台错误；`scrollWidth <= clientWidth` 无横向溢出。
- 生产截图 `screenshot-prod.mjs`（7 张，含 320px）与 `test-prod-screens.mjs`（320 无溢出、200% 等效 640、标题不溢出）同步通过。
- **PARTIAL**：真实读屏软件（NVDA/VoiceOver）未在真机执行；触摸目标尺寸只按 CSS 尺寸核对，未做真实触摸测试。

## 15. S5-14：真实剪贴板与 KeePass 使用体验（P1）

- `test-clipboard.mjs` **6/6 PASS**（本地 Chrome，授权剪贴板）：复制密码 → `navigator.clipboard.readText()` 得到明文；复制指纹；复制例外 JSON；复制后不同步任何网络。
- 手工步骤（未在本机执行，需用户环境）：
  1. 在 KeePassXC 新建条目，密码框粘贴 OnePass 结果；保存后重新打开，粘贴结果一致。
  2. 在 KeePass（Windows）中重复；确认字段类型为普通文本，不含不可见字符。
  3. 关闭页面后再次打开，剪贴板内容仍在（浏览器行为，不承诺自动清除）。
- **PARTIAL**：真实 KeePass/系统级粘贴未执行；跨应用粘贴的明文生命周期由操作系统决定，OnePass 不控制。

## 16. S5-15：独立的生产 UI → Worker 向量（P0）

不依赖调试钩子的生产冒烟（`scripts/test-prod-smoke.mjs`，**11/11 PASS**）：

| 用例 | 输入 | 期望 | 结果 |
| --- | --- | --- | --- |
| GV-001 | salt `AAECAwQFBgcICQoLDA0ODw`、master `test-only-master-🔒`、site `https://example.com/login`、16 位常用72 四类、p=1 | `YFyzkdYua9m$Z6_p` | PASS |
| 刷新确定性 | 同上，刷新页面后再次生成 | 同一密码 | PASS |
| 长度边界 | `example.net`、11 位 | `lE@tw7W2Bus` | PASS |
| 账号 + 轮换 | `用户@例子`、`signin.example.com`、revision=7 | `cmLbo*!l3vC1!tgN` | PASS |
| 例外元数据 | 独立 salt `AQIDBAUGBwgJCgsMDQ4PEA`、`other.example`、12 位 digits、mask=4 | `293036797964` | PASS |
| 刷新后状态不泄漏 | 结果遮蔽、主密码清空、无调试键 | 无明文、无 `__onepassV1Debug` | PASS |

- 另有 `test-offline-recovery.mjs` **5/5**：从离线包（无测试钩子、无全局配置）用例外 JSON 复现 `293036797964`。
- 向量来源：`validation/stage1/reference/vectors/golden_vectors.json`（25 条，GV-001 起）+ `scripts/generate-stage5-vectors.mjs` 生成的 API 向量（19 条，含 revision 0/1/3/7/11/16/17/24/25/125/126/127/128/255/256/257/65535/65536/4294967295 与 charset/mask 变体）；`v1/src/lib/vectors.test.ts` 对 GV-001 全字段断言。
- **PARTIAL**：非 SIMD 运行环境（低端设备/旧浏览器）未实测；构建同时包含 `simd` 与 `no-simd` 两套 WASM，运行时选择只影响性能，不影响结果（两套均由 Node KAT 验证同值）。

## 17. S5-16：最终协议冻结评审材料（P0）

更新后的 [`PROTOCOL_FREEZE_CANDIDATE.md`](PROTOCOL_FREEZE_CANDIDATE.md) 覆盖：状态、范围、参考实现、常量表、向量与哈希、构建 ID、发布清单、待决事项。

候选常量（供评审，非最终协议）：

| 项 | 候选值 |
| --- | --- |
| 协议标识 | `onepass-modern-v1`（候选；draft 曾为 `onepass-modern-v1-draft`） |
| KDF | Argon2id v1.3：m=65536KiB、t=3、p=1、盐 16B（全局 profile salt 或例外自带 salt） |
| 派生 | NIST SP 800-108r1 计数器模式：`B_i = HMAC-SHA256(K, U32BE(i) ‖ Label ‖ 0x00 ‖ Context ‖ U32BE(L_bits))`，Label=`onepass-modern-v1/password-stream`，L_bits=8388608；HKDF-SHA256 仅用于 profile 指纹，不参与密码派生 |
| 版本/规则 | revision 0..2^32-1（u32 线序）、domainRule `modern-domain-v1`（PSL+IDNA/UTS#46，PSL 快照待确认） |
| 构建 | v1 `mxn2ygy3`（dist-prod）；站点 `mxn2y6ci`；v0 `0.5.1` |
| 参考实现 | Python `validation/stage1/reference/onepass_ref.py` + JS `v1/src/crypto/protocol.mjs`（与规范副本逐字节一致，416 行/15316 字节，SHA-256 `f191dc00…7896`） |
| 发行候选 | `release/onepass-0.5.1-mxn2y6ci`（zip sha256 `da5924b6…`；tar.gz sha256 `188db801…`） |

**状态：NOT FROZEN**。冻结前至少需要用户对 PSL 策略、CSP 收敛、备份留存策略、发布签名/托管方式给出授权；本轮不代签。

**一致性注意（复核新增）**：
- `v1/src/lib/profile.ts:40` 的指纹协议常量仍为 `PROTOCOL_DRAFT_ID`，因此 D1 不是“零影响”：冻结改为 `onepass-modern-v1` 后指纹会变化，旧备份指纹校验将被拒绝（需按 §23 D1 一并处理迁移/兼容说明）。
- 备份实现为“按内容去重、可保留多份历史”，不存在单份强制策略；冻结文档不得再写“单份”或“无历史版本”。
- 本文引用的构建 ID（`mxn2ygy3`/`mxn2y6ci`）来自当轮构建；2026-12-14 复核重建的测试构建为 `mxn4k07v`，仅用于 E2E，生产候选未重建。

## 18. S5-17：测试构建与生产构建隔离（P0）

- 测试构建：`VITE_E2E=1 npm --prefix v1 run build -- --outDir dist`（E2E 专用，含 `__onepassV1Debug` 钩子，仅在 `import.meta.env.VITE_E2E === "1"` 时注册）。
- 生产构建：`npm --prefix v1 run build -- --outDir dist-prod --emptyOutDir`（`VITE_E2E` 未设置/空），随后 `npm run build` 汇总为站点 `mxn2y6ci`。
- 扫描证据：`verify-production.mjs` 19/19 检查“无调试键、无 `?e2e=1` 钩子、无 localhost 端点、无测试凭据”；`test-static-prod.mjs` 在 `v1/dist-prod` 上运行，生产页面无法访问调试钩子。
- 构建元数据 `dist/build-meta.json`：`buildId/v1BuildId=mxn2y6ci`、`v0Version=0.5.1`、`serviceWorker.root=none`、`v1=onepass-v1-mxn2y6ci`、`v0=onepass-v0-*`。
- **限制**：构建脚本本身不做“源码含 VITE_E2E 即拒绝发布”的门禁；隔离依赖流程（生产构建不设置该变量）+ 验收扫描。冻结前建议加硬门禁（见待确认事项）。

## 19. S5-18：唯一发行候选、离线恢复与构建一致性（P0）

- **唯一候选**：`release/onepass-0.5.1-mxn2y6ci`（目录）+ `release/onepass-0.5.1-mxn2y6ci.zip` + `.tar.gz`。`release/` 下历史包（mxm18q8e / mxm1foq2 / mxn0jnei / mxn10rfy / mxn1wu70）保留用于审计，但不再作为候选；发布时只分发本候选。
- 内容与校验：`SHA256SUMS` 128 条；`release:verify` 3/3（包内哈希、离线包独立挂载、SW scope）。
- **包内容一致性（复核新增）**：`scripts/ci/verify-release-trace.mjs` 比对 `release/onepass-0.5.1-mxn2y6ci/offline-v1` 与 `v1/dist-prod`：12 个文件，原始不同 3 个（`index.html`/`sw.js`/主 JS，均仅 buildId 与 `assets/index-<hash>` 命名不同），**归一化构建标识后 0 处差异**；报告 `reports/Stage5_复核/_raw/release_trace.json`。因此只能表述为“包内复制一致 + 仅构建标识差异”，不能表述为“逐字节全同”。
- 离线恢复包：`site/offline-v1/`（12 文件）任意静态服务器子路径可独立打开；`offline-v1` 有自身 SW，不依赖 root 或 v0。
- 体积：`dist/` 50 文件；`v1` 资产 498456 bytes（主 JS 446.15 kB / gzip 175.56 kB；CSS 27.79 kB / gzip 5.46 kB）；v0 353955 bytes；根入口 8022 bytes。
- 依赖：运行时零第三方网络依赖；root devDependencies 仅 `puppeteer-core`（仅测试/截图脚本使用，不进 v1 产物）。
- 报告：`reports/Stage5_验证/_raw/{e2e_v1,expiry,prod_smoke,a11y_prod,static_prod,pwa_update,offline_recovery}.json`；`release/onepass-verify/`。

## 20. 上一轮审计遗留项处理

上一轮审计表（F 项）以 [`Stage4_产品与UI_改造总结.md`](Stage4_产品与UI_改造总结.md) 与 [`Stage5_发布前质量修复总结.md`](Stage5_发布前质量修复总结.md) 为准；本轮处理的 P0/P1 项均可由 §3–§19 的证据追溯到具体测试。仍在的遗留项：

| 遗留 | 现状 | 处置 |
| --- | --- | --- |
| F-UI-2 UI 自检未全覆盖 | 仍有 P2 级视觉微调未做（字号/间距） | 记录，不阻塞；见 §13 |
| F-V0-6 v0 mocha 8 fail | 属 Legacy 既有测试（BaseN 等），未修改 v0 行为 | 记录，不修复（V0 只维护） |
| F-NOTE-1 文档旧说法（KDF 参数、服务端缓存语义） | 实现与候选均使用参数集 B（m=65536KiB、t=3、p=1）；缓存为浏览器静态缓存 | 已在 §17 与协议文档修正；`SECURITY_MODEL_V1.md` 同步 |
| F-AND-1 Android 真机 | 无设备 | BLOCKED，见 §21 |
| F-CLIP-1 真实 KeePass 粘贴 | 未执行 | PARTIAL，见 §15 |

## 21. PARTIAL / BLOCKED 清单（不得当作已完成）

**PARTIAL（有实现、有测试，但环境/覆盖不完整）**
1. 例外参数 JSON 的外部 schema 文档缺失（T08）：当前只保证自身导入/导出/离线恢复，未见面向第三方的格式说明。
2. 结果参数快照只在内部 `state.generated`，UI 未逐字段展示（T09）：可诊断但不可直接抄录。
3. PWA 更新的“真实部署缓存增量”未测（T12）：A/B 构建为本地模拟。
4. 真实 KeePass / 系统级粘贴未执行（T18）：CDP 授权剪贴板测试通过，跨应用行为未验。
5. 非 SIMD 运行环境未实测：两套 WASM 均在 Node 下匹配，但未在低端浏览器/设备上运行。
6. 真实存储配额/权限耗尽未强制复现：仅单测 mock。
7. **S5-03 并发写缺陷（P0，复核新发现）**：真实双标签页接近同时保存时，两页都提示成功、后写被静默覆盖（last-writer-wins）；根因是 storage 事件刷新了写比较基线。详见 §4，未修复源码。
8. 真实读屏（NVDA/VoiceOver）与触摸目标实测未做；200% 缩放为 CDP 模拟。
9. CSP 的 `frame-ancestors`/`report` 在 meta 中不生效（规范限制），未提供服务器 header。
10. S5-06 同 siteId 改路径不重置：实现有注释与手测，但未新增自动化用例。
11. 备份历史：实现可保留多份按内容去重的历史，但无自动淘汰/上限策略；与旧文档“单份”不符，待 D5 决策。

**BLOCKED（缺外部条件，不能在本轮完成）**
1. Android 真机性能/内存/剪贴板（无设备）。
2. 官方 Logo/品牌素材（未提供，未伪造）。
3. PSL 快照版本与更新策略（需要用户/维护者决定）。
4. 冻结参数与发布授权（用户未授权，不得代签）。
5. gh-pages 推送（未授权；本轮未执行任何 push）。

## 22. 八项问题回答（Stage 5 任务书要求）

1. **改了哪些代码？** v1 前端（`GenerateView/SettingsView/PolicyEditor/style.css/index.html`、`App.vue`）、状态与存储（`state.ts`、`profile.ts`、`i18n.ts`）、例外参数（`exception.mjs`）、CSP（`index.html`）；新增单测 4 个文件、E2E/过期/可访问性/离线恢复/静态生产脚本；**未改** `protocol.mjs` 的派生逻辑（仅核对），**未改** v0 行为。
2. **每项修复的证据？** 见 §3–§19 每节末尾“证据”与 §25 命令；失败路径有单测，成功路径有 E2E/生产冒烟。
3. **F 项对应？** 见 §20；未修复项均为 PARTIAL/BLOCKED 并在 §21 列明。
4. **哪些可复现？** 全部静态站点/浏览器测试可在本机复现（Node 24、Chrome、`LOCAL_CHROME`）；Android/读屏/KeePass 需外部环境，未给“已复现”结论。
5. **哪些 PARTIAL/BLOCKED？** §21，共 11 项 PARTIAL + 5 项 BLOCKED；其中 S5-03 并发写为复核新发现的 P0 缺陷（PARTIAL/FAIL）。
6. **候选构建与回滚？** `mxn2ygy3`（v1 生产）/`mxn2y6ci`（站点）；回滚到上一候选 `mxn10rfy`（Stage 4.2）需重新打包并保留旧 `onepass-v1-*` 缓存；回滚不自动删除用户数据。旧包仍在 `release/`。
7. **是否具备冻结条件？** 工程验收具备（E2E/单测/离线/包校验全绿），但**协议语义仍待决**（PSL、CSP header、备份留存、发布签名/托管方式），且 Android 真机与真实读屏未验；因此**不具备“无条件冻结”条件**，建议条件性冻结（见 §23）。
8. **需要哪些决定？** §23 的 8 项（D1–D8）；其中 D1、D2、D6、D7 直接决定冻结文本，D3、D4、D5、D8 影响发行与恢复承诺。

## 23. 待确认决策（冻结/发布前必须由用户确认）

| # | 决策 | 选项 | 对安全性的影响 | 对密码输出的影响 | 对恢复的影响 |
| --- | --- | --- | --- | --- | --- |
| D1 | 协议标识冻结 | `onepass-modern-v1` / 保留 `-draft` | 无 | 无（仅标识字段） | **有**：指纹常量仍含 draft（`profile.ts:40`），冻结改名会使指纹变化、旧备份被拒；需迁移/兼容方案 |
| D2 | PSL 快照策略 | 内置固定版本（推荐）/ 允许用户更新 | 低 | **会改变站点标识 → 改变密码** | 换快照后旧密码需按旧快照复现 |
| D3 | CSP 是否要求服务器 header | 仅 meta（现状）/ 追加 header（frame-ancestors/report） | 高（防嵌入/上报） | 无 | 无 |
| D4 | 是否采用独立 origin 强隔离 | 否（同源，现状）/ 是（部署改造） | 高（隔离 V0/扩展/同源脚本） | 无 | 迁移存储需手动导出/导入 |
| D5 | 备份留存策略 | 历史多份（当前实现：按内容去重、无自动淘汰）/ 强制保留 N 份并淘汰旧备份 | 中（回滚能力） | 无 | 影响 RPO 与误覆盖恢复；当前无上限，需决定清理策略 |
| D6 | 发布签名与渠道 | SHA256SUMS（现状）/ 签名 + 固定托管 | 高（防篡改） | 无 | 决定离线包可信来源 |
| D7 | “锁定”语义 | 无显式锁（现状：隐藏/刷新清除）/ 增加显式锁定按钮 | 中（共享电脑） | 无 | 无 |
| D8 | gh-pages 推送 | 未授权（现状）/ 授权 | — | — | — |

建议默认：D1 先做指纹兼容评估再改名；D2 内置固定版本并随发布升级；D3 增加 header；D4 先不做独立 origin（记录风险）；D5 明确“历史多份 + 手动清理”或“保留 N 份并淘汰”；D6 至少签名离线包；D7 增加显式锁定；D8 等用户授权。

## 24. 两项复核的回应

1. **Worker 中 wasm 的 ESM 兼容注释**：原注释“Node 下 wasm ESM 语法未通过”与实测不符（Node 24.20.0 直接 `import` `onepass_argon2id_wasm.js` 可运行）。已更正为真实原因（Worker/bundler 打包兼容），并把“Node 能运行”作为事实记录，不再作为另起加载路径的理由。
2. **Legacy 文档**：`v0` 的 `README/文档` 仍描述旧缓存/旧构建流程，与 `DEPLOY_STRUCTURE.md` 有出入。本轮在 `DEPLOY_STRUCTURE.md` 与 `CI.md` 更新了实际部署与构建命令；`v0/` 自身文档未批量改写（V0 只维护，避免文档改动引发行为误解）。差异记录于此，供发布时统一说明。

## 25. 复现命令（本机实测；Node 24.20.0 / Windows 10 / 本机 Chrome）

```powershell
# 依赖与类型
npm install
npm --prefix v1 install
npm --prefix v1 run typecheck

# 单元测试（v1）
npm --prefix v1 run test:unit

# E2E（测试构建 → v1/dist，103 项；S5-03 并发缺陷使 2 项 SOFTFAIL，退出码 1）
$env:VITE_E2E="1"; npm --prefix v1 run build -- --outDir dist
node scripts/test-pwa.mjs --dist v1/dist --report reports/Stage5_验证/_raw/e2e_v1.json

# 生产构建（不含调试钩子）
Remove-Item Env:VITE_E2E -ErrorAction SilentlyContinue
npm --prefix v1 run build -- --outDir dist-prod --emptyOutDir
npm run build

# 生产验收（静态 HTTPS 等效：本地 http + 无测试头）
node scripts/test-static-prod.mjs --dist v1/dist-prod
node scripts/test-prod-smoke.mjs
node scripts/test-prod-screens.mjs
node scripts/test-expiry.mjs
node scripts/a11y-prod.mjs
npm run test:pwa:update
npm run test:clipboard
npm run verify:production

# 根入口/多版本
node scripts/test-root.mjs

# 发行
npm run release:package
npm run release:archive
npm run release:verify
npm run test:offline-recovery

# 复核（2026-12-14）
node scripts/ci/verify-release-trace.mjs
```

说明：`test:clipboard` 需要浏览器剪贴板权限（脚本内授权）；真实 KeePass 粘贴仍为手工步骤。`LOCAL_CHROME` 未设置时脚本按常见路径探测。

## 26. 交付物清单

| 类别 | 文件 |
| --- | --- |
| 代码（v1） | `v1/src/**`（组件、lib、crypto、worker、style、index.html） |
| 单元测试 | `v1/src/lib/{stage5-store,stage5-policy,vectors,worker,exceptions}.test.ts` |
| 验证脚本 | `scripts/{test-pwa,test-root,test-prod-smoke,test-prod-screens,test-expiry,a11y-prod,test-static-prod,test-pwa-update,test-clipboard,test-offline-recovery,screenshot-prod}.mjs`；`scripts/ci/*`；`scripts/release/*`；`scripts/generate-stage5-vectors.mjs` |
| 原始数据 | `reports/Stage5_验证/_raw/*.json`；`reports/Stage4.2_验证/_raw/*.json`；截图 `reports/*/screens`、`prod-screens` |
| 黄金向量 | `validation/stage1/reference/vectors/golden_vectors.json`（25）；`scripts/generate-stage5-vectors.mjs` 生成的 API 向量（19） |
| 发行候选 | `release/onepass-0.5.1-mxn8f2di{,.zip,.tar.gz}`、`release/onepass-verify/` |
| 文档 | 本文、`SECURITY_MODEL_V1.md`、`PROTOCOL_FREEZE_CANDIDATE.md`、`CI.md`、`DEPLOY_STRUCTURE.md`、`README.md` |

## 27. 最终状态声明

- 本轮**未推送**任何远程仓库；`gh-pages` 与线上部署保持未变更。
- **协议未冻结**（NOT FROZEN）；**未发布**（NOT RELEASED）；唯一候选为 `onepass-0.5.1-mxn8f2di`，仅供评审与授权后发布。
- 本文所有 PASS 均有 `reports/` 中的原始 JSON/截图/构建元数据对应；PARTIAL/BLOCKED 已显式列出，不把“未测”写成“通过”。
- 下一步：等待用户审阅本次复核并确认 §23 的 8 项决策，之后才授权冻结/发布；未获授权前不新建“v1.0.0 final”标签、不改协议标识、不推送。

## 28. 复核修订记录（2026-12-14，用户要求“只更新测试继续核实，然后更正文档”）

- **触发**：收到一份外部审查（C01–C09）。本轮只做取证、测试更新与文档更正；**未修改 `v1/src` 源码，未提交，未发布，未冻结**。
- **测试更新（可回退）**：
  - `v1/scripts/stage5-store-entry.ts`：新增“备份失败中止导入”“写失败后可用自动备份恢复”2 例（15/15）。
  - `v1/scripts/stage4-core-entry.ts`：新增常用72 唯一性、重复字符报错、指纹含 protocol、导入拒绝 draft 4 例（21/21）。
  - `scripts/test-pwa.mjs`：新增 S5-03 并发“恰好一次成功/一次拒绝”断言，并加 `softCheck` 以便失败后跑完全量。
  - 新增 `scripts/ci/verify-release-trace.mjs`：比对发行包与 `dist-prod`（12 文件；3 个仅构建标识不同；归一化后 0 差异）。
- **实测结果**：E2E 全量 **103 项**，其中 **2 项 SOFTFAIL**（S5-03 并发写 last-writer-wins），退出码 1；其余 101 项通过。复核后聚合 `test:unit` **56/56 通过（exit 0）**；`verify-release-trace` PASS。
- **文档更正**：恢复 T01–T21 原始语义（§2）；备份历史与真实 API（§3、§5）；并发缺陷与最小修复建议（§4）；长度 1–128、重复字符报错（§7）；GV-001 主密码与派生算法（§16/§17）；包一致性口径（§19）；D1/D5 影响（§23）；PARTIAL 清单与 E2E 命令（§21/§25）。
- **结论**：外部审查的核心指控（T 编号漂移、备份单份说法、长度 1024、HKDF 描述、D1 零影响、并发“恰好一次”未断言、包内容逐字节一致）均成立或部分成立；已按证据更正文档，并保留 S5-03 为未修复的 P0 缺陷。**等待用户进一步审阅**。

## 29. FCL 最终关闭记录（2026-12-14，Stage 5 Final Closure）

- **FCL-01 并发缺陷（已修复）**：`App.vue` 的 `storage` 事件只提示，不再用 `initStore()` 刷新写入比较基线；`SettingsView` 进入编辑时捕获 `editToken`，保存/恢复/移除/导入/清空均显式传入该 Token；`state.ts` 全部写入口在 `withStoreLock` 内重读持久化存储并用**操作建立时的 Token** 比较，冲突即拒绝且不写内存/不显示成功。真实双页用例与“先成功、后刷新内存、再提交旧草稿”的受控顺序用例均改为**硬断言 PASS**；E2E 104/104。
- **FCL-02 备份事务**：`saveDefaults` 修改全局默认规则前先 `backupProfileDocument` 并回读确认，失败中止；`importProfile` 替换/修复前备份；`removeGlobalProfile` 先备份；去重按完整 `derivationSignature`（protocol/salt/domainRule/defaults 全字段），不依赖 12 hex 展示指纹。A→B→C 后 A/B 仍可恢复、恢复 A 不丢 C、备份失败拒绝修改、写失败不显示成功均有单测（25+11+9+18=63）。
- **FCL-03/04/05 文档校正**：拒绝采样阈值改为 `limit = floor(256/n)*n`；密码流 Label/计数器/Context 与 Stage 1.1 一致；指纹明确为 `SHA-256(域分离 + ProfileBytes)`（非 HKDF），域分离常量保持 `onepass-modern-v1-draft`；Profile/Exception 字段、上限、示例、独立恢复方法补入冻结候选 §4.1/§4.2。
- **FCL-06/07/08**：PSL 固定 `tldts@7.6.7` + 2026-05-24 快照、`allowPrivateDomains=true`；字符集无损性 4 例（仅改必含位不改顺序、禁止类别保序、重新允许只追加、交错字符集导入导出原样）；缓存清理只删 `scope==="v1"`；meta CSP 保留；多历史备份不自动淘汰。
- **FCL-09 门禁**：新增 `scripts/release/gate.mjs`（拒绝诊断钩子/E2E 标识/buildId 不一致/测试未通过）与 `scripts/release/final-gate.mjs`（13 组关键测试，结果写 `reports/Stage5_FinalClosure/gate-results.json`）；`package.mjs` 无门禁结果即拒绝打包。门禁实测 **13/13 PASS**。
- **计数口径**：单元 63/63；E2E 104/104（0 SOFTFAIL）；静态 15/15；生产冒烟 11/11；离线恢复 5/5；PWA 更新 13/13；根 68/68；向量 660/0；完整性 21/0；产物 27/0；生产验收 19/19。
- **当前状态**：**协议仍未冻结、未发布、未推送**；最终候选与哈希见 `Stage5_FinalClosure_总结.md` §D；等待用户对冻结与发布的书面授权。

## 30. FCL-09 发行包直接验证（2026-12-14 最终候选）

- 候选：`release/onepass-0.5.1-mxn8f2di/`（site 50 文件 954.0 KiB；offline-v1 12 文件 572.0 KiB；SHA256SUMS 128 条）。
- `npm run release:verify` → **3/3 PASS**（SHA256SUMS 全一致、完整站点可引导、offline-v1 仅自身路径可独立挂载）。
- `test-offline-recovery --pkg release/onepass-0.5.1-mxn8f2di` → **5/5 PASS**（无配置恢复 + Exception 独立复现 GV-001）。
- 完整站点 `/v1/` 子路径：`test-prod-smoke --dist release/onepass-0.5.1-mxn8f2di/site --base-path /v1/` → **11/11 PASS**（新增 `--base-path` 参数，仅用于把“完整站点根”定位到 Modern 子应用；不影响既有调用）。
- 归档：zip SHA-256 `52c3fde1…`、tar.gz `d5cd42ac…`（完整值见 `Stage5_FinalClosure_总结.md` §D）。
- 边界：`release/` 不入库；未推送、未冻结；Android 真机与真实 KeePass 粘贴仍为 UNVERIFIED/PARTIAL。
