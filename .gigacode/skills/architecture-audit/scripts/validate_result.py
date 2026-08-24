#!/usr/bin/env python3
from __future__ import annotations
import json, sys
from pathlib import Path

def main() -> int:
    if len(sys.argv)!=2: print("usage: validate_result.py <agent_result.json>",file=sys.stderr); return 2
    try: data=json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    except Exception as exc: print(f"invalid result: {exc}",file=sys.stderr); return 1
    if not isinstance(data,dict): print("result must be an object",file=sys.stderr); return 1
    forbidden={"graph_snapshot","published_graph","database_write"}&data.keys()
    if forbidden: print("agent result contains backend-owned fields: "+", ".join(sorted(forbidden)),file=sys.stderr); return 1
    print("agent result: ok"); return 0
if __name__ == "__main__": raise SystemExit(main())
