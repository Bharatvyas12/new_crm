import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  isValidShopQrToken,
  isTaskAssignedToEmployee,
  isOrderAssignedToEmployee,
  cancelLeaveInStore,
  submitTaskEvidenceInStore,
  TaskItem,
  OrderItem,
} from "@/lib/store";
import EmployeeComplaintsPage from "@/app/app/complaints/page";
import EmployeeHomePage from "@/app/app/page";
import EmployeeTasksPage from "@/app/app/tasks/page";
import { NotificationCenter } from "@/components/NotificationCenter";

const mockChangePassword = vi.fn();

vi.mock("@/lib/syncEngine", () => ({
  pullStoreFromCloud: vi.fn(async () => null),
  pushStoreToCloud: vi.fn(async () => true),
  initCloudSync: vi.fn(),
  forceSyncNow: vi.fn(async () => {}),
  resetAndResyncFromCloud: vi.fn(async () => true),
  changePasswordViaSync: (...args: unknown[]) => mockChangePassword(...args),
  hasCloudSyncedThisSession: vi.fn(() => true),
  isSyncOfflineOrPending: vi.fn(() => false),
}));

vi.mock("@/lib/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "2",
      employee_id: "E001",
      name: "Raj",
      full_name: "Raj",
      email: "raj@crm.com",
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
    setLang: vi.fn(),
    t: (k: string) => k,
  }),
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

describe("Employee Panel Security, Logic & UX Suite", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("validates rotating Shop QR tokens and rejects legacy/short bypass tokens", () => {
    expect(isValidShopQrToken("WCRM-SHOP-AB12-CD34")).toBe(true);
    expect(
      isValidShopQrToken(
        JSON.stringify({ type: "WCRM_ATTENDANCE_SHOP_QR", nonce: "WCRM-SHOP-9911-XY88" })
      )
    ).toBe(true);

    expect(isValidShopQrToken("1234")).toBe(false);
    expect(isValidShopQrToken("SHOP-CTR-9921")).toBe(false);
    expect(isValidShopQrToken("test")).toBe(false);
    expect(isValidShopQrToken("")).toBe(false);
  });

  it("prevents substring IDOR leaks across Tasks and Orders while allowing exact code & ALL", () => {
    const baseTask: Omit<TaskItem, "id" | "assignee" | "assigneeCode"> = {
      title: "Count Stock",
      description: "Bay 1",
      due: "Today",
      priority: "Normal",
      status: "Assigned",
      created: "Dec 03, 2026",
    };

    const forRaju: TaskItem = { ...baseTask, id: "t1", assignee: "Raju", assigneeCode: "E002" };
    const forSuraj: TaskItem = { ...baseTask, id: "t2", assignee: "Suraj" };
    const forAll: TaskItem = { ...baseTask, id: "t3", assignee: "All Employees" };
    const forRaj: TaskItem = { ...baseTask, id: "t4", assignee: "Raj", assigneeCode: "E001" };

    expect(isTaskAssignedToEmployee(forRaju, "E001", "Raj")).toBe(false);
    expect(isTaskAssignedToEmployee(forSuraj, "E001", "Raj")).toBe(false);
    expect(isTaskAssignedToEmployee(forAll, "E001", "Raj")).toBe(true);
    expect(isTaskAssignedToEmployee(forRaj, "E001", "Raj")).toBe(true);

    const baseOrder: Omit<OrderItem, "id" | "claimedBy" | "assignedToCode" | "assignedToName"> = {
      orderCode: "ORD-101",
      customerName: "Gupta Hardware",
      phone: "9999999999",
      address: "Main Road",
      itemsCount: 2,
      status: "Claimed",
      created: "Dec 03, 2026",
    };

    expect(
      isOrderAssignedToEmployee({ ...baseOrder, id: "o1", claimedBy: "Raju" }, "E001", "Raj")
    ).toBe(false);
    expect(
      isOrderAssignedToEmployee(
        { ...baseOrder, id: "o2", assignedToName: "Suraj" },
        "E001",
        "Raj"
      )
    ).toBe(false);
    expect(
      isOrderAssignedToEmployee(
        { ...baseOrder, id: "o3", assignedToCode: "E001", assignedToName: "Raj" },
        "E001",
        "Raj"
      )
    ).toBe(true);
  });

  it("allows employee to cancel own PENDING leave only and rejects approved or other-staff leaves", () => {
    const seedStore = {
      leaves: [
        {
          id: "lv-own-pending",
          employeeName: "Raj",
          employeeCode: "E001",
          department: "Operations",
          leaveType: "Casual Leave",
          startDate: "2026-12-10",
          endDate: "2026-12-10",
          period: "FULL_DAY",
          days: 1,
          reason: "Family",
          status: "PENDING",
          appliedAt: "Now",
          balanceRemaining: 12,
          totalEntitlement: 12,
        },
        {
          id: "lv-own-approved",
          employeeName: "Raj",
          employeeCode: "E001",
          department: "Operations",
          leaveType: "Sick Leave",
          startDate: "2026-12-11",
          endDate: "2026-12-11",
          period: "FULL_DAY",
          days: 1,
          reason: "Medical",
          status: "APPROVED",
          appliedAt: "Now",
          balanceRemaining: 8,
          totalEntitlement: 8,
        },
        {
          id: "lv-other-pending",
          employeeName: "Raju",
          employeeCode: "E002",
          department: "Operations",
          leaveType: "Casual Leave",
          startDate: "2026-12-12",
          endDate: "2026-12-12",
          period: "FULL_DAY",
          days: 1,
          reason: "Travel",
          status: "PENDING",
          appliedAt: "Now",
          balanceRemaining: 12,
          totalEntitlement: 12,
        },
      ],
    };
    localStorage.setItem("wcrm_unified_store_v5", JSON.stringify(seedStore));

    expect(cancelLeaveInStore("lv-own-approved", "E001")).toBe(false);
    expect(cancelLeaveInStore("lv-other-pending", "E001")).toBe(false);
    expect(cancelLeaveInStore("lv-own-pending", "E001")).toBe(true);

    const updated = JSON.parse(localStorage.getItem("wcrm_unified_store_v5") || "{}");
    expect(updated.leaves.find((l: { id: string }) => l.id === "lv-own-pending").status).toBe(
      "CANCELLED"
    );
  });

  it("isolates private complaints and strips internal admin comments in Complaints page", async () => {
    const seedStore = {
      employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
      complaints: [
        {
          id: "c-other-private",
          category: "Salary & Payroll",
          priority: "HIGH",
          visibility: "EMPLOYEE_PRIVATE",
          status: "OPEN",
          subject: "Other Staff Secret Salary Issue",
          description: "Private text",
          raisedBy: "Raju",
          employeeCode: "E002",
          department: "Sales",
          createdAt: "Dec 03, 2026",
          comments: [],
        },
        {
          id: "c-admin-only",
          category: "Workplace Safety",
          priority: "URGENT",
          visibility: "ADMIN_ONLY",
          status: "OPEN",
          subject: "Internal HR Warning for Raj",
          description: "Confidential warning",
          raisedBy: "Admin",
          employeeCode: "E001",
          department: "Operations",
          createdAt: "Dec 03, 2026",
          comments: [],
        },
        {
          id: "c-own-visible",
          category: "Equipment & Tools",
          priority: "MEDIUM",
          visibility: "EMPLOYEE_PRIVATE",
          status: "OPEN",
          subject: "Tape Dispenser Broken",
          description: "Needs replacement",
          raisedBy: "Raj",
          employeeCode: "E001",
          department: "Operations",
          createdAt: "Dec 03, 2026",
          comments: [
            { author: "Admin", role: "ADMIN", text: "Internal secret HR note", time: "10:00 AM", isInternal: true },
            { author: "Admin", role: "ADMIN", text: "New dispenser ordered", time: "10:05 AM", isInternal: false },
          ],
        },
      ],
    };
    localStorage.setItem("wcrm_unified_store_v5", JSON.stringify(seedStore));

    render(<EmployeeComplaintsPage />);

    await waitFor(() => {
      expect(screen.getByText("Tape Dispenser Broken")).toBeInTheDocument();
    });
    expect(screen.getByText("New dispenser ordered")).toBeInTheDocument();
    expect(screen.queryByText("Internal secret HR note")).not.toBeInTheDocument();
    expect(screen.queryByText("Other Staff Secret Salary Issue")).not.toBeInTheDocument();
    expect(screen.queryByText("Internal HR Warning for Raj")).not.toBeInTheDocument();
  });

  it("removes Check-In bypass buttons and handles Change Password errors honestly on Home page", async () => {
    localStorage.setItem(
      "wcrm_unified_store_v5",
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations", designation: "Staff" }],
        activeShifts: {},
        tasks: [],
        orders: [],
      })
    );

    render(<EmployeeHomePage />);

    const checkInBtn = await screen.findByRole("button", { name: /check in now/i });
    fireEvent.click(checkInBtn);

    await waitFor(() => {
      expect(screen.getByPlaceholderText("WCRM-SHOP-...")).toBeInTheDocument();
    });

    // Ensure bypass buttons are completely gone
    expect(screen.queryByText(/inside the shop/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/auto-fill/i)).not.toBeInTheDocument();

    // Open Profile & test honest Change Password error feedback
    const closeBtn = screen.getByRole("button", { name: /^cancel$/i });
    fireEvent.click(closeBtn);

    const profileBtn = screen.getByRole("button", { name: /open profile/i });
    fireEvent.click(profileBtn);

    const changeBtn = await screen.findByRole("button", { name: /change password/i });
    fireEvent.click(changeBtn);

    mockChangePassword.mockResolvedValueOnce({
      ok: false,
      error: "Current password is incorrect.",
    });

    fireEvent.change(screen.getByPlaceholderText(/current password/i), {
      target: { value: "WrongOld1" },
    });
    fireEvent.change(screen.getByPlaceholderText(/new password \(min 6 chars\)/i), {
      target: { value: "StrongPass9" },
    });
    fireEvent.change(screen.getByPlaceholderText(/confirm new password/i), {
      target: { value: "StrongPass9" },
    });

    fireEvent.click(screen.getByRole("button", { name: /update password/i }));

    await waitFor(() => {
      expect(screen.getByText(/current password is incorrect/i)).toBeInTheDocument();
    });
  });

  it("caps multi-image task evidence at 5 photos and syncs backward-compatible evidenceFile", () => {
    localStorage.setItem(
      "wcrm_unified_store_v5",
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
        tasks: [
          {
            id: "task-multi-1",
            title: "Restock Bay 2",
            description: "Count TMT bars",
            assignee: "Raj",
            assigneeCode: "E001",
            due: "Today",
            priority: "High",
            status: "In Progress",
            created: "Dec 03, 2026",
          },
        ],
      })
    );

    const sevenImages = Array.from({ length: 7 }, (_, i) => `data:image/jpeg;base64,img_${i + 1}`);
    const saved = submitTaskEvidenceInStore("task-multi-1", "Verified 5 bays", sevenImages);
    expect(saved).toBe(true);

    const updated = JSON.parse(localStorage.getItem("wcrm_unified_store_v5") || "{}");
    const updatedTask = updated.tasks.find((t: TaskItem) => t.id === "task-multi-1");
    expect(updatedTask.status).toBe("Submitted");
    expect(updatedTask.evidenceFiles).toHaveLength(5);
    expect(updatedTask.evidenceFile).toBe("data:image/jpeg;base64,img_1");
    expect(updatedTask.evidenceFiles[4]).toBe("data:image/jpeg;base64,img_5");
  });

  it("renders separate Camera & multi-select Gallery proof inputs and Admin revision banner on Tasks page", async () => {
    localStorage.setItem(
      "wcrm_unified_store_v5",
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
        tasks: [
          {
            id: "task-rev-1",
            title: "Inspect Cement Stock",
            description: "Upload clear stack photos",
            evidenceNote: "[REJECTED: Photo was blurry]",
            assignee: "Raj",
            assigneeCode: "E001",
            due: "Today",
            priority: "Urgent",
            status: "In Progress",
            created: "Dec 03, 2026",
          },
        ],
      })
    );

    const { container } = render(<EmployeeTasksPage />);

    expect(await screen.findByText("Inspect Cement Stock")).toBeInTheDocument();
    expect(screen.getByText(/revision requested by admin/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^pending \(1\)$/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /submit task proof/i }));

    await waitFor(() => {
      expect(screen.getByText(/camera photo/i)).toBeInTheDocument();
      expect(screen.getByText(/gallery \(multiple\)/i)).toBeInTheDocument();
    });

    const cameraInput = container.querySelector('input[type="file"][capture="environment"]');
    const galleryInput = container.querySelector('input[type="file"][multiple]:not([capture])');
    expect(cameraInput).toBeInTheDocument();
    expect(galleryInput).toBeInTheDocument();
  });

  it("surfaces OPEN Complaints and Inactive Staff alerts in Admin NotificationCenter", async () => {
    const todayDate = new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
    const staleTimestamp = Date.now() - 3 * 60 * 60 * 1000;

    localStorage.setItem(
      "wcrm_unified_store_v5",
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
        activeShifts: {
          E001: {
            employeeCode: "E001",
            employeeName: "Raj",
            department: "Operations",
            date: todayDate,
            shiftState: "ACTIVE",
            checkInTime: "09:00 AM",
            checkInTimestamp: staleTimestamp,
            lastActivityTimestamp: staleTimestamp,
            breakSeconds: 0,
          },
        },
        complaints: [
          {
            id: "comp-1",
            category: "Equipment & Tools",
            priority: "HIGH",
            visibility: "EMPLOYEE_PRIVATE",
            status: "OPEN",
            subject: "Forklift Battery Fault",
            description: "Not charging",
            raisedBy: "Raj",
            employeeCode: "E001",
            department: "Operations",
            createdAt: "Dec 03, 2026",
            comments: [],
          },
        ],
        orders: [],
        tasks: [],
        leaves: [],
        advances: [],
        corrections: [],
      })
    );

    render(<NotificationCenter isEmployee={false} />);

    const bellBtn = await screen.findByRole("button", { name: /notifications & live reminders/i });
    fireEvent.click(bellBtn);

    await waitFor(() => {
      expect(screen.getByText(/1 open complaint\(s\)/i)).toBeInTheDocument();
      expect(screen.getByText(/1 staff idle 2h\+ on duty/i)).toBeInTheDocument();
    });
  });

  it("requires confirmation popup before Check Out completes employee shift", async () => {
    const todayStr = new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
    localStorage.setItem(
      "wcrm_unified_store_v5",
      JSON.stringify({
        employees: [{ id: "2", code: "E001", name: "Raj", department: "Operations" }],
        activeShifts: {
          E001: {
            employeeCode: "E001",
            employeeName: "Raj",
            department: "Operations",
            shiftState: "ACTIVE",
            checkInTime: "09:00 AM",
            checkInTimestamp: Date.now() - 1800_000,
            totalBreakSeconds: 0,
            date: todayStr,
            distanceM: 0,
            verifiedViaQR: true,
          },
        },
        tasks: [],
        orders: [],
      })
    );

    render(<EmployeeHomePage />);

    const checkOutBtn = await screen.findByRole("button", { name: /^check out$/i });
    fireEvent.click(checkOutBtn);

    // Must prompt before completing checkout
    expect(await screen.findByText(/confirm shift check out/i)).toBeInTheDocument();

    // Cancelling keeps shift ACTIVE
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    const afterCancel = JSON.parse(localStorage.getItem("wcrm_unified_store_v5") || "{}");
    expect(afterCancel.activeShifts.E001.shiftState).toBe("ACTIVE");

    // Confirming completes checkout
    fireEvent.click(screen.getByRole("button", { name: /^check out$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /yes, check out/i }));

    await waitFor(() => {
      const afterConfirm = JSON.parse(localStorage.getItem("wcrm_unified_store_v5") || "{}");
      expect(afterConfirm.activeShifts.E001.shiftState).toBe("COMPLETED");
    });
  });
});
