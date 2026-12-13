"""V03：生成“异常路径”黄金向量（Python 参考实现自校验）。

设计要点：
1. 每个用例先在本文件里用参考实现跑一遍，确认抛出的错误码/字段与预期一致，
   不一致直接失败（不生成“猜测的”期望值）；
2. 用例只覆盖协议层错误（输入校验、策略校验），KDF 失败属于库契约，不在跨实现比对范围内；
3. 全部用例的 m_kib/t 都很小：若某个用例意外走到 KDF 也不会拖慢生成。

输出：reference/vectors/error_vectors.json
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

REF_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(REF_DIR))

import onepass_ref as ref  # noqa: E402

OUT = REF_DIR / "vectors" / "error_vectors.json"

COMMON = {
    "masterPassword": "test-only-master-🔒",
    "profileSaltHex": "000102030405060708090a0b0c0d0e0f",
    "siteId": "example.com",
    "accountId": "",
    "revision": 0,
    "length": 16,
    "charset": ref.PRESETS["common72"],
    "requiredMask": 15,
    "m_kib": 1024,
    "t": 1,
    "p": 1,
}


def case(case_id: str, description: str, overrides: dict, expect: dict) -> dict:
    payload = dict(COMMON)
    payload.update(overrides)
    return {
        "id": case_id,
        "description": description,
        "input": payload,
        "expect": expect,
    }


CASES = [
    case("EV-001", "主密码为空字符串", {"masterPassword": ""},
         {"code": "INVALID_INPUT", "field": "masterPassword", "message": "masterPassword: empty"}),
    case("EV-002", "主密码不是字符串", {"masterPassword": 123},
         {"code": "INVALID_INPUT", "field": "masterPassword", "message": "masterPassword: not a string"}),
    case("EV-003", "主密码原始 UTF-16 码元超过 16384", {"masterPassword": "a" * 16385},
         {"code": "INVALID_INPUT", "field": "masterPassword",
          "messagePattern": r"^masterPassword: raw UTF-16 units 16385 > 16384$"}),
    case("EV-004", "主密码 NFC 后 UTF-8 超过 4096 字节", {"masterPassword": "é" * 2050},
         {"code": "INVALID_INPUT", "field": "masterPassword",
          "messagePattern": r"^masterPassword: UTF-8 bytes 4100 > 4096$"}),
    case("EV-005", "主密码含孤立代理项", {"masterPassword": "\ud800abc"},
         {"code": "INVALID_INPUT", "field": "masterPassword",
          "message": "masterPassword: unpaired surrogate"}),
    case("EV-006", "站点为空字符串", {"siteId": ""},
         {"code": "INVALID_INPUT", "field": "siteId", "message": "siteId: empty"}),
    case("EV-007", "站点 UTF-8 超过 1024 字节", {"siteId": "é" * 600},
         {"code": "INVALID_INPUT", "field": "siteId",
          "messagePattern": r"^siteId: UTF-8 bytes 1200 > 1024$"}),
    case("EV-008", "账号 UTF-8 超过 1024 字节", {"siteId": "example.com", "accountId": "é" * 600},
         {"code": "INVALID_INPUT", "field": "accountId",
          "messagePattern": r"^accountId: UTF-8 bytes 1200 > 1024$"}),
    case("EV-009", "账号含孤立代理项", {"siteId": "example.com", "accountId": "x\udc00"},
         {"code": "INVALID_INPUT", "field": "accountId",
          "message": "accountId: unpaired surrogate"}),
    case("EV-010", "Revision 为负数", {"revision": -1},
         {"code": "INVALID_INPUT", "field": "revision", "message": "revision: out of range -1"}),
    case("EV-011", "Revision 超过 U32", {"revision": 4294967296},
         {"code": "INVALID_INPUT", "field": "revision",
          "message": "revision: out of range 4294967296"}),
    case("EV-012", "Revision 为小数", {"revision": 1.5},
         {"code": "INVALID_INPUT", "field": "revision", "message": "revision: not an integer"}),
    case("EV-013", "长度 0", {"length": 0},
         {"code": "INVALID_INPUT", "field": "length", "message": "length: out of range 0"}),
    case("EV-014", "长度 129", {"length": 129},
         {"code": "INVALID_INPUT", "field": "length", "message": "length: out of range 129"}),
    case("EV-015", "长度小数", {"length": 16.5},
         {"code": "INVALID_INPUT", "field": "length", "message": "length: not an integer"}),
    case("EV-016", "Profile Salt 15 字节", {"profileSaltHex": "00" * 15},
         {"code": "INVALID_INPUT", "field": "profileSalt",
          "message": "profileSalt: 15 bytes, expected 16"}),
    case("EV-017", "Profile Salt 65 字节", {"profileSaltHex": "00" * 65},
         {"code": "INVALID_INPUT", "field": "profileSalt",
          "message": "profileSalt: 65 bytes, expected 16"}),
    case("EV-018", "字符集含非 ASCII 字符", {"charset": "abé"},
         {"code": "INVALID_POLICY", "field": "charset",
          "messagePattern": r"^charset: char U\+00E9 is not ASCII 0x21-0x7E$"}),
    case("EV-019", "字符集重复字符", {"charset": "aab"},
         {"code": "INVALID_POLICY", "field": "charset",
          "messagePattern": r"^charset: duplicate char U\+0061$"}),
    case("EV-020", "字符集含控制字符 U+007F", {"charset": "a\x7fb"},
         {"code": "INVALID_POLICY", "field": "charset",
          "messagePattern": r"^charset: char U\+007F is not ASCII 0x21-0x7E$"}),
    case("EV-021", "字符集只有 1 个字符", {"charset": "a"},
         {"code": "INVALID_POLICY", "field": "charset",
          "message": "charset: length 1 out of 2..94"}),
    case("EV-022", "requiredMask 超过 4 位", {"requiredMask": 16},
         {"code": "INVALID_POLICY", "field": None,
          "message": "requiredMask out of range: 16"}),
    case("EV-023", "requiredMask 要求不存在的字符类", {"charset": ref.PRESETS["digits"], "requiredMask": 1},
         {"code": "INVALID_POLICY", "field": None,
          "message": "charset lacks class bit0 required by mask 1"}),
    case("EV-024", "长度小于必含类别数", {"length": 3, "requiredMask": 15},
         {"code": "INVALID_POLICY", "field": None,
          "message": "length 3 < required classes 4"}),
    case("EV-025", "m_kib 小于 8", {"m_kib": 7},
         {"code": "INVALID_INPUT", "field": "m_kib", "message": "m_kib: invalid 7"}),
    case("EV-026", "t 为 0", {"t": 0},
         {"code": "INVALID_INPUT", "field": "t", "message": "t: invalid 0"}),
    case("EV-027", "p 为 0", {"p": 0},
         {"code": "INVALID_INPUT", "field": "p", "message": "p: invalid 0"}),
    case("EV-028", "多项非法时按固定顺序报告（主密码优先于长度）",
         {"masterPassword": "", "length": 0},
         {"code": "INVALID_INPUT", "field": "masterPassword", "message": "masterPassword: empty"}),
]


def field_of(message: str) -> str | None:
    head, sep, _ = message.partition(":")
    if not sep:
        return None
    return head if head and " " not in head else None


def run_case(entry: dict) -> dict:
    import re

    payload = entry["input"]
    salt = bytes.fromhex(payload["profileSaltHex"])
    try:
        ref.generate(
            payload["masterPassword"], salt, payload["siteId"], payload["accountId"],
            payload["revision"], payload["length"], payload["charset"],
            payload["requiredMask"], payload["m_kib"], payload["t"], payload["p"],
        )
    except ref.OnePassError as exc:
        # OnePassError.__str__ 会加上 "CODE: " 前缀；跨实现比对的是 detail 本身
        message = exc.detail
        expect = entry["expect"]
        problems = []
        if exc.code != expect["code"]:
            problems.append(f"code {exc.code} != {expect['code']}")
        if "message" in expect and message != expect["message"]:
            problems.append(f"message {message!r} != {expect['message']!r}")
        if "messagePattern" in expect and not re.match(expect["messagePattern"], message):
            problems.append(f"message {message!r} !~ {expect['messagePattern']!r}")
        if expect.get("field") is not None and field_of(message) != expect["field"]:
            problems.append(f"field {field_of(message)!r} != {expect['field']!r}")
        if problems:
            raise SystemExit(f"[{entry['id']}] 期望与参考实现不一致: {'; '.join(problems)}")
        return {**entry, "expected": {"code": exc.code, "message": message, "field": field_of(message)}}
    raise SystemExit(f"[{entry['id']}] 预期抛错，但参考实现成功返回")


def main() -> int:
    results = [run_case(entry) for entry in CASES]
    document = {
        "schema": "onepass-modern-stage1/error-vectors/v1",
        "status": "DRAFT-NOT-FROZEN",
        "generatedAt": __import__("datetime").datetime.now(
            __import__("datetime").timezone.utc).isoformat(),
        "generatedBy": "reference/gen_error_vectors.py",
        "note": "仅覆盖协议层输入/策略错误；KDF 失败与字节预算耗尽分别在 V04 注入测试中覆盖。",
        "pythonVersion": sys.version.split()[0],
        "caseCount": len(results),
        "cases": results,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(document, ensure_ascii=True, indent=2) + "\n", encoding="utf-8")
    for entry in results:
        print(f"[OK] {entry['id']} {entry['expected']['code']} field={entry['expected']['field']}")
    print(f"\n{len(results)} 条异常向量；输出 {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
