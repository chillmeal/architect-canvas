import subprocess
import time
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient

from app.core.config import AppConfig
from app.infrastructure.agent_cli import (
    CliInteractionEvidence,
    CliInteractionFact,
    CliInteractionFacts,
    CliTimeoutError,
    FakeCliAgentRunner,
    InteractionKind,
)
from app.main import create_app


def test_gitops_audit_publishes_hierarchy_and_direct_kafka_relation(tmp_path: Path) -> None:
    repository = create_repository(tmp_path / "repo")
    runner = FakeCliAgentRunner(
        {
            "publisher": CliInteractionFacts(
                service_id="publisher",
                facts=(
                    CliInteractionFact(
                        kind=InteractionKind.KAFKA_PRODUCE,
                        resource_identifier="payments",
                        broker_scope="cluster-a",
                        evidence=CliInteractionEvidence(
                            path="prom_etalon_vars/publisher.yaml",
                            yaml_path="kafka.topic",
                            fragment="topic: payments",
                        ),
                    ),
                ),
            ),
            "consumer": CliInteractionFacts(
                service_id="consumer",
                facts=(
                    CliInteractionFact(
                        kind=InteractionKind.KAFKA_CONSUME,
                        resource_identifier="payments",
                        broker_scope="cluster-a",
                        evidence=CliInteractionEvidence(
                            path="prom_etalon_vars/consumer.yaml",
                            yaml_path="kafka.topic",
                            fragment="topic: payments",
                        ),
                    ),
                ),
            ),
        }
    )
    database_url = f"sqlite:///{tmp_path / 'pipeline.db'}"
    run_migrations(database_url)
    config = AppConfig(
        app_env="test",
        database_url=database_url,
        repository_allowed_roots=(tmp_path,),
    )

    with TestClient(create_app(config=config, agent_runner=runner)) as client:
        system = client.post("/api/v1/automated-systems", json={"name": "Core AS"}).json()
        subsystem = client.post(
            f"/api/v1/automated-systems/{system['automated_system_id']}/functional-subsystems",
            json={"name": "Payments FP", "repository_path": str(repository)},
        ).json()
        audit_response = client.post(
            f"/api/v1/projects/{subsystem['functional_subsystem_id']}/audits"
        )
        assert audit_response.status_code == 201
        audit_id = audit_response.json()["audit_id"]
        audit = wait_for_terminal_audit(client, audit_id)
        graph_response = client.get(f"/api/v1/audits/{audit_id}/graph")

    assert audit["status"] == "COMPLETED"
    assert audit["summary"]["pipeline"] == "gitops_gigacode"
    assert audit["summary"]["inventory_service_count"] == 2
    assert audit["summary"]["resolved_relation_count"] == 1
    graph = graph_response.json()
    assert {node["node_type"] for node in graph["nodes"]} == {
        "AUTOMATED_SYSTEM",
        "FUNCTIONAL_SUBSYSTEM",
        "MICROSERVICE",
    }
    assert [edge["edge_type"] for edge in graph["edges"]].count("ASYNC_PUBLISH") == 1
    assert not any(node["node_type"] == "TOPIC" for node in graph["nodes"])
    assert [request.service_id for request in runner.requests] == ["consumer", "publisher"]


def test_one_service_agent_failure_keeps_all_eighteen_inventory_services(tmp_path: Path) -> None:
    repository = create_many_service_repository(tmp_path / "many-repo", service_count=18)
    results = {
        f"service-{index}": CliInteractionFacts(service_id=f"service-{index}")
        for index in range(18)
    }
    results["service-7"] = CliTimeoutError("simulated timeout")
    runner = FakeCliAgentRunner(results)
    database_url = f"sqlite:///{tmp_path / 'many.db'}"
    run_migrations(database_url)
    config = AppConfig(
        app_env="test",
        database_url=database_url,
        repository_allowed_roots=(tmp_path,),
    )

    with TestClient(create_app(config=config, agent_runner=runner)) as client:
        system = client.post("/api/v1/automated-systems", json={"name": "Core AS"}).json()
        subsystem = client.post(
            f"/api/v1/automated-systems/{system['automated_system_id']}/functional-subsystems",
            json={"name": "Large FP", "repository_path": str(repository)},
        ).json()
        audit_id = client.post(
            f"/api/v1/projects/{subsystem['functional_subsystem_id']}/audits"
        ).json()["audit_id"]
        audit = wait_for_terminal_audit(client, audit_id)
        graph = client.get(f"/api/v1/audits/{audit_id}/graph").json()

    assert audit["status"] == "COMPLETED_WITH_WARNINGS"
    assert audit["summary"]["inventory_service_count"] == 18
    assert audit["summary"]["agent_failed_service_count"] == 1
    assert len(graph["nodes"]) == 20
    assert "AGENT_ANALYSIS_FAILED:service-7:CliTimeoutError" in audit["summary"]["warnings"]


def wait_for_terminal_audit(client: TestClient, audit_id: str) -> dict[str, object]:
    for _ in range(200):
        response = client.get(f"/api/v1/audits/{audit_id}")
        assert response.status_code == 200
        audit = response.json()
        if audit["status"] in {"COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED", "CANCELLED"}:
            return audit
        time.sleep(0.01)
    raise AssertionError("audit did not reach a terminal state")


def create_repository(repository: Path) -> Path:
    files = {
        "stands/PROM/core/customize/publisher.yaml": "releaseName: publisher\n",
        "stands/PROM/core/customize/consumer.yaml": "releaseName: consumer\n",
        "prom_etalon_vars/publisher.yaml": "kafka:\n  topic: payments\n",
        "prom_etalon_vars/consumer.yaml": "kafka:\n  topic: payments\n",
    }
    repository.mkdir()
    for relative_path, content in files.items():
        path = repository / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    git(repository, "init")
    git(repository, "config", "user.email", "test@example.invalid")
    git(repository, "config", "user.name", "Test User")
    git(repository, "add", ".")
    git(repository, "commit", "-m", "fixture")
    return repository


def create_many_service_repository(repository: Path, *, service_count: int) -> Path:
    repository.mkdir()
    for index in range(service_count):
        service_id = f"service-{index}"
        customize = repository / "stands" / "PROM" / "core" / "customize" / f"{service_id}.yaml"
        customize.parent.mkdir(parents=True, exist_ok=True)
        customize.write_text(f"releaseName: {service_id}\n", encoding="utf-8")
        etalon = repository / "prom_etalon_vars" / f"{service_id}.yaml"
        etalon.parent.mkdir(exist_ok=True)
        etalon.write_text("enabled: true\n", encoding="utf-8")
    git(repository, "init")
    git(repository, "config", "user.email", "test@example.invalid")
    git(repository, "config", "user.name", "Test User")
    git(repository, "add", ".")
    git(repository, "commit", "-m", "many services")
    return repository


def run_migrations(database_url: str) -> None:
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", database_url)
    command.upgrade(config, "head")


def git(repository: Path, *args: str) -> str:
    result = subprocess.run(
        ("git", *args),
        cwd=repository,
        check=True,
        capture_output=True,
        text=True,
        shell=False,
    )
    return result.stdout.strip()
