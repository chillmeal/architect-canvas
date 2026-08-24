#!/usr/bin/env python3
from __future__ import annotations
import json, sys
from pathlib import Path

def main() -> int:
    bad=0
    for raw in sys.argv[1:]:
        p=Path(raw)
        try: data=json.loads(p.read_text(encoding="utf-8"))
        except Exception as exc: print(f"{p}: invalid json: {exc}",file=sys.stderr); bad+=1; continue
        facts=data if isinstance(data,list) else data.get("candidate_facts",[])
        for i,fact in enumerate(facts):
            if fact.get("kind") in {"NODE","EDGE"} and not fact.get("evidence"):
                print(f"{p}: fact[{i}] has no evidence",file=sys.stderr); bad+=1
    return 1 if bad else 0
if __name__ == "__main__": raise SystemExit(main())
