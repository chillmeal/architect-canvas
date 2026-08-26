import asyncio
import json
from pathlib import Path

import pytest

from app.infrastructure.agent_cli import (
    CliAgentRequest,
    CliExecutableMissingError,
    CliProcessError,
    CliResultInvalidError,
    CliTimeoutError,
    GigaCodeCliRunner,
)
from app.infrastructure.queue.in_memory import AuditCancellationToken


def test_runner_uses_stdin_and_result_file_not_stdout(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, object] = {}

    class Process:
        returncode = 0

        async def communicate(self, prompt: bytes) -> tuple[bytes, bytes]:
            payload = json.loads(prompt.decode("utf-8").split("\n\n", 1)[1])
            Path(payload["result_file"]).write_text(
                json.dumps({"service_id": "payments", "facts": [], "warnings": []}),
                encoding="utf-8",
            )
            return b"not architecture JSON", b"diagnostic"

    async def create_process(*args, **kwargs):
        captured["args"] = args
        captured["kwargs"] = kwargs
        return Process()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", create_process)
    result = asyncio.run(
        GigaCodeCliRunner(
            executable="gigacode",
            timeout_seconds=1,
            max_result_bytes=1024,
        ).run(request(tmp_path), cancellation_token=AuditCancellationToken())
    )

    assert result.service_id == "payments"
    assert captured["args"] == ("gigacode",)
    assert captured["kwargs"]["cwd"] == str(tmp_path)


def test_runner_rejects_missing_or_mismatched_result_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class MissingResultProcess:
        returncode = 0

        async def communicate(self, _prompt: bytes) -> tuple[bytes, bytes]:
            return b"{}", b""

    async def create_missing(*_args, **_kwargs):
        return MissingResultProcess()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", create_missing)
    runner = GigaCodeCliRunner(executable="gigacode", timeout_seconds=1, max_result_bytes=1024)
    with pytest.raises(CliResultInvalidError, match="result file"):
        asyncio.run(runner.run(request(tmp_path), cancellation_token=AuditCancellationToken()))


def test_runner_reports_missing_executable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    async def missing(*_args, **_kwargs):
        raise FileNotFoundError("missing")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", missing)
    with pytest.raises(CliExecutableMissingError):
        asyncio.run(
            GigaCodeCliRunner(
                executable="gigacode",
                timeout_seconds=1,
                max_result_bytes=1024,
            ).run(request(tmp_path), cancellation_token=AuditCancellationToken())
        )


def test_runner_reports_non_zero_exit_and_timeout(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class FailedProcess:
        returncode = 2

        async def communicate(self, _prompt: bytes) -> tuple[bytes, bytes]:
            return b"stdout", b"stderr"

    async def create_failed(*_args, **_kwargs):
        return FailedProcess()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", create_failed)
    runner = GigaCodeCliRunner(executable="gigacode", timeout_seconds=1, max_result_bytes=1024)
    with pytest.raises(CliProcessError, match="non-zero"):
        asyncio.run(runner.run(request(tmp_path), cancellation_token=AuditCancellationToken()))

    class SlowProcess:
        returncode = None

        async def communicate(self, _prompt: bytes) -> tuple[bytes, bytes]:
            await asyncio.sleep(1)
            return b"", b""

        def terminate(self) -> None:
            self.returncode = 1

        async def wait(self) -> int:
            return 1

    async def create_slow(*_args, **_kwargs):
        return SlowProcess()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", create_slow)
    with pytest.raises(CliTimeoutError):
        asyncio.run(
            GigaCodeCliRunner(
                executable="gigacode",
                timeout_seconds=0.01,
                max_result_bytes=1024,
            ).run(request(tmp_path), cancellation_token=AuditCancellationToken())
        )


def request(repository_root: Path) -> CliAgentRequest:
    return CliAgentRequest(
        repository_root=repository_root,
        service_id="payments",
        namespace="core",
        etalon_relative_path="prom_etalon_vars/payments.yaml",
        etalon_yaml="topic: payments",
        deployment_context={},
    )
