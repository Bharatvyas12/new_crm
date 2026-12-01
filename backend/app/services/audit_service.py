from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, and_, or_
from app.models.audit import AuditLog
from datetime import datetime, timezone
import hashlib
import json
import uuid
from typing import Any


SENSITIVE_FIELD_KEYS = {
    "password",
    "initialpassword",
    "hashed_password",
    "password_hash",
    "bankaccount",
    "bank_account",
    "bankifsc",
    "bank_ifsc",
    "upiid",
    "upi_id",
    "token",
    "csrf_token",
    "secret",
    "vapid_private_key",
    "pin",
}


def redact_sensitive_data(data: Any) -> Any:
    """Recursively masks passwords, bank/UPI details, and tokens in audit payloads."""
    if isinstance(data, dict):
        redacted = {}
        for k, v in data.items():
            norm_k = str(k).lower().replace("-", "_")
            if norm_k in SENSITIVE_FIELD_KEYS and v not in (None, "", "—"):
                redacted[k] = "***REDACTED***"
            else:
                redacted[k] = redact_sensitive_data(v)
        return redacted
    if isinstance(data, list):
        return [redact_sensitive_data(item) for item in data]
    return data


def compute_audit_hash(
    prev_hash: str,
    category: str,
    action: str,
    entity_type: str,
    entity_id: str | None,
    before: Any,
    after: Any,
    details: str | None,
    created_at_iso: str,
) -> str:
    canonical = json.dumps(
        {
            "prev_hash": prev_hash,
            "category": category,
            "action": action,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "before": before,
            "after": after,
            "details": details,
            "created_at": created_at_iso,
        },
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class AuditService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def _build_entry(
        self,
        session: AsyncSession,
        actor_user_id: uuid.UUID | None,
        category: str,
        action: str,
        entity_type: str,
        entity_id: str | None = None,
        before: dict[str, Any] | None = None,
        after: dict[str, Any] | None = None,
        ip_address: str | None = None,
        request_id: str | None = None,
        details: str | None = None,
        actor_label: str | None = None,
    ) -> AuditLog:
        safe_before = redact_sensitive_data(before) if before is not None else None
        safe_after = redact_sensitive_data(after) if after is not None else None
        created_at = datetime.now(timezone.utc)

        last_res = await session.execute(
            select(AuditLog.entry_hash)
            .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
            .limit(1)
        )
        prev_hash = last_res.scalar() or "GENESIS"

        entry_hash = compute_audit_hash(
            prev_hash=prev_hash,
            category=category,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            before=safe_before,
            after=safe_after,
            details=details,
            created_at_iso=created_at.isoformat(),
        )

        return AuditLog(
            actor_user_id=actor_user_id,
            actor_label=actor_label,
            category=category,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            before=safe_before,
            after=safe_after,
            ip_address=ip_address,
            request_id=request_id,
            details=details,
            prev_hash=prev_hash,
            entry_hash=entry_hash,
            created_at=created_at,
        )

    async def log(
        self,
        actor_user_id: uuid.UUID | None,
        category: str,
        action: str,
        entity_type: str,
        entity_id: str | None = None,
        before: dict[str, Any] | None = None,
        after: dict[str, Any] | None = None,
        ip_address: str | None = None,
        request_id: str | None = None,
        details: str | None = None,
        actor_label: str | None = None,
        standalone: bool = False,
    ) -> AuditLog:
        if standalone:
            from app.database import AsyncSessionLocal
            async with AsyncSessionLocal() as isolated_session:
                entry = await self._build_entry(
                    isolated_session,
                    actor_user_id=actor_user_id,
                    category=category,
                    action=action,
                    entity_type=entity_type,
                    entity_id=entity_id,
                    before=before,
                    after=after,
                    ip_address=ip_address,
                    request_id=request_id,
                    details=details,
                    actor_label=actor_label,
                )
                isolated_session.add(entry)
                await isolated_session.commit()
                return entry

        entry = await self._build_entry(
            self.db,
            actor_user_id=actor_user_id,
            category=category,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            before=before,
            after=after,
            ip_address=ip_address,
            request_id=request_id,
            details=details,
            actor_label=actor_label,
        )
        self.db.add(entry)
        await self.db.flush()
        return entry

    async def list_logs(
        self,
        category: str | None = None,
        action: str | None = None,
        search: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        skip: int = 0,
        limit: int = 50,
    ) -> dict:
        query = select(AuditLog)
        count_query = select(func.count(AuditLog.id))
        filters = []

        if category and category.upper() != "ALL":
            filters.append(AuditLog.category == category.upper())
        if action:
            filters.append(AuditLog.action.ilike(f"%{action.strip()}%"))
        if search and search.strip():
            term = f"%{search.strip()}%"
            filters.append(
                or_(
                    AuditLog.details.ilike(term),
                    AuditLog.entity_type.ilike(term),
                    AuditLog.entity_id.ilike(term),
                    AuditLog.action.ilike(term),
                    AuditLog.actor_label.ilike(term),
                    AuditLog.ip_address.ilike(term),
                )
            )
        if date_from:
            try:
                dt_from = datetime.strptime(date_from.strip(), "%Y-%m-%d").replace(tzinfo=timezone.utc)
                filters.append(AuditLog.created_at >= dt_from)
            except ValueError:
                pass
        if date_to:
            try:
                dt_to = datetime.strptime(date_to.strip(), "%Y-%m-%d").replace(
                    hour=23, minute=59, second=59, tzinfo=timezone.utc
                )
                filters.append(AuditLog.created_at <= dt_to)
            except ValueError:
                pass

        if filters:
            query = query.where(and_(*filters))
            count_query = count_query.where(and_(*filters))

        total = (await self.db.execute(count_query)).scalar() or 0
        res = await self.db.execute(
            query.order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
            .offset(skip)
            .limit(limit)
        )
        logs = res.scalars().all()
        return {"logs": logs, "total": total}

    async def verify_chain(self) -> dict:
        res = await self.db.execute(
            select(AuditLog).order_by(AuditLog.created_at.asc(), AuditLog.id.asc())
        )
        logs = res.scalars().all()
        expected_prev = "GENESIS"
        checked = 0

        for entry in logs:
            checked += 1
            if entry.prev_hash and entry.prev_hash != expected_prev:
                return {"valid": False, "checked": checked, "broken_id": str(entry.id)}
            if entry.entry_hash:
                created_iso = (
                    entry.created_at.replace(tzinfo=timezone.utc).isoformat()
                    if entry.created_at and entry.created_at.tzinfo is None
                    else (entry.created_at.isoformat() if entry.created_at else "")
                )
                recomputed = compute_audit_hash(
                    prev_hash=entry.prev_hash or "GENESIS",
                    category=entry.category,
                    action=entry.action,
                    entity_type=entry.entity_type,
                    entity_id=entry.entity_id,
                    before=entry.before,
                    after=entry.after,
                    details=entry.details,
                    created_at_iso=created_iso,
                )
                if recomputed != entry.entry_hash:
                    return {"valid": False, "checked": checked, "broken_id": str(entry.id)}
                expected_prev = entry.entry_hash

        return {"valid": True, "checked": checked, "broken_id": None}
