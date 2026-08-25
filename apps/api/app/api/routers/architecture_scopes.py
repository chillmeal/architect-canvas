from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.api.dependencies import get_app_config, get_session
from app.core.config import AppConfig
from app.infrastructure.db.models import AutomatedSystemRecord, ProjectRecord
from app.services.architecture_scope_service import ArchitectureScopeService
from app.services.local_directory_picker import (
    LocalDirectoryPicker,
    LocalDirectoryPickerError,
)

router = APIRouter(tags=["architecture-scopes"])


class AutomatedSystemCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)


class AutomatedSystemPatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)


class AutomatedSystemResponse(BaseModel):
    automated_system_id: str
    name: str
    created_at: datetime
    updated_at: datetime


class FunctionalSubsystemCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)
    repository_path: str | None = None
    settings: dict[str, Any] = Field(default_factory=dict)


class FunctionalSubsystemPatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    repository_path: str | None = None
    settings: dict[str, Any] | None = None


class FunctionalSubsystemResponse(BaseModel):
    functional_subsystem_id: str
    automated_system_id: str
    name: str
    repository_path: str | None
    repository_name: str | None
    settings: dict[str, Any]
    created_at: datetime
    updated_at: datetime


class LocalDirectoryPickerResponse(BaseModel):
    repository_path: str | None
    supported: bool


def get_scope_service(
    config: Annotated[AppConfig, Depends(get_app_config)],
    session: Annotated[Session, Depends(get_session)],
) -> ArchitectureScopeService:
    return ArchitectureScopeService(session=session, config=config)


@router.post(
    "/local-directory-picker",
    response_model=LocalDirectoryPickerResponse,
)
def pick_local_directory() -> LocalDirectoryPickerResponse:
    try:
        selection = LocalDirectoryPicker().pick()
    except LocalDirectoryPickerError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return LocalDirectoryPickerResponse(
        repository_path=selection.repository_path,
        supported=selection.supported,
    )


@router.get(
    "/automated-systems",
    response_model=list[AutomatedSystemResponse],
)
def list_automated_systems(
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
) -> list[AutomatedSystemResponse]:
    return [_system_response(item) for item in service.list_systems()]


@router.post(
    "/automated-systems",
    response_model=AutomatedSystemResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_automated_system(
    request: AutomatedSystemCreateRequest,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
    idempotency_key: Annotated[
        str | None,
        Header(alias="Idempotency-Key"),
    ] = None,
) -> AutomatedSystemResponse:
    return _system_response(
        service.create_system(
            name=request.name,
            idempotency_key=idempotency_key,
        )
    )


@router.get(
    "/automated-systems/{system_id}",
    response_model=AutomatedSystemResponse,
)
def get_automated_system(
    system_id: str,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
) -> AutomatedSystemResponse:
    return _system_response(service.get_system(system_id))


@router.patch(
    "/automated-systems/{system_id}",
    response_model=AutomatedSystemResponse,
)
def patch_automated_system(
    system_id: str,
    request: AutomatedSystemPatchRequest,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
) -> AutomatedSystemResponse:
    return _system_response(service.update_system(system_id=system_id, name=request.name))


@router.delete(
    "/automated-systems/{system_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_automated_system(
    system_id: str,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
) -> Response:
    service.delete_system(system_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/automated-systems/{system_id}/functional-subsystems",
    response_model=list[FunctionalSubsystemResponse],
)
def list_functional_subsystems(
    system_id: str,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
) -> list[FunctionalSubsystemResponse]:
    return [
        _fp_response(item)
        for item in service.list_functional_subsystems(system_id)
    ]


@router.post(
    "/automated-systems/{system_id}/functional-subsystems",
    response_model=FunctionalSubsystemResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_functional_subsystem(
    system_id: str,
    request: FunctionalSubsystemCreateRequest,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
    idempotency_key: Annotated[
        str | None,
        Header(alias="Idempotency-Key"),
    ] = None,
) -> FunctionalSubsystemResponse:
    return _fp_response(
        service.create_functional_subsystem(
            system_id=system_id,
            name=request.name,
            repository_path=request.repository_path,
            settings=request.settings,
            idempotency_key=idempotency_key,
        )
    )


@router.get(
    "/functional-subsystems/{fp_id}",
    response_model=FunctionalSubsystemResponse,
)
def get_functional_subsystem(
    fp_id: str,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
) -> FunctionalSubsystemResponse:
    return _fp_response(service.get_functional_subsystem(fp_id))


@router.patch(
    "/functional-subsystems/{fp_id}",
    response_model=FunctionalSubsystemResponse,
)
def patch_functional_subsystem(
    fp_id: str,
    request: FunctionalSubsystemPatchRequest,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
) -> FunctionalSubsystemResponse:
    fields = request.model_fields_set

    return _fp_response(
        service.update_functional_subsystem(
            fp_id=fp_id,
            name=request.name,
            repository_path=request.repository_path,
            repository_path_present="repository_path" in fields,
            settings=request.settings,
        )
    )


@router.delete(
    "/functional-subsystems/{fp_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_functional_subsystem(
    fp_id: str,
    service: Annotated[ArchitectureScopeService, Depends(get_scope_service)],
) -> Response:
    service.delete_functional_subsystem(fp_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _system_response(record: AutomatedSystemRecord) -> AutomatedSystemResponse:
    return AutomatedSystemResponse(
        automated_system_id=record.automated_system_id,
        name=record.name,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def _fp_response(record: ProjectRecord) -> FunctionalSubsystemResponse:
    if record.automated_system_id is None:
        raise RuntimeError(
            "Functional subsystem is missing automated_system_id"
        )

    return FunctionalSubsystemResponse(
        functional_subsystem_id=record.project_id,
        automated_system_id=record.automated_system_id,
        name=record.name,
        repository_path=record.repository_root,
        repository_name=(
            Path(record.repository_root).name
            if record.repository_root
            else None
        ),
        settings=record.settings,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )
