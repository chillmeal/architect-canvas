from __future__ import annotations

import asyncio
import json
import shutil
from collections import defaultdict, deque
from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Protocol

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from app.infrastructure.queue.in_memory import AuditCancellationToken


class InteractionKind(StrEnum):
    KAFKA_PRODUCE = "KAFKA_PRODUCE"
    KAFKA_CONSUME = "KAFKA_CONSUME"
    SYNC_CALL = "SYNC_CALL"
    EXTERNAL_DEPENDENCY = "EXTERNAL_DEPENDENCY"


class StrictCliModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CliInteractionEvidence(StrictCliModel):
    path: str = Field(min_length=1)
    yaml_path: str = Field(min_length=1)
    fragment: str = Field(min_length=1)


class CliInteractionFact(StrictCliModel):
    kind: InteractionKind
    resource_identifier: str = Field(min_length=1)
    evidence: CliInteractionEvidence
    broker_scope: str | None = Field(default=None, min_length=1)
    target_service_id: str | None = Field(default=None, min_length=1)
    protocol: str | None = Field(default=None, min_length=1)
    contract: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def validate_relation_shape(self) -> CliInteractionFact:
        if self.kind in {InteractionKind.KAFKA_PRODUCE, InteractionKind.KAFKA_CONSUME}:
            return self
        if self.kind == InteractionKind.SYNC_CALL and not self.target_service_id:
            raise ValueError("target_service_id is required for SYNC_CALL")
        return self


class CliInteractionFacts(StrictCliModel):
    service_id: str = Field(min_length=1)
    facts: tuple[CliInteractionFact, ...] = ()
    warnings: tuple[str, ...] = ()


@dataclass(frozen=True)
class CliAgentRequest:
    repository_root: Path
    service_id: str
    namespace: str
    etalon_relative_path: str
    etalon_yaml: str
    deployment_context: Mapping[str, object]


class CliAgentError(RuntimeError):
    pass


class CliExecutableMissingError(CliAgentError):
    pass


class CliTimeoutError(CliAgentError):
    pass


class CliProcessError(CliAgentError):
    pass


class CliResultInvalidError(CliAgentError):
    pass


class CliAgentRunner(Protocol):
    async def run(
        self,
        request: CliAgentRequest,
        *,
        cancellation_token: AuditCancellationToken,
    ) -> CliInteractionFacts: ...


class GigaCodeCliRunner:
    def __init__(
        self,
        *,
        executable: str,
        timeout_seconds: float,
        max_result_bytes: int,
    ) -> None:
        self._executable = executable
        self._timeout_seconds = timeout_seconds
        self._max_result_bytes = max_result_bytes

    def ensure_available(self) -> None:
        if shutil.which(self._executable) is None:
            raise CliExecutableMissingError(
                f"GigaCode CLI executable was not found: {self._executable}"
            )

    async def run(
        self,
        request: CliAgentRequest,
        *,
        cancellation_token: AuditCancellationToken,
    ) -> CliInteractionFacts:
        cancellation_token.throw_if_cancelled()
        with TemporaryDirectory(prefix="architect-gigacode-") as directory:
            result_path = Path(directory) / "interaction-facts.json"
            prompt = _build_prompt(request, result_path)
            try:
                process = await asyncio.create_subprocess_exec(
                    self._executable,
                    cwd=str(request.repository_root),
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                )
            except FileNotFoundError as exc:
                raise CliExecutableMissingError(
                    f"GigaCode CLI executable was not found: {self._executable}"
                ) from exc

            try:
                stdout, stderr = await self._communicate(
                    process,
                    prompt.encode("utf-8"),
                    cancellation_token,
                )
            except BaseException:
                await _terminate_process(process)
                raise

            if process.returncode != 0:
                raise CliProcessError(
                    "GigaCode CLI returned a non-zero exit code "
                    f"{process.returncode}; stdout={_diagnostic(stdout)!r}; stderr={_diagnostic(stderr)!r}"
                )
            return _read_result(
                result_path=result_path,
                expected_service_id=request.service_id,
                max_result_bytes=self._max_result_bytes,
            )

    async def _communicate(
        self,
        process: asyncio.subprocess.Process,
        prompt: bytes,
        cancellation_token: AuditCancellationToken,
    ) -> tuple[bytes, bytes]:
        task = asyncio.create_task(process.communicate(prompt))
        try:
            remaining = self._timeout_seconds
            while True:
                cancellation_token.throw_if_cancelled()
                started = asyncio.get_running_loop().time()
                done, _ = await asyncio.wait({task}, timeout=min(0.1, remaining))
                remaining -= asyncio.get_running_loop().time() - started
                if task in done:
                    return task.result()
                if remaining <= 0:
                    raise CliTimeoutError(
                        f"GigaCode CLI exceeded timeout of {self._timeout_seconds:g} seconds"
                    )
        finally:
            if not task.done():
                task.cancel()


class FakeCliAgentRunner:
    def __init__(
        self,
        results: Mapping[str, CliInteractionFacts | Exception] | None = None,
    ) -> None:
        self._results: dict[str, deque[CliInteractionFacts | Exception]] = defaultdict(deque)
        self.requests: list[CliAgentRequest] = []
        for service_id, result in (results or {}).items():
            self._results[service_id].append(result)

    def enqueue(self, service_id: str, result: CliInteractionFacts | Exception) -> None:
        self._results[service_id].append(result)

    async def run(
        self,
        request: CliAgentRequest,
        *,
        cancellation_token: AuditCancellationToken,
    ) -> CliInteractionFacts:
        cancellation_token.throw_if_cancelled()
        self.requests.append(request)
        if not self._results[request.service_id]:
            return CliInteractionFacts(service_id=request.service_id)
        result = self._results[request.service_id].popleft()
        if isinstance(result, Exception):
            raise result
        return result


def _build_prompt(request: CliAgentRequest, result_path: Path) -> str:
    payload = {
        "service_id": request.service_id,
        "namespace": request.namespace,
        "etalon_path": request.etalon_relative_path,
        "etalon_yaml": request.etalon_yaml,
        "deployment_context": dict(request.deployment_context),
        "result_file": str(result_path),
    }
    return (
        "Analyze exactly one known GitOps service. Do not infer nodes, hierarchy, or a graph. "
        "Return only interaction facts that are directly supported by the supplied etalon YAML. "
        "Write one strict JSON object to result_file, with keys service_id, facts, and warnings. "
        "Each fact has kind (KAFKA_PRODUCE, KAFKA_CONSUME, SYNC_CALL, EXTERNAL_DEPENDENCY), "
        "resource_identifier, evidence {path, yaml_path, fragment}, and optional broker_scope, "
        "target_service_id, protocol, contract. stdout and stderr are diagnostics only.\n\n"
        + json.dumps(payload, ensure_ascii=False, indent=2)
    )


def _read_result(
    *,
    result_path: Path,
    expected_service_id: str,
    max_result_bytes: int,
) -> CliInteractionFacts:
    if not result_path.is_file():
        raise CliResultInvalidError("GigaCode CLI did not write the requested result file")
    if result_path.is_symlink():
        raise CliResultInvalidError("GigaCode CLI result file must not be a symlink")
    size = result_path.stat().st_size
    if size > max_result_bytes:
        raise CliResultInvalidError(
            f"GigaCode CLI result exceeds {max_result_bytes} byte limit: {size}"
        )
    try:
        result = CliInteractionFacts.model_validate_json(result_path.read_bytes())
    except (OSError, ValidationError, ValueError) as exc:
        raise CliResultInvalidError("GigaCode CLI result is not valid strict JSON") from exc
    if result.service_id != expected_service_id:
        raise CliResultInvalidError(
            f"GigaCode CLI result service_id does not match request: {result.service_id}"
        )
    return result


async def _terminate_process(process: asyncio.subprocess.Process) -> None:
    if process.returncode is not None:
        return
    process.terminate()
    try:
        await asyncio.wait_for(process.wait(), timeout=2)
    except TimeoutError:
        process.kill()
        await process.wait()


def _diagnostic(content: bytes, *, limit: int = 500) -> str:
    return content.decode("utf-8", errors="replace")[:limit]
