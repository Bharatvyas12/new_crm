import pytest
import pytest_asyncio
import uuid
from datetime import datetime, timezone, timedelta
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models.task import Task, TaskAssignment, TaskSubmission, TaskStatus
from app.models.ledger import LedgerEntry, EmployeeAdvance, AdvanceStatus, LedgerEntryType
from app.models.employee import Employee
from app.services.task_service import TaskService
from app.services.ledger_service import LedgerService
from app.services.payroll_service import PayrollService
from app.schemas.task import TaskCreate, TaskSubmitRequest, TaskReviewRequest
from app.schemas.ledger import AdvanceRequest
from app.exceptions import BusinessRuleError, ForbiddenError, NotFoundError


@pytest_asyncio.fixture(loop_scope="function")
async def async_db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async_session = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with async_session() as session:
        yield session

    await engine.dispose()


@pytest.mark.asyncio
async def test_task_analytics_and_assignee_validation(async_db):
    svc = TaskService(async_db)
    user_id = uuid.uuid4()
    emp_assigned = uuid.uuid4()
    emp_unassigned = uuid.uuid4()

    # Create task assigned to emp_assigned
    t_create = TaskCreate(
        title="Restock Shelves",
        description="Priority restocking",
        priority="HIGH",
        due_date=datetime.now(timezone.utc) + timedelta(days=1),
        employee_ids=[emp_assigned],
    )
    task = await svc.create_task(t_create, user_id)
    assert task.status == TaskStatus.DRAFT.value

    # Publish task
    await svc.publish_task(task.id)

    # Submitting by unassigned employee should raise ForbiddenError
    with pytest.raises(ForbiddenError):
        await svc.submit_task(task.id, emp_unassigned, TaskSubmitRequest(notes="Done"))

    # Submitting by assigned employee succeeds
    sub = await svc.submit_task(task.id, emp_assigned, TaskSubmitRequest(notes="Finished all shelves"))
    assert sub.status == "PENDING"

    # Analytics check
    analytics = await svc.get_analytics()
    assert analytics["total_tasks"] >= 1
    assert "counts_by_status" in analytics


@pytest.mark.asyncio
async def test_ledger_overdraw_protection_and_export(async_db):
    svc = LedgerService(async_db)
    emp_id = uuid.uuid4()

    # Exceeding single advance limit (> 50,000) raises BusinessRuleError
    with pytest.raises(BusinessRuleError):
        await svc.request_advance(emp_id, AdvanceRequest(amount=60000.0, reason="Too high"))

    # Valid advance succeeds
    adv = await svc.request_advance(emp_id, AdvanceRequest(amount=15000.0, reason="Medical"))
    assert adv.amount == 15000.0
    assert adv.status == AdvanceStatus.PENDING.value

    # Export CSV check
    csv_str = await svc.export_ledger_csv(employee_id=emp_id)
    assert "Entry ID,Employee ID,Type,Amount" in csv_str


@pytest.mark.asyncio
async def test_payroll_generate_monthly_idempotency(async_db):
    svc = PayrollService(async_db)
    user_id = uuid.uuid4()

    # Generate payroll for 2026-11
    res1 = await svc.generate_monthly_payroll("2026-11", user_id, notes="November 2026 Payroll")
    assert "period_start" in res1
    assert res1["period_start"] == "2026-11-01"

    # Second call for same month returns existing run without duplicate rows
    res2 = await svc.generate_monthly_payroll("2026-11", user_id)
    assert str(res1["id"]) == str(res2["id"])
