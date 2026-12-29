import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  STORAGE_KEY,
  checkInEmployeeInStore,
  rollbackRejectedShiftInStore,
  reviewTaskInStore,
  getCRMStore,
} from "@/lib/store";
import * as phoneNotifications from "@/lib/phoneNotifications";
import {
  pushStoreToCloud,
  pullStoreFromCloud,
  forceSyncNow,
  getLastPushError,
  hasPendingCloudPush,
  isSyncOfflineOrPending,
  setSyncToken,
  clearLocalSyncStoreCache,
  syncStoreActorContext,
  syncLogin,
} from "@/lib/syncEngine";

describe("Employee -> Admin Cloud Sync Resilience", () => {
  const origFetch = global.fetch;

  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    setSyncToken("mock-emp-token");
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ version: 1, updated_at: "2026-12-11T07:00:00Z" }),
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = origFetch;
  });

  it("persists verifiedViaQR=true on QR check-in and supports rollbackRejectedShiftInStore", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
        activeShifts: {},
        attendance: [],
      })
    );

    const shift = checkInEmployeeInStore({
      employeeCode: "E001",
      employeeName: "Raj",
      verifiedViaQR: true,
    });

    expect(shift.verifiedViaQR).toBe(true);
    expect(shift.distanceM).toBe(0);

    const stored = getCRMStore();
    expect(stored.activeShifts?.E001?.verifiedViaQR).toBe(true);
    expect(
      stored.attendance.some((a) => a.employeeCode === "E001" && a.checkOut === "—")
    ).toBe(true);

    // Flush any background saveCRMStore push before rolling back
    await new Promise((r) => setTimeout(r, 20));

    rollbackRejectedShiftInStore("E001");
    const rolledBack = getCRMStore();
    expect(rolledBack.activeShifts?.E001).toBeUndefined();
    expect(
      rolledBack.attendance.some((a) => a.employeeCode === "E001" && a.checkOut === "—")
    ).toBe(false);
  });

  it("compacts old heavy media to __synced_media__, preserves fresh task photos, and falls back to Render on 413", async () => {
    const now = Date.now();
    const bigOldImg = "data:image/jpeg;base64," + "x".repeat(60_000);
    const freshTaskImg = "data:image/jpeg;base64," + "y".repeat(60_000);

    const storeData = {
      ...getCRMStore(),
      orders: [
        {
          id: "ord-old",
          orderCode: "ORD-1",
          customerName: "Old Shop",
          phone: "9999999999",
          address: "Road",
          itemsCount: 1,
          status: "Delivered" as const,
          created: "Dec 01, 2026",
          receiptPhoto: bigOldImg,
          _updatedTimestamp: now - 5 * 60_000,
        },
      ],
      tasks: [
        {
          id: "tsk-fresh",
          title: "Upload Bay Photo",
          priority: "High" as const,
          status: "Submitted" as const,
          due: "Today",
          assignee: "Raj",
          assigneeCode: "E001",
          created: "Dec 11, 2026",
          evidenceFile: freshTaskImg,
          evidenceFiles: [freshTaskImg],
          _updatedTimestamp: now,
        },
      ],
    };

    const fetchMock = vi.fn()
      // First call to localhost/proxy returns 413
      .mockResolvedValueOnce({
        ok: false,
        status: 413,
        json: async () => ({ detail: "Payload too large" }),
      })
      // Fallback call to DIRECT_RENDER_URL succeeds
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ version: 12, updated_at: "2026-12-11T07:30:00Z", data: storeData }),
      });

    global.fetch = fetchMock as unknown as typeof fetch;

    const ok = await pushStoreToCloud(storeData);
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("https://new-crm-c339.onrender.com/api/v1/sync/store");

    const sentPayload = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(sentPayload.data.orders[0].receiptPhoto).toBe("__synced_media__");
    expect(sentPayload.data.tasks[0].evidenceFiles[0]).toBe(freshTaskImg);
    expect(hasPendingCloudPush()).toBe(false);
  });

  it("auto-recovers task sync when a legacy broken shift (no QR/no GPS) causes 400 Check-in rejection", async () => {
    const todayStr = new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });

    const storeWithLegacyShift = {
      ...getCRMStore(),
      activeShifts: {
        E001: {
          employeeCode: "E001",
          employeeName: "Raj",
          department: "Operations",
          shiftState: "ACTIVE" as const,
          checkInTime: "09:00 AM",
          checkInTimestamp: Date.now(),
          totalBreakSeconds: 0,
          date: todayStr,
          distanceM: 0,
        },
      },
      tasks: [
        {
          id: "tsk-2",
          title: "Stock Count",
          priority: "Normal" as const,
          status: "Submitted" as const,
          due: "Today",
          assignee: "Raj",
          assigneeCode: "E001",
          created: todayStr,
          evidenceNote: "Done",
          evidenceFile: "data:image/jpeg;base64,abc",
          evidenceFiles: ["data:image/jpeg;base64,abc"],
          _updatedTimestamp: Date.now(),
        },
      ],
    };

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ detail: "Check-in requires verified Shop QR or GPS coordinates within geofence" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          version: 15,
          updated_at: "2026-12-11T07:35:00Z",
          data: { ...storeWithLegacyShift, activeShifts: {} },
        }),
      });

    global.fetch = fetchMock as unknown as typeof fetch;

    const ok = await pushStoreToCloud(storeWithLegacyShift);
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(retryBody.data.activeShifts).toEqual({});
    expect(retryBody.data.tasks[0].status).toBe("Submitted");
  });

  it("preserves newer local task edits during pullStoreFromCloud and flushes pending push on forceSyncNow", async () => {
    const newerLocalTs = Date.now();
    const olderServerTs = newerLocalTs - 30_000;

    localStorage.setItem("wcrm_pending_cloud_push", "1");
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
        tasks: [
          {
            id: "tsk-sync-1",
            title: "Unload Truck",
            priority: "High",
            status: "Submitted",
            due: "Today",
            assignee: "Raj",
            assigneeCode: "E001",
            created: "Dec 11, 2026",
            evidenceFile: "data:image/jpeg;base64,localPhoto",
            evidenceFiles: ["data:image/jpeg;base64,localPhoto"],
            _updatedTimestamp: newerLocalTs,
          },
        ],
      })
    );

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        version: 20,
        updated_at: "2026-12-11T07:40:00Z",
        data: {
          employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
          tasks: [
            {
              id: "tsk-sync-1",
              title: "Unload Truck",
              priority: "High",
              status: "Assigned",
              due: "Today",
              assignee: "Raj",
              assigneeCode: "E001",
              created: "Dec 11, 2026",
              _updatedTimestamp: olderServerTs,
            },
          ],
          orders: [],
          activeShifts: {},
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const merged = await pullStoreFromCloud(true);
    expect(merged?.tasks?.[0]?.status).toBe("Submitted");
    expect(merged?.tasks?.[0]?.evidenceFiles).toEqual(["data:image/jpeg;base64,localPhoto"]);

    const syncedOk = await forceSyncNow();
    expect(syncedOk).toBe(true);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/sync/store") && (c[1] as RequestInit)?.method === "POST")).toBe(true);
  });

  it("fires wcrm_auth_expired on 401 even when token was already empty", async () => {
    setSyncToken(null);
    const expiredSpy = vi.fn();
    window.addEventListener("wcrm_auth_expired", expiredSpy);

    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ detail: "Authentication required" }),
    }) as unknown as typeof fetch;

    const ok = await pushStoreToCloud(getCRMStore());
    expect(ok).toBe(false);
    expect(getLastPushError()?.status).toBe(401);
    expect(expiredSpy).toHaveBeenCalledTimes(1);

    window.removeEventListener("wcrm_auth_expired", expiredSpy);
  });

  it("clears stale pending push flag when pullStoreFromCloud succeeds with no missing local changes", async () => {
    localStorage.setItem("wcrm_pending_cloud_push", "1");
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
        orders: [],
        tasks: [],
      })
    );

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        version: 30,
        updated_at: "2026-12-11T08:00:00Z",
        data: {
          employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
          orders: [],
          tasks: [],
          activeShifts: {},
        },
      }),
    }) as unknown as typeof fetch;

    const ok = await forceSyncNow();
    expect(ok).toBe(true);
    expect(hasPendingCloudPush()).toBe(false);
    expect(isSyncOfflineOrPending()).toBe(false);
  });

  it("reports clear 401 diagnostic when forceSyncNow runs without syncToken", async () => {
    setSyncToken(null);
    const ok = await forceSyncNow();
    expect(ok).toBe(false);
    expect(getLastPushError()?.status).toBe(401);
    expect(getLastPushError()?.message).toMatch(/sign in/i);
  });

  it("fires simultaneous foreground alerts without else-if suppression and stamps task revision cleanly", async () => {
    localStorage.setItem(
      "wcrm_user",
      JSON.stringify({ id: "1", employee_id: "ADMIN001", name: "Admin", role: "ADMIN" })
    );
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Bharat", department: "Operations" }],
        orders: [],
        tasks: [
          {
            id: "tsk-rev",
            title: "Bay Audit",
            priority: "Normal",
            status: "Submitted",
            due: "Today",
            assignee: "Bharat",
            assigneeCode: "E001",
            created: "Dec 14, 2026",
          },
        ],
        leaves: [],
      })
    );

    // Rejecting without explicit reason text still stamps [REJECTED] + revisionRequested=true
    expect(reviewTaskInStore("tsk-rev", "REJECT")).toBe(true);
    const reviewed = getCRMStore().tasks.find((t) => t.id === "tsk-rev");
    expect(reviewed?.status).toBe("In Progress");
    expect(reviewed?.revisionRequested).toBe(true);
    expect(reviewed?.evidenceNote).toContain("[REJECTED]");

    // Now test Admin poll receiving BOTH a Submitted task AND a PENDING leave in the same pull
    const sendSpy = vi
      .spyOn(phoneNotifications, "sendSystemPhoneNotification")
      .mockResolvedValue(undefined);
    const playSpy = vi
      .spyOn(phoneNotifications, "playNotificationTune")
      .mockImplementation(() => {});

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        version: 40,
        updated_at: "2026-12-14T08:00:00Z",
        data: {
          employees: [{ id: "2", code: "E001", name: "Bharat", department: "Operations" }],
          orders: [],
          tasks: [
            {
              id: "tsk-sub-2",
              title: "Bay Audit",
              priority: "Normal",
              status: "Submitted",
              due: "Today",
              assignee: "Bharat",
              assigneeCode: "E001",
              created: "Dec 14, 2026",
              _updatedTimestamp: Date.now() + 5000,
            },
          ],
          leaves: [
            {
              id: "lv-new",
              employeeCode: "E001",
              employeeName: "Bharat",
              leaveType: "Casual Leave",
              days: 1,
              status: "PENDING",
            },
          ],
          activeShifts: {},
        },
      }),
    }) as unknown as typeof fetch;

    await pullStoreFromCloud(true, true);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledTimes(2);
    expect(sendSpy.mock.calls.map((c) => c[0]).join(" | ")).toMatch(/Task Review Needed.*Leave Application/);
  });

  it("auto-heals stale 410 subscription when push-subscribe returns resubscribeRequired: true", async () => {
    const oldSub = {
      endpoint: "https://fcm.googleapis.com/old-410",
      options: {},
      unsubscribe: vi.fn().mockResolvedValue(true),
      toJSON: () => ({ endpoint: "https://fcm.googleapis.com/old-410", keys: { p256dh: "a", auth: "b" } }),
    };
    const freshSub = {
      endpoint: "https://fcm.googleapis.com/fresh-ok",
      options: {},
      unsubscribe: vi.fn().mockResolvedValue(true),
      toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fresh-ok", keys: { p256dh: "c", auth: "d" } }),
    };
    const pushManager = {
      getSubscription: vi.fn().mockResolvedValue(oldSub),
      subscribe: vi.fn().mockResolvedValue(freshSub),
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        register: vi.fn().mockResolvedValue({}),
        ready: Promise.resolve({ pushManager }),
      },
    });
    if (!("PushManager" in window)) {
      Object.defineProperty(window, "PushManager", { configurable: true, value: function () {} });
    }

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ publicKey: phoneNotifications.VAPID_PUBLIC_KEY }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "resubscribe_required", resubscribeRequired: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: "subscribed", resubscribeRequired: false }),
      }) as unknown as typeof fetch;

    const ok = await phoneNotifications.subscribeToWebPush("E010");
    expect(ok).toBe(true);
    expect(oldSub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it("clears redacted store cache on actor/role switch while preserving wcrm_device_id", () => {
    localStorage.setItem("wcrm_device_id", "dev_keep_me");
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ _redactedForActor: "E001", employees: [] }));
    localStorage.setItem("wcrm_store_version_v5", "42");
    localStorage.setItem("wcrm_store_updated_at_v5", "2026-12-29T05:00:00Z");
    localStorage.setItem("wcrm_pending_cloud_push", "1");

    syncStoreActorContext("EMPLOYEE", "E001");
    expect(localStorage.getItem(STORAGE_KEY)).toContain("_redactedForActor");

    syncStoreActorContext("ADMIN", "ADMIN001");
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem("wcrm_store_version_v5")).toBeNull();
    expect(localStorage.getItem("wcrm_store_updated_at_v5")).toBeNull();
    expect(localStorage.getItem("wcrm_pending_cloud_push")).toBeNull();
    expect(localStorage.getItem("wcrm_device_id")).toBe("dev_keep_me");

    clearLocalSyncStoreCache();
    expect(localStorage.getItem("wcrm_device_id")).toBe("dev_keep_me");
  });

  it("blocks Admin from pushing a _redactedForActor cache and pulls fresh unredacted store instead", async () => {
    localStorage.setItem("wcrm_user", JSON.stringify({ role: "ADMIN", employee_id: "ADMIN001" }));
    localStorage.setItem("wcrm_store_version_v5", "10");

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        version: 11,
        updated_at: "2026-12-29T06:00:00Z",
        data: {
          ...getCRMStore(),
          employees: [{ id: "1", code: "E001", name: "Bharat vyas", baseSalary: 35000 }],
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const redactedStore = {
      ...getCRMStore(),
      _redactedForActor: "E001",
      employees: [{ id: "1", code: "E001", name: "Bharat vyas" } as any],
    };

    const ok = await pushStoreToCloud(redactedStore);
    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/sync/store");
    expect(((fetchMock.mock.calls[0][1] as RequestInit)?.method || "GET").toUpperCase()).toBe("GET");
    const refreshed = getCRMStore();
    expect(refreshed._redactedForActor).toBeUndefined();
    expect(refreshed.employees[0].baseSalary).toBe(35000);
  });

  it("surfaces explicit accountInactive status on 403 ACCOUNT_INACTIVE from syncLogin", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({
        detail: {
          code: "ACCOUNT_INACTIVE",
          message: "Your account is currently Inactive. Contact Admin.",
        },
      }),
    }) as unknown as typeof fetch;

    const res = await syncLogin({ identifier: "E099", password: "Pass@1" });
    expect(res.ok).toBe(false);
    expect(res.accountInactive).toBe(true);
    expect(res.message).toContain("Inactive");
  });
});
