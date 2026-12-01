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
    assert sync._target_matches_subscriber("E002", "E001") is False
    assert sync._target_matches_subscriber("E001", "ADMIN") is False
