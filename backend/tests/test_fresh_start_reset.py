import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.routers import sync


@pytest.fixture
def isolated_reset_client(monkeypatch):
    orig_cache = dict(sync._store_cache)
    orig_subs = dict(sync._push_subscriptions)
    orig_ver = sync._store_version
    saved_calls = []

    async def fake_save_to_pg(force_replace: bool = False):
        saved_calls.append({"force_replace": force_replace})
        return True

    async def noop_load():
        return True

    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)
    monkeypatch.setattr(sync, "save_store_to_postgres", fake_save_to_pg)
    monkeypatch.setattr(sync, "load_store_from_postgres", noop_load)
    monkeypatch.setattr(sync, "_load_store_from_disk", lambda: None)

    baseline = sync._get_initial_clean_store()
    baseline["settings"]["shopName"] = "Custom Shop Name Pvt Ltd"
    baseline["orders"] = [{"id": "ord-old-1", "orderCode": "ORD-1", "status": "Delivered"}]
    baseline["tasks"] = [{"id": "tsk-old-1", "title": "Old Task", "status": "Assigned"}]
    baseline["attendance"] = [{"id": "att-old-1", "employeeCode": "E001", "date": "Dec 31, 2026"}]
    baseline["advances"] = [{"id": "adv-old-1", "code": "E001", "amount": 5000, "status": "Disbursed"}]
    baseline["ledger"] = [{"id": "led-old-1", "employeeCode": "E001", "amount": 5000}]
    baseline["leaves"] = [{"id": "lv-old-1", "employeeCode": "E001", "status": "PENDING"}]
    baseline["complaints"] = [{"id": "cmp-old-1", "employeeCode": "E001", "status": "OPEN"}]
    baseline["corrections"] = [{"id": "cor-old-1", "code": "E001", "status": "Pending"}]
    baseline["activeShifts"] = {"E001": {"employeeCode": "E001", "shiftState": "ACTIVE"}}
    baseline["activeSessions"] = {"E001": {"sessionId": "sess-1", "deviceId": "dev-1"}}
    baseline["deletedOrderIds"] = ["ord-old-deleted"]
    baseline["roles"].append({"id": "99", "name": "CUSTOM_ROLE", "isAdmin": False, "permissions": []})

    sync._store_cache.clear()
    sync._store_cache.update(baseline)
    sync._push_subscriptions.clear()
    sync._push_subscriptions["E001::dev1"] = {"endpoint": "https://push.example/e001", "keys": {"p256dh": "k", "auth": "a"}, "userCode": "E001"}

    yield TestClient(app), saved_calls

    sync._store_cache.clear()
    sync._store_cache.update(orig_cache)
    sync._push_subscriptions.clear()
    sync._push_subscriptions.update(orig_subs)
    sync._store_version = orig_ver


def test_fresh_start_reset_keeps_employees_without_salary_bank_and_blocks_stale_clients(isolated_reset_client):
    client, saved_calls = isolated_reset_client

    # 1. Auth guards: unauthenticated -> 401, employee -> 403
    assert client.post("/api/v1/sync/reset").status_code == 401

    emp_login = client.post("/api/v1/sync/login", json={"identifier": "E001", "password": "Emp@2026", "deviceId": "dev-1"})
    assert emp_login.status_code == 200
    emp_token = emp_login.json()["syncToken"]
    assert client.post("/api/v1/sync/reset", headers={"X-Sync-Token": emp_token}).status_code == 403

    # 2. Admin login + invalid confirmPhrase check
    adm_login = client.post("/api/v1/sync/login", json={"identifier": "admin@crm.com", "password": "admin123"})
    assert adm_login.status_code == 200
    adm_token = adm_login.json()["syncToken"]

    bad_res = client.post(
        "/api/v1/sync/reset",
        headers={"X-Sync-Token": adm_token},
        json={"mode": "FRESH_START", "confirmPhrase": "WRONG"},
    )
    assert bad_res.status_code == 400

    # 3. Execute Fresh Start Reset
    res = client.post(
        "/api/v1/sync/reset",
        headers={"X-Sync-Token": adm_token},
        json={"mode": "FRESH_START", "confirmPhrase": "RESET"},
    )
    assert res.status_code == 200
    body = res.json()
    epoch = body["resetEpoch"]
    assert epoch > 0
    assert saved_calls[-1]["force_replace"] is True

    data = body["data"]
    # Settings, roles, activeSessions, and push alerts preserved
    assert data["settings"]["shopName"] == "Custom Shop Name Pvt Ltd"
    assert any(r["name"] == "CUSTOM_ROLE" for r in data["roles"])
    assert "E001" in data["activeSessions"]
    assert "E001::dev1" in sync._push_subscriptions

    # Employees kept, but salary + bank/UPI + leave defaults cleared
    e001 = next(e for e in data["employees"] if e["code"] == "E001")
    assert e001["name"] == "Bharat vyas"
    assert e001["initialPassword"] == "Emp@2026"
    assert e001["baseSalary"] == 0
    assert e001["bankAccount"] == ""
    assert e001["bankIfsc"] == ""
    assert e001["upiId"] == ""
    assert e001["casualLeaves"] == 0
    assert e001["sickLeaves"] == 0

    # /sync/version exposes resetEpoch so polling clients detect resets even if version matches
    ver_res = client.get("/api/v1/sync/version", headers={"X-Sync-Token": emp_token})
    assert ver_res.status_code == 200
    assert ver_res.json()["resetEpoch"] == epoch

    # All operational data cleared
    for key in ("orders", "tasks", "attendance", "advances", "ledger", "leaves", "complaints", "corrections", "deletedOrderIds"):
        assert data[key] == []
    assert data["activeShifts"] == {}
    assert len(data["auditLogs"]) == 1
    assert data["auditLogs"][0]["action"] == "FRESH_START_RESET"

    # 4. Stale pre-reset phone pushing old data (no/old resetEpoch) gets 409 RESET_EPOCH_STALE
    stale_push = client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={
            "data": {
                "orders": [{"id": "ord-zombie", "orderCode": "ORD-Z", "status": "Broadcasted"}],
                "tasks": [],
                "attendance": [],
                "activeShifts": {},
            }
        },
    )
    assert stale_push.status_code == 409
    assert stale_push.json()["detail"]["code"] == "RESET_EPOCH_STALE"
    assert sync._store_cache["orders"] == []

    # 5. Post-reset client with matching resetEpoch can push normally without breaking workflows
    ok_push = client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": adm_token},
        json={
            "data": {
                "resetEpoch": epoch,
                "orders": [{"id": "ord-jan1", "orderCode": "ORD-101", "customerName": "New Client", "itemsCount": 2, "status": "Broadcasted"}],
                "tasks": [],
                "attendance": [],
                "activeShifts": {},
                "employees": data["employees"],
                "settings": data["settings"],
                "roles": data["roles"],
            }
        },
    )
    assert ok_push.status_code == 200
    assert len(ok_push.json()["data"]["orders"]) == 1
    assert ok_push.json()["data"]["orders"][0]["id"] == "ord-jan1"
