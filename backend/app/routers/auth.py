from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_db
from app.schemas.auth import LoginRequest, ChangePasswordRequest
from app.services.auth_service import AuthService
from app.services.audit_service import AuditService
from app.dependencies import get_current_user, get_current_session
from app.models.user import User, Session
from app.config import settings
from app.exceptions import AppError

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/login")
async def login(
    req: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    service = AuthService(db)
    audit = AuditService(db)
    client_ip = request.client.host if request.client else "unknown"
    try:
        user = await service.authenticate_user(req.email, req.password)
    except AppError as exc:
        # Standalone commit ensures failed login audit survives even when request errors out
        await audit.log(
            actor_user_id=None,
            actor_label=req.email,
            category="AUTH",
            action="LOGIN_FAILED",
            entity_type="User",
            entity_id=req.email,
            ip_address=client_ip,
            details=f"Failed login attempt for {req.email}: {exc.detail}",
            standalone=True,
        )
        raise

    session = await service.create_session(
        user_id=user.id,
        ip_address=client_ip,
        user_agent=request.headers.get("user-agent", ""),
        user=user,
    )
    await audit.log(
        actor_user_id=user.id,
        actor_label=f"{user.email} ({user.full_name or 'User'})",
        category="AUTH",
        action="LOGIN_SUCCESS",
        entity_type="User",
        entity_id=str(user.id),
        ip_address=client_ip,
        details=f"User {user.email} signed in successfully.",
    )

    # Set session cookie
    response.set_cookie(
        key="wcrm_session",
        value=session.token,
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite=settings.COOKIE_SAMESITE,
        max_age=settings.SESSION_EXPIRE_HOURS * 3600,
        path="/",
    )
    # Set CSRF cookie (readable by JS)
    response.set_cookie(
        key="wcrm_csrf",
        value=session.csrf_token,
        httponly=False,
        secure=settings.COOKIE_SECURE,
        samesite=settings.COOKIE_SAMESITE,
        max_age=settings.SESSION_EXPIRE_HOURS * 3600,
        path="/",
    )

    permissions = await service.get_user_permissions(user)

    return {
        "user": {
            "id": str(user.id),
            "email": user.email,
            "full_name": user.full_name,
            "is_active": user.is_active,
            "is_superuser": user.is_superuser,
            "permissions": permissions,
            "employee_id": str(user.employee.id) if user.employee else None,
            "created_at": str(user.created_at),
        },
        "csrf_token": session.csrf_token,
    }


@router.get("/me")
async def get_me(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    service = AuthService(db)
    permissions = await service.get_user_permissions(user)

    return {
        "id": str(user.id),
        "email": user.email,
        "full_name": user.full_name,
        "is_active": user.is_active,
        "is_superuser": user.is_superuser,
        "permissions": permissions,
        "employee_id": str(user.employee.id) if user.employee else None,
        "created_at": str(user.created_at),
    }


@router.post("/change-password")
async def change_password(
    req: ChangePasswordRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    session: Session = Depends(get_current_session),
):
    user = session.user
    service = AuthService(db)
    await service.change_password(
        user=user,
        current_password=req.current_password,
        new_password=req.new_password,
        current_token=session.token,
    )
    await AuditService(db).log(
        actor_user_id=user.id,
        actor_label=user.email,
        category="AUTH",
        action="CHANGE_PASSWORD",
        entity_type="User",
        entity_id=str(user.id),
        ip_address=request.client.host if request.client else "unknown",
        details=f"User {user.email} updated password.",
    )
    return {"message": "Password updated successfully"}


@router.post("/logout")
async def logout(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    session: Session = Depends(get_current_session),
):
    user = session.user
    await AuthService(db).destroy_session(session.token)
    audit = AuditService(db)
    await audit.log(
        actor_user_id=user.id,
        actor_label=f"{user.email} ({user.full_name or 'User'})",
        category="AUTH",
        action="LOGOUT",
        entity_type="User",
        entity_id=str(user.id),
        ip_address=request.client.host if request.client else "unknown",
        details=f"User {user.email} signed out.",
    )
    response.delete_cookie("wcrm_session", path="/")
    response.delete_cookie("wcrm_csrf", path="/")
    return {"message": "Logged out"}
