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


def test_employee_test_push_and_admin_push_triggers(monkeypatch):
    from fastapi.testclient import TestClient
    from app.main import app

    pushed_events = []

    async def fake_dispatch(title, body, url="/app", target_code=None):
        pushed_events.append({
            "title": title,
            "body": body,
            "url": url,
            "target_code": target_code,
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
