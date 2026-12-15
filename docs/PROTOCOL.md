# OnePass Modern V1 正式协议（PROTOCOL）

**状态：FROZEN（正式冻结）**

| 项 | 值 |
|---|---|
| 协议标识 | `onepass-modern-v1` |
| 协议状态 | `FROZEN` |
| 冻结日期 | 2026-12-14 |
| 冻结授权 | 用户于 2026-12-14 明确授权（正式冻结；发布执行与线上验收见 `docs/RELEASE.md`） |
| 软件版本 | v1 `1.0.0`；v0 历史版本 `0.5.1` |
| 本文件权威性 | 本文件是 OnePass Modern V1 密码学与恢复格式的**唯一权威规范**；其他文档与其冲突时以本文件为准 |
| 历史草案 | 研发期字节级草案（原 `validation/stage1/PROTOCOL_DRAFT.md`）已归档于 git 历史提交 `e86e213`，不再具有规范效力 |

本文件冻结的是**行为契约**：给定相同输入（主密码、Profile Salt、站点/账号/规则、Revision、Length、Charset、RequiredMask），任何正确实现都必须产出相同密码、相同错误语义与相同 Profile 指纹。

---

## 1. 协议标识与版本

- 外部协议标识：`onepass-modern-v1`。
- 密码流 Label：`onepass-modern-v1/password-stream`。
- 指纹域分离 Label：`onepass-profile-fingerprint-v1`。
- 指纹输入中的协议标识：`onepass-modern-v1`。
- 域名规则：`modern-domain-v1`。

任何改变密码输出、错误契约、指纹输出或恢复格式的修改都属于**协议变更**，必须使用新协议标识并重新走向量变更流程（§15）。禁止在同一标识下静默改变派生行为。

---

## 2. 编码原语（规范字节层）

所有多字节整数均为**大端**；长度前缀表示**字节数**，不是字符数。

| 原语 | 定义 |
|---|---|
| `BYTE(x)` | 单字节 |
| `U32(x)` | 4 字节无符号大端 |
| `LP(b)` | `U32(len(b)) || b`，`len` 为字节数 |
| `UTF8(s)` | UTF-8 编码（输入已完成 NFC） |
| `B64U(b)` | 无填充 Base64url，规范编码；解码后重新编码必须一致 |

参考值：`U32(1)=00000001`；`LP("")=00000000`；`LP("example.com")=0000000b6578616d706c652e636f6d`；`B64U(16B盐)=AAECAwQFBgcICQoLDA0ODw`。

LP 的长度字段必须与内容字节数严格一致；实现应重算并比较。Argon2 内部的 RFC 9106 小端编码属于算法原语内部，不属于本协议层。

---

## 3. 输入规范化与限额

顺序固定，任何一步失败立即拒绝，且全部在 KDF 执行前完成（不启动 Worker/KDF）。

1. 类型必须为字符串，否则 `INVALID_INPUT`。
2. `masterPassword`、`siteId`、`charset` 不允许空；`accountId` 允许空串。
3. 原始码元限额：`masterPassword` ≤ 16384 UTF-16 码元；`siteId`/`accountId` 各 ≤ 4096。
4. 拒绝孤立 UTF-16 代理项（不静默替换）。
5. NFC：参与派生的值统一为 `normalize("NFC")` 结果。
6. UTF-8 字节限额（NFC 后）：`masterPassword` ≤ 4096 B；`siteId`/`accountId` 各 ≤ 1024 B。
7. `revision` 为 uint32（0–4294967295）；`length` ∈ [1,128]；`requiredMask` ∈ [0,15]；`charset` 见 §4。

域名字符串的 ASCII 首尾空白裁剪属于域名规则层（§10），协议层把 `siteId` 当作普通文本 ID。

---

## 4. 字符集与 Required Mask

- `charset` 长度 2–94，字符互异，每个字符必须落在 ASCII `0x21–0x7E`（可打印、非空格）。
- 字符集是**完整有序字符串**；不排序、不去重、不隐式映射；参与派生的是其 UTF-8 字节序列，顺序影响输出。
- `requiredMask` 位定义（**冻结**）：

| 位 | 类别 |
|---|---|
| bit 0 | 小写 `a–z` |
| bit 1 | 大写 `A–Z` |
| bit 2 | 数字 `0–9` |
| bit 3 | 其他可打印 ASCII |

- `length >= popcount(requiredMask)`；字符集必须覆盖掩码要求的每个类别，否则 `INVALID_POLICY`。
- 执行期每次候选后重新核对掩码命中；不满足则拒绝整个候选（§8），不得插入、替换、排序或重排字符。
- 默认规则 16 位、common72、`requiredMask=15` 只是新建 Profile 的初始预设，不是协议常量。

---

## 5. 上下文（Context）

```text
Site      = LP(UTF8(NFC(siteId)))
Account   = LP(UTF8(NFC(accountId)))
Revision  = U32(revision)
Length    = U32(length)
Charset   = LP(UTF8(charset))
Mask      = BYTE(requiredMask)
Context   = Site || Account || Revision || Length || Charset || Mask
```

字段顺序固定；新增/删除/重排字段即协议变更。变长字段之间无分隔符，靠 LP 消除歧义。

GV-001 的 Context 十六进制（分行仅为阅读）：

```text
0000000b6578616d706c652e636f6d
00000000
00000000
00000010
000000484142434445464748494a4b4c4d4e4f505152535455565758595a
6162636465666768696a6b6c6d6e6f707172737475767778797a303132
3334353637383921402324255e262a5f2d
0f
```

---

## 6. KDF（Argon2id）

| 参数 | 冻结值 |
|---|---|
| 算法 | Argon2id v1.3（RFC 9106） |
| 内存 `m_kib` | 65536 KiB（64 MiB） |
| 迭代 `t` | 3 |
| 并行 `p` | 1 |
| 输出长度 | 32 字节 |
| 盐 | Profile Salt，16 字节，B64U 解码后的原始字节 |

- 密码输入：`UTF8(NFC(masterPassword))` 原始字节；不再附加站点、长度、标签等任何内容。
- 生产引擎：`argon2id@1.0.1`（SIMD 与非 SIMD 两条等价执行路径）；一次性 Dedicated Worker；不缓存 Master Key；不开放用户自定义 KDF 参数。
- `hash-wasm` 仅用于测试对照，不进入生产包。
- 未来依赖安全维护允许在严格验证输出一致性的前提下进行；不得在同一协议标识下静默改变派生行为。

---

## 7. 密码流（HMAC-SHA256 Counter Mode）

```text
K_i = HMAC-SHA256(K, U32BE(i) || Label || 0x00 || Context || U32BE(L_bits))
K   = 32 字节 Argon2id 输出（原始字节）
i   = 1, 2, 3, ...
Label  = UTF8("onepass-modern-v1/password-stream")   # 33 字节
L_bits = U32BE(8388608)                              # 8 Mibit = 1 MiB
```

- 每个 `K_i` 为 32 字节；密钥流为 `K_1 || K_2 || ...` 的前缀，按需生成。
- 计数器从 1 开始，无 0 号块；不重复使用；`0x00` 是 Label 与 Context 之间的单字节分隔符。
- `L_bits` 单位为 bit。

---

## 8. 拒绝采样与预算

设 `attempts = 0`，`candidate = ""`，`S` 为密钥流前缀（字节流）。

```text
n     = charset.length
limit = floor(256 / n) * n

if raw >= limit: reject byte（继续消费 S）
else: index = raw % n；candidate += charset[index]
```

1. `attempts >= 4096` → `POLICY_EXHAUSTED(reason="attempt_limit")`。
2. `S` 已产出 `>= 1048576` 字节 → `POLICY_EXHAUSTED(reason="byte_limit")`。
3. 完整候选长度达到 `length` 后检查 Required Mask；不满足 → 拒绝整个候选，`attempts += 1`，清空候选，继续消费同一字节流（不重置、不回卷）。
4. 满足则返回候选。

4096 尝试与 1 MiB 字节预算是**协议常量**，不是 UI 建议；预算耗尽即失败，不降级为偏置采样，不静默截断。

---

## 9. 错误语义

错误对象：`{ code, message, field?, reason?, detail? }`。

| code | 触发 | 契约字段 |
|---|---|---|
| `INVALID_INPUT` | 类型/空值/码元/字节限额/代理项/`revision` 越界/`length` 越界/KDF 参数越界 | `code` + `field` |
| `INVALID_POLICY` | 字符集长度/内容/重复、mask 越界、长度小于类别数、字符集缺类别 | `code` + `field`，reason 可选 |
| `POLICY_EXHAUSTED` | 4096 次尝试或 1 MiB 预算耗尽 | `code` + `reason` + `attempts`/`bytesConsumed` |
| `KDF_FAILED` | KDF 异常或输出非 32 字节 | `code` + `detail` |

- `code` 与 `field`/`reason` 属于测试契约；`message` 文案不是程序分支依据。
- 校验顺序固定，同一输入总是同一错误；全部在 KDF 之前完成。
- 错误向量 28 条（`validation/stage1/reference/vectors/error_vectors.json`）。

---

## 10. 域名规则 `modern-domain-v1`

执行顺序（JS 生产实现 `v1/src/crypto/domain.mjs`，与 `validation/stage1/wasm-poc/shared/domain.mjs` 一致）：

1. 类型校验；原始长度上限 16384 UTF-16 码元。
2. 仅裁剪首尾 ASCII 空白（空格、TAB、LF、FF、CR）；内部空白拒绝。
3. 形如 `<scheme>://` 时按 WHATWG URL 解析：仅接受 `http`/`https`，拒绝用户凭据，拒绝无主机。
4. 裸主机名：拒绝空白、`/ ? # @ \ %`、未配对方括号、非方括号内冒号。
5. 允许单个末尾根标签点并移除；多个末尾点、空标签、单标签超 63 字节拒绝。
6. 借 WHATWG URL 完成 ASCII 小写与 UTS46 → Punycode；取 `URL.hostname`。
7. IPv6 保留方括号；IPv4 采用 WHATWG 规范化后的 4 段十进制；两者 `needsConfirmation=true`（`confirmReason="ip-address"`）。
8. `localhost` 直接作为 Site ID。
9. 其余交给 `tldts@7.6.7`（`allowPrivateDomains=true`）：仅当 `isIcann` 或 `isPrivate` 命中时取 eTLD+1。
10. 公共后缀本身、未知后缀、内网域名回退完整规范 Hostname，并 `needsConfirmation=true`（`confirmReason="unknown-or-private-suffix"`）。

冻结事实：

- PSL 快照：数据内日期 `2026-05-24`，`allowPrivateDomains=true`；随发行包冻结，不随普通应用更新自动变化。
- 已保存 Exception 中的 Site ID 永不重新解析；规则变化只影响“建议值”。
- 已登记参考实现差异：非规范 IPv4（`1.2.3`→`1.2.0.3`、`192.168.1.010`→`192.168.1.8`）JS 接受并强制确认，Python 参考实现拒绝；PSL 快照日期不同；私有后缀标记字段表达不同。以上不改变生产行为。
- 55 组域名用例（53 项一致 + 2 项已登记差异）继续保留（`validation/stage1/reference/vectors/v05_domain.json`；PSL 升级分析原始报告已归档于 git 历史提交 `e86e213`）。

---

## 11. Profile 格式与指纹（正式）

Profile 是公开配置（不含主密码/密钥/密码），UTF-8 JSON，严格白名单校验；上限 16 KiB。导出 Schema `onepass.v1.global`；旧 `onepass.v1.export` 仍可导入，网站级字段明确丢弃并在 `droppedSiteFields` 列出并保留原始备份。

```json
{
  "schema": "onepass.v1.global",
  "exportedAt": "2026-12-14T00:00:00.000Z",
  "app": { "protocol": "onepass-modern-v1", "domainRule": "modern-domain-v1", "version": "1.0.0" },
  "kdf": { "m_kib": 65536, "t": 3, "p": 1, "hash_len": 32 },
  "profile": {
    "name": "默认配置",
    "protocol": "onepass-modern-v1",
    "saltB64": "AAECAwQFBgcICQoLDA0ODw",
    "domainRule": "modern-domain-v1",
    "defaults": { "length": 16, "charset": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-", "requiredMask": 15 },
    "fingerprint": "F5C5-70C8-9E20"
  }
}
```

### 11.1 指纹算法（冻结）

```text
ProfileBytes =
    LP(UTF8("onepass-profile-fingerprint-v1"))
 || LP(UTF8("onepass-modern-v1"))
 || LP(rawProfileSalt)
 || LP(UTF8(domainRule))
 || U32BE(defaults.length)
 || LP(UTF8(defaults.charset))
 || BYTE(defaults.requiredMask)

Fingerprint = UPPERCASE(HEX(SHA-256(ProfileBytes)))[0:12]
显示格式    = XXXX-XXXX-XXXX
```

- 算法是 **SHA-256**，不是 HKDF；Salt 使用原始 16 字节。
- 指纹不参与密码派生，仅用于人工核对配置；不是数字签名、真实性认证或主密码验证器。
- 不影响指纹的字段：`name`、`exportedAt`、`app.version`、UI 偏好、临时参数、Exception 的 `appVersion`。
- 正式运行时的指纹协议标识为 `onepass-modern-v1`；旧研发阶段 `onepass-modern-v1-draft` 仅保留在历史研究报告中，不再参与正式指纹。

### 11.2 正式指纹向量

| 向量 | 场景 | 期望指纹 |
|---|---|---|
| PF-001 | 默认 Profile | `F5C5-70C8-9E20` |
| PF-002 | ascii94 / 128 / mask15 | `AED7-F2B6-5D7D` |
| PF-003 | mask 7 与 mask 15 必须不同 | `3B47-B04D-4BDA` |
| PF-004 | 域名规则名变化必须改变指纹 | `8930-40B6-30F2` |
| PF-005 | 协议 ID 变化必须改变指纹（experimental） | `1391-8D20-D167` |

历史 Draft 指纹（PF-001 `11DA-DEFB-BDA1` 等）已归档于 git 历史提交 `e86e213`，仅作研发证据，不是正式验收标准。

---

## 12. Exception 格式（自包含）

Exception JSON 上限 8 KiB；导出为 9 键（含 `appVersion`，不含 `kdf`）；校验侧接受可选 `kdf`（缺省按冻结常量 65536/3/1/32B 验证）。

```json
{
  "protocol": "onepass-modern-v1",
  "profileSalt": "AAECAwQFBgcICQoLDA0ODw",
  "siteId": "example.com",
  "accountId": "",
  "revision": 0,
  "length": 16,
  "charset": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
  "requiredMask": 15,
  "appVersion": "1.0.0"
}
```

- Exception 必须完全自包含：仅凭 Exception + 主密码 + 对应协议实现即可恢复密码。
- 不得依赖当前全局 Profile、当前 PSL、隐藏默认参数或站点历史。
- 导入只替换临时表单，显式展示与当前 Profile 的 Salt/规则差异；Salt 不同必须确认。
- 重复键按 `JSON.parse` 取后值；未知键拒绝；解析后孤立代理项拒绝。

---

## 13. 黄金向量与完整性

| 资产 | 内容 | 数量 | 状态 / SHA-256 |
|---|---|---|---|
| `validation/stage1/reference/vectors/golden_vectors.json` | 密码/context/首块/记录用 K/流哈希 + Profile 指纹 | 25 + 5 | `FROZEN`；文件 SHA-256（LF 规范化字节）`f299af8dfb450ab49c0b4b3f5a576e1c5feadc4d8bc612d39f40704c22911a78`；聚合 `2ff9d13ed25674cd0a2331c36db1212df94cc9a0646c8f72a0892590cc346f53` |
| `validation/stage1/reference/vectors/error_vectors.json` | 错误映射 | 28 | SHA-256（LF 规范化字节）`16051e5261ae5d3ca94c2c89c7c2fe80703de3ef84c16eca6740247a29ce51f1` |
| `validation/stage1/reference/vectors/kdf_cross.json` | 跨实现 KDF 输入/输出 | 8 | SHA-256（LF 规范化字节）`a67414dbb9112ab2a659ba8ecfb1d40ee37f38ec5e2d239b2657a7c93e105a52` |
| `validation/stage1/reference/vectors/v05_domain.json` | 域名建议（含差异标记） | 55 | SHA-256 `d4463732d1cf8d150e05b51014dab54491d6478e87fffad48ed14ce1275bece3` |

**密码输出黄金向量保持不变**：本次冻结只更新 Profile 指纹协议常量与指纹期望，25 条 GV 的期望密码/中间量逐字节不变（GV-001 仍为 `YFyzkdYua9m$Z6_p`）。聚合哈希对密码向量保持 `2ff9d1…` 可视为独立证据。

GV-001：

```text
Master Password: test-only-master-🔒
Profile Salt:    AAECAwQFBgcICQoLDA0ODw
Site ID:         example.com
Account ID:      ""（空串）
Revision:        0
Length:          16
Charset:         ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-
Required Mask:   15
Expected:        YFyzkdYua9m$Z6_p
```

---

## 14. 独立恢复示例

仅使用 §12 的 Exception（虚构数据）、主密码 `test-only-master-🔒` 与独立参考实现：

```text
salt   = B64U_DECODE("AAECAwQFBgcICQoLDA0ODw")   # 16 字节
K      = Argon2id(NFC("test-only-master-🔒"), salt, m=65536, t=3, p=1, outlen=32)
Context= 见 §5（siteId="example.com", accountId="", revision=0, length=16, common72, mask=15）
stream = HMAC-SHA256-Counter(K, Label, Context, L_bits=8388608)
密码   = 拒绝采样(stream, common72, length=16, mask=15) = YFyzkdYua9m$Z6_p
```

独立复现脚本：`validation/stage1/reference/verify_golden_frozen.py`（Python，venv + argon2-cffi）与 `v1/scripts/verify-vectors.mjs`（Node，WASM）。

---

## 15. 冻结状态、维护与协议变更

### 15.1 冻结范围

1. **密码学输出契约**：规范化、Context、KDF、Counter Mode、采样、预算、编码、错误语义。
2. **域名派生与恢复格式契约**：`modern-domain-v1` + PSL 快照、Profile/Exception Schema、指纹算法。

### 15.2 不属于密码学冻结

产品交互与视觉、备份与历史保留策略、构建/发布流程、托管方式、缓存清理范围、UI 文案，属于产品与发行规范，可在不改变密码输出的前提下调优。

### 15.3 冻结后规则

- 不随普通软件更新静默更新 PSL；允许定期人工审查，但审查不等于自动更新。
- 已保存 Exception 的 Site ID 不重新解析。
- 依赖安全维护可在严格验证“输出逐字节一致”的前提下进行。
- 任何改变输出/错误/指纹/恢复语义的修改必须定义新协议标识、更新向量、记录兼容方案，并重新授权冻结。
- 历史证据不得篡改；旧 Draft 指纹向量只作历史证据保留。

### 15.4 已知限制

- 协议正确性证据来自实现一致性、向量与 KAT，不等同于第三方密码学安全审计。
- Meta CSP 不能替代完整 HTTP CSP（`frame-ancestors` 等无法由 Meta 提供）；GitHub Pages 上 v0/v1 同源部署不构成强安全隔离。
- 无法防御恶意浏览器扩展、受攻陷操作系统或恶意第一方代码；JavaScript 无法可靠擦除物理内存，页面清除不能同步清除系统剪贴板。
- SHA-256 校验值只证明完整性，不自动证明发行来源真实性。
- Android/iOS 真机性能矩阵、真实读屏认证、完整跨应用剪贴板自动化：仍为未验证（UNVERIFIED/PARTIAL），不阻塞协议冻结。

---

## 16. 证据索引

| 证据 | 位置 |
|---|---|
| 字节级阶段草案（历史） | 归档于 git 历史提交 `e86e213`（原 `validation/stage1/PROTOCOL_DRAFT.md`） |
| 正式向量 | `validation/stage1/reference/vectors/golden_vectors.json` |
| 独立 Python 参考实现 | `validation/stage1/reference/onepass_ref.py`；`verify_golden_frozen.py` |
| 生成器 | `validation/stage1/reference/gen_vectors.py` |
| 浏览器/Node 验证 | `v1/scripts/verify-vectors.mjs`；`validation/stage1/wasm-poc/scripts/*` |
| 指纹 | `v1/scripts/check-fingerprints.mjs` |
| 域名规则用例 | `validation/stage1/reference/vectors/v05_domain.json`；PSL 升级分析原始报告归档于 git 历史提交 `e86e213` |
| 冻结前审计快照（历史） | 归档于 git 历史提交 `e86e213`（原 `docs/PROTOCOL_FREEZE_CANDIDATE.md`） |
