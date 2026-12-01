from pydantic import BaseModel
from typing import Any
from datetime import datetime
import uuid


class AuditLogResponse(BaseModel):
    id: uuid.UUID
    actor_user_id: uuid.UUID | None = None
    actor_label: str | None = None
    category: str
    action: str
    entity_type: str
    entity_id: str | None = None
    before: dict[str, Any] | None = None
    after: dict[str, Any] | None = None
    ip_address: str | None = None
    request_id: str | None = None
    details: str | None = None
    prev_hash: str | None = None
    entry_hash: str | None = None
    created_at: datetime

    model_config = {"from_attributes": True}


class AuditLogListResponse(BaseModel):
    logs: list[AuditLogResponse]
    total: int


class AuditVerifyResponse(BaseModel):
    valid: bool
    checked: int
    broken_id: str | None = None
