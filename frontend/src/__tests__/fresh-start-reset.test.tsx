import { describe, it, expect, vi, beforeEach } from "vitest";
import { getCRMStore, saveCRMStore, STORAGE_KEY } from "@/lib/store";
import { pullStoreFromCloud, pushStoreToCloud, setSyncToken, hasPendingCloudPush } from "@/lib/syncEngine";

describe("Fresh Start Reset (Jan 1 Clean Slate)", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    setSyncToken("test-sync-token");
  });

  it("getCRMStore does not re-inject legacy 138 baseline orders or Nov 13 attendance on clean state", () => {
    const clean = getCRMStore();
    expect(clean.orders).toEqual([]);
    expect(clean.attendance).toEqual([]);
    expect(clean.tasks).toEqual([]);
    expect(clean.advances).toEqual([]);
    expect(clean.ledger).toEqual([]);
    expect(clean.employees.length).toBeGreaterThan(0);
    expect(clean.employees.every((e) => (e.casualLeaves ?? 0) === 0 && (e.sickLeaves ?? 0) === 0)).toBe(true);
  });

  it("pullStoreFromCloud discards pre-reset cached orders/tasks/attendance/ledger when server resetEpoch advances", async () => {
    const oldLocalStore = {
      ...getCRMStore(),
      resetEpoch: 0,
      orders: [
        {
          id: "ord-dec-31",
          orderCode: "ORD-99",
          customerName: "Old Customer",
          phone: "9999999999",
          address: "Road",
          itemsCount: 1,
          status: "Delivered" as const,
          created: "Dec 31, 2026",
          _updatedTimestamp: Date.now() - 10_000,
        },
      ],
      tasks: [
        {
          id: "tsk-dec-31",
          title: "Old Task",
          priority: "Normal" as const,
          status: "Assigned" as const,
          due: "Today",
          assignee: "Bharat vyas",
          assigneeCode: "E001",
          created: "Dec 31, 2026",
          _updatedTimestamp: Date.now() - 10_000,
        },
      ],
      attendance: [
        {
          id: "att-dec-31",
          employeeCode: "E001",
          employeeName: "Bharat vyas",
          department: "Operations",
          date: "Dec 31, 2026",
          checkIn: "09:00 AM",
          checkOut: "06:00 PM",
          workedHours: 9,
          overtimeHours: 0,
          classification: "FULL_DAY" as const,
          status: "Present" as const,
          distanceM: 10,
        },
      ],
    };
    saveCRMStore(oldLocalStore, { skipCloudPush: true });

    const serverCleanStore = {
      ...getCRMStore(),
      resetEpoch: 1798780000000,
      employees: oldLocalStore.employees.map((e) => ({
        ...e,
        baseSalary: 0,
        bankAccount: "",
        bankIfsc: "",
        upiId: "",
      })),
      orders: [],
      tasks: [],
      attendance: [],
      advances: [],
      ledger: [],
      leaves: [],
      complaints: [],
      corrections: [],
      activeShifts: {},
      deletedOrderIds: [],
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        version: 500,
        updated_at: "2027-01-01T04:00:00Z",
        data: serverCleanStore,
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const pulled = await pullStoreFromCloud(true, true);
    expect(pulled).not.toBeNull();
    expect(pulled?.orders).toEqual([]);
    expect(pulled?.tasks).toEqual([]);
    expect(pulled?.attendance).toEqual([]);
    expect(pulled?.resetEpoch).toBe(1798780000000);

    // Must NOT push stale old items back to cloud
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const reloaded = getCRMStore();
    expect(reloaded.orders).toEqual([]);
    expect(reloaded.attendance).toEqual([]);
    expect(reloaded.employees.find((e) => e.code === "E001")?.baseSalary).toBe(0);
    expect(reloaded.employees.find((e) => e.code === "E001")?.bankAccount).toBe("");
    expect(hasPendingCloudPush()).toBe(false);
  });

  it("pushStoreToCloud auto-recovers on 409 RESET_EPOCH_STALE by clearing stale local store and pulling clean state", async () => {
    const staleStore = {
      ...getCRMStore(),
      orders: [
        {
          id: "ord-stale",
          orderCode: "ORD-STALE",
          customerName: "Stale",
          phone: "9999999999",
          address: "Addr",
          itemsCount: 1,
          status: "Broadcasted" as const,
          created: "Dec 31, 2026",
        },
      ],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(staleStore));

    const cleanServerStore = {
      ...getCRMStore(),
      resetEpoch: 1798780000999,
      orders: [],
      tasks: [],
      attendance: [],
    };

    const fetchMock = vi
      .fn()
      // POST /sync/store -> 409 RESET_EPOCH_STALE
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          detail: { code: "RESET_EPOCH_STALE", message: "System was reset for a fresh start." },
        }),
      })
      // pullStoreFromCloud(true, true) -> GET /sync/store
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          version: 501,
          updated_at: "2027-01-01T04:05:00Z",
          data: cleanServerStore,
        }),
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    const ok = await pushStoreToCloud(staleStore);
    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getCRMStore().orders).toEqual([]);
    expect(getCRMStore().resetEpoch).toBe(1798780000999);
    expect(hasPendingCloudPush()).toBe(false);
  });

  it("pullStoreFromCloud(false) detects resetEpoch change from /sync/version even when version & updated_at match", async () => {
    localStorage.setItem("wcrm_store_version_v5", "500");
    localStorage.setItem("wcrm_store_updated_at_v5", "2027-01-01T04:00:00Z");
    const oldStore = {
      ...getCRMStore(),
      resetEpoch: 0,
      orders: [
        {
          id: "ord-cached",
          orderCode: "ORD-CACHED",
          customerName: "Cached",
          phone: "9999999999",
          address: "Road",
          itemsCount: 1,
          status: "Broadcasted" as const,
          created: "Dec 31, 2026",
        },
      ],
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(oldStore));

    const cleanServer = {
      ...getCRMStore(),
      resetEpoch: 1798781111111,
      orders: [],
      tasks: [],
      attendance: [],
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          version: 500,
          updated_at: "2027-01-01T04:00:00Z",
          resetEpoch: 1798781111111,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          version: 500,
          updated_at: "2027-01-01T04:00:00Z",
          data: cleanServer,
        }),
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await pullStoreFromCloud(false);
    expect(res).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getCRMStore().orders).toEqual([]);
    expect(getCRMStore().resetEpoch).toBe(1798781111111);
  });
});
