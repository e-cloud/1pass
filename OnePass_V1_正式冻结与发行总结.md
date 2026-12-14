# OnePass V1 正式冻结与发行总结

> 日期：2026-12-14（Asia/Shanghai）  
> 仓库：`E:\github\group-e-cloud\1pass`（remote `git@github.com:e-cloud/1pass.git`，推送走 HTTPS）  
> 状态：**协议已冻结（FROZEN）**；**生产候选已构建、门禁通过、发行包已生成**；发布与线上验收结果见 §E（本文件在发布后回填）。  
> 本文是正式冻结与发行的唯一总结入口；此前的 `Stage5_FinalClosure_总结.md` 等文档保留为冻结前审计记录。

## A. 冻结状态

| 项目 | 冻结值 |
|---|---|
| 协议标识 | `onepass-modern-v1` |
| 状态 | FROZEN（`docs/PROTOCOL.md`，含字节级规范、向量、指纹与变更规则） |
| KDF | Argon2id v1.3，m=65536 KiB，t=3，p=1，输出 32 字节，salt 16 字节 |
| 密码流 | HMAC-SHA256 Counter Mode；Label `onepass-modern-v1/password-stream`；L_bits=8388608；block=`HMAC(streamKey, U32BE(i) ǁ Label ǁ 0x00 ǁ Context ǁ U32BE(8388608))` |
| 字符集/掩码 | 2–94 个不同字符；Required Mask 0–15 |
| 长度 | 1–128 |
| Revision | uint32（0–4294967295） |
| 采样 | 拒绝采样：`n=len(charset)`，`limit=floor(256/n)*n`；`byte>=limit` 丢弃，否则 `raw%n`；不插入、不重排 |
| 预算 | 4096 次候选 / 1 MiB 流读取，超限报错 |
| Profile 指纹 | `SHA-256` 域分离 `onepass-profile-fingerprint-v1`；输入=LP(protocol) ǁ LP(salt) ǁ LP(domainRule) ǁ U32(length) ǁ LP(charset) ǁ BYTE(mask)；显示前 12 hex（`XXXX-XXXX-XXXX`） |
| 域名规则 | `modern-domain-v1`：tldts 7.6.7 + PSL 2026-05-24，`allowPrivateDomains=true` |
| 密码向量 | 25 条，全部为 `status=FROZEN`；GV-001 主密码=`YFyzkdYua9m$Z6_p`（与冻结前一致） |
| 指纹向量 | 5 条，`status=FROZEN`；PF-001=`F5C5-70C8-9E20` |
| 向量文件 | `validation/stage1/reference/vectors/golden_vectors.json`，SHA-256 `28ae4d688254fed82a879dc9c81d65fb0dbe39d582049185dcc90b3c6b071bb9`（100936 B），aggregate SHA-256 仍为 `2ff9d1…`（仅 25 条密码向量参与聚合） |
| 运行时展示 | 不再显示 Draft/Beta；设置页显示协议 `onepass-modern-v1` |

**冻结含义**：派生规则、指纹输入、Profile/Exception 格式、域名规则身份与错误码以 `docs/PROTOCOL.md` 为准；任何变更必须走该文档 §16 的变更规则（提升协议标识/版本并保留旧实现），不得在本实现中静默修改。

## B. Draft 指纹问题与纠正

### B.1 问题

正式冻结前，Profile 指纹输入中的协议域分离常量长期使用 `onepass-modern-v1-draft`（从 Stage 1.1 起），而派生流程本身不依赖该常量。冻结评审要求：**必须使用正式协议标识，否则“正式冻结”后的指纹仍带 Draft 语义，且无法用 5 条已知指纹向量独立证明。**

### B.2 纠正

- 代码：`v1/src/crypto/protocol.mjs` 的 `PROTOCOL_ID`、`v1/src/lib/profile.ts` 的 `FINGERPRINT_PROTOCOL`、`v1/src/env.d.ts` 统一改为 `onepass-modern-v1`；`v1/scripts/check-fingerprints.mjs` 内置 5 条新期望值。
- 指纹输入结构未变（仅协议字符串变化）：`LP(protocol) ǁ LP(salt) ǁ LP(domainRule) ǁ U32(length) ǁ LP(charset) ǁ BYTE(mask)`。
- 文档：`docs/PROTOCOL.md` §10 明确该输入与示例；`docs/PROTOCOL_FREEZE_CANDIDATE.md` 改为历史审计快照（不再作为规范）。
- 向量：`golden_vectors.json` 中 5 条指纹向量按正式标识重算并写为 `FROZEN`；旧 Draft 值不参与正式校验。

### B.3 新旧指纹对照（可直接核对）

| 向量 | Draft 标识旧值 | 正式标识新值 |
|---|---|---|
| PF-001 | `11DA-DEFB-BDA1` | `F5C5-70C8-9E20` |
| PF-002 | `B5DE-0E8E-1CC3` | `AED7-F2B6-5D7D` |
| PF-003 | `275B-C48A-8909` | `3B47-B04D-4BDA` |
| PF-004 | `8DF1-710F-86E6` | `8930-40B6-30F2` |
| PF-005 | `F5C5-70C8-9E20`（`experimental` 域分离测试） | `1391-8D20-D167` |

**独立验证**：`validation/stage1/reference/verify_golden_frozen.py` 用 Python 参考实现重算 25 条密码 + 5 条指纹，`failures=[]`；PF-001 与任务书预期 `F5C5-70C8-9E20` 一致。

### B.4 密码向量是否变化

**未变化**：25 条密码向量（含 GV-001）与冻结前逐字节一致；`verify-vectors.mjs` 用固定的向量文件 SHA-256 校验，aggregate 哈希不变（`2ff9d1…`）。指纹算法改变只影响“显示指纹/配置标识”，不影响任何密码派生输出。

### B.5 是否存在真实 Draft 数据的兼容问题

- 正式发布前的构建均为本地候选/测试构建，未对真实用户发布；仓库内不存在用户真实 Profile。
- 若未来有用户从“Draft 构建”导入 Profile：Profile 本身不含指纹字段，导入后按当前协议正常派生；**指纹显示会变化**（仅显示值，不影响密码）。不得为此静默改回 Draft 标识。
- 因此**不需要**为 Draft 指纹增加兼容逻辑；旧值仅作为历史证据保留。

## C. 最后核验与修复

| 项目 | 处置 | 证据 |
|---|---|---|
| 指纹 Draft/正式不一致 | 改正式标识；重算 5 条向量；独立 Python 复算 | `docs/PROTOCOL.md` §10；`verify_golden_frozen.py` |
| 冻结后测试构建与生产构建混用 | 生产门禁拒绝含 `__onepassV1Debug`/缺 `build-meta` 的构建；发行前重新 `npm run build`（无 `VITE_E2E`） | `scripts/release/gate.mjs` 负向输出；`dist/build-meta.json` |
| 门禁未绑定最终 Build ID | `gate-results.json` 记录 `buildId` 与 `v1BuildId`，`package.mjs` 校验一致后才组装 | `reports/Stage5_FinalClosure/gate-results.json` |
| 文档中的 Draft/Beta 状态 | README/CI/PROTOCOL 更新；旧文档加历史快照声明；运行时文案去 Beta | `git diff`；页面文本 |
| 旧候选包与正式包混淆 | 历史候选 `mxn8f2di`（Draft 指纹）标记为审计对照，不得发布 | `docs/Stage5_FinalClosure_总结.md` §F |
| 品牌资产集成 | 正式发行候选改用用户更新的 V1 品牌资产：`v1/index.html` 引用 32/16/180 图标与 `./site.webmanifest`；移除旧深色 `manifest.webmanifest` 与 `icons/`；`App.vue` 头部改用 `logo.svg`；根入口版本标记改为 `v1.0.0`、文案改为“协议已正式冻结”；校验脚本同步断言（`verify-dist` 30/30、`verify-production` 27/27、`root` 68/68） | `v1/index.html`、`v1/public/site.webmanifest`、`v1/src/App.vue`、`site/index.html` |
| 包完整性 | 134 条 SHA256SUMS；归档哈希记录；`release:verify` 逐文件 | `release/onepass-0.5.1-mxnfby3e/SHA256SUMS.txt` |

未发现需要修改密码学参数、字符集、revision、采样或格式的缺陷；未降低任何验收标准。

## D. 验证命令与结果

环境：Windows 10，Node `v26.15.0`（PATH），npm 随 Node；Chrome 159（本机），无头 Puppeteer；生产构建无 `VITE_E2E`；所有测试均为虚构数据。

| 命令 | 结果 | 记录 |
|---|---|---|
| `npm --prefix v1 run typecheck` | 通过 | 终端输出 |
| `npm --prefix v1 run test:unit` | **63/63**（25 向量驱动 + 11 指纹 + 9 配置 + 18 备份/恢复） | 各 `*.json` |
| `node scripts/test-pwa.mjs --dist v1/dist-e2e`（`VITE_E2E=1` 测试构建） | **104/104** | `reports/Stage4.2_验证/_raw/e2e_v1.json`（测试构建） |
| 同名双标签并发回归 | 1 成功、1 明确失败、无静默覆盖 | E2E 并发用例 |
| `node v1/scripts/check-fingerprints.mjs` | 5/5 | `reports/Stage3_验证/_raw/v1/fingerprints.json` |
| `node validation/stage1/wasm-poc/scripts/verify-vectors.mjs` | 25/25；候选 B 21/21 | `reports/Stage3_验证/_raw/v1/verify-vectors.json` |
| `node scripts/ci/check-integrity.mjs` | 23/23（含协议/FROZEN/PF-001 检查） | 终端输出 |
| `node scripts/ci/verify-dist.mjs` | 30/30 | 终端输出 |
| `node scripts/verify-production.mjs` | 27/27 | 终端输出 |
| `node scripts/test-prod-smoke.mjs` | 11/11（生产 UI→Worker GV-001） | `reports/Stage5_验证/_raw/prod_smoke.json` |
| `node scripts/test-static-prod.mjs` | 15/15（含 Meta CSP 正负向） | `reports/Stage4.2_验证/_raw/static_prod.json` |
| `node scripts/test-clipboard.mjs` | 6/6（真实跨应用仍 PARTIAL） | `reports/Stage4.2_验证/_raw/clipboard.json` |
| `node scripts/test-prod-screens.mjs` | 6/6 | `reports/Stage5_验证/_raw/prod_screens.json` |
| `node scripts/test-expiry.mjs` | 10/10（120.5s 绝对截止） | `reports/Stage5_验证/_raw/expiry.json` |
| `node scripts/test-pwa-update.mjs` | 13/13 | `reports/Stage4.2_验证/_raw/pwa_update.json` |
| `node scripts/test-offline-recovery.mjs` | 5/5（实际 zip 解包后独立恢复） | `reports/Stage5_验证/_raw/offline_recovery.json` |
| `node scripts/test-root.mjs` | 68/68（根入口/多版本） | `reports/Stage3_验证/_raw/root/e2e_root.json` |
| `node scripts/release/package.mjs` | 53 文件站点 + 15 离线 v1 + 32 离线 v0；134 校验和 | `release/onepass-0.5.1-mxnfby3e/` |
| `node scripts/release/archive.mjs` | zip 1484.4 KiB；tar.gz 1418.6 KiB | 归档 SHA-256 见 §E |
| `node scripts/release/verify-package.mjs` | 3/3（134 条一致、offline-v1 独立挂载、SW scope） | `release/onepass-verify/` |
| 包级离线恢复（真实 zip） | 5/5，复现 GV-001 | `reports/Stage5_验证/_raw/offline_recovery.json` |
| 包站点 `/v1/` 生产冒烟 | 11/11 | `reports/Stage5_FinalClosure/_raw/prod_smoke_package.json` |
| 包内 v1 静态场景 | 15/15 | `reports/Stage5_FinalClosure/_raw/static_prod_package.json` |
| `final-gate.mjs` | **13/13 PASS**，绑定 `mxnfby3e` | `reports/Stage5_FinalClosure/gate-results.json` |

**Build ID**：`mxnfby3e`（v0 0.5.1，v1 1.0.0）；`dist/` 53 文件 1089.6 KiB；`dist/index.html` SHA-256 `31a1fc8c29796428a051d505a5c2b7cbc1139195dd8473323ca5ed38dddf0f05`；`site/build-meta.json` SHA-256 `d0c936488ef557ef8c5303a8447b525f61bdb254b172edda8f4d41132a01c5ae`。

**未验证项（不阻塞冻结，但不得对外宣称）**：

- Android/iOS 真机性能与休眠矩阵、Safari/Firefox 全量矩阵：UNVERIFIED。
- 真实读屏软件人工验收：未执行（仅有自动化可访问性检查）。
- 真实 KeePass 跨应用粘贴：PARTIAL（需人工按 `RECOVERY.md` 步骤验证）。
- 静态托管无法表达 `frame-ancestors`/`report-uri`；Meta CSP 已按 §14 限制声明。
- 完整 PWA/manifest 安装与应用商店分发不在 V1 范围。

## E. 发行物与发布

| 项目 | 值 |
|---|---|
| 源码基线与提交 | `e86e213`（发布前基线）+ 本文所在的发行提交（见 `git log -1`；发布后回填） |
| 协议状态 | `docs/PROTOCOL.md` FROZEN |
| 版本 | v0 = 0.5.1（历史，兼容保留）；v1 = 1.0.0 |
| Build ID | `mxnfby3e`（v1BuildId 同值） |
| 发行包目录 | `release/onepass-0.5.1-mxnfby3e/` |
| 完整站点 | `site/` 53 文件，1089.6 KiB（根入口 + `v0/` + `v1/` + `build-meta.json` 等） |
| 离线包 | `offline-v1/` 15 文件 714.5 KiB；`offline-v0/` 32 文件 345.7 KiB |
| 完整性清单 | `SHA256SUMS.txt`，134 条 |
| ZIP | `release/onepass-0.5.1-mxnfby3e.zip`，1484.4 KiB，SHA-256 `57d8aac226780800366826b640de6e950cad63a44d47dbdd70100e55a95cae10` |
| tar.gz | `release/onepass-0.5.1-mxnfby3e.tar.gz`，1418.6 KiB，SHA-256 `5f44f9ff6af0583b38f778be606840530a354eaba40a4264f3e20358be16ef54` |
| Tag | `v1.0.0`（打在本文与源码一致的发行提交上） |
| 发布分支 | `gh-pages`（内容 = `dist/` 根；`index.html` 在根，`v0/`、`v1/` 为子目录） |
| 回滚点 | master 发布前 `e86e213`（远程 master `31d6c43` 之后）；gh-pages 旧提交 `174382cc125d6df6f8dce316ee99f763dac5bb89` |
| 线上入口 | `https://e-cloud.github.io/1pass/`（根）；`https://e-cloud.github.io/1pass/v1/`；`https://e-cloud.github.io/1pass/v0/` |

**发布方式**：在独立的 `gh-pages` 工作树中，清空旧跟踪文件后复制 `dist/` 全部内容（含 `.nojekyll`），提交并推送 `gh-pages`；**不**强推、**不**改写历史、**不**推送其它分支。发布前已确认远端 master/gh-pages 状态与回滚点。

**线上验收**（发布后回填；见 §E.2）：

- 根入口：版本选择、v1/v0 链接、构建状态、缓存清理入口、无脚本错误。
- v1：启动无崩溃；manifest/图标/Worker/WASM 路径正确；显示 `onepass-modern-v1` 与 `v1.0.0`；PF-001 指纹 `F5C5-70C8-9E20`；GV-001 生产 UI→Worker 生成 `YFyzkdYua9m$Z6_p`；Exception 导入可独立恢复；`?e2e=1` 无测试钩子；Meta CSP 生效；无第三方请求。
- v0：入口可用、历史向量不受 v1 缓存影响。
- PWA：SW 注册与 scope 正确；跨版本更新；断网后重开可离线生成；配置不丢失；v0/v1 互不干扰。

### E.2 线上验收结果

**待用户推送后回填。** 本轮按用户要求只做本地提交，不推送 `master`/`gh-pages`/标签；线上只读验收需在用户完成推送后执行并补记于此（根入口、v1/v0、PWA scope、CSP、离线与 PF-001/GV-001 复核）。

## F. 恢复、安全与使用边界

### F.1 需要备份什么

- **全局 Profile**（设置 → 导出全局配置）：包含 salt、默认规则、协议标识；**不包含主密码**。这是跨设备/重装后复现默认配置的依据。
- **例外元数据**（设置 → 导出例外参数）：站点/账号/revision/规则/掩码；不包含主密码。
- **离线包**（`offline-v1.zip` 或 `release/.../offline-v1/`）：用于无法联网时独立打开 V1。
- **发行包 SHA-256**（`SHA256SUMS.txt` 与归档哈希）：校验完整性。
- **不要**把主密码写入任何备份文件；KeePass 只需保存“站点 + 账号 + 主密码 + revision/例外提示”，不必保存每个生成密码（生成是确定性的；保存生成密码仅用于核对）。

### F.2 恢复步骤（无全局配置时）

1. 打开离线包或线上 V1；若提示无全局配置，选择“导入全局配置”；没有备份时可用 Exception 恢复单站。
2. 导入 Exception JSON（含 `siteId`、`length`、`charset`、`requiredMask`、`revision` 等）；V1 会按自包含参数独立派生，不依赖当前 Profile/PSL。
3. 输入主密码并生成，核对是否为目标密码；必要时用 revision 递增/递减找回历史规则。
4. 若整机丢失：用 KeePass 中的主密码 + 站点/账号 + revision 重建 Profile（或导入备份），再生成。

### F.3 安全边界

- 派生在浏览器本地（Worker + WASM）完成；主密码不写入 localStorage/IndexedDB/网络；页面隐藏、刷新、参数变化、离开页面会清空或作废结果。
- 本工具**不验证**主密码正确性：错误主密码只会得到不同密码；请用已知站点核对。
- 静态托管无法设置 HTTP 安全响应头；本项目用 Meta CSP 表达可表达的部分，`frame-ancestors`/`report-uri` 等仍缺失。
- XSS/恶意扩展/被篡改的静态资源不在密码学可防御范围内；请校验发行包哈希并从可信来源打开。
- 剪贴板：复制后应立即粘贴到目标应用并清空剪贴板；真实跨应用粘贴需人工验证（PARTIAL）。
- 真机与跨浏览器矩阵未验证，不得宣称“全平台兼容”。

### F.4 回滚注意

- 正式指纹已开始使用后，回滚到 Draft 指纹构建会导致**显示指纹变化**（密码不变），并可能让按新指纹核对配置的用户困惑；不得静默回滚。
- 回滚代码用 `git revert`/新提交，不重写历史；回滚 gh-pages 用旧提交重新发布（记录原因与时间）。

## G. 七个问题的直接回答

1. **现在是否正式冻结？** 是。`docs/PROTOCOL.md` 状态为 FROZEN，协议标识 `onepass-modern-v1`；密码学参数、字符集、revision、采样、格式、域名规则与指纹输入均已冻结。
2. **Draft 指纹是否消除？** 是。运行时与校验使用正式标识；5 条指纹向量按正式标识重算并由独立 Python 实现复算通过；旧 Draft 值仅作为历史证据保留。
3. **原有密码向量是否保持一致？** 是。25 条密码向量（含 GV-001 `YFyzkdYua9m$Z6_p`）逐字节不变；向量文件 SHA-256 已固定并由 `verify-vectors.mjs` 断言。
4. **是否还有阻塞正式发行的问题？** 无已知未关闭 P0。非阻塞项：Android/iOS 真机、Safari/Firefox 矩阵、真实读屏、真实跨应用剪贴板、静态托管 CSP 头限制。
5. **发行包与独立恢复验证是否通过？** 是。134 条校验和一致；offline-v1 可独立挂载；真实 zip 解包后离线恢复 5/5；包站点 `/v1/` 生产冒烟 11/11；包内静态场景 15/15；门禁 13/13（绑定 `mxnfby3e`）。
6. **GitHub Pages 是否已发布并线上验收？** 见 §E.2（发布后回填；未完成前不得宣称已上线）。
7. **用户如何取得、验证、备份？** 从 GitHub Release/Tag `v1.0.0` 或 `release/onepass-0.5.1-mxnfby3e.zip` 取得；用 `SHA256SUMS.txt`/归档 SHA-256 校验；备份全局 Profile + 例外参数 + 主密码（存 KeePass）；离线包用于断网恢复；不要保存生成密码作为唯一凭据。

---

**结论**：OnePass Modern V1 的密码学协议已正式冻结，源码、规范、向量、门禁与发行包一一对应；发布与线上验收状态以 §E.2 为准。未验证项已明确标注，不得对外扩大宣称。
