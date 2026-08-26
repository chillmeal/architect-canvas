from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml


class GitOpsInventoryError(RuntimeError):
    pass


@dataclass(frozen=True)
class ServiceDeployment:
    service_id: str
    identity: str
    stable_key: str
    namespace: str
    customize_relative_path: str
    customize_data: dict[str, Any]
    deployment_name: str | None


@dataclass(frozen=True)
class ServiceInventory:
    services: tuple[ServiceDeployment, ...]
    warnings: tuple[str, ...] = ()

    @property
    def by_service_id(self) -> dict[str, ServiceDeployment]:
        return {service.service_id: service for service in self.services}


class GitOpsInventoryLoader:
    def __init__(self, repository_root: str | Path) -> None:
        self._root = Path(repository_root)

    def load(self) -> ServiceInventory:
        customize_files = self._customize_files()
        warnings: list[str] = []
        discovered: list[ServiceDeployment] = []

        for path in customize_files:
            relative_path = _relative_path(self._root, path)
            try:
                document = yaml.safe_load(path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, yaml.YAMLError) as exc:
                warnings.append(f"INVALID_CUSTOMIZE_YAML:{relative_path}:{type(exc).__name__}")
                continue
            if not isinstance(document, dict):
                warnings.append(f"INVALID_CUSTOMIZE_YAML:{relative_path}:root must be a mapping")
                continue

            namespace = path.parent.parent.name
            service_id, deployment_name, identity_warnings = _service_identity(document, path.stem)
            warnings.extend(f"{warning}:{relative_path}" for warning in identity_warnings)
            discovered.append(
                ServiceDeployment(
                    service_id=service_id,
                    identity=service_id,
                    stable_key=service_id,
                    namespace=namespace,
                    customize_relative_path=relative_path,
                    customize_data=document,
                    deployment_name=deployment_name,
                )
            )

        if not discovered:
            raise GitOpsInventoryError("ZERO_SERVICE_INVENTORY")

        services, duplicate_warnings = _qualify_duplicate_service_ids(discovered)
        warnings.extend(duplicate_warnings)
        return ServiceInventory(
            services=tuple(sorted(services, key=lambda service: service.stable_key.casefold())),
            warnings=tuple(sorted(set(warnings))),
        )

    def _customize_files(self) -> tuple[Path, ...]:
        stands = _find_child_case_insensitive(self._root, "stands")
        prom = _find_child_case_insensitive(stands, "prom") if stands else None
        if prom is None:
            raise GitOpsInventoryError("PROM_DIRECTORY_NOT_FOUND")
        files = [
            path
            for path in prom.rglob("*")
            if path.is_file()
            and path.suffix.casefold() in {".yaml", ".yml"}
            and path.parent.name.casefold() == "customize"
        ]
        return tuple(sorted(files, key=lambda item: _relative_path(self._root, item).casefold()))


def _service_identity(document: dict[str, Any], filename_stem: str) -> tuple[str, str | None, tuple[str, ...]]:
    release_name = _first_named_value(document, {"releasename", "release_name"})
    helm_name = _first_helm_name(document)
    deployment_name = _first_deployment_name(document)
    selected = release_name or helm_name or deployment_name or filename_stem
    warnings: list[str] = []
    if selected.casefold() != filename_stem.casefold():
        warnings.append(f"SERVICE_IDENTITY_MISMATCH:{selected}:{filename_stem}")
    return selected, deployment_name, tuple(warnings)


def _first_named_value(value: object, names: set[str]) -> str | None:
    if isinstance(value, dict):
        for key, item in value.items():
            if str(key).casefold() in names and isinstance(item, str) and item.strip():
                return item.strip()
        for item in value.values():
            found = _first_named_value(item, names)
            if found:
                return found
    if isinstance(value, list):
        for item in value:
            found = _first_named_value(item, names)
            if found:
                return found
    return None


def _first_helm_name(document: dict[str, Any]) -> str | None:
    for key, value in document.items():
        if str(key).casefold() not in {"helmcharts", "helm_charts"} or not isinstance(value, list):
            continue
        for chart in value:
            if not isinstance(chart, dict):
                continue
            for name in ("releaseName", "release_name", "name"):
                candidate = chart.get(name)
                if isinstance(candidate, str) and candidate.strip():
                    return candidate.strip()
    return _first_named_value(document, {"helmrelease", "helm_release"})


def _first_deployment_name(value: object) -> str | None:
    if isinstance(value, dict):
        kind = value.get("kind")
        metadata = value.get("metadata")
        if isinstance(kind, str) and kind.casefold() == "deployment" and isinstance(metadata, dict):
            name = metadata.get("name")
            if isinstance(name, str) and name.strip():
                return name.strip()
        for item in value.values():
            found = _first_deployment_name(item)
            if found:
                return found
    if isinstance(value, list):
        for item in value:
            found = _first_deployment_name(item)
            if found:
                return found
    return None


def _qualify_duplicate_service_ids(
    services: list[ServiceDeployment],
) -> tuple[tuple[ServiceDeployment, ...], tuple[str, ...]]:
    grouped: dict[str, list[ServiceDeployment]] = {}
    for service in services:
        grouped.setdefault(service.service_id.casefold(), []).append(service)
    normalized: list[ServiceDeployment] = []
    warnings: list[str] = []
    for service_id in sorted(grouped):
        group = grouped[service_id]
        if len(group) == 1:
            normalized.append(group[0])
            continue
        for service in sorted(group, key=lambda item: (item.namespace.casefold(), item.customize_relative_path)):
            qualified = f"{service.namespace}/{service.service_id}"
            normalized.append(
                ServiceDeployment(
                    service_id=qualified,
                    identity=service.identity,
                    stable_key=qualified,
                    namespace=service.namespace,
                    customize_relative_path=service.customize_relative_path,
                    customize_data=service.customize_data,
                    deployment_name=service.deployment_name,
                )
            )
            warnings.append(f"DUPLICATE_SERVICE_ID:{service.service_id}:{qualified}")
    return tuple(normalized), tuple(warnings)


def _find_child_case_insensitive(parent: Path | None, name: str) -> Path | None:
    if parent is None or not parent.is_dir():
        return None
    for child in sorted(parent.iterdir(), key=lambda item: item.name.casefold()):
        if child.is_dir() and child.name.casefold() == name.casefold():
            return child
    return None


def _relative_path(root: Path, path: Path) -> str:
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError as exc:
        raise GitOpsInventoryError(f"Repository path escapes root: {path}") from exc
