from __future__ import annotations

from datetime import UTC, datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import AppConfig
from app.core.errors import AppError
from app.core.security import PathSafetyError, validate_repository_root
from app.infrastructure.db.models import (
    AuditEventRecord,
    AuditRecord,
    AuditStageRecord,
    AutomatedSystemRecord,
    GraphEdgeRecord,
    GraphNodeRecord,
    GraphOverrideRecord,
    GraphRevisionRecord,
    GraphSnapshotRecord,
    ProjectRecord,
    RepositoryStateRecord,
)
from app.infrastructure.db.repositories import AuditRepository
from app.infrastructure.repository.git_metadata import GitMetadataError, GitMetadataReader


class ArchitectureScopeService:
    """Persistent CRUD for the business hierarchy AS -> FP.

    ProjectRecord remains the internal storage model for an FP for MVP compatibility.
    This service deliberately has no LLM/agent dependency.
    """

    def __init__(self, *, session: Session, config: AppConfig) -> None:
        self._session = session
        self._config = config
        self._audits = AuditRepository(session)

    def list_systems(self) -> tuple[AutomatedSystemRecord, ...]:
        return tuple(
            self._session.scalars(
                select(AutomatedSystemRecord).order_by(AutomatedSystemRecord.created_at)
            ).all()
        )

    def get_system(self, system_id: str) -> AutomatedSystemRecord:
        system = self._session.get(AutomatedSystemRecord, system_id)
        if system is None:
            raise AppError("AUTOMATED_SYSTEM_NOT_FOUND", "Automated system not found", status_code=HTTPStatus.NOT_FOUND)
        return system

    def create_system(self, *, name: str, idempotency_key: str | None) -> AutomatedSystemRecord:
        if idempotency_key:
            existing = self._session.scalar(
                select(AutomatedSystemRecord).where(
                    AutomatedSystemRecord.idempotency_key == idempotency_key
                )
            )
            if existing is not None:
                if existing.name != name:
                    raise AppError(
                        "IDEMPOTENCY_CONFLICT",
                        "Idempotency key was already used with a different payload",
                        status_code=HTTPStatus.CONFLICT,
                    )
                return existing
        system = AutomatedSystemRecord(
            automated_system_id=str(uuid4()),
            name=name,
            idempotency_key=idempotency_key,
        )
        self._session.add(system)
        self._session.flush()
        return system

    def update_system(self, *, system_id: str, name: str) -> AutomatedSystemRecord:
        system = self.get_system(system_id)
        project_ids = tuple(
            self._session.scalars(
                select(ProjectRecord.project_id).where(
                    ProjectRecord.automated_system_id == system_id
                )
            ).all()
        )
        for project_id in project_ids:
            self._ensure_no_active_audit(project_id)
        system.name = name
        system.updated_at = datetime.now(UTC)
        self._session.flush()
        return system

    def delete_system(self, system_id: str) -> None:
        self.get_system(system_id)
        project_ids = tuple(
            self._session.scalars(
                select(ProjectRecord.project_id).where(ProjectRecord.automated_system_id == system_id)
            ).all()
        )
        for project_id in project_ids:
            self.delete_functional_subsystem(project_id)
        self._session.execute(
            delete(AutomatedSystemRecord).where(AutomatedSystemRecord.automated_system_id == system_id)
        )
        self._session.flush()

    def list_functional_subsystems(self, system_id: str) -> tuple[ProjectRecord, ...]:
        self.get_system(system_id)
        return tuple(
            self._session.scalars(
                select(ProjectRecord)
                .where(ProjectRecord.automated_system_id == system_id)
                .where(ProjectRecord.is_archived.is_(False))
                .order_by(ProjectRecord.created_at)
            ).all()
        )

    def get_functional_subsystem(self, fp_id: str) -> ProjectRecord:
        project = self._session.get(ProjectRecord, fp_id)
        if project is None or project.is_archived or project.automated_system_id is None:
            raise AppError(
                "FUNCTIONAL_SUBSYSTEM_NOT_FOUND",
                "Functional subsystem not found",
                status_code=HTTPStatus.NOT_FOUND,
            )
        return project

    def create_functional_subsystem(
        self,
        *,
        system_id: str,
        name: str,
        repository_path: str | None,
        settings: dict[str, Any] | None,
        idempotency_key: str | None,
    ) -> ProjectRecord:
        self.get_system(system_id)
        if idempotency_key:
            existing = self._session.scalar(
                select(ProjectRecord).where(ProjectRecord.idempotency_key == idempotency_key)
            )
            if existing is not None:
                expected_root = self._validated_repository_root(repository_path) if repository_path else None
                same_payload = (
                    existing.automated_system_id == system_id
                    and existing.name == name
                    and existing.repository_root == (str(expected_root) if expected_root else None)
                    and existing.settings == (settings or {})
                )
                if not same_payload:
                    raise AppError(
                        "IDEMPOTENCY_CONFLICT",
                        "Idempotency key was already used with a different payload",
                        status_code=HTTPStatus.CONFLICT,
                    )
                return existing

        root = self._validated_repository_root(repository_path) if repository_path else None
        project = ProjectRecord(
            project_id=str(uuid4()),
            automated_system_id=system_id,
            name=name,
            repository_root=str(root) if root else None,
            is_archived=False,
            settings=settings or {},
            idempotency_key=idempotency_key,
        )
        self._session.add(project)
        self._session.flush()
        return project

    def update_functional_subsystem(
        self,
        *,
        fp_id: str,
        name: str | None,
        repository_path: str | None,
        repository_path_present: bool,
        settings: dict[str, Any] | None,
    ) -> ProjectRecord:
        project = self.get_functional_subsystem(fp_id)
        self._ensure_no_active_audit(fp_id)
        if name is not None:
            project.name = name
        if repository_path_present:
            root = self._validated_repository_root(repository_path) if repository_path else None
            project.repository_root = str(root) if root else None
        if settings is not None:
            project.settings = settings
        project.updated_at = datetime.now(UTC)
        self._session.flush()
        return project

    def delete_functional_subsystem(self, fp_id: str) -> None:
        project = self.get_functional_subsystem(fp_id)
        self._ensure_no_active_audit(fp_id)

        snapshot_ids = select(GraphSnapshotRecord.snapshot_id).where(GraphSnapshotRecord.project_id == fp_id)
        revision_ids = select(GraphRevisionRecord.revision_id).where(
            GraphRevisionRecord.snapshot_id.in_(snapshot_ids)
        )
        self._session.execute(delete(GraphOverrideRecord).where(GraphOverrideRecord.revision_id.in_(revision_ids)))
        self._session.execute(delete(GraphRevisionRecord).where(GraphRevisionRecord.snapshot_id.in_(snapshot_ids)))
        self._session.execute(delete(GraphEdgeRecord).where(GraphEdgeRecord.snapshot_id.in_(snapshot_ids)))
        self._session.execute(delete(GraphNodeRecord).where(GraphNodeRecord.snapshot_id.in_(snapshot_ids)))
        self._session.execute(delete(GraphSnapshotRecord).where(GraphSnapshotRecord.project_id == fp_id))

        audit_ids = select(AuditRecord.audit_id).where(AuditRecord.project_id == fp_id)
        self._session.execute(delete(AuditEventRecord).where(AuditEventRecord.audit_id.in_(audit_ids)))
        self._session.execute(delete(AuditStageRecord).where(AuditStageRecord.audit_id.in_(audit_ids)))
        self._session.execute(delete(AuditRecord).where(AuditRecord.project_id == fp_id))
        self._session.execute(delete(RepositoryStateRecord).where(RepositoryStateRecord.project_id == fp_id))
        self._session.delete(project)
        self._session.flush()

    def _validated_repository_root(self, repository_path: str | None) -> Path | None:
        if repository_path is None:
            return None
        try:
            root = validate_repository_root(repository_path, self._config.repository_allowed_roots)
            GitMetadataReader(
                self._config.repository_allowed_roots,
                allow_non_git=self._config.audit_allow_non_git,
            ).read(root)
            return root
        except (PathSafetyError, GitMetadataError) as exc:
            raise AppError(
                "REPOSITORY_PATH_INVALID",
                "Repository path validation failed",
                status_code=HTTPStatus.UNPROCESSABLE_ENTITY,
                details={"message": str(exc)},
            ) from exc

    def _ensure_no_active_audit(self, fp_id: str) -> None:
        active = self._audits.list_active_audits(project_id=fp_id)
        if active:
            raise AppError(
                "ACTIVE_AUDIT_CONFLICT",
                "Functional subsystem has an active audit",
                status_code=HTTPStatus.CONFLICT,
                details={"audit_ids": [item.audit_id for item in active]},
            )
