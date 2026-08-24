# Context Management Rules

The agent must not load the entire repository into one prompt/context.

Use:

```text
Repository manifest
→ Analysis units
→ Context planner
→ Selected fragments
→ Per-unit artifacts
→ Global indexes
```

Priority:

```text
1. build/package manifests
2. deployment/runtime configs
3. application configs
4. entry points
5. integration code
6. relevant source
7. docs
```

Ignore/avoid by default:

```text
.git
node_modules
vendor
target
dist
build
coverage
generated
binaries
large fixtures
minified files
```

Conversation context is transient.

Persistent audit state must live in structured artifacts/checkpoints.

For large repositories:

- process unit-by-unit;
- persist each completed unit;
- build a compact global component index;
- analyze relationships after components;
- never depend on the model remembering earlier units;
- support resume from artifacts rather than conversation history.
