import csv
import io
from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_db
from app.dependencies import require
from app.models.user import User
from app.schemas.audit import AuditLogListResponse, AuditVerifyResponse
from app.services.audit_service import AuditService

router = APIRouter(prefix="/audit", tags=["audit"])


@router.get("/", response_model=AuditLogListResponse)
async def list_audit_logs(
    category: str | None = None,
    action: str | None = None,
    search: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    skip: int = Query(0, ge=0, le=10000),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("audit.read")),
):
    service = AuditService(db)
    return await service.list_logs(
        category=category,
        action=action,
        search=search,
        date_from=date_from,
        date_to=date_to,
        skip=skip,
        limit=limit,
    )


@router.get("/verify", response_model=AuditVerifyResponse)
async def verify_audit_chain(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("audit.read")),
):
    service = AuditService(db)
    return await service.verify_chain()


@router.get("/export")
async def export_audit_csv(
    category: str | None = None,
    search: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("audit.read")),
):
    service = AuditService(db)
    result = await service.list_logs(
        category=category,
        search=search,
        date_from=date_from,
        date_to=date_to,
        skip=0,
        limit=500,
    )
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "Timestamp",
        "Actor",
        "Category",
        "Action",
        "Entity Type",
        "Entity ID",
        "Details",
        "IP Address",
        "Entry Hash",
    ])
    for log in result["logs"]:
        writer.writerow([
            log.created_at.isoformat() if log.created_at else "",
            log.actor_label or str(log.actor_user_id or "System"),
            log.category,
            log.action,
            log.entity_type,
            log.entity_id or "",
            log.details or "",
            log.ip_address or "",
            log.entry_hash or "",
        ])
    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=audit_logs.csv"},
    )
