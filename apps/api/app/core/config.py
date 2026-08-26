from __future__ import annotations

from collections.abc import Mapping
from os import environ
from pathlib import Path
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class ConfigError(RuntimeError):
    def __init__(self, errors: list[str]) -> None:
        self.errors = errors
        super().__init__("Invalid application configuration: " + "; ".join(errors))


class AppConfig(BaseModel):
    model_config = ConfigDict(frozen=True)

    app_env: Literal["local", "test", "production"] = "local"
    app_host: str = "127.0.0.1"
    app_port: int = Field(default=8000, ge=1, le=65535)
    database_url: str = "sqlite:///./var/data/app.db"
    repository_allowed_roots: tuple[Path, ...] = ()
    agent_cli_enabled: bool = True
    agent_cli_executable: str = "gigacode"
    agent_cli_timeout_seconds: int = Field(default=120, ge=1, le=3600)
    agent_cli_max_concurrency: int = Field(default=1, ge=1, le=16)
    agent_cli_max_result_bytes: int = Field(default=1_048_576, ge=1, le=16_777_216)
    audit_require_clean_git: bool = False
    audit_allow_non_git: bool = False
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    log_source_content: bool = False

    @classmethod
    def from_environment(cls, env: Mapping[str, str] | None = None) -> Self:
        source = env if env is not None else environ
        raw_config = {
            "app_env": source.get("APP_ENV", "local"),
            "app_host": source.get("APP_HOST", "127.0.0.1"),
            "app_port": source.get("APP_PORT", "8000"),
            "database_url": source.get("DATABASE_URL", "sqlite:///./var/data/app.db"),
            "repository_allowed_roots": source.get("REPOSITORY_ALLOWED_ROOTS", ""),
            "agent_cli_enabled": source.get("AGENT_CLI_ENABLED", "true"),
            "agent_cli_executable": source.get("AGENT_CLI_EXECUTABLE", "gigacode"),
            "agent_cli_timeout_seconds": source.get("AGENT_CLI_TIMEOUT_SECONDS", "120"),
            "agent_cli_max_concurrency": source.get("AGENT_CLI_MAX_CONCURRENCY", "1"),
            "agent_cli_max_result_bytes": source.get("AGENT_CLI_MAX_RESULT_BYTES", "1048576"),
            "audit_require_clean_git": source.get("AUDIT_REQUIRE_CLEAN_GIT", "false"),
            "audit_allow_non_git": source.get("AUDIT_ALLOW_NON_GIT", "false"),
            "log_level": source.get("LOG_LEVEL", "INFO").upper(),
            "log_source_content": source.get("LOG_SOURCE_CONTENT", "false"),
        }
        try:
            return cls.model_validate(raw_config)
        except ValueError as exc:
            raise ConfigError(_sanitize_validation_errors(exc)) from exc

    def __repr__(self) -> str:
        values = self.model_dump()
        return f"AppConfig({values!r})"

    @field_validator("repository_allowed_roots", mode="before")
    @classmethod
    def parse_allowed_roots(cls, value: str | tuple[Path, ...] | list[Path]) -> tuple[Path, ...]:
        if isinstance(value, str):
            if not value.strip():
                return ()
            parts = [item.strip() for item in value.split(";") if item.strip()]
            return tuple(Path(item) for item in parts)
        return tuple(value)

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("DATABASE_URL must not be empty")
        if not value.startswith("sqlite:///"):
            raise ValueError("Only sqlite:/// DATABASE_URL is supported in MVP")
        return value

    @field_validator("agent_cli_executable")
    @classmethod
    def validate_agent_cli_executable(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("AGENT_CLI_EXECUTABLE must not be empty")
        return value.strip()

    @model_validator(mode="after")
    def validate_sensitive_values(self) -> Self:
        errors = []
        if self.app_env == "production" and not self.repository_allowed_roots:
            errors.append("REPOSITORY_ALLOWED_ROOTS is required in production")
        if self.log_source_content and self.app_env != "local":
            errors.append("LOG_SOURCE_CONTENT=true is allowed only in local")
        if errors:
            raise ValueError("; ".join(errors))
        return self

    def safe_public_dict(self) -> dict[str, object]:
        values = self.model_dump(mode="json")
        return values


def _sanitize_validation_errors(exc: ValueError) -> list[str]:
    if not hasattr(exc, "errors"):
        return [str(exc).replace("\n", " ")]
    errors = []
    for error in exc.errors():  # type: ignore[attr-defined]
        location = ".".join(str(part) for part in error.get("loc", ())) or "config"
        message = str(error.get("msg", "invalid value"))
        errors.append(f"{location}: {message}")
    return errors
