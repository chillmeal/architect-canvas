from app.analysis.gitops.relations import resolve_relations
from app.analysis.gitops.validation import ValidatedInteractionFact
from app.contracts.graph import Evidence
from app.domain.enums import EdgeType, EvidenceSourceType, EvidenceStrength
from app.infrastructure.agent_cli import CliInteractionEvidence, CliInteractionFact, InteractionKind


def test_kafka_resolver_connects_all_matching_consumers_without_cross_broker_match() -> None:
    facts = (
        item("producer", InteractionKind.KAFKA_PRODUCE, "orders", "broker-a"),
        item("consumer-a", InteractionKind.KAFKA_CONSUME, "orders", "broker-a"),
        item("consumer-b", InteractionKind.KAFKA_CONSUME, "orders", "broker-a"),
        item("consumer-other", InteractionKind.KAFKA_CONSUME, "orders", "broker-b"),
    )

    relations, warnings = resolve_relations(
        facts,
        known_service_ids=frozenset({"producer", "consumer-a", "consumer-b", "consumer-other"}),
    )

    assert {(relation.source_service_id, relation.target_service_id) for relation in relations} == {
        ("producer", "consumer-a"),
        ("producer", "consumer-b"),
    }
    assert all(relation.edge_type == EdgeType.ASYNC_PUBLISH for relation in relations)
    assert "KAFKA_PRODUCER_NOT_FOUND:broker-b:orders" in warnings


def test_unresolved_sync_target_becomes_warning() -> None:
    fact = item("orders", InteractionKind.SYNC_CALL, "missing", None, target="missing")

    relations, warnings = resolve_relations((fact,), known_service_ids=frozenset({"orders"}))

    assert relations == ()
    assert warnings == ("UNRESOLVED_SYNC_TARGET:orders:missing",)


def item(
    service_id: str,
    kind: InteractionKind,
    resource_identifier: str,
    broker_scope: str | None,
    *,
    target: str | None = None,
) -> ValidatedInteractionFact:
    fact = CliInteractionFact(
        kind=kind,
        resource_identifier=resource_identifier,
        broker_scope=broker_scope,
        target_service_id=target,
        evidence=CliInteractionEvidence(path="service.yaml", yaml_path="topic", fragment="topic"),
    )
    return ValidatedInteractionFact(
        service_id=service_id,
        fact=fact,
        evidence=Evidence(
            evidence_id=service_id,
            relative_path="service.yaml",
            file_hash="hash",
            line_start=1,
            line_end=1,
            fragment_hash="hash",
            source_type=EvidenceSourceType.CONFIGURATION,
            strength=EvidenceStrength.STRONG,
            analysis_unit_id=service_id,
        ),
    )
