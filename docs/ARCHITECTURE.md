# Architecture Visualizer: GitOps and GigaCode CLI

Status: MVP architecture contract

## Purpose

The application audits one local repository for one functional subsystem (FP) and publishes an immutable architecture graph version. The persisted business hierarchy is:

```text
Automated system (AS)
└── Functional subsystem (FP)
    ├── Service
    ├── Service
    └── Service
```

The backend owns AS, FP, service existence, containment and graph publication. `gigacode` is an external assistant that may propose only narrowly scoped interaction facts. It is never a source of truth for nodes, hierarchy, or a ready graph.

```text
Agent proposes.
Backend verifies.
Backend owns the graph.
```

## Boundaries

The backend contains FastAPI routes, the in-memory MVP audit queue, safe repository and Git access, GitOps discovery, GigaCode CLI boundary, graph validation, and SQLite persistence. The frontend starts audits, loads immutable graph versions, and renders the canvas. It never receives CLI credentials or invokes `gigacode`.

There is no remote model-provider runtime, model selection, token budget, or second model validator. Existing REST routes and database schema remain compatible; graph and audit summaries are stored in existing JSON columns.

## Audit Pipeline

1. The API validates a configured local repository and records its Git state.
2. The worker verifies that the GigaCode CLI is enabled and executable.
3. `GitOpsInventoryLoader` safely finds `stands/PROM/**/customize/*.yaml`, case-insensitively for `stands` and `PROM`.
4. Inventory deterministically derives one service for every valid customize file. Identity precedence is `releaseName`, Helm release/name, Deployment name, then filename stem. Duplicate names receive a namespace-qualified stable key.
5. `EtalonConfigResolver` finds the service configuration from an explicit customize reference or `prom_etalon_vars/<service>.yaml`, also case-insensitively. A missing etalon config leaves the service in inventory and emits `ETALON_CONFIG_NOT_FOUND`.
6. Each available etalon config is sent to GigaCode with bounded concurrency. The prompt contains one known service, namespace, its etalon YAML, minimal deployment context, and a temporary result-file path.
7. The agent writes strict JSON interaction facts to that file. stdout/stderr are diagnostics only.
8. `YamlFactValidator` verifies every fact against the allowed etalon YAML path, dotted YAML path, scalar value and exact fragment. The backend constructs file hash, line range and fragment hash evidence itself.
9. `resolve_relations` deterministically resolves Kafka and direct service relations.
10. `GraphAssembler` creates AS -> FP -> all inventory services and publishes the snapshot only after structural validation.

An audit with no valid relations is still useful: it publishes AS, FP and every inventory service with `COMPLETED_WITH_WARNINGS`. One invalid fact or a failure for one service only produces a warning. Hard failures are unavailable repository, invalid PROM layout, zero inventory, disabled/missing CLI, CLI bootstrap failure, persistence failure, or structural graph rejection.

## GigaCode CLI Contract

Configuration:

```dotenv
AGENT_CLI_ENABLED=true
AGENT_CLI_EXECUTABLE=gigacode
AGENT_CLI_TIMEOUT_SECONDS=120
AGENT_CLI_MAX_CONCURRENCY=1
AGENT_CLI_MAX_RESULT_BYTES=1048576
```

`gigacode` is a workstation prerequisite. It is not bundled, downloaded, or run by the frontend. The runner starts it with no command-line arguments and the audited repository as `cwd`. The complete prompt is passed through stdin. The prompt specifies an absolute temporary JSON result-file path.

The result has this strict shape:

```json
{
  "service_id": "payments",
  "facts": [
    {
      "kind": "KAFKA_PRODUCE",
      "resource_identifier": "payments.created",
      "broker_scope": "cluster-a",
      "evidence": {
        "path": "prom_etalon_vars/payments.yaml",
        "yaml_path": "kafka.topic",
        "fragment": "topic: payments.created"
      }
    }
  ],
  "warnings": []
}
```

Allowed fact kinds are `KAFKA_PRODUCE`, `KAFKA_CONSUME`, `SYNC_CALL`, and `EXTERNAL_DEPENDENCY`. Facts cannot contain nodes, hierarchy, IDs for graph entities, or arbitrary evidence paths.

Executable absence, timeout, non-zero exit, a missing/oversized result file, malformed JSON, a schema violation, or a mismatching `service_id` is a CLI failure. At audit bootstrap the missing executable is fatal. Failures after individual service work began are recorded per service and do not discard other inventory services.

Cancellation terminates the child process. Concurrency is bounded by `AGENT_CLI_MAX_CONCURRENCY`; default is one.

## GitOps Inventory and Evidence

Only repository-relative files under the configured safe repository root are considered. Symlink escape and path traversal are rejected by the existing path-safety boundary. YAML is parsed with `yaml.safe_load`; malformed customize files are warnings. A missing or unreadable `PROM` tree, or zero valid services, is fatal.

Every inventory service has a stable key and evidence from its customize file. Service nodes exist even when their etalon file is absent or the agent fails. Stored evidence uses the actual relative repository path, SHA-256 of the complete file, line range, fragment hash, source type and analysis-unit ID.

For every agent fact, validation requires:

- its service is in this audit's inventory;
- its evidence path equals the resolved service etalon path;
- its dotted `yaml_path` exists;
- the addressed YAML scalar equals `resource_identifier`;
- its fragment appears in that etalon content.

Rejected facts are excluded individually and reported in the audit summary. Validators are not weakened to make a graph publish.

## Relations

Kafka uses normalized `(broker_scope, topic)` keys. Every producer is connected to every consumer with the same key. Equal topics with different brokers never match. Published edges are direct service-to-service `ASYNC_PUBLISH` relations with `protocol="Kafka"`, `transport="Kafka"`, topic and broker metadata. A topic is not a canvas node.

`SYNC_CALL` is published only when the target is an inventory service. An unresolved target produces a warning. `EXTERNAL_DEPENDENCY` creates a confirmed external-system dependency with verified evidence. Relations are deduplicated before graph assembly.

## Graph and History

Each successful audit creates one immutable `GraphSnapshot`. The graph contains exactly one AS and one FP for the audit, a deterministic `CONTAINS` edge AS -> FP, and a `CONTAINS` edge from FP to every service and inferred external dependency. Services and edges use audit-prefixed deterministic UUIDs so snapshots cannot collide.

`GraphLevelValidator` checks unique keys and edges, existing endpoints, containment parent constraints, containment cycles, and the required GitOps hierarchy. It explicitly permits direct Kafka service-to-service `ASYNC_PUBLISH` edges only when their transport metadata is `Kafka`.

Published snapshots are never mutated. Manual changes remain graph revisions. The existing REST audit and graph routes expose old and new versions without a database migration.

## Failure and Diagnostics

Audit summaries record inventory service count, resolved etalon configs, agent successes/failures, raw facts, validated facts, rejected facts, resolved relations, published nodes and edges, graph issues, and warnings. Stage events use the existing audit stages for scanning, discovery, analysis, deterministic validation, assembly and persistence.

Hard pipeline errors make the audit `FAILED`. A graph with warnings but valid structure becomes `COMPLETED_WITH_WARNINGS`. A fully validated graph with no warnings becomes `COMPLETED`.

## Testing

Automated tests never run real GigaCode or access a network. They inject `FakeCliAgentRunner` at the CLI boundary. Coverage includes inventory identity/duplicates, etalon resolution, CLI result-file behavior, YAML evidence rejection, Kafka broker separation, direct relation resolution, fail-soft service failures, deterministic hierarchy, repeated snapshots, API persistence and the existing web graph loading contract.

Before merge run API tests, ruff, OpenAPI snapshot check, web tests, lint, typecheck and build.
