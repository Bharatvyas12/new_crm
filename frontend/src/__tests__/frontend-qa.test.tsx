import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { isShiftForToday, getActiveShift, getEmployeeLiveStatus, getCRMStore, ComplaintItem } from "@/lib/store";
import {
  parseCRMDate,
  formatLeavePeriod,
  validateSettingsNumber,
  filterComplaintsList,
} from "@/lib/ui-utils";
import { ToastProvider, useToast } from "@/lib/providers/toast-provider";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ComplaintStatusBadge } from "@/components/ui/complaint-status-badge";
import LeavesPage from "@/app/admin/leaves/page";
import SettingsPage from "@/app/admin/settings/page";
import AdminAttendanceRegisterPage from "@/app/admin/attendance/page";
import ReportsPage from "@/app/admin/reports/page";

vi.mock("@/lib/syncEngine", () => ({
  pullStoreFromCloud: vi.fn(async () => null),
  pushStoreToCloud: vi.fn(async () => true),
  initCloudSync: vi.fn(),
  resetAndResyncFromCloud: vi.fn(async () => true),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

describe("Frontend QA & UX Suite", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("Attendance: live shift guard rejects stale previous-day shifts and shows Absent on Yesterday view", async () => {
    const twoDaysAgoMs = Date.now() - 48 * 3600 * 1000;
    const staleShift = {
      employeeCode: "E001",
      employeeName: "Bharat vyas",
      date: "Oct 10, 2024",
      checkInTime: "09:00 AM",
      checkInTimestamp: twoDaysAgoMs,
      shiftState: "ACTIVE",
    };
    expect(isShiftForToday(staleShift)).toBe(false);

    const todayShift = {
      employeeCode: "E001",
      employeeName: "Bharat vyas",
      date: new Date().toISOString().split("T")[0],
      checkInTime: "09:05 AM",
      checkInTimestamp: Date.now(),
      shiftState: "ACTIVE",
    };
    expect(isShiftForToday(todayShift)).toBe(true);

    render(
      <ToastProvider>
        <AdminAttendanceRegisterPage />
      </ToastProvider>
    );

    const yesterdayBtn = screen.getByRole("button", { name: /yesterday/i });
    fireEvent.click(yesterdayBtn);

    await waitFor(() => {
      const absentBadges = screen.queryAllByRole("status", {
        name: /not checked in or absent/i,
      });
      expect(absentBadges.length).toBeGreaterThan(0);
    });
  });

  it("Complaints: renders accessible status badges with ARIA and trims search queries", () => {
    render(<ComplaintStatusBadge status="RESOLVED" />);
    const badge = screen.getByRole("status", { name: "Resolved complaint" });
    expect(badge).toHaveTextContent("Resolved");

    const sampleComplaints: ComplaintItem[] = [
      {
        id: "c1",
        category: "Equipment & Tools",
        subject: "Broken Ladder",
        description: "Warehouse ladder loose",
        raisedBy: "John Doe",
        employeeCode: "E009",
        department: "Warehouse",
        visibility: "PUBLIC",
        status: "OPEN",
        priority: "HIGH",
        createdAt: "Nov 25, 2026",
        comments: [],
      },
    ];

    const results = filterComplaintsList(sampleComplaints, "ALL", "   john   ");
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("c1");
  });

  it("Leaves: deterministic date parsing, period formatting, and approval flow with confirmation + toast", async () => {
    const parsed = parseCRMDate("Nov 27, 2026 at 10:51 AM");
    expect(parsed).not.toBeNull();
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(10);

    expect(formatLeavePeriod("FULL_DAY")).toBe("Full Day");
    expect(formatLeavePeriod("FIRST_HALF")).toBe("First Half");

    const seedStore = {
      employees: [
        {
          id: "2",
          code: "E001",
          name: "Bharat vyas",
          department: "Operations",
          designation: "Manager",
          casualLeaves: 6,
          sickLeaves: 6,
        },
      ],
      leaves: [
        {
          id: "lv-1795772340000",
          employeeName: "Bharat vyas",
          employeeCode: "E001",
          department: "Operations",
          leaveType: "Casual Leave",
          startDate: "2026-12-05",
          endDate: "2026-12-05",
          period: "FIRST_HALF",
          days: 0.5,
          reason: "Personal work",
          status: "PENDING",
          appliedAt: "Just now",
          balanceRemaining: 10,
          totalEntitlement: 12,
        },
      ],
    };
    localStorage.setItem("wcrm_unified_store_v5", JSON.stringify(seedStore));

    render(
      <ToastProvider>
        <LeavesPage />
      </ToastProvider>
    );

    const approveBtn = await screen.findByRole("button", {
      name: /approve leave for bharat vyas/i,
    });
    fireEvent.click(approveBtn);

    const confirmBtn = await screen.findByRole("button", { name: /^approve leave$/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(screen.getByText(/APPROVED!/i)).toBeInTheDocument();
    });
  });

  it("Settings: numeric validation blocks non-numeric input like '10h' and shows inline alert", async () => {
    const res = validateSettingsNumber("10h", 1, 16, "Daily Required Work Hours");
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/valid number/i);

    render(
      <ToastProvider>
        <SettingsPage />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole("tab", { name: /shift timings & policies/i }));
    const dailyInput = await screen.findByLabelText(/daily required work hours/i);
    fireEvent.change(dailyInput, { target: { value: "10h" } });

    const alertMsg = await screen.findByRole("alert");
    expect(alertMsg).toHaveTextContent(/valid number/i);
  });

  it("ToastProvider & ConfirmDialog: keyboard Escape closes dialog and dismiss button removes toast", async () => {
    const onCancel = vi.fn();

    function DemoToastTrigger() {
      const { showToast } = useToast();
      return (
        <button type="button" onClick={() => showToast("Action saved cleanly")}>
          Trigger Toast
        </button>
      );
    }

    render(
      <ToastProvider>
        <DemoToastTrigger />
        <ConfirmDialog
          open={true}
          title="Confirm Action"
          description="Proceed with test?"
          onConfirm={vi.fn()}
          onCancel={onCancel}
        />
      </ToastProvider>
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Trigger Toast" }));
    expect(screen.getByText("Action saved cleanly")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    await waitFor(() => {
      expect(screen.queryByText("Action saved cleanly")).not.toBeInTheDocument();
    });
  });

  it("Attendance: displays Partial Day (Checked Out) instead of Present (Active Shift) after employee check-out", async () => {
    const todayStr = new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
    localStorage.setItem(
      "wcrm_unified_store_v5",
      JSON.stringify({
        employees: [
          {
            id: "2",
            code: "E001",
            name: "Bharat vyas",
            department: "Operations",
            designation: "Supervisor",
            status: "Active",
          },
        ],
        activeShifts: {
          E001: {
            employeeCode: "E001",
            employeeName: "Bharat vyas",
            department: "Operations",
            shiftState: "COMPLETED",
            checkInTime: "12:26 PM",
            checkInTimestamp: Date.now() - 3600_000,
            checkOutTime: "01:19 PM",
            checkOutTimestamp: Date.now() - 60_000,
            totalBreakSeconds: 0,
            date: todayStr,
            distanceM: 28,
          },
        },
        attendance: [
          {
            id: "att-1",
            employeeCode: "E001",
            employeeName: "Bharat vyas",
            department: "Operations",
            date: todayStr,
            checkIn: "12:26 PM",
            checkOut: "01:19 PM",
            workedHours: 0.9,
            overtimeHours: 0,
            classification: "PARTIAL_DAY",
            status: "Present",
            distanceM: 28,
          },
        ],
      })
    );

    render(
      <ToastProvider>
        <AdminAttendanceRegisterPage />
      </ToastProvider>
    );

    expect(
      await screen.findByRole("status", { name: /partial day checked out/i })
    ).toBeInTheDocument();
    expect(screen.queryByText(/present \(active shift\)/i)).not.toBeInTheDocument();

    // Admin clicks Reopen -> ConfirmDialog -> shift resumes ACTIVE cleanly
    const reopenBtn = screen.getByRole("button", { name: /reopen shift for bharat vyas/i });
    fireEvent.click(reopenBtn);

    const confirmBtn = await screen.findByRole("button", { name: /^reopen shift$/i });
    fireEvent.click(confirmBtn);

    expect(
      await screen.findByRole("status", { name: /present active shift/i })
    ).toBeInTheDocument();
    const updatedStore = JSON.parse(localStorage.getItem("wcrm_unified_store_v5") || "{}");
    expect(updatedStore.activeShifts.E001.shiftState).toBe("ACTIVE");
    expect(updatedStore.activeShifts.E001.checkOutTime).toBeUndefined();
    expect(updatedStore.activeShifts.E001.reopenedTimestamp).toBeGreaterThan(0);
  });

  it("Shift rollover: yesterday COMPLETED shift (<24h ago) never blocks today Check-In", () => {
    const now = new Date();
    const yesterdayEnd = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 1,
      23,
      58,
      0
    );
    const yesterdayStr = yesterdayEnd.toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
    const yesterdayCompletedShift = {
      employeeCode: "E001",
      employeeName: "Bharat vyas",
      department: "Operations",
      date: yesterdayStr,
      checkInTime: "12:26 PM",
      checkInTimestamp: yesterdayEnd.getTime() - 53 * 60 * 1000,
      checkOutTime: "01:19 PM",
      checkOutTimestamp: yesterdayEnd.getTime(),
      totalBreakSeconds: 0,
      shiftState: "COMPLETED" as const,
      distanceM: 0,
    };

    // Must return false for yesterday's COMPLETED shift even though < 24h elapsed
    expect(isShiftForToday(yesterdayCompletedShift)).toBe(false);

    localStorage.setItem(
      "wcrm_unified_store_v5",
      JSON.stringify({
        activeShifts: { E001: yesterdayCompletedShift },
        attendance: [
          {
            id: "att-yest",
            employeeCode: "E001",
            employeeName: "Bharat vyas",
            department: "Operations",
            date: yesterdayStr,
            checkIn: "12:26 PM",
            checkOut: "01:19 PM",
            workedHours: 0.9,
            overtimeHours: 0,
            classification: "PARTIAL_DAY",
            status: "Present",
            distanceM: 0,
          },
        ],
      })
    );

    expect(getActiveShift("E001", "Bharat vyas")).toBeNull();
    const live = getEmployeeLiveStatus(getCRMStore(), "E001", "Bharat vyas");
    expect(live.shiftState).toBe("NOT_STARTED");
    expect(live.shift).toBeNull();
  });

  it("Reports: uses 0 instead of fake 20000 fallback when employee baseSalary is 0", () => {
    const todayStr = new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
    localStorage.setItem(
      "wcrm_unified_store_v5",
      JSON.stringify({
        employees: [
          {
            id: "1",
            code: "E001",
            name: "Bharat vyas",
            department: "Operations",
            status: "Active",
            baseSalary: 0,
          },
        ],
        attendance: Array.from({ length: 10 }, (_, idx) => ({
          id: `att-${idx}`,
          employeeCode: "E001",
          employeeName: "Bharat vyas",
          department: "Operations",
          date: todayStr,
          checkIn: "09:00 AM",
          checkOut: "07:00 PM",
          workedHours: 10,
          overtimeHours: 0,
          classification: "FULL_DAY",
          status: "Present",
          distanceM: 0,
        })),
      })
    );

    render(<ReportsPage />);
    expect(screen.queryByText(/7,690/)).toBeNull();
    expect(screen.queryByText(/20,000/)).toBeNull();
    expect(screen.getAllByText(/₹0/).length).toBeGreaterThan(0);
  });
});
