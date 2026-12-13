"""PF-001..PF-005 指纹参考值（Stage 3 §五 E 交叉核对）。

仅使用 Stage 1.1 参考实现 onepass_ref.py 的 profile_fingerprint；不生成任何密码。
运行：validation\\stage1\\.venv\\Scripts\\python.exe reports\\Stage3_验证\\_raw\\v1\\_pf_ref.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
REF_DIR = ROOT / "validation" / "stage1" / "reference"
sys.path.insert(0, str(REF_DIR))

import onepass_ref as ref  # noqa: E402

SALT_SEQ = bytes(range(16))
SALT_ZERO = bytes(16)
COMMON = ref.PRESETS["common72"]
ASCII94 = ref.PRESETS["ascii94"]

CASES = [
    ("PF-001", dict(protocol=ref.PROTOCOL_DRAFT_ID, salt=SALT_SEQ, domain_rule="modern-domain-v1",
                    length=16, charset=COMMON, required_mask=15)),
    ("PF-002", dict(protocol=ref.PROTOCOL_DRAFT_ID, salt=SALT_SEQ, domain_rule="modern-domain-v1",
                    length=128, charset=ASCII94, required_mask=15)),
    ("PF-003", dict(protocol=ref.PROTOCOL_DRAFT_ID, salt=SALT_SEQ, domain_rule="modern-domain-v1",
                    length=16, charset=COMMON, required_mask=7)),
    ("PF-004", dict(protocol=ref.PROTOCOL_DRAFT_ID, salt=SALT_ZERO,
                    domain_rule="modern-domain-v1-experimental", length=16, charset=COMMON, required_mask=15)),
    ("PF-005", dict(protocol="onepass-modern-v1", salt=SALT_SEQ, domain_rule="modern-domain-v1",
                    length=16, charset=COMMON, required_mask=15)),
]

print(json.dumps([{"id": vid, "fingerprint": ref.profile_fingerprint(**kwargs)} for vid, kwargs in CASES],
                 ensure_ascii=False, indent=2))
