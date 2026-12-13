"""生成 KDF 交叉验证输入：无 secret/AD 的 Argon2id 参数矩阵输出。

V01 需要先确认两个 WASM 库对 m/t/p 的语义理解一致，再比较性能。
本脚本只覆盖 Argon2id KDF 层（不涉及 HMAC/采样）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import onepass_ref as ref  # noqa: E402

CASES = [
    # name, password, salt, m_kib, t, p
    ("m64-t2-p1", b"stage1-kdf-probe", bytes(range(16)), 64, 2, 1),
    ("m1024-t1-p1", b"stage1-kdf-probe", bytes(range(16)), 1024, 1, 1),
    ("b-65536-t3-p1", b"stage1-kdf-probe", bytes(range(16)), 65536, 3, 1),
    ("a-65536-t3-p4", b"stage1-kdf-probe", bytes(range(16)), 65536, 3, 4),
    ("p2-65536-t2", b"stage1-kdf-probe", bytes(range(16)), 65536, 2, 2),
    ("salt-ff-65536-t3-p1", b"stage1-kdf-probe", b"\xff" * 16, 65536, 3, 1),
    ("pw-utf8", "测试-🔒-password".encode("utf-8"), bytes(range(16)), 65536, 3, 1),
    ("pw-32B", bytes([0x5A]) * 32, bytes([0x10]) * 16, 65536, 3, 1),
]


def main() -> int:
    out = []
    for name, password, salt, m_kib, t, p in CASES:
        k = ref.argon2id_raw(password, salt, m_kib, t, p, 32)
        out.append({
            "name": name,
            "passwordHex": password.hex(),
            "saltHex": salt.hex(),
            "m_kib": m_kib, "t": t, "p": p,
            "kHex": k.hex(),
        })
        print(f"{name}: {k.hex()}")
    dst = HERE / "vectors" / "kdf_cross.json"
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(json.dumps({
        "status": "DRAFT-NOT-FROZEN",
        "generator": "reference/onepass_ref.py argon2id_raw",
        "cases": out,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n输出 {dst}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
