"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Plus,
  Search,
  Filter,
  X,
  User,
  Phone,
  Mail,
  Building,
  Briefcase,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Edit3,
  Save,
  Shield,
  CreditCard,
  Key,
  Trash2,
  Check,
  UserCheck,
  UserX,
  Lock,
  Unlock,
  RefreshCw,
  Sparkles,
  MapPin,
  Navigation,
  Bell,
  BellOff,
} from "lucide-react";
import {
  getCRMStore,
  saveCRMStore,
  addLedgerEntryInStore,
  subscribeToCRMStore,
  clearActiveSessionInStore,
  EmployeeItem,
  CRMStoreData,
  getInactiveStaffList,
  getEmployeeLiveStatus,
} from "@/lib/store";
import {
  requestEmployeeLocationPing,
  fetchEmployeeLocationStatus,
  fetchAdminPushStatus,
  releaseSessionLock,
  EmployeeLocationStatusResponse,
  EmployeePushStatusEntry,
} from "@/lib/syncEngine";
import { useLanguage } from "@/lib/i18n";

export const DEPARTMENTS = [
  "Sales",
  "Accounts",
  "Operations",
  "Warehouse",
  "Packaging",
  "Logistics",
  "Delivery",
  "Management",
  "Quality",
];

export default function EmployeesPage() {
  const { lang } = useLanguage();
  const [storeData, setStoreData] = useState<CRMStoreData | null>(null);
  const [trackingEmployee, setTrackingEmployee] = useState<EmployeeItem | null>(null);
  const [pingNonce, setPingNonce] = useState(0);
  const [trackPingLoading, setTrackPingLoading] = useState(false);
  const [trackPushQueued, setTrackPushQueued] = useState(0);
  const [trackTimedOut, setTrackTimedOut] = useState(false);
  const [trackError, setTrackError] = useState<string | null>(null);
  const [remoteLocStatus, setRemoteLocStatus] = useState<EmployeeLocationStatusResponse | null>(null);
  const [unlockingCode, setUnlockingCode] = useState<string | null>(null);
  const [pushStatusMap, setPushStatusMap] = useState<Record<string, EmployeePushStatusEntry> | null>(null);
  const autoTrackHandledRef = useRef<string | null>(null);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [statusFilter, setStatusFilter] = useState("Any");
  const [deptFilter, setDeptFilter] = useState("All");
  const [searchFilter, setSearchFilter] = useState("");

  const loadEmployees = () => {
    const store = getCRMStore();
    setStoreData(store);
    setEmployees(store.employees || []);
  };

  useEffect(() => {
    let active = true;
    loadEmployees();
    const unsubscribe = subscribeToCRMStore(() => loadEmployees());

    const refreshPushStatus = () => {
      void fetchAdminPushStatus().then((res) => {
        if (active && res?.subscribersByCode) {
          setPushStatusMap(res.subscribersByCode);
        }
      });
    };

    import("@/lib/syncEngine").then(async (mod) => {
      const cloudData = await mod.pullStoreFromCloud(true);
      if (active && cloudData) {
        setStoreData(cloudData);
        setEmployees(cloudData.employees || []);
      }
      refreshPushStatus();
    });

    const interval = setInterval(async () => {
      const { pullStoreFromCloud } = await import("@/lib/syncEngine");
      const cloudData = await pullStoreFromCloud(false);
      if (active && cloudData) {
        setStoreData(cloudData);
        setEmployees(cloudData.employees || []);
      }
    }, 6000);

    return () => {
      active = false;
      unsubscribe();
      clearInterval(interval);
    };
  }, []);

  const inactiveStaff = storeData ? getInactiveStaffList(storeData, 2) : [];
  const inactiveCodesSet = new Set(inactiveStaff.map((s) => (s.employeeCode || "").toUpperCase()));

  const startOnDemandTrack = useCallback((emp: EmployeeItem) => {
    setStoreData(getCRMStore());
    setTrackingEmployee(emp);
    setTrackPingLoading(true);
    setTrackTimedOut(false);
    setTrackError(null);
    setTrackPushQueued(0);
    setRemoteLocStatus(null);
    setPingNonce((n) => n + 1);
  }, []);

  // Auto-open Track Modal if navigated from Dashboard with ?track=EMPCODE
  useEffect(() => {
    if (typeof window === "undefined" || employees.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const trackCode = (params.get("track") || "").trim().toUpperCase();
    if (!trackCode || autoTrackHandledRef.current === trackCode) return;
    const targetEmp = employees.find((e) => (e.code || "").trim().toUpperCase() === trackCode);
    if (targetEmp) {
      autoTrackHandledRef.current = trackCode;
      const timer = setTimeout(() => {
        startOnDemandTrack(targetEmp);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [employees, startOnDemandTrack]);

  // Execute On-Demand Location Ping & Poll for Response while Track modal is open
  useEffect(() => {
    if (!trackingEmployee || pingNonce === 0) return;
    let cancelled = false;
    const empCode = trackingEmployee.code;
    const startedAt = Date.now();
    let pollTimer: NodeJS.Timeout | null = null;

    const runPing = async () => {
      const dispatch = await requestEmployeeLocationPing(empCode, "Admin");
      if (cancelled) return;
      if (!dispatch.ok) {
        setTrackPingLoading(false);
        setTrackError(dispatch.error || "Failed to send location ping.");
        return;
      }
      setTrackPushQueued(dispatch.pushQueued || 0);

      const pollStatus = async () => {
        if (cancelled) return;
        const statusRes = await fetchEmployeeLocationStatus(empCode);
        if (cancelled) return;
        if (statusRes) {
          setRemoteLocStatus(statusRes);
          if (statusRes.status === "COMPLETED" && statusRes.liveLocation) {
            setTrackPingLoading(false);
            setTrackTimedOut(false);
            if (pollTimer) clearInterval(pollTimer);
            return;
          }
          if (statusRes.status === "FAILED") {
            setTrackPingLoading(false);
            setTrackError(statusRes.request?.errorMessage || "Device failed to share GPS location.");
            if (pollTimer) clearInterval(pollTimer);
            return;
          }
        }
        if (Date.now() - startedAt >= 18000) {
          setTrackPingLoading(false);
          setTrackTimedOut(true);
          if (pollTimer) clearInterval(pollTimer);
        }
      };

      await pollStatus();
      pollTimer = setInterval(pollStatus, 1500);
    };

    void runPing();

    return () => {
      cancelled = true;
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [trackingEmployee, pingNonce]);

  const handleForceUnlockDevice = async (emp: EmployeeItem) => {
    const code = (emp.code || "").trim().toUpperCase();
    if (!code) return;
    if (
      !confirm(
        lang === "hi"
          ? `क्या आप वाकई ${emp.name} (${code}) को उनके वर्तमान मोबाइल से लॉग आउट (Unlock) करना चाहते हैं?`
          : `Force logout & unlock device session for ${emp.name} (${code})?`
      )
    ) {
      return;
    }
    setUnlockingCode(code);
    const ok = await releaseSessionLock({ employeeCode: code, force: true });
    if (!ok) {
      setUnlockingCode(null);
      showToast(
        lang === "hi"
          ? "⚠️ अनलॉक विफल: कृपया एडमिन पैनल लॉग आउट करके पुनः लॉगिन करें।"
          : "⚠️ Unlock failed: Admin authentication token missing or expired. Please re-login."
      );
      return;
    }
    clearActiveSessionInStore(code);
    setStoreData(getCRMStore());
    setUnlockingCode(null);
    showToast(
      lang === "hi"
        ? `✓ ${emp.name} (${code}) का डिवाइस लॉक हटा दिया गया है। अब वे नए डिवाइस पर लॉगिन कर सकते हैं।`
        : `✓ Device session unlocked for ${emp.name} (${code}).`
    );
  };
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<EmployeeItem | null>(null);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editFormData, setEditFormData] = useState<Partial<EmployeeItem>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Form State for Add Employee with Password Setup
  const [newEmployee, setNewEmployee] = useState({
    name: "",
    code: "",
    email: "",
    phone: "",
    department: "Operations",
    designation: "",
    type: "Full Time",
    initialPassword: "Emp@2026",
    baseSalary: "28000",
    openingAdvance: "",
    bankAccount: "",
    bankIfsc: "",
    upiId: "",
  });

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleClearFilters = () => {
    setStatusFilter("Any");
    setDeptFilter("All");
    setSearchFilter("");
  };

  const handleAddEmployee = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmployee.name || !newEmployee.email || !newEmployee.department) {
      alert("Please fill in Name, Email and select a Department (compulsory)!");
      return;
    }

    const assignedCode = newEmployee.code.trim().toUpperCase() || `EMP${Math.random().toString(36).substring(2, 7).toUpperCase()}`;
    const item: EmployeeItem = {
      id: String(Date.now()),
      code: assignedCode,
      name: newEmployee.name.trim(),
      email: newEmployee.email.trim(),
      department: newEmployee.department,
      designation: newEmployee.designation.trim() || "Staff",
      type: newEmployee.type,
      status: "Active",
      joined: new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }),
      phone: newEmployee.phone.trim() || "—",
      initialPassword: newEmployee.initialPassword.trim() || "Emp@2026",
      baseSalary: Number(newEmployee.baseSalary) || 0,
      bankAccount: newEmployee.bankAccount.trim(),
      bankIfsc: newEmployee.bankIfsc.trim(),
      upiId: newEmployee.upiId.trim(),
      casualLeaves: 12,
      sickLeaves: 8,
    };

    const store = getCRMStore();
    const updatedEmployees = [item, ...(store.employees || []).filter((e) => e.code !== item.code)];
    store.employees = updatedEmployees;
    saveCRMStore(store);

    const openAdv = Number(newEmployee.openingAdvance) || 0;
    if (openAdv > 0) {
      addLedgerEntryInStore({
        employeeCode: item.code,
        employeeName: item.name,
        type: "OPENING_ADVANCE_BALANCE",
        amount: openAdv,
        paymentMode: "Cash",
        referenceNo: `OPN-${item.code}`,
        description: "Opening Advance Balance on Onboarding (Carried Forward)",
        date: item.joined,
        timestampMs: Date.now(),
      });
    }

    setEmployees(updatedEmployees);
    setShowAddModal(false);
    showToast(`✓ Employee "${item.name}" (${item.code}) registered & synced to cloud! Password: "${item.initialPassword}"`);
    setNewEmployee({
      name: "",
      code: "",
      email: "",
      phone: "",
      department: "Operations",
      designation: "",
      type: "Full Time",
      initialPassword: "Emp@2026",
      baseSalary: "28000",
      openingAdvance: "",
      bankAccount: "",
      bankIfsc: "",
      upiId: "",
    });
  };

  const handleQuickAddBharatVyas = () => {
    const item: EmployeeItem = {
      id: "2",
      code: "E001",
      name: "Bharat vyas",
      email: "bharat1@crm.com",
      department: "Operations",
      designation: "Supervisor",
      type: "Full Time",
      status: "Active",
      joined: new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }),
      phone: "08005567626",
      initialPassword: "Emp@2026",
      baseSalary: 35000,
      bankAccount: "112233445566",
      bankIfsc: "SBIN0004321",
      upiId: "bharat@oksbi",
      casualLeaves: 12,
      sickLeaves: 8,
    };
    const store = getCRMStore();
    const updatedEmployees = [item, ...(store.employees || []).filter((e) => e.code !== "E001")];
    store.employees = updatedEmployees;
    saveCRMStore(store);
    setEmployees(updatedEmployees);
    showToast(`✓ Bharat vyas (E001) registered and synced to cloud!`);
  };

  const openEmployeeDetails = (emp: EmployeeItem) => {
    setSelectedEmployee(emp);
    setEditFormData(emp);
    setIsEditMode(false);
  };

  const handleSaveEmployeeEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmployee) return;

    const updated = {
      ...selectedEmployee,
      ...editFormData,
    } as EmployeeItem;

    const store = getCRMStore();
    const updatedEmployees = (store.employees || []).map((emp) => (emp.id === updated.id ? updated : emp));
    store.employees = updatedEmployees;
    saveCRMStore(store);
    setEmployees(updatedEmployees);
    setSelectedEmployee(updated);
    setIsEditMode(false);
    showToast(`✓ Employee profile for ${updated.name} (${updated.code}) updated & saved to cloud!`);
  };

  const toggleEmployeeStatus = (emp: EmployeeItem) => {
    const newStatus = emp.status === "Active" ? "Inactive" : "Active";
    const updated = { ...emp, status: newStatus as "Active" | "Inactive" };
    const store = getCRMStore();
    const updatedEmployees = (store.employees || []).map((e) => (e.id === emp.id ? updated : e));
    store.employees = updatedEmployees;
    saveCRMStore(store);
    setEmployees(updatedEmployees);
    if (selectedEmployee?.id === emp.id) {
      setSelectedEmployee(updated);
      setEditFormData(updated);
    }
    showToast(`Status for ${emp.name} set to ${newStatus}`);
  };

  const handleDeleteEmployee = (emp: EmployeeItem) => {
    if (!confirm(`Are you sure you want to remove employee "${emp.name}" (${emp.code})? This will delete the account from the cloud.`)) return;
    const store = getCRMStore();
    const updatedEmployees = (store.employees || []).filter((e) => e.id !== emp.id && e.code !== emp.code);
    store.employees = updatedEmployees;
    saveCRMStore(store);
    setEmployees(updatedEmployees);
    if (selectedEmployee?.id === emp.id) {
      setSelectedEmployee(null);
    }
    showToast(`✓ Employee "${emp.name}" removed from cloud.`);
  };

  const filteredEmployees = employees.filter((emp) => {
    if (statusFilter !== "Any" && emp.status !== statusFilter) {
      return false;
    }
    if (deptFilter !== "All" && emp.department.toLowerCase() !== deptFilter.toLowerCase()) {
      return false;
    }
    if (searchFilter) {
      const q = searchFilter.toLowerCase();
      const match =
        emp.name.toLowerCase().includes(q) ||
        emp.code.toLowerCase().includes(q) ||
        emp.phone.toLowerCase().includes(q) ||
        emp.email.toLowerCase().includes(q) ||
        emp.department.toLowerCase().includes(q) ||
        emp.designation.toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-6 right-6 z-50 bg-slate-900 text-white px-5 py-3 rounded-2xl shadow-xl border border-slate-700 flex items-center gap-3 animate-in fade-in slide-in-from-top-4">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-sm font-medium">{toastMessage}</span>
        </div>
      )}

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Employees Directory</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Manage staff by department, assign initial passwords, modify profiles and track active status.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          {!employees.some((e) => e.code === "E001") && (
            <button
              onClick={handleQuickAddBharatVyas}
              className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold shadow-xs transition-colors cursor-pointer"
              title="Add supervisor Bharat vyas (E001) for instant phone login"
            >
              <Sparkles size={14} />
              <span>+ Add Bharat Vyas (E001)</span>
            </button>
          )}
          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1a73e8] hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-xs transition-colors cursor-pointer"
          >
            <Plus size={18} />
            <span>+ Add Employee</span>
          </button>
        </div>
      </div>

      {/* Department Quick Filter Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
        <button
          onClick={() => setDeptFilter("All")}
          className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
            deptFilter === "All"
              ? "bg-slate-900 text-white shadow-xs"
              : "bg-white text-slate-600 border border-slate-200 hover:border-slate-300"
          }`}
        >
          All Departments ({employees.length})
        </button>
        {DEPARTMENTS.map((dept) => {
          const count = employees.filter((e) => e.department.toLowerCase() === dept.toLowerCase()).length;
          return (
            <button
              key={dept}
              onClick={() => setDeptFilter(dept)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                deptFilter.toLowerCase() === dept.toLowerCase()
                  ? "bg-[#1a73e8] text-white shadow-xs"
                  : "bg-white text-slate-600 border border-slate-200 hover:border-slate-300"
              }`}
            >
              {dept} ({count})
            </button>
          );
        })}
      </div>

      {/* Filter Box */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
          {/* Department Filter */}
          <div className="sm:col-span-3 space-y-1.5">
            <label className="text-xs font-semibold text-slate-700">Department</label>
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all font-medium"
            >
              <option value="All">All Departments</option>
              {DEPARTMENTS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          {/* Status */}
          <div className="sm:col-span-3 space-y-1.5">
            <label className="text-xs font-semibold text-slate-700">Status</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all font-medium"
            >
              <option value="Any">Any Status</option>
              <option value="Active">Active Only</option>
              <option value="Inactive">Inactive Only</option>
            </select>
          </div>

          {/* Search */}
          <div className="sm:col-span-4 space-y-1.5">
            <label className="text-xs font-semibold text-slate-700">Search</label>
            <div className="relative">
              <input
                type="text"
                placeholder="Search name, code, phone, role..."
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-3 py-2 text-sm text-slate-800 placeholder-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
              />
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            </div>
          </div>

          {/* Actions */}
          <div className="sm:col-span-2 flex items-center gap-2">
            <button
              onClick={handleClearFilters}
              className="w-full px-3 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-sm font-semibold transition-colors cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      </div>

      {/* Employees Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50/75 border-b border-slate-100 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
              <tr>
                <th className="py-3.5 px-5">Code</th>
                <th className="py-3.5 px-5">Employee</th>
                <th className="py-3.5 px-5">Department</th>
                <th className="py-3.5 px-5">Designation</th>
                <th className="py-3.5 px-5">Type</th>
                <th className="py-3.5 px-5">Status</th>
                <th className="py-3.5 px-5">Base Salary</th>
                <th className="py-3.5 px-5">Initial Creds</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {filteredEmployees.map((emp) => (
                <tr
                  key={emp.id}
                  className="hover:bg-blue-50/40 transition-colors group cursor-pointer"
                  onClick={() => openEmployeeDetails(emp)}
                >
                  <td className="py-3.5 px-5">
                    <span className="font-bold text-[#1a73e8] hover:underline font-mono text-xs">
                      {emp.code}
                    </span>
                  </td>
                  <td className="py-3.5 px-5">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center text-xs shrink-0">
                        {emp.name.charAt(0)}
                      </div>
                      <div>
                        <div className="font-semibold text-slate-900">{emp.name}</div>
                        <div className="text-xs text-slate-400">{emp.email}</div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3.5 px-5">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700">
                      {emp.department}
                    </span>
                  </td>
                  <td className="py-3.5 px-5 text-slate-700">{emp.designation}</td>
                  <td className="py-3.5 px-5 text-slate-600 text-xs">{emp.type}</td>
                  <td className="py-3.5 px-5">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                        emp.status === "Active"
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : "bg-slate-100 text-slate-600 border border-slate-200"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          emp.status === "Active" ? "bg-emerald-500" : "bg-slate-400"
                        }`}
                      />
                      {emp.status}
                    </span>
                    {inactiveCodesSet.has((emp.code || "").toUpperCase()) && (
                      <span className="block mt-1 text-[9px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded text-center">
                        ⚠️ {lang === "hi" ? "2h+ निष्क्रिय" : "Idle 2h+"}
                      </span>
                    )}
                    {(() => {
                      const activeSess = storeData?.activeSessions?.[(emp.code || "").trim().toUpperCase()];
                      if (!activeSess) return null;
                      return (
                        <span
                          className="mt-1 inline-flex items-center gap-1 text-[9px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded"
                          title={`Logged in since ${activeSess.loggedInAt || ""}`}
                        >
                          <Lock size={9} />
                          {activeSess.deviceName || "Locked"}
                        </span>
                      );
                    })()}
                    {(() => {
                      if (!pushStatusMap) return null;
                      const normEmpCode = (emp.code || "").trim().toUpperCase();
                      const pushEntry = pushStatusMap[normEmpCode];
                      const subCount = pushEntry?.count || 0;
                      return subCount > 0 ? (
                        <span
                          className="mt-1 ml-1 inline-flex items-center gap-1 text-[9px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded"
                          title={`Web Push active (${subCount} device${subCount > 1 ? "s" : ""})`}
                        >
                          <Bell size={9} />
                          Push ON ({subCount})
                        </span>
                      ) : (
                        <span
                          className="mt-1 ml-1 inline-flex items-center gap-1 text-[9px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded"
                          title="Employee has not enabled phone Web Push alerts yet"
                        >
                          <BellOff size={9} />
                          Push OFF
                        </span>
                      );
                    })()}
                  </td>
                  <td className="py-3.5 px-5 font-mono text-xs font-semibold text-slate-800">
                    ₹{emp.baseSalary ? emp.baseSalary.toLocaleString() : "—"}
                  </td>
                  <td className="py-3.5 px-5 text-slate-600 text-xs font-mono">
                    <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[11px]">
                      {emp.initialPassword || "Emp@2026"}
                    </span>
                  </td>
                  <td className="py-3.5 px-5 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          startOnDemandTrack(emp);
                        }}
                        className="px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-[#1a73e8] border border-blue-200 rounded-xl text-xs font-bold transition-all flex items-center gap-1 cursor-pointer shadow-2xs shrink-0"
                        title={lang === "hi" ? "ऑन-डिमांड करंट लोकेशन पिंग करें" : "Request Live GPS Location"}
                      >
                        <MapPin size={13} className="text-blue-600" />
                        <span>{lang === "hi" ? "लोकेशन" : "Track"}</span>
                      </button>

                      {Object.entries(storeData?.activeSessions || {}).some(
                        ([k, s]) =>
                          Boolean(s?.sessionId) &&
                          k.trim().toUpperCase() === (emp.code || "").trim().toUpperCase()
                      ) && (
                        <button
                          type="button"
                          disabled={unlockingCode === (emp.code || "").trim().toUpperCase()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleForceUnlockDevice(emp);
                          }}
                          className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold transition-all flex items-center gap-1 cursor-pointer shadow-2xs shrink-0"
                          title={lang === "hi" ? "डिवाइस लॉक हटाएं / फ़ोर्स लॉगआउट" : "Force Logout / Unlock Device"}
                        >
                          <Unlock size={13} />
                          <span className="sm:inline">{lang === "hi" ? "अनलॉक" : "Unlock"}</span>
                        </button>
                      )}

                      <button
                        onClick={() => {
                          openEmployeeDetails(emp);
                          setIsEditMode(true);
                        }}
                        className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                        title="Edit Employee"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => toggleEmployeeStatus(emp)}
                        className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                          emp.status === "Active"
                            ? "text-slate-400 hover:text-amber-600 hover:bg-amber-50"
                            : "text-emerald-600 hover:bg-emerald-50"
                        }`}
                        title={emp.status === "Active" ? "Deactivate" : "Activate"}
                      >
                        {emp.status === "Active" ? (
                          <UserX className="w-4 h-4" />
                        ) : (
                          <UserCheck className="w-4 h-4" />
                        )}
                      </button>
                      <button
                        onClick={() => handleDeleteEmployee(emp)}
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                        title="Delete Employee"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredEmployees.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    <User className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                    No employees found matching the filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ADD EMPLOYEE MODAL (Department + Password Setup) */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 shadow-2xl border border-slate-100 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Add New Employee</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Create staff profile with department and initial login password.
                </p>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors cursor-pointer"
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleAddEmployee} className="space-y-4 pt-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Employee Code */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700">
                    Employee Code <span className="text-slate-400 font-normal">(e.g. E001 or leave blank)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. E001"
                    value={newEmployee.code}
                    onChange={(e) => setNewEmployee({ ...newEmployee, code: e.target.value.toUpperCase() })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 font-mono uppercase font-semibold"
                  />
                </div>

                {/* Full Name */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Ramesh Patel"
                    value={newEmployee.name}
                    onChange={(e) => setNewEmployee({ ...newEmployee, name: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 font-medium"
                  />
                </div>

                {/* Email */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700">
                    Email Address <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="email"
                    required
                    placeholder="e.g. ramesh@crm.com"
                    value={newEmployee.email}
                    onChange={(e) => setNewEmployee({ ...newEmployee, email: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 font-medium"
                  />
                </div>

                {/* DEPARTMENT (MANDATORY) */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-blue-700 flex items-center gap-1">
                    <Building className="w-3.5 h-3.5" /> Department (Compulsory) *
                  </label>
                  <select
                    required
                    value={newEmployee.department}
                    onChange={(e) => setNewEmployee({ ...newEmployee, department: e.target.value })}
                    className="w-full bg-blue-50/50 border border-blue-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-bold focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                  >
                    {DEPARTMENTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>

                {/* INITIAL PASSWORD (ADMIN SETS THIS) */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-indigo-700 flex items-center gap-1">
                    <Key className="w-3.5 h-3.5" /> Initial Password (Set by Admin) *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Emp@2026"
                    value={newEmployee.initialPassword}
                    onChange={(e) => setNewEmployee({ ...newEmployee, initialPassword: e.target.value })}
                    className="w-full bg-indigo-50/50 border border-indigo-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-mono font-bold focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>

                {/* Designation */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700">Designation / Role</label>
                  <input
                    type="text"
                    placeholder="e.g. Sales Executive, Cashier, Driver"
                    value={newEmployee.designation}
                    onChange={(e) => setNewEmployee({ ...newEmployee, designation: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 font-medium"
                  />
                </div>

                {/* Phone */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700">Phone Number</label>
                  <input
                    type="tel"
                    placeholder="10-digit mobile"
                    value={newEmployee.phone}
                    onChange={(e) => setNewEmployee({ ...newEmployee, phone: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 font-medium"
                  />
                </div>

                {/* Employment Type */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700">Employment Type</label>
                  <select
                    value={newEmployee.type}
                    onChange={(e) => setNewEmployee({ ...newEmployee, type: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 font-medium"
                  >
                    <option value="Full Time">Full Time</option>
                    <option value="Part Time">Part Time</option>
                    <option value="Contract">Contract</option>
                  </select>
                </div>

                {/* Base Salary */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700">Monthly Base Salary (₹)</label>
                  <input
                    type="number"
                    placeholder="25000"
                    value={newEmployee.baseSalary}
                    onChange={(e) => setNewEmployee({ ...newEmployee, baseSalary: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 font-mono font-medium"
                  />
                </div>
              </div>

              {/* Optional Opening Advance Balance */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">
                  Initial Opening Advance Balance (₹, Optional)
                </label>
                <input
                  type="number"
                  min={0}
                  placeholder="0 (if existing staff has prior advance due)"
                  value={newEmployee.openingAdvance}
                  onChange={(e) => setNewEmployee({ ...newEmployee, openingAdvance: e.target.value })}
                  className="w-full bg-amber-50/50 border border-amber-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 font-mono font-medium"
                />
              </div>

              {/* Password notice */}
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-600">
                🔒 <strong>Initial Login:</strong> Employee logs in with this password initially, and can change it anytime from their profile settings.
              </div>

              <div className="pt-4 flex items-center justify-end gap-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-sm font-semibold transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#1a73e8] hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-xs transition-colors cursor-pointer"
                >
                  Save & Add Employee
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EMPLOYEE DETAILS & EDIT MODAL */}
      {selectedEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 sm:p-7 shadow-2xl border border-slate-100 max-h-[90vh] overflow-y-auto">
            {/* Header */}
            <div className="flex items-start justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white font-bold flex items-center justify-center text-lg shadow-sm">
                  {selectedEmployee.name.charAt(0)}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-md">
                      {selectedEmployee.code}
                    </span>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold ${
                        selectedEmployee.status === "Active"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      {selectedEmployee.status}
                    </span>
                  </div>
                  <h2 className="text-xl font-bold text-slate-900 mt-0.5">{selectedEmployee.name}</h2>
                  <p className="text-xs text-slate-500">
                    {selectedEmployee.designation} • {selectedEmployee.department}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {!isEditMode ? (
                  <button
                    onClick={() => setIsEditMode(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-[#1a73e8] rounded-xl text-xs font-bold transition-colors cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" /> Edit Profile
                  </button>
                ) : (
                  <button
                    onClick={() => setIsEditMode(false)}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Cancel Edit
                  </button>
                )}
                <button
                  onClick={() => setSelectedEmployee(null)}
                  className="p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 rounded-full transition-colors cursor-pointer"
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            {/* VIEW MODE */}
            {!isEditMode ? (
              <div className="space-y-6 pt-5">
                {/* Info Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50/75 p-4 rounded-2xl border border-slate-100">
                  <div>
                    <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Phone</span>
                    <div className="text-sm font-semibold text-slate-900 mt-0.5">{selectedEmployee.phone}</div>
                  </div>
                  <div>
                    <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Email</span>
                    <div className="text-sm font-semibold text-slate-900 mt-0.5">{selectedEmployee.email}</div>
                  </div>
                  <div>
                    <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Joined Date</span>
                    <div className="text-sm font-semibold text-slate-900 mt-0.5">{selectedEmployee.joined}</div>
                  </div>
                  <div>
                    <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Employment Type</span>
                    <div className="text-sm font-semibold text-slate-900 mt-0.5">{selectedEmployee.type}</div>
                  </div>
                  <div>
                    <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Monthly Base Salary</span>
                    <div className="text-sm font-bold text-slate-900 font-mono mt-0.5">
                      ₹{selectedEmployee.baseSalary ? selectedEmployee.baseSalary.toLocaleString() : "—"}
                    </div>
                  </div>
                  <div>
                    <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Initial / Active Password</span>
                    <div className="text-sm font-mono font-bold text-indigo-700 mt-0.5 bg-indigo-50 px-2 py-0.5 rounded w-fit">
                      {selectedEmployee.initialPassword || "Emp@2026"}
                    </div>
                  </div>
                </div>

                {/* Banking */}
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                    <CreditCard className="w-4 h-4 text-slate-400" /> Banking & Payout Details
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-white p-3.5 rounded-xl border border-slate-200">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Bank A/C</span>
                      <div className="text-xs font-mono font-bold text-slate-800 mt-0.5">
                        {selectedEmployee.bankAccount || "Not Provided"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">IFSC Code</span>
                      <div className="text-xs font-mono font-bold text-slate-800 mt-0.5">
                        {selectedEmployee.bankIfsc || "Not Provided"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">UPI ID</span>
                      <div className="text-xs font-mono font-bold text-slate-800 mt-0.5">
                        {selectedEmployee.upiId || "Not Provided"}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Actions Footer */}
                <div className="flex items-center justify-between pt-4 border-t border-slate-100">
                  <button
                    onClick={() => toggleEmployeeStatus(selectedEmployee)}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                      selectedEmployee.status === "Active"
                        ? "bg-amber-50 text-amber-700 hover:bg-amber-100"
                        : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                    }`}
                  >
                    {selectedEmployee.status === "Active" ? "Deactivate Account" : "Activate Account"}
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        showToast(`Temporary password reset: "Emp@2026" sent to ${selectedEmployee.email}`);
                      }}
                      className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                    >
                      Reset Password
                    </button>
                    <button
                      onClick={() => setSelectedEmployee(null)}
                      className="px-5 py-2 bg-[#1a73e8] hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs"
                    >
                      Done
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              /* EDIT MODE */
              <form onSubmit={handleSaveEmployeeEdit} className="space-y-4 pt-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Name */}
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700">Full Name</label>
                    <input
                      type="text"
                      required
                      value={editFormData.name || ""}
                      onChange={(e) => setEditFormData({ ...editFormData, name: e.target.value })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white font-medium"
                    />
                  </div>

                  {/* Email */}
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700">Email Address</label>
                    <input
                      type="email"
                      required
                      value={editFormData.email || ""}
                      onChange={(e) => setEditFormData({ ...editFormData, email: e.target.value })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white font-medium"
                    />
                  </div>

                  {/* Department */}
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-blue-700">Department (Mandatory) *</label>
                    <select
                      required
                      value={editFormData.department || "Sales"}
                      onChange={(e) => setEditFormData({ ...editFormData, department: e.target.value })}
                      className="w-full bg-blue-50/50 border border-blue-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-bold focus:bg-white"
                    >
                      {DEPARTMENTS.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Password */}
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-indigo-700">Password</label>
                    <input
                      type="text"
                      value={editFormData.initialPassword || ""}
                      onChange={(e) => setEditFormData({ ...editFormData, initialPassword: e.target.value })}
                      className="w-full bg-indigo-50/50 border border-indigo-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-mono font-bold focus:bg-white"
                    />
                  </div>

                  {/* Designation */}
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700">Designation</label>
                    <input
                      type="text"
                      value={editFormData.designation || ""}
                      onChange={(e) => setEditFormData({ ...editFormData, designation: e.target.value })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white font-medium"
                    />
                  </div>

                  {/* Phone */}
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700">Phone</label>
                    <input
                      type="tel"
                      value={editFormData.phone || ""}
                      onChange={(e) => setEditFormData({ ...editFormData, phone: e.target.value })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white font-medium"
                    />
                  </div>

                  {/* Monthly Base Salary */}
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700">Monthly Base Salary (₹)</label>
                    <input
                      type="number"
                      value={editFormData.baseSalary || ""}
                      onChange={(e) => setEditFormData({ ...editFormData, baseSalary: Number(e.target.value) })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white font-mono font-medium"
                    />
                  </div>

                  {/* Status */}
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700">Status</label>
                    <select
                      value={editFormData.status || "Active"}
                      onChange={(e) => setEditFormData({ ...editFormData, status: e.target.value as "Active" | "Inactive" })}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white font-medium"
                    >
                      <option value="Active">Active</option>
                      <option value="Inactive">Inactive</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsEditMode(false)}
                    className="px-4 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="flex items-center gap-1.5 px-5 py-2 bg-[#1a73e8] hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer"
                  >
                    <Save className="w-4 h-4" /> Save Changes
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
      {/* ON-DEMAND LIVE GPS TRACKING & FREE GOOGLE MAP MODAL */}
      {trackingEmployee && (() => {
        const emp = trackingEmployee;
        const empCodeUpper = (emp.code || "").trim().toUpperCase();
        const currentStore = storeData || getCRMStore();
        const live = getEmployeeLiveStatus(currentStore, emp.code, emp.name);
        const isCheckedIn = live.isOnDuty;
        const activeSess =
          remoteLocStatus?.activeSession || currentStore.activeSessions?.[empCodeUpper];
        const remoteLoc =
          remoteLocStatus?.liveLocation || remoteLocStatus?.lastKnownLocation || null;
        const empLat = remoteLoc?.lat ?? live.latitude;
        const empLng = remoteLoc?.lng ?? live.longitude;
        const empAcc = remoteLoc?.accuracy ?? live.accuracyM;
        const capturedAt = remoteLoc?.capturedAt || live.lastLocationCapturedAt;
        const distM = remoteLoc?.distanceM ?? live.distanceM;
        const isFreshPing = Boolean(remoteLocStatus?.liveLocation);
        const isIdle = inactiveCodesSet.has(empCodeUpper);

        return (
          <div className="fixed inset-0 z-100 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
            <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-100 max-h-[92vh] overflow-y-auto space-y-4">
              {/* Header */}
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-blue-100 text-blue-700 flex items-center justify-center font-bold shadow-2xs">
                    <MapPin size={20} />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      {lang === "hi" ? "ऑन-डिमांड लाइव लोकेशन" : "On-Demand Location Tracking"}
                    </h3>
                    <p className="text-xs text-slate-500 font-mono">
                      {emp.name} ({emp.code}) • {emp.designation || emp.department}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTrackingEmployee(null)}
                  className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer transition-colors"
                >
                  <X size={18} />
                </button>
              </div>

              {/* On-Demand Ping Status Banner */}
              {trackPingLoading ? (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-2xl text-xs text-blue-900 flex items-center gap-2.5">
                  <RefreshCw size={15} className="text-blue-600 animate-spin shrink-0" />
                  <div>
                    <p className="font-bold">
                      {lang === "hi"
                        ? "कर्मचारी के डिवाइस से ताज़ा GPS पिंग किया जा रहा है..."
                        : "Pinging employee device for fresh live GPS..."}
                    </p>
                    <p className="text-[11px] text-blue-700 mt-0.5">
                      {trackPushQueued > 0
                        ? (lang === "hi"
                            ? `🔔 बैकग्राउंड पुश अलर्ट भेजा गया (${trackPushQueued} डिवाइस)। ऐप रिस्पॉन्स की प्रतीक्षा है...`
                            : `🔔 Web Push wake-up sent (${trackPushQueued} subscription). Waiting for device GPS...`)
                        : (lang === "hi"
                            ? "सक्रिय ऐप से रिस्पॉन्स की प्रतीक्षा है (कोई बैकग्राउंड ट्रैकिंग नहीं)..."
                            : "Waiting for active employee app response (no background tracking)...")}
                    </p>
                  </div>
                </div>
              ) : isFreshPing ? (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-900 flex items-center gap-2">
                  <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                  <span className="font-bold">
                    {lang === "hi"
                      ? "✓ डिवाइस से अभी लाइव GPS प्राप्त हुआ!"
                      : "✓ Fresh live GPS received from employee device!"}
                  </span>
                </div>
              ) : (trackTimedOut || trackError) ? (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-start gap-2">
                  <AlertCircle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">
                      {trackError ||
                        (lang === "hi"
                          ? "फोन से तुरंत रिस्पॉन्स नहीं मिला (स्क्रीन लॉक / ऑफलाइन / GPS बंद)।"
                          : "Device did not respond to live ping (screen locked, offline, or GPS denied).")}
                    </p>
                    {empLat != null && empLng != null && (
                      <p className="text-[11px] text-amber-800 mt-0.5">
                        {lang === "hi"
                          ? "नीचे अंतिम ज्ञात लोकेशन (Last Known GPS) दिखाई जा रही है।"
                          : "Showing last known recorded GPS location below."}
                      </p>
                    )}
                  </div>
                </div>
              ) : null}

              {/* Status, Attendance & Device Lock Info */}
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    {lang === "hi" ? "ड्यूटी स्थिति" : "DUTY STATUS"}
                  </span>
                  <div className="flex items-center gap-1.5 font-bold">
                    {isCheckedIn ? (
                      <>
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                        <span className="text-emerald-700">
                          {live.isOnBreak
                            ? (lang === "hi" ? "ब्रेक पर (On Break)" : "On Break")
                            : (lang === "hi" ? "कार्यरत (Active on Duty)" : "Active on Duty")}
                        </span>
                      </>
                    ) : activeSess ? (
                      <>
                        <span className="w-2 h-2 rounded-full bg-indigo-500" />
                        <span className="text-indigo-700">
                          {lang === "hi" ? "लॉगिन (चेक-इन नहीं)" : "Logged In (Not Checked In)"}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="w-2 h-2 rounded-full bg-slate-400" />
                        <span className="text-slate-500">
                          {lang === "hi" ? "ऑफलाइन (Offline)" : "Offline (Logged Out)"}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    {lang === "hi" ? "चेक-इन:" : "Check-In:"} {isCheckedIn ? live.checkInTime : "—"}
                  </div>
                </div>

                <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    {lang === "hi" ? "डिवाइस लॉक स्थिति" : "DEVICE LOCK"}
                  </span>
                  {activeSess ? (
                    <div className="space-y-1.5">
                      <div className="font-bold text-indigo-700 flex items-center gap-1">
                        <Lock size={12} />
                        <span>{activeSess.deviceName || "Mobile Phone"}</span>
                      </div>
                      <button
                        type="button"
                        disabled={unlockingCode === empCodeUpper}
                        onClick={() => void handleForceUnlockDevice(emp)}
                        className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded-lg text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Unlock size={10} />
                        <span>{lang === "hi" ? "फ़ोर्स अनलॉक" : "Force Unlock"}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="text-slate-500 font-semibold">
                      {lang === "hi" ? "कोई सक्रिय लॉक नहीं" : "Unlocked / Logged Out"}
                    </div>
                  )}
                </div>
              </div>

              {/* Idle Alert if 2h+ no activity */}
              {isIdle && (
                <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-xs text-amber-900 flex items-start gap-2">
                  <AlertCircle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <strong className="font-bold">
                      {lang === "hi" ? "⚠️ कार्य निष्क्रियता चेतावनी (Inactive on Duty):" : "⚠️ Inactive on Duty Alert:"}
                    </strong>
                    <p className="text-[11px] text-amber-800 mt-0.5">
                      {lang === "hi"
                        ? "यह कर्मचारी चेक-इन है लेकिन पिछले 2 घंटे से कोई टास्क या आर्डर एक्टिविटी दर्ज नहीं हुई है।"
                        : "This employee is checked in but has logged no task or order activity for 2+ hours."}
                    </p>
                  </div>
                </div>
              )}

              {/* Location & Map Display (Strict Real Coordinates Only - No Shop Fallback) */}
              {empLat != null && empLng != null ? (
                <div className="space-y-3">
                  {/* Distance & GPS Reading Details */}
                  <div className="p-3 bg-blue-50/70 border border-blue-200/80 rounded-2xl text-xs space-y-1">
                    <div className="flex items-center justify-between text-blue-900 font-semibold">
                      <span>{lang === "hi" ? "दुकान से दूरी:" : "Distance from Shop:"}</span>
                      <strong className="font-mono font-bold text-blue-800">
                        {distM != null
                          ? distM <= 15
                            ? (lang === "hi" ? `दुकान परिसर (${distM}m)` : `Shop Premises (${distM}m)`)
                            : `${distM}m away`
                          : "—"}
                      </strong>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-blue-700">
                      <span>GPS Coordinates:</span>
                      <span className="font-mono">{empLat.toFixed(6)}, {empLng.toFixed(6)}</span>
                    </div>
                    <div className="text-[10px] text-blue-600 pt-0.5 border-t border-blue-100 flex items-center justify-between gap-2">
                      <span>
                        {isFreshPing
                          ? (lang === "hi" ? "माध्यम: लाइव डिवाइस पिंग" : "Source: Live On-Demand Ping")
                          : `${lang === "hi" ? "माध्यम:" : "Source:"} ${remoteLoc?.source || live.lastActivityDescription || "Recorded GPS"}`}
                        {capturedAt ? ` • ${capturedAt.includes("T") ? new Date(capturedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : capturedAt}` : ""}
                      </span>
                      <span>{empAcc != null ? `±${Math.round(empAcc)}m` : "Accuracy N/A"}</span>
                    </div>
                  </div>

                  {/* FREE Google Maps Iframe Embed */}
                  <div className="overflow-hidden rounded-2xl border border-slate-200 shadow-inner bg-slate-100">
                    <iframe
                      title="Google Maps Embed View"
                      width="100%"
                      height="250"
                      style={{ border: 0 }}
                      loading="lazy"
                      src={`https://maps.google.com/maps?q=${empLat},${empLng}&hl=${lang === "hi" ? "hi" : "en"}&z=16&output=embed`}
                    />
                  </div>

                  {/* 1-Tap Universal Google Maps Navigation Button */}
                  <a
                    href={`https://www.google.com/maps?q=${empLat},${empLng}`}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-xs cursor-pointer text-center"
                  >
                    <Navigation size={14} />
                    <span>
                      {lang === "hi"
                        ? "🚀 गूगल मैप्स में खोलें (Live Directions)"
                        : "🚀 Open in Google Maps (Live Navigation)"}
                    </span>
                  </a>
                </div>
              ) : (
                /* Honest Empty State (Never Fake Shop Pin) */
                <div className="p-8 text-center bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                    <MapPin size={24} />
                  </div>
                  <h4 className="font-bold text-slate-800 text-xs sm:text-sm">
                    {lang === "hi" ? "कोई GPS निर्देशांक उपलब्ध नहीं है" : "No GPS Coordinates Available"}
                  </h4>
                  <p className="text-xs text-slate-500 max-w-xs mx-auto">
                    {lang === "hi"
                      ? "इस कर्मचारी से अभी कोई वास्तविक GPS लोकेशन प्राप्त नहीं हुई है (जैसे बिना GPS के QR चेक-इन या ऐप बंद/लोकेशन अनुमति अस्वीकृत)।"
                      : "No real GPS reading has been captured yet (e.g., QR check-in without GPS, offline device, or location permission denied). Shop coordinates are never shown as fake staff GPS."}
                  </p>
                </div>
              )}

              {/* Footer Actions */}
              <div className="pt-2 flex items-center justify-between border-t border-slate-100 gap-2">
                <button
                  type="button"
                  disabled={trackPingLoading}
                  onClick={() => startOnDemandTrack(emp)}
                  className="px-4 py-2 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 text-blue-700 border border-blue-200 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw size={13} className={trackPingLoading ? "animate-spin" : ""} />
                  <span>{lang === "hi" ? "पुनः पिंग करें" : "Re-Ping GPS"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTrackingEmployee(null)}
                  className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  {lang === "hi" ? "बंद करें" : "Close"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

    </div>
  );
}
