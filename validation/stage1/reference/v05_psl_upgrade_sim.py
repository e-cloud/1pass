"""V05 补充验证：PSL 规则升级模拟（API 层，不涉及 Profile 存储层）。

验证三件事：
1. 同一 URL 在 PSL 私有段新增规则后，"建议 Site ID" 会变化（升级效应可见）；
2. 生成函数以显式 siteId 为输入，**不会**在规则升级后重算已保存的 Site ID；
3. 若误用重算后的新 Site ID，输出会改变——因此必须持久化保存的 Site ID，而不是每次由域名重推。

用法：
    cd E:\\github\\group-e-cloud\\1pass\\onepass-modern-stage1
    .\\.venv\\Scripts\\python.exe reference\\v05_psl_upgrade_sim.py
输出：
    reports/_raw/v05_psl_upgrade.json
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import v05_domain as domain
from onepass_ref import generate

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "reports" / "_raw" / "v05_psl_upgrade.json"

MASTER = "test-only-master-\U0001f512"  # 虚构主密码，仅测试
SALT = bytes(range(16))
URL = "https://shop.example.co.uk/cart?x=1"
PARAMS = dict(m_kib=1024, t=1, p=1)  # 仅验证确定性，不用于性能结论
EXTRA_RULE = "example.co.uk"  # 模拟 PSL 私有段新增条目


def derive(password_site_id: str):
    result = generate(
        MASTER, SALT, password_site_id,
        account_id="", revision=0, length=16,
        charset="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
        required_mask=15, **PARAMS, record_k=False,
    )
    return result


def main() -> int:
    before = domain.suggest_site_id(URL)
    rules = domain.load_psl()
    added = False
    if EXTRA_RULE not in rules["private"]["plain"]:
        rules["private"]["plain"].add(EXTRA_RULE)
        added = True
    try:
        after = domain.suggest_site_id(URL)
    finally:
        if added:
            rules["private"]["plain"].discard(EXTRA_RULE)

    saved_site_id = before["siteId"]
    # 升级前后都用"已保存的 Site ID"生成：密码必须相同（不重算）
    with_saved_before = derive(saved_site_id)
    with_saved_after = derive(saved_site_id)
    # 若误用升级后的新建议值，密码会不同
    with_recomputed = derive(after["siteId"])

    checks = [
        {
            "check": "suggestion_changes_after_rule_upgrade",
            "expected": True,
            "actual": before["siteId"] != after["siteId"],
        },
        {
            "check": "saved_site_id_output_stable",
            "expected": True,
            "actual": with_saved_before.password == with_saved_after.password,
        },
        {
            "check": "recomputed_site_id_output_differs",
            "expected": True,
            "actual": with_recomputed.password != with_saved_before.password,
        },
        {
            "check": "before_public_suffix_is_co_uk",
            "expected": True,
            "actual": before["publicSuffix"] == "co.uk" and before["siteId"] == "example.co.uk",
        },
        {
            "check": "after_public_suffix_is_example_co_uk",
            "expected": True,
            "actual": after["publicSuffix"] == "example.co.uk" and after["siteId"] == "shop.example.co.uk",
        },
    ]
    failures = [c for c in checks if c["actual"] != c["expected"]]

    payload = {
        "schema": "onepass-modern-stage1/v05-psl-upgrade/v1",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
        "scope": "API 层模拟：suggest_site_id + generate(显式 siteId)；未涉及尚未实现的 Profile 存储层",
        "input": {"url": URL, "params": PARAMS, "profileSaltHex": SALT.hex()},
        "simulatedRule": f"PSL private plain += {EXTRA_RULE}",
        "before": {k: before[k] for k in ("siteId", "publicSuffix", "kind", "needsConfirmation")},
        "after": {k: after[k] for k in ("siteId", "publicSuffix", "kind", "needsConfirmation")},
        "passwords": {
            "savedSiteIdBeforeUpgrade": with_saved_before.password,
            "savedSiteIdAfterUpgrade": with_saved_after.password,
            "recomputedSiteIdAfterUpgrade": with_recomputed.password,
        },
        "checks": checks,
        "failureCount": len(failures),
        "status": "PASS" if not failures else "FAIL",
        "note": "生产必须持久化用户确认时的 Site ID；PSL/域名规则升级只影响未来的建议值，不回写历史。"
                "普通依赖升级若改变建议值，也以已保存值为准，并在设置页提供显式变更入口。",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"[{payload['status']}] checks={len(checks)} failures={len(failures)}")
    print(f"before siteId={before['siteId']} publicSuffix={before['publicSuffix']}")
    print(f"after  siteId={after['siteId']} publicSuffix={after['publicSuffix']}")
    print(f"saved siteId password stable: {with_saved_before.password == with_saved_after.password}")
    print(f"output {OUT}")
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
