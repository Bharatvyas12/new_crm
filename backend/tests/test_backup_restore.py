import time
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app import database
from app.main import create_app
import app.models  # noqa: F401
from app.database import Base, CloudSyncStore
from app.routers import sync


@pytest.fixture
async def backup_client(monkeypatch):
    orig_cache = dict(sync._store_cache)
    orig_subs = dict(sync._push_subscriptions)
    orig_dead = set(sync._pruned_push_endpoints)

    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    test_session_maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    monkeypatch.setattr(database, "AsyncSessionLocal", test_session_maker)
    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)
    monkeypatch.setattr(sync, "_load_store_from_disk", lambda: None)

    sync._store_cache.clear()
    sync._store_cache.update(sync._get_initial_clean_store())
    sync._push_subscriptions.clear()
    sync._pruned_push_endpoints.clear()
    sync._store_cache["ledger"] = [
        {
            "id": "led-live-1",
            "employeeCode": "E001",
            "employeeName": "Bharat vyas",
            "type": "OPENING_ADVANCE_BALANCE",
            "amount": 3500,
            "paymentMode": "Cash",
            "description": "Pre-restore advance",
            "date": "Dec 01, 2026",
            "runningBalance": -3500,
        }
    ]
    sync._push_subscriptions["https://fcm/live-device"] = {
        "subscription": {"endpoint": "https://fcm/live-device"},
        "employeeCode": "E001",
    }
    sync._store_cache["_push_subscriptions"] = sync._push_subscriptions
    sync._store_cache["_deadPushEndpoints"] = {"https://fcm/dead-old": time.time()}
    sync._store_cache["_schedulerState"] = {"lastOrderReminderAt": 12345.0}

    async with test_session_maker() as s:
        s.add(CloudSyncStore(id="default", version=5, updated_at="2026-12-17T10:00:00Z", data=dict(sync._store_cache)))
        await s.commit()

    app = create_app()
    with TestClient(app) as client:
        yield client, test_session_maker

    await engine.dispose()
    sync._store_cache.clear()
    sync._store_cache.update(orig_cache)
    sync._push_subscriptions.clear()
    sync._push_subscriptions.update(orig_subs)
    sync._pruned_push_endpoints.clear()
    sync._pruned_push_endpoints.update(orig_dead)


def test_backup_and_restore_auth_validation_snapshot_and_push_preservation(backup_client):
    client, session_maker = backup_client

    emp_token = sync._create_sync_token("E001", "EMPLOYEE")
    adm_token = sync._create_sync_token("ADMIN001", "ADMIN")

    # 1. Auth guards: anonymous (401) & employee (403) must be blocked
    assert client.get("/api/v1/sync/backup").status_code == 401
    assert client.get("/api/v1/sync/backup", headers={"X-Sync-Token": emp_token}).status_code == 403
    assert client.post("/api/v1/sync/restore", json={"data": {}, "confirmPhrase": "RESTORE"}).status_code == 401
    assert client.post(
        "/api/v1/sync/restore",
        headers={"X-Sync-Token": emp_token},
        json={"data": {}, "confirmPhrase": "RESTORE"},
    ).status_code == 403

    # 2. Admin GET /sync/backup exports full JSON envelope & strips transient push/scheduler secrets
    bk_res = client.get("/api/v1/sync/backup", headers={"X-Sync-Token": adm_token})
    assert bk_res.status_code == 200
    assert "attachment; filename=\"wcrm-full-backup-" in bk_res.headers.get("content-disposition", "")
    envelope = bk_res.json()
    assert envelope["backupSchemaVersion"] == 1
    assert envelope["counts"]["ledger"] == 1
    assert "_push_subscriptions" not in envelope["data"]
    assert "_deadPushEndpoints" not in envelope["data"]
    assert "_schedulerState" not in envelope["data"]

    # 3. Validation guards on POST /sync/restore
    bad_phrase = client.post(
        "/api/v1/sync/restore",
        headers={"X-Sync-Token": adm_token},
        json={"data": envelope["data"], "confirmPhrase": "WRONG"},
    )
    assert bad_phrase.status_code == 400

    bad_payload = client.post(
        "/api/v1/sync/restore",
        headers={"X-Sync-Token": adm_token},
        json={"data": {"settings": {}, "employees": []}, "confirmPhrase": "RESTORE"},
    )
    assert bad_payload.status_code == 400

    # 4. Admin POST /sync/restore overwrites store cleanly, saves pre_restore_snapshot, writes audit log, preserves push subs
    restored_data = dict(envelope["data"])
    restored_data["ledger"] = [
        {
            "id": "led-restored-99",
            "employeeCode": "E002",
            "employeeName": "Somesh",
            "type": "OPENING_SALARY_PAYABLE",
            "amount": 9000,
            "paymentMode": "Bank Transfer",
            "description": "Restored payable opening balance",
            "date": "Nov 01, 2026",
            "runningBalance": 9000,
        }
    ]
    res_ok = client.post(
        "/api/v1/sync/restore",
        headers={"X-Sync-Token": adm_token},
        json={"backupSchemaVersion": 1, "confirmPhrase": "RESTORE", "data": restored_data},
    )
    assert res_ok.status_code == 200
    body = res_ok.json()
    assert body["status"] == "ok"
    assert body["restoredCounts"]["ledger"] == 1

    # Verify live restored cache & audit entry & preserved push tokens
    assert sync._store_cache["ledger"][0]["id"] == "led-restored-99"
    assert any(a.get("action") == "ADMIN_BACKUP_RESTORED" for a in sync._store_cache.get("auditLogs", []))
    assert "https://fcm/live-device" in sync._push_subscriptions
    assert "https://fcm/dead-old" in sync._store_cache.get("_deadPushEndpoints", {})
    assert sync._store_cache.get("_schedulerState", {}).get("lastOrderReminderAt") == 12345.0

    # Verify pre_restore_snapshot in database contains the pre-restore data (led-live-1)
    import asyncio

    async def _check_db():
        async with session_maker() as s:
            snap = (await s.execute(select(CloudSyncStore).where(CloudSyncStore.id == "pre_restore_snapshot"))).scalar_one()
            default_row = (await s.execute(select(CloudSyncStore).where(CloudSyncStore.id == "default"))).scalar_one()
            assert snap.data["ledger"][0]["id"] == "led-live-1"
            assert default_row.data["ledger"][0]["id"] == "led-restored-99"

    asyncio.run(_check_db())
