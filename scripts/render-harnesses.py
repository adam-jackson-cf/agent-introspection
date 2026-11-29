from __future__ import annotations

import sys

from lib.harness_render import HARNESSES_MODULE, render_harnesses


def main(argv: list[str]) -> int:
    text = render_harnesses()
    if "--check" in argv:
        if HARNESSES_MODULE.exists() and HARNESSES_MODULE.read_text(encoding="utf-8") == text:
            return 0
        print(f"{HARNESSES_MODULE.name} is out of date; run scripts/render-harnesses.py")
        return 1
    HARNESSES_MODULE.write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
