from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_db
from app.schemas.order import OrderCreate, OrderStatusUpdate, OrderResponse, PODRequest
from app.services.order_service import OrderService
from app.services.audit_service import AuditService
from app.dependencies import require, require_employee_id, user_has_permission
from app.models.user import User
import uuid

router = APIRouter(prefix="/orders", tags=["orders"])


@router.get("/")
async def list_orders(
    status: str | None = None,
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.read.all")),
):
    service = OrderService(db)
    return await service.list_orders(status=status, skip=skip, limit=limit)


@router.get("/pool")
async def get_order_pool(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.claim")),
):
    """Get all broadcasted orders available for claiming."""
    service = OrderService(db)
    return await service.list_orders(status="BROADCASTED", skip=0, limit=100)


@router.post("/", response_model=OrderResponse)
async def create_order(
    data: OrderCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.create")),
):
    service = OrderService(db)
    return await service.create_order(data, user.id)


@router.get("/me/claimed")
async def my_claimed_orders(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.claim")),
):
    emp_id = require_employee_id(user)
    service = OrderService(db)
    return await service.get_employee_orders(emp_id)


@router.get("/{order_id}", response_model=OrderResponse)
async def get_order(
    order_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.read.all")),
):
    service = OrderService(db)
    return await service.get_order(order_id)


@router.post("/{order_id}/broadcast")
async def broadcast_order(
    order_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.broadcast")),
):
    service = OrderService(db)
    order = await service.broadcast_order(order_id, user.id)
    await AuditService(db).log(
        actor_user_id=user.id,
        actor_label=user.email,
        category="ORDER",
        action="BROADCAST_ORDER",
        entity_type="Order",
        entity_id=str(order.id),
        ip_address=request.client.host if request.client else "unknown",
        details=f"Broadcasted order {order.id} to active workforce pool.",
    )
    return {"message": "Order broadcasted", "order_id": str(order.id)}


@router.post("/{order_id}/claim")
async def claim_order(
    order_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.claim")),
):
    emp_id = require_employee_id(user)
    service = OrderService(db)
    claim = await service.claim_order(order_id, emp_id, user_id=user.id)
    await AuditService(db).log(
        actor_user_id=user.id,
        actor_label=user.email,
        category="ORDER",
        action="ATOMIC_CLAIM",
        entity_type="Order",
        entity_id=str(order_id),
        ip_address=request.client.host if request.client else "unknown",
        details=f"Employee {user.full_name or user.email} acquired lock and claimed order.",
    )
    return {"message": "Order claimed", "claim_id": str(claim.id)}


@router.post("/{order_id}/status")
async def update_order_status(
    order_id: uuid.UUID,
    data: OrderStatusUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.update.status")),
):
    is_manager = await user_has_permission(db, user, "orders.broadcast")
    actor_emp_id = user.employee.id if user.employee else None
    if not is_manager and not actor_emp_id:
        actor_emp_id = require_employee_id(user)
    service = OrderService(db)
    order = await service.update_order_status(
        order_id,
        data.status,
        user.id,
        data.notes,
        actor_employee_id=actor_emp_id,
        is_manager=is_manager,
    )
    return {"message": f"Status updated to {order.status}"}


@router.post("/{order_id}/deliver")
async def deliver_order(
    order_id: uuid.UUID,
    data: PODRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("orders.update.status")),
):
    is_manager = await user_has_permission(db, user, "orders.broadcast")
    actor_emp_id = user.employee.id if user.employee else None
    if not is_manager and not actor_emp_id:
        actor_emp_id = require_employee_id(user)
    service = OrderService(db)
    order = await service.deliver_order(
        order_id,
        data,
        user.id,
        actor_employee_id=actor_emp_id,
        is_manager=is_manager,
    )
    return {"message": "Order delivered", "delivered_at": str(order.delivered_at)}
