"""OnePass Modern v0.2.1 Stage 1 独立参考实现（仅测试/黄金向量用途）。

本模块严格按《OnePass Modern Technical Design v0.2.1 Final》§5、§6.3 的候选规范实现：
  K = Argon2id(UTF8(NFC(masterPassword)), profileSalt, m, t, p, 32)
  B_i = HMAC-SHA256(K, U32(i) || Label || 0x00 || Context || U32(L_bits))
  采样 = 字节拒绝采样 + 整串必含规则筛选

约定：
- U32(x)：4 字节无符号大端；LP(b)：U32(len(b)) || b；BYTE(x)：单字节
- 计数器从 1 开始，每块 32 字节，L_bits 固定 8_388_608（即 1 MiB / 32768 块）
- 本文件是 Python 侧独立实现（argon2-cffi 绑定官方 C 参考实现 + hashlib/hmac），
  不进入前端、不用于真实账户；只有测试向量可以记录派生密钥 K。

错误语义（§5.5）：
- INVALID_INPUT      文本/整数/Salt 编码不符合规范
- INVALID_POLICY     字符集或必含策略非法/不可满足（KDF 前拒绝）
- POLICY_EXHAUSTED   合法策略的候选/字节预算耗尽，携带 reason=attempt_limit|byte_limit
- KDF_UNAVAILABLE / KDF_FAILED  环境不支持或计算失败

状态：DRAFT（未冻结）。协议标签带 -draft 语义，禁止当作已发布协议。
"""
from __future__ import annotations

import hashlib
import hmac
import unicodedata
from dataclasses import dataclass, field
from typing import Iterator, Optional

from argon2 import low_level as _argon2_ll

# ---------------------------------------------------------------------------
# 协议常量（§5.3 / §5.4 / §6.3）
# ---------------------------------------------------------------------------
PROTOCOL_ID = "onepass-modern-v1"  # 正式 V1 协议标识（2026-12-14 冻结）
PROTOCOL_DRAFT_ID = "onepass-modern-v1-draft"  # 历史研发标识，仅旧向量/历史证据使用
LABEL_TEXT = "onepass-modern-v1/password-stream"
LABEL = LABEL_TEXT.encode("utf-8")

L_BITS = 8_388_608                 # 候选流预算（bit）
STREAM_MAX_BYTES = L_BITS // 8     # 1_048_576 字节
BLOCK_BYTES = 32
MAX_ATTEMPTS = 4096

MAX_MASTER_RAW_UTF16_UNITS = 16384
MAX_MASTER_BYTES = 4096
MAX_ID_RAW_UTF16_UNITS = 4096
MAX_ID_BYTES = 1024
LENGTH_MIN, LENGTH_MAX = 1, 128
MASKS = 0x0F

#: §5.4 预设（仅 UI 快捷填充；派生一律使用完整有序字符集字符串）
PRESETS = {
    "digits": "0123456789",
    "alphanumeric": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
    "common72": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
    "ascii94": "".join(chr(c) for c in range(0x21, 0x7F)),
}

#: 字符类别（互斥）：bit0 小写、bit1 大写、bit2 数字、bit3 符号
CLASS_CHARS = (
    frozenset("abcdefghijklmnopqrstuvwxyz"),
    frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZ"),
    frozenset("0123456789"),
    frozenset(chr(c) for c in range(0x21, 0x7F)) - frozenset("abcdefghijklmnopqrstuvwxyz")
    - frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZ") - frozenset("0123456789"),
)


class OnePassError(Exception):
    """带稳定错误码的协议错误。"""

    def __init__(self, code: str, detail: str = "", **extra: object) -> None:
        self.code = code
        self.detail = detail
        self.extra = extra
        super().__init__(f"{code}: {detail}" if detail else code)


# ---------------------------------------------------------------------------
# 基础编码（§5.3）
# ---------------------------------------------------------------------------
def u32(value: int) -> bytes:
    """4 字节无符号大端编码。"""
    if not 0 <= value <= 0xFFFFFFFF:
        raise OnePassError("INVALID_INPUT", f"u32 out of range: {value}")
    return value.to_bytes(4, "big")


def byte(value: int) -> bytes:
    """单字节编码。"""
    if not 0 <= value <= 0xFF:
        raise OnePassError("INVALID_INPUT", f"byte out of range: {value}")
    return bytes((value,))


def lp(data: bytes) -> bytes:
    """长度前缀编码：U32(len) || data。"""
    return u32(len(data)) + data


# ---------------------------------------------------------------------------
# 输入规范与 Unicode 处理（§5.2）
# ---------------------------------------------------------------------------
def utf16_units(text: str) -> int:
    """返回字符串的 UTF-16 码元数（星面字符算 2 个，孤立代理项也按原样计数）。"""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def has_unpaired_surrogate(text: str) -> bool:
    """检测不成对代理项（Python 中只可能来自显式构造或 JSON 解析）。"""
    return any(0xD800 <= ord(ch) <= 0xDFFF for ch in text)


def normalize_text(value: object, field: str, raw_limit: int, byte_limit: int,
                   allow_empty: bool) -> tuple[str, bytes]:
    """处理顺序：类型 → 原始 UTF-16 码元限额 → 拒绝不成对代理项 → NFC → UTF-8 → 字节限额。"""
    if not isinstance(value, str):
        raise OnePassError("INVALID_INPUT", f"{field}: not a string")
    if not allow_empty and value == "":
        raise OnePassError("INVALID_INPUT", f"{field}: empty")
    raw_units = utf16_units(value)
    if raw_units > raw_limit:
        raise OnePassError("INVALID_INPUT", f"{field}: raw UTF-16 units {raw_units} > {raw_limit}")
    if has_unpaired_surrogate(value):
        raise OnePassError("INVALID_INPUT", f"{field}: unpaired surrogate")
    nfc = unicodedata.normalize("NFC", value)
    encoded = nfc.encode("utf-8")
    if len(encoded) > byte_limit:
        raise OnePassError("INVALID_INPUT", f"{field}: UTF-8 bytes {len(encoded)} > {byte_limit}")
    return nfc, encoded


def require_int(value: object, field: str, lo: int, hi: int) -> int:
    """严格整数校验：拒绝 bool、浮点、字符串及越界。"""
    if isinstance(value, bool) or not isinstance(value, int):
        raise OnePassError("INVALID_INPUT", f"{field}: not an integer")
    if not lo <= value <= hi:
        raise OnePassError("INVALID_INPUT", f"{field}: out of range {value}")
    return value


# ---------------------------------------------------------------------------
# Argon2id（§5.1）
# ---------------------------------------------------------------------------
def argon2id_raw(password: bytes, salt: bytes, m_kib: int, t: int, p: int,
                 hash_len: int = 32) -> bytes:
    """调用 argon2-cffi 低层绑定（官方 C 参考实现）计算原始 Argon2id 输出。

    secret/associated-data 均为空；version=0x13；不把输出转 HEX 再当 HMAC key。
    """
    try:
        return _argon2_ll.hash_secret_raw(
            secret=password,
            salt=salt,
            time_cost=t,
            memory_cost=m_kib,
            parallelism=p,
            hash_len=hash_len,
            type=_argon2_ll.Type.ID,
            version=0x13,
        )
    except Exception as exc:  # pragma: no cover - 环境相关
        raise OnePassError("KDF_FAILED", str(exc)) from exc


def argon2_ctx_raw(password: bytes, salt: bytes, secret: bytes, ad: bytes,
                   m_kib: int, t: int, p: int, hash_len: int = 32,
                   argon_type: int = 2, version: int = 0x13) -> bytes:
    """直接调用 argon2_ctx，仅用于 RFC 9106 标准向量（secret/AD 非空）。

    argon_type: 0=Argon2d, 1=Argon2i, 2=Argon2id（与 lib.Argon2_* 一致）。
    """
    ffi = _argon2_ll.ffi
    lib = _argon2_ll.lib
    out = ffi.new("uint8_t[]", hash_len)
    pwd_buf = ffi.new("uint8_t[]", password)
    salt_buf = ffi.new("uint8_t[]", salt)
    secret_buf = ffi.new("uint8_t[]", secret) if secret else ffi.NULL
    ad_buf = ffi.new("uint8_t[]", ad) if ad else ffi.NULL

    ctx = ffi.new("struct Argon2_Context *")
    ctx.out = out
    ctx.outlen = hash_len
    ctx.pwd = pwd_buf
    ctx.pwdlen = len(password)
    ctx.salt = salt_buf
    ctx.saltlen = len(salt)
    ctx.secret = secret_buf
    ctx.secretlen = len(secret) if secret else 0
    ctx.ad = ad_buf
    ctx.adlen = len(ad) if ad else 0
    ctx.t_cost = t
    ctx.m_cost = m_kib
    ctx.lanes = p
    ctx.threads = p
    ctx.version = version
    ctx.allocate_cbk = ffi.NULL
    ctx.free_cbk = ffi.NULL
    ctx.flags = 0

    rv = lib.argon2_ctx(ctx, argon_type)
    if rv != lib.ARGON2_OK:
        raise OnePassError("KDF_FAILED", f"argon2_ctx rv={rv}: {_argon2_ll.error_to_str(rv)}")
    return bytes(ffi.buffer(out, hash_len))


# ---------------------------------------------------------------------------
# Counter Mode 流（§5.3）
# ---------------------------------------------------------------------------
def build_context(site_id_bytes: bytes, account_id_bytes: bytes, revision: int,
                  length: int, charset_bytes: bytes, required_mask: int) -> bytes:
    """Context = LP(siteId) || LP(accountId) || U32(revision) || U32(length) || LP(charset) || BYTE(mask)。"""
    return (
        lp(site_id_bytes)
        + lp(account_id_bytes)
        + u32(revision)
        + u32(length)
        + lp(charset_bytes)
        + byte(required_mask)
    )


def hmac_block(key: bytes, counter: int, context: bytes) -> bytes:
    """B_i = HMAC-SHA256(K, U32(i) || Label || 0x00 || Context || U32(L_bits))。"""
    message = u32(counter) + LABEL + b"\x00" + context + u32(L_BITS)
    return hmac.new(key, message, hashlib.sha256).digest()


def counter_stream(key: bytes, context: bytes) -> Iterator[bytes]:
    """按需产生 32 字节块，计数从 1 开始，不预分配 1 MiB。"""
    counter = 1
    while True:
        yield hmac_block(key, counter, context)
        counter += 1


# ---------------------------------------------------------------------------
# 采样与策略（§5.4）
# ---------------------------------------------------------------------------
def sampling_limit(charset_size: int) -> int:
    """limit = floor(256/N)*N。"""
    if not 2 <= charset_size <= 94:
        raise OnePassError("INVALID_POLICY", f"charset size {charset_size} out of 2..94")
    return (256 // charset_size) * charset_size


def validate_charset(charset: object) -> str:
    """完整有序、不重复、ASCII 0x21–0x7E、2–94 字符。"""
    if not isinstance(charset, str):
        raise OnePassError("INVALID_POLICY", "charset: not a string")
    if not 2 <= len(charset) <= 94:
        raise OnePassError("INVALID_POLICY", f"charset: length {len(charset)} out of 2..94")
    seen = set()
    for ch in charset:
        code = ord(ch)
        if not 0x21 <= code <= 0x7E:
            raise OnePassError("INVALID_POLICY", f"charset: char U+{code:04X} is not ASCII 0x21-0x7E")
        if ch in seen:
            raise OnePassError("INVALID_POLICY", f"charset: duplicate char U+{code:04X}")
        seen.add(ch)
    return charset


def validate_policy(charset: str, length: int, required_mask: int) -> None:
    """必含类别必须存在，长度不少于必含类别数。"""
    if isinstance(required_mask, bool) or not isinstance(required_mask, int) \
            or not 0 <= required_mask <= MASKS:
        raise OnePassError("INVALID_POLICY", f"requiredMask out of range: {required_mask!r}")
    required_bits = [bit for bit in range(4) if required_mask & (1 << bit)]
    if length < len(required_bits):
        raise OnePassError("INVALID_POLICY",
                           f"length {length} < required classes {len(required_bits)}")
    charset_set = set(charset)
    for bit in required_bits:
        if not (charset_set & CLASS_CHARS[bit]):
            raise OnePassError("INVALID_POLICY",
                               f"charset lacks class bit{bit} required by mask {required_mask}")


def satisfies(password: str, required_mask: int) -> bool:
    """检查密码是否满足必含类别掩码。"""
    if required_mask == 0:
        return True
    for bit in range(4):
        if required_mask & (1 << bit):
            if not any(ch in CLASS_CHARS[bit] for ch in password):
                return False
    return True


class ByteBudget:
    """字节源包装：硬性 1 MiB 预算，禁止读取预算之外字节。"""

    def __init__(self, iterator: Iterator[int], max_bytes: int = STREAM_MAX_BYTES) -> None:
        self._it = iterator
        self.max_bytes = max_bytes
        self.used = 0
        self._exhausted = False

    def next_byte(self) -> int:
        if self.used >= self.max_bytes:
            raise OnePassError("POLICY_EXHAUSTED", "byte budget reached", reason="byte_limit",
                               bytes_consumed=self.used)
        try:
            value = next(self._it)
        except StopIteration as exc:
            raise OnePassError("POLICY_EXHAUSTED", "byte source exhausted", reason="byte_limit",
                               bytes_consumed=self.used) from exc
        if isinstance(value, bytes):
            raise OnePassError("INVALID_INPUT", "byte source must yield ints")
        self.used += 1
        return value


@dataclass
class SampleResult:
    password: str
    attempts: int
    bytes_consumed: int


def sample_password(source: ByteBudget, length: int, charset: str,
                    required_mask: int, max_attempts: int = MAX_ATTEMPTS) -> SampleResult:
    """字节拒绝采样 + 整串规则筛选；整串失败丢弃并继续消费同一流。"""
    n = len(charset)
    limit = sampling_limit(n)
    attempts = 0
    while attempts < max_attempts:
        attempts += 1
        chars = []
        while len(chars) < length:
            raw = source.next_byte()
            if raw < limit:
                chars.append(charset[raw % n])
        candidate = "".join(chars)
        if satisfies(candidate, required_mask):
            return SampleResult(candidate, attempts, source.used)
    raise OnePassError("POLICY_EXHAUSTED", "attempt budget reached", reason="attempt_limit",
                       bytes_consumed=source.used, attempts=attempts)


# ---------------------------------------------------------------------------
# 完整生成流程（§5）
# ---------------------------------------------------------------------------
@dataclass
class Derivation:
    """一次生成的全部中间值。仅测试向量允许记录 K；真实运行禁止。"""
    protocol_id: str
    params: dict
    normalized: dict
    master_password_utf8: bytes
    profile_salt: bytes
    k: bytes
    label: bytes
    context: bytes
    first_block: bytes
    stream_digest: str
    password: str
    attempts: int
    bytes_consumed: int
    extras: dict = field(default_factory=dict)


def generate(master_password: object, profile_salt: bytes, site_id: object,
             account_id: object = "", revision: int = 0, length: int = 16,
             charset: object = PRESETS["common72"], required_mask: int = 15,
             m_kib: int = 65536, t: int = 3, p: int = 1,
             record_k: bool = True) -> Derivation:
    """候选协议端到端生成；任何失败都抛 OnePassError，不返回降级结果。"""
    # 1) 输入校验（类型/限额/Unicode），不触碰 KDF
    master_nfc, master_bytes = normalize_text(
        master_password, "masterPassword", MAX_MASTER_RAW_UTF16_UNITS, MAX_MASTER_BYTES,
        allow_empty=False)
    site_nfc, site_bytes = normalize_text(
        site_id, "siteId", MAX_ID_RAW_UTF16_UNITS, MAX_ID_BYTES, allow_empty=False)
    account_nfc, account_bytes = normalize_text(
        account_id, "accountId", MAX_ID_RAW_UTF16_UNITS, MAX_ID_BYTES, allow_empty=True)
    revision_v = require_int(revision, "revision", 0, 0xFFFFFFFF)
    length_v = require_int(length, "length", LENGTH_MIN, LENGTH_MAX)
    charset_v = validate_charset(charset)
    if isinstance(profile_salt, str):
        raise OnePassError("INVALID_INPUT", "profileSalt: must be bytes, decode Base64url first")
    if not isinstance(profile_salt, (bytes, bytearray)):
        raise OnePassError("INVALID_INPUT", "profileSalt: not bytes")
    salt = bytes(profile_salt)
    if len(salt) != 16:
        raise OnePassError("INVALID_INPUT", f"profileSalt: {len(salt)} bytes, expected 16")
    for name, val, lo in (("m_kib", m_kib, 8), ("t", t, 1), ("p", p, 1)):
        if isinstance(val, bool) or not isinstance(val, int) or val < lo:
            raise OnePassError("INVALID_INPUT", f"{name}: invalid {val!r}")
    # 2) 策略校验（仍在 KDF 之前）
    validate_policy(charset_v, length_v, required_mask)

    # 3) KDF
    k = argon2id_raw(master_bytes, salt, m_kib, t, p, 32)

    # 4) Context 与流
    context = build_context(site_bytes, account_bytes, revision_v, length_v,
                            charset_v.encode("utf-8"), required_mask)
    blocks = counter_stream(k, context)
    flat = iter(())  # 占位，下面用生成器逐块展开

    def byte_iter() -> Iterator[int]:
        for block in blocks:
            for b in block:
                yield b

    budget = ByteBudget(byte_iter(), STREAM_MAX_BYTES)
    result = sample_password(budget, length_v, charset_v, required_mask)

    # 5) 记录首批块与流摘要（测试证据；摘要只覆盖已消费前缀）
    first_block = hmac_block(k, 1, context)
    consumed_blocks = (result.bytes_consumed + 31) // 32
    stream_prefix = b"".join(hmac_block(k, i, context) for i in range(1, consumed_blocks + 1))
    stream_prefix = stream_prefix[: result.bytes_consumed]
    stream_digest = hashlib.sha256(stream_prefix).hexdigest()

    return Derivation(
        protocol_id=PROTOCOL_ID,
        params={"m_kib": m_kib, "t": t, "p": p, "hash_len": 32},
        normalized={
            "masterPasswordNfc": master_nfc,
            "siteIdNfc": site_nfc,
            "accountIdNfc": account_nfc,
            "revision": revision_v,
            "length": length_v,
            "charset": charset_v,
            "requiredMask": required_mask,
        },
        master_password_utf8=master_bytes,
        profile_salt=salt,
        k=k if record_k else b"",
        label=LABEL,
        context=context,
        first_block=first_block,
        stream_digest=stream_digest,
        password=result.password,
        attempts=result.attempts,
        bytes_consumed=result.bytes_consumed,
    )


# ---------------------------------------------------------------------------
# Base64url 与 Profile 指纹（§6.1 / §6.3）
# ---------------------------------------------------------------------------
_B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"


def b64url_encode(data: bytes) -> str:
    """规范无填充 Base64url。"""
    import base64
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def b64url_decode_strict(text: object) -> bytes:
    """只接受合法字符与确切解码长度；重新编码必须与输入一致。"""
    import base64
    if not isinstance(text, str):
        raise OnePassError("INVALID_INPUT", "base64url: not a string")
    if any(ch not in _B64URL_ALPHABET for ch in text):
        raise OnePassError("INVALID_INPUT", "base64url: illegal character")
    if len(text) % 4 == 1:
        raise OnePassError("INVALID_INPUT", "base64url: impossible length")
    padded = text + "=" * (-len(text) % 4)
    try:
        data = base64.urlsafe_b64decode(padded.encode("ascii"))
    except Exception as exc:
        raise OnePassError("INVALID_INPUT", f"base64url: {exc}") from exc
    if b64url_encode(data) != text:
        raise OnePassError("INVALID_INPUT", "base64url: non-canonical encoding")
    return data


def profile_bytes(protocol: str, salt: bytes, domain_rule: str, length: int,
                  charset: str, required_mask: int) -> bytes:
    """§6.3 二进制 Profile 结构（复用 LP/U32/BYTE）。"""
    return (
        lp("onepass-profile-fingerprint-v1".encode("utf-8"))
        + lp(protocol.encode("utf-8"))
        + lp(salt)
        + lp(domain_rule.encode("utf-8"))
        + u32(length)
        + lp(charset.encode("utf-8"))
        + byte(required_mask)
    )


def profile_fingerprint(protocol: str, salt: bytes, domain_rule: str, length: int,
                        charset: str, required_mask: int) -> str:
    """SHA-256 前 12 个大写 HEX，显示为 XXXX-XXXX-XXXX。"""
    digest = hashlib.sha256(profile_bytes(protocol, salt, domain_rule, length,
                                          charset, required_mask)).hexdigest().upper()
    short = digest[:12]
    return f"{short[0:4]}-{short[4:8]}-{short[8:12]}"
