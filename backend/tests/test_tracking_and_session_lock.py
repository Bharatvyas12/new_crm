import pytest
from fastapi import BackgroundTasks, HTTPException
from app.routers import sync


@pytest.fixture
def isolated_sync_store(monkeypatch):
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
        yield sync._store_cache
    finally:
        sync._store_cache.clear()
        sync._store_cache.update(orig_cache)
        sync._push_subscriptions.clear()
        sync._push_subscriptions.update(orig_subs)


@pytest.mark.asyncio
async def test_single_device_lock_blocks_device_2_and_releases_on_logout(isolated_sync_store):
    res1 = await sync._claim_device_session_impl(
        sync.SessionClaimPayload(
            employeeCode="e001",
            employeeName="Bharat vyas",
            sessionId="sess-device-1",
            deviceName="Samsung M34",
            role="EMPLOYEE",
        )
    )
    assert res1["status"] == "ok"
    assert res1["locked"] is True
    assert "E001" in isolated_sync_store["activeSessions"]

    # Device 2 attempts login with same employee code -> blocked with 409 Conflict
    with pytest.raises(HTTPException) as exc_info:
        await sync._claim_device_session_impl(
            sync.SessionClaimPayload(
                employeeCode=" E001 ",
                employeeName="Bharat vyas",
                sessionId="sess-device-2",
                deviceName="iPhone 15",
                role="EMPLOYEE",
            )
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.detail["code"] == "DEVICE_LOCKED"
    assert exc_info.value.detail["deviceName"] == "Samsung M34"

    # Device 1 signs out -> session released
    rel = await sync._release_device_session_impl(
        sync.SessionReleasePayload(employeeCode="e001", sessionId="sess-device-1")
    )
    assert rel["released"] is True
    assert "E001" not in isolated_sync_store["activeSessions"]

    # Device 2 can now claim cleanly
    res2 = await sync._claim_device_session_impl(
        sync.SessionClaimPayload(
            employeeCode="E001",
            employeeName="Bharat vyas",
            sessionId="sess-device-2",
            deviceName="iPhone 15",
            role="EMPLOYEE",
        )
    )
    assert res2["status"] == "ok"
    assert isolated_sync_store["activeSessions"]["E001"]["sessionId"] == "sess-device-2"


@pytest.mark.asyncio
async def test_admin_exempt_from_single_device_lock(isolated_sync_store):
    a1 = await sync._claim_device_session_impl(
        sync.SessionClaimPayload(
            employeeCode="ADMIN001",
            sessionId="admin-pc",
            deviceName="Office Desktop",
            role="ADMIN",
        )
    )
    a2 = await sync._claim_device_session_impl(
        sync.SessionClaimPayload(
            employeeCode="ADMIN001",
            sessionId="admin-phone",
            deviceName="Admin iPhone",
            role="ADMIN",
        )
    )
    assert a1["exempt"] is True
    assert a2["exempt"] is True
    assert "ADMIN001" not in isolated_sync_store["activeSessions"]


@pytest.mark.asyncio
async def test_force_unlock_clears_session_and_writes_audit(isolated_sync_store):
    await sync._claim_device_session_impl(
        sync.SessionClaimPayload(
            employeeCode="E002",
            sessionId="sess-locked",
            deviceName="Redmi Note 13",
            role="EMPLOYEE",
        )
    )

    # Mismatched non-force release is forbidden
    with pytest.raises(HTTPException) as exc:
        await sync._release_device_session_impl(
            sync.SessionReleasePayload(employeeCode="E002", sessionId="wrong-sess", force=False)
        )
    assert exc.value.status_code == 403

    # Admin force unlock succeeds and logs audit event
    rel = await sync._release_device_session_impl(
        sync.SessionReleasePayload(employeeCode="e002", force=True)
    )
    assert rel["released"] is True
    assert "E002" not in isolated_sync_store["activeSessions"]
    assert any(a.get("action") == "FORCE_LOGOUT" and a.get("entity") == "E002" for a in isolated_sync_store["auditLogs"])


@pytest.mark.asyncio
async def test_on_demand_location_flow_and_no_shop_fallback(isolated_sync_store):
    # Initially no GPS exists: must NEVER fall back to shop coords in settings
    initial_status = await sync._get_employee_location_status_impl("E002")
    assert initial_status["status"] == "IDLE"
    assert initial_status["liveLocation"] is None
    assert initial_status["lastKnownLocation"] is None

    # Register push sub for E002 and dispatch on-demand ping
    sync._push_subscriptions["https://fcm.googleapis.com/e002"] = {
        "subscription": {"endpoint": "https://fcm.googleapis.com/e002"},
        "employeeCode": "E002",
    }
    sync._store_cache["_push_subscriptions"] = sync._push_subscriptions

    bg = BackgroundTasks()
    req_res = await sync._request_on_demand_location_impl(
        sync.LocationRequestPayload(employeeCode="e002", requestedBy="Admin"),
        bg,
    )
    assert req_res["status"] == "ok"
    assert req_res["pushQueued"] == 1
    req_id = req_res["request"]["requestId"]

    # Out-of-bounds coordinates are rejected
    with pytest.raises(HTTPException) as bad_lat:
        await sync._respond_on_demand_location_impl(
            sync.LocationRespondPayload(employeeCode="E002", requestId=req_id, lat=200.0, lng=74.7)
        )
    assert bad_lat.value.status_code == 422

    # Valid device response fulfills the pending request
    resp_res = await sync._respond_on_demand_location_impl(
        sync.LocationRespondPayload(
            employeeCode="E002",
            requestId=req_id,
            lat=26.9005,
            lng=74.7705,
            accuracy=14.2,
        )
    )
    assert resp_res["status"] == "ok"

    final_status = await sync._get_employee_location_status_impl("E002")
    assert final_status["status"] == "COMPLETED"
    assert final_status["liveLocation"] is not None
    assert final_status["liveLocation"]["lat"] == pytest.approx(26.9005)
    assert final_status["liveLocation"]["accuracy"] == pytest.approx(14.2)
    assert final_status["liveLocation"]["distanceM"] > 0


@pytest.mark.asyncio
async def test_same_device_id_reattaches_without_self_lockout_while_device_2_blocked(isolated_sync_store):
    # 1. Phone A logs in via /sync/login with persistent deviceId
    first_login = await sync.sync_login(
        sync.SyncLoginPayload(
            identifier="E001",
            password="Emp@2026",
            deviceName="Mobile Phone",
            deviceId="dev-phone-alpha",
        )
    )
    assert first_login["status"] == "ok"
    first_sid = first_login["sessionId"]
    assert isolated_sync_store["activeSessions"]["E001"]["deviceId"] == "dev-phone-alpha"

    # 2. Same physical Phone A logs in again without prior logout (e.g. token cleared / reopened "/") -> seamless re-attach
    relogin_same_device = await sync.sync_login(
        sync.SyncLoginPayload(
            identifier="E001",
            password="Emp@2026",
            deviceName="Mobile Phone",
            deviceId="dev-phone-alpha",
        )
    )
    assert relogin_same_device["status"] == "ok"
    assert relogin_same_device["sessionId"] != first_sid
    assert isolated_sync_store["activeSessions"]["E001"]["deviceId"] == "dev-phone-alpha"

    # 3. Different Phone B (different or missing deviceId) is STILL strictly blocked with 409 DEVICE_LOCKED
    for other_device_id in ("dev-phone-beta", None):
        with pytest.raises(HTTPException) as exc_info:
            await sync.sync_login(
                sync.SyncLoginPayload(
                    identifier="E001",
                    password="Emp@2026",
                    deviceName="Mobile Phone",
                    deviceId=other_device_id,
                )
            )
        assert exc_info.value.status_code == 409
        assert exc_info.value.detail["code"] == "DEVICE_LOCKED"

    # 4. Same deviceId also re-attaches cleanly on /session/claim while other deviceId is blocked
    claim_same = await sync._claim_device_session_impl(
        sync.SessionClaimPayload(
            employeeCode="E001",
            sessionId="sess-renewed-by-alpha",
            deviceName="Mobile Phone",
            deviceId="dev-phone-alpha",
            role="EMPLOYEE",
        )
    )
    assert claim_same["status"] == "ok"
    assert claim_same["session"]["sessionId"] == "sess-renewed-by-alpha"

    with pytest.raises(HTTPException) as claim_exc:
        await sync._claim_device_session_impl(
            sync.SessionClaimPayload(
                employeeCode="E001",
                sessionId="sess-beta",
                deviceName="Other Phone",
                deviceId="dev-phone-beta",
                role="EMPLOYEE",
            )
        )
    assert claim_exc.value.status_code == 409
