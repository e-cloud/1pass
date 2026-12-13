"""V05 独立参考实现（Python）：OnePass Modern 的 modern-domain-v1 候选规则。

独立性说明：
- 不调用 JS、不调用 tldts；URL 解析用 urllib，Punycode 用 idna（UTS46），
  eTLD+1 由本模块自行按 Public Suffix List 算法解析离线快照。
- PSL 数据来自当前 Python 环境里的官方快照文件（tldextract 5.4.0 内置，
  VERSION 2025-04-07_15-51-09_UTC，COMMIT 5fc8d12c1624ddbc56a80e944aca151a8ee466a1），
  与 JS 侧 tldts 7.6.7 的快照（2026-05-24）不是同一份，差异本身就是 V05 要暴露的风险。

只用于测试与交叉验证，不进入前端。
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import re
import sys
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import idna

MAX_INPUT_UTF16_UNITS = 16384  # 与 JS 侧口径一致（此处按 Python 码点近似，向量内均为 BMP/单码点）
_TRIM = " \t\n\f\r"
_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*://")


def _strict_ipv4(host: str) -> str | None:
    """严格点分十进制：4 段、ASCII 数字、每段 0–255、无前导零（'0' 本身除外）。"""
    parts = host.split(".")
    if len(parts) != 4:
        return None
    for part in parts:
        if not part or not part.isascii() or not part.isdigit():
            return None
        if len(part) > 3 or (len(part) > 1 and part[0] == "0") or int(part) > 255:
            return None
    return ".".join(str(int(p)) for p in parts)
# IDNA 把以下 U+ 视为标签分隔符；WHATWG URL 也做同样映射
_IDNA_DOTS = re.compile("[\u002e\u3002\uff0e\uff61]")


class Reject(Exception):
    def __init__(self, reason: str, **extra):
        super().__init__(reason)
        self.reason = reason
        self.extra = extra


def psl_snapshot_info() -> dict:
    path = _psl_path()
    data = path.read_bytes()
    head = data.decode("utf-8", "replace")[:600]
    version = next((line[10:].strip() for line in head.splitlines() if line.startswith("// VERSION:")), None)
    commit = next((line[9:].strip() for line in head.splitlines() if line.startswith("// COMMIT:")), None)
    return {
        # 只记录实现内的相对位置，避免把机器绝对路径写进黄金向量（跨机器/CI 可复现）。
        "path": f"tldextract/{path.name}",
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "version": version,
        "commit": commit,
    }


def _psl_path() -> Path:
    import tldextract

    base = Path(tldextract.__file__).parent
    for candidate in (base / ".tld_set_snapshot", base / "public_suffix_list.dat"):
        if candidate.exists():
            return candidate
    for candidate in base.rglob("*.dat"):
        return candidate
    raise FileNotFoundError("未找到 tldextract 内置的 Public Suffix List 快照")


@lru_cache(maxsize=1)
def load_psl() -> dict:
    """按 PSL 规范解析离线快照：分区(icann/private) + 普通/通配/例外规则。"""
    rules = {
        "icann": {"plain": set(), "wild": set(), "exc": set()},
        "private": {"plain": set(), "wild": set(), "exc": set()},
    }
    section = None
    for raw_line in _psl_path().read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw_line.strip()
        if line.startswith("// ===BEGIN ICANN DOMAINS==="):
            section = "icann"
            continue
        if line.startswith("// ===END ICANN DOMAINS==="):
            section = None
            continue
        if line.startswith("// ===BEGIN PRIVATE DOMAINS==="):
            section = "private"
            continue
        if line.startswith("// ===END PRIVATE DOMAINS==="):
            section = None
            continue
        if not line or line.startswith("//") or section is None:
            continue
        if line.startswith("!"):
            rules[section]["exc"].add(_rule_to_ascii(line[1:]))
        elif line.startswith("*."):
            rules[section]["wild"].add(_rule_to_ascii(line[2:]))
        else:
            rules[section]["plain"].add(_rule_to_ascii(line))
    return rules


def _rule_to_ascii(rule: str) -> str:
    """PSL 以 Unicode 记录 IDN 规则，比较对象是 ASCII(Punycode) 主机名，故规则也要转 ASCII。"""
    out = []
    for label in rule.split("."):
        if not label:
            out.append(label)
        elif label.isascii():
            out.append(label.lower())
        else:
            try:
                out.append(idna.encode(label, uts46=True).decode("ascii"))
            except idna.IDNAError:
                out.append(label.lower())
    return ".".join(out)


def _labels(host: str) -> list[str]:
    return host.split(".")


def match_public_suffix(host: str) -> dict:
    """返回最长匹配规则：suffix 标签数、分区、是否显式规则（未知后缀为 False）。"""
    labels = _labels(host)
    n = len(labels)
    best = {"labels": 0, "section": None, "explicit": False, "exception": False}
    for i in range(n):  # 规则覆盖 labels[i:]
        tail = labels[i:]
        for section in ("icann", "private"):
            table = load_psl()[section]
            joined = ".".join(tail)
            joined_parent = ".".join(labels[i + 1:]) if i + 1 < n else None
            # 例外规则：!www.ck 意味着 ck 作为公共后缀、www.ck 可注册
            if joined in table["exc"]:
                suffix_len = max(1, n - i - 1)
                if suffix_len > best["labels"]:
                    best = {"labels": suffix_len, "section": section, "explicit": True, "exception": True}
            if joined in table["plain"] and (n - i) > best["labels"]:
                best = {"labels": n - i, "section": section, "explicit": True, "exception": False}
            if i + 1 < n and joined_parent is not None and joined_parent in table["wild"]:
                if (n - i) > best["labels"]:
                    best = {"labels": n - i, "section": section, "explicit": True, "exception": False}
    if best["labels"] == 0:
        # PSL 默认规则 *：无显式规则时公共后缀取最后一段，但按文档要求属“未知后缀”
        best = {"labels": 1, "section": None, "explicit": False, "exception": False}
    return best


def _to_ascii_host(host: str) -> str:
    if host.startswith("[") and host.endswith("]"):
        inner = host[1:-1]
        return f"[{ipaddress.IPv6Address(inner).compressed.lower()}]"
    out = []
    for label in _IDNA_DOTS.split(host):
        if not label:
            raise Reject("bare_empty_label")
        if label.isascii():
            out.append(label.lower())
        else:
            try:
                out.append(idna.encode(label, uts46=True).decode("ascii"))
            except idna.IDNAError:
                raise Reject("invalid_hostname")
    return ".".join(out)


def _classify(hostname: str, source: str, input_text: str) -> dict:
    if hostname.startswith("[") and hostname.endswith("]"):
        return {"ok": True, "kind": "ipv6", "siteId": hostname, "hostname": hostname,
                "needsConfirmation": True, "confirmReason": "ip-address",
                "source": source, "input": input_text,
                "publicSuffix": None, "isIcann": False, "isPrivate": False}
    # T03：Python 参考实现只接受严格点分十进制 IPv4（4 段、每段 0–255、无前导零）。
    # 不复制浏览器 WHATWG 的 IPv4 兼容写法（1.2.3、010 等）；这类输入显式拒绝，
    # 由 JS 侧规范化后要求用户确认，两边差异在测试中登记，不声称等价。
    looks_v4 = "." in hostname and all(ch.isdigit() or ch == "." for ch in hostname)
    if looks_v4:
        canonical = _strict_ipv4(hostname)
        if canonical is None:
            return {"ok": False, "kind": "reject", "reason": "ipv4_not_canonical"}
        return {"ok": True, "kind": "ipv4", "siteId": canonical, "hostname": canonical,
                "needsConfirmation": True, "confirmReason": "ip-address",
                "source": source, "input": input_text,
                "publicSuffix": None, "isIcann": False, "isPrivate": False}
    if hostname == "localhost":
        return {"ok": True, "kind": "localhost", "siteId": "localhost", "hostname": hostname,
                "needsConfirmation": False, "source": source, "input": input_text,
                "publicSuffix": None, "isIcann": False, "isPrivate": False}
    match = match_public_suffix(hostname)
    labels = _labels(hostname)
    suffix = ".".join(labels[len(labels) - match["labels"]:]) if match["labels"] else None
    is_icann = match["section"] == "icann"
    is_private = match["section"] == "private"
    known = is_icann or is_private
    base = {
        "ok": True,
        "hostname": hostname,
        "needsConfirmation": False,
        "source": source,
        "input": input_text,
        "publicSuffix": suffix,
        "isIcann": is_icann,
        "isPrivate": is_private,
    }
    if known and match["labels"] < len(labels):
        site_id = ".".join(labels[len(labels) - match["labels"] - 1:])
        return {"kind": "etld1", "siteId": site_id, **base}
    return {"kind": "fallback", "siteId": hostname, **base,
            "needsConfirmation": True, "confirmReason": "unknown-or-private-suffix"}


def suggest_site_id(raw_input: object) -> dict:
    if not isinstance(raw_input, str):
        return {"ok": False, "kind": "reject", "reason": "input_not_string",
                "got": "undefined" if raw_input is None else type(raw_input).__name__}
    if len(raw_input) > MAX_INPUT_UTF16_UNITS:
        return {"ok": False, "kind": "reject", "reason": "input_too_long",
                "utf16Units": len(raw_input), "limit": MAX_INPUT_UTF16_UNITS}
    text = raw_input.strip(_TRIM)
    if text == "":
        return {"ok": False, "kind": "reject", "reason": "empty_input"}
    if _SCHEME.match(text):
        try:
            parts = urlsplit(text)
        except ValueError:
            return {"ok": False, "kind": "reject", "reason": "invalid_url"}
        if parts.scheme.lower() not in ("http", "https"):
            return {"ok": False, "kind": "reject", "reason": "unsupported_scheme",
                    "scheme": parts.scheme.lower() + ":"}
        try:
            parts.port  # 端口非法/越界时 urllib 会抛 ValueError；JS 的 new URL 同样拒绝
        except ValueError:
            return {"ok": False, "kind": "reject", "reason": "invalid_url"}
        if "@" in parts.netloc:
            return {"ok": False, "kind": "reject", "reason": "url_has_credentials"}
        if not parts.hostname:
            # 与 JS 对齐：WHATWG `new URL("http://")` 直接抛错，因此归为 invalid_url
            return {"ok": False, "kind": "reject", "reason": "invalid_url"}
        host = parts.hostname
        if ":" in host:  # 非方括号的 IPv6：urllib 去掉方括号，这里补回以对齐 URL.hostname
            try:
                host = f"[{ipaddress.IPv6Address(host).compressed.lower()}]"
            except ValueError:
                return {"ok": False, "kind": "reject", "reason": "invalid_hostname"}
        elif host.endswith("."):
            # WHATWG URL.hostname 保留末尾根标签点；按文档要求先去掉单个末尾点再做 PSL 解析
            if host.endswith(".."):
                return {"ok": False, "kind": "reject", "reason": "url_trailing_multiple_dots"}
            host = host[:-1]
            if host == "":
                return {"ok": False, "kind": "reject", "reason": "url_trailing_dot_only"}
        try:
            host = _to_ascii_host(host)
        except Reject as exc:
            return {"ok": False, "kind": "reject", "reason": exc.reason, **exc.extra}
        return _classify(host, "url", text)

    if re.search(r"\s", text):
        return {"ok": False, "kind": "reject", "reason": "bare_whitespace_in_host"}
    if re.search(r"[/?#@\\%]", text):
        return {"ok": False, "kind": "reject", "reason": "bare_contains_delimiter"}
    bracketed = text.startswith("[")
    if bracketed != text.endswith("]"):
        return {"ok": False, "kind": "reject", "reason": "bare_unbalanced_brackets"}
    if not bracketed and ":" in text:
        return {"ok": False, "kind": "reject", "reason": "bare_port_or_ipv6_not_allowed"}

    host = text
    if not bracketed and host.endswith("."):
        if host.endswith(".."):
            return {"ok": False, "kind": "reject", "reason": "bare_trailing_multiple_dots"}
        host = host[:-1]
        if host == "":
            return {"ok": False, "kind": "reject", "reason": "bare_trailing_dot_only"}
    if not bracketed:
        labels = host.split(".")
        if len(labels) > 1 and "" in labels:
            return {"ok": False, "kind": "reject", "reason": "bare_empty_label"}
        if any(len(label) > 63 for label in labels):
            return {"ok": False, "kind": "reject", "reason": "bare_label_too_long"}
    try:
        host = _to_ascii_host(host)
    except Reject as exc:
        return {"ok": False, "kind": "reject", "reason": exc.reason, **exc.extra}
    if host == "":
        return {"ok": False, "kind": "reject", "reason": "bare_empty_host"}
    return _classify(host, "bare", text)


def _main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("用法: python v05_domain.py <inputs.json> [output.json]", file=sys.stderr)
        return 2
    payload = json.loads(Path(argv[1]).read_text(encoding="utf-8-sig"))
    cases = payload["cases"] if isinstance(payload, dict) else payload
    results = []
    for case in cases:
        try:
            outcome = suggest_site_id(case.get("input"))
        except Exception as exc:  # 参考实现内部错误必须显式暴露，不静默
            outcome = {"ok": False, "kind": "reject", "reason": f"reference_error: {type(exc).__name__}: {exc}"}
        results.append({"id": case["id"], **outcome})
    out = {
        "implementation": "python-reference (urllib + idna + own PSL matcher)",
        "pslSnapshot": psl_snapshot_info(),
        "cases": results,
    }
    text = json.dumps(out, ensure_ascii=False, indent=2) + "\n"
    if len(argv) >= 3:
        Path(argv[2]).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv))
