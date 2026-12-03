from __future__ import annotations

import json
import re
from pathlib import Path

_TRAILING_COMMA = re.compile(r",(\s*[}\]])")


class BunLockError(ValueError):
    __slots__ = ()


def read_bun_lock(path: Path) -> dict[str, object]:
    try:
        data = json.loads(_TRAILING_COMMA.sub(r"\1", path.read_text(encoding="utf-8")))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise BunLockError(f"cannot read {path}: {error}") from error
    if not isinstance(data, dict):
        raise BunLockError(f"{path} is not a JSON object")
    return {str(key): value for key, value in data.items()}
