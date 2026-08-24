from __future__ import annotations

from sqlalchemy import select

from app.core.config import AppConfig
from app.infrastructure.db.models import AutomatedSystemRecord, Base, ProjectRecord
from app.infrastructure.db.session import create_session_factory, create_sqlite_engine
from app.services.architecture_scope_service import ArchitectureScopeService


def test_as_fp_persist_and_hard_delete(tmp_path) -> None:
    database = tmp_path / "scopes.db"
    config = AppConfig(app_env="test", database_url=f"sqlite:///{database}")
    engine = create_sqlite_engine(config.database_url)
    Base.metadata.create_all(engine)
    sessions = create_session_factory(engine)

    with sessions() as session:
        service = ArchitectureScopeService(session=session, config=config)
        system = service.create_system(name="Test AS", idempotency_key="as-key")
        fp = service.create_functional_subsystem(
            system_id=system.automated_system_id,
            name="Payments FP",
            repository_path=None,
            settings={},
            idempotency_key="fp-key",
        )
        system_id = system.automated_system_id
        fp_id = fp.project_id
        session.commit()

    with sessions() as session:
        assert session.get(AutomatedSystemRecord, system_id) is not None
        persisted_fp = session.get(ProjectRecord, fp_id)
        assert persisted_fp is not None
        assert persisted_fp.automated_system_id == system_id
        assert persisted_fp.repository_root is None

        service = ArchitectureScopeService(session=session, config=config)
        service.delete_system(system_id)
        session.commit()

    with sessions() as session:
        assert session.get(AutomatedSystemRecord, system_id) is None
        assert session.get(ProjectRecord, fp_id) is None
        assert session.scalar(select(ProjectRecord).where(ProjectRecord.project_id == fp_id)) is None


def test_create_idempotency_replays_same_entity(tmp_path) -> None:
    database = tmp_path / "idempotency.db"
    config = AppConfig(app_env="test", database_url=f"sqlite:///{database}")
    engine = create_sqlite_engine(config.database_url)
    Base.metadata.create_all(engine)
    sessions = create_session_factory(engine)

    with sessions() as session:
        service = ArchitectureScopeService(session=session, config=config)
        first = service.create_system(name="AS", idempotency_key="same")
        replay = service.create_system(name="AS", idempotency_key="same")
        assert replay.automated_system_id == first.automated_system_id
        session.commit()
