"""生成 V03 黄金测试向量（DRAFT，未冻结）。

每条向量包含：规范化前后输入、masterPassword UTF-8 HEX、Profile Salt Base64url、
K HEX（仅测试）、Context HEX、首块 HEX、消费字节数/候选次数、已消费流 SHA-256、
最终密码。任何实现都必须逐字节复现；不一致即视为协议分歧。

运行：
    .venv\\Scripts\\python.exe reference\\gen_vectors.py
输出：
    reference/vectors/golden_vectors.json
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import onepass_ref as ref  # noqa: E402

SALT_SEQ = bytes(range(16))
SALT_ZERO = bytes(16)
SALT_FF = b"\xff" * 16
COMMON = ref.PRESETS["common72"]
ALNUM = ref.PRESETS["alphanumeric"]
DIGITS = ref.PRESETS["digits"]
ASCII94 = ref.PRESETS["ascii94"]

PARAMS_B = dict(m_kib=65536, t=3, p=1)
PARAMS_A = dict(m_kib=65536, t=3, p=4)
PARAMS_C = dict(m_kib=131072, t=3, p=1)
PARAMS_D = dict(m_kib=262144, t=2, p=1)
PARAMS_FAST = dict(m_kib=1024, t=1, p=1)

# (vectorId, 说明, 输入 dict, 参数 dict)
CASES = [
    ("GV-001", "默认路径：16 位 common72、mask=15、空 accountId、rev=0、候选参数 B",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-002", "异常路径：15 位字母数字、mask=7、多级域名、非空 account、rev=2",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.co.uk",
          account_id="example-user", revision=2, length=15, charset=ALNUM, required_mask=7), PARAMS_B),
    ("GV-003", "同站点不同账号（alice）必须与空账号不同",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="alice", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-004", "同站点不同账号（bob）",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="bob", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-005", "Revision=1 必须改变输出",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=1, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-006", "Revision=0xFFFFFFFF（U32 极值）",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0xFFFFFFFF, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-007", "长度 1、digits（N=10，limit=250）、mask=0",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=1, charset=DIGITS, required_mask=0), PARAMS_B),
    ("GV-008", "长度 128 上限、ascii94、mask=15",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=128, charset=ASCII94, required_mask=15), PARAMS_B),
    ("GV-009", "长度 4 = 必含类别数，common72、mask=15（可能出现整串重采样）",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=4, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-010", "mask=0、字母数字、长度 8",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=8, charset=ALNUM, required_mask=0), PARAMS_B),
    ("GV-011", "仅必含小写（mask=1）、字母数字、长度 6",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=6, charset=ALNUM, required_mask=1), PARAMS_B),
    ("GV-012", "仅必含符号（mask=8）、长度 20、common72",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=20, charset=COMMON, required_mask=8), PARAMS_B),
    ("GV-013", "组合字符 NFC 基准：master/site 正常形式",
     dict(master_password="test-café-master", profile_salt=SALT_SEQ, site_id="café.example",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-014", "组合字符 NFD 形式；必须与 GV-013 得到相同 K 与密码",
     dict(master_password="test-cafe\u0301-master", profile_salt=SALT_SEQ,
          site_id="cafe\u0301.example", account_id="", revision=0, length=16,
          charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-015", "不做 trim/大小写折叠：站点与账号含空格、斜杠、冒号",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ,
          site_id="  Example.COM  ", account_id="user name/with:sep", revision=0,
          length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-016", "CJK 站点 + emoji 主密码（星面字符按 2 个 UTF-16 码元）",
     dict(master_password="密码-测试-🔒", profile_salt=SALT_SEQ, site_id="例子.中国",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-017", "候选参数 A（p=4）同输入必须产生不同 K/密码",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_A),
    ("GV-018", "候选参数 C（128 MiB）",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_C),
    ("GV-019", "候选参数 D（256 MiB、t=2）",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_D),
    ("GV-020", "CI 快速回归参数（1024 KiB/t=1），不进入候选集",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_SEQ, site_id="example.com",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_FAST),
    ("GV-021", "全零 Profile Salt",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_ZERO, site_id="example.com",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-022", "全 FF Profile Salt",
     dict(master_password="test-only-master-🔒", profile_salt=SALT_FF, site_id="example.com",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-023", "主密码 NFC 后恰好 4096 UTF-8 字节（上限边界）",
     dict(master_password="a" * 4096, profile_salt=SALT_SEQ, site_id="边界.example",
          account_id="", revision=0, length=12, charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-024", "原始 4096 码元经 NFC 收缩为 4096 字节；顺序应为先码元限额再 NFC",
     dict(master_password="a" * 4090 + "e\u0301" * 3, profile_salt=SALT_SEQ,
          site_id="边界.example", account_id="", revision=0, length=12,
          charset=COMMON, required_mask=15), PARAMS_B),
    ("GV-025", "零宽连接符不被规范化移除；站点内含空格",
     dict(master_password="pass\u200dword", profile_salt=SALT_SEQ, site_id="exa mple.com",
          account_id="", revision=0, length=16, charset=COMMON, required_mask=15), PARAMS_B),
]

PROFILE_CASES = [
    ("PF-001", "默认 Profile", dict(protocol=ref.PROTOCOL_DRAFT_ID, salt=SALT_SEQ,
                                domain_rule="modern-domain-v1", length=16,
                                charset=COMMON, required_mask=15)),
    ("PF-002", "ascii94/128/mask15", dict(protocol=ref.PROTOCOL_DRAFT_ID, salt=SALT_SEQ,
                                       domain_rule="modern-domain-v1", length=128,
                                       charset=ASCII94, required_mask=15)),
    ("PF-003", "mask 7 与 mask 15 必须不同", dict(protocol=ref.PROTOCOL_DRAFT_ID, salt=SALT_SEQ,
                                            domain_rule="modern-domain-v1", length=16,
                                            charset=COMMON, required_mask=7)),
    ("PF-004", "域名规则名变化必须改变指纹", dict(protocol=ref.PROTOCOL_DRAFT_ID, salt=SALT_ZERO,
                                          domain_rule="modern-domain-v1-experimental", length=16,
                                          charset=COMMON, required_mask=15)),
    ("PF-005", "协议 ID 变化必须改变指纹", dict(protocol="onepass-modern-v1", salt=SALT_SEQ,
                                          domain_rule="modern-domain-v1", length=16,
                                          charset=COMMON, required_mask=15)),
]


def main() -> int:
    vectors = []
    for vid, desc, kwargs, params in CASES:
        d = ref.generate(**kwargs, **params)
        vectors.append({
            "vectorId": vid,
            "description": desc,
            "params": d.params,
            "rawInputs": {
                "masterPassword": kwargs["master_password"],
                "siteId": kwargs["site_id"],
                "accountId": kwargs["account_id"],
                "revision": kwargs["revision"],
                "length": kwargs["length"],
                "charset": kwargs["charset"],
                "requiredMask": kwargs["required_mask"],
                "profileSaltHex": kwargs["profile_salt"].hex(),
                "profileSaltBase64url": ref.b64url_encode(kwargs["profile_salt"]),
                "masterPasswordUtf8Hex": ref.normalize_text(
                    kwargs["master_password"], "m", ref.MAX_MASTER_RAW_UTF16_UNITS,
                    ref.MAX_MASTER_BYTES, False)[1].hex(),
            },
            "normalized": d.normalized,
            "masterPasswordUtf8Hex": d.master_password_utf8.hex(),
            "labelHex": d.label.hex(),
            "contextHex": d.context.hex(),
            "firstBlockHex": d.first_block.hex(),
            "streamConsumedBytes": d.bytes_consumed,
            "streamConsumedSha256": d.stream_digest,
            "attempts": d.attempts,
            "kHex": d.k.hex(),
            "kRecordedForTestOnly": True,
            "password": d.password,
        })
        print(f"{vid}: attempts={d.attempts} bytes={d.bytes_consumed} password={d.password}")

    # NFC/NFD 必须完全一致
    by_id = {v["vectorId"]: v for v in vectors}
    assert by_id["GV-013"]["kHex"] == by_id["GV-014"]["kHex"], "GV-013/014 K 不一致"
    assert by_id["GV-013"]["password"] == by_id["GV-014"]["password"], "GV-013/014 密码不一致"
    assert by_id["GV-024"]["normalized"]["masterPasswordNfc"] == "a" * 4090 + "é" * 3

    profiles = []
    for pid, desc, kwargs in PROFILE_CASES:
        pbytes = ref.profile_bytes(**kwargs)
        profiles.append({
            "vectorId": pid,
            "description": desc,
            "protocol": kwargs["protocol"],
            "saltHex": kwargs["salt"].hex(),
            "domainRule": kwargs["domain_rule"],
            "length": kwargs["length"],
            "charset": kwargs["charset"],
            "requiredMask": kwargs["required_mask"],
            "profileBytesHex": pbytes.hex(),
            "fingerprint": ref.profile_fingerprint(**kwargs),
        })
        print(f"{pid}: {profiles[-1]['fingerprint']}")

    out = {
        "schema": "onepass-modern-stage1/golden-vectors/v1",
        "status": "DRAFT-NOT-FROZEN",
        "warning": "K 字段仅为测试向量记录；真实运行不得持久化或记录 K。",
        "protocol": ref.PROTOCOL_DRAFT_ID,
        "generator": {
            "reference": "onepass-modern-stage1/reference/onepass_ref.py",
            "kdf": "argon2-cffi 25.1.0 (Argon2 官方 C 实现, version=0x13)",
            "encoding": "LP/U32 大端, UTF-8, NFC, 无填充 Base64url",
        },
        "constants": {
            "labelText": ref.LABEL.decode("utf-8"),
            "streamLbits": ref.L_BITS,
            "maxAttempts": ref.MAX_ATTEMPTS,
            "streamMaxBytes": ref.STREAM_MAX_BYTES,
            "lengthMin": ref.LENGTH_MIN,
            "lengthMax": ref.LENGTH_MAX,
            "masks": ref.MASKS,
            "maxMasterRawUtf16Units": ref.MAX_MASTER_RAW_UTF16_UNITS,
            "maxMasterBytes": ref.MAX_MASTER_BYTES,
            "maxIdRawUtf16Units": ref.MAX_ID_RAW_UTF16_UNITS,
            "maxIdBytes": ref.MAX_ID_BYTES,
        },
        "aggregate": {
            "vectorCount": len(vectors),
            "sha256OfCanonicalJson": hashlib.sha256(
                json.dumps(vectors, ensure_ascii=False, sort_keys=True,
                           separators=(",", ":")).encode("utf-8")).hexdigest(),
        },
        "vectors": vectors,
        "profileFingerprintVectors": profiles,
    }
    dst = HERE / "vectors" / "golden_vectors.json"
    dst.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\n聚合 SHA-256 = {out['aggregate']['sha256OfCanonicalJson']}")
    print(f"输出 {dst}（{dst.stat().st_size} 字节）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
