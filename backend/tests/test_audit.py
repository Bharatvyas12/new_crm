import uuid
import pytest
import pytest_asyncio
from datetime import datetime, timezone
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models.audit import AuditLog
from app.services.audit_service import AuditService, redact_sensitive_data
from app.routers.sync import build_sync_audit_entries


@pytest_asyncio.fixture(loop_scope="function")
async def async_db():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async_session = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with async_session() as session:
        yield session

    await engine.dispose()


def test_redact_sensitive_data_masks_credentials_and_bank():
    payload = {
        "name": "Bharat vyas",
        "initialPassword": "Emp@2026",
        "bankAccount": "112233445566",
        "bankIfsc": "SBIN0004321",
        "upiId": "bharat@oksbi",
        "nested": {"password": "secret", "token": "tok123", "safe": "ok"},
    }
    redacted = redact_sensitive_data(payload)
    assert redacted["name"] == "Bharat vyas"
    assert redacted["initialPassword"] == "***REDACTED***"
    assert redacted["bankAccount"] == "***REDACTED***"
    assert redacted["bankIfsc"] == "***REDACTED***"
    assert redacted["upiId"] == "***REDACTED***"
    assert redacted["nested"]["password"] == "***REDACTED***"
    assert redacted["nested"]["token"] == "***REDACTED***"
    assert redacted["nested"]["safe"] == "ok"


@pytest.mark.asyncio
async def test_audit_service_log_chain_verify_and_tamper_detection(async_db):
    svc = AuditService(async_db)
    uid = uuid.uuid4()

    e1 = await svc.log(
        actor_user_id=uid,
        actor_label="admin@crm.com",
        category="EMPLOYEE",
        action="CREATE_EMPLOYEE",
        entity_type="Employee",
        entity_id="E001",
        after={"name": "Bharat", "password": "MySecretPassword"},
        ip_address="127.0.0.1",
        details="Created employee E001",
    )
    assert e1.prev_hash == "GENESIS"
    assert e1.entry_hash is not None
    assert e1.after["password"] == "***REDACTED***"

    e2 = await svc.log(
        actor_user_id=uid,
        actor_label="admin@crm.com",
        category="SETTINGS",
        action="UPDATE_RULE",
        entity_type="BusinessSetting",
        entity_id="geofenceRadiusM",
        before={"geofenceRadiusM": 100},
        after={"geofenceRadiusM": 20},
        ip_address="127.0.0.1",
        details="Updated geofence radius",
    )
    assert e2.prev_hash == e1.entry_hash

    res = await svc.list_logs(category="SETTINGS", search="geofence")
    assert res["total"] == 1
    assert res["logs"][0].action == "UPDATE_RULE"

    verify_ok = await svc.verify_chain()
    assert verify_ok["valid"] is True
    assert verify_ok["checked"] == 2

    # Tamper with e1 details and ensure verify_chain detects corruption
    e1.details = "Tampered details"
    await async_db.flush()

    verify_bad = await svc.verify_chain()
    assert verify_bad["valid"] is False
    assert verify_bad["broken_id"] == str(e1.id)


def test_sync_audit_diff_generation_redacts_and_chains():
    prev_state = {
        "employees": [{"code": "E001", "name": "Bharat", "initialPassword": "old"}],
        "orders": [],
        "tasks": [],
        "leaves": [],
        "advances": [],
        "complaints": [],
        "activeShifts": {},
        "settings": {"geofenceRadiusM": 10},
    }
    next_state = {
        "employees": [
            {"code": "E001", "name": "Bharat", "initialPassword": "old"},
            {
                "code": "E099",
                "name": "Ravi",
                "department": "Operations",
                "initialPassword": "SecretPass99",
                "bankAccount": "9988776655",
            },
        ],
        "orders": [
            {
                "id": "ord-1",
                "orderCode": "ORD-101",
                "customerName": "Mahesh Traders",
                "status": "Broadcasted",
                "createdByName": "Admin",
            }
        ],
        "tasks": [],
        "leaves": [],
        "advances": [],
        "complaints": [],
        "activeShifts": {},
        "settings": {"geofenceRadiusM": 25},
        "auditLogs": [],
    }

    entries = build_sync_audit_entries(prev_state, next_state, ip_address="10.0.0.5")
    assert len(entries) == 3  # 1 order + 1 employee + 1 settings

    emp_entry = next(e for e in entries if e["category"] == "EMPLOYEE")
    assert emp_entry["after"]["initialPassword"] == "***REDACTED***"
    assert emp_entry["after"]["bankAccount"] == "***REDACTED***"
    assert emp_entry["ip"] == "10.0.0.5"
    assert entries[1]["prevHash"] == entries[0]["entryHash"]
    assert entries[2]["prevHash"] == entries[1]["entryHash"]
