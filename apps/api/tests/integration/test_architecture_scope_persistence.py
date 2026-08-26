from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import AppConfig
from app.infrastructure.agent_cli import FakeCliAgentRunner
from app.infrastructure.db.models import AutomatedSystemRecord, Base, ProjectRecord
from app.infrastructure.db.session import create_session_factory, create_sqlite_engine
from app.main import create_app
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
        service.update_system(system_id=system_id, name="Renamed AS")
        service.update_functional_subsystem(
            fp_id=fp_id,
            name="Renamed FP",
            repository_path=None,
            repository_path_present=False,
            settings=None,
        )
        session.commit()

    with sessions() as session:
        persisted_system = session.get(AutomatedSystemRecord, system_id)
        assert persisted_system is not None
        assert persisted_system.name == "Renamed AS"
        persisted_fp = session.get(ProjectRecord, fp_id)
        assert persisted_fp is not None
        assert persisted_fp.automated_system_id == system_id
        assert persisted_fp.name == "Renamed FP"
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


def test_architecture_scope_api_crud_uses_persisted_ids(tmp_path) -> None:
    database = tmp_path / "scope-api.db"
    repository_path = tmp_path / "payments-repository"
    repository_path.mkdir()
    config = AppConfig(
        app_env="test",
        database_url=f"sqlite:///{database}",
        repository_allowed_roots=(tmp_path,),
        audit_allow_non_git=True,
    )
    engine = create_sqlite_engine(config.database_url)
    Base.metadata.create_all(engine)

    with TestClient(create_app(config=config, agent_runner=FakeCliAgentRunner())) as client:
        system_response = client.post(
            "/api/v1/automated-systems",
            headers={"Idempotency-Key": "system-api-key"},
            json={"name": "Core"},
        )
        assert system_response.status_code == 201
        system_id = system_response.json()["automated_system_id"]

        renamed_system = client.patch(
            f"/api/v1/automated-systems/{system_id}",
            json={"name": "Core Platform"},
        )
        assert renamed_system.status_code == 200
        assert renamed_system.json()["name"] == "Core Platform"

        fp_response = client.post(
            f"/api/v1/automated-systems/{system_id}/functional-subsystems",
            headers={"Idempotency-Key": "fp-api-key"},
            json={"name": "Payments"},
        )
        assert fp_response.status_code == 201
        fp_id = fp_response.json()["functional_subsystem_id"]
        assert fp_response.json()["automated_system_id"] == system_id

        renamed_fp = client.patch(
            f"/api/v1/functional-subsystems/{fp_id}",
            json={
                "name": "Payments Processing",
                "repository_path": str(repository_path),
            },
        )
        assert renamed_fp.status_code == 200
        assert renamed_fp.json()["name"] == "Payments Processing"
        assert renamed_fp.json()["repository_path"] == str(repository_path)

        persisted_system = client.get(f"/api/v1/automated-systems/{system_id}")
        persisted_fp = client.get(f"/api/v1/functional-subsystems/{fp_id}")
        assert persisted_system.status_code == 200
        assert persisted_system.json()["name"] == "Core Platform"
        assert persisted_fp.status_code == 200
        assert persisted_fp.json()["name"] == "Payments Processing"
        assert persisted_fp.json()["repository_path"] == str(repository_path)

        delete_response = client.delete(f"/api/v1/automated-systems/{system_id}")
        assert delete_response.status_code == 204
        assert client.get(f"/api/v1/functional-subsystems/{fp_id}").status_code == 404
