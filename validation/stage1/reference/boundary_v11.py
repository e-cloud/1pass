"""T01.3：输入边界与拒绝点核查（Python 侧）。

对照 v0.2.1 Final §5.2–§5.5，补充 Stage 1 未覆盖的边界：
- Profile Salt 17/32/64 字节；
- 字符集长度 1、长度边界、mask 边界；
- 规范无填充 Base64url 的正反例；
- Revision/Length 的 U32 边界；
- UTF-16 码元限额与 UTF-8 字节限额的先后顺序；
- 非法输入必须在 KDF 之前拒绝（用计数器证明 argon2id 未被调用）。

输出 reports/_raw/boundary_v11_py.json，由 wasm-poc/scripts/boundary-check.mjs 复算比对。
测试用小参数 m=8 KiB / t=1 / p=1 仅为速度，不代表生产参数。
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

import onepass_ref as ref  # noqa: E402

OUT_DIR = ROOT / "reports" / "_raw"
OUT_DIR.mkdir(parents=True, exist_ok=True)

SALT16 = bytes(range(16))
TINY = {"m_kib": 8, "t": 1, "p": 1}
COMMON72 = ref.PRESETS["common72"]
ASCII94 = "".join(chr(c) for c in range(0x21, 0x7F))


def txt(value: str) -> dict:
    return {"kind": "text", "value": value}


def fill(ch: str, n: int) -> dict:
    return {"kind": "fill", "char": ch, "len": n}


def materialize(spec: dict) -> str:
    if spec["kind"] == "text":
        return spec["value"]
    return spec["char"] * spec["len"]


def base_params(**over) -> dict:
    p = {
        "masterPassword": txt("boundary-master-🔒"),
        "siteId": txt("example.com"),
        "accountId": txt(""),
        "revision": 0,
        "length": 16,
        "charset": COMMON72,
        "requiredMask": 15,
        "profileSaltHex": SALT16.hex(),
        **TINY,
    }
    p.update(over)
    return p


GEN_CASES: list[dict] = [
    # --- 接受边界 ---
    ("B-OK-01", "基准：16B salt、默认策略", base_params(), None),
    ("B-OK-02", "Revision=0xFFFFFFFF", base_params(revision=0xFFFFFFFF), None),
    ("B-OK-03", "Length=1 + mask=0 + 2 字符集", base_params(length=1, requiredMask=0, charset="01"), None),
    ("B-OK-04", "Length=128 + ASCII94 + mask=0", base_params(length=128, requiredMask=0, charset=ASCII94), None),
    ("B-OK-05", "主密码 4096 字节（恰好上限）", base_params(masterPassword=fill("A", 4096)), None),
    ("B-OK-06", "Site ID 1024 字节（恰好上限）", base_params(siteId=fill("b", 1024)), None),
    ("B-OK-07", "Account ID 1024 字节（恰好上限）", base_params(accountId=fill("c", 1024)), None),
    ("B-OK-08", "mask=0 且 length=1、字符集 94 字符", base_params(length=1, requiredMask=0), None),
    # --- Salt ---
    ("B-BAD-S15", "Salt 15 字节", base_params(profileSaltHex=(SALT16[:15]).hex()), "INVALID_INPUT"),
    ("B-BAD-S17", "Salt 17 字节", base_params(profileSaltHex=(SALT16 + b"\x10").hex()), "INVALID_INPUT"),
    ("B-BAD-S32", "Salt 32 字节", base_params(profileSaltHex=bytes(range(32)).hex()), "INVALID_INPUT"),
    ("B-BAD-S64", "Salt 64 字节", base_params(profileSaltHex=bytes(range(64)).hex()), "INVALID_INPUT"),
    ("B-BAD-S65", "Salt 65 字节", base_params(profileSaltHex=bytes(range(65)).hex()), "INVALID_INPUT"),
    ("B-BAD-SSTR", "Salt 以字符串传入", base_params(profileSaltHex="应该被拒绝"), "INVALID_INPUT"),
    # --- 字符集 / 策略 ---
    ("B-BAD-C1", "字符集长度 1", base_params(charset="A", length=1, requiredMask=0), "INVALID_POLICY"),
    ("B-BAD-C95", "字符集长度 95", base_params(charset=ASCII94 + "A"), "INVALID_POLICY"),
    ("B-BAD-DUP", "字符集重复", base_params(charset="aabc"), "INVALID_POLICY"),
    ("B-BAD-NONASCII", "字符集含 U+00E9", base_params(charset="abé"), "INVALID_POLICY"),
    ("B-BAD-CLS", "mask=8 但字符集无数字", base_params(charset="ab", length=2, requiredMask=8), "INVALID_POLICY"),
    ("B-BAD-LEN4", "length=2 但 mask=15 需 4 类", base_params(charset=COMMON72, length=2, requiredMask=15), "INVALID_POLICY"),
    ("B-BAD-M16", "requiredMask=16", base_params(requiredMask=16), "INVALID_POLICY"),
    ("B-BAD-MBOOL", "requiredMask=true", base_params(requiredMask=True), "INVALID_POLICY"),
    # --- Revision / Length ---
    ("B-BAD-RNEG", "Revision=-1", base_params(revision=-1), "INVALID_INPUT"),
    ("B-BAD-RU32", "Revision=2^32", base_params(revision=2**32), "INVALID_INPUT"),
    ("B-BAD-RFRAC", "Revision=1.5", base_params(revision=1.5), "INVALID_INPUT"),
    ("B-BAD-L0", "Length=0", base_params(length=0), "INVALID_INPUT"),
    ("B-BAD-L129", "Length=129", base_params(length=129), "INVALID_INPUT"),
    ("B-BAD-LFRAC", "Length=16.5", base_params(length=16.5), "INVALID_INPUT"),
    ("B-BAD-M7", "m_kib=7（低于库下限 8）", base_params(m_kib=7), "INVALID_INPUT"),
    ("B-BAD-T0", "t=0", base_params(t=0), "INVALID_INPUT"),
    ("B-BAD-P0", "p=0", base_params(p=0), "INVALID_INPUT"),
    # --- 文本限额 ---
    ("B-BAD-MEMPTY", "主密码空串", base_params(masterPassword=txt("")), "INVALID_INPUT"),
    ("B-BAD-MINT", "主密码非字符串", base_params(masterPassword={"kind": "int", "value": 1}), "INVALID_INPUT"),
    ("B-BAD-MBYTES", "主密码 4097 字节", base_params(masterPassword=fill("A", 4097)), "INVALID_INPUT"),
    ("B-BAD-MUNITS", "主密码 16385 码元", base_params(masterPassword=fill("A", 16385)), "INVALID_INPUT"),
    ("B-BAD-SURR", "主密码含孤立代理项", base_params(masterPassword={"kind": "surrogate"}), "INVALID_INPUT"),
    ("B-BAD-SEMPTY", "Site ID 空串", base_params(siteId=txt("")), "INVALID_INPUT"),
    ("B-BAD-SBYTES", "Site ID 1025 字节", base_params(siteId=fill("b", 1025)), "INVALID_INPUT"),
    ("B-BAD-AUNITS", "Account ID 4097 码元", base_params(accountId=fill("c", 4097)), "INVALID_INPUT"),
    # --- Base64url（独立函数，不经过 generate）---
]

B64_CASES: list[tuple[str, str, str, str | None]] = [
    ("B-B64-OK1", "规范 16B：AAECAwQFBgcICQoLDA0ODw", "AAECAwQFBgcICQoLDA0ODw", None),
    ("B-B64-OK2", "空串解码为空字节", "", None),
    ("B-B64-OK3", "2 字节规范编码 AAA", "AAA", None),
    ("B-B64-BAD1", "'A' 长度 %4==1", "A", "base64url: impossible length"),
    ("B-B64-BAD2", "'AB' 非规范尾比特", "AB", "base64url: non-canonical encoding"),
    ("B-B64-BAD3", "带 '=' 填充", "AA==", "base64url: illegal character"),
    ("B-B64-BAD4", "含 '+' 字符", "AA+A", "base64url: illegal character"),
    ("B-B64-BAD5", "含空格", "AAEC AwQF", "base64url: illegal character"),
    ("B-B64-BAD6", "非字符串", "123", "base64url: not a string"),
]


def materialize_spec(spec):
    if isinstance(spec, dict):
        if spec["kind"] == "int":
            return spec["value"]
        if spec["kind"] == "surrogate":
            return "\ud800"
        return materialize(spec)
    return spec


results = []
case_defs: list[dict] = []


def run_generate(case_id: str, description: str, params: dict, expected_code: str | None) -> None:
    calls = {"n": 0}
    real = ref.argon2id_raw

    def counting(*args, **kwargs):
        calls["n"] += 1
        return real(*args, **kwargs)

    ref.argon2id_raw = counting
    try:
        salt_hex = params["profileSaltHex"]
        salt = salt_hex if not isinstance(salt_hex, str) or not all(c in "0123456789abcdefABCDEF" for c in salt_hex) \
            else bytes.fromhex(salt_hex)
        if salt_hex == "应该被拒绝":
            salt = salt_hex
        out = ref.generate(
            materialize_spec(params["masterPassword"]),
            salt,
            materialize_spec(params["siteId"]),
            materialize_spec(params["accountId"]),
            params["revision"], params["length"], params["charset"],
            params["requiredMask"], m_kib=params["m_kib"], t=params["t"], p=params["p"],
            record_k=False,
        )
        outcome = {"ok": True, "code": None, "password": out.password,
                   "attempts": out.attempts, "bytesConsumed": out.bytes_consumed}
    except ref.OnePassError as err:
        outcome = {"ok": False, "code": err.code, "message": str(err)}
    finally:
        ref.argon2id_raw = real
    outcome["kdfCalls"] = calls["n"]
    if expected_code is None:
        ok = outcome["ok"]
    elif expected_code == "INVALID_POLICY":
        ok = (not outcome["ok"]) and outcome["code"] in ("INVALID_POLICY", "INVALID_INPUT")
        ok = ok and outcome["code"] == expected_code
    else:
        ok = (not outcome["ok"]) and outcome["code"] == expected_code
    if expected_code is not None:
        ok = ok and calls["n"] == 0
    results.append({"caseId": case_id, "description": description, "kind": "generate",
                    "expectedCode": expected_code, "outcome": outcome, "ok": ok})
    print(f"[{'PASS' if ok else 'FAIL'}] {case_id} {description} -> {outcome.get('code')} kdf={calls['n']}")


for cid, desc, params, code in GEN_CASES:
    case_defs.append({"caseId": cid, "description": desc, "kind": "generate",
                      "params": params, "expectedCode": code})
    run_generate(cid, desc, params, code)

for cid, desc, value, errmsg in B64_CASES:
    case_defs.append({"caseId": cid, "description": desc, "kind": "b64",
                      "value": 123 if cid == "B-B64-BAD6" else value,
                      "expectedError": errmsg})
    try:
        decoded = ref.b64url_decode_strict(123 if cid == "B-B64-BAD6" else value)
        outcome = {"ok": True, "bytesHex": decoded.hex()}
        ok = errmsg is None and ref.b64url_encode(decoded) == value
    except ref.OnePassError as err:
        outcome = {"ok": False, "code": err.code, "message": str(err)}
        ok = errmsg is not None and errmsg in str(err)
    results.append({"caseId": cid, "description": desc, "kind": "b64",
                    "expectedError": errmsg, "outcome": outcome, "ok": ok})
    print(f"[{'PASS' if ok else 'FAIL'}] {cid} {desc}")

case_defs.append({
    "caseId": "B-OK-NFC", "description": "NFC 等价：é 与 e+组合尖音符", "kind": "nfc",
    "masters": ["é", "e\u0301"], "saltHex": SALT16.hex(),
    "siteId": "example.com", "length": 8, "charset": ref.PRESETS["digits"], "requiredMask": 0,
})

# NFC 等价：预组合 é 与 e+U+0301 必须得到相同 Context / 密码
def derive_nfc(master: str) -> ref.Derivation:
    return ref.generate(master, SALT16, "example.com", "", 0, 8, ref.PRESETS["digits"], 0,
                        m_kib=8, t=1, p=1, record_k=True)


try:
    a = derive_nfc("é")
    b = derive_nfc("e\u0301")
    ok = a.context == b.context and a.password == b.password and a.k == b.k
    results.append({"caseId": "B-OK-NFC", "description": "NFC 等价：é 与 e+组合尖音符",
                    "kind": "nfc", "outcome": {"ok": ok, "password": a.password}, "ok": ok})
    print(f"[{'PASS' if ok else 'FAIL'}] B-OK-NFC")
except Exception as exc:  # noqa: BLE001
    results.append({"caseId": "B-OK-NFC", "kind": "nfc", "outcome": {"ok": False, "error": str(exc)}, "ok": False})
    print("[FAIL] B-OK-NFC", exc)

failures = [r["caseId"] for r in results if not r["ok"]]
payload = {
    "schema": "onepass-modern-stage1/boundary-v11/v1",
    "generatedAt": datetime.now(timezone.utc).isoformat(),
    "impl": "python-onepass_ref",
    "note": "m=8/t=1/p=1 仅为测试速度；非生产参数",
    "caseCount": len(results),
    "failures": failures,
    "results": results,
}
out = OUT_DIR / "boundary_v11_py.json"
out.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
cases_out = OUT_DIR / "boundary_v11_cases.json"
cases_out.write_text(json.dumps({"schema": "onepass-modern-stage1/boundary-cases/v1",
                                 "note": "m=8/t=1/p=1 仅为测试速度；非生产参数",
                                 "cases": case_defs}, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"\n失败 {len(failures)}/{len(results)}；输出 {out}")
if failures:
    raise SystemExit(1)
