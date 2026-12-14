# OnePass Modern V1 协议冻结候选（历史审计快照）

> **状态：已被 `docs/PROTOCOL.md` 取代（2026-12-14 正式 FROZEN）。**
>
> 本文件保留为冻结前的审计与决策记录，不再具有规范效力；与 `docs/PROTOCOL.md` 冲突时以 `PROTOCOL.md` 为准。
>
> 冻结当日的关键变化：运行时指纹协议标识由研发期 `onepass-modern-v1-draft` 统一为正式 `onepass-modern-v1`；PF-001 由 `11DA-DEFB-BDA1` 变为 `F5C5-70C8-9E20`；25 条密码黄金向量不变。

## 1. 冻结结论

| 项 | 冻结值 / 状态 |
|---|---|
| 协议标识 | `onepass-modern-v1` |
| 状态 | `FROZEN`（2026-12-14，用户授权） |
| KDF | Argon2id v1.3；65536 KiB / t=3 / p=1 / 32 B |
| 密码流 | HMAC-SHA256 Counter Mode；Label `onepass-modern-v1/password-stream`；`L_bits=8388608` |
| Revision | uint32（0–4294967295） |
| 密码长度 | 1–128 |
| 字符集 | 2–94 个互异、可打印、非空格 ASCII，有序 |
| Required Mask | 0–15（bit0 小写 / bit1 大写 / bit2 数字 / bit3 其他） |
| 采样预算 | 4096 次尝试 / 1 MiB 字节 |
| 域名规则 | `modern-domain-v1`；`tldts@7.6.7`；PSL 快照 2026-05-24；`allowPrivateDomains=true` |
| 指纹 | SHA-256（非 HKDF），域分离 `onepass-profile-fingerprint-v1`；PF-001 `F5C5-70C8-9E20` |
| Profile Schema | `onepass.v1.global`（≤16 KiB）；旧 `onepass.v1.export` 兼容导入 |
| Exception | 9 键自包含（≤8 KiB，可选 `kdf`）；Site ID 已为最终值 |

完整字节级定义、Context、拒绝采样、错误语义、格式示例、向量与恢复步骤见 `docs/PROTOCOL.md`。

## 2. 冻结前关闭的缺口

| 缺口 | 处理 | 证据 |
|---|---|---|
| HKDF / HMAC Counter Mode 描述混乱 | 统一为 HMAC-SHA256 Counter Mode（NIST SP 800-108r1 构造） | `docs/PROTOCOL.md` §7 |
| KDF 候选 A/B 混淆 | 冻结为候选 B（64 MiB/t=3/p=1/32B） | §6 |
| GV-001 主密码漏 emoji | 修正为 `test-only-master-🔒`，密码期望不变 | 向量 GV-001 |
| 拒绝采样阈值缺少乘数 | 统一为 `limit = floor(256/n)*n` | §8 |
| 指纹算法误写为 HKDF | 改为 SHA-256 + ProfileBytes，并补齐字段顺序 | §11 |
| 密码长度 128/1024 混淆 | 冻结 1–128；文档同步 | §3 |
| 旧 Draft 指纹与正式指纹混淆 | 运行时统一 `onepass-modern-v1`；Draft 值仅留历史证据 | §11.2 |
| 自动备份/单份与多份历史冲突 | 产品规范采用“完整派生内容去重、多份保留、不自动淘汰” | `docs/Stage5_最终纠偏与发行准备总结.md` S5-02 |
| 已知测试失败被描述为全部通过 | 更正为 84/85，并在 Final Closure 修复后 104/104 | `docs/Stage5_FinalClosure_总结.md` |
| 当前候选与历史构建证据混用 | 发行门禁绑定 Build ID；旧候选 mxn8f2di 仅作历史 | `release/GATE_RESULTS.json` |

## 3. 历史决策记录

- FCL-04 曾决定“指纹域分离常量保持 `onepass-modern-v1-draft` 以兼容历史恢复”；2026-12-14 冻结任务撤销该决定：V1 尚未发布，不存在需要保护的真实预发布恢复材料，正式运行时统一为 `onepass-modern-v1`，且不引入双指纹兼容或长期迁移框架。
- 2026-12-14 复核确认：旧 Draft 指纹只影响 Profile 展示/导入校验，不参与密码派生；实际密码黄金向量零变化。
- 冻结前审计（Stage 5 Final Closure）：E2E 104/104、门禁 13/13、包完整性 128/128 一致、独立离线恢复 5/5；详见 `docs/Stage5_FinalClosure_总结.md`。

## 4. 证据索引

| 证据 | 位置 |
|---|---|
| 正式协议 | `docs/PROTOCOL.md` |
| 黄金向量（FROZEN） | `validation/stage1/reference/vectors/golden_vectors.json` |
| 独立参考实现 | `validation/stage1/reference/onepass_ref.py`、`verify_golden_frozen.py` |
| 指纹检查 | `v1/scripts/check-fingerprints.mjs` |
| 冻结前总结 | `docs/Stage5_FinalClosure_总结.md` |
| 冻结/发行总结 | `OnePass_V1_正式冻结与发行总结.md`（根目录，最终交付） |
