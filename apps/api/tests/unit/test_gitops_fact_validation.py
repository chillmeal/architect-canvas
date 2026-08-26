from pathlib import Path

from app.analysis.gitops import EtalonConfigResolver, GitOpsInventoryLoader, YamlFactValidator
from app.infrastructure.agent_cli import CliInteractionEvidence, CliInteractionFact, InteractionKind


def test_yaml_fact_validation_builds_backend_evidence_and_rejects_mismatch(tmp_path: Path) -> None:
    customize = tmp_path / "stands" / "PROM" / "core" / "customize" / "payments.yaml"
    customize.parent.mkdir(parents=True)
    customize.write_text("releaseName: payments\n", encoding="utf-8")
    etalon = tmp_path / "prom_etalon_vars" / "payments.yaml"
    etalon.parent.mkdir()
    etalon.write_text("kafka:\n  topic: payments.created\n", encoding="utf-8")
    service = GitOpsInventoryLoader(tmp_path).load().services[0]
    config = EtalonConfigResolver(tmp_path).resolve(service)
    validator = YamlFactValidator(tmp_path)
    valid = CliInteractionFact(
        kind=InteractionKind.KAFKA_PRODUCE,
        resource_identifier="payments.created",
        broker_scope="cluster-a",
        evidence=CliInteractionEvidence(
            path="prom_etalon_vars/payments.yaml",
            yaml_path="kafka.topic",
            fragment="topic: payments.created",
        ),
    )

    accepted, warning = validator.validate(config=config, fact=valid)
    rejected, rejected_warning = validator.validate(
        config=config,
        fact=valid.model_copy(update={"resource_identifier": "wrong.topic"}),
    )

    assert warning is None
    assert accepted is not None
    assert accepted.evidence.relative_path == "prom_etalon_vars/payments.yaml"
    assert len(accepted.evidence.file_hash) == 64
    assert accepted.evidence.fragment_hash is not None
    assert rejected is None
    assert rejected_warning == "FACT_REJECTED_VALUE_MISMATCH:payments:kafka.topic"
