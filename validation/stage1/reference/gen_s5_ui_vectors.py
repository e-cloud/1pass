"""S5-15：生产 UI → Worker 参数映射所需的独立参考向量。

所有期望密码均由 Stage 1.1 的独立 Python 参考实现计算，不从浏览器结果反填。
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

import onepass_ref as ref  # noqa: E402

MASTER = "test-only-master-🔒"
SALT = "AAECAwQFBgcICQoLDA0ODw"
SALT_BYTES = ref.b64url_decode_strict(SALT)
CHARSET = ref.PRESETS["common72"]
INTERLEAVED = "aA1!bB2@cC3#dD4$eE5%fF6^gG7&hH8*iI9(jJ0)kK-_"
OTHER_SALT_B64 = "AQIDBAUGBwgJCgsMDQ4PEA"
DIGITS = ref.PRESETS["digits"]


def make(case_id, *, site="example.com", account="", master=MASTER, revision=0,
         length=16, charset=CHARSET, mask=15, salt=SALT_BYTES):
    d = ref.generate(
        master, salt, site, account,
        revision=revision, length=length, charset=charset, required_mask=mask,
    )
    return {
        "id": case_id,
        "input": {
            "masterPassword": master,
            "profileSaltB64": ref.b64url_encode(salt),
            "siteId": site,
            "accountId": account,
            "revision": revision,
            "length": length,
            "charset": charset,
            "requiredMask": mask,
            "kdf": {"m_kib": 65536, "t": 3, "p": 1, "hashLen": 32},
        },
        "password": d.password,
        "attempts": d.attempts,
        "bytesConsumed": d.bytes_consumed,
    }


CASES = [
    make("S5-LEN11", length=11),
    make("S5-UNICODE", account="用户@例子", master="测试主密码-🔐"),
    make("S5-INTERLEAVED", charset=INTERLEAVED, length=20),
    make("S5-MASK-ONLY", charset=INTERLEAVED, length=20, mask=1),
    make("S5-EXCEPTION-DIGITS", site="other.example", length=12, charset=DIGITS, mask=4,
         salt=ref.b64url_decode_strict(OTHER_SALT_B64)),
    make("S5-REV-7-UNICODE", account="用户@例子", master="测试主密码-🔐", revision=7),
]

out = Path(__file__).resolve().parent / "vectors" / "s5_ui_vectors.json"
out.write_text(
    json.dumps(
        {
            "schema": "onepass-s5-ui-vectors",
            "generatedBy": "validation/stage1/reference/gen_s5_ui_vectors.py",
            "kdf": "matrix-B 65536/3/1/32",
            "protocol": "onepass-modern-v1-draft",
            "cases": CASES,
        },
        ensure_ascii=False,
        indent=2,
    ),
    encoding="utf-8",
)

for case in CASES:
    print(f"{case['id']}\t{case['password']}\tattempts={case['attempts']}\tbytes={case['bytesConsumed']}")
print(f"输出 {out}")
