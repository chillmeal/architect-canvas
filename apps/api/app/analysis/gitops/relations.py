from __future__ import annotations

from dataclasses import dataclass

from app.analysis.gitops.validation import ValidatedInteractionFact
from app.domain.enums import EdgeType
from app.infrastructure.agent_cli import InteractionKind


@dataclass(frozen=True)
class ResolvedRelation:
    source_service_id: str
    target_service_id: str | None
    edge_type: EdgeType
    protocol: str | None
    contract: str | None
    topic: str | None
    broker_scope: str | None
    external_system: str | None
    evidence: tuple


def resolve_relations(
    facts: tuple[ValidatedInteractionFact, ...],
    *,
    known_service_ids: frozenset[str],
) -> tuple[tuple[ResolvedRelation, ...], tuple[str, ...]]:
    warnings: list[str] = []
    producers: dict[tuple[str, str], list[ValidatedInteractionFact]] = {}
    consumers: dict[tuple[str, str], list[ValidatedInteractionFact]] = {}
    direct_relations: list[ResolvedRelation] = []

    for item in facts:
        fact = item.fact
        if fact.kind in {InteractionKind.KAFKA_PRODUCE, InteractionKind.KAFKA_CONSUME}:
            if not fact.broker_scope:
                warnings.append(
                    f"KAFKA_BROKER_SCOPE_MISSING:{item.service_id}:{fact.resource_identifier}"
                )
                continue
            key = (fact.broker_scope.casefold(), fact.resource_identifier.casefold())
            bucket = producers if fact.kind == InteractionKind.KAFKA_PRODUCE else consumers
            bucket.setdefault(key, []).append(item)
            continue
        if fact.kind == InteractionKind.SYNC_CALL:
            target = fact.target_service_id
            if target not in known_service_ids:
                warnings.append(
                    f"UNRESOLVED_SYNC_TARGET:{item.service_id}:{target or fact.resource_identifier}"
                )
                continue
            direct_relations.append(
                ResolvedRelation(
                    source_service_id=item.service_id,
                    target_service_id=target,
                    edge_type=EdgeType.SYNC_CALL,
                    protocol=fact.protocol or "HTTP",
                    contract=fact.contract,
                    topic=None,
                    broker_scope=None,
                    external_system=None,
                    evidence=(item.evidence,),
                )
            )
            continue
        if fact.kind == InteractionKind.EXTERNAL_DEPENDENCY:
            direct_relations.append(
                ResolvedRelation(
                    source_service_id=item.service_id,
                    target_service_id=None,
                    edge_type=EdgeType.DEPENDS_ON,
                    protocol=fact.protocol,
                    contract=fact.contract,
                    topic=None,
                    broker_scope=None,
                    external_system=fact.resource_identifier,
                    evidence=(item.evidence,),
                )
            )

    kafka_relations: list[ResolvedRelation] = []
    for key in sorted(set(producers) | set(consumers)):
        matching_producers = producers.get(key, [])
        matching_consumers = consumers.get(key, [])
        broker_scope, topic = key
        if not matching_producers:
            warnings.append(f"KAFKA_PRODUCER_NOT_FOUND:{broker_scope}:{topic}")
            continue
        if not matching_consumers:
            warnings.append(f"KAFKA_CONSUMER_NOT_FOUND:{broker_scope}:{topic}")
            continue
        for producer in matching_producers:
            for consumer in matching_consumers:
                if producer.service_id == consumer.service_id:
                    continue
                kafka_relations.append(
                    ResolvedRelation(
                        source_service_id=producer.service_id,
                        target_service_id=consumer.service_id,
                        edge_type=EdgeType.ASYNC_PUBLISH,
                        protocol="Kafka",
                        contract=f"Kafka topic {producer.fact.resource_identifier}",
                        topic=producer.fact.resource_identifier,
                        broker_scope=producer.fact.broker_scope,
                        external_system=None,
                        evidence=(producer.evidence, consumer.evidence),
                    )
                )

    relations = _merge_duplicate_relations((*direct_relations, *kafka_relations))
    return tuple(relations), tuple(sorted(set(warnings)))


def _merge_duplicate_relations(
    relations: tuple[ResolvedRelation, ...],
) -> tuple[ResolvedRelation, ...]:
    grouped: dict[tuple[str, str | None, EdgeType, str | None], list[ResolvedRelation]] = {}
    for relation in relations:
        key = (
            relation.source_service_id,
            relation.target_service_id or relation.external_system,
            relation.edge_type,
            relation.protocol,
        )
        grouped.setdefault(key, []).append(relation)
    merged: list[ResolvedRelation] = []
    for key in sorted(grouped, key=lambda value: tuple(str(item) for item in value)):
        group = grouped[key]
        first = group[0]
        topics = sorted({item.topic for item in group if item.topic})
        scopes = sorted({item.broker_scope for item in group if item.broker_scope})
        evidence = tuple(
            item
            for relation in group
            for item in relation.evidence
        )
        contract = first.contract
        if len(topics) > 1:
            contract = f"Kafka topics {', '.join(topics)}"
        merged.append(
            ResolvedRelation(
                source_service_id=first.source_service_id,
                target_service_id=first.target_service_id,
                edge_type=first.edge_type,
                protocol=first.protocol,
                contract=contract,
                topic=topics[0] if len(topics) == 1 else None,
                broker_scope=scopes[0] if len(scopes) == 1 else None,
                external_system=first.external_system,
                evidence=evidence,
            )
        )
    return tuple(merged)
