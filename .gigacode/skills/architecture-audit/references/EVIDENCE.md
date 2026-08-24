# Common Evidence Rules

Every inferred NODE or EDGE requires source evidence.

Minimum evidence fields:

```text
relative_path
file_hash
line_start
line_end
source_fragment_marker or fragment_hash
source_type
strength
analysis_unit_id
```

Evidence strength:

```text
STRONG
MEDIUM
WEAK
```

General ranking:

```text
runtime/deployment declaration
> executable/build identity
> runtime config
> application source
> API contract
> documentation
> naming similarity
```

Rules:

- exact source evidence > summary;
- multiple independent signals > one weak signal;
- documentation alone usually cannot confirm runtime architecture;
- naming similarity alone is never enough for a confirmed edge;
- evidence must support the exact fact, not only the general domain;
- unknown/review is valid when evidence is insufficient.
