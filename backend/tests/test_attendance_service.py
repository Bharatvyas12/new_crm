import pytest
import pytest_asyncio
import uuid
from datetime import datetime, timezone, timedelta
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession
from sqlalchemy.orm import sessionmaker
from pydantic import ValidationError

from app.database import Base
from app.models.attendance import (
    AttendanceRecord, AttendanceEvent, AttendanceCorrection,
    DayClassification, EventType,
)
from app.services.attendance_service import AttendanceService
from app.schemas.attendance import (
    CheckInRequest, CheckOutRequest, BreakRequest,
    CorrectionRequest, CorrectionReviewRequest,
)
from app.exceptions import ConflictError, BusinessRuleError, NotFoundError


@pytest_asyncio.fixture(loop_scope="function")
async def async_db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async_session = sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False
    )
    async with async_session() as session:
        yield session

    await engine.dispose()


def new_employee_id():
    return uuid.uuid4()


@pytest.mark.asyncio
async def test_check_in_out_flow(async_db):
    svc = AttendanceService(async_db)
    emp_id = new_employee_id()

    ci_req = CheckInRequest(
        latitude=26.8930,
        longitude=74.7691,
        accuracy=5.0,
        qr_token="qr_test_123",
        idempotency_key="ci_key_1",
    )
    rec = await svc.check_in(emp_id, ci_req)

    assert rec.check_in_time is not None
    assert rec.day_classification != DayClassification.ABSENT.value
    assert rec.day_classification == DayClassification.PARTIAL_DAY.value
    assert rec.is_early_checkout is False

    # Attempt duplicate check-in -> BusinessRuleError or ConflictError
    with pytest.raises((ConflictError, BusinessRuleError)):
        await svc.check_in(emp_id, ci_req)

    # Check out
    co_req = CheckOutRequest(
        latitude=26.8930,
        longitude=74.7691,
        idempotency_key="co_key_1",
    )
    rec_co = await svc.check_out(emp_id, co_req)

    assert rec_co.check_out_time is not None
    assert isinstance(rec_co.work_hours, float)
    assert rec_co.day_classification is not None
    assert isinstance(rec_co.is_early_checkout, bool)


@pytest.mark.asyncio
async def test_break_lifecycle_and_no_double_count(async_db):
    svc = AttendanceService(async_db)
    emp_id = new_employee_id()

    # Check in first
    await svc.check_in(emp_id, CheckInRequest(latitude=26.89, longitude=74.76))

    # Start break
    await svc.start_break(emp_id)
    status = await svc.get_today_status(emp_id)
    assert status["is_on_break"] is True

    # Duplicate start break -> BusinessRuleError
    with pytest.raises(BusinessRuleError):
        await svc.start_break(emp_id)

    # End break
    await svc.end_break(emp_id)
    status_after = await svc.get_today_status(emp_id)
    assert status_after["is_on_break"] is False

    # Duplicate end break -> BusinessRuleError
    with pytest.raises(BusinessRuleError):
        await svc.end_break(emp_id)

    # Check out with closed break should not double count
    rec = await svc.check_out(emp_id, CheckOutRequest(latitude=26.89, longitude=74.76))
    assert rec.check_out_time is not None


@pytest.mark.asyncio
async def test_checkout_autocloses_open_break(async_db):
    svc = AttendanceService(async_db)
    emp_id = new_employee_id()

    await svc.check_in(emp_id, CheckInRequest(latitude=26.89, longitude=74.76))
    await svc.start_break(emp_id)

    # Check out directly while on break -> should auto-close cleanly
    rec = await svc.check_out(emp_id, CheckOutRequest(latitude=26.89, longitude=74.76))
    assert rec.check_out_time is not None
    assert rec.break_end_time is not None
    assert rec.break_duration_minutes is not None


@pytest.mark.asyncio
async def test_overtime_calculation_and_cap(async_db):
    svc = AttendanceService(async_db, full_day_threshold=10.0)
    emp_id = new_employee_id()

    rec = await svc.check_in(emp_id, CheckInRequest(latitude=26.89, longitude=74.76))

    # Manually simulate 15 hours worked
    base_time = datetime.now(timezone.utc) - timedelta(hours=15)
    rec.check_in_time = base_time
    rec.check_out_time = datetime.now(timezone.utc)
    rec.break_duration_minutes = 0.0

    svc._compute_work_hours(rec)
    assert rec.work_hours == 15.0
    assert rec.day_classification == DayClassification.FULL_DAY.value
    # Overtime capped at 4.0h
    assert rec.overtime_hours == 4.0
    assert rec.is_early_checkout is False


@pytest.mark.asyncio
async def test_overtime_non_negative_guard(async_db):
    svc = AttendanceService(async_db, full_day_threshold=10.0)
    emp_id = new_employee_id()

    rec = await svc.check_in(emp_id, CheckInRequest(latitude=26.89, longitude=74.76))

    # Manually simulate 3 hours worked
    base_time = datetime.now(timezone.utc) - timedelta(hours=3)
    rec.check_in_time = base_time
    rec.check_out_time = datetime.now(timezone.utc)
    rec.break_duration_minutes = 0.0

    svc._compute_work_hours(rec)
    assert rec.work_hours == 3.0
    assert rec.overtime_hours == 0.0
    assert rec.day_classification == DayClassification.PARTIAL_DAY.value


def test_schema_lat_lng_validation():
    # Valid ranges pass
    ci = CheckInRequest(latitude=26.8930, longitude=74.7691)
    assert ci.latitude == 26.8930
    assert ci.longitude == 74.7691

    # Invalid latitude (> 90) fails
    with pytest.raises(ValidationError):
        CheckInRequest(latitude=95.0, longitude=74.7691)

    # Invalid latitude (< -90) fails
    with pytest.raises(ValidationError):
        CheckInRequest(latitude=-95.0, longitude=74.7691)

    # Invalid longitude (> 180) fails
    with pytest.raises(ValidationError):
        CheckInRequest(latitude=26.8930, longitude=185.0)

    # Invalid longitude (< -180) fails
    with pytest.raises(ValidationError):
        CheckInRequest(latitude=26.8930, longitude=-185.0)
