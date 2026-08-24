#!/usr/bin/env python3
from __future__ import annotations
import json, sys
from pathlib import Path

def main() -> int:
    if len(sys.argv) < 3:
        print("usage: build_component_index.py <output.json> <candidate-file>...", file=sys.stderr); return 2
    nodes=[]; seen=set()
    for raw in sys.argv[2:]:
        data=json.loads(Path(raw).read_text(encoding="utf-8"))
        items=data if isinstance(data,list) else data.get("candidate_facts",[])
        for item in items:
            if item.get("kind") != "NODE": continue
            key=item.get("stable_key") or item.get("candidate_id")
            if not key or key in seen: continue
            seen.add(key); nodes.append({"stable_key":key,"name":item.get("name"),"node_type":item.get("node_type")})
    Path(sys.argv[1]).write_text(json.dumps({"components":nodes},ensure_ascii=False,indent=2),encoding="utf-8")
    print(f"components: {len(nodes)}"); return 0
if __name__ == "__main__": raise SystemExit(main())
