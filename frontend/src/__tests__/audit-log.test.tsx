import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import AuditLogPage from "@/app/admin/audit/page";
import { ToastProvider } from "@/lib/providers/toast-provider";
import { LanguageProvider } from "@/lib/i18n";
import { filterAuditLogs } from "@/lib/ui-utils";

vi.mock("@/lib/syncEngine", () => ({
  pullStoreFromCloud: vi.fn(async () => null),
  pushStoreToCloud: vi.fn(async () => true),
  initCloudSync: vi.fn(),
  resetAndResyncFromCloud: vi.fn(async () => true),
}));

describe("Audit Log Page & Helpers", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }))
    );
  });

  it("renders real store audit logs without hardcoded Demo Employee data and opens diff modal", async () => {
    const seedStore = {
      auditLogs: [
        {
          id: "aud-1795772340000-abc",
          actor: "Admin",
          category: "EMPLOYEE",
          action: "CREATE_EMPLOYEE",
          entity: "Employee E099",
          ip: "103.20.1.5",
          details: "Provisioned employee Ravi in Operations.",
          before: null,
          after: { name: "Ravi", initialPassword: "***REDACTED***" },
          prevHash: "GENESIS",
          entryHash: "a1b2c3d4e5f6",
          timestamp: "Dec 01, 2026, 03:30 PM",
          createdAt: "2026-12-01T10:00:00Z",
        },
        {
          id: "aud-1795772300000-xyz",
          actor: "Bharat vyas",
          category: "ORDER",
          action: "ATOMIC_CLAIM",
          entity: "Order ORD-501",
          ip: "103.20.1.8",
          details: "Order ORD-501 claimed by Bharat vyas.",
          before: { status: "Broadcasted" },
          after: { status: "Claimed" },
          prevHash: "000",
          entryHash: "fff",
          timestamp: "Dec 01, 2026, 03:20 PM",
          createdAt: "2026-12-01T09:50:00Z",
        },
      ],
    };
    localStorage.setItem("wcrm_unified_store_v5", JSON.stringify(seedStore));

    render(
      <LanguageProvider>
        <ToastProvider>
          <AuditLogPage />
        </ToastProvider>
      </LanguageProvider>
    );

    // Ensure hardcoded dummy data is completely gone
    expect(screen.queryByText(/Demo Employee \(EMP001\)/i)).not.toBeInTheDocument();

    // Real entries render
    expect(await screen.findByText("CREATE_EMPLOYEE")).toBeInTheDocument();
    expect(screen.getByText("ATOMIC_CLAIM")).toBeInTheDocument();

    // Filter by category EMPLOYEE
    const categorySelect = screen.getByLabelText(/category/i);
    fireEvent.change(categorySelect, { target: { value: "EMPLOYEE" } });

    await waitFor(() => {
      expect(screen.getByText("CREATE_EMPLOYEE")).toBeInTheDocument();
      expect(screen.queryByText("ATOMIC_CLAIM")).not.toBeInTheDocument();
    });

    // Open Before/After Diff Modal
    const viewDiffBtn = screen.getByRole("button", {
      name: /inspect json diff for create_employee/i,
    });
    fireEvent.click(viewDiffBtn);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/\*\*\*REDACTED\*\*\*/)).toBeInTheDocument();
    expect(screen.getByText(/a1b2c3d4e5f6/)).toBeInTheDocument();
  });

  it("filterAuditLogs trims search query and filters by date range", () => {
    const sample = [
      {
        id: "aud-1",
        actor: "Admin",
        category: "SETTINGS",
        action: "UPDATE_RULE",
        entity: "BusinessSetting geofence",
        ip: "127.0.0.1",
        details: "Changed geofence radius",
        timestamp: "Dec 01, 2026",
        createdAt: "2026-12-01T10:00:00Z",
      },
      {
        id: "aud-2",
        actor: "Staff",
        category: "ORDER",
        action: "CREATE_ORDER",
        entity: "Order ORD-10",
        ip: "127.0.0.2",
        details: "Created order",
        timestamp: "Nov 15, 2026",
        createdAt: "2026-11-15T10:00:00Z",
      },
    ];

    const filtered = filterAuditLogs(sample, "ALL", "  geofence  ", "2026-12-01", "2026-12-02");
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe("aud-1");
  });
});
