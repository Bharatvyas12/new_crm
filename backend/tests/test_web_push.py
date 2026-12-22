import types
import sys
import pytest
from app.routers import sync


def test_vapid_claims_not_mutated_and_high_urgency_headers(monkeypatch):
    captured_calls = []

    class FakeWebPushException(Exception):
        def __init__(self, status_code=None):
            self.response = types.SimpleNamespace(status_code=status_code) if status_code else None

    def fake_webpush(subscription_info, data, vapid_private_key, vapid_claims, **kwargs):
        # Simulate pywebpush in-place mutation of vapid_claims
        vapid_claims["aud"] = "https://fcm.googleapis.com"
        vapid_claims["exp"] = 9999999999
        captured_calls.append({
            "endpoint": subscription_info["endpoint"],
            "kwargs": kwargs,
            "claims_id": id(vapid_claims),
        })
        if subscription_info["endpoint"].endswith("expired"):
            raise FakeWebPushException(status_code=410)

    fake_mod = types.SimpleNamespace(
        webpush=fake_webpush,
        WebPushException=FakeWebPushException,
    )
    monkeypatch.setitem(sys.modules, "pywebpush", fake_mod)
    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)

    orig_subs = dict(sync._push_subscriptions)
    sync._push_subscriptions.clear()
    sync._store_cache["_push_subscriptions"] = {}
    try:
        sync._push_subscriptions["https://fcm.googleapis.com/ep1"] = {
            "subscription": {"endpoint": "https://fcm.googleapis.com/ep1"},
            "employeeCode": "e001",
        }
        sync._push_subscriptions["https://fcm.googleapis.com/ep2-expired"] = {
            "subscription": {"endpoint": "https://fcm.googleapis.com/ep2-expired"},
            "employeeCode": "E001",
        }

        sent = sync.broadcast_web_push(
            "Task Alert",
            "Check shelves",
            "/app/tasks",
            target_code="E001",
        )
        assert sent == 1
        assert len(captured_calls) == 2
        # VAPID_CLAIMS global dict must remain completely untouched
        assert "aud" not in sync.VAPID_CLAIMS
        assert "exp" not in sync.VAPID_CLAIMS
        # Each call received a fresh dict copy + Urgency high + ttl=86400
        assert captured_calls[0]["claims_id"] != id(sync.VAPID_CLAIMS)
        assert captured_calls[0]["kwargs"].get("headers") == {"Urgency": "high"}
        assert captured_calls[0]["kwargs"].get("ttl") == 86400
        # 410 expired subscription was auto-cleaned
        assert "https://fcm.googleapis.com/ep2-expired" not in sync._push_subscriptions
    finally:
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)


def test_target_matches_subscriber_case_insensitive_and_admin():
    assert sync._target_matches_subscriber("e001", "E001") is True
    assert sync._target_matches_subscriber("E001", "e001") is True
    assert sync._target_matches_subscriber("ALL", "E001") is True
    assert sync._target_matches_subscriber("ADMIN001", "ADMIN") is True
    assert sync._target_matches_subscriber("ADMIN", "ADMIN") is True
    assert sync._target_matches_subscriber("ALL", "ADMIN") is False
    assert sync._target_matches_subscriber("E002", "E001") is False
    assert sync._target_matches_subscriber("E001", "ADMIN") is False
    assert sync._target_matches_subscriber("E001", "EMPLOYEES") is True
    assert sync._target_matches_subscriber("ALL", "EMPLOYEES") is True
    assert sync._target_matches_subscriber("ADMIN", "EMPLOYEES") is False
    assert sync._target_matches_subscriber("ADMIN001", "EMPLOYEES") is False


def test_employee_test_push_and_admin_push_triggers(monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app

    pushed_events = []

    async def fake_dispatch(title, body, url="/app", target_code=None, tag=None):
        pushed_events.append({
            "title": title,
            "body": body,
            "url": url,
            "target_code": target_code,
            "tag": tag,
        })
        return 1

    async def noop_async(*args, **kwargs):
        return True

    monkeypatch.setattr(sync, "dispatch_web_push_async", fake_dispatch)
    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)
    monkeypatch.setattr(sync, "save_store_to_postgres", noop_async)
    monkeypatch.setattr(sync, "load_store_from_postgres", noop_async)
    monkeypatch.setattr(sync, "_load_store_from_disk", lambda: None)

    orig_cache = dict(sync._store_cache)
    orig_subs = dict(sync._push_subscriptions)
    sync._store_cache.clear()
    sync._store_cache.update(sync._get_initial_clean_store())
    sync._push_subscriptions.clear()

    try:
        with TestClient(app) as client:
            emp_token = sync._create_sync_token("E001", "EMPLOYEE")
            admin_token = sync._create_sync_token("ADMIN001", "ADMIN")

            # Employee can trigger /test-push for their own phone only
            sync._push_subscriptions["https://fcm.googleapis.com/e1"] = {
                "subscription": {"endpoint": "https://fcm.googleapis.com/e1"},
                "employeeCode": "E001",
            }
            sync._push_subscriptions["https://fcm.googleapis.com/adm"] = {
                "subscription": {"endpoint": "https://fcm.googleapis.com/adm"},
                "employeeCode": "ADMIN",
            }

            tp = client.post("/api/v1/sync/test-push", headers={"X-Sync-Token": emp_token})
            assert tp.status_code == 200
            tp_body = tp.json()
            assert tp_body["target"] == "E001"
            assert tp_body["registered_subscribers"] == 1
            assert pushed_events[-1]["target_code"] == "E001"

            # Admin subscribing forces ADMIN code unless ALL specified
            sub_adm = client.post(
                "/api/v1/sync/push-subscribe",
                headers={"X-Sync-Token": admin_token},
                json={"subscription": {"endpoint": "https://fcm.googleapis.com/adm2"}, "employeeCode": "E001"},
            )
            assert sub_adm.status_code == 200
            assert sub_adm.json()["employeeCode"] == "ADMIN"

            # Admin push triggers: Check-In, Task Submitted (+ max 5 evidenceFiles), Order Claimed
            sync._store_cache["tasks"] = [
                {"id": "tsk-1", "title": "Bay Cleanup", "assignee": "Bharat vyas", "assigneeCode": "E001", "status": "In Progress"}
            ]
            sync._store_cache["orders"] = [
                {"id": "ord-1", "orderCode": "ORD-77", "customerName": "Sharma", "status": "Broadcasted"}
            ]

            pushed_events.clear()
            push_res = client.post(
                "/api/v1/sync/store",
                headers={"X-Sync-Token": emp_token},
                json={
                    "data": {
                        "activeShifts": {
                            "E001": {
                                "employeeCode": "E001",
                                "employeeName": "Bharat vyas",
                                "shiftState": "ACTIVE",
                                "checkInTime": "09:05 AM",
                                "verifiedViaQR": True,
                                "distanceM": 3,
                                "date": __import__("datetime").datetime.now(sync.IST_TZ).strftime("%b %d, %Y"),
                            }
                        },
                        "tasks": [
                            {
                                "id": "tsk-1",
                                "title": "Bay Cleanup",
                                "assignee": "Bharat vyas",
                                "assigneeCode": "E001",
                                "status": "Submitted",
                                "evidenceNote": "Cleaned with 6 photos",
                                "evidenceFiles": [
                                    "data:image/jpeg;base64,img1",
                                    "data:image/jpeg;base64,img2",
                                    "data:image/jpeg;base64,img3",
                                    "data:image/jpeg;base64,img4",
                                    "data:image/jpeg;base64,img5",
                                    "data:image/jpeg;base64,img6",
                                ],
                            }
                        ],
                        "orders": [
                            {
                                "id": "ord-1",
                                "orderCode": "ORD-77",
                                "customerName": "Sharma",
                                "status": "Claimed",
                                "claimedBy": "Bharat vyas",
                            }
                        ],
                    }
                },
            )
            assert push_res.status_code == 200
            # Max 5 images enforced on evidenceFiles
            tsk1 = next(t for t in sync._store_cache["tasks"] if t["id"] == "tsk-1")
            assert len(tsk1["evidenceFiles"]) == 5
            assert tsk1["evidenceFile"] == "data:image/jpeg;base64,img1"

            admin_titles = [e["title"] for e in pushed_events if e["target_code"] == "ADMIN"]
            assert any("Check-In:" in t for t in admin_titles)
            assert any("Task Review Needed:" in t for t in admin_titles)
            assert any("ORD-77: Claimed" in t for t in admin_titles)
    finally:
        sync._store_cache.clear()
        sync._store_cache.update(orig_cache)
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)


def test_permanent_push_failure_prunes_400_403_and_consecutive_401(monkeypatch):
    class FakeWebPushException(Exception):
        def __init__(self, status_code=None):
            self.response = types.SimpleNamespace(status_code=status_code) if status_code else None

    def fake_webpush(subscription_info, **kwargs):
        ep = subscription_info["endpoint"]
        if ep.endswith("bad400"):
            raise FakeWebPushException(status_code=400)
        if ep.endswith("bad403"):
            raise FakeWebPushException(status_code=403)
        if ep.endswith("bad401"):
            raise FakeWebPushException(status_code=401)

    fake_mod = types.SimpleNamespace(webpush=fake_webpush, WebPushException=FakeWebPushException)
    monkeypatch.setitem(sys.modules, "pywebpush", fake_mod)
    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)

    orig_subs = dict(sync._push_subscriptions)
    orig_pruned = set(sync._pruned_push_endpoints)
    sync._push_subscriptions.clear()
    sync._pruned_push_endpoints.clear()
    sync._store_cache["_push_subscriptions"] = {}
    try:
        sync._push_subscriptions["https://fcm/ok"] = {"subscription": {"endpoint": "https://fcm/ok"}, "employeeCode": "E001"}
        sync._push_subscriptions["https://fcm/bad400"] = {"subscription": {"endpoint": "https://fcm/bad400"}, "employeeCode": "E002"}
        sync._push_subscriptions["https://fcm/bad403"] = {"subscription": {"endpoint": "https://fcm/bad403"}, "employeeCode": "E003"}
        sync._push_subscriptions["https://fcm/bad401"] = {"subscription": {"endpoint": "https://fcm/bad401"}, "employeeCode": "E004"}

        sent1, expired1, details1 = sync._broadcast_web_push_detailed("T", "B", "/app", target_code="EMPLOYEES")
        assert sent1 == 1
        assert "https://fcm/bad400" in expired1 and "https://fcm/bad403" in expired1
        assert "https://fcm/bad400" not in sync._push_subscriptions
        assert "https://fcm/bad403" not in sync._push_subscriptions
        # 1st 401 kept once with consecutiveFailures=1
        assert "https://fcm/bad401" in sync._push_subscriptions
        assert sync._push_subscriptions["https://fcm/bad401"]["consecutiveFailures"] == 1
        assert len(details1) == 3

        # 2nd consecutive 401 prunes endpoint permanently
        sent2, expired2, _ = sync._broadcast_web_push_detailed("T", "B", "/app", target_code="EMPLOYEES")
        assert sent2 == 1
        assert "https://fcm/bad401" in expired2
        assert "https://fcm/bad401" not in sync._push_subscriptions
        assert "https://fcm/bad401" in sync._pruned_push_endpoints
    finally:
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)
        sync._pruned_push_endpoints.clear()
        sync._pruned_push_endpoints.update(orig_pruned)


@pytest.mark.asyncio
async def test_scheduler_shift_reminders_and_5min_shop_hours_alerts(monkeypatch):
    from datetime import datetime

    pushed = []
    pg_saves = []

    async def fake_dispatch(title, body, url="/app", target_code=None, tag=None):
        pushed.append({"title": title, "body": body, "url": url, "target_code": target_code, "tag": tag})
        return 1

    async def noop_async(*args, **kwargs):
        return True

    async def track_pg_save(*args, **kwargs):
        pg_saves.append(1)
        return True

    monkeypatch.setattr(sync, "dispatch_web_push_async", fake_dispatch)
    monkeypatch.setattr(sync, "_ensure_store_loaded", noop_async)
    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)
    monkeypatch.setattr(sync, "save_store_to_postgres", track_pg_save)

    orig_cache = dict(sync._store_cache)
    orig_subs = dict(sync._push_subscriptions)
    orig_ram = dict(sync._ram_reminder_cooldowns)
    sync._store_cache.clear()
    sync._push_subscriptions.clear()
    sync._ram_reminder_cooldowns["lastOrderReminderAt"] = 0.0
    sync._ram_reminder_cooldowns["lastTaskReminderAt"] = {}
    try:
        base_date = datetime(2026, 12, 14, 8, 5, 0, tzinfo=sync.IST_TZ)
        today_str = base_date.strftime("%b %d, %Y")
        today_iso = base_date.strftime("%Y-%m-%d")

        # Register push subscriptions for E001 and E003 (unsubscribed targets skip unnecessary 5-min work)
        sync._push_subscriptions["https://fcm/e001"] = {"subscription": {"endpoint": "https://fcm/e001"}, "employeeCode": "E001"}
        sync._push_subscriptions["https://fcm/e003"] = {"subscription": {"endpoint": "https://fcm/e003"}, "employeeCode": "E003"}

        sync._store_cache.update({
            "settings": {"shiftStart": "08:00", "shiftEnd": "20:00"},
            "employees": [
                {"id": "1", "code": "ADMIN001", "name": "Admin", "role": "ADMIN", "status": "Active"},
                {"id": "2", "code": "E001", "name": "Bharat", "role": "EMPLOYEE", "status": "Active"},
                {"id": "3", "code": "E002", "name": "Somesh", "role": "EMPLOYEE", "status": "Active"},
                {"id": "4", "code": "E003", "name": "Ramesh", "role": "EMPLOYEE", "status": "Active"},
            ],
            "leaves": [
                {
                    "id": "lv-1",
                    "employeeCode": "E002",
                    "employeeName": "Somesh",
                    "startDate": today_iso,
                    "endDate": today_iso,
                    "status": "APPROVED",
                }
            ],
            "activeShifts": {
                "E003": {
                    "employeeCode": "E003",
                    "employeeName": "Ramesh",
                    "shiftState": "ACTIVE",
                    "checkInTimestamp": int(base_date.timestamp() * 1000),
                    "date": today_str,
                }
            },
            "attendance": [],
            "orders": [
                {"id": "o1", "orderCode": "ORD-1", "customerName": "Gupta Hardware", "status": "Broadcasted"},
                {"id": "o2", "orderCode": "ORD-2", "customerName": "Done", "status": "Broadcasted", "isDeleted": True},
            ],
            "tasks": [
                {"id": "t1", "title": "Stock Bay", "status": "Assigned", "assigneeCode": "E001"},
                {"id": "t2", "title": "Reupload Slip", "status": "In Progress", "assigneeCode": "E003", "evidenceNote": "[REJECTED: blurry]"},
                {"id": "t3", "title": "Working Normal", "status": "In Progress", "assigneeCode": "E003"},
                {"id": "t4", "title": "Leave Staff Task", "status": "Assigned", "assigneeCode": "E002"},
            ],
        })

        # Tick 1 at 08:05 IST: Check-In push only to E001 (E002 on leave, E003 already checked in), plus Order & Task 5m pushes
        await sync._run_notification_scheduler_tick(now_ist=base_date)
        targets = [(p["target_code"], p["tag"]) for p in pushed]
        assert ("E001", f"wcrm-shift-checkin-{today_iso}") in targets
        assert ("E002", f"wcrm-shift-checkin-{today_iso}") not in targets
        assert ("E003", f"wcrm-shift-checkin-{today_iso}") not in targets
        assert ("EMPLOYEES", "wcrm-order-unclaimed-5m") in targets
        assert ("E001", "wcrm-task-ungrabbed-5m") in targets
        assert ("E003", "wcrm-task-ungrabbed-5m") in targets
        assert ("E002", "wcrm-task-ungrabbed-5m") not in targets  # exempt approved leave
        # Redaction hides _schedulerState from clients
        assert "_schedulerState" not in sync._redact_store_for_actor(sync._store_cache, {"role": "ADMIN", "code": "ADMIN001"})
        assert len(pg_saves) == 1  # sentFlags persisted once

        # Tick 2 at 08:07 IST (< 5 min): deduplicated cleanly (no duplicate check-in, order, or task alert)
        pushed.clear()
        await sync._run_notification_scheduler_tick(now_ist=datetime(2026, 12, 14, 8, 7, 0, tzinfo=sync.IST_TZ))
        assert pushed == []
        assert len(pg_saves) == 1

        # Tick 3 at 08:11 IST (> 5 min): 5-min Order & Task repeat reminders fire again via RAM cooldowns with ZERO Postgres writes!
        await sync._run_notification_scheduler_tick(now_ist=datetime(2026, 12, 14, 8, 11, 0, tzinfo=sync.IST_TZ))
        tags3 = [p["tag"] for p in pushed]
        assert f"wcrm-shift-checkin-{today_iso}" not in tags3
        assert "wcrm-order-unclaimed-5m" in tags3
        assert "wcrm-task-ungrabbed-5m" in tags3
        assert len(pg_saves) == 1  # Zero unnecessary Postgres writes for 5-min cooldowns!

        # Tick 4 at 20:05 IST (shiftEnd): Check-Out fires ONLY for ACTIVE E003; no 5-min order/task reminders after shiftEnd
        pushed.clear()
        await sync._run_notification_scheduler_tick(now_ist=datetime(2026, 12, 14, 20, 5, 0, tzinfo=sync.IST_TZ))
        assert len(pushed) == 1
        assert pushed[0]["target_code"] == "E003"
        assert pushed[0]["tag"] == f"wcrm-shift-checkout-{today_iso}"

        # Tick 5 at 22:30 IST (night): zero notifications
        pushed.clear()
        await sync._run_notification_scheduler_tick(now_ist=datetime(2026, 12, 14, 22, 30, 0, tzinfo=sync.IST_TZ))
        assert pushed == []
    finally:
        sync._store_cache.clear()
        sync._store_cache.update(orig_cache)
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)
        sync._ram_reminder_cooldowns.clear()
        sync._ram_reminder_cooldowns.update(orig_ram)


def test_dead_endpoint_rejects_resubscribe_and_redacts_store(monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app

    async def noop_async(*args, **kwargs):
        return True

    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)
    monkeypatch.setattr(sync, "save_store_to_postgres", noop_async)
    monkeypatch.setattr(sync, "load_store_from_postgres", noop_async)
    monkeypatch.setattr(sync, "_load_store_from_disk", lambda: None)

    orig_cache = dict(sync._store_cache)
    orig_subs = dict(sync._push_subscriptions)
    orig_pruned = set(sync._pruned_push_endpoints)
    sync._store_cache.clear()
    sync._store_cache.update(sync._get_initial_clean_store())
    sync._push_subscriptions.clear()
    sync._pruned_push_endpoints.clear()

    dead_ep = "https://fcm.googleapis.com/dead-e010-410"
    fresh_ep = "https://fcm.googleapis.com/fresh-e010-v2"
    try:
        # 1. Record pruned endpoint (410 Gone)
        sync._record_dead_endpoints([dead_ep])
        assert dead_ep in sync._store_cache.get("_deadPushEndpoints", {})

        # _redact_store_for_actor must strip _deadPushEndpoints
        redacted_adm = sync._redact_store_for_actor(sync._store_cache, {"role": "ADMIN", "code": "ADMIN001"})
        assert "_deadPushEndpoints" not in redacted_adm

        with TestClient(app) as client:
            e10_token = sync._create_sync_token("E010", "EMPLOYEE")

            # 2. Cached dead endpoint sent without forceRefresh -> resubscribeRequired: True, NOT stored
            res_stale = client.post(
                "/api/v1/sync/push-subscribe",
                headers={"X-Sync-Token": e10_token},
                json={"subscription": {"endpoint": dead_ep}, "employeeCode": "E010"},
            )
            assert res_stale.status_code == 200
            body_stale = res_stale.json()
            assert body_stale["status"] == "resubscribe_required"
            assert body_stale["resubscribeRequired"] is True
            assert dead_ep not in sync._push_subscriptions

            # 3. Fresh endpoint registered cleanly
            res_fresh = client.post(
                "/api/v1/sync/push-subscribe",
                headers={"X-Sync-Token": e10_token},
                json={"subscription": {"endpoint": fresh_ep}, "employeeCode": "E010"},
            )
            assert res_fresh.status_code == 200
            assert res_fresh.json()["status"] == "subscribed"
            assert fresh_ep in sync._push_subscriptions
    finally:
        sync._store_cache.clear()
        sync._store_cache.update(orig_cache)
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)
        sync._pruned_push_endpoints.clear()
        sync._pruned_push_endpoints.update(orig_pruned)


@pytest.mark.asyncio
async def test_scheduler_sequential_dispatch_prunes_dead_endpoint_without_duplicate_410(monkeypatch):
    from datetime import datetime

    attempts = []

    class FakeWebPushException(Exception):
        def __init__(self, status_code=None):
            self.response = types.SimpleNamespace(status_code=status_code) if status_code else None

    def fake_webpush(subscription_info, **kwargs):
        ep = subscription_info["endpoint"]
        attempts.append(ep)
        if ep.endswith("e010-410"):
            raise FakeWebPushException(status_code=410)

    fake_mod = types.SimpleNamespace(webpush=fake_webpush, WebPushException=FakeWebPushException)
    monkeypatch.setitem(sys.modules, "pywebpush", fake_mod)

    async def noop_async(*args, **kwargs):
        return True

    monkeypatch.setattr(sync, "_ensure_store_loaded", noop_async)
    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)
    monkeypatch.setattr(sync, "save_store_to_postgres", noop_async)

    orig_cache = dict(sync._store_cache)
    orig_subs = dict(sync._push_subscriptions)
    orig_pruned = set(sync._pruned_push_endpoints)
    orig_ram = dict(sync._ram_reminder_cooldowns)
    sync._store_cache.clear()
    sync._push_subscriptions.clear()
    sync._pruned_push_endpoints.clear()
    sync._ram_reminder_cooldowns["lastOrderReminderAt"] = 0.0
    sync._ram_reminder_cooldowns["lastTaskReminderAt"] = {}

    try:
        now_ist = datetime(2026, 12, 14, 11, 0, 0, tzinfo=sync.IST_TZ)
        today_iso = now_ist.strftime("%Y-%m-%d")
        sync._store_cache.update({
            "settings": {"shiftStart": "08:00", "shiftEnd": "20:00"},
            "employees": [
                {"id": "1", "code": "E010", "name": "Dev", "role": "EMPLOYEE", "status": "Active"},
            ],
            "leaves": [],
            "activeShifts": {},
            "attendance": [],
            "orders": [{"id": "o1", "orderCode": "ORD-9", "customerName": "Shop", "status": "Broadcasted"}],
            "tasks": [{"id": "t1", "title": "Task E010", "status": "Assigned", "assigneeCode": "E010"}],
            "_schedulerState": {
                "sentFlags": {f"checkin:{today_iso}:E010": now_ist.timestamp()},
            },
        })
        sync._push_subscriptions["https://fcm/e010-410"] = {
            "subscription": {"endpoint": "https://fcm/e010-410"},
            "employeeCode": "E010",
        }
        sync._push_subscriptions["https://fcm/e011-ok"] = {
            "subscription": {"endpoint": "https://fcm/e011-ok"},
            "employeeCode": "E011",
        }

        dispatches = await sync._run_notification_scheduler_tick(now_ist=now_ist)
        # Expect 2 scheduler dispatches: EMPLOYEES order reminder + E010 task reminder
        assert len(dispatches) == 2
        # Dead E010 endpoint was hit ONCE on the first dispatch, pruned cleanly, and NOT hit again on the second dispatch!
        assert attempts.count("https://fcm/e010-410") == 1
        assert "https://fcm/e010-410" not in sync._push_subscriptions
        assert "https://fcm/e010-410" in sync._store_cache.get("_deadPushEndpoints", {})
    finally:
        sync._store_cache.clear()
        sync._store_cache.update(orig_cache)
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)
        sync._pruned_push_endpoints.clear()
        sync._pruned_push_endpoints.update(orig_pruned)
        sync._ram_reminder_cooldowns.clear()
        sync._ram_reminder_cooldowns.update(orig_ram)


def test_admin_push_status_endpoint_and_redaction(monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app

    async def noop_async(*args, **kwargs):
        return True

    monkeypatch.setattr(sync, "_save_store_to_disk", lambda: None)
    monkeypatch.setattr(sync, "save_store_to_postgres", noop_async)
    monkeypatch.setattr(sync, "load_store_from_postgres", noop_async)
    monkeypatch.setattr(sync, "_load_store_from_disk", lambda: None)

    orig_cache = dict(sync._store_cache)
    orig_subs = dict(sync._push_subscriptions)
    orig_pruned = set(sync._pruned_push_endpoints)
    sync._store_cache.clear()
    sync._store_cache.update(sync._get_initial_clean_store())
    sync._push_subscriptions.clear()
    sync._pruned_push_endpoints.clear()

    try:
        sync._push_subscriptions["https://fcm/secret-ep-1"] = {
            "subscription": {"endpoint": "https://fcm/secret-ep-1", "keys": {"auth": "secret"}},
            "employeeCode": "E001",
            "subscribed_at": "2026-12-22T06:00:00Z",
        }
        sync._store_cache["_push_subscriptions"] = sync._push_subscriptions

        with TestClient(app) as client:
            emp_token = sync._create_sync_token("E001", "EMPLOYEE")
            adm_token = sync._create_sync_token("ADMIN001", "ADMIN")

            assert client.get("/api/v1/sync/push-status").status_code == 401
            assert client.get("/api/v1/sync/push-status", headers={"X-Sync-Token": emp_token}).status_code == 403

            res = client.get("/api/v1/sync/push-status", headers={"X-Sync-Token": adm_token})
            assert res.status_code == 200
            body = res.json()
            assert body["totalSubscribers"] == 1
            assert body["subscribersByCode"]["E001"]["count"] == 1
            assert "secret-ep-1" not in str(body)
    finally:
        sync._store_cache.clear()
        sync._store_cache.update(orig_cache)
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)
        sync._pruned_push_endpoints.clear()
        sync._pruned_push_endpoints.update(orig_pruned)
