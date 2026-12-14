# OnePass V1 Stage 5 Final Closure 总结

> 日期：2026-12-14
> 范围：FCL-01 至 FCL-10（并发缺陷修复、协议契约校正、最终发行候选）
> 状态：**主体研发停止；协议未冻结（NOT FROZEN）；未发布（NOT RELEASED）；未推送**
> 证据目录：`reports/Stage5_FinalClosure/`（`gate-results.json` + `_raw/*.log`）

> **2026-12-14 正式冻结更新（历史快照声明）**：本报告记录的是冻结前状态（协议 NOT FROZEN、PF-001 为 Draft 值）。
> 当日已按用户授权正式冻结并发布：正式规范 `docs/PROTOCOL.md`，运行时指纹标识 `onepass-modern-v1`，
> PF-001 `F5C5-70C8-9E20`，实际密码黄金向量零变化。本报告仅作审计证据保留。

## A. 已确认问题与处理

### FCL-01 跨标签页并发覆盖（P0，已修复）

- 实际问题：`App.vue` 的 `storage` 事件调用 `initStore()` 刷新内存 Store，等待 Web Lock 的写入操作随后用“刚被刷新”的 Store 做 `assertStoreFresh` 基线，导致旧草稿静默覆盖新配置（复核实测 `successCount=2 / conflictCount=0`，last-writer-wins）。
- 是否改代码：**是**。
- 修改内容：
  - `v1/src/lib/state.ts`：写入入口统一 `withStoreLock` + `assertExpected(expected, fresh)`；Expected Token 在**操作/编辑事务建立时**捕获，锁内重读持久化存储后按原 Token 比较；冲突抛 `conflictError`，不写内存、不提示成功；`clearAllData` 以原始存储文本为基线；无 Web Locks 时禁用“移除/彻底清除”并提示导出。
  - `v1/src/App.vue`：`storage` 事件只发提示（`setNotice`），不再刷新用于写入比较的 Store；跨标签页提示“配置已在其他标签页变化，请重新加载”。
  - `v1/src/components/SettingsView.vue`：进入设置页/开始编辑时捕获 `editToken`，保存、恢复备份、移除、导入、彻底清除均显式传入该 Token；成功后仅在无冲突时更新。
  - `v1/src/lib/state.ts` 的 `saveDefaults/importProfile/restoreProfile/removeGlobalProfile/clearAllData/removeLegacyBackups` 全部纳入同一比较协议。
- 验证结果：
  - 真实双页“接近同时保存”：恰好一次成功、一次冲突拒绝，失败页不显示成功，最终存储与指纹合法，旧结果失效。
  - 受控顺序竞争：两页同版本建立编辑 → 第一页成功 → 第二页收到 `storage` 事件并刷新内存 → 第二页提交旧草稿 → **仍被拒绝**。
  - 另覆盖“另一页删除/导入/替换”场景（E2E 内）。
- 原始证据：`reports/Stage5_FinalClosure/_raw/e2e.log`（E2E 104/104，0 SOFTFAIL）；`v1/src/lib/state.test.ts` 的 FCL-01 两例（单测 18 项中）。
- 影响：不改变密码派生与输出；只影响配置事务完整性。修复后不再出现“提示成功但实际未生效”。

### FCL-02 全局配置与历史备份保护（P0，已核查并补齐）

- 实际问题：冻结候选曾写“修改默认规则不自动备份”，与 `BACKUP_FAILED` 语义冲突；备份去重曾可能依赖 12 hex 展示指纹。
- 是否改代码：**是（小改）**。
- 修改内容：`saveDefaults` 修改前先 `backupProfileDocument` 并回读确认，失败中止；`importProfile` 替换/修复前备份；`removeGlobalProfile` 先备份；去重键改为完整 `derivationSignature`（protocol/salt/domainRule/defaults 全字段），不再用展示指纹。
- 验证结果：A→B→C 后 A/B 仍可恢复；恢复 A 不丢 C；重复内容不累积；备份失败拒绝修改；写失败不出现“内存成功、持久化失败”。单测 25 项核心 + 18 项 store 覆盖。
- 原始证据：`v1/scripts/stage4-core-entry.ts`、`v1/scripts/stage5-store-entry.ts`；`_raw/unit.log`。
- 影响：不改变密码输出；提升恢复材料完整性。

### FCL-03 字节级密码学描述（P0，已校正文档）

- 实际问题：冻结候选把拒绝采样写成 `raw >= floor(256/n)`（错误阈值）。
- 是否改代码：**否**（实现 `samplingLimit(n)=floor(256/n)*n` 正确，Stage 1.1 已逐字节验证）。
- 修改内容：`PROTOCOL_FREEZE_CANDIDATE.md` §1、`validation/stage1/PROTOCOL_DRAFT.md` §6 改为 `limit = floor(256/n)*n`；明确字节消费顺序、拒绝与索引映射、候选计数、字节预算、`POLICY_EXHAUSTED`；必含掩码不满足时丢弃整个候选（不插入/替换/重排）。
- 验证结果：GV-001 仍为 `YFyzkdYua9m$Z6_p`；`verify-vectors` 660/0；密码学核心文件 SHA-256 与参考实现一致（见 §C）。
- 原始证据：`_raw/vectors.log`；`validation/stage1/reference/vectors/golden_vectors.json`。
- 影响：**不影响密码输出**；仅纠正文档错误。

### FCL-04 指纹契约（P0，已明确）

- 实际问题：文档对“HKDF 指纹”与“SHA256(ProfileBytes)”表述冲突。
- 是否改代码：**否**（实现为 SHA-256）。
- 修改内容：冻结候选 §4.1 给出 `ProfileBytes` 完整字段、顺序、LP/U32、域分离常量 `onepass-profile-fingerprint-v1`、Salt 原始字节、截断 12 hex；明确 `name/exportedAt/app.version` 不影响指纹；指纹域分离常量保持 `onepass-modern-v1-draft`（兼容历史恢复）。
- 验证结果：`PF-001 11DA-DEFB-BDA1` 等 5 条指纹向量稳定；导出 Profile 重新导入后指纹与密码一致。
- 原始证据：`_raw/unit.log`；`reports/Stage5_验证/_raw/prod_smoke.json`。
- 影响：不改变密码；历史 Profile 兼容。

### FCL-05 Profile / Exception 格式（P0，已补全）

- 实际问题：格式说明分散，缺完整示例与独立恢复方法。
- 是否改代码：**否**（实现未变）。
- 修改内容：冻结候选 §4.2 给出合法 Profile JSON、Exception JSON、字段语义、16 KiB/8 KiB、白名单、重复键后值生效、旧 `onepass.v1.export` 的 `droppedSiteFields` 提示；独立恢复只需 Exception + 主密码。
- 验证结果：离线恢复 5/5（无配置状态下用 Exception 复现 GV-001）；生产冒烟 11/11。
- 原始证据：`_raw/offline-recovery.log`、`_raw/prod-smoke.log`。
- 影响：不改变密码；提升可恢复性。

### FCL-06 域名规则与 PSL 快照（P0，已固定）

- 是否改代码：**否**。
- 核查：`tldts@7.6.7`（lockfile 一致，integrity 匹配）、内嵌 PSL 数据日期 2026-05-24、`allowPrivateDomains=true`、`modern-domain-v1`；55 例域名用例 53 一致 + 2 例已登记差异；IP/IPv6/localhost/未知/私有后缀/IDN/非规范 IPv4 行为保持。
- 验证结果：`verify-vectors` 域名部分通过；静态生产 15/15。
- 原始证据：`_raw/vectors.log`、`_raw/static-prod.log`。

### FCL-07 字符集与秘密生命周期（P0/P1，已补证）

- 是否改代码：**是（仅测试）**。
- 修改内容：`v1/scripts/stage4-core-entry.ts` 新增 4 例：仅改必含位不改变字符集顺序；禁止类别后其余字符相对顺序不变；重新允许只追加；交错自定义字符集导入导出原样保留。
- 验证结果：单测 25 项通过（含上述 4 例）；120 秒绝对截止机制未改动，沿用既有 E2E 证据。
- 影响：不改变密码输出。

### FCL-08 非核心决策收敛（P1，已按默认方向）

- Meta CSP 保留；不迁移托管；不做独立 Origin；多历史备份不自动淘汰；不做发布签名基础设施；不加“立即更新/显式锁定”按钮；默认 16 位/common72/mask=15；Android 真机 UNVERIFIED 不阻塞算法冻结。
- 缓存清理面板只删除 `scope==="v1"` 的缓存（`SettingsView.clearOnepassCaches` 过滤），V0/根入口不碰；`purgeCaches` 仅删除传入名单。
- 验证结果：静态生产 15/15；E2E 104/104。

### FCL-09 最终发行候选（P0，已完成 → 见 §D）

- 新增 `scripts/release/gate.mjs`：拒绝含 `__onepassV1Debug` / `VITE_E2E` / E2E 标识的产物、buildId 与 sw 缓存名不一致、测试结果缺失或未通过、测试结果 buildId 与当前构建不一致。
- 新增 `scripts/release/final-gate.mjs`：13 组关键测试（unit/E2E/vectors/integrity/dist/verify-production/root/prod-smoke/static/offline/update/clipboard/screens），结果写 `reports/Stage5_FinalClosure/gate-results.json`；`package.mjs` 无门禁结果即拒绝打包。
- 验证结果：门禁 **13/13 PASS**（`_raw/*.log`）；最终候选 `release/onepass-0.5.1-mxn8f2di/` 已生成。
- 包级复验：`release:verify` 3/3、`test-offline-recovery --pkg` 5/5、完整站点 `/v1/` 生产冒烟 11/11（`test-prod-smoke --base-path`）。
- 浏览器 MCP 复验（真实 Chrome 159，发行包站点）：创建配置 → 例外参数 → GV-001 生成 `YFyzkdYua9m$Z6_p` → 设置/缓存（`onepass-v1-mxn8f2di`，11 项）→ 离开清空主密码与结果 → 刷新持久化 → 无诊断钩子（含 `?e2e=1`）→ CSP `eval` 被拒、WASM 可用；记录见 `reports/Stage5_FinalClosure/browser_mcp_verification.md`。
- 历史候选 `onepass-0.5.1-mxn2y6ci` 保留为审计产物，不再作为最终候选。

### FCL-10 规范与验收对齐（P0，已更新）

- 更新：`PROTOCOL_FREEZE_CANDIDATE.md`（拒绝采样、指纹、格式、并发/备份状态、计数）、`PROTOCOL_DRAFT.md`（采样阈值）、`SECURITY_MODEL_V1.md`（并发与备份）、`Stage5_最终纠偏与发行准备总结.md` §29、`README.md`/`CI.md` 计数。
- 消除冲突：HKDF vs Counter Mode（§C）、KDF A/B（固定 B）、GV-001 主密码、拒绝采样阈值、指纹算法、指纹常量 vs 协议标识、自动/手动备份、单份/多份、并发已修复、秘密生命周期、PSL 固定、101/103 vs 104、50/56 vs 63、历史候选 vs 最终候选。

## B. 最终验收（FCL-A01–A18）

| 验收 | 状态 | 证据 |
|---|---|---|
| FCL-A01 双标签页旧写入被拒绝 | PASS | E2E 104/104（真实双页 + 受控顺序）；`state.test.ts` FCL-01 |
| FCL-A02 真实并发只允许一个旧基线操作成功 | PASS | 同上，恰好一次成功/一次拒绝 |
| FCL-A03 storage 刷新不改变旧草稿 Expected Token | PASS | `state.test.ts` 单测；E2E 受控顺序 |
| FCL-A04 关键配置变更前保护旧派生环境 | PASS | `saveDefaults/importProfile/removeGlobalProfile` 先备份；单测 |
| FCL-A05 备份失败不执行危险覆盖 | PASS | `stage5-store-entry` 备份失败用例 |
| FCL-A06 多份不同历史配置均可恢复 | PASS | A→B→C 恢复 A/B，恢复 A 不丢 C |
| FCL-A07 密码学核心及黄金向量保持一致 | PASS | GV-001 `YFyzkdYua9m$Z6_p`；vectors 660/0 |
| FCL-A08 拒绝采样规范与实现一致 | PASS | 实现 `floor(256/n)*n`；文档已改；Stage 1.1 逐字节 |
| FCL-A09 指纹算法及字节编码明确 | PASS | 冻结候选 §4.1；PF 向量 |
| FCL-A10 历史 Profile 恢复兼容 | PASS | 导入导出 + 旧格式兼容测试 |
| FCL-A11 Profile/Exception 外部格式完整 | PASS | 冻结候选 §4.2；离线恢复 5/5 |
| FCL-A12 域名规则及 PSL 身份固定 | PASS | tldts 7.6.7 + 2026-05-24；55 例 |
| FCL-A13 字符集编辑不产生隐式派生变化 | PASS | 新增 4 例单测 |
| FCL-A14 秘密生命周期与文档一致 | PASS | 120s 截止、终止 Worker、清空主密码（既有 E2E/单测） |
| FCL-A15 当前无已知未关闭 P0 缺陷 | PASS | 并发缺陷已关闭；门禁 13/13 |
| FCL-A16 生产发行门禁实际生效 | PASS | `gate.mjs` + `final-gate.mjs`；负向自检见 §D |
| FCL-A17 最终发行包及离线恢复验证通过 | PASS | 见 §D |
| FCL-A18 规范/实现/报告无未解释冲突 | PASS | 本轮已消除 14 项冲突；剩余为非阻塞用户决策 |

## C. 最终协议候选

- **密码学契约一致**：Argon2id v1.3 / 65536 KiB / t=3 / p=1 / 32B；16B Salt；HMAC-SHA256 Counter Mode（`onepass-modern-v1/password-stream`，U32BE(i) ǁ Label ǁ 0x00 ǁ Context ǁ U32BE(8388608)）；Context 字段顺序、LP/U32BE、NFC/UTF-8、revision uint32、长度 1–128、有序字符集、Required Mask、4096 候选 / 1 MiB 预算；拒绝采样 `floor(256/n)*n`。
- **指纹契约一致**：`SHA-256(域分离 onepass-profile-fingerprint-v1 ǁ ProfileBytes)`，前 12 hex；域分离常量 `onepass-modern-v1-draft`（保持）。
- **Profile/Exception 可独立恢复**：Exception 自包含最终 `siteId` 与全部派生参数，不依赖当前 Profile/PSL；离线恢复 5/5 复现 GV-001。
- **固定 PSL**：`tldts@7.6.7` + 2026-05-24 快照，`allowPrivateDomains=true`。
- **是否达到提交用户冻结确认的条件**：**是**（密码学、指纹、格式、PSL、并发与备份均有证据；Android 真机为 UNVERIFIED，按任务书不阻塞算法冻结评审）。

## D. 最终发行候选

- 源码：`859dd53`（FCL 代码与文档；本文件的回填提交在其后，代码内容不变），工作区：提交后 clean。
- 构建：`npm run build` → `buildId=mxn8f2di`（v0 0.5.1，v1 1.0.0；生产构建无 `VITE_E2E`）。
- 门禁：`reports/Stage5_FinalClosure/gate-results.json`（13/13 PASS，buildId `mxn8f2di` 与候选一致）。
- 发行包：`release/onepass-0.5.1-mxn8f2di/`（`site/` 50 文件 954.0 KiB、`offline-v1/` 12 文件 572.0 KiB、`offline-v0/` 32 文件 345.7 KiB、`prebuilt-v0/`、`version.json`、`SHA256SUMS.txt` 128 条、`RECOVERY.md`）。
- 归档：`release/onepass-0.5.1-mxn8f2di.zip` SHA-256 `52c3fde166c8920622e88085d0b28e6d658aa99923b51716cf42f0069ab37f19`；`.tar.gz` SHA-256 `d5cd42acf1cc97b4c425841d40192ebd118d053c413c3f4a0e33d9a03238d19d`。
- 包级验证：`release:verify` 3/3 PASS（SHA256SUMS 128 条一致、完整站点可引导、offline-v1 仅自身路径可独立挂载）；`test-offline-recovery --pkg release/onepass-0.5.1-mxn8f2di` 5/5 PASS；完整站点 `/v1/` 子路径生产冒烟 11/11 PASS（`test-prod-smoke --dist release/onepass-0.5.1-mxn8f2di/site --base-path /v1/`）。
- 浏览器 MCP：真实 Chrome 对发行包 `/v1/` 完成 GV-001 生成、设置/缓存、秘密清理、刷新持久化、生产隔离与 CSP 复核，全部 PASS（记录见 `reports/Stage5_FinalClosure/browser_mcp_verification.md`）。
- 实际验证对象：完整站点 + 离线包（生产冒烟、GV-001、非默认规则/Revision、Exception 独立恢复、Meta CSP、无诊断接口、离线生成、V0/V1 子路径共存、包完整性）。
- 历史候选 `onepass-0.5.1-mxn2y6ci` 仅作审计对照。

## E. 剩余事项

1. **仍存在的实现缺陷**：无已知未关闭 P0；S5-03 已关闭。
2. **用户最终使用验收**：真实 KeePass 跨应用剪贴板仍为 PARTIAL（需人工粘贴验证，步骤见 `RECOVERY.md`）。
3. **已知但非阻塞的平台限制**：Android/iOS 真机性能 UNVERIFIED；meta CSP 无法表达 `frame-ancestors`/`report-uri`；Web Locks 不可用时破坏性配置修改被禁用。
4. **正式冻结授权**：需要用户书面确认冻结 `PROTOCOL.md`（当前仅候选）。
5. **正式发布授权**：需要用户确认推送 `gh-pages` 与发布窗口；本轮未推送、未打标签。

---

## F. 后记：正式冻结与发行候选（2026-12-14）

> 用户随后书面授权正式冻结并发布；本文件 A–E 节保留为“冻结前候选”的历史记录，以下为最终状态。

1. **正式冻结已执行**：`docs/PROTOCOL.md`（status=FROZEN，协议 `onepass-modern-v1`）为唯一权威规范；5 条指纹向量按正式标识重算并通过独立 Python 复算；25 条密码向量（GV-001 `YFyzkdYua9m$Z6_p`）全部不变。
2. **Draft 指纹纠偏**：旧值（Draft 标识）为 `PF-001 11DA-DEFB-BDA1`、`PF-002 B5DE-0E8E-1CC3`、`PF-003 275B-C48A-8909`、`PF-004 8DF1-710F-86E6`、`PF-005 F5C5-70C8-9E20`；正式值见 §B/`docs/PROTOCOL.md`。旧 Draft 向量仅保留于历史文档，不参与正式校验。
3. **最终候选重建**：工作区基线 `e86e213` + 本轮冻结修改；生产构建 `npm run build` → `buildId=mxnegk57`（无 `VITE_E2E`）。
4. **门禁**：`scripts/release/final-gate.mjs` 13/13 PASS，结果绑定 `mxnegk57`（`reports/Stage5_FinalClosure/gate-results.json`）；负向自检确认测试构建（含 `__onepassV1Debug`、缺 build-meta）被拒绝。
5. **发行包**：`release/onepass-0.5.1-mxnegk57/`（site 57 文件、offline-v1 19、offline-v0 32、142 条校验和）；归档 SHA-256：zip `453b9cfacf90fdcc585e76a4c8d4050d3985739580907abcb62648df7718f422`、tar.gz `b16b0f98f5bd9877ada77817b70a211a150fb90534122676fbf1efa7a721ab1e`；`release:verify` 3/3、包级离线恢复 5/5、包站点 `/v1/` 生产冒烟 11/11、包内 v1 静态场景 15/15。
6. **历史候选** `onepass-0.5.1-mxn8f2di`（Draft 指纹构建）仅作审计对照，不得发布。
7. **发布状态**：见仓库根 `OnePass_V1_正式冻结与发行总结.md`（发布与线上验收结果以该文件为准）。

> **2026-12-14 追加回执**：用户随后要求将 `v1/public/` 中更新的 V1 品牌资产（`logo.svg`、新 favicon、`site.webmanifest`、应用图标）真正集成进构建。集成后重建的唯一正式候选为 **Build ID `mxnfby3e`**（站点 53 文件、offline-v1 15、offline-v0 32、134 条校验和；zip SHA-256 `57d8aac226780800366826b640de6e950cad63a44d47dbdd70100e55a95cae10`，tar.gz `5f44f9ff6af0583b38f778be606840530a354eaba40a4264f3e20358be16ef54`），门禁 13/13 重新通过。旧 `mxnegk57` 包及上述归档值仅作为该轮历史记录，不再作为最终发行候选；正式数值以根总结 `OnePass_V1_正式冻结与发行总结.md` §D/§E 为准。
