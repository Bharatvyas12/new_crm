import uuid
from datetime import datetime, timezone, timedelta
from decimal import Decimal
import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession
from sqlalchemy.orm import sessionmaker

from app.main import app
from app.database import Base
from app.routers import sync
from app.models.user import User, Session
from app.models.employee import Employee
from app.models.attendance import AttendanceRecord, QRToken
from app.models.settings import BusinessSetting
from app.models.order import Order, OrderStatus
from app.models.task import Task, TaskStatus
from app.models.leave import LeaveType, LeaveBalance
from app.models.complaint import ComplaintCategory, ComplaintVisibility
from app.models.payroll import PayrollRun, PayrollSalaryRecord, PayrollRunStatus
from app.services.auth_service import AuthService
from app.services.attendance_service import AttendanceService
from app.services.order_service import OrderService
from app.services.task_service import TaskService
from app.services.leave_service import LeaveService
from app.services.complaint_service import ComplaintService
from app.services.ledger_service import LedgerService
from app.services.payroll_service import PayrollService
from app.schemas.attendance import CheckInRequest, CorrectionRequest
from app.schemas.order import PODRequest
from app.schemas.task import TaskCreate, TaskSubmitRequest
from app.schemas.leave import LeaveApplyRequest
from app.schemas.complaint import ComplaintCreate, CommentCreate
from app.schemas.ledger import AdvanceRequest
from app.utils.security import hash_password
from app.exceptions import ForbiddenError, BusinessRuleError, ConflictError, NotFoundError, UnauthorizedError


@pytest_asyncio.fixture(loop_scope="function")
async def async_db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async_session = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with async_session() as session:
        yield session
    await engine.dispose()


@pytest.fixture
def isolated_sync_http(monkeypatch):
    orig_cache = dict(sync._store_cache)
    orig_subs = dict(sync._push_subscriptions)

    async def noop_async(*args, **kwargs):
        return True

    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)
    monkeypatch.setattr(sync, "save_store_to_postgres", noop_async)
    monkeypatch.setattr(sync, "load_store_from_postgres", noop_async)
    monkeypatch.setattr(sync, "_load_store_from_disk", lambda: None)

    sync._store_cache.clear()
    sync._store_cache.update(sync._get_initial_clean_store())
    sync._push_subscriptions.clear()
    sync._store_cache["_push_subscriptions"] = {}

    try:
        with TestClient(app) as client:
            yield client, sync._store_cache
    finally:
        sync._store_cache.clear()
        sync._store_cache.update(orig_cache)
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)


def test_sync_endpoints_require_auth_and_redact_sensitive_fields(isolated_sync_http):
    client, store = isolated_sync_http
    store["complaints"] = [
        {
            "id": "cmp-private",
            "employeeCode": "E002",
            "visibility": "EMPLOYEE_PRIVATE",
            "subject": "Confidential HR Note",
            "comments": [
                {"author": "Admin", "text": "Internal investigation note", "isInternal": True},
                {"author": "E002", "text": "Visible reply", "isInternal": False},
            ],
        },
        {
            "id": "cmp-public",
            "employeeCode": "E002",
            "visibility": "PUBLIC",
            "subject": "Water Cooler Repair",
            "comments": [{"author": "Admin", "text": "Private HR comment", "isInternal": True}],
        },
    ]

    # 1. Unauthenticated /sync/* requests are denied (401)
    assert client.get("/api/v1/sync/store").status_code == 401
    assert client.post("/api/v1/sync/store", json={"data": {}}).status_code == 401
    assert client.post("/api/v1/sync/reset").status_code == 401
    assert client.post("/api/v1/sync/location/request", json={"employeeCode": "E001"}).status_code == 401

    # 2. Employee logs in via /sync/login
    login_res = client.post(
        "/api/v1/sync/login",
        json={"identifier": "E001", "password": "Emp@2026", "deviceName": "Pixel 8"},
    )
    assert login_res.status_code == 200
    emp_body = login_res.json()
    emp_token = emp_body["syncToken"]
    emp_sid = emp_body["sessionId"]

    # 3. Employee GET /sync/store redacts plaintext passwords, other staff bank accounts, private complaints & internal comments
    store_res = client.get("/api/v1/sync/store", headers={"X-Sync-Token": emp_token})
    assert store_res.status_code == 200
    data = store_res.json()["data"]
    assert "_push_subscriptions" not in data
    assert all("initialPassword" not in e for e in data["employees"])
    e002_row = next(e for e in data["employees"] if e["code"] == "E002")
    assert "bankAccount" not in e002_row
    assert "baseSalary" not in e002_row
    assert len(data["complaints"]) == 1
    assert data["complaints"][0]["id"] == "cmp-public"
    assert data["complaints"][0]["comments"] == []  # internal comment stripped

    # 4. Non-admin CANNOT force-release session lock (403)
    bad_release = client.post(
        "/api/v1/sync/session/release",
        headers={"X-Sync-Token": emp_token},
        json={"employeeCode": "E001", "force": True},
    )
    assert bad_release.status_code == 403

    # 5. POST /sync/store preserves activeSessions, rejects out-of-geofence non-QR check-in, and preserves settings
    store["locationRequests"]["E001"] = {"requestId": "req-1", "status": "PENDING"}
    bad_checkin = client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={
            "data": {
                "settings": {"shopName": "Hacked Shop", "geofenceRadiusM": 10},
                "roles": [{"id": "hack", "name": "EMPLOYEE", "permissions": ["*"]}],
                "activeShifts": {
                    "E001": {
                        "employeeCode": "E001",
                        "shiftState": "ACTIVE",
                        "verifiedViaQR": False,
                        "latitude": 27.5000,
                        "longitude": 75.5000,
                        "date": datetime.now().strftime("%b %d, %Y"),
                    }
                },
            }
        },
    )
    assert bad_checkin.status_code == 400

    # Valid QR sync push preserves server activeSessions, locationRequests, settings, and roles
    good_push = client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={
            "data": {
                "settings": {"shopName": "Hacked Shop"},
                "roles": [{"id": "hack", "permissions": ["*"]}],
                "activeShifts": {
                    "E001": {
                        "employeeCode": "E001",
                        "shiftState": "ACTIVE",
                        "verifiedViaQR": True,
                        "date": datetime.now().strftime("%b %d, %Y"),
                    }
                },
            }
        },
    )
    assert good_push.status_code == 200
    assert "E001" in store["activeSessions"]
    assert "E001" in store["locationRequests"]
    assert store["settings"]["shopName"] != "Hacked Shop"
    assert not any(r.get("id") == "hack" for r in store["roles"])

    # Clean release with matching sessionId succeeds
    ok_release = client.post(
        "/api/v1/sync/session/release",
        headers={"X-Sync-Token": emp_token},
        json={"employeeCode": "E001", "sessionId": emp_sid, "force": False},
    )
    assert ok_release.status_code == 200


@pytest.mark.asyncio
async def test_auth_case_insensitive_single_device_lock_and_password_change(async_db):
    user = User(
        email="ravi@crm.com",
        hashed_password=hash_password("Secret@123"),
        full_name="Ravi Kumar",
        is_active=True,
        is_superuser=False,
    )
    async_db.add(user)
    await async_db.flush()

    svc = AuthService(async_db)
    # Case-insensitive & whitespace email login succeeds
    authed = await svc.authenticate_user("  RAVI@CRM.COM ", "Secret@123")
    assert authed.id == user.id

    s1 = await svc.create_session(user.id, "1.1.1.1", "Device1", user=user)
    assert s1.token

    # Second concurrent session for non-admin user blocked with ConflictError
    with pytest.raises(ConflictError):
        await svc.create_session(user.id, "2.2.2.2", "Device2", user=user)

    # Logout revokes session
    await svc.destroy_session(s1.token)
    s2 = await svc.create_session(user.id, "2.2.2.2", "Device2", user=user)
    assert s2.token != s1.token

    # Change password works and rejects wrong current password
    with pytest.raises(UnauthorizedError):
        await svc.change_password(user, "WrongPass", "NewPass@999")
    await svc.change_password(user, "Secret@123", "NewPass@999", current_token=s2.token)


@pytest.mark.asyncio
async def test_attendance_geofence_qr_and_correction_idor(async_db):
    emp_a = uuid.uuid4()
    emp_b = uuid.uuid4()

    # Seed shop geofence settings
    async_db.add_all([
        BusinessSetting(key="shop_latitude", value="26.893062", category="geofence", data_type="number", label="Shop Lat"),
        BusinessSetting(key="shop_longitude", value="74.76912", category="geofence", data_type="number", label="Shop Lng"),
        BusinessSetting(key="geofence_radius_m", value="25", category="geofence", data_type="number", label="Radius"),
        QRToken(nonce="VALID-QR-1", expires_at=datetime.now(timezone.utc) + timedelta(minutes=5)),
    ])
    await async_db.flush()

    svc = AttendanceService(async_db)

    # Far away check-in without QR fails geofence check
    with pytest.raises(BusinessRuleError, match="geofence"):
        await svc.check_in(emp_a, CheckInRequest(latitude=27.1000, longitude=75.1000))

    # Valid QR token check-in succeeds and consumes QR token
    rec = await svc.check_in(emp_a, CheckInRequest(qr_token="VALID-QR-1"))
    assert rec.verification_mode == "QR"

    # Reusing the same QR token for Employee B fails
    with pytest.raises(BusinessRuleError, match="already been used"):
        await svc.check_in(emp_b, CheckInRequest(qr_token="VALID-QR-1"))

    # Employee B cannot submit correction for Employee A's AttendanceRecord (IDOR blocked)
    with pytest.raises(ForbiddenError):
        await svc.submit_correction(
            emp_b,
            CorrectionRequest(
                record_id=rec.id,
                reason="Trying to edit colleague record",
                requested_check_in=datetime.now(timezone.utc) - timedelta(hours=8),
                requested_check_out=datetime.now(timezone.utc),
            ),
        )


@pytest.mark.asyncio
async def test_orders_ownership_idor_and_pod_enforcement(async_db):
    u1 = User(email="u1@crm.com", hashed_password="h", full_name="Emp1")
    u2 = User(email="u2@crm.com", hashed_password="h", full_name="Emp2")
    async_db.add_all([u1, u2])
    await async_db.flush()
    e1 = Employee(user_id=u1.id, employee_code="E101", full_name="Emp 1", department="Ops", designation="Staff")
    e2 = Employee(user_id=u2.id, employee_code="E102", full_name="Emp 2", department="Ops", designation="Staff")
    async_db.add_all([e1, e2])
    await async_db.flush()

    svc = OrderService(async_db)
    order = await svc.create_order(
        type("OrderCreateStub", (), {
            "customer_name": "Kishan", "customer_phone": None, "customer_address": None,
            "total_amount": 500.0, "items_description": None, "notes": None,
        })(),
        u1.id,
    )
    await svc.broadcast_order(order.id, u1.id)
    await svc.claim_order(order.id, e1.id, user_id=u1.id)

    # Employee 2 cannot update or deliver Employee 1's order (IDOR)
    with pytest.raises(ForbiddenError):
        await svc.update_order_status(order.id, "PACKING", u2.id, actor_employee_id=e2.id, is_manager=False)

    await svc.update_order_status(order.id, "PACKING", u1.id, actor_employee_id=e1.id)
    await svc.update_order_status(order.id, "PACKED", u1.id, actor_employee_id=e1.id)
    await svc.update_order_status(order.id, "READY_FOR_DELIVERY", u1.id, actor_employee_id=e1.id)

    # Direct DELIVERED transition via /status blocked without POD
    with pytest.raises(BusinessRuleError, match="Proof of Delivery"):
        await svc.update_order_status(order.id, "DELIVERED", u1.id, actor_employee_id=e1.id)

    # Deliver via POD works
    delivered = await svc.deliver_order(
        order.id, PODRequest(photo_url="https://example.com/pod.jpg"), u1.id, actor_employee_id=e1.id
    )
    assert delivered.status == OrderStatus.DELIVERED.value


@pytest.mark.asyncio
async def test_tasks_requires_evidence_and_multi_assignee_and_leaves_and_complaints_and_payslips(async_db):
    user_admin = uuid.uuid4()
    e1 = uuid.uuid4()
    e2 = uuid.uuid4()
    e3 = uuid.uuid4()

    # --- Tasks ---
    task_svc = TaskService(async_db)
    task = await task_svc.create_task(
        TaskCreate(title="Stock Check", requires_evidence=True, employee_ids=[e1, e2]),
        user_admin,
    )
    await task_svc.publish_task(task.id)

    # Missing evidence_url rejected
    with pytest.raises(BusinessRuleError, match="Evidence"):
        await task_svc.submit_task(task.id, e1, TaskSubmitRequest(notes="Done", evidence_url=None))

    # Both e1 and e2 can submit (multi-assignee lockout fixed)
    sub1 = await task_svc.submit_task(task.id, e1, TaskSubmitRequest(notes="Rack 1", evidence_url="img1.jpg"))
    sub2 = await task_svc.submit_task(task.id, e2, TaskSubmitRequest(notes="Rack 2", evidence_url="img2.jpg"))
    assert sub1.id != sub2.id

    # e3 cannot read task details
    with pytest.raises(ForbiddenError):
        await task_svc.get_task_detail(task.id, restrict_employee_id=e3)

    # --- Leaves ---
    leave_svc = LeaveService(async_db)
    paid_lt = LeaveType(name="Casual", code="CL", annual_quota=12, is_paid=True)
    async_db.add(paid_lt)
    await async_db.flush()

    # Missing LeaveBalance row denies paid leave
    with pytest.raises(BusinessRuleError, match="No leave balance"):
        await leave_svc.apply_leave(
            e1, LeaveApplyRequest(leave_type_id=paid_lt.id, start_date="2026-12-10", end_date="2026-12-10")
        )

    async_db.add(LeaveBalance(employee_id=e1, leave_type_id=paid_lt.id, year=2026, total_quota=12, used=0, remaining=12))
    await async_db.flush()

    # Multi-day half-day leave rejected
    with pytest.raises(BusinessRuleError, match="Half-day"):
        await leave_svc.apply_leave(
            e1, LeaveApplyRequest(leave_type_id=paid_lt.id, start_date="2026-12-10", end_date="2026-12-11", period="FIRST_HALF")
        )

    lv = await leave_svc.apply_leave(
        e1, LeaveApplyRequest(leave_type_id=paid_lt.id, start_date="2026-12-12", end_date="2026-12-12", period="FIRST_HALF")
    )
    assert lv.total_days == 0.5
    with pytest.raises(ForbiddenError):
        await leave_svc.cancel_leave(lv.id, e2)
    cancelled = await leave_svc.cancel_leave(lv.id, e1)
    assert cancelled.status == "CANCELLED"

    # --- Complaints ---
    comp_svc = ComplaintService(async_db)
    cat = ComplaintCategory(name="Facility")
    async_db.add(cat)
    await async_db.flush()

    comp = await comp_svc.create_complaint(
        e1,
        ComplaintCreate(category_id=cat.id, subject="AC Broken", description="Warehouse fan not working", visibility="EMPLOYEE_PRIVATE"),
    )
    # Manager adds internal comment
    await comp_svc.add_comment(comp.id, user_admin, CommentCreate(content="Check vendor cost", is_internal=True), is_manager=True)

    # Employee e2 cannot view or comment on e1's private complaint
    with pytest.raises(ForbiddenError):
        await comp_svc.get_complaint_for_actor(comp.id, e2, is_admin=False)
    with pytest.raises(ForbiddenError):
        await comp_svc.add_comment(comp.id, user_admin, CommentCreate(content="Snooping", is_internal=True), actor_employee_id=e2, is_manager=False)

    # Owner e1 can view but internal admin comment is redacted, and spoofed is_internal=True from e1 is forced False
    owner_view = await comp_svc.get_complaint_for_actor(comp.id, e1, is_admin=False)
    assert len(owner_view["comments"]) == 0
    emp_comment = await comp_svc.add_comment(
        comp.id, user_admin, CommentCreate(content="Update?", is_internal=True), actor_employee_id=e1, is_manager=False
    )
    assert emp_comment.is_internal is False

    # --- Payroll Payslips & Decimal Ledger Precision ---
    pr = PayrollRun(period_start="2026-11-01", period_end="2026-11-30", status=PayrollRunStatus.APPROVED.value, generated_by=user_admin)
    async_db.add(pr)
    await async_db.flush()
    slip = PayrollSalaryRecord(payroll_run_id=pr.id, employee_id=e1, days_present=26, base_salary=25000, gross_salary=25000, net_salary=24500)
    async_db.add(slip)
    await async_db.flush()

    pay_svc = PayrollService(async_db)
    slips = await pay_svc.get_employee_payslips(e1)
    assert slips["total"] == 1
    assert slips["payslips"][0]["net_salary"] == 24500.0
    with pytest.raises(NotFoundError):
        await pay_svc.get_employee_payslip_detail(e2, slip.id)

    ledger_svc = LedgerService(async_db)
    e_res1 = await ledger_svc._create_ledger_entry(e1, "BONUS", Decimal("0.10"), "B1", user_admin)
    e_res2 = await ledger_svc._create_ledger_entry(e1, "BONUS", Decimal("0.20"), "B2", user_admin)
    assert float(e_res2.running_balance) == pytest.approx(0.30, abs=1e-9)


def test_sync_backdoors_removed_change_password_and_employee_self_actions(isolated_sync_http):
    client, store = isolated_sync_http

    # 1. Weak/backdoor passwords for E001 (phone ends in 7626) MUST all be rejected
    for weak_pw in ("1234", "123456", "emp123", "e001", "7626"):
        bad = client.post(
            "/api/v1/sync/login",
            json={"identifier": "E001", "password": weak_pw, "deviceName": "Test Phone"},
        )
        assert bad.status_code == 401, f"Backdoor password {weak_pw!r} was accepted!"

    # 2. Valid initial password succeeds
    ok = client.post(
        "/api/v1/sync/login",
        json={"identifier": "E001", "password": "Emp@2026", "deviceName": "Phone 1"},
    )
    assert ok.status_code == 200
    emp_token = ok.json()["syncToken"]
    emp_sid = ok.json()["sessionId"]

    # 3. Change password validates current password & length
    wrong_cur = client.post(
        "/api/v1/sync/change-password",
        headers={"X-Sync-Token": emp_token},
        json={"currentPassword": "WrongPassword", "newPassword": "NewPass@99"},
    )
    assert wrong_cur.status_code == 401

    short_new = client.post(
        "/api/v1/sync/change-password",
        headers={"X-Sync-Token": emp_token},
        json={"currentPassword": "Emp@2026", "newPassword": "123"},
    )
    assert short_new.status_code == 400

    # Valid password change updates stored password cleanly
    changed = client.post(
        "/api/v1/sync/change-password",
        headers={"X-Sync-Token": emp_token},
        json={"currentPassword": "Emp@2026", "newPassword": "NewPass@99"},
    )
    assert changed.status_code == 200
    assert changed.json()["status"] == "ok"

    # Release lock then verify old password fails and new password succeeds
    assert client.post(
        "/api/v1/sync/session/release",
        headers={"X-Sync-Token": emp_token},
        json={"employeeCode": "E001", "sessionId": emp_sid},
    ).status_code == 200

    assert client.post(
        "/api/v1/sync/login",
        json={"identifier": "E001", "password": "Emp@2026", "deviceName": "Phone 2"},
    ).status_code == 401

    relogin = client.post(
        "/api/v1/sync/login",
        json={"identifier": "E001", "password": "NewPass@99", "deviceName": "Phone 2"},
    )
    assert relogin.status_code == 200
    emp_token = relogin.json()["syncToken"]

    # 4. Employee self-actions in POST /sync/store: cancel own PENDING leave + reply on PUBLIC complaint
    store["leaves"] = [
        {"id": "lv-e1", "employeeCode": "E001", "leaveType": "Casual Leave", "days": 1, "status": "PENDING"},
        {"id": "lv-e2", "employeeCode": "E002", "leaveType": "Casual Leave", "days": 1, "status": "PENDING"},
    ]
    store["complaints"] = [
        {
            "id": "cmp-e1-pub",
            "employeeCode": "E002",
            "visibility": "PUBLIC",
            "subject": "Drinking Water",
            "status": "OPEN",
            "comments": [{"author": "Admin", "role": "ADMIN", "text": "Checking", "time": "Now", "isInternal": False}],
        }
    ]

    # Cancelling own PENDING leave + posting EMPLOYEE reply is allowed
    push_ok = client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={
            "data": {
                "leaves": [
                    {"id": "lv-e1", "employeeCode": "E001", "leaveType": "Casual Leave", "days": 1, "status": "CANCELLED"},
                ],
                "complaints": [
                    {
                        "id": "cmp-e1-pub",
                        "employeeCode": "E002",
                        "visibility": "PUBLIC",
                        "subject": "Drinking Water",
                        "status": "OPEN",
                        "comments": [
                            {"author": "Admin", "role": "ADMIN", "text": "Checking", "time": "Now", "isInternal": False},
                            {"author": "Bharat vyas", "role": "EMPLOYEE", "text": "Thank you!", "time": "Now", "isInternal": False},
                        ],
                    }
                ],
            }
        },
    )
    assert push_ok.status_code == 200
    assert any(c.get("text") == "Thank you!" for c in sync._store_cache["complaints"][0]["comments"])
    lv1 = next(l for l in sync._store_cache["leaves"] if l["id"] == "lv-e1")
    assert lv1["status"] == "CANCELLED"

    # Self-approving own PENDING or CANCELLED leave is silently clamped back to previous server status
    sync._store_cache["leaves"].append(
        {"id": "lv-e1-p2", "employeeCode": "E001", "leaveType": "Casual Leave", "days": 1, "status": "PENDING"}
    )
    clamp_approve = client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={
            "data": {
                "leaves": [
                    {"id": "lv-e1-p2", "employeeCode": "E001", "leaveType": "Casual Leave", "days": 1, "status": "APPROVED"},
                ],
            }
        },
    )
    assert clamp_approve.status_code == 200
    lv_p2 = next(l for l in sync._store_cache["leaves"] if l["id"] == "lv-e1-p2")
    assert lv_p2["status"] == "PENDING"
