"""Validate the stable release floor before either platform is built."""
import json
import re
import sys
from pathlib import Path


def stable(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value):
        raise ValueError("Expected a stable version such as 1.9.0")
    parts = tuple(map(int, value.split(".")))
    if max(parts) >= 2**64:
        raise ValueError("Invalid version component")
    return parts


def minimum_for(version, policy):
    if not isinstance(policy, dict) or set(policy) != {"minimumVersion"}:
        raise ValueError("Expected only minimumVersion in updater-policy.json")
    minimum = policy["minimumVersion"]
    if "-" in version.partition("+")[0]:
        return "-"  # Prereleases never issue or revoke an update requirement.
    target = stable(version)
    if minimum is None:
        return "-"
    if stable(minimum) > target:
        raise ValueError("minimumVersion cannot exceed the release version")
    return minimum


if __name__ == "__main__":
    policy = json.loads(Path("updater-policy.json").read_text(encoding="utf-8"))
    print("minimum=" + minimum_for(sys.argv[1], policy))
