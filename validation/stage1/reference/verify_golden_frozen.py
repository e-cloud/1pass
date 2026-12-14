"""FROZEN 黄金向量的独立参考实现复核（Python，不依赖 Node/浏览器）。

覆盖：
- 25 条密码向量：密码、Context、首块、流摘要、attempts/字节消费逐项比对；
- 5 条 Profile 指纹向量：ProfileBytes 十六进制与展示指纹比对；
- 正式状态断言：status=FROZEN、protocol=onepass-modern-v1、PF-001=F5C5-70C8-9E20。

用法（仓库根）：
  .venv\\Scripts\\python.exe validation\\stage1\\reference\\verify_golden_frozen.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import onepass_ref as ref  # noqa: E402

VECTORS = HERE / "vectors" / "golden_vectors.json"


def main() -> int:
    doc = json.loads(VECTORS.read_text(encoding="utf-8"))
    failures: list[str] = []

    def check(name: str, got: object, want: object) -> None:
        if got != want:
            failures.append(f"{name}: got={got!r} want={want!r}")

    check("status", doc.get("status"), "FROZEN")
    check("protocol", doc.get("protocol"), "onepass-modern-v1")

    password_checked = 0
    for vector in doc["vectors"]:
        params = vector["params"]
        inputs = vector["rawInputs"]
        result = ref.generate(
            inputs["masterPassword"],
            bytes.fromhex(inputs["profileSaltHex"]),
            inputs["siteId"],
            inputs["accountId"],
            inputs["revision"],
            inputs["length"],
            inputs["charset"],
            inputs["requiredMask"],
            params["m_kib"],
            params["t"],
            params["p"],
        )
        vid = vector["vectorId"]
        check(f"{vid}.password", result.password, vector["password"])
        check(f"{vid}.contextHex", result.context.hex(), vector["contextHex"])
        check(f"{vid}.firstBlockHex", result.first_block.hex(), vector["firstBlockHex"])
        check(f"{vid}.streamConsumedSha256", result.stream_digest, vector["streamConsumedSha256"])
        check(f"{vid}.attempts", result.attempts, vector["attempts"])
        check(f"{vid}.bytesConsumed", result.bytes_consumed, vector["streamConsumedBytes"])
        password_checked += 1

    fingerprint_checked = 0
    for vector in doc["profileFingerprintVectors"]:
        salt = bytes.fromhex(vector["saltHex"])
        raw = ref.profile_bytes(
            vector["protocol"],
            salt,
            vector["domainRule"],
            vector["length"],
            vector["charset"],
            vector["requiredMask"],
        )
        fp = ref.profile_fingerprint(
            vector["protocol"],
            salt,
            vector["domainRule"],
            vector["length"],
            vector["charset"],
            vector["requiredMask"],
        )
        vid = vector["vectorId"]
        check(f"{vid}.protocol", vector["protocol"], ref.PROTOCOL_ID) if vid != "PF-005" else None
        check(f"{vid}.profileBytesHex", raw.hex(), vector["profileBytesHex"])
        check(f"{vid}.fingerprint", fp, vector["fingerprint"])
        fingerprint_checked += 1

    pf001 = next((v for v in doc["profileFingerprintVectors"] if v["vectorId"] == "PF-001"), None)
    check("PF-001.fingerprint.frozen", pf001 and pf001["fingerprint"], "F5C5-70C8-9E20")

    summary = {
        "status": doc.get("status"),
        "protocol": doc.get("protocol"),
        "passwordVectors": password_checked,
        "fingerprintVectors": fingerprint_checked,
        "failures": failures,
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
