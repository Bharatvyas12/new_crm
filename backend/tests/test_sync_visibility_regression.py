import pytest
from datetime import datetime
from fastapi.testclient import TestClient

from app.main import create_app
from app.routers import sync


@pytest.fixture
def isolated_client(monkeypatch):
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

    app = create_app()
    with TestClient(app) as client:
        yield client

    sync._store_cache.clear()
    sync._store_cache.update(orig_cache)
    sync._push_subscriptions.clear()
    sync._push_subscriptions.update(orig_subs)


def _login_tokens(client: TestClient):
    emp_res = client.post(
        "/api/v1/sync/login",
        json={"identifier": "E001", "password": "Emp@2026", "deviceId": "dev-e001-qr"},
    )
    assert emp_res.status_code == 200
    emp_token = emp_res.json()["syncToken"]

    adm_res = client.post(
        "/api/v1/sync/login",
        json={"identifier": "admin@crm.com", "password": "admin123", "deviceId": "dev-admin-1"},
    )
    assert adm_res.status_code == 200
    adm_token = adm_res.json()["syncToken"]
    return emp_token, adm_token


def test_qr_checkin_and_task_photos_sync_immediately_to_admin(isolated_client: TestClient):
    emp_token, adm_token = _login_tokens(isolated_client)
    today_str = datetime.now().strftime("%b %d, %Y")

    # Seed an assigned task + old order via Admin
    seed_res = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": adm_token},
        json={
            "data": {
                **sync._store_cache,
                "tasks": [
                    {
                        "id": "tsk-101",
                        "title": "Verify Cement Stack",
                        "priority": "High",
                        "status": "Assigned",
                        "due": "Today",
                        "assignee": "Bharat vyas",
                        "assigneeCode": "E001",
                        "created": today_str,
                        "_updatedTimestamp": 1000,
                    }
                ],
            },
            "client_version": 1,
        },
    )
    assert seed_res.status_code == 200

    # 1. Employee checks in with Shop QR WITHOUT GPS coordinates (verifiedViaQR=True)
    emp_store = isolated_client.get(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
    ).json()["data"]

    emp_store["activeShifts"] = {
        "E001": {
            "employeeCode": "E001",
            "employeeName": "Bharat vyas",
            "department": "Operations",
            "shiftState": "ACTIVE",
            "checkInTime": "09:15 AM",
            "checkInTimestamp": 1700000000000,
            "totalBreakSeconds": 0,
            "date": today_str,
            "distanceM": 0,
            "verifiedViaQR": True,
        }
    }

    qr_push = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={"data": emp_store, "client_version": 2},
    )
    assert qr_push.status_code == 200

    # Admin must immediately see E001 active shift & Present attendance
    admin_view = isolated_client.get(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": adm_token},
    ).json()["data"]
    assert admin_view["activeShifts"]["E001"]["shiftState"] == "ACTIVE"
    assert admin_view["activeShifts"]["E001"]["verifiedViaQR"] is True
    assert any(
        a["employeeCode"] == "E001" and a["status"] == "Present"
        for a in admin_view["attendance"]
    )

    # 2. Employee uploads 2 task proof photos on tsk-101
    emp_store["tasks"][0].update(
        {
            "status": "Submitted",
            "evidenceNote": "All 50 bags stacked & covered",
            "evidenceFiles": [
                "data:image/jpeg;base64,photoOneData",
                "data:image/jpeg;base64,photoTwoData",
            ],
            "evidenceFile": "data:image/jpeg;base64,photoOneData",
            "_updatedTimestamp": 5000,
        }
    )
    task_push = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={"data": emp_store, "client_version": 3},
    )
    assert task_push.status_code == 200

    admin_after_task = isolated_client.get(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": adm_token},
    ).json()["data"]
    submitted_task = next(t for t in admin_after_task["tasks"] if t["id"] == "tsk-101")
    assert submitted_task["status"] == "Submitted"
    assert submitted_task["evidenceFiles"] == [
        "data:image/jpeg;base64,photoOneData",
        "data:image/jpeg;base64,photoTwoData",
    ]

    # 3. Subsequent compacted push ("__synced_media__") must preserve saved photos,
    #    and stale older _updatedTimestamp must NOT overwrite newer submission!
    compacted_push = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={
            "data": {
                **emp_store,
                "tasks": [
                    {
                        **emp_store["tasks"][0],
                        "evidenceFiles": ["__synced_media__", "__synced_media__"],
                        "evidenceFile": "__synced_media__",
                        "_updatedTimestamp": 5000,
                    }
                ],
            },
            "client_version": 4,
        },
    )
    assert compacted_push.status_code == 200
    assert compacted_push.json()["data"]["tasks"][0]["evidenceFiles"] == [
        "data:image/jpeg;base64,photoOneData",
        "data:image/jpeg;base64,photoTwoData",
    ]


def test_gps_checkin_inside_geofence_allowed_and_outside_rejected(isolated_client: TestClient):
    emp_token, adm_token = _login_tokens(isolated_client)
    today_str = datetime.now().strftime("%b %d, %Y")
    shop_lat = sync._store_cache["settings"]["latitude"]
    shop_lng = sync._store_cache["settings"]["longitude"]

    emp_store = isolated_client.get(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
    ).json()["data"]

    # Out-of-geofence GPS (~5km away) without QR -> rejected 400
    bad_store = {
        **emp_store,
        "activeShifts": {
            "E001": {
                "employeeCode": "E001",
                "employeeName": "Bharat vyas",
                "department": "Operations",
                "shiftState": "ACTIVE",
                "checkInTime": "09:15 AM",
                "checkInTimestamp": 1700000000000,
                "totalBreakSeconds": 0,
                "date": today_str,
                "distanceM": 5000,
                "verifiedViaQR": False,
                "latitude": shop_lat + 0.05,
                "longitude": shop_lng + 0.05,
            }
        },
    }
    bad_res = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={"data": bad_store, "client_version": 1},
    )
    assert bad_res.status_code == 400

    # Valid GPS right at shop coordinates -> 200 OK & visible on Admin
    good_store = {
        **emp_store,
        "activeShifts": {
            "E001": {
                "employeeCode": "E001",
                "employeeName": "Bharat vyas",
                "department": "Operations",
                "shiftState": "ACTIVE",
                "checkInTime": "09:16 AM",
                "checkInTimestamp": 1700000000100,
                "totalBreakSeconds": 0,
                "date": today_str,
                "distanceM": 2,
                "verifiedViaQR": False,
                "latitude": shop_lat,
                "longitude": shop_lng,
            }
        },
    }
    good_res = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={"data": good_store, "client_version": 1},
    )
    assert good_res.status_code == 200

    admin_view = isolated_client.get(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": adm_token},
    ).json()["data"]
    assert admin_view["activeShifts"]["E001"]["shiftState"] == "ACTIVE"
    assert admin_view["activeShifts"]["E001"]["latitude"] == pytest.approx(shop_lat)


def test_admin_can_reopen_completed_shift_while_employee_cannot_self_reopen(isolated_client: TestClient):
    emp_token, adm_token = _login_tokens(isolated_client)
    today_str = datetime.now().strftime("%b %d, %Y")
    ci_ts = 1700000000000
    co_ts = 1700003600000

    # Employee checks out -> shift COMPLETED
    emp_store = isolated_client.get(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
    ).json()["data"]
    completed_shift = {
        "employeeCode": "E001",
        "employeeName": "Bharat vyas",
        "department": "Operations",
        "shiftState": "COMPLETED",
        "checkInTime": "09:00 AM",
        "checkInTimestamp": ci_ts,
        "checkOutTime": "10:00 AM",
        "checkOutTimestamp": co_ts,
        "totalBreakSeconds": 0,
        "date": today_str,
        "distanceM": 0,
        "verifiedViaQR": True,
    }
    res1 = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={"data": {**emp_store, "activeShifts": {"E001": completed_shift}}, "client_version": 1},
    )
    assert res1.status_code == 200

    # Employee cannot self-reopen COMPLETED shift
    spoof_reopen = {
        **completed_shift,
        "shiftState": "ACTIVE",
        "reopenedTimestamp": co_ts + 5000,
    }
    spoof_reopen.pop("checkOutTime", None)
    spoof_reopen.pop("checkOutTimestamp", None)
    res2 = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": emp_token},
        json={"data": {**emp_store, "activeShifts": {"E001": spoof_reopen}}, "client_version": 2},
    )
    assert res2.status_code == 200
    assert res2.json()["data"]["activeShifts"]["E001"]["shiftState"] == "COMPLETED"

    # Admin CAN reopen COMPLETED shift
    adm_store = isolated_client.get(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": adm_token},
    ).json()["data"]
    res3 = isolated_client.post(
        "/api/v1/sync/store",
        headers={"X-Sync-Token": adm_token},
        json={"data": {**adm_store, "activeShifts": {"E001": spoof_reopen}}, "client_version": 3},
    )
    assert res3.status_code == 200
    assert res3.json()["data"]["activeShifts"]["E001"]["shiftState"] == "ACTIVE"
    assert res3.json()["data"]["activeShifts"]["E001"]["reopenedTimestamp"] == co_ts + 5000


def test_yesterday_completed_shift_within_24h_pruned_on_new_ist_day(isolated_client):
    """Completed shifts from yesterday (<24h ago) must expire on the new IST day so today Check-In works."""
    from datetime import datetime, timedelta
    from app.routers import sync

    now_ist = datetime.now(sync.IST_TZ)
    yest_end = (now_ist - timedelta(days=1)).replace(hour=23, minute=58, second=0, microsecond=0)
    yest_ci_ts = int((yest_end - timedelta(minutes=53)).timestamp() * 1000)
    yest_co_ts = int(yest_end.timestamp() * 1000)
    yest_str = yest_end.strftime("%b %d, %Y")
    today_str = now_ist.strftime("%b %d, %Y")
    today_ts = int(now_ist.timestamp() * 1000)

    yest_completed = {
        "employeeCode": "E001",
        "employeeName": "Bharat vyas",
        "shiftState": "COMPLETED",
        "checkInTime": "12:26 PM",
        "checkInTimestamp": yest_ci_ts,
        "checkOutTime": "01:19 PM",
        "checkOutTimestamp": yest_co_ts,
        "totalBreakSeconds": 0,
        "date": yest_str,
    }
    today_completed = {
        "employeeCode": "E002",
        "employeeName": "somesh sharma",
        "shiftState": "COMPLETED",
        "checkInTime": "09:00 AM",
        "checkInTimestamp": today_ts,
        "checkOutTime": "10:00 AM",
        "checkOutTimestamp": today_ts + 1000,
        "totalBreakSeconds": 0,
        "date": today_str,
    }

    assert sync._is_shift_for_today_ist(yest_completed, now_ist) is False
    assert sync._is_shift_for_today_ist(today_completed, now_ist) is True

    merged = sync._merge_active_shifts({"E001": yest_completed, "E002": today_completed}, {})
    assert "E001" not in merged
    assert "E002" in merged

    # Also verify GET /sync/store reconciles and prunes stale yesterday COMPLETED shifts
    sync._store_cache["activeShifts"] = {"E001": yest_completed, "E002": today_completed}
    adm_login = isolated_client.post(
        "/api/v1/sync/login",
        json={"identifier": "admin@crm.com", "password": "admin123", "deviceName": "AdminPC"},
    )
    adm_token = adm_login.json()["syncToken"]
    store_res = isolated_client.get("/api/v1/sync/store", headers={"X-Sync-Token": adm_token})
    assert store_res.status_code == 200
    returned_shifts = store_res.json()["data"]["activeShifts"]
    assert "E001" not in returned_shifts
    assert "E002" in returned_shifts
