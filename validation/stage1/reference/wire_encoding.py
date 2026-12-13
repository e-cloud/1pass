"""T01.1 / T01.2：线格式与 Counter Mode 交叉核查（Python 侧）。

只读核查，不改变协议实现。输出 reports/_raw/wire_encoding_py.json，
随后由 wasm-poc/scripts/wire-check.mjs 用 JS 实现复算并逐字段比对。

核查内容：
1) U32 大端：0/1/256/0xFFFFFFFF/8388608/0x01020304/0x00FF00FF，以及越界拒绝；
2) LP：空、abc、UTF-8 三字节、72 字节 charset；
3) Label、L_bits 的实际字节；
4) Context：GV-001 与含非 ASCII 站点/账号/revision 的合成用例；
5) Counter Mode：B_1/B_2/B_32、1024 字节完整流（与独立 hashlib 实现比对）、前缀性质；
6) GV-001 的 K / Context / firstBlock / 密码与黄金向量一致；
7) PF-001 的 profileBytes 与指纹和黄金向量一致。
"""
from __future__ import annotations

import hashlib
import hmac as hmac_mod
import json
import sys
from datetime import datetime, timezone
from itertools import islice
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

import onepass_ref as ref  # noqa: E402

OUT_DIR = ROOT / "reports" / "_raw"
OUT_DIR.mkdir(parents=True, exist_ok=True)

checks: list[dict] = []


def check(name: str, ok: bool, detail: dict | str | None = None) -> None:
    checks.append({"name": name, "ok": bool(ok), "detail": detail})
    print(f"[{'PASS' if ok else 'FAIL'}] {name}")


def hex32(value: int) -> str:
    return ref.u32(value).hex()


u32_cases = [0, 1, 256, 0xFFFFFFFF, 8388608, 0x01020304, 0x00FF00FF]
u32_map = {str(v): hex32(v) for v in u32_cases}
check("U32(1)=00000001", u32_map["1"] == "00000001", u32_map["1"])
check("U32(256)=00000100", u32_map["256"] == "00000100", u32_map["256"])
check("U32(0xFFFFFFFF)=FFFFFFFF", u32_map["4294967295"] == "ffffffff", u32_map["4294967295"])
check("U32(8388608)=00800000", u32_map["8388608"] == "00800000", u32_map["8388608"])
check("U32(0x01020304)=01020304", u32_map["16909060"] == "01020304", u32_map["16909060"])

for bad in (-1, 0x1_0000_0000):
    try:
        ref.u32(bad)
        check(f"U32 rejects {bad}", False, "no exception")
    except ref.OnePassError as err:
        check(f"U32 rejects {bad}", err.code == "INVALID_INPUT", err.code)

lp_map = {
    "empty": ref.lp(b"").hex(),
    "abc": ref.lp(b"abc").hex(),
    "utf8_例": ref.lp("例".encode("utf-8")).hex(),
    "charset72": ref.lp(ref.PRESETS["common72"].encode("utf-8")).hex(),
}
check("LP(b'')=00000000", lp_map["empty"] == "00000000", lp_map["empty"])
check("LP(b'abc')=00000003616263", lp_map["abc"] == "00000003616263", lp_map["abc"])
check("LP(UTF8('例'))=00000003e4be8b", lp_map["utf8_例"] == "00000003e4be8b", lp_map["utf8_例"])
check("LP(charset72) prefix=00000048", lp_map["charset72"].startswith("00000048"), lp_map["charset72"][:8])

label_hex = ref.LABEL.hex()
l_bits_hex = ref.u32(ref.L_BITS).hex()
check("Label 字节", label_hex == "6f6e65706173732d6d6f6465726e2d76312f70617373776f72642d73747265616d", label_hex)
check("L_bits(8388608)=00800000", l_bits_hex == "00800000", l_bits_hex)

golden = json.loads((HERE / "vectors" / "golden_vectors.json").read_text(encoding="utf-8"))
gv1 = golden["vectors"][0]
gv1_raw = gv1["rawInputs"]
gv1_params = gv1["params"]

ctx_gv1 = ref.build_context(
    gv1_raw["siteId"].encode("utf-8"),
    gv1_raw["accountId"].encode("utf-8"),
    gv1_raw["revision"],
    gv1_raw["length"],
    gv1_raw["charset"].encode("utf-8"),
    gv1_raw["requiredMask"],
)
check("GV-001 contextHex 与向量一致", ctx_gv1.hex() == gv1["contextHex"], ctx_gv1.hex())
check("GV-001 context 以 BE LP 开头", ctx_gv1.hex().startswith("0000000b6578616d706c652e636f6d"), ctx_gv1.hex()[:28])
check("GV-001 revision U32=00000000", ctx_gv1.hex()[38:46] == "00000000", ctx_gv1.hex()[38:46])
check("GV-001 length U32=00000010", ctx_gv1.hex()[46:54] == "00000010", ctx_gv1.hex()[46:54])

ctx_synthetic = ref.build_context(
    "Exämple.COM".encode("utf-8"),
    "Alice".encode("utf-8"),
    0x01020304,
    24,
    ref.PRESETS["ascii94"].encode("utf-8"),
    5,
)
check("合成 Context 使用 BE revision", "01020304" in ctx_synthetic.hex(), ctx_synthetic.hex())
check("合成 Context 使用 BE length", "00000018" in ctx_synthetic.hex(), ctx_synthetic.hex())

K = bytes(range(32))
blocks = [ref.hmac_block(K, i, ctx_gv1) for i in (1, 2, 32)]
message_1 = ref.u32(1) + ref.LABEL + b"\x00" + ctx_gv1 + ref.u32(ref.L_BITS)
check("B_1 = HMAC(K, 消息)", hmac_mod.new(K, message_1, hashlib.sha256).digest() == blocks[0], blocks[0].hex())

stream_independent = b"".join(
    hmac_mod.new(K, ref.u32(i) + ref.LABEL + b"\x00" + ctx_gv1 + ref.u32(ref.L_BITS), hashlib.sha256).digest()
    for i in range(1, 33)
)
stream_ref = b"".join(islice(ref.counter_stream(K, ctx_gv1), 32))
check("1024 字节流与独立 hashlib 实现一致", stream_independent == stream_ref, hashlib.sha256(stream_independent).hexdigest())

prefix_640 = b"".join(islice(ref.counter_stream(K, ctx_gv1), 20))
check("640B 前缀等于 1024B 流前缀", stream_independent[:640] == prefix_640, len(prefix_640))

derived = ref.generate(
    gv1_raw["masterPassword"],
    bytes.fromhex(gv1_raw["profileSaltHex"]),
    gv1_raw["siteId"],
    gv1_raw["accountId"],
    gv1_raw["revision"],
    gv1_raw["length"],
    gv1_raw["charset"],
    gv1_raw["requiredMask"],
    m_kib=gv1_params["m_kib"],
    t=gv1_params["t"],
    p=gv1_params["p"],
    record_k=True,
)
check("GV-001 K 与向量一致", derived.k.hex() == gv1["kHex"], derived.k.hex()[:16] + "…")
check("GV-001 firstBlock 与向量一致", derived.first_block.hex() == gv1["firstBlockHex"], derived.first_block.hex())
check("GV-001 密码与向量一致", derived.password == gv1["password"], derived.password)
check("GV-001 attempts/bytes 与向量一致",
      (derived.attempts, derived.bytes_consumed) == (gv1["attempts"], gv1["streamConsumedBytes"]),
      [derived.attempts, derived.bytes_consumed])

pf = golden["profileFingerprintVectors"][0]
pf_bytes = ref.profile_bytes(
    pf["protocol"],
    bytes.fromhex(pf["saltHex"]),
    pf["domainRule"],
    pf["length"],
    pf["charset"],
    pf["requiredMask"],
)
pf_fp = ref.profile_fingerprint(
    pf["protocol"],
    bytes.fromhex(pf["saltHex"]),
    pf["domainRule"],
    pf["length"],
    pf["charset"],
    pf["requiredMask"],
)
check("PF-001 profileBytes 与向量一致", pf_bytes.hex() == pf["profileBytesHex"], pf_bytes.hex()[:32] + "…")
check("PF-001 指纹与向量一致", pf_fp == pf["fingerprint"], pf_fp)

payload = {
    "schema": "onepass-modern-stage1/wire-encoding/v1",
    "generatedAt": datetime.now(timezone.utc).isoformat(),
    "impl": "python-onepass_ref",
    "constants": {"labelHex": label_hex, "lBitsHex": l_bits_hex, "labelText": ref.LABEL_TEXT},
    "u32": u32_map,
    "lp": lp_map,
    "contexts": {
        "gv001": {"contextHex": ctx_gv1.hex(), "messageHex": message_1.hex()},
        "synthetic": {"contextHex": ctx_synthetic.hex()},
    },
    "stream": {
        "kHex": K.hex(),
        "blocks": {"b1": blocks[0].hex(), "b2": blocks[1].hex(), "b32": blocks[2].hex()},
        "stream1024Hex": stream_independent.hex(),
        "stream1024Sha256": hashlib.sha256(stream_independent).hexdigest(),
        "prefix640Sha256": hashlib.sha256(prefix_640).hexdigest(),
        "message1Hex": message_1.hex(),
    },
    "gv001": {
        "kHex": derived.k.hex(),
        "firstBlockHex": derived.first_block.hex(),
        "contextHex": derived.context.hex(),
        "password": derived.password,
        "attempts": derived.attempts,
        "bytesConsumed": derived.bytes_consumed,
    },
    "profilePf001": {"profileBytesHex": pf_bytes.hex(), "fingerprint": pf_fp},
    "checks": checks,
    "failures": [c["name"] for c in checks if not c["ok"]],
}

out = OUT_DIR / "wire_encoding_py.json"
out.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"\n失败 {len(payload['failures'])}/{len(checks)}；输出 {out}")
if payload["failures"]:
    raise SystemExit(1)
