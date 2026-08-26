from collections.abc import Iterator

from fastapi import Request
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import AppConfig
from app.infrastructure.agent_cli import CliAgentRunner, GigaCodeCliRunner
from app.infrastructure.db.session import session_scope
from app.infrastructure.queue.in_memory import InMemoryAuditQueue


def get_app_config(request: Request) -> AppConfig:
    return request.app.state.config


def get_session(request: Request) -> Iterator[Session]:
    session_factory: sessionmaker[Session] = request.app.state.session_factory
    with session_scope(session_factory) as session:
        yield session


def get_session_factory(request: Request) -> sessionmaker[Session]:
    return request.app.state.session_factory


def get_agent_runner(request: Request) -> CliAgentRunner:
    runner = getattr(request.app.state, "agent_runner", None)
    if runner is not None:
        return runner
    config = request.app.state.config
    runner = GigaCodeCliRunner(
        executable=config.agent_cli_executable,
        timeout_seconds=config.agent_cli_timeout_seconds,
        max_result_bytes=config.agent_cli_max_result_bytes,
    )
    request.app.state.agent_runner = runner
    return runner


def get_audit_queue(request: Request) -> InMemoryAuditQueue:
    return request.app.state.audit_queue
