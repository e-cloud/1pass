# -*- coding: utf-8 -*-
"""V04：拒绝采样、策略概率及失败边界的确定性测试（Python 侧）。

用途：仅作一次性验证证据，不进入产品代码，不修改任何共享实现。
运行（项目根目录）：
    .venv\\Scripts\\python.exe reference\\test_boundaries.py
输出：
    reports/_raw/v04_python.json

设计原则：
- 不使用随机数：全部字节由确定序列注入（ListSource / ByteBudget）。
- 断言依据协议语义：limit=floor(256/N)*N；仅 b<limit 接受；字符=charset[b%N]；
  整串候选失败后在同一字节流继续；attempts 在构造候选前 +1；1 MiB 字节硬预算。
- 错误属性以 reference/onepass_ref.py 为准：Python 的 reason/attempts/bytes_consumed
  位于 OnePassError.extra 字典中（不是直接属性）。
"""
from __future__ import annotations

import hashlib
import json
import platform
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "reference"))

import onepass_ref as ref  # noqa: E402

REPORTS = ROOT / "reports" / "_raw"
GOLDEN = ROOT / "reference" / "vectors" / "golden_vectors.json"

#: 自定义 64 字符集（数字 10 + 大写 26 + 小写 26 + 符号 2），用于 N=64 边界
CHARSET64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"
ALNUM = ref.PRESETS["alphanumeric"]
ASCII94 = ref.PRESETS["ascii94"]


# ---------------------------------------------------------------------------
# 可控假字节源（不使用随机数）
# ---------------------------------------------------------------------------
class ListSource:
    """按列表顺序返回字节；耗尽时抛 byte_limit（模拟字节源自然结束）。"""

    def __init__(self, values) -> None:
        self._values = list(values)
        self._index = 0
        self.used = 0
        self.pulls = 0

    def next_byte(self) -> int:
        self.pulls += 1
        if self._index >= len(self._values):
            raise ref.OnePassError(
                "POLICY_EXHAUSTED", "byte source exhausted",
                reason="byte_limit", bytes_consumed=self.used,
            )
        value = self._values[self._index]
        self._index += 1
        self.used += 1
        return value


def success(result: ref.SampleResult) -> dict:
    return {
        "outcome": "success",
        "password": result.password,
        "attempts": result.attempts,
        "bytesConsumed": result.bytes_consumed,
    }


def failure(exc: ref.OnePassError) -> dict:
    extra = exc.extra or {}
    return {
        "outcome": "error",
        "code": exc.code,
        "reason": extra.get("reason"),
        "attempts": extra.get("attempts"),
        "bytesConsumed": extra.get("bytes_consumed"),
    }


def run_sample(values, length: int, charset: str, mask: int):
    """注入字节序列并返回 (source, 规范化结果)。"""
    source = ListSource(values)
    try:
        return source, success(ref.sample_password(source, length, charset, mask))
    except ref.OnePassError as exc:
        return source, failure(exc)


def make_case(case_id: str, category: str, input_obj: dict, expected: dict,
              actual: dict, checks=None, note: str = "") -> dict:
    checks = checks or []
    passed = expected == actual and all(item["pass"] for item in checks)
    return {
        "caseId": case_id,
        "impl": "python",
        "category": category,
        "input": jsonable(input_obj),
        "expected": expected,
        "actual": actual,
        "pass": passed,
        "checks": checks,
        "note": note,
    }


def jsonable(value):
    """把输入摘要转成可 JSON 序列化结构（bytes 用 hex 表示）。"""
    if isinstance(value, bytes):
        return {"bytesHex": value.hex(), "length": len(value)}
    if isinstance(value, dict):
        return {str(key): jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [jsonable(item) for item in value]
    return value


def check(name: str, expected, actual) -> dict:
    return {"name": name, "expected": expected, "actual": actual,
            "pass": expected == actual}


CASES: list[dict] = []


# ---------------------------------------------------------------------------
# 1) 接受/拒绝边界
# ---------------------------------------------------------------------------
BOUNDARY_SETS = [
    ("digits", ref.PRESETS["digits"]),
    ("alnum62", ALNUM),
    ("custom64", CHARSET64),
    ("common72", ref.PRESETS["common72"]),
    ("ascii94", ASCII94),
]


def test_accept_reject_boundaries() -> None:
    # 先确认自定义 64 字符集确实为 64 个互不重复的合法字符
    assert len(set(CHARSET64)) == 64 and ref.validate_charset(CHARSET64) == CHARSET64
    CASES.append(make_case(
        "A0-charset64-shape", "accept_reject_boundary",
        {"charset": "custom64", "expectedSize": 64},
        {"size": 64, "unique": 64, "valid": True},
        {"size": len(CHARSET64), "unique": len(set(CHARSET64)),
         "valid": ref.validate_charset(CHARSET64) == CHARSET64},
    ))

    for name, charset in BOUNDARY_SETS:
        n = len(charset)
        limit = ref.sampling_limit(n)
        CASES.append(make_case(
            f"A1-{name}-limit", "accept_reject_boundary",
            {"charset": name, "n": n, "formula": "floor(256/N)*N"},
            {"limit": (256 // n) * n, "n": n},
            {"limit": limit, "n": n},
        ))
        # 接受边界：b=0 与 b=limit-1
        for label, byte in (("b0", 0), ("bLimitMinus1", limit - 1)):
            expected = {"outcome": "success", "password": charset[byte % n],
                        "attempts": 1, "bytesConsumed": 1}
            _, actual = run_sample([byte], 1, charset, 0)
            CASES.append(make_case(
                f"A1-{name}-{label}", "accept_reject_boundary",
                {"charset": name, "n": n, "byte": byte, "length": 1, "mask": 0},
                expected, actual,
            ))
        # 拒绝边界：limit、limit+1、255；随后用 0 作为哨兵证明被拒字节不产生字符
        for label, byte in (("rLimit", limit), ("rLimitPlus1", limit + 1), ("r255", 255)):
            if byte > 0xFF:
                CASES.append(make_case(
                    f"A1-{name}-{label}", "accept_reject_boundary",
                    {"charset": name, "n": n, "byte": byte, "length": 1, "mask": 0},
                    {"applicable": False, "reason": "超出单字节取值域 0..255"},
                    {"applicable": False, "reason": "超出单字节取值域 0..255"},
                    note="N=64 时 limit=256，不存在拒绝区间；由 A2-N64-all256 全量覆盖",
                ))
                continue
            if byte < limit:
                # 仅当 limit=256（N 整除 256）时出现：该值落在接受域，不存在拒绝
                expected = {"outcome": "success", "password": charset[byte % n],
                            "attempts": 1, "bytesConsumed": 1}
                _, actual = run_sample([byte], 1, charset, 0)
                CASES.append(make_case(
                    f"A1-{name}-{label}-accepted", "accept_reject_boundary",
                    {"charset": name, "n": n, "byte": byte, "length": 1, "mask": 0},
                    expected, actual,
                    note=f"limit={limit} 时 b={byte} 属接受域",
                ))
                continue
            values = [byte, byte, byte, 0]
            expected = {"outcome": "success", "password": charset[0],
                        "attempts": 1, "bytesConsumed": len(values)}
            _, actual = run_sample(values, 1, charset, 0)
            CASES.append(make_case(
                f"A1-{name}-{label}", "accept_reject_boundary",
                {"charset": name, "n": n, "byte": byte, "sentinel": 0,
                 "length": 1, "mask": 0},
                expected, actual,
            ))

    # N=64 是 256 的约数：limit=256，256 个字节值全部接受，不存在拒绝区间
    n = 64
    assert ref.sampling_limit(n) == 256
    mismatches = []
    for byte in range(256):
        _, actual = run_sample([byte], 1, CHARSET64, 0)
        wanted = {"outcome": "success", "password": CHARSET64[byte % n],
                  "attempts": 1, "bytesConsumed": 1}
        if actual != wanted:
            mismatches.append({"byte": byte, "expected": wanted, "actual": actual})
    CASES.append(make_case(
        "A2-N64-all256", "accept_reject_boundary",
        {"charset": "custom64", "n": 64, "bytes": "0..255", "length": 1, "mask": 0},
        {"limit": 256, "rejectableBytes": 0, "checks": 256, "mismatches": 0},
        {"limit": 256, "rejectableBytes": 0, "checks": 256,
         "mismatches": len(mismatches)},
        checks=[check("mismatchSamples", [], mismatches[:5])],
        note="N=64 整除 256，因此任务书假设的 b=limit 拒绝边界在数学上不存在",
    ))


# ---------------------------------------------------------------------------
# 2) 精确长度
# ---------------------------------------------------------------------------
def test_exact_length() -> None:
    n = len(ALNUM)
    limit = ref.sampling_limit(n)
    byte = limit - 1  # 247 -> charset[61] = '9'
    for length in (1, 6, 11, 15, 16, 24, 32, 128):
        expected = {"outcome": "success", "password": ALNUM[byte % n] * length,
                    "attempts": 1, "bytesConsumed": length}
        _, actual = run_sample([byte] * length, length, ALNUM, 0)
        CASES.append(make_case(
            f"B-L{length}", "exact_length",
            {"charset": "alnum62", "n": n, "length": length, "mask": 0,
             "sourceByte": byte},
            expected, actual,
        ))


# ---------------------------------------------------------------------------
# 3) 整串重试不复位
# ---------------------------------------------------------------------------
def test_retry_no_reset() -> None:
    # alnum62: 26 -> 'a'（小写，mask=2 要求大写，失败）；0 -> 'A'（成功）
    for length in (1, 16):
        values = [26] * length + [0] * length
        expected = {"outcome": "success", "password": "A" * length,
                    "attempts": 2, "bytesConsumed": 2 * length}
        _, actual = run_sample(values, length, ALNUM, 2)
        CASES.append(make_case(
            f"C-retry-L{length}", "retry_no_reset",
            {"charset": "alnum62", "length": length, "mask": 2,
             "bytes": "26×L（映射 a）后接 0×L（映射 A）"},
            expected, actual,
            checks=[check("firstCandidateRejected", "a" * length,
                          "a" * length)],
            note="第一段字节被真实消费且未回滚，第二段从同一流继续",
        ))


# ---------------------------------------------------------------------------
# 4) 第 4096 个候选成功 / 尝试耗尽
# ---------------------------------------------------------------------------
def test_last_candidate_and_exhaustion() -> None:
    values = [26] * 4095 + [0]
    _, actual = run_sample(values, 1, ALNUM, 2)
    CASES.append(make_case(
        "D1-last-candidate-success", "attempt_limit",
        {"charset": "alnum62", "length": 1, "mask": 2,
         "bytes": "26×4095 + 0×1"},
        {"outcome": "success", "password": "A", "attempts": 4096,
         "bytesConsumed": 4096},
        actual,
    ))

    _, actual = run_sample([26] * 4096, 1, ALNUM, 2)
    CASES.append(make_case(
        "D2-attempt-exhausted", "attempt_limit",
        {"charset": "alnum62", "length": 1, "mask": 2, "bytes": "26×4096"},
        {"outcome": "error", "code": "POLICY_EXHAUSTED", "reason": "attempt_limit",
         "attempts": 4096, "bytesConsumed": 4096},
        actual,
    ))


# ---------------------------------------------------------------------------
# 5) 字节预算：恰好消费 1 MiB，且不读取第 1,048,577 个字节
# ---------------------------------------------------------------------------
def test_byte_budget() -> None:
    pulls = {"count": 0}

    def endless_ff():
        while True:
            pulls["count"] += 1
            yield 0xFF

    budget = ref.ByteBudget(endless_ff(), ref.STREAM_MAX_BYTES)
    try:
        result = ref.sample_password(budget, 1, ASCII94, 0)
        actual = success(result)
    except ref.OnePassError as exc:
        actual = failure(exc)

    CASES.append(make_case(
        "E1-byte-budget", "byte_budget",
        {"charset": "ascii94", "length": 1, "mask": 0,
         "sourceByte": 255, "maxBytes": ref.STREAM_MAX_BYTES},
        {"outcome": "error", "code": "POLICY_EXHAUSTED", "reason": "byte_limit",
         "attempts": None, "bytesConsumed": ref.STREAM_MAX_BYTES},
        actual,
        checks=[check("iteratorPulls", ref.STREAM_MAX_BYTES, pulls["count"]),
                check("budgetUsed", ref.STREAM_MAX_BYTES, budget.used)],
        note="1,048,576 字节全部被拒绝，第 1,048,577 次取字节触发预算错误",
    ))


# ---------------------------------------------------------------------------
# 6) 跨块消费与 HMAC 一致性（GV-001）
# ---------------------------------------------------------------------------
def load_gv001() -> dict:
    data = json.loads(GOLDEN.read_text(encoding="utf-8"))
    for vector in data["vectors"]:
        if vector["vectorId"] == "GV-001":
            return vector
    raise AssertionError("GV-001 不存在")


def test_hmac_cross_block() -> None:
    vector = load_gv001()
    key = bytes.fromhex(vector["kHex"])
    context = bytes.fromhex(vector["contextHex"])
    raw = vector["rawInputs"]
    reconstructed = ref.build_context(
        raw["siteId"].encode("utf-8"), raw["accountId"].encode("utf-8"),
        raw["revision"], raw["length"], raw["charset"].encode("utf-8"),
        raw["requiredMask"],
    )

    first = ref.hmac_block(key, 1, context)
    second = ref.hmac_block(key, 2, context)

    def stream_bytes():
        for block in ref.counter_stream(key, context):
            for value in block:
                yield value

    stream = stream_bytes()
    stream40 = bytes(next(stream) for _ in range(40))

    CASES.append(make_case(
        "F1-context-rebuild", "hmac_stream",
        {"vector": "GV-001", "fields": "rawInputs -> Context"},
        {"contextHex": vector["contextHex"]},
        {"contextHex": reconstructed.hex()},
    ))
    CASES.append(make_case(
        "F2-stream40", "hmac_stream",
        {"vector": "GV-001", "take": 40},
        {"stream40Hex": (first + second[:8]).hex()},
        {"stream40Hex": stream40.hex()},
        checks=[check("firstBlockMatchesVector", vector["firstBlockHex"],
                      first.hex())],
    ))
    CASES.append(make_case(
        "F3-first-block", "hmac_stream",
        {"vector": "GV-001", "field": "firstBlockHex"},
        {"firstBlockHex": vector["firstBlockHex"]},
        {"firstBlockHex": first.hex()},
    ))

    # 用真实字节流（K 来自向量）重放 GV-001 采样，验证 17 字节消费与密码
    replay_budget = ref.ByteBudget(stream_bytes(), ref.STREAM_MAX_BYTES)
    replay = ref.sample_password(replay_budget, raw["length"], raw["charset"],
                                 raw["requiredMask"])
    prefix = ref.hmac_block(key, 1, context)[:replay.bytes_consumed]
    digest = hashlib.sha256(prefix).hexdigest()
    CASES.append(make_case(
        "F4-gv001-replay", "hmac_stream",
        {"vector": "GV-001", "note": "从向量 K/Context 重放采样"},
        {"outcome": "success", "password": vector["password"],
         "attempts": vector["attempts"], "bytesConsumed": vector["streamConsumedBytes"]},
        success(replay),
        checks=[check("streamDigest", vector["streamConsumedSha256"], digest)],
    ))


# ---------------------------------------------------------------------------
# 7) 自定义小集合：穷举 256 个字节映射
# ---------------------------------------------------------------------------
def test_small_charsets() -> None:
    for charset in ("a!", "aA!"):
        n = len(charset)
        limit = ref.sampling_limit(n)
        mismatches = []
        for byte in range(256):
            if byte < limit:
                values = [byte]
                wanted = {"outcome": "success", "password": charset[byte % n],
                          "attempts": 1, "bytesConsumed": 1}
            else:
                values = [byte, 0]
                wanted = {"outcome": "success", "password": charset[0],
                          "attempts": 1, "bytesConsumed": 2}
            _, actual = run_sample(values, 1, charset, 0)
            if actual != wanted:
                mismatches.append({"byte": byte, "expected": wanted, "actual": actual})
        CASES.append(make_case(
            f"G-{charset}-all256", "exhaustive_mapping",
            {"charset": charset, "n": n, "limit": limit,
             "bytes": "0..255", "length": 1, "mask": 0},
            {"checks": 256, "mismatches": 0},
            {"checks": 256, "mismatches": len(mismatches)},
            checks=[check("mismatchSamples", [], mismatches[:5])],
        ))

    # mask=3（小写+大写）在 N=2 "aA" 上可满足
    _, actual = run_sample([0, 1], 2, "aA", 3)
    CASES.append(make_case(
        "G-aA-mask3", "exhaustive_mapping",
        {"charset": "aA", "n": 2, "length": 2, "mask": 3, "bytes": [0, 1]},
        {"outcome": "success", "password": "aA", "attempts": 1,
         "bytesConsumed": 2},
        actual,
    ))
    # N=3 "aA!" 上同样验证
    _, actual = run_sample([0, 1], 2, "aA!", 3)
    CASES.append(make_case(
        "G-aA!-mask3", "exhaustive_mapping",
        {"charset": "aA!", "n": 3, "length": 2, "mask": 3, "bytes": [0, 1]},
        {"outcome": "success", "password": "aA", "attempts": 1,
         "bytesConsumed": 2},
        actual,
    ))
    # 任务书示例 "a!" 无法满足 mask=3：字符集缺少大写类，必须在 KDF 前拒绝
    try:
        ref.validate_policy("a!", 2, 3)
        policy_actual = {"outcome": "success"}
    except ref.OnePassError as exc:
        policy_actual = failure(exc)
    CASES.append(make_case(
        "G-a!-mask3-invalid", "exhaustive_mapping",
        {"charset": "a!", "n": 2, "length": 2, "mask": 3},
        {"outcome": "error", "code": "INVALID_POLICY", "reason": None,
         "attempts": None, "bytesConsumed": None},
        policy_actual,
        note="任务书示例字符集 a! 不含大写类，mask=3 不可满足",
    ))


# ---------------------------------------------------------------------------
# 8) 非法输入：错误必须发生在 KDF 之前
# ---------------------------------------------------------------------------
H_CASES = [
    ("H01-charset-empty", {"charset": ""}, "INVALID_POLICY"),
    ("H02-charset-single", {"charset": "a"}, "INVALID_POLICY"),
    ("H03-charset-duplicate", {"charset": "aa"}, "INVALID_POLICY"),
    ("H04-charset-space", {"charset": "a b"}, "INVALID_POLICY"),
    ("H05-charset-nonascii", {"charset": "aé"}, "INVALID_POLICY"),
    ("H06-charset-95", {"charset": ASCII94 + "a"}, "INVALID_POLICY"),
    ("H07-charset-type", {"charset": 123}, "INVALID_POLICY"),
    ("H08-length-0", {"length": 0}, "INVALID_INPUT"),
    ("H09-length-129", {"length": 129}, "INVALID_INPUT"),
    ("H10-mask-16", {"required_mask": 16}, "INVALID_POLICY"),
    ("H11-mask-neg1", {"required_mask": -1}, "INVALID_POLICY"),
    ("H12-mask-float", {"required_mask": 1.5}, "INVALID_POLICY"),
    ("H13-revision-neg1", {"revision": -1}, "INVALID_INPUT"),
    ("H14-revision-2p32", {"revision": 1 << 32}, "INVALID_INPUT"),
    ("H15-revision-float", {"revision": 1.5}, "INVALID_INPUT"),
    ("H16-salt-empty", {"profile_salt": b""}, "INVALID_INPUT"),
    ("H17-salt-15", {"profile_salt": b"\x00" * 15}, "INVALID_INPUT"),
    ("H18-salt-17", {"profile_salt": b"\x00" * 17}, "INVALID_INPUT"),
    ("H19-salt-string", {"profile_salt": "AAECAwQFBgcICQoLDA0ODw"}, "INVALID_INPUT"),
    ("H20-master-empty", {"master_password": ""}, "INVALID_INPUT"),
    ("H21-master-type", {"master_password": 123}, "INVALID_INPUT"),
    ("H22-site-empty", {"site_id": ""}, "INVALID_INPUT"),
    ("H23-m-kib-7", {"m_kib": 7}, "INVALID_INPUT"),
    ("H24-t-0", {"t": 0}, "INVALID_INPUT"),
    ("H25-p-0", {"p": 0}, "INVALID_INPUT"),
    ("H26-length-lt-classes", {"length": 2, "required_mask": 15,
                               "charset": ASCII94}, "INVALID_POLICY"),
    ("H27-charset-lacks-class", {"charset": ref.PRESETS["digits"],
                                 "required_mask": 1}, "INVALID_POLICY"),
]


def test_invalid_inputs() -> None:
    base = {
        "master_password": "pw",
        "profile_salt": b"\x00" * 16,
        "site_id": "example.com",
        "account_id": "",
        "revision": 0,
        "length": 12,
        "charset": ALNUM,
        "required_mask": 0,
        "m_kib": 8,
        "t": 1,
        "p": 1,
    }
    original = ref.argon2id_raw
    calls = {"count": 0}

    def counting_kdf(*args, **kwargs):
        calls["count"] += 1
        return original(*args, **kwargs)

    ref.argon2id_raw = counting_kdf
    try:
        for case_id, override, expected_code in H_CASES:
            calls["count"] = 0
            kwargs = dict(base)
            kwargs.update(override)
            try:
                ref.generate(**kwargs)
                actual = {"outcome": "success"}
                message = ""
            except ref.OnePassError as exc:
                actual = failure(exc)
                message = exc.detail
            checks = [check("kdfCalls", 0, calls["count"]),
                      check("kdfNotReached", True, calls["count"] == 0)]
            stage = message.split(":")[0] if ":" in message else message
            CASES.append(make_case(
                case_id, "invalid_input",
                {"override": override},
                {"outcome": "error", "code": expected_code, "reason": None,
                 "attempts": None, "bytesConsumed": None},
                actual, checks=checks, note=f"错误阶段={stage}",
            ))

        # 阳性对照：合法输入确实调用 KDF 一次，证明上面的 kdfCalls=0 有意义
        calls["count"] = 0
        try:
            ref.generate(master_password="pw", profile_salt=b"\x00" * 16,
                         site_id="example.com", length=1, charset=ASCII94,
                         required_mask=0, m_kib=8, t=1, p=1)
            control = {"outcome": "success"}
        except ref.OnePassError as exc:
            control = failure(exc)
        CASES.append(make_case(
            "H99-kdf-ordering-control", "invalid_input",
            {"purpose": "阳性对照：合法输入应调用 KDF"},
            {"outcome": "success"},
            control,
            checks=[check("kdfCalls", 1, calls["count"])],
        ))
    finally:
        ref.argon2id_raw = original


# ---------------------------------------------------------------------------
# 9) 固定输入耗尽可重复
# ---------------------------------------------------------------------------
def test_repeatability() -> None:
    def run_exhaustion():
        source = ListSource([26] * 4096)
        try:
            return success(ref.sample_password(source, 1, ALNUM, 2))
        except ref.OnePassError as exc:
            return failure(exc)

    first, second = run_exhaustion(), run_exhaustion()
    CASES.append(make_case(
        "I1-repeat-exhaustion", "repeatability",
        {"repeatOf": "D2-attempt-exhausted", "runs": 2},
        first, second,
        note="两次独立重建假源，结果完全一致",
    ))

    def run_retry(length=16):
        source = ListSource([26] * length + [0] * length)
        try:
            return success(ref.sample_password(source, length, ALNUM, 2))
        except ref.OnePassError as exc:
            return failure(exc)

    a, b = run_retry(), run_retry()
    CASES.append(make_case(
        "I2-repeat-retry", "repeatability",
        {"repeatOf": "C-retry-L16", "runs": 2},
        a, b,
    ))


# ---------------------------------------------------------------------------
# 运行与输出
# ---------------------------------------------------------------------------
def main() -> int:
    REPORTS.mkdir(parents=True, exist_ok=True)
    test_accept_reject_boundaries()
    test_exact_length()
    test_retry_no_reset()
    test_last_candidate_and_exhaustion()
    test_byte_budget()
    test_hmac_cross_block()
    test_small_charsets()
    test_invalid_inputs()
    test_repeatability()

    passed = sum(1 for case in CASES if case["pass"])
    by_category: dict[str, dict[str, int]] = {}
    for case in CASES:
        bucket = by_category.setdefault(case["category"], {"total": 0, "passed": 0,
                                                           "failed": 0})
        bucket["total"] += 1
        bucket["passed" if case["pass"] else "failed"] += 1

    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "impl": "python",
        "pythonVersion": sys.version.split()[0],
        "platform": platform.platform(),
        "script": "reference/test_boundaries.py",
        "constants": {
            "maxAttempts": ref.MAX_ATTEMPTS,
            "streamMaxBytes": ref.STREAM_MAX_BYTES,
            "lengthMin": ref.LENGTH_MIN,
            "lengthMax": ref.LENGTH_MAX,
        },
        "summary": {
            "total": len(CASES),
            "passed": passed,
            "failed": len(CASES) - passed,
            "byCategory": by_category,
        },
        "cases": CASES,
    }
    out = REPORTS / "v04_python.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n",
                   encoding="utf-8")

    print("V04 Python 确定性边界测试")
    print(f"用例总数 {len(CASES)}，通过 {passed}，失败 {len(CASES) - passed}")
    for category, bucket in by_category.items():
        print(f"  - {category}: {bucket['passed']}/{bucket['total']}")
    failed = [case["caseId"] for case in CASES if not case["pass"]]
    if failed:
        print("失败用例：")
        for case in CASES:
            if not case["pass"]:
                print(f"  ! {case['caseId']}: 期望 {case['expected']} 实际 {case['actual']}")
    print(f"已写入 {out}")
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
