from pathlib import Path

import pytest

from app.core.config import AppConfig, ConfigError


def test_config_loads_defaults() -> None:
    config = AppConfig.from_environment({})

    assert config.app_env == "local"
    assert config.app_host == "127.0.0.1"
    assert config.app_port == 8000
    assert config.database_url == "sqlite:///./var/data/app.db"
    assert config.repository_allowed_roots == ()
    assert config.agent_cli_enabled is True
    assert config.agent_cli_executable == "gigacode"
    assert config.agent_cli_max_concurrency == 1


def test_config_loads_environment_overrides() -> None:
    config = AppConfig.from_environment(
        {
            "APP_ENV": "test",
            "APP_HOST": "0.0.0.0",
            "APP_PORT": "9000",
            "DATABASE_URL": "sqlite:///./var/data/test.db",
            "REPOSITORY_ALLOWED_ROOTS": "/work/repos;/tmp/fixtures",
            "AGENT_CLI_ENABLED": "false",
            "AGENT_CLI_EXECUTABLE": "gigacode-custom",
            "AGENT_CLI_MAX_CONCURRENCY": "2",
            "AGENT_CLI_TIMEOUT_SECONDS": "30",
            "AGENT_CLI_MAX_RESULT_BYTES": "42",
            "AUDIT_REQUIRE_CLEAN_GIT": "true",
            "AUDIT_ALLOW_NON_GIT": "true",
            "LOG_LEVEL": "debug",
        }
    )

    assert config.app_env == "test"
    assert config.app_port == 9000
    assert config.repository_allowed_roots == (Path("/work/repos"), Path("/tmp/fixtures"))
    assert config.agent_cli_enabled is False
    assert config.agent_cli_executable == "gigacode-custom"
    assert config.agent_cli_max_concurrency == 2
    assert config.agent_cli_timeout_seconds == 30
    assert config.agent_cli_max_result_bytes == 42
    assert config.audit_require_clean_git is True
    assert config.audit_allow_non_git is True
    assert config.log_level == "DEBUG"


def test_config_rejects_invalid_values() -> None:
    with pytest.raises(ConfigError) as exc_info:
        AppConfig.from_environment({"APP_PORT": "not-a-port"})

    assert "app_port" in str(exc_info.value)
    assert "not-a-port" not in str(exc_info.value)


def test_config_rejects_production_without_allowed_roots() -> None:
    with pytest.raises(ConfigError) as exc_info:
        AppConfig.from_environment(
            {
                "APP_ENV": "production",
                "LOG_SOURCE_CONTENT": "true",
            }
        )

    message = str(exc_info.value)
    assert "REPOSITORY_ALLOWED_ROOTS is required in production" in message
    assert "LOG_SOURCE_CONTENT=true is allowed only in local" in message
