from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import yaml

from app.analysis.gitops.etalon import ResolvedEtalonConfig
from app.contracts.graph import Evidence
from app.core.security import resolve_repository_child_path
from app.domain.enums import EvidenceSourceType, EvidenceStrength
from app.infrastructure.agent_cli import CliInteractionFact


@dataclass(frozen=True)
class ValidatedInteractionFact:
    service_id: str
    fact: CliInteractionFact
    evidence: Evidence


class YamlFactValidator:
    def __init__(self, repository_root: str | Path) -> None:
        self._root = Path(repository_root)

    def validate(
        self,
        *,
        config: ResolvedEtalonConfig,
        fact: CliInteractionFact,
    ) -> tuple[ValidatedInteractionFact | None, str | None]:
        if not config.available:
            return None, f"FACT_REJECTED_ETALON_CONFIG_NOT_FOUND:{config.service.service_id}"
        assert config.relative_path is not None
        assert config.content is not None
        if fact.evidence.path != config.relative_path:
            return None, f"FACT_REJECTED_PATH_MISMATCH:{config.service.service_id}:{fact.evidence.yaml_path}"
        try:
            document = yaml.safe_load(config.content)
        except yaml.YAMLError:
            return None, f"FACT_REJECTED_INVALID_ETALON_YAML:{config.service.service_id}"
        try:
            actual = _value_at_path(document, fact.evidence.yaml_path)
        except (KeyError, IndexError, TypeError, ValueError):
            return None, f"FACT_REJECTED_YAML_PATH_NOT_FOUND:{config.service.service_id}:{fact.evidence.yaml_path}"
        if not isinstance(actual, (str, int, float, bool)):
            return None, f"FACT_REJECTED_YAML_VALUE_NOT_SCALAR:{config.service.service_id}:{fact.evidence.yaml_path}"
        if _normalize_value(actual) != _normalize_value(fact.resource_identifier):
            return None, f"FACT_REJECTED_VALUE_MISMATCH:{config.service.service_id}:{fact.evidence.yaml_path}"
        if fact.evidence.fragment not in config.content:
            return None, f"FACT_REJECTED_FRAGMENT_MISMATCH:{config.service.service_id}:{fact.evidence.yaml_path}"
        evidence = build_file_evidence(
            repository_root=self._root,
            relative_path=config.relative_path,
            content=config.content,
            fragment=fact.evidence.fragment,
            analysis_unit_id=f"gitops:{config.service.stable_key}",
        )
        return ValidatedInteractionFact(
            service_id=config.service.service_id,
            fact=fact,
            evidence=evidence,
        ), None


def build_file_evidence(
    *,
    repository_root: Path,
    relative_path: str,
    content: str,
    fragment: str,
    analysis_unit_id: str,
    source_type: EvidenceSourceType = EvidenceSourceType.CONFIGURATION,
) -> Evidence:
    safe_path = resolve_repository_child_path(repository_root, relative_path)
    source_content = safe_path.read_text(encoding="utf-8")
    if source_content != content:
        raise ValueError(f"Evidence content is stale for {relative_path}")
    index = content.find(fragment)
    if index < 0:
        raise ValueError(f"Evidence fragment is absent from {relative_path}")
    line_start = content.count("\n", 0, index) + 1
    line_end = line_start + fragment.count("\n")
    fragment_hash = sha256(fragment.encode("utf-8")).hexdigest()
    file_hash = sha256(content.encode("utf-8")).hexdigest()
    return Evidence(
        evidence_id=str(uuid5(NAMESPACE_URL, f"{relative_path}:{line_start}:{fragment_hash}")),
        relative_path=relative_path,
        file_hash=file_hash,
        line_start=line_start,
        line_end=line_end,
        fragment_hash=f"sha256:{fragment_hash}",
        source_type=source_type,
        strength=EvidenceStrength.STRONG,
        analysis_unit_id=analysis_unit_id,
    )


def _value_at_path(document: object, dotted_path: str) -> object:
    current = document
    for part in dotted_path.split("."):
        if not part:
            raise ValueError("empty YAML path segment")
        if isinstance(current, dict):
            current = current[part]
        elif isinstance(current, list):
            current = current[int(part)]
        else:
            raise TypeError("YAML path does not address a mapping or list")
    return current


def _normalize_value(value: object) -> str:
    return str(value).strip().casefold()
