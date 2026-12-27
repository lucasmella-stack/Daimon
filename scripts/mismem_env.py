"""Print misMEM's endpoint + auth from ~/.claude.json for the prod launcher.

Reads the user's Claude MCP config (the secret lives there, out of git) and emits
two lines — URL then the Authorization header value — so daimon.ps1 up can
set DAIMON_MISMEM_URL / DAIMON_MISMEM_AUTH for host-python. Prints nothing if no
Basic-auth misMEM server is configured.

Uses Python's json (last value wins) instead of PowerShell's ConvertFrom-Json,
which chokes on .claude.json keys that differ only in case (e.g. C:/ vs c:/).
"""

from __future__ import annotations

import json
import os
import sys


def main() -> int:
    path = os.path.join(os.path.expanduser("~"), ".claude.json")
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return 0
    server = (data.get("mcpServers") or {}).get("mismem") or {}
    url = server.get("url", "")
    auth = (server.get("headers") or {}).get("Authorization", "")
    if url and auth.startswith("Basic "):
        sys.stdout.write(url + "\n")
        sys.stdout.write(auth + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
