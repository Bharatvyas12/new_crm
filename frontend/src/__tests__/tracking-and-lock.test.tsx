import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  getCRMStore,
  saveCRMStore,
  checkInEmployeeInStore,
  claimOrderInStore,
  submitTaskEvidenceInStore,
  getEmployeeLiveStatus,
  STORAGE_KEY,
} from "@/lib/store";
import { getOrCreateDeviceId } from "@/lib/syncEngine";
import LoginPage from "@/app/page";
import AdminLayout from "@/app/admin/layout";
import { LanguageProvider } from "@/lib/i18n";

const mockLogin = vi.fn();
const mockPush = vi.fn();
const mockSyncLogin = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn() }),
  usePathname: () => "/",
}));

vi.mock("@/lib/hooks/use-auth", () => ({
  useAuth: () => ({
    user: null,
    isLoading: false,
    login: mockLogin,
    logout: vi.fn(),
  }),
}));

vi.mock("@/lib/phoneNotifications", () => ({
  unlockAudio: vi.fn(),
  sendSystemPhoneNotification: vi.fn(),
  ensureWebPushSubscribed: vi.fn(),
  playNotificationTune: vi.fn(),
}));

vi.mock("@/lib/syncEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/syncEngine")>();
  return {
    ...actual,
    syncLogin: (...args: unknown[]) => mockSyncLogin(...args),
    pushStoreToCloud: vi.fn(async () => true),
    pullStoreFromCloud: vi.fn(async () => null),
  };
});

describe("On-Demand Tracking & Single-Device Login Lock", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }))
    );
  });

  it("never falls back to shop coordinates when shift has no real GPS, and uses fresh locationResponses when available", () => {
    const shift = checkInEmployeeInStore({
      employeeCode: "E001",
      employeeName: "Bharat vyas",
      verifiedViaQR: true,
      distanceM: 0,
    });
    expect(shift.distanceM).toBe(0);

    const statusBefore = getEmployeeLiveStatus(getCRMStore(), "E001", "Bharat vyas");
    expect(statusBefore.latitude).toBeUndefined();
    expect(statusBefore.longitude).toBeUndefined();
    expect(statusBefore.distanceM).toBe(0);

    const store = getCRMStore();
    store.locationResponses = {
      E001: {
        employeeCode: "E001",
        lat: 26.899,
        lng: 74.775,
        accuracy: 12,
        capturedAt: new Date().toISOString(),
        respondedTimestamp: Date.now() + 5000,
        source: "ON_DEMAND_GPS",
      },
    };
    saveCRMStore(store);

    const statusAfter = getEmployeeLiveStatus(getCRMStore(), "E001", "Bharat vyas");
    expect(statusAfter.latitude).toBeCloseTo(26.899, 3);
    expect(statusAfter.longitude).toBeCloseTo(74.775, 3);
    expect(statusAfter.accuracyM).toBe(12);
    expect((statusAfter.distanceM || 0) > 100).toBe(true);
  });

  it("updates employee shift lastActivityTimestamp on order claim and task submission", () => {
    checkInEmployeeInStore({
      employeeCode: "E002",
      employeeName: "somesh sharma",
      verifiedViaQR: true,
      distanceM: 5,
    });

    const store = getCRMStore();
    store.activeShifts["E002"].lastActivityTimestamp = Date.now() - 3 * 3600 * 1000;
    store.orders = [
      {
        id: "ord-test-1",
        orderCode: "ORD-901",
        customerName: "Kishan",
        phone: "9999999999",
        itemsCount: 2,
        status: "Broadcasted",
        broadcastTarget: "ALL",
        created: "Today",
      },
    ];
    store.tasks = [
      {
        id: "task-test-1",
        title: "Verify Cement Stock",
        priority: "High",
        status: "In Progress",
        due: "Today",
        assignee: "somesh sharma",
        assigneeCode: "E002",
        created: "Today",
      },
    ];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));

    claimOrderInStore("ord-test-1", "somesh sharma");
    const afterClaim = getCRMStore().activeShifts["E002"];
    expect(afterClaim.lastActivityDescription).toContain("Claimed Order ORD-901");
    expect(Date.now() - (afterClaim.lastActivityTimestamp || 0)).toBeLessThan(10000);

    submitTaskEvidenceInStore("task-test-1", "Counted all 40 bags");
    const afterTask = getCRMStore().activeShifts["E002"];
    expect(afterTask.lastActivityDescription).toContain("Submitted Task");
  });

  it("blocks Device 2 login on 409 conflict without logging in", async () => {
    mockSyncLogin.mockResolvedValue({
      ok: false,
      conflict: true,
      deviceName: "Samsung M34",
      loggedInAt: "2026-12-02T10:00:00Z",
      message: "Already logged in on Samsung M34",
    });

    render(
      <LanguageProvider>
        <LoginPage />
      </LanguageProvider>
    );

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. E001/i), {
      target: { value: "E001" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), {
      target: { value: "Emp@2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sign In/i }));

    await waitFor(() => {
      expect(mockSyncLogin).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText(/Samsung M34/i)).toBeInTheDocument();
    });
    expect(mockLogin).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("sends a persistent deviceId across LoginPage calls and unlocks Admin portal with syncLogin token", async () => {
    const devId1 = getOrCreateDeviceId();
    const devId2 = getOrCreateDeviceId();
    expect(devId1).toBeTruthy();
    expect(devId1).toBe(devId2);

    mockSyncLogin.mockResolvedValueOnce({
      ok: true,
      role: "EMPLOYEE",
      sessionId: "sess-abc-1",
      syncToken: "tok-abc-1",
      user: {
        id: "2",
        email: "bharat1@crm.com",
        full_name: "Bharat vyas",
        name: "Bharat vyas",
        role: "EMPLOYEE",
        employee_id: "E001",
        sessionId: "sess-abc-1",
      },
    });

    const { unmount } = render(
      <LanguageProvider>
        <LoginPage />
      </LanguageProvider>
    );

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. E001/i), {
      target: { value: "E001" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), {
      target: { value: "Emp@2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sign In/i }));

    await waitFor(() => {
      expect(mockSyncLogin).toHaveBeenCalledWith(
        expect.objectContaining({
          identifier: "E001",
          deviceId: devId1,
        })
      );
    });
    unmount();

    // Admin Security Gate (/admin) must call syncLogin so syncToken is issued for Track & Unlock
    mockSyncLogin.mockResolvedValueOnce({
      ok: true,
      role: "ADMIN",
      syncToken: "admin-tok-1",
      user: {
        id: "1",
        email: "admin@crm.com",
        full_name: "System Administrator",
        name: "System Administrator",
        role: "ADMIN",
        employee_id: "ADMIN001",
        is_superuser: true,
      },
    });

    sessionStorage.clear();
    render(
      <LanguageProvider>
        <AdminLayout>
          <div>Admin Child</div>
        </AdminLayout>
      </LanguageProvider>
    );

    fireEvent.change(screen.getByPlaceholderText("admin@crm.com"), {
      target: { value: "admin@crm.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), {
      target: { value: "admin123" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Authenticate & Open Admin/i }));

    await waitFor(() => {
      expect(mockSyncLogin).toHaveBeenCalledWith(
        expect.objectContaining({
          identifier: "admin@crm.com",
          deviceName: "Admin Portal",
        })
      );
      expect(mockLogin).toHaveBeenCalledWith(
        expect.objectContaining({
          role: "ADMIN",
        })
      );
    });
  });
});
