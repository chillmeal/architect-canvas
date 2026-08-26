from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app.analysis.gitops.inventory import ServiceDeployment
from app.core.security import PathSafetyError, resolve_repository_child_path


@dataclass(frozen=True)
class ResolvedEtalonConfig:
    service: ServiceDeployment
    relative_path: str | None
    content: str | None
    warning: str | None = None

    @property
    def available(self) -> bool:
        return self.relative_path is not None and self.content is not None


class EtalonConfigResolver:
    def __init__(self, repository_root: str | Path) -> None:
        self._root = Path(repository_root)
        self._etalon_directory = _find_directory(self._root, "prom_etalon_vars")
        self._by_name = self._index_etalon_files()

    def resolve(self, service: ServiceDeployment) -> ResolvedEtalonConfig:
        explicit = _explicit_reference(service.customize_data)
        path = self._resolve_explicit(explicit, service) if explicit else None
        if path is None:
            path = self._by_name.get(service.identity.casefold())
        if path is None:
            return ResolvedEtalonConfig(
                service=service,
                relative_path=None,
                content=None,
                warning=f"ETALON_CONFIG_NOT_FOUND:{service.service_id}",
            )
        try:
            content = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            return ResolvedEtalonConfig(
                service=service,
                relative_path=None,
                content=None,
                warning=f"ETALON_CONFIG_NOT_FOUND:{service.service_id}:{type(exc).__name__}",
            )
        return ResolvedEtalonConfig(
            service=service,
            relative_path=path.resolve().relative_to(self._root.resolve()).as_posix(),
            content=content,
        )

    def _resolve_explicit(self, reference: str, service: ServiceDeployment) -> Path | None:
        candidates = (Path(reference), Path(service.customize_relative_path).parent / reference)
        for candidate in candidates:
            try:
                resolved = resolve_repository_child_path(self._root, candidate)
            except PathSafetyError:
                continue
            if resolved.is_file() and resolved.suffix.casefold() in {".yaml", ".yml"}:
                return resolved
        return None

    def _index_etalon_files(self) -> dict[str, Path]:
        if self._etalon_directory is None:
            return {}
        result: dict[str, Path] = {}
        for path in sorted(self._etalon_directory.rglob("*"), key=lambda item: item.as_posix().casefold()):
            if path.is_file() and path.suffix.casefold() in {".yaml", ".yml"}:
                result.setdefault(path.stem.casefold(), path)
        return result


def _find_directory(root: Path, name: str) -> Path | None:
    for path in sorted(root.rglob("*"), key=lambda item: item.as_posix().casefold()):
        if path.is_dir() and path.name.casefold() == name.casefold():
            return path
    return None


def _explicit_reference(value: object) -> str | None:
    if isinstance(value, dict):
        for key, item in value.items():
            normalized = str(key).replace("_", "").replace("-", "").casefold()
            if (
                normalized in {"etalon", "etalonconfig", "etalonconfigpath", "etalonpath"}
                and isinstance(item, str)
                and item.strip()
            ):
                return item.strip()
            found = _explicit_reference(item)
            if found:
                return found
    if isinstance(value, list):
        for item in value:
            found = _explicit_reference(item)
            if found:
                return found
    return None
