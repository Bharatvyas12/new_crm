from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm import selectinload
from app.database import get_db
from app.models.user import User, Session
from app.models.rbac import UserRole, RolePermission, Role
from app.exceptions import UnauthorizedError, ForbiddenError, BusinessRuleError
from datetime import datetime, timezone
import secrets
import uuid


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


async def get_current_session(
    request: Request, db: AsyncSession = Depends(get_db)
) -> Session:
    session_token = request.cookies.get("wcrm_session")
    if not session_token:
        raise UnauthorizedError("Not authenticated")

    result = await db.execute(
        select(Session)
        .where(Session.token == session_token)
        .options(selectinload(Session.user).selectinload(User.employee))
    )
    session = result.scalars().first()

    if not session or _ensure_utc(session.expires_at) < datetime.now(timezone.utc):
        raise UnauthorizedError("Session expired or invalid")

    if not session.user or not session.user.is_active:
        raise UnauthorizedError("Account is disabled")

    # Enforce double-submit CSRF check on state-changing requests authenticated via cookies
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        csrf_header = request.headers.get("x-csrf-token") or ""
        if not session.csrf_token or not secrets.compare_digest(csrf_header, session.csrf_token):
            raise ForbiddenError("Invalid or missing CSRF token")

    return session


async def get_current_user(
    session: Session = Depends(get_current_session),
) -> User:
    return session.user


def require_employee_id(user: User) -> uuid.UUID:
    """Returns linked Employee UUID or raises clear BusinessRuleError."""
    if not user.employee:
        raise BusinessRuleError("No employee profile associated with this account")
    return user.employee.id


async def user_has_permission(
    db: AsyncSession, user: User, permission_code: str
) -> bool:
    if user.is_superuser:
        return True

    result = await db.execute(
        select(UserRole)
        .where(UserRole.user_id == user.id)
        .options(
            selectinload(UserRole.role)
            .selectinload(Role.role_permissions)
            .selectinload(RolePermission.permission)
        )
    )
    user_roles = result.scalars().all()
    for ur in user_roles:
        if ur.role.is_admin:
            return True
        for rp in ur.role.role_permissions:
            if rp.permission.code == permission_code:
                return True
    return False


def require(permission_code: str):
    """Dependency factory that checks the current user has a specific permission."""

    async def permission_checker(
        user: User = Depends(get_current_user),
        db: AsyncSession = Depends(get_db),
    ) -> User:
        if await user_has_permission(db, user, permission_code):
            return user

        raise ForbiddenError(
            f"Missing permission: {permission_code}"
        )

    return permission_checker
