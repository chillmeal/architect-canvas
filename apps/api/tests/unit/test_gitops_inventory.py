from pathlib import Path

import pytest

from app.analysis.gitops import EtalonConfigResolver, GitOpsInventoryError, GitOpsInventoryLoader


def test_inventory_uses_identity_precedence_and_qualifies_duplicates(tmp_path: Path) -> None:
    write(
        tmp_path / "StAnDs" / "pRoM" / "one" / "customize" / "first.yaml",
        "releaseName: payments\n",
    )
    write(
        tmp_path / "StAnDs" / "pRoM" / "two" / "customize" / "second.yaml",
        "helmCharts:\n  - name: payments\n",
    )
    write(
        tmp_path / "StAnDs" / "pRoM" / "three" / "customize" / "third.yaml",
        "kind: Deployment\nmetadata:\n  name: billing\n",
    )

    inventory = GitOpsInventoryLoader(tmp_path).load()

    assert [service.service_id for service in inventory.services] == [
        "billing",
        "one/payments",
        "two/payments",
    ]
    assert "DUPLICATE_SERVICE_ID:payments:one/payments" in inventory.warnings
    assert "DUPLICATE_SERVICE_ID:payments:two/payments" in inventory.warnings
    assert any(warning.startswith("SERVICE_IDENTITY_MISMATCH:billing:third") for warning in inventory.warnings)


def test_etalon_resolution_prefers_explicit_path_then_service_filename(tmp_path: Path) -> None:
    explicit = tmp_path / "configs" / "custom.yaml"
    write(explicit, "topic: explicit\n")
    write(tmp_path / "prom_etalon_vars" / "fallback.yaml", "topic: fallback\n")
    write(
        tmp_path / "stands" / "PROM" / "core" / "customize" / "first.yaml",
        "releaseName: explicit-service\netalonConfig: configs/custom.yaml\n",
    )
    write(
        tmp_path / "stands" / "PROM" / "core" / "customize" / "second.yaml",
        "releaseName: fallback\n",
    )

    inventory = GitOpsInventoryLoader(tmp_path).load()
    resolver = EtalonConfigResolver(tmp_path)
    configs = {config.service.service_id: config for config in map(resolver.resolve, inventory.services)}

    assert configs["explicit-service"].relative_path == "configs/custom.yaml"
    assert configs["fallback"].relative_path == "prom_etalon_vars/fallback.yaml"


def test_inventory_retains_service_without_etalon_config(tmp_path: Path) -> None:
    write(
        tmp_path / "stands" / "PROM" / "core" / "customize" / "missing.yaml",
        "releaseName: missing\n",
    )

    service = GitOpsInventoryLoader(tmp_path).load().services[0]
    config = EtalonConfigResolver(tmp_path).resolve(service)

    assert config.available is False
    assert config.warning == "ETALON_CONFIG_NOT_FOUND:missing"


def test_inventory_reports_malformed_customize_and_rejects_zero_valid_services(tmp_path: Path) -> None:
    malformed = tmp_path / "stands" / "PROM" / "core" / "customize" / "broken.yaml"
    write(malformed, "releaseName: [unterminated\n")

    with pytest.raises(GitOpsInventoryError, match="ZERO_SERVICE_INVENTORY"):
        GitOpsInventoryLoader(tmp_path).load()

    write(tmp_path / "stands" / "PROM" / "core" / "customize" / "valid.yaml", "releaseName: valid\n")
    inventory = GitOpsInventoryLoader(tmp_path).load()

    assert [service.service_id for service in inventory.services] == ["valid"]
    assert any(warning.startswith("INVALID_CUSTOMIZE_YAML:") for warning in inventory.warnings)


def write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
