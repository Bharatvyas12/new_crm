from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, delete, and_
from sqlalchemy.orm import selectinload
from app.models.user import User, Session
from app.models.rbac import UserRole, RolePermission, Role
from app.utils.security import verify_password, hash_password, generate_session_token, generate_csrf_token
from app.exceptions import UnauthorizedError, ConflictError, BusinessRuleError
from app.config import settings
from datetime import datetime, timedelta, timezone
import uuid


class AuthService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def authenticate_user(self, email: str, password: str) -> User:
        normalized_email = (email or "").strip().lower()
        result = await self.db.execute(
            select(User)
            .where(func.lower(User.email) == normalized_email)
            .options(selectinload(User.employee))
        )
        user = result.scalars().first()

        if not user or not verify_password(user.hashed_password, password):
            raise UnauthorizedError("Invalid email or password")
        if not user.is_active:
            raise UnauthorizedError("Account is disabled")
        return user

    async def _is_admin_user(self, user: User) -> bool:
        if user.is_superuser:
            return True
        result = await self.db.execute(
            select(UserRole)
            .where(UserRole.user_id == user.id)
            .options(selectinload(UserRole.role))
        )
        return any(ur.role.is_admin for ur in result.scalars().all())

    async def create_session(
        self,
        user_id: uuid.UUID,
        ip_address: str,
        user_agent: str,
        user: User | None = None,
    ) -> Session:
        now = datetime.now(timezone.utc)
        target_user = user
        if target_user is None:
            res = await self.db.execute(select(User).where(User.id == user_id))
            target_user = res.scalars().first()

        if target_user and not await self._is_admin_user(target_user):
            existing_res = await self.db.execute(
                select(Session).where(
                    and_(Session.user_id == user_id, Session.expires_at > now)
                )
            )
            if existing_res.scalars().first():
                raise ConflictError("Account is already logged in on another device. Sign out from Device 1 first.")

        token = generate_session_token()
        csrf_token = generate_csrf_token()
        expires_at = now + timedelta(hours=settings.SESSION_EXPIRE_HOURS)

        session = Session(
            user_id=user_id,
            token=token,
            csrf_token=csrf_token,
            expires_at=expires_at,
            ip_address=ip_address,
            user_agent=user_agent,
        )
        self.db.add(session)
        await self.db.flush()
        return session

    async def change_password(
        self, user: User, current_password: str, new_password: str, current_token: str | None = None
    ) -> None:
        if not verify_password(user.hashed_password, current_password):
            raise UnauthorizedError("Current password is incorrect")
        if current_password == new_password:
            raise BusinessRuleError("New password must be different from current password")

        user.hashed_password = hash_password(new_password)
        # Revoke all other sessions for security
        stmt = delete(Session).where(Session.user_id == user.id)
        if current_token:
            stmt = stmt.where(Session.token != current_token)
        await self.db.execute(stmt)
        await self.db.flush()

    async def get_user_permissions(self, user: User) -> list[str]:
        if user.is_superuser:
            return ["*"]

        result = await self.db.execute(
            select(UserRole)
            .where(UserRole.user_id == user.id)
            .options(
                selectinload(UserRole.role)
                .selectinload(Role.role_permissions)
                .selectinload(RolePermission.permission)
            )
        )
        user_roles = result.scalars().all()

        permissions = set()
        for ur in user_roles:
            if ur.role.is_admin:
                return ["*"]
            for rp in ur.role.role_permissions:
                permissions.add(rp.permission.code)
        return list(permissions)

    async def destroy_session(self, token: str) -> None:
        result = await self.db.execute(
            select(Session).where(Session.token == token)
        )
        session = result.scalars().first()
        if session:
            await self.db.delete(session)
            await self.db.flush()
