"""Stage 4.2 定向向量：用 Stage 1.1 的独立 Python 参考实现计算，供浏览器 E2E 对照。"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "validation" / "stage1" / "reference"))
import onepass_ref as ref  # noqa: E402

GOLDEN_SALT = bytes(range(16))
OTHER_SALT = bytes(range(1, 17))
GOLDEN_CHARSET = ref.PRESETS["common72"]
ORDERED_CHARSET = "ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkjihgfedcba0123456789!@#$%^&*_-"


def derive(**kwargs):
    result = ref.generate(master_password="test-only-master-🔒", profile_salt=GOLDEN_SALT, **kwargs)
    return {
        "password": result.password,
        "attempts": result.attempts,
        "bytesConsumed": result.bytes_consumed,
    }


vectors = {
    "maxRevision": derive(site_id="example.com", revision=0xFFFFFFFF),
    "accountId": derive(site_id="example.com", account_id="alice@example.com"),
    "orderedCharset": derive(site_id="example.com", charset=ORDERED_CHARSET),
    "revision3": derive(site_id="example.com", revision=3),
}
exception = ref.generate(
    master_password="test-only-master-🔒",
    profile_salt=OTHER_SALT,
    site_id="other.example",
    revision=0,
)
vectors["exceptionSalt"] = {"password": exception.password}

out = ROOT / "reports" / "Stage4.2_验证" / "_raw" / "vectors.json"
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(vectors, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(vectors, ensure_ascii=False, indent=2))
