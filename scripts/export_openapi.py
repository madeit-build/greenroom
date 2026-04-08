#!/usr/bin/env python3
from __future__ import annotations

import json
from pathlib import Path

from agent_collab.main import app


def main() -> None:
    repo_root = Path(__file__).resolve().parents[1]
    output_path = repo_root / "docs" / "openapi.json"

    spec = app.openapi()
    spec.setdefault("info", {})
    spec["info"]["title"] = "agent-collab API"
    spec["info"]["version"] = "0.1.0"
    spec["info"]["description"] = (
        "OpenAPI description for the HTTP surface of the agent-collab FastAPI app. "
        "The WebSocket endpoint at /ws is intentionally outside this schema."
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(spec, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(output_path)


if __name__ == "__main__":
    main()
