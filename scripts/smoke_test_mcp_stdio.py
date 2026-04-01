#!/usr/bin/env python3
"""Legacy smoke test for the old Python MCP stdio path.

The supported MCP runtime is now the TypeScript SDK adapter in `ts-sdk-repro/`.
This script intentionally points maintainers at the new path instead of silently
testing the deprecated launcher.
"""

def main() -> int:
    print(
        "Deprecated: use `npm run smoke --prefix "
        "/Users/mattdeclercq/code/codex/agent-collab/ts-sdk-repro` "
        "to test the supported TypeScript MCP adapter.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
