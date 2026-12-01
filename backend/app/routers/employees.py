from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_db
from app.schemas.employee import EmployeeCreate, EmployeeUpdate, EmployeeResponse
from app.services.employee_service import EmployeeService
from app.services.audit_service import AuditService
from app.dependencies import require
from app.models.user import User
import uuid

router = APIRouter(prefix="/employees", tags=["employees"])


@router.get("/")
async def list_employees(
    search: str = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("directory.read.all")),
):
    service = EmployeeService(db)
    return await service.list_employees(search=search, skip=skip, limit=limit)


@router.post("/", response_model=EmployeeResponse)
async def create_employee(
    data: EmployeeCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("directory.write.all")),
):
    service = EmployeeService(db)
    emp = await service.create_employee(data, user.id)
    await AuditService(db).log(
        actor_user_id=user.id,
        actor_label=user.email,
        category="EMPLOYEE",
        action="CREATE_EMPLOYEE",
        entity_type="Employee",
        entity_id=str(emp.id),
        after=data.model_dump(mode="json"),
        ip_address=request.client.host if request.client else "unknown",
        details=f"Provisioned employee {emp.full_name} ({emp.employee_code}).",
    )
    return emp


@router.get("/{employee_id}", response_model=EmployeeResponse)
async def get_employee(
    employee_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("directory.read.all")),
):
    service = EmployeeService(db)
    return await service.get_employee(employee_id)


@router.patch("/{employee_id}", response_model=EmployeeResponse)
async def update_employee(
    employee_id: uuid.UUID,
    data: EmployeeUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("directory.write.all")),
):
    service = EmployeeService(db)
    emp = await service.update_employee(employee_id, data)
    await AuditService(db).log(
        actor_user_id=user.id,
        actor_label=user.email,
        category="EMPLOYEE",
        action="UPDATE_EMPLOYEE",
        entity_type="Employee",
        entity_id=str(employee_id),
        after=data.model_dump(exclude_unset=True, mode="json"),
        ip_address=request.client.host if request.client else "unknown",
        details=f"Updated employee profile {emp.full_name} ({emp.employee_code}).",
    )
    return emp


@router.delete("/{employee_id}")
async def deactivate_employee(
    employee_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require("directory.write.all")),
):
    service = EmployeeService(db)
    await service.deactivate_employee(employee_id)
    await AuditService(db).log(
        actor_user_id=user.id,
        actor_label=user.email,
        category="EMPLOYEE",
        action="DEACTIVATE_EMPLOYEE",
        entity_type="Employee",
        entity_id=str(employee_id),
        ip_address=request.client.host if request.client else "unknown",
        details=f"Deactivated employee ID {employee_id}.",
    )
    return {"message": "Employee deactivated"}