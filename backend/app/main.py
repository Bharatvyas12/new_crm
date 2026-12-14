from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from app.config import settings
from app.exceptions import AppError

from app.routers import (
    auth,
    employees,
    attendance,
    tasks,
    orders,
    leaves,
    ledger,
    complaints,
    payroll,
    roles,
    settings as settings_router,
    sync,
    audit,
)
from contextlib import asynccontextmanager


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Auto-create tables on startup in Render PostgreSQL
    try:
        from app.database import engine, Base
        import app.models  # Ensure all model tables are registered
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            # Ensure audit_logs upgrade columns exist on legacy DB schemas
            from sqlalchemy import text
            for col_sql in (
                "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_label VARCHAR(120)",
                "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS prev_hash VARCHAR(64)",
                "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS entry_hash VARCHAR(64)",
            ):
                try:
                    await conn.execute(text(col_sql))
                except Exception:
                    pass
        print("[Startup] Database tables initialized successfully.")
    except Exception as e:
        print(f"[Startup] DB initialization note: {e}")

    # Load persistent store from PostgreSQL & start 24x7 IST notification scheduler
    scheduler_task = None
    try:
        from app.routers.sync import load_store_from_postgres, notification_scheduler_loop
        import asyncio
        await load_store_from_postgres()
        scheduler_task = asyncio.create_task(notification_scheduler_loop())
    except Exception as e:
        print(f"[Startup] Sync store load note: {e}")

    try:
        yield
    finally:
        if scheduler_task is not None:
            scheduler_task.cancel()
            try:
                await scheduler_task
            except BaseException:
                pass


def create_app() -> FastAPI:
    app = FastAPI(
        title=settings.PROJECT_NAME,
        version="1.0.0",
        openapi_url=f"{settings.API_V1_STR}/openapi.json",
        docs_url=f"{settings.API_V1_STR}/docs",
        lifespan=lifespan,
    )

    # Restrictive credentialed CORS using configured origins (+ Vercel preview/production subdomains)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_origin_regex=r"^https://new-crm.*\.vercel\.app$",
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Sync-Token", "Cache-Control", "Pragma", "Expires"],
    )

    # Custom exception handler
    @app.exception_handler(AppError)
    async def app_error_handler(request: Request, exc: AppError):
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "detail": exc.detail,
                "error_code": exc.error_code,
                **({"extra": exc.extra} if exc.extra else {}),
            },
        )

    @app.exception_handler(Exception)
    async def generic_exception_handler(request: Request, exc: Exception):
        import logging
        logging.getLogger("uvicorn.error").error(f"Unhandled Exception at {request.url}: {exc}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={
                "detail": "An internal server error occurred. Please contact system support.",
                "error_code": "INTERNAL_SERVER_ERROR",
            },
        )

    # Register all routers
    prefix = settings.API_V1_STR
    app.include_router(auth.router, prefix=prefix)
    app.include_router(employees.router, prefix=prefix)
    app.include_router(attendance.router, prefix=prefix)
    app.include_router(tasks.router, prefix=prefix)
    app.include_router(orders.router, prefix=prefix)
    app.include_router(leaves.router, prefix=prefix)
    app.include_router(ledger.router, prefix=prefix)
    app.include_router(complaints.router, prefix=prefix)
    app.include_router(payroll.router, prefix=prefix)
    app.include_router(roles.router, prefix=prefix)
    app.include_router(settings_router.router, prefix=prefix)
    app.include_router(sync.router, prefix=prefix)
    app.include_router(audit.router, prefix=prefix)

    @app.get("/health")
    async def health_check():
        return {"status": "healthy", "version": "1.0.0"}

    return app


app = create_app()