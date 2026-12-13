"""标准向量锚定：证明 Python 参考实现的底层密码学组件与公开标准一致。

覆盖：
1. RFC 9106 §5.1/§5.2/§5.3 Argon2d/Argon2i/Argon2id 官方向量（含 secret 与 associated data）
2. RFC 4231 §4.2–4.5 HMAC-SHA256 官方向量
3. FIPS 180-2 / NIST SHA-256 基本向量

输出：reports/_raw/kat_result.json（含每条向量的输入、期望值、实际值、结论）。
任何不一致以退出码 1 结束，不允许“部分通过”被当作通过。
"""
from __future__ import annotations

import hashlib
import hmac
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import onepass_ref as ref  # noqa: E402


def hx(data: bytes) -> str:
    return data.hex()


def check(name: str, expected: bytes, actual: bytes, inputs: dict, source: str) -> dict:
    return {
        "name": name,
        "source": source,
        "inputs": inputs,
        "expectedHex": hx(expected),
        "actualHex": hx(actual),
        "match": expected == actual,
    }


def kat_argon2(name: str, argon_type: int, expected_hex: str) -> dict:
    """RFC 9106 官方向量：密码 32×01、盐 16×02、secret 8×03、AD 12×04、m=32KiB、t=3、p=4。"""
    password = b"\x01" * 32
    salt = b"\x02" * 16
    secret = b"\x03" * 8
    ad = b"\x04" * 12
    expected = bytes.fromhex(expected_hex.replace(" ", ""))
    actual = ref.argon2_ctx_raw(password, salt, secret, ad, m_kib=32, t=3, p=4,
                                hash_len=32, argon_type=argon_type, version=0x13)
    return {
        "name": name,
        "source": "RFC 9106 §5",
        "inputs": {
            "passwordHex": hx(password),
            "saltHex": hx(salt),
            "secretHex": hx(secret),
            "adHex": hx(ad),
            "m_kib": 32, "t": 3, "p": 4, "hash_len": 32, "version": "0x13",
            "argonType": {0: "Argon2d", 1: "Argon2i", 2: "Argon2id"}[argon_type],
        },
        "expectedHex": expected_hex.replace(" ", ""),
        "actualHex": hx(actual),
        "match": expected == actual,
    }


def kat_hmac(case: dict) -> dict:
    actual = hmac.new(bytes.fromhex(case["keyHex"]), bytes.fromhex(case["dataHex"]),
                      hashlib.sha256).digest()
    return {
        "name": case["name"],
        "source": "RFC 4231 §4",
        "inputs": {"keyHex": case["keyHex"], "dataHex": case["dataHex"],
                   "keyBytes": len(bytes.fromhex(case["keyHex"])),
                   "dataBytes": len(bytes.fromhex(case["dataHex"]))},
        "expectedHex": case["expectedHex"],
        "actualHex": hx(actual),
        "match": hx(actual) == case["expectedHex"],
    }


def main() -> int:
    results = []

    # 1) Argon2 官方向量（含 secret/AD，用 argon2_ctx 直接绑定）
    results.append(kat_argon2(
        "rfc9106-argon2d",
        0,
        "512b391b6f1162975371d30919734294f868e3be3984f3c1a13a4db9fabe4acb",
    ))
    results.append(kat_argon2(
        "rfc9106-argon2i",
        1,
        "c814d9d1dc7f37aa13f0d77f2494bda1c8de6b016dd388d29952a4c4672b6ce8",
    ))
    results.append(kat_argon2(
        "rfc9106-argon2id",
        2,
        "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659",
    ))

    # 2) HMAC-SHA256 官方向量
    hmac_cases = [
        {
            "name": "rfc4231-case1",
            "keyHex": "0b" * 20,
            "dataHex": "4869205468657265",
            "expectedHex": "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
        },
        {
            "name": "rfc4231-case2",
            "keyHex": "4a656665",
            "dataHex": "7768617420646f2079612077616e7420666f72206e6f7468696e673f",
            "expectedHex": "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
        },
        {
            "name": "rfc4231-case3",
            "keyHex": "aa" * 20,
            "dataHex": "dd" * 50,
            "expectedHex": "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe",
        },
        {
            "name": "rfc4231-case4",
            "keyHex": "0102030405060708090a0b0c0d0e0f10111213141516171819",
            "dataHex": "cd" * 50,
            "expectedHex": "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b",
        },
    ]
    for case in hmac_cases:
        results.append(kat_hmac(case))

    # 3) SHA-256 基本向量（NIST FIPS 180-2 附录 B）
    sha_cases = [
        ("sha256-empty", b"", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
        ("sha256-abc", b"abc",
         "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
    ]
    for name, data, expected in sha_cases:
        actual = hashlib.sha256(data).hexdigest()
        results.append({
            "name": name, "source": "NIST FIPS 180-2 附录 B",
            "inputs": {"dataHex": hx(data)},
            "expectedHex": expected, "actualHex": actual, "match": actual == expected,
        })

    # 4) 编码辅助自检（U32 大端、LP）
    results.append({
        "name": "encoding-u32-lp",
        "source": "本协议 §5.3 规范自检",
        "inputs": {"u32_1": ref.u32(1).hex(), "u32_max": ref.u32(0xFFFFFFFF).hex(),
                   "lp_abc": ref.lp(b"abc").hex()},
        "expectedHex": "00000001ffffffff00000003616263",
        "actualHex": ref.u32(1).hex() + ref.u32(0xFFFFFFFF).hex() + ref.lp(b"abc").hex(),
        "match": ref.u32(1) == b"\x00\x00\x00\x01" and ref.u32(0xFFFFFFFF) == b"\xff" * 4
                 and ref.lp(b"abc") == b"\x00\x00\x00\x03abc",
    })

    failed = [r for r in results if not r["match"]]
    out_dir = HERE.parent / "reports" / "_raw"
    out_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "generatedAt": "see command log",
        "python": sys.version,
        "argon2CffiBindings": "see pip freeze",
        "vectorCount": len(results),
        "passed": len(results) - len(failed),
        "failed": len(failed),
        "results": results,
    }
    (out_dir / "kat_result.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    for r in results:
        print(f"[{'PASS' if r['match'] else 'FAIL'}] {r['name']}: {r['actualHex'][:32]}...")
    print(f"\n{len(results) - len(failed)}/{len(results)} 通过；输出 {out_dir / 'kat_result.json'}")
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
