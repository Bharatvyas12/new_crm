"use client";

import React, { useState, useEffect, useMemo } from "react";
import {
  CheckCircle2,
  XCircle,
  Clock,
  Calendar,
  Search,
  Plus,
  X,
  Check,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import {
  getCRMStore,
  saveCRMStore,
  updateLeaveStatusInStore,
  subscribeToCRMStore,
  LeaveRequest,
  EmployeeItem,
} from "@/lib/store";
import { pullStoreFromCloud, pushStoreToCloud } from "@/lib/syncEngine";
import { useToast } from "@/lib/providers/toast-provider";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  UI_STRINGS,
  formatLeavePeriod,
  filterAndSortLeaves,
  useDebounce,
} from "@/lib/ui-utils";

const PAGE_SIZE = 15;

export default function LeavesPage() {
  const { showToast } = useToast();
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [deptFilter, setDeptFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedQuery = useDebounce(searchQuery, 250);
  const [page, setPage] = useState(1);

  const [showApplyModal, setShowApplyModal] = useState(false);
  const [selectedLeave, setSelectedLeave] = useState<LeaveRequest | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [processingLeaveId, setProcessingLeaveId] = useState<string | null>(null);
  const [pendingDecision, setPendingDecision] = useState<{
    leave: LeaveRequest;
    action: "APPROVED" | "REJECTED";
  } | null>(null);

  const [newLeave, setNewLeave] = useState({
    employeeName: "Bharat vyas",
    employeeCode: "E001",
    department: "Operations",
    leaveType: "Casual Leave" as LeaveRequest["leaveType"],
    startDate: "",
    endDate: "",
    period: "FULL_DAY" as LeaveRequest["period"],
    days: "1",
    reason: "",
  });

  const loadData = () => {
    const store = getCRMStore();
    setLeaves(store.leaves || []);
    const staff = (store.employees || []).filter(
      (e) => e && e.code && !e.code.includes("ADMIN") && e.department !== "Management"
    );
    setEmployees(staff);
  };

  const syncLeavesFromCloud = async () => {
    setIsSyncing(true);
    try {
      const data = await pullStoreFromCloud(true, true);
      if (data && Array.isArray(data.leaves)) {
        setLeaves(data.leaves);
      } else {
        loadData();
      }
      showToast("✓ Live leaves synced from cloud", { duration: 4000 });
    } catch {
      loadData();
      showToast("⚠️ Could not refresh leaves from cloud.", { type: "error" });
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    let active = true;
    const unsub = subscribeToCRMStore(loadData);

    Promise.resolve().then(() => {
      if (active) {
        loadData();
        setIsSyncing(true);
      }
    });

    // Rely on global CloudSyncInitializer instead of duplicate per-page polling intervals
    pullStoreFromCloud(true)
      .then((data) => {
        if (active && data && Array.isArray(data.leaves)) {
          setLeaves(data.leaves);
        }
      })
      .finally(() => {
        if (active) setIsSyncing(false);
      });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  const executeLeaveDecision = async () => {
    if (!pendingDecision) return;
    const { leave, action } = pendingDecision;
    const previousLeaves = [...leaves];
    const previousSelected = selectedLeave ? { ...selectedLeave } : null;

    setProcessingLeaveId(leave.id);
    setPendingDecision(null);

    try {
      const ok = updateLeaveStatusInStore(leave.id, action);
      if (!ok) throw new Error("Leave record not found");
      loadData();

      if (selectedLeave?.id === leave.id) {
        setSelectedLeave({ ...selectedLeave, status: action });
      }

      const pushed = await pushStoreToCloud(getCRMStore());
      if (!pushed) {
        throw new Error("Cloud sync failed");
      }

      showToast(
        action === "APPROVED"
          ? `✓ Leave application for ${leave.employeeName} (${leave.days} days) APPROVED!`
          : `Leave application for ${leave.employeeName} REJECTED.`,
        { type: action === "APPROVED" ? "success" : "info", duration: 5000 }
      );
    } catch {
      // Rollback local store & UI state if cloud persistence fails
      const store = getCRMStore();
      store.leaves = previousLeaves;
      saveCRMStore(store);
      setLeaves(previousLeaves);
      if (previousSelected) setSelectedLeave(previousSelected);
      showToast("⚠️ Cloud sync failed while updating leave. Changes rolled back.", {
        type: "error",
        duration: 5000,
      });
    } finally {
      setProcessingLeaveId(null);
    }
  };

  const handleApplyOnBehalf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLeave.startDate || !newLeave.reason.trim()) {
      showToast("⚠️ Please fill start date and reason.", { type: "error" });
      return;
    }

    const item: LeaveRequest = {
      id: `lv-${Date.now()}`,
      employeeName: newLeave.employeeName,
      employeeCode: newLeave.employeeCode,
      department: newLeave.department,
      leaveType: newLeave.leaveType,
      startDate: newLeave.startDate,
      endDate: newLeave.endDate || newLeave.startDate,
      period: newLeave.period,
      days: Number(newLeave.days) || 1,
      reason: newLeave.reason.trim(),
      status: "APPROVED",
      appliedAt: UI_STRINGS.ADMIN_APPLIED_AT,
      balanceRemaining: 7,
      totalEntitlement: 12,
    };

    const store = getCRMStore();
    store.leaves = [item, ...store.leaves];
    saveCRMStore(store);
    await pushStoreToCloud(store).catch(() => {});

    setShowApplyModal(false);
    setNewLeave((prev) => ({ ...prev, startDate: "", endDate: "", reason: "" }));
    showToast(`✓ Leave recorded and approved for ${item.employeeName}!`, { duration: 5000 });
  };

  const filteredLeaves = useMemo(
    () => filterAndSortLeaves(leaves, statusFilter, deptFilter, debouncedQuery),
    [leaves, statusFilter, deptFilter, debouncedQuery]
  );

  const totalPages = Math.max(1, Math.ceil(filteredLeaves.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedLeaves = filteredLeaves.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const getStatusBadge = (status: LeaveRequest["status"]) => {
    switch (status) {
      case "PENDING":
        return (
          <span
            role="status"
            aria-label="Pending approval"
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-warning-bg text-warning-text border border-amber-200"
          >
            <Clock className="w-3 h-3 text-amber-600" aria-hidden="true" /> Pending Approval
          </span>
        );
      case "APPROVED":
        return (
          <span
            role="status"
            aria-label="Approved"
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-success-bg text-success-text border border-emerald-200"
          >
            <CheckCircle2 className="w-3 h-3 text-emerald-600" aria-hidden="true" /> Approved
          </span>
        );
      case "REJECTED":
        return (
          <span
            role="status"
            aria-label="Rejected"
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-danger-bg text-danger border border-red-200"
          >
            <XCircle className="w-3 h-3 text-red-600" aria-hidden="true" /> Rejected
          </span>
        );
    }
  };

  const getRowBorderColor = (status: LeaveRequest["status"]) => {
    switch (status) {
      case "APPROVED":
        return "border-l-4 border-l-emerald-500";
      case "REJECTED":
        return "border-l-4 border-l-red-500";
      default:
        return "border-l-4 border-l-amber-400";
    }
  };

  return (
    <div className="space-y-6 pb-16">
      <ConfirmDialog
        open={pendingDecision !== null}
        title={
          pendingDecision?.action === "APPROVED"
            ? "Approve Leave Application?"
            : "Reject Leave Application?"
        }
        description={
          pendingDecision
            ? `Are you sure you want to ${
                pendingDecision.action === "APPROVED" ? "approve" : "reject"
              } the ${pendingDecision.leave.days}-day ${pendingDecision.leave.leaveType} request from ${
                pendingDecision.leave.employeeName
              }?`
            : ""
        }
        confirmLabel={pendingDecision?.action === "APPROVED" ? "Approve Leave" : "Reject Leave"}
        variant={pendingDecision?.action === "REJECTED" ? "danger" : "primary"}
        isLoading={processingLeaveId !== null}
        onConfirm={executeLeaveDecision}
        onCancel={() => setPendingDecision(null)}
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Leave Approvals & Queue</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Review employee leave applications, monitor remaining balances, and grant formal approvals.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            disabled={isSyncing}
            onClick={syncLeavesFromCloud}
            aria-label="Sync leave requests from cloud"
            className="flex items-center gap-1.5 px-3.5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={14} className={isSyncing ? "animate-spin" : ""} aria-hidden="true" />
            <span>{isSyncing ? "Syncing..." : "Sync Cloud"}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowApplyModal(true)}
            className="flex items-center justify-center gap-2 px-4 py-2.5 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-sm font-semibold shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <Plus size={16} aria-hidden="true" />
            <span>Record Leave</span>
          </button>
        </div>
      </div>

      {isSyncing && <LoadingSpinner label="Syncing leave queue from cloud..." />}

      {/* Quick Filter Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none" role="tablist" aria-label="Leave status filter">
        {[
          { label: "All Requests", value: "ALL", count: leaves.length },
          { label: "Pending Review", value: "PENDING", count: leaves.filter((l) => l.status === "PENDING").length },
          { label: "Approved", value: "APPROVED", count: leaves.filter((l) => l.status === "APPROVED").length },
          { label: "Rejected", value: "REJECTED", count: leaves.filter((l) => l.status === "REJECTED").length },
        ].map((tab) => (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={statusFilter === tab.value}
            onClick={() => setStatusFilter(tab.value)}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
              statusFilter === tab.value
                ? "bg-primary text-primary-foreground shadow-xs"
                : "bg-white text-slate-600 border border-slate-200 hover:border-slate-300"
            }`}
          >
            {tab.label} ({tab.count})
          </button>
        ))}
      </div>

      {/* Search & Department Filters */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
          <div className="sm:col-span-4 space-y-1.5">
            <label htmlFor="leave-dept-filter" className="text-xs font-semibold text-slate-700">
              Department
            </label>
            <select
              id="leave-dept-filter"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-800 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary font-medium"
            >
              <option value="ALL">All Departments</option>
              <option value="Sales">Sales</option>
              <option value="Operations">Operations</option>
              <option value="Warehouse">Warehouse</option>
              <option value="Delivery">Delivery</option>
            </select>
          </div>

          <div className="sm:col-span-6 space-y-1.5">
            <label htmlFor="leave-search-input" className="text-xs font-semibold text-slate-700">
              Search
            </label>
            <div className="relative">
              <input
                id="leave-search-input"
                type="text"
                placeholder="Search employee name, code, leave type, reason..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-3 py-2 text-sm text-slate-800 placeholder-slate-400 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary font-medium"
              />
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" aria-hidden="true" />
            </div>
          </div>

          <div className="sm:col-span-2">
            <button
              type="button"
              onClick={() => {
                setStatusFilter("ALL");
                setDeptFilter("ALL");
                setSearchQuery("");
              }}
              className="w-full px-3 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      </div>

      {/* Crisp Professional Bordered Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto max-h-[68vh]">
          <table className="w-full text-left text-sm border-collapse">
            <thead className="bg-slate-50/95 backdrop-blur-xs border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider sticky top-0 z-10">
              <tr>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Employee</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Department</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Leave Type</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Dates / Period</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Reason</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Remaining Quota</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Status</th>
                <th scope="col" className="py-3.5 px-5 text-right">Review Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {paginatedLeaves.map((leave) => {
                const isRowProcessing = processingLeaveId === leave.id;
                return (
                  <tr
                    key={leave.id}
                    tabIndex={0}
                    role="button"
                    aria-label={`View leave details for ${leave.employeeName || "Employee"}`}
                    className={`${getRowBorderColor(
                      leave.status
                    )} hover:bg-blue-50/30 focus-visible:outline-none focus-visible:bg-blue-50/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary transition-colors group cursor-pointer`}
                    onClick={() => setSelectedLeave(leave)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedLeave(leave);
                      }
                    }}
                  >
                    <td className="py-3.5 px-5 border-r border-slate-100">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center text-xs shrink-0 shadow-xs">
                          {(leave.employeeName || "S").charAt(0)}
                        </div>
                        <div>
                          <div className="font-semibold text-slate-900">
                            {leave.employeeName || "Employee"}
                          </div>
                          <div className="text-xs font-mono text-primary">
                            {leave.employeeCode || UI_STRINGS.EMPTY_VALUE}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="py-3.5 px-5 border-r border-slate-100">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700">
                        {leave.department}
                      </span>
                    </td>

                    <td className="py-3.5 px-5 border-r border-slate-100">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border bg-blue-50 text-blue-700 border-blue-200">
                        {leave.leaveType}
                      </span>
                    </td>

                    <td className="py-3.5 px-5 border-r border-slate-100">
                      <div className="font-semibold text-slate-800 text-xs font-mono">
                        {leave.startDate}{" "}
                        {leave.endDate !== leave.startDate ? `➔ ${leave.endDate}` : ""}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 font-medium">
                        {leave.days} {leave.days === 1 ? "day" : "days"} ({formatLeavePeriod(leave?.period)})
                      </div>
                    </td>

                    <td className="py-3.5 px-5 border-r border-slate-100 text-xs text-slate-600 max-w-xs leading-relaxed">
                      &ldquo;{leave.reason}&rdquo;
                    </td>

                    <td className="py-3.5 px-5 border-r border-slate-100">
                      <div className="text-xs font-bold text-emerald-700 font-mono">
                        {leave.balanceRemaining ?? 12} / {leave.totalEntitlement ?? 12} days left
                      </div>
                    </td>

                    <td className="py-3.5 px-5 border-r border-slate-100 whitespace-nowrap">
                      {getStatusBadge(leave.status)}
                    </td>

                    <td className="py-3.5 px-5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      {leave.status === "PENDING" ? (
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={isRowProcessing}
                            aria-label={`Approve leave for ${leave.employeeName}`}
                            onClick={() => setPendingDecision({ leave, action: "APPROVED" })}
                            className="flex items-center gap-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 disabled:opacity-50 cursor-pointer shadow-xs"
                          >
                            <Check className="w-3.5 h-3.5" aria-hidden="true" /> Approve
                          </button>
                          <button
                            type="button"
                            disabled={isRowProcessing}
                            aria-label={`Reject leave for ${leave.employeeName}`}
                            onClick={() => setPendingDecision({ leave, action: "REJECTED" })}
                            className="flex items-center gap-1 px-3 py-1.5 bg-danger-bg hover:bg-red-100 text-danger rounded-xl text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" aria-hidden="true" /> Reject
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs font-semibold text-slate-400">
                          {UI_STRINGS.DECISION_RECORDED}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {paginatedLeaves.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    <Calendar className="w-8 h-8 mx-auto mb-2 text-slate-300" aria-hidden="true" />
                    No leave requests match the selected criteria.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-600">
            <span>
              Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredLeaves.length)} of{" "}
              {filteredLeaves.length} applications
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage === 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="font-mono font-bold px-2">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage === totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Next page"
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Floating Action Button */}
      <button
        type="button"
        onClick={() => setShowApplyModal(true)}
        aria-label="Record leave for staff"
        className="fixed bottom-6 right-6 z-40 flex items-center gap-2 px-4 py-3 bg-primary hover:bg-primary/90 text-primary-foreground rounded-full shadow-lg hover:shadow-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 text-xs font-bold cursor-pointer"
      >
        <Plus size={16} aria-hidden="true" />
        <span className="hidden sm:inline">Record Staff Leave</span>
      </button>

      {/* RECORD LEAVE MODAL */}
      {showApplyModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="record-leave-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 animate-in fade-in"
        >
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-100">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 id="record-leave-title" className="text-base font-bold text-slate-900">
                Record Leave for Employee
              </h3>
              <button
                type="button"
                aria-label="Close record leave modal"
                onClick={() => setShowApplyModal(false)}
                className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleApplyOnBehalf} className="space-y-4 pt-4">
              <div className="space-y-1.5">
                <label htmlFor="new-leave-employee" className="text-xs font-semibold text-slate-700">
                  Select Employee *
                </label>
                <select
                  id="new-leave-employee"
                  value={newLeave.employeeName}
                  onChange={(e) => {
                    const empName = e.target.value;
                    const found = employees.find((emp) => emp.name === empName);
                    setNewLeave({
                      ...newLeave,
                      employeeName: empName,
                      employeeCode: found?.code || "E001",
                      department: found?.department || "Operations",
                    });
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary font-semibold"
                >
                  {employees.length > 0 ? (
                    employees.map((emp) => (
                      <option key={emp.code} value={emp.name}>
                        {emp.name} ({emp.code} - {emp.department})
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="Bharat vyas">Bharat vyas (E001 - Operations)</option>
                      <option value="Priya Sharma">Priya Sharma (EMP002 - Sales)</option>
                    </>
                  )}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="new-leave-type" className="text-xs font-semibold text-slate-700">
                    Leave Type
                  </label>
                  <select
                    id="new-leave-type"
                    value={newLeave.leaveType}
                    onChange={(e) =>
                      setNewLeave({ ...newLeave, leaveType: e.target.value as LeaveRequest["leaveType"] })
                    }
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary font-medium"
                  >
                    <option value="Casual Leave">Casual Leave</option>
                    <option value="Sick Leave">Sick Leave</option>
                    <option value="Emergency Leave">Emergency Leave</option>
                    <option value="Unpaid Leave">Unpaid Leave</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="new-leave-period" className="text-xs font-semibold text-slate-700">
                    Period
                  </label>
                  <select
                    id="new-leave-period"
                    value={newLeave.period}
                    onChange={(e) =>
                      setNewLeave({ ...newLeave, period: e.target.value as LeaveRequest["period"] })
                    }
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary font-medium"
                  >
                    <option value="FULL_DAY">Full Day</option>
                    <option value="FIRST_HALF">First Half (0.5)</option>
                    <option value="SECOND_HALF">Second Half (0.5)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="new-leave-start" className="text-xs font-semibold text-slate-700">
                    Start Date *
                  </label>
                  <input
                    id="new-leave-start"
                    type="date"
                    required
                    value={newLeave.startDate}
                    onChange={(e) => setNewLeave({ ...newLeave, startDate: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="new-leave-end" className="text-xs font-semibold text-slate-700">
                    End Date
                  </label>
                  <input
                    id="new-leave-end"
                    type="date"
                    value={newLeave.endDate}
                    onChange={(e) => setNewLeave({ ...newLeave, endDate: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="new-leave-reason" className="text-xs font-semibold text-slate-700">
                  Reason / Notes *
                </label>
                <textarea
                  id="new-leave-reason"
                  rows={2}
                  required
                  placeholder="Reason for leave..."
                  value={newLeave.reason}
                  onChange={(e) => setNewLeave({ ...newLeave, reason: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowApplyModal(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-xs font-bold shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
                >
                  Save & Approve
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* LEAVE DETAILS MODAL */}
      {selectedLeave && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="leave-details-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in"
        >
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
            <div className="flex items-start justify-between pb-3 border-b border-slate-100">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded">
                    {selectedLeave.employeeCode}
                  </span>
                  {getStatusBadge(selectedLeave.status)}
                </div>
                <h3 id="leave-details-title" className="text-lg font-bold text-slate-900 mt-1">
                  {selectedLeave.employeeName}
                </h3>
                <p className="text-xs text-slate-500">{selectedLeave.department} Department</p>
              </div>
              <button
                type="button"
                aria-label="Close leave details dialog"
                onClick={() => setSelectedLeave(null)}
                className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4 pt-4 text-xs">
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500 font-semibold">Leave Type:</span>
                  <span className="font-bold text-slate-900">{selectedLeave.leaveType}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 font-semibold">Date Range:</span>
                  <span className="font-bold text-slate-900 font-mono">
                    {selectedLeave.startDate} ➔ {selectedLeave.endDate}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 font-semibold">Duration:</span>
                  <span className="font-bold text-slate-900">
                    {selectedLeave.days} Days ({formatLeavePeriod(selectedLeave.period)})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 font-semibold">Remaining Quota:</span>
                  <span className="font-bold text-emerald-700 font-mono">
                    {selectedLeave.balanceRemaining} of {selectedLeave.totalEntitlement} Days
                  </span>
                </div>
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-xl space-y-1">
                <span className="font-bold text-slate-700">Reason for Request:</span>
                <p className="text-slate-600 italic leading-relaxed">{selectedLeave.reason}</p>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                {selectedLeave.status === "PENDING" ? (
                  <div className="flex items-center gap-2 w-full justify-end">
                    <button
                      type="button"
                      disabled={processingLeaveId === selectedLeave.id}
                      onClick={() => setPendingDecision({ leave: selectedLeave, action: "REJECTED" })}
                      className="px-4 py-2 bg-danger-bg text-danger hover:bg-red-100 rounded-xl font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 cursor-pointer"
                    >
                      Reject Request
                    </button>
                    <button
                      type="button"
                      disabled={processingLeaveId === selectedLeave.id}
                      onClick={() => setPendingDecision({ leave: selectedLeave, action: "APPROVED" })}
                      className="px-5 py-2 bg-emerald-600 text-white hover:bg-emerald-700 rounded-xl font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 cursor-pointer"
                    >
                      Approve Request
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSelectedLeave(null)}
                    className="w-full py-2 bg-slate-900 text-white rounded-xl font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
                  >
                    Close
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
