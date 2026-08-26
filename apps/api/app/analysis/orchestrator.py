from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from uuid import NAMESPACE_URL, uuid4, uuid5

from app.analysis.gitops import (
    EtalonConfigResolver,
    GitOpsInventoryLoader,
    ResolvedEtalonConfig,
    ResolvedRelation,
    ServiceInventory,
    ValidatedInteractionFact,
    YamlFactValidator,
    build_file_evidence,
    resolve_relations,
)
from app.contracts.graph import Evidence, GraphEdge, GraphNode, ValidationIssue
from app.core.config import AppConfig
from app.domain.enums import (
    AuditStageName,
    AuditStatus,
    EdgeType,
    EntityOrigin,
    EvidenceSourceType,
    NodeType,
    ValidationState,
)
from app.graph.assembler import GraphAssembler, GraphAssemblyInput, GraphAssemblyResult
from app.infrastructure.agent_cli import (
    CliAgentError,
    CliAgentRequest,
    CliAgentRunner,
    CliExecutableMissingError,
    CliInteractionFacts,
    GigaCodeCliRunner,
)
from app.infrastructure.queue.in_memory import AuditCancellationToken
from app.infrastructure.repository.file_reader import SafeFileReader

StageCallback = Callable[[AuditStatus, AuditStageName, dict[str, object]], None]


@dataclass(frozen=True)
class AuditScope:
    automated_system_id: str | None
    automated_system_name: str | None
    functional_subsystem_id: str
    functional_subsystem_name: str


@dataclass(frozen=True)
class AuditPipelineResult:
    assembly: GraphAssemblyResult
    inventory_count: int
    configured_service_count: int
    analyzed_service_count: int
    failed_agent_service_count: int
    raw_fact_count: int
    validated_fact_count: int
    rejected_fact_count: int
    resolved_relation_count: int
    warnings: tuple[str, ...]
    issues: tuple[ValidationIssue, ...]


class AuditOrchestrator:
    def __init__(self, *, config: AppConfig, agent_runner: CliAgentRunner) -> None:
        self._config = config
        self._agent_runner = agent_runner

    async def run(
        self,
        *,
        project_id: str,
        audit_id: str,
        repository_state_id: str,
        repository_root: str | None,
        scope: AuditScope,
        cancellation_token: AuditCancellationToken,
        on_stage: StageCallback,
    ) -> AuditPipelineResult:
        self._stage(on_stage, cancellation_token, AuditStatus.SCANNING, AuditStageName.SCANNING, {})
        if repository_root is None:
            raise RuntimeError("Repository root is missing for audit")
        if not self._config.agent_cli_enabled:
            raise CliExecutableMissingError("AGENT_CLI_ENABLED must be true to run an audit")
        if isinstance(self._agent_runner, GigaCodeCliRunner):
            self._agent_runner.ensure_available()

        root = Path(repository_root)
        inventory = GitOpsInventoryLoader(root).load()
        warnings = list(inventory.warnings)
        self._stage(
            on_stage,
            cancellation_token,
            AuditStatus.DISCOVERING,
            AuditStageName.DISCOVERING,
            {"inventory_service_count": len(inventory.services)},
        )

        etalon_resolver = EtalonConfigResolver(root)
        configs = tuple(etalon_resolver.resolve(service) for service in inventory.services)
        warnings.extend(config.warning for config in configs if config.warning)
        available_configs = tuple(config for config in configs if config.available)

        self._stage(
            on_stage,
            cancellation_token,
            AuditStatus.ANALYZING,
            AuditStageName.ANALYZING,
            {
                "inventory_service_count": len(inventory.services),
                "etalon_config_count": len(available_configs),
            },
        )
        outputs, agent_warnings = await self._analyze_services(
            root=root,
            configs=available_configs,
            cancellation_token=cancellation_token,
        )
        warnings.extend(agent_warnings)

        self._stage(
            on_stage,
            cancellation_token,
            AuditStatus.VALIDATING,
            AuditStageName.DETERMINISTIC_VALIDATION,
            {"raw_fact_count": sum(len(output.facts) for output in outputs)},
        )
        fact_validator = YamlFactValidator(root)
        validated_facts: list[ValidatedInteractionFact] = []
        rejected_fact_count = 0
        config_by_service_id = {config.service.service_id: config for config in available_configs}
        for output in outputs:
            config = config_by_service_id.get(output.service_id)
            if config is None:
                rejected_fact_count += len(output.facts)
                warnings.append(f"AGENT_RESULT_SERVICE_NOT_IN_INVENTORY:{output.service_id}")
                continue
            warnings.extend(f"AGENT_WARNING:{output.service_id}:{warning}" for warning in output.warnings)
            for fact in output.facts:
                validated, warning = fact_validator.validate(config=config, fact=fact)
                if validated is None:
                    rejected_fact_count += 1
                    assert warning is not None
                    warnings.append(warning)
                else:
                    validated_facts.append(validated)

        relations, relation_warnings = resolve_relations(
            tuple(validated_facts),
            known_service_ids=frozenset(service.service_id for service in inventory.services),
        )
        warnings.extend(relation_warnings)
        if not relations:
            warnings.append("NO_RESOLVED_RELATIONS")

        self._stage(
            on_stage,
            cancellation_token,
            AuditStatus.ASSEMBLING,
            AuditStageName.ASSEMBLING,
            {
                "validated_fact_count": len(validated_facts),
                "resolved_relation_count": len(relations),
            },
        )
        nodes, edges = _build_deterministic_graph(
            audit_id=audit_id,
            scope=scope,
            inventory=inventory,
            root=root,
            relations=relations,
        )
        assembly = GraphAssembler().assemble(
            GraphAssemblyInput(
                snapshot_id=str(uuid4()),
                project_id=project_id,
                audit_id=audit_id,
                repository_state_id=repository_state_id,
                candidates=(),
                deterministic_nodes=nodes,
                deterministic_edges=edges,
                require_gitops_hierarchy=True,
            )
        )
        return AuditPipelineResult(
            assembly=assembly,
            inventory_count=len(inventory.services),
            configured_service_count=len(available_configs),
            analyzed_service_count=len(outputs),
            failed_agent_service_count=len(available_configs) - len(outputs),
            raw_fact_count=sum(len(output.facts) for output in outputs),
            validated_fact_count=len(validated_facts),
            rejected_fact_count=rejected_fact_count,
            resolved_relation_count=len(relations),
            warnings=tuple(sorted(set(warnings))),
            issues=assembly.validation.issues,
        )

    async def _analyze_services(
        self,
        *,
        root: Path,
        configs: tuple[ResolvedEtalonConfig, ...],
        cancellation_token: AuditCancellationToken,
    ) -> tuple[tuple[CliInteractionFacts, ...], tuple[str, ...]]:
        semaphore = asyncio.Semaphore(self._config.agent_cli_max_concurrency)

        async def analyze(config: ResolvedEtalonConfig) -> CliInteractionFacts:
            assert config.relative_path is not None
            assert config.content is not None
            request = CliAgentRequest(
                repository_root=root,
                service_id=config.service.service_id,
                namespace=config.service.namespace,
                etalon_relative_path=config.relative_path,
                etalon_yaml=config.content,
                deployment_context={
                    "customize_path": config.service.customize_relative_path,
                    "deployment_name": config.service.deployment_name,
                },
            )
            async with semaphore:
                cancellation_token.throw_if_cancelled()
                return await self._agent_runner.run(request, cancellation_token=cancellation_token)

        responses = await asyncio.gather(*(analyze(config) for config in configs), return_exceptions=True)
        outputs = []
        warnings: list[str] = []
        for config, response in zip(configs, responses, strict=True):
            if isinstance(response, BaseException):
                if isinstance(response, CliExecutableMissingError):
                    raise response
                if not isinstance(response, CliAgentError):
                    raise response
                warnings.append(
                    f"AGENT_ANALYSIS_FAILED:{config.service.service_id}:{type(response).__name__}"
                )
                continue
            outputs.append(response)
        return tuple(outputs), tuple(warnings)

    @staticmethod
    def _stage(
        callback: StageCallback,
        cancellation_token: AuditCancellationToken,
        status: AuditStatus,
        stage: AuditStageName,
        details: dict[str, object],
    ) -> None:
        cancellation_token.throw_if_cancelled()
        callback(status, stage, details)


def _build_deterministic_graph(
    *,
    audit_id: str,
    scope: AuditScope,
    inventory: ServiceInventory,
    root: Path,
    relations: tuple[ResolvedRelation, ...],
) -> tuple[tuple[GraphNode, ...], tuple[GraphEdge, ...]]:
    system_id = scope.automated_system_id or f"legacy-{scope.functional_subsystem_id}"
    system_name = scope.automated_system_name or "Architecture"
    system_node = _manual_node(
        audit_id=audit_id,
        stable_key=f"as:{system_id}",
        node_type=NodeType.AUTOMATED_SYSTEM,
        name=system_name,
    )
    subsystem_node = _manual_node(
        audit_id=audit_id,
        stable_key=f"fp:{scope.functional_subsystem_id}",
        node_type=NodeType.FUNCTIONAL_SUBSYSTEM,
        name=scope.functional_subsystem_name,
    )
    nodes = [system_node, subsystem_node]
    edges = [
        _manual_edge(
            audit_id=audit_id,
            source=system_node,
            target=subsystem_node,
            edge_type=EdgeType.CONTAINS,
        )
    ]
    services_by_id = {}
    file_reader = SafeFileReader(root)
    for service in inventory.services:
        content = file_reader.read_text(service.customize_relative_path)
        fragment = service.deployment_name or service.service_id
        if fragment not in content:
            fragment = content.splitlines()[0] if content.splitlines() else service.customize_relative_path
        evidence = build_file_evidence(
            repository_root=root,
            relative_path=service.customize_relative_path,
            content=content,
            fragment=fragment,
            analysis_unit_id=f"gitops:{service.stable_key}",
            source_type=EvidenceSourceType.DEPLOYMENT,
        )
        node = GraphNode(
            node_id=_identifier(audit_id, f"service:{service.stable_key}"),
            stable_key=f"service:{service.stable_key}",
            node_type=NodeType.MICROSERVICE,
            name=service.service_id,
            origin=EntityOrigin.INFERRED,
            validation_state=ValidationState.CONFIRMED,
            confidence=1.0,
            evidence=(evidence,),
            metadata={"namespace": service.namespace, "customize_path": service.customize_relative_path},
        )
        nodes.append(node)
        services_by_id[service.service_id] = node
        edges.append(
            _manual_edge(
                audit_id=audit_id,
                source=subsystem_node,
                target=node,
                edge_type=EdgeType.CONTAINS,
                evidence=(evidence,),
                origin=EntityOrigin.INFERRED,
            )
        )

    external_nodes: dict[str, GraphNode] = {}
    for relation in relations:
        source = services_by_id[relation.source_service_id]
        target = services_by_id.get(relation.target_service_id or "")
        if relation.external_system is not None:
            stable_key = f"external:{relation.external_system.casefold()}"
            target = external_nodes.get(stable_key)
            if target is None:
                target = GraphNode(
                    node_id=_identifier(audit_id, stable_key),
                    stable_key=stable_key,
                    node_type=NodeType.EXTERNAL_SYSTEM,
                    name=relation.external_system,
                    origin=EntityOrigin.INFERRED,
                    validation_state=ValidationState.CONFIRMED,
                    confidence=1.0,
                    evidence=relation.evidence,
                )
                external_nodes[stable_key] = target
                nodes.append(target)
                edges.append(
                    _manual_edge(
                        audit_id=audit_id,
                        source=subsystem_node,
                        target=target,
                        edge_type=EdgeType.CONTAINS,
                        evidence=relation.evidence,
                        origin=EntityOrigin.INFERRED,
                    )
                )
        if target is None:
            continue
        metadata: dict[str, object] = {}
        if relation.edge_type == EdgeType.ASYNC_PUBLISH:
            metadata = {
                "transport": "Kafka",
                "topic": relation.topic,
                "broker_scope": relation.broker_scope,
            }
        edges.append(
            GraphEdge(
                edge_id=_identifier(
                    audit_id,
                    f"relation:{source.node_id}:{target.node_id}:{relation.edge_type.value}:{relation.topic or relation.external_system or ''}",
                ),
                source_node_id=source.node_id,
                target_node_id=target.node_id,
                edge_type=relation.edge_type,
                origin=EntityOrigin.INFERRED,
                validation_state=ValidationState.CONFIRMED,
                confidence=1.0,
                contract=relation.contract,
                protocol=relation.protocol,
                evidence=relation.evidence,
                metadata=metadata,
            )
        )
    return tuple(nodes), tuple(edges)


def _manual_node(*, audit_id: str, stable_key: str, node_type: NodeType, name: str) -> GraphNode:
    return GraphNode(
        node_id=_identifier(audit_id, stable_key),
        stable_key=stable_key,
        node_type=node_type,
        name=name,
        origin=EntityOrigin.MANUAL,
        validation_state=ValidationState.CONFIRMED,
        confidence=1.0,
    )


def _manual_edge(
    *,
    audit_id: str,
    source: GraphNode,
    target: GraphNode,
    edge_type: EdgeType,
    evidence: tuple[Evidence, ...] = (),
    origin: EntityOrigin = EntityOrigin.MANUAL,
) -> GraphEdge:
    return GraphEdge(
        edge_id=_identifier(audit_id, f"contains:{source.node_id}:{target.node_id}:{edge_type.value}"),
        source_node_id=source.node_id,
        target_node_id=target.node_id,
        edge_type=edge_type,
        origin=origin,
        validation_state=ValidationState.CONFIRMED,
        confidence=1.0,
        evidence=evidence,
    )


def _identifier(audit_id: str, stable_key: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"{audit_id}:{stable_key}"))
