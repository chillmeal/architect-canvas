# Working Specification: GitOps Audit

This document is the implementation-level specification for the current MVP. The authoritative architectural rules are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Objective

Create an immutable graph version for one persisted FP. The backend must always publish the persisted AS -> FP hierarchy and every GitOps inventory service. Relations are additive and cannot decide whether a service exists.

## Inputs

- A persisted FP with a repository path inside `REPOSITORY_ALLOWED_ROOTS`.
- A Git repository state captured at audit start.
- `stands/PROM/**/customize/*.yaml`, with `stands`, `PROM`, and `prom_etalon_vars` matched case-insensitively.
- An external `gigacode` executable available in `PATH` or configured by `AGENT_CLI_EXECUTABLE`.

## Deterministic Service Inventory

For each valid customize YAML create exactly one inventory service. Use identity precedence:

1. `releaseName`;
2. Helm release/name;
3. Deployment `metadata.name`;
4. customize filename stem.

Emit a warning for mismatching identity and filename. When the same identity occurs more than once, use `<namespace>/<identity>` as the stable service ID and emit `DUPLICATE_SERVICE_ID`. A malformed customize file is a warning. Missing PROM or zero valid services fails the audit.

Resolve an etalon config through an explicit etalon reference in customize YAML, otherwise `prom_etalon_vars/<service>.yaml`. A missing etalon config emits `ETALON_CONFIG_NOT_FOUND`; it must not remove the service.

## CLI Interaction Facts

Run one CLI analysis per service with available etalon YAML. The process receives no arguments. It receives the entire prompt on stdin, starts from repository root, and writes a result JSON file requested by the prompt. stdout/stderr are diagnostics and never parseable architecture input.

The only accepted result object is:

```text
service_id: known inventory service ID
facts: array of KAFKA_PRODUCE | KAFKA_CONSUME | SYNC_CALL | EXTERNAL_DEPENDENCY
warnings: string array
```

Every fact contains `resource_identifier` and evidence `{path, yaml_path, fragment}`. Sync calls additionally require `target_service_id`. Facts cannot describe nodes, hierarchy, graph IDs, or arbitrary source files.

CLI availability is checked at audit bootstrap. Missing executable, disabled CLI, timeout, non-zero exit, no result file, over-limit result, malformed JSON, invalid schema, or mismatched service ID is an error. Service-scoped analysis errors become warnings; a missing executable is always fatal.

## Fact Verification

Do not trust the agent's evidence. For each fact, the backend verifies:

1. the service is in this inventory;
2. evidence path is exactly its resolved etalon config;
3. dotted YAML path exists;
4. referenced YAML scalar equals `resource_identifier`;
5. supplied fragment exists in the source content.

The backend then creates stored evidence with real relative path, file SHA-256, line range, fragment SHA-256 and source type. Reject one bad fact with a concrete warning and keep all other valid facts.

## Relation Rules

- Kafka key is normalized `(broker_scope, topic)`.
- Connect each producer to every consumer with the same key.
- Never match topic-only values across brokers.
- Publish direct service-to-service `ASYNC_PUBLISH` with `protocol="Kafka"` and Kafka metadata; do not create topic nodes.
- Publish sync calls only if target is an inventory service.
- Create an external-system node only for a verified external dependency.
- Deduplicate relations before graph assembly.

## Publishing Rules

Build one graph with AS, FP, all inventory services, and containment edges. The graph validator must require the exact AS -> FP -> service hierarchy, endpoint existence, key uniqueness and acyclic containment. Invalid relations must be excluded before assembly. A relation-free graph is publishable with warnings.

Snapshot, audit, events and graph REST routes are existing interfaces. Do not change the database schema or public REST routes for this migration. Completed snapshots remain immutable; UI-hidden history is frontend-only.

## Required Checks

- Unit tests for inventory, etalon mapping, fact validation, relation resolution and CLI result handling.
- An integration test for a GitOps audit with hierarchy and direct Kafka edge.
- A fail-soft test: one service failure does not remove the other inventory services.
- API `pytest`, `ruff`, OpenAPI snapshot check, web tests, lint, typecheck and build.
