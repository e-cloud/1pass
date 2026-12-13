r"""
V04 精确概率分析：拒绝采样下策略满足概率、失败边界与字节预算（无模拟）。

方法：
- 拒绝采样后 b % N 在 0..N-1 上均匀（因为 limit = floor(256/N)*N 是 N 的整数倍），
  候选的每个字符独立同分布，字符 c 的概率为 1/N。
- 设字符集四类计数为 n_lower/n_upper/n_digit/n_symbol（四类互斥）。
  候选满足 mask 要求"每个必含类别至少出现一次"，用容斥：
    q = Σ_{T⊆required} (-1)^|T| * (1 - (Σ_{b∈T} n_b)/N)^L
- 失败概率 P(4096 次候选全失败) = (1-q)^4096，仅作描述性说明（候选之间独立）。
- 字节消耗：每个字符需一次接受（概率 p=limit/256），一个候选消费字节数服从
  负二项分布 NB(L, p)（L 次成功所需试验数）；4096 个候选总字节服从 NB(4096L, p)。
  用正态近似 + 切比雪夫上界界定 P(总字节 > 1 MiB)。

运行（项目根目录）：
  .\.venv\Scripts\python.exe reference\v04_probability.py
输出：
  reports/_raw/v04_probability.json
"""
import json
import math
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import onepass_ref as ref  # noqa: E402

REPORTS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                           "reports", "_raw")
OUT_PATH = os.path.join(REPORTS_DIR, "v04_probability.json")

PRESET_CHARSETS = {
    "digits10": ref.PRESETS["digits"],
    "alnum62": ref.PRESETS["alphanumeric"],
    "custom64": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_",
    "common72": ref.PRESETS["common72"],
    "ascii94": ref.PRESETS["ascii94"],
}

MATRIX_LENGTHS = [1, 6, 11, 15, 16, 24, 32, 128]
ALL_MASKS = list(range(16))
CLASS_ORDER = ["lower", "upper", "digit", "symbol"]


# ---------------------------------------------------------------------------
# 字符集类别统计与精确概率
# ---------------------------------------------------------------------------
def count_classes(charset):
    """返回四类字符计数；四类互斥：小写 / 大写 / 数字 / 其余可见符号。"""
    counts = dict.fromkeys(CLASS_ORDER, 0)
    for ch in charset:
        code = ord(ch)
        if code < 0x21 or code > 0x7E:
            raise ValueError(f"字符集包含非可见 ASCII：{ch!r}")
        if "a" <= ch <= "z":
            counts["lower"] += 1
        elif "A" <= ch <= "Z":
            counts["upper"] += 1
        elif "0" <= ch <= "9":
            counts["digit"] += 1
        else:
            counts["symbol"] += 1
    return counts


def mask_bits(mask):
    """mask 位定义：bit0 小写、bit1 大写、bit2 数字、bit3 符号。"""
    return [bit for bit in range(4) if mask & (1 << bit)]


def satisfies_probability(counts, mask, length):
    """容斥精确计算 q = P(L 个独立均匀字符满足 mask)。"""
    n = sum(counts.values())
    bits = mask_bits(mask)
    # 不可满足的策略直接返回 0，避免容斥在 1e-16 量级的浮点抵消残差
    if any(counts[CLASS_ORDER[bit]] == 0 for bit in bits):
        return 0.0
    if length < len(bits):
        return 0.0
    total = 0.0
    for subset in range(1 << len(bits)):
        sign = -1.0 if (bin(subset).count("1") % 2) else 1.0
        covered = 0
        for index, bit in enumerate(bits):
            if subset & (1 << index):
                covered += counts[CLASS_ORDER[bit]]
        missing_prob = 1.0 - covered / n
        total += sign * (missing_prob ** length)
    return max(0.0, min(1.0, total))


def failure_probability(q, attempts=ref.MAX_ATTEMPTS):
    """描述性：4096 个独立候选全部失败的概率。"""
    if q <= 0.0:
        return 1.0
    if q >= 1.0:
        return 0.0
    return (1.0 - q) ** attempts


def policy_feasible(counts, mask, length):
    """与 validate_policy 对齐：length ≥ 必含类别数，且每个必含类别至少 1 个字符。"""
    bits = mask_bits(mask)
    if length < len(bits):
        return False
    return all(counts[CLASS_ORDER[bit]] > 0 for bit in bits)


def describe_charset(charset):
    counts = count_classes(charset)
    return {
        "size": len(charset),
        "counts": counts,
        "limit": ref.sampling_limit(len(charset)),
        "acceptProbability": ref.sampling_limit(len(charset)) / 256.0,
    }


# ---------------------------------------------------------------------------
# 矩阵：预设字符集 × 长度 × mask
# ---------------------------------------------------------------------------
def build_matrix():
    rows = []
    for name, charset in PRESET_CHARSETS.items():
        counts = count_classes(charset)
        n = len(charset)
        if ref.validate_charset(charset) is False or n < 2:
            raise AssertionError(f"{name} 不是合法字符集")
        for length in MATRIX_LENGTHS:
            for mask in ALL_MASKS:
                feasible = policy_feasible(counts, mask, length)
                q = satisfies_probability(counts, mask, length)
                row = {
                    "charset": name,
                    "N": n,
                    "counts": counts,
                    "length": length,
                    "mask": mask,
                    "requiredClasses": [CLASS_ORDER[b] for b in mask_bits(mask)],
                    "policyValid": feasible,
                    "q": q,
                    "expectedCandidates": (1.0 / q) if q > 0 else None,
                    "pFail4096": failure_probability(q),
                }
                rows.append(row)
    return rows


# ---------------------------------------------------------------------------
# 偏斜字符集：任务书构造在数学上不可行，如实报告并给出协议内合法替代
# ---------------------------------------------------------------------------
def build_skewed():
    """任务书三组"91/89 个符号"构造不可能：可见 ASCII 中符号类最多 32 个。

    逐条记录不可构造原因，并给出"必含类别各 1 个 + 其余符号"的最偏斜合法集合。
    """
    impossible = [
        {
            "requested": "① 91 个符号 + a + A + 0（N=94）",
            "constructible": False,
            "reason": "ASCII 0x21–0x7E 去掉 62 个字母数字后恰有 32 个符号字符，"
                      "不存在 91 个互不相同的符号；另 0x7F 及以上不是可见 ASCII，"
                      "validate_charset 会拒绝。",
        },
        {
            "requested": "② a + A + 0 + ! 各 1 个 + 89 个符号（N=93）",
            "constructible": False,
            "reason": "同上，符号类上限 32，无法凑出 89 个不同符号；且 N=93 时"
                      "必含类别计数合计至少 3，其余容量也放不下 89 个符号。",
        },
        {
            "requested": "③ 1 个小写 + 1 个大写 + 91 个符号 + 1 个数字（N=94）",
            "constructible": False,
            "reason": "符号类上限 32；即使把字母/数字类补满，"
                      "最多 N=1+26+10+32=69 且符号仍只有 32 个。",
        },
    ]

    symbol32 = "".join(ch for ch in ref.PRESETS["ascii94"]
                       if not ch.isalnum())
    assert len(symbol32) == 32, len(symbol32)

    substitutes = []
    definitions = [
        ("S1-32sym+aA0", symbol32 + "aA0", 15, [4, 5, 6, 8],
         "最偏斜合法集合：必含三类各 1 个 + 全部 32 个符号（N=35）"),
        ("S2-32sym+aA01", symbol32 + "aA01", 15, [4, 5, 6, 8],
         "在 S1 基础上多 1 个数字（N=36），用于观察计数变化"),
        ("S3-31sym+aA0", symbol32[:-1] + "aA0", 15, [4, 5, 6, 8],
         "31 个符号 + 三个必含类各 1 个（N=34）"),
    ]
    for name, charset, mask, lengths, note in definitions:
        counts = count_classes(charset)
        entries = []
        for length in lengths:
            q = satisfies_probability(counts, mask, length)
            entries.append({
                "length": length,
                "q": q,
                "expectedCandidates": (1.0 / q) if q > 0 else None,
                "pFail4096": failure_probability(q),
            })
        substitutes.append({
            "name": name,
            "note": note,
            "N": len(charset),
            "counts": counts,
            "limit": ref.sampling_limit(len(charset)),
            "mask": mask,
            "policyValid": policy_feasible(counts, mask, 4),
            "results": entries,
        })
    return {"impossibleConstructions": impossible, "legalSubstitutes": substitutes}


# ---------------------------------------------------------------------------
# 全局最坏 q：枚举所有合法类别计数组合
# ---------------------------------------------------------------------------
def build_worst_case():
    """枚举所有合法类别计数组合，求每个 mask 下的最小 q（即最坏策略成功率）。

    论证：对固定字符集，q(L) 随 L 单调不减；mask 有 k 个必含位时最小可行长度
    为 L=k。L=k 时"覆盖全部 k 类"当且仅当 k 个字符恰好一类一个，故
        q = k! * Π_{b∈mask} n_b / N^k
    这是精确等式（类别互斥），也用于交叉校验容斥实现。
    枚举范围：n_lower≤26、n_upper≤26、n_digit≤10、n_symbol≤32，N∈[4,94]。
    """
    per_mask = []
    overall = None
    factorial = [1, 1, 2, 6, 24]
    checked = 0
    for n_lower in range(0, 27):
        for n_upper in range(0, 27):
            for n_digit in range(0, 11):
                for n_symbol in range(0, 33):
                    n = n_lower + n_upper + n_digit + n_symbol
                    if n < 4 or n > 94:
                        continue
                    counts = {
                        "lower": n_lower, "upper": n_upper,
                        "digit": n_digit, "symbol": n_symbol,
                    }
                    checked += 1
                    for mask in range(1, 16):
                        bits = mask_bits(mask)
                        if len(bits) < 1:
                            continue
                        if any(counts[CLASS_ORDER[bit]] == 0 for bit in bits):
                            continue
                        k = len(bits)
                        q = factorial[k]
                        for bit in bits:
                            q *= counts[CLASS_ORDER[bit]]
                        q /= n ** k
                        # 与容斥实现交叉校验（仅当显著优于当前最优时校验，控制耗时）
                        entry = per_mask_entry(per_mask, mask)
                        if entry is None or q < entry["q"]:
                            exact = satisfies_probability(counts, mask, k)
                            assert abs(exact - q) <= 1e-12 * max(1.0, exact), (
                                mask, counts, k, q, exact)
                            set_per_mask(per_mask, {
                                "mask": mask,
                                "requiredClasses": [CLASS_ORDER[b] for b in bits],
                                "minimalLength": k,
                                "q": q,
                                "N": n,
                                "counts": counts,
                                "expectedCandidates": 1.0 / q,
                                "pFail4096": failure_probability(q),
                            })
    for entry in per_mask:
        if overall is None or entry["q"] < overall["q"]:
            overall = entry
    return {
        "method": "枚举全部合法类别计数组合（四类上限 26/26/10/32，N∈[4,94]），"
                  "每个 mask 取最小可行长度 L=popcount(mask) 的精确 q=k!·Πn_b/N^k；"
                  "对每个更优候选与容斥实现交叉校验。",
        "vectorsChecked": checked,
        "overallWorst": overall,
        "perMask": sorted(per_mask, key=lambda item: item["mask"]),
    }


def per_mask_entry(rows, mask):
    for row in rows:
        if row["mask"] == mask:
            return row
    return None


def set_per_mask(rows, entry):
    for index, row in enumerate(rows):
        if row["mask"] == entry["mask"]:
            rows[index] = entry
            return
    rows.append(entry)


# ---------------------------------------------------------------------------
# 字节预算：负二项分布的正态近似 + 切比雪夫上界
# ---------------------------------------------------------------------------
def build_byte_budget():
    max_bytes = ref.STREAM_MAX_BYTES
    max_attempts = ref.MAX_ATTEMPTS
    rows = []
    for n in range(2, 95):
        limit = ref.sampling_limit(n)
        p = limit / 256.0
        for length in (1, 128):
            trials = max_attempts * length
            mean = trials / p
            variance = trials * (1.0 - p) / (p * p)
            sd = math.sqrt(variance)
            if sd == 0.0:
                # p=1（N 整除 256）：字节数确定等于 trials，不存在尾部
                z = math.inf if mean < max_bytes else -math.inf
                normal_tail = 0.0 if mean < max_bytes else 1.0
                chebyshev = 0.0 if mean < max_bytes else 1.0
            else:
                z = (max_bytes - mean) / sd
                if z >= 0:
                    normal_tail = 0.5 * math.erfc(z / math.sqrt(2.0))
                    chebyshev = variance / ((max_bytes - mean) ** 2)
                else:
                    normal_tail = 1.0
                    chebyshev = 1.0
            rows.append({
                "N": n,
                "limit": limit,
                "pAccept": p,
                "length": length,
                "meanBytes": mean,
                "sdBytes": sd,
                "marginBytes": max_bytes - mean,
                "z": z if math.isfinite(z) else None,
                "normalTail": normal_tail,
                "chebyshevUpperBound": min(1.0, chebyshev),
            })

    tightest = min(
        (row for row in rows if row["z"] is not None),
        key=lambda row: row["z"],
    )
    worst_margin = min(rows, key=lambda row: row["marginBytes"])
    worst_chebyshev = max(rows, key=lambda row: row["chebyshevUpperBound"])
    return {
        "method": "单个候选消费字节数 ~ NB(L, p)，p=limit/256；4096 个候选总字节 ~ "
                  "NB(4096L, p)。用正态近似与切比雪夫不等式给出超额概率界；"
                  "假设：真实 HMAC 流字节独立均匀（CreateHmacStream 满足），"
                  "且失败候选与成功候选的字节消耗同分布。",
        "maxBytes": max_bytes,
        "maxAttempts": max_attempts,
        "rows": rows,
        "minAcceptProbability": {
            "N": tightest["N"], "limit": tightest["limit"], "pAccept": tightest["pAccept"],
        },
        "tightestZ": tightest,
        "tightestChebyshev": worst_chebyshev,
        "worstMargin": worst_margin,
        "conclusion": (
            f"均匀字节流下最紧点是 N={tightest['N']}、L={tightest['length']}："
            f"4096 个候选总字节均值 {tightest['meanBytes']:.0f}，"
            f"距 1 MiB 余量 {tightest['marginBytes']:.0f}，"
            f"切比雪夫 P(总字节>1 MiB)≤{tightest['chebyshevUpperBound']:.3e}。"
            "因此 byte_limit 几乎不会先于 attempt_limit 触发（上界见表中切比雪夫值）；"
            "它只对病态拒绝流"
            "（例如恒返回 255 的源）起兜底作用。"
        ),
    }


# ---------------------------------------------------------------------------
# 结论与建议
# ---------------------------------------------------------------------------
def build_recommendation(worst, byte_budget):
    worst_entry = worst["overallWorst"]
    worst_fail = worst_entry["pFail4096"]
    tight = byte_budget["tightestZ"]
    # 目标：P(4096 次候选全失败) ≤ 1e-6 → q ≥ 1 - (1e-6)^(1/4096)
    target_failure = 1e-6
    suggested_q = 1.0 - target_failure ** (1.0 / ref.MAX_ATTEMPTS)
    lines = [
        f"最坏合法字符集（N={worst_entry['N']}，计数 {worst_entry['counts']}，"
        f"mask={worst_entry['mask']}，L={worst_entry['minimalLength']}）的 q≈"
        f"{worst_entry['q']:.6e}，1/q≈{1.0 / worst_entry['q']:.1f}，"
        f"P(4096 次全失败)≈{worst_fail:.4f}。",
        f"字节预算方面，最紧的是 N={tight['N']}（limit={tight['limit']}，"
        f"p={tight['pAccept']:.4f}，L={tight['length']}）：4096 个候选平均消耗 "
        f"{tight['meanBytes']:.0f} 字节，距 1 MiB 还差 {tight['marginBytes']:.0f} 字节；"
        f"切比雪夫超额概率上界 ≤{tight['chebyshevUpperBound']:.3e}，"
        f"正态近似尾部约 {tight['normalTail']:.3e}。",
        "结论：在 length≤128、N∈[2,94] 且字节流均匀的前提下，"
        "attempt_limit 几乎总是先于 byte_limit 触发（最紧点切比雪夫上界 5.3e-6）；"
        "byte_limit 主要对"
        "“大量拒绝字节”的病态源起兜底作用（例如 E1 用例的恒 255 源）。",
        "建议：4096 次尝试与 1 MiB 预算可以冻结；但字符集构成未受约束，"
        f"最坏合法组合（N={worst_entry['N']}，计数 {worst_entry['counts']}，"
        f"mask={worst_entry['mask']}，L={worst_entry['minimalLength']}）仍有约 "
        f"{worst_fail * 100:.1f}% 的确定性失败概率，需要在文档中明示，"
        "或首版增加字符集质量门槛（见 recommendation.minimalRevision）。",
    ]
    lines.append(
        f"若要求 P(4096 次全失败)≤1e-6，字符集的最小 q 应≥{suggested_q:.6f}；"
        "该阈值可作为 validate_policy 的字符集质量门（不影响现有预设字符集）。")
    return {
        "conclusion": " ".join(lines),
        "suggestedQThreshold": {
            "value": suggested_q,
            "targetFailureProbability": target_failure,
            "derivation": "q ≥ 1 - target^(1/4096)，即 P(4096 次全失败)=(1-q)^4096 ≤ target",
        },
        "minimalRevision": [
            f"在 validate_policy 中按字符集构成计算各可满足 mask 的 q，若最小 q 低于约 "
            f"{suggested_q:.6f}（对应 P(4096 次全失败)>1e-6）则报 INVALID_POLICY，"
            "并提示用户补充稀有类别字符；该变更不改变密码输出分布，"
            "只是把“几乎必然失败”的输入提前拒绝。",
            "或者按 q 自适应提高 attempts 上限（例如 min(4096, ceil(32/q))），"
            "但会改变 attempts/字节消耗的确定性边界，需同步更新协议常量测试。",
        ],
        "impacts": {
            "security": "无削弱：q 只描述字符集构成导致的采样难度，不改变候选熵或 KDF。",
            "passwordOutput": "对现有合法字符集（如 ascii94）输出不变；"
                              "仅对极端偏斜字符集提前失败，原本也几乎必然失败。",
            "recovery": "失败是确定性的 POLICY_EXHAUSTED；用户可通过增加稀有类别字符"
                        "或增大 length 恢复（文档应给出指引）。",
        },
    }


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def main():
    os.makedirs(REPORTS_DIR, exist_ok=True)
    matrix = build_matrix()
    skewed = build_skewed()
    worst = build_worst_case()
    byte_budget = build_byte_budget()
    recommendation = build_recommendation(worst, byte_budget)

    presets_meta = {name: describe_charset(charset)
                    for name, charset in PRESET_CHARSETS.items()}

    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "impl": "python-probability",
        "pythonVersion": sys.version.split()[0],
        "script": "reference/v04_probability.py",
        "assumptions": [
            "拒绝采样接受概率 p=limit/256，接受字节 b%N 在 0..N-1 均匀且相互独立。",
            "候选之间相互独立（同一 HMAC 流的不同区段，HMAC-SHA256 输出视为伪随机）。",
            "字符集四类互斥：小写/大写/数字/ASCII 可见符号；q 用容斥精确计算。",
            "pFail4096=(1-q)^4096 仅描述独立候选下的失败概率，不构成安全性证明。",
            "字节预算分析使用负二项分布的正态近似与切比雪夫上界，非精确枚举。",
        ],
        "constants": {
            "MAX_ATTEMPTS": ref.MAX_ATTEMPTS,
            "STREAM_MAX_BYTES": ref.STREAM_MAX_BYTES,
            "LENGTH_MIN": ref.LENGTH_MIN,
            "LENGTH_MAX": ref.LENGTH_MAX,
        },
        "presets": presets_meta,
        "matrix": matrix,
        "skewed": skewed,
        "worstCase": worst,
        "byteBudget": byte_budget,
        "recommendation": recommendation,
    }
    with open(OUT_PATH, "w", encoding="utf-8") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

    print("V04 精确概率分析（容斥，无模拟）")
    print(f"矩阵条目：{len(matrix)}（5 字符集 × 8 长度 × 16 mask）")
    print("预设字符集：")
    for name, meta in presets_meta.items():
        print(f"  - {name}: N={meta['size']}, limit={meta['limit']}, "
              f"p={meta['acceptProbability']:.4f}, counts={meta['counts']}")
    print("最坏合法组合：")
    entry = worst["overallWorst"]
    print(f"  N={entry['N']} counts={entry['counts']} mask={entry['mask']} "
          f"L={entry['minimalLength']}")
    print(f"  q={entry['q']:.6e} 1/q={1.0 / entry['q']:.1f} "
          f"P(fail4096)={entry['pFail4096']:.6f}")
    print("偏斜替代集合：")
    for item in skewed["legalSubstitutes"]:
        print(f"  - {item['name']}: N={item['N']} counts={item['counts']}")
        for result in item["results"]:
            print(f"      L={result['length']}: q={result['q']:.6e} "
                  f"P(fail4096)={result['pFail4096']:.6f}")
    tight = byte_budget["tightestZ"]
    print("字节预算最紧点：")
    print(f"  N={tight['N']} limit={tight['limit']} p={tight['pAccept']:.4f} "
          f"L={tight['length']}")
    print(f"  mean={tight['meanBytes']:.0f} sd={tight['sdBytes']:.1f} "
          f"z={tight['z']:.1f} normalTail={tight['normalTail']:.3e} "
          f"chebyshev<={tight['chebyshevUpperBound']:.3e}")
    print(f"已写入 {OUT_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
