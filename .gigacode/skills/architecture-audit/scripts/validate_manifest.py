#!/usr/bin/env python3
from __future__ import annotations
import json, sys
from pathlib import Path

REQUIRED = {"audit_id", "functional_subsystem_id", "repository_root", "workspace"}

def main() -> int:
    if len(sys.argv) != 2:
        print("usage: validate_manifest.py <audit_manifest.json>", file=sys.stderr); return 2
    path=Path(sys.argv[1]).resolve()
    try: data=json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"invalid manifest: {exc}", file=sys.stderr); return 1
    missing=sorted(REQUIRED-data.keys())
    if missing:
        print("missing fields: "+", ".join(missing), file=sys.stderr); return 1
    root=Path(str(data["repository_root"])).expanduser()
    if not root.is_absolute() or not root.is_dir():
        print("repository_root must be an existing absolute directory", file=sys.stderr); return 1
    workspace=Path(str(data["workspace"])).expanduser()
    if not workspace.is_absolute():
        print("workspace must be absolute", file=sys.stderr); return 1
    print("manifest: ok"); return 0
if __name__ == "__main__": raise SystemExit(main())
