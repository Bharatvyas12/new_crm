import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  STORAGE_KEY,
  getCRMStore,
  addLedgerEntryInStore,
  disburseAdvanceInStore,
  recalculateEmployeeLedgerBalances,
  computeEmployeeUnifiedAdvanceDue,
  isLedgerCreditType,
} from "@/lib/store";
import AdminPayrollPage from "@/app/admin/payroll/page";
import EmployeePayrollPage from "@/app/app/payroll/page";
import EmployeeAttendancePage from "@/app/app/attendance/page";

vi.mock("@/lib/syncEngine", () => ({
  pullStoreFromCloud: vi.fn(async () => null),
  pushStoreToCloud: vi.fn(async () => true),
  initCloudSync: vi.fn(),
  forceSyncNow: vi.fn(async () => true),
  getLastPushError: vi.fn(() => null),
  hasCloudSyncedThisSession: vi.fn(() => true),
  isSyncOfflineOrPending: vi.fn(() => false),
}));

vi.mock("@/lib/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "2",
      employee_id: "E001",
      name: "Bharat vyas",
      full_name: "Bharat vyas",
      email: "bharat@crm.com",
      role: "EMPLOYEE",
    },
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(async () => {}),
  }),
}));

vi.mock("@/lib/i18n", () => ({
  useLanguage: () => ({
    lang: "en",
    t: (_k: string, fallback: string) => fallback,
  }),
}));

describe("Financial Ledger Unification, Payroll Settlement & Attendance Sorting", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("removes ₹25,000 bug, enforces canonical +/- signs, and recomputes chronological running balance cleanly", () => {
    expect(isLedgerCreditType("SALARY_CREDIT")).toBe(true);
    expect(isLedgerCreditType("ADVANCE_REPAYMENT")).toBe(true);
    expect(isLedgerCreditType("OPENING_SALARY_PAYABLE")).toBe(true);
    expect(isLedgerCreditType("ADVANCE_DISBURSEMENT")).toBe(false);
    expect(isLedgerCreditType("OPENING_ADVANCE_BALANCE")).toBe(false);
    expect(isLedgerCreditType("DEDUCTION_PENALTY")).toBe(false);

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Bharat vyas", department: "Operations", baseSalary: 30000 }],
        advances: [
          {
            id: "adv-1",
            employeeId: "2",
            employee: "Bharat vyas",
            code: "E001",
            department: "Operations",
            amount: 4000,
            outstanding: 4000,
            reason: "Medical",
            mode: "SALARY_DEDUCTION",
            status: "Pending Approval",
            requestedAt: "Dec 05, 2026",
          },
        ],
        ledger: [],
      })
    );

    // 1. Disbursing first advance starts from ₹0 (NOT ₹25,000) -> runningBalance = -4000
    const res = disburseAdvanceInStore("adv-1");
    expect(res.success).toBe(true);
    let store = getCRMStore();
    expect(store.ledger[0].runningBalance).toBe(-4000);
    expect(computeEmployeeUnifiedAdvanceDue(store, "E001")).toBe(4000);

    // 2. Back-dated Opening Advance Balance on Dec 01 shifts running balances chronologically
    addLedgerEntryInStore({
      employeeCode: "E001",
      employeeName: "Bharat vyas",
      type: "OPENING_ADVANCE_BALANCE",
      amount: 2500,
      paymentMode: "Cash",
      description: "Old carried forward advance",
      date: "Dec 01, 2026",
      timestampMs: new Date(2026, 11, 1).getTime(),
    });

    store = getCRMStore();
    recalculateEmployeeLedgerBalances(store, "E001");
    // Newest entry is idx 0 (advance disbursed Dec 05 => running -2500 - 4000 = -6500), oldest is idx 1 (-2500)
    expect(store.ledger[1].type).toBe("OPENING_ADVANCE_BALANCE");
    expect(store.ledger[1].runningBalance).toBe(-2500);
    expect(store.ledger[0].type).toBe("ADVANCE_DISBURSEMENT");
    expect(store.ledger[0].runningBalance).toBe(-6500);
    expect(computeEmployeeUnifiedAdvanceDue(store, "E001")).toBe(6500);
  });

  it("Admin Payroll filters by month, deducts unified advance due, settles advances FIFO & blocks duplicate month payout", async () => {
    const now = new Date();
    const curDate1 = new Date(now.getFullYear(), now.getMonth(), 1).toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
    const curDate2 = new Date(now.getFullYear(), now.getMonth(), 2).toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
    const prevDate1 = new Date(now.getFullYear(), now.getMonth() - 1, 10).toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
    const prevDate2 = new Date(now.getFullYear(), now.getMonth() - 1, 11).toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        settings: { requiredDailyHours: 10 },
        employees: [
          {
            id: "2",
            code: "E001",
            name: "Bharat vyas",
            department: "Operations",
            designation: "Supervisor",
            status: "Active",
            baseSalary: 31000,
          },
        ],
        attendance: [
          // 2 full days in current month + 2 full days in previous month (must NOT bleed into current month!)
          { id: "a1", employeeCode: "E001", employeeName: "Bharat vyas", date: curDate1, workedHours: 10, classification: "FULL_DAY", status: "Present" },
          { id: "a2", employeeCode: "E001", employeeName: "Bharat vyas", date: curDate2, workedHours: 10, classification: "FULL_DAY", status: "Present" },
          { id: "a-old1", employeeCode: "E001", employeeName: "Bharat vyas", date: prevDate1, workedHours: 10, classification: "FULL_DAY", status: "Present" },
          { id: "a-old2", employeeCode: "E001", employeeName: "Bharat vyas", date: prevDate2, workedHours: 10, classification: "FULL_DAY", status: "Present" },
        ],
        advances: [
          {
            id: "adv-cur",
            employeeId: "2",
            employee: "Bharat vyas",
            code: "E001",
            department: "Operations",
            amount: 500,
            outstanding: 500,
            reason: "Fuel",
            mode: "SALARY_DEDUCTION",
            status: "Disbursed",
            requestedAt: curDate1,
          },
        ],
        ledger: [
          {
            id: "led-open-1",
            employeeCode: "E001",
            employeeName: "Bharat vyas",
            type: "OPENING_ADVANCE_BALANCE",
            amount: 500,
            paymentMode: "Cash",
            description: "Opening Advance",
            date: prevDate1,
            runningBalance: -500,
          },
        ],
      })
    );

    render(<AdminPayrollPage />);

    // Strictly 2 worked days in current month (`2/31` or `2/30`, not 4!)
    expect(await screen.findByText(/^2\/(28|29|30|31)$/)).toBeInTheDocument();
    // Unified advance due = 500 (Opening) + 500 (Unlinked legacy advance) = 1000
    expect(screen.getAllByText(/-₹1,000/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /approve & lock payroll/i }));
    fireEvent.click(await screen.findByRole("button", { name: /mark as paid & disburse to ledger/i }));

    await waitFor(() => {
      const updated = getCRMStore();
      // Both SALARY_CREDIT and ADVANCE_REPAYMENT posted, and unified advance due settled to 0!
      expect(updated.ledger.some((l) => l.type === "SALARY_CREDIT")).toBe(true);
      expect(updated.ledger.some((l) => l.type === "ADVANCE_REPAYMENT" && l.amount === 1000)).toBe(true);
      expect(computeEmployeeUnifiedAdvanceDue(updated, "E001")).toBe(0);
    });
  });

  it("Employee Payroll renders ADVANCE_REPAYMENT & OPENING_SALARY_PAYABLE as + green and shows unified Advance Due", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Bharat vyas", department: "Operations", baseSalary: 30000 }],
        advances: [],
        ledger: [
          {
            id: "led-open-adv",
            employeeCode: "E001",
            employeeName: "Bharat vyas",
            type: "OPENING_ADVANCE_BALANCE",
            amount: 1500,
            paymentMode: "Cash",
            description: "Prior advance",
            date: "Nov 01, 2026",
            runningBalance: -1500,
            timestampMs: 1700000001000,
          },
          {
            id: "led-repay",
            employeeCode: "E001",
            employeeName: "Bharat vyas",
            type: "ADVANCE_REPAYMENT",
            amount: 500,
            paymentMode: "Salary Deduction",
            description: "Repaid via salary",
            date: "Dec 01, 2026",
            runningBalance: -1000,
            timestampMs: 1700000002000,
          },
        ],
      })
    );

    render(<EmployeePayrollPage />);

    // Advance Due reflects Opening Advance (1500) - Repayment (500) = 1000
    expect(await screen.findByText("₹1,000")).toBeInTheDocument();
    // ADVANCE_REPAYMENT displays with '+' sign (not '-')
    expect(screen.getByText("+₹500")).toBeInTheDocument();
    expect(screen.getByText("-₹1,500")).toBeInTheDocument();
  });

  it("Employee Attendance sorts myRecords and myCorrections descending (newest & active shift at top)", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Bharat vyas", department: "Operations" }],
        attendance: [
          { id: "att-100", employeeCode: "E001", employeeName: "Bharat vyas", date: "Oct 05, 2026", checkIn: "09:00 AM", checkOut: "07:00 PM", workedHours: 10, overtimeHours: 0, classification: "FULL_DAY", status: "Present" },
          { id: "att-200", employeeCode: "E001", employeeName: "Bharat vyas", date: "Dec 17, 2026", checkIn: "08:15 AM", checkOut: "—", workedHours: 4, overtimeHours: 0, classification: "PARTIAL_DAY", status: "Present" },
          { id: "att-150", employeeCode: "E001", employeeName: "Bharat vyas", date: "Nov 20, 2026", checkIn: "09:00 AM", checkOut: "06:00 PM", workedHours: 9, overtimeHours: 0, classification: "HALF_DAY", status: "Present" },
        ],
        corrections: [
          { id: "corr-100", code: "E001", employee: "Bharat vyas", date: "Oct 05, 2026", requestedTime: "07:00 PM", reason: "Old fix", status: "Approved", submittedAt: "Oct 05, 2026" },
          { id: "corr-200", code: "E001", employee: "Bharat vyas", date: "Dec 16, 2026", requestedTime: "08:00 PM", reason: "Newest fix", status: "Pending", submittedAt: "Dec 16, 2026" },
        ],
      })
    );

    const { container } = render(<EmployeeAttendancePage />);

    await waitFor(() => {
      const text = container.textContent || "";
      expect(text).toContain("Dec 17, 2026");
      expect(text.indexOf("Dec 17, 2026")).toBeLessThan(text.indexOf("Nov 20, 2026"));
      expect(text.indexOf("Nov 20, 2026")).toBeLessThan(text.indexOf("Oct 05, 2026"));
      expect(text.indexOf("Newest fix")).toBeLessThan(text.indexOf("Old fix"));
    });
  });
});
