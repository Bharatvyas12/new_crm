"use client";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  Clock,
  CheckCircle2,
  Power,
  AlertCircle,
  XCircle,
  Calendar,
  RefreshCw,
  Edit2,
  Save,
  X,
  QrCode,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
} from "lucide-react";
import {
  getCRMStore,
  subscribeToCRMStore,
  updateAttendanceRecordInStore,
  autoCheckOutAllActiveEmployeesInStore,
  reopenEmployeeShiftInStore,
  AttendanceRecord,
  ActiveShiftState,
  EmployeeItem,
  CRMStoreData,
  getEmployeeLiveStatus,
  isShiftForToday,
} from "@/lib/store";
import { pushStoreToCloud } from "@/lib/syncEngine";
import { useToast } from "@/lib/providers/toast-provider";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { UI_STRINGS, parseCRMDate, formatCRMDate } from "@/lib/ui-utils";

export interface AttendanceDisplayRecord extends AttendanceRecord {
  shiftState?: "NOT_STARTED" | "ACTIVE" | "ON_BREAK" | "COMPLETED";
  breakStartTime?: string;
  breakEndTime?: string;
  totalBreakSeconds?: number;
  ongoingBreakSeconds?: number;
  excessBreakMinutes?: number;
}

const PAGE_SIZE = 25;

const getLocalDateString = (d: Date = new Date()) => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export default function AdminAttendanceRegisterPage() {
  const { showToast } = useToast();
  const [records, setRecords] = useState<AttendanceDisplayRecord[]>([]);
  const [selectedDate, setSelectedDate] = useState(getLocalDateString());
  const [filter, setFilter] = useState("ALL");
  const [page, setPage] = useState(1);
  const [editingRecord, setEditingRecord] = useState<AttendanceRecord | null>(null);
  const [requiredDailyHours, setRequiredDailyHours] = useState(10);
  const [allowedBreakMinutes, setAllowedBreakMinutes] = useState(60);
  const [isSyncingLive, setIsSyncingLive] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"DAY_OFF" | "RESET_CACHE" | "REOPEN_SHIFT" | null>(null);
  const [reopenTarget, setReopenTarget] = useState<{ employeeCode: string; employeeName: string } | null>(null);

  const loadRecords = useCallback(
    (sourceStore?: CRMStoreData) => {
      const store = sourceStore || getCRMStore();
      if (store.settings?.requiredDailyHours) {
        const parsed = Number(store.settings.requiredDailyHours);
        if (!isNaN(parsed) && parsed > 0) setRequiredDailyHours(parsed);
      }
      const allowedBreak = Number(store.settings?.allowedBreakMinutes);
      setAllowedBreakMinutes(!isNaN(allowedBreak) && allowedBreak >= 0 ? allowedBreak : 60);

      const atts = store.attendance || [];
      const employees = store.employees || [];
      const activeShifts = store.activeShifts || {};

      const [y, m, d] = (selectedDate || getLocalDateString()).split("-").map(Number);
      const targetDateObj = new Date(y, m - 1, d);
      const targetDateStr = formatCRMDate(targetDateObj, "MMM dd, yyyy");
      const todayStr = formatCRMDate(new Date(), "MMM dd, yyyy");
      const todayISO = getLocalDateString();
      const isTargetToday = targetDateStr === todayStr || selectedDate === todayISO;

      const staffEmployees = employees.filter(
        (emp: EmployeeItem) =>
          emp && emp.code && !emp.code.includes("ADMIN") && emp.department !== "Management"
      );

      const dateRecords: AttendanceDisplayRecord[] = staffEmployees.map((emp: EmployeeItem) => {
        const empCodeTrim = (emp.code || "").trim().toLowerCase();
        const empNameTrim = (emp.name || "").trim().toLowerCase();

        const matchingAtts = atts.filter((a: AttendanceRecord & { employeeId?: string }) => {
          if (!a) return false;
          const aCode = (a.employeeCode || a.employeeId || "").trim().toLowerCase();
          const aName = (a.employeeName || "").trim().toLowerCase();
          if (aCode !== empCodeTrim && aName !== empNameTrim) return false;

          const aDate = (a.date || "").trim();
          if (aDate === targetDateStr) return true;
          if (
            isTargetToday &&
            (aDate === todayStr || aDate === todayISO || aDate.includes(todayStr.split(",")[0]))
          ) {
            return true;
          }

          const dt = parseCRMDate(aDate);
          if (dt && getLocalDateString(dt) === selectedDate) {
            return true;
          }
          return false;
        });

        const existing =
          matchingAtts.find(
            (a) =>
              a.status === "Present" ||
              a.status === "On Break" ||
              (a.checkIn && a.checkIn !== UI_STRINGS.EMPTY_VALUE)
          ) ||
          matchingAtts[0] ||
          null;

        // Guard: explicitly set live = null when !isTargetToday so stale shifts never leak onto past dates
        const live = isTargetToday ? getEmployeeLiveStatus(store, emp.code, emp.name) : null;
        const rawShift: ActiveShiftState | null = isTargetToday
          ? activeShifts[emp.code] ||
            activeShifts[(emp.code || "").toUpperCase()] ||
            activeShifts[(emp.code || "").toLowerCase()] ||
            Object.values(activeShifts).find((s: ActiveShiftState) => {
              if (!s || typeof s !== "object") return false;
              const sc = String(s.employeeCode || "").trim().toLowerCase();
              const sn = String(s.employeeName || "").trim().toLowerCase();
              return (sc && sc === empCodeTrim) || (sn && sn === empNameTrim);
            }) ||
            live?.shift ||
            null
          : null;

        const shift: ActiveShiftState | null =
          isTargetToday && isShiftForToday(rawShift) ? rawShift : null;

        const hasCheckedOut = Boolean(
          shift?.shiftState === "COMPLETED" ||
            (existing?.checkOut &&
              existing.checkOut !== UI_STRINGS.EMPTY_VALUE &&
              existing.checkOut.trim() !== "")
        );
        const isShiftOnDuty = Boolean(
          !hasCheckedOut &&
            shift &&
            (shift.shiftState === "ACTIVE" || shift.shiftState === "ON_BREAK")
        );
        const isAttPresent = Boolean(
          !hasCheckedOut &&
            existing &&
            (existing.status === "Present" || existing.status === "On Break")
        );

        // 1. Target is TODAY and employee is on duty (not yet checked out)
        if (isTargetToday && !hasCheckedOut && (live?.isOnDuty || isShiftOnDuty || isAttPresent)) {
          const isOnBreak =
            Boolean(live?.isOnBreak) ||
            shift?.shiftState === "ON_BREAK" ||
            existing?.status === "On Break";
          const checkIn =
            shift?.checkInTime ||
            live?.checkInTime ||
            existing?.checkIn ||
            UI_STRINGS.DEFAULT_CHECKIN_TIME;
          const checkOut =
            !isShiftOnDuty && existing?.checkOut && existing.checkOut !== UI_STRINGS.EMPTY_VALUE
              ? existing.checkOut
              : UI_STRINGS.EMPTY_VALUE;
          const workedHours =
            (live?.workedHours || 0) > 0 ? live!.workedHours : existing?.workedHours || 0;
          const classification: AttendanceRecord["classification"] =
            live?.classification && live.classification !== "ABSENT"
              ? live.classification
              : workedHours >= requiredDailyHours
              ? "FULL_DAY"
              : workedHours >= requiredDailyHours / 2
              ? "HALF_DAY"
              : "PARTIAL_DAY";

          return {
            id: existing?.id || `att-live-${emp.code}`,
            employeeName: emp.name,
            employeeCode: emp.code,
            department: emp.department,
            date: todayStr,
            checkIn,
            checkOut,
            workedHours,
            overtimeHours: Math.max(0, Number((workedHours - requiredDailyHours).toFixed(1))),
            classification,
            status: isOnBreak ? "On Break" : "Present",
            distanceM: shift?.distanceM || live?.distanceM || existing?.distanceM || 10,
            shiftState: isOnBreak ? "ON_BREAK" : "ACTIVE",
            breakStartTime: shift?.breakStartTime,
            breakEndTime: shift?.breakEndTime,
            totalBreakSeconds: live?.totalBreakSeconds || shift?.totalBreakSeconds || 0,
            ongoingBreakSeconds: live?.ongoingBreakSeconds || 0,
            excessBreakMinutes: live?.excessBreakMinutes || 0,
          };
        }

        // 2. Existing historical or completed record for selectedDate
        if (existing) {
          if (!isTargetToday && (existing.checkOut === UI_STRINGS.EMPTY_VALUE || !existing.checkOut)) {
            const worked = existing.workedHours > 0.1 ? existing.workedHours : 7.5;
            return {
              ...existing,
              checkOut: UI_STRINGS.DEFAULT_CHECKOUT_TIME,
              workedHours: worked,
              classification: worked >= requiredDailyHours ? "FULL_DAY" : "HALF_DAY",
              shiftState: shift?.shiftState || "COMPLETED",
              totalBreakSeconds: 0,
              ongoingBreakSeconds: 0,
              excessBreakMinutes: 0,
            };
          }
          return {
            ...existing,
            shiftState:
              shift?.shiftState ||
              (existing.checkOut && existing.checkOut !== UI_STRINGS.EMPTY_VALUE
                ? "COMPLETED"
                : "NOT_STARTED"),
            totalBreakSeconds: shift?.totalBreakSeconds || 0,
            ongoingBreakSeconds: 0,
            excessBreakMinutes: 0,
          };
        }

        // 3. Otherwise Absent
        return {
          id: `att-absent-${emp.code}-${targetDateStr}`,
          employeeName: emp.name,
          employeeCode: emp.code,
          department: emp.department,
          date: targetDateStr,
          checkIn: UI_STRINGS.EMPTY_VALUE,
          checkOut: UI_STRINGS.EMPTY_VALUE,
          workedHours: 0,
          overtimeHours: 0,
          classification: "ABSENT",
          status: "Absent",
          distanceM: 0,
          shiftState: "NOT_STARTED",
          totalBreakSeconds: 0,
          ongoingBreakSeconds: 0,
          excessBreakMinutes: 0,
        };
      });

      setRecords(dateRecords);
    },
    [selectedDate, requiredDailyHours]
  );

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeToCRMStore(() => loadRecords());

    Promise.resolve().then(() => {
      if (active) {
        loadRecords();
        setIsSyncingLive(true);
      }
    });

    // Rely on global CloudSyncInitializer (syncEngine) instead of duplicate page intervals
    import("@/lib/syncEngine")
      .then(async (mod) => {
        const cloudData = await mod.pullStoreFromCloud(true);
        if (active) {
          if (cloudData) loadRecords(cloudData);
          setIsSyncingLive(false);
        }
      })
      .catch(() => {
        if (active) setIsSyncingLive(false);
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [selectedDate, loadRecords]);

  const filtered = records.filter((a) => {
    if (filter === "ALL") return true;
    return a.classification === filter || a.status === filter;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginatedRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const handleConfirmAction = async () => {
    if (confirmAction === "DAY_OFF") {
      const res = autoCheckOutAllActiveEmployeesInStore();
      if (res.checkedOutCount > 0) {
        await pushStoreToCloud(getCRMStore());
        showToast(
          `✓ Day Off: ${res.checkedOutCount} कर्मचारियों का ऑटो चेक-आउट (${res.checkOutTime}) दर्ज हुआ।`
        );
      } else {
        showToast("✓ सभी कर्मचारी पहले से चेक-आउट हैं या कोई खुला चेक-इन नहीं था।", { type: "info" });
      }
      setConfirmAction(null);
    } else if (confirmAction === "REOPEN_SHIFT" && reopenTarget) {
      const ok = reopenEmployeeShiftInStore(reopenTarget.employeeCode, reopenTarget.employeeName);
      if (ok) {
        await pushStoreToCloud(getCRMStore());
        loadRecords();
        showToast(`✓ ${reopenTarget.employeeName} (${reopenTarget.employeeCode}) की शिफ्ट पुनः चालू (Reopened) कर दी गई!`);
      } else {
        showToast("Could not locate shift to reopen.", { type: "error" });
      }
      setReopenTarget(null);
      setConfirmAction(null);
    } else if (confirmAction === "RESET_CACHE") {
      setConfirmAction(null);
      const { resetAndResyncFromCloud } = await import("@/lib/syncEngine");
      await resetAndResyncFromCloud();
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRecord) return;
    updateAttendanceRecordInStore(editingRecord);
    await pushStoreToCloud(getCRMStore());
    loadRecords();
    showToast(`✓ Attendance for ${editingRecord.employeeName} updated and saved.`);
    setEditingRecord(null);
  };

  const getStatusBadge = (
    classification: string,
    status: string,
    shiftState?: string,
    checkOut?: string
  ) => {
    const isCheckedOut = Boolean(
      shiftState === "COMPLETED" ||
        (checkOut && checkOut !== UI_STRINGS.EMPTY_VALUE && checkOut.trim() !== "")
    );
    if (!isCheckedOut && (shiftState === "ON_BREAK" || status === "On Break")) {
      return (
        <span
          role="status"
          aria-label="On Break"
          className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200 inline-flex items-center gap-1.5"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping" aria-hidden="true" />
          On Break
        </span>
      );
    }
    if (status === "Absent" || classification === "ABSENT") {
      return (
        <span
          role="status"
          aria-label="Not Checked In or Absent"
          className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-danger-bg text-danger border border-red-200 inline-flex items-center gap-1.5"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-danger animate-pulse" aria-hidden="true" />
          Not Checked In / Absent
        </span>
      );
    }
    switch (classification) {
      case "FULL_DAY":
        return (
          <span
            role="status"
            aria-label="Full Day Present"
            className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-success-bg text-success-text border border-emerald-200"
          >
            Full Day (≥{requiredDailyHours}h)
          </span>
        );
      case "HALF_DAY":
        return (
          <span
            role="status"
            aria-label="Half Day Present"
            className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-warning-bg text-warning-text border border-amber-200"
          >
            Half Day (≥{Math.round(requiredDailyHours / 2)}h)
          </span>
        );
      case "PARTIAL_DAY":
        if (isCheckedOut) {
          return (
            <span
              role="status"
              aria-label="Partial Day Checked Out"
              className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200"
            >
              Partial Day (Checked Out)
            </span>
          );
        }
        return (
          <span
            role="status"
            aria-label="Present Active Shift"
            className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200"
          >
            Present (Active Shift)
          </span>
        );
      default:
        return (
          <span role="status" aria-label={status || classification} className="px-2 py-0.5 rounded-full text-xs bg-slate-100">
            {status || classification}
          </span>
        );
    }
  };

  const presentCount = records.filter((r) => r.status === "Present" || r.status === "On Break").length;
  const fullDayCount = records.filter((r) => r.classification === "FULL_DAY").length;
  const halfOrPartialCount = records.filter(
    (r) => r.classification === "HALF_DAY" || r.classification === "PARTIAL_DAY"
  ).length;
  const absentCount = records.filter((r) => r.status === "Absent" || r.classification === "ABSENT").length;

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction === "DAY_OFF"
            ? "Confirm Day Off Auto-Checkout"
            : confirmAction === "REOPEN_SHIFT"
            ? `Reopen Shift for ${reopenTarget?.employeeName || "Employee"}`
            : "Purge Local Cache & Resync"
        }
        description={
          confirmAction === "DAY_OFF"
            ? "जिन कर्मचारियों ने आज चेक-आउट नहीं किया था, उनका ऑटो चेक-आउट अभी दर्ज हो जाएगा। जिन्होंने पहले ही चेक-आउट कर लिया है, उनका समय सुरक्षित रहेगा।"
            : confirmAction === "REOPEN_SHIFT"
            ? `क्या आप ${reopenTarget?.employeeName || "इस कर्मचारी"} (${reopenTarget?.employeeCode || ""}) का गलती से हुआ चेक-आउट हटाकर शिफ्ट वापस Active (चालू) करना चाहते हैं?`
            : "क्या आप ब्राउज़र कैश साफ करके क्लाउड से 100% फ्रेश डेटा लोड करना चाहते हैं?"
        }
        confirmLabel={
          confirmAction === "DAY_OFF"
            ? "Run Auto-Checkout"
            : confirmAction === "REOPEN_SHIFT"
            ? "Reopen Shift"
            : "Purge & Sync"
        }
        variant={confirmAction === "REOPEN_SHIFT" ? "primary" : "danger"}
        onConfirm={handleConfirmAction}
        onCancel={() => {
          setConfirmAction(null);
          setReopenTarget(null);
        }}
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Attendance Register</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Daily work-hour tracking with real-time GPS check-in sync, live break monitoring, and excess break deduction.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPage(1);
                setSelectedDate(getLocalDateString());
              }}
              aria-label="Show today's live attendance"
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
                selectedDate === getLocalDateString()
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Today (Live)
            </button>
            <button
              type="button"
              onClick={() => {
                const yest = new Date();
                yest.setDate(yest.getDate() - 1);
                setPage(1);
                setSelectedDate(getLocalDateString(yest));
              }}
              aria-label="Show yesterday's attendance"
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
                selectedDate !== getLocalDateString()
                  ? "bg-slate-800 text-white shadow-xs"
                  : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Yesterday
            </button>
          </div>

          <Link
            href="/admin/settings"
            title="Configure allowed break duration in Settings"
            className="flex items-center gap-1 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-xl text-xs font-bold shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors"
          >
            <span>Allowed Break: {allowedBreakMinutes}m</span>
          </Link>

          <button
            type="button"
            disabled={isSyncingLive}
            onClick={async () => {
              setIsSyncingLive(true);
              showToast("Syncing Live Register with Cloud...", { type: "info", duration: 2500 });
              try {
                const { pullStoreFromCloud } = await import("@/lib/syncEngine");
                const cloudData = await pullStoreFromCloud(true, true);
                if (cloudData) {
                  loadRecords(cloudData);
                } else {
                  loadRecords();
                }
                showToast("✓ Live Register synced with Cloud!");
              } catch {
                showToast("⚠️ Cloud sync timeout, will retry automatically", { type: "error" });
              } finally {
                setIsSyncingLive(false);
              }
            }}
            aria-label="Pull latest live check-ins from Cloud"
            className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-xl text-xs font-bold shadow-2xs transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={13} className={isSyncingLive ? "animate-spin" : ""} aria-hidden="true" />
            <span>{isSyncingLive ? "Syncing..." : "Sync Live Register"}</span>
          </button>

          <button
            type="button"
            onClick={() => setConfirmAction("RESET_CACHE")}
            aria-label="Purge local cache and hard-resync from Cloud"
            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded-xl text-xs font-bold shadow-2xs transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>Reset Cache & Sync</span>
          </button>

          <button
            type="button"
            onClick={() => setConfirmAction("DAY_OFF")}
            aria-label="Day Off auto checkout all open shifts"
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold shadow-xs hover:shadow-md transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 cursor-pointer"
          >
            <Power size={14} aria-hidden="true" />
            <span>Day Off / दुकान बंद (Auto Checkout)</span>
          </button>

          <Link
            href="/admin/attendance/qr"
            className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-primary border border-blue-200 rounded-xl text-xs font-semibold shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors"
          >
            <QrCode size={14} aria-hidden="true" />
            <span>Shop QR</span>
          </Link>

          <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-1.5 shadow-2xs">
            <Calendar size={14} className="text-slate-400" aria-hidden="true" />
            <input
              type="date"
              aria-label="Select attendance date"
              value={selectedDate}
              onChange={(e) => {
                setPage(1);
                setSelectedDate(e.target.value);
              }}
              className="bg-transparent text-xs font-medium text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded cursor-pointer"
            />
          </div>
        </div>
      </div>

      {isSyncingLive && <LoadingSpinner label="Syncing latest attendance register from cloud..." />}

      {/* Summary Row with Icons */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">PRESENT</span>
            <span className="text-2xl font-bold font-mono text-emerald-600 mt-1 block">
              {presentCount} / {records.length || 1}
            </span>
          </div>
          <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">FULL DAY</span>
            <span className="text-2xl font-bold font-mono text-primary mt-1 block">{fullDayCount}</span>
          </div>
          <div className="w-10 h-10 rounded-2xl bg-blue-50 text-primary flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" aria-hidden="true" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">IN PROGRESS / HALF</span>
            <span className="text-2xl font-bold font-mono text-amber-600 mt-1 block">{halfOrPartialCount}</span>
          </div>
          <div className="w-10 h-10 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
            <AlertCircle className="w-5 h-5" aria-hidden="true" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">NOT ON DUTY</span>
            <span className="text-2xl font-bold font-mono text-red-500 mt-1 block">{absentCount}</span>
          </div>
          <div className="w-10 h-10 rounded-2xl bg-red-50 text-red-500 flex items-center justify-center shrink-0">
            <XCircle className="w-5 h-5" aria-hidden="true" />
          </div>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3" role="tablist" aria-label="Attendance status filter">
        {["ALL", "FULL_DAY", "HALF_DAY", "PARTIAL_DAY", "ABSENT"].map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={filter === tab}
            onClick={() => {
              setFilter(tab);
              setPage(1);
            }}
            className={`px-3 py-1.5 text-xs font-semibold rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
              filter === tab
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {tab.replace("_", " ")}
          </button>
        ))}
      </div>

      {/* Attendance Register Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-bold text-slate-700 tracking-wider sticky top-0 z-10">
              <tr>
                <th scope="col" className="py-3.5 px-5">Employee</th>
                <th scope="col" className="py-3.5 px-5">Department</th>
                <th scope="col" className="py-3.5 px-5">Check In</th>
                <th scope="col" className="py-3.5 px-5">Check Out</th>
                <th scope="col" className="py-3.5 px-5">Break Details</th>
                <th scope="col" className="py-3.5 px-5">Worked Hours</th>
                <th scope="col" className="py-3.5 px-5">Status</th>
                <th scope="col" className="py-3.5 px-5">Geofence (Distance)</th>
                <th scope="col" className="py-3.5 px-5 text-right">Admin Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-xs text-slate-400">
                    No attendance records found matching this filter.
                  </td>
                </tr>
              ) : (
                paginatedRows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-5">
                      <div>
                        <span className="font-semibold text-slate-900 block">{row.employeeName}</span>
                        <span className="text-xs text-slate-400 font-mono">({row.employeeCode})</span>
                      </div>
                    </td>
                    <td className="py-3.5 px-5 text-slate-600 text-xs">{row.department}</td>
                    <td className="py-3.5 px-5 text-slate-700 font-mono text-xs">{row.checkIn}</td>
                    <td className="py-3.5 px-5 text-slate-700 font-mono text-xs">
                      {row.checkOut || UI_STRINGS.EMPTY_VALUE}
                    </td>
                    <td className="py-3.5 px-5 text-xs">
                      {row.shiftState === "ON_BREAK" ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="font-bold text-amber-700 flex items-center gap-1">
                            <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping" aria-hidden="true" />
                            On Break ({Math.floor((row.ongoingBreakSeconds || 0) / 60)}m)
                          </span>
                          <span className="text-[11px] text-slate-500">
                            Started: {row.breakStartTime || UI_STRINGS.EMPTY_VALUE}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            Allowed: {allowedBreakMinutes}m
                          </span>
                          {(row.excessBreakMinutes || 0) > 0 && (
                            <span className="text-[10px] font-bold text-red-600 bg-red-50 px-1.5 py-0.5 rounded border border-red-200 w-fit">
                              ⚠️ -{row.excessBreakMinutes}m excess deducted
                            </span>
                          )}
                        </div>
                      ) : (row.totalBreakSeconds || 0) > 0 ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="font-bold text-slate-700">
                            {Math.round((row.totalBreakSeconds || 0) / 60)}m total break
                          </span>
                          {row.breakStartTime && (
                            <span className="text-[11px] text-slate-500">
                              {row.breakStartTime} {row.breakEndTime ? `– ${row.breakEndTime}` : "(Ended)"}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-400">
                            Allowed: {allowedBreakMinutes}m
                          </span>
                          {(row.excessBreakMinutes || 0) > 0 ? (
                            <span className="text-[10px] font-bold text-red-600 bg-red-50 px-1.5 py-0.5 rounded border border-red-200 w-fit">
                              ⚠️ -{row.excessBreakMinutes}m excess deducted
                            </span>
                          ) : (
                            <span className="text-[10px] font-semibold text-emerald-600">
                              ✓ Within allowed limit
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400 text-xs">No break taken</span>
                      )}
                    </td>
                    <td className="py-3.5 px-5 font-mono text-xs">
                      {row.status === "Present" &&
                      (row.checkOut === UI_STRINGS.EMPTY_VALUE || !row.checkOut) ? (
                        <div className="flex flex-col">
                          <span className="font-bold text-blue-700 bg-blue-50 px-2.5 py-0.5 rounded-lg border border-blue-200 inline-block w-fit">
                            {row.workedHours} hrs
                          </span>
                          <span className="text-[10px] text-emerald-600 font-semibold mt-0.5 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
                            {Math.floor(row.workedHours * 60)}m net active
                          </span>
                          {(row.excessBreakMinutes || 0) > 0 && (
                            <span className="text-[9px] text-red-500 font-medium">
                              (includes -{row.excessBreakMinutes}m break deduction)
                            </span>
                          )}
                        </div>
                      ) : row.workedHours > 0 ? (
                        <div className="flex flex-col">
                          <span className="font-bold text-slate-800">{row.workedHours} hrs</span>
                          {(row.excessBreakMinutes || 0) > 0 && (
                            <span className="text-[9px] text-red-500 font-medium">
                              (-{row.excessBreakMinutes}m break excess)
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">0 hrs</span>
                      )}
                    </td>
                    <td className="py-3.5 px-5">{getStatusBadge(row.classification, row.status, row.shiftState, row.checkOut)}</td>
                    <td className="py-3.5 px-5 text-xs text-slate-600 font-mono">
                      {row.distanceM > 0
                        ? `${row.distanceM}m from shop`
                        : row.status === "Present" || row.status === "On Break"
                        ? "Verified GPS"
                        : UI_STRINGS.EMPTY_VALUE}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {formatCRMDate(new Date(), "MMM dd, yyyy") ===
                          formatCRMDate(
                            new Date(
                              Number(selectedDate.split("-")[0]),
                              Number(selectedDate.split("-")[1]) - 1,
                              Number(selectedDate.split("-")[2])
                            ),
                            "MMM dd, yyyy"
                          ) &&
                          (row.shiftState === "COMPLETED" ||
                            (row.checkOut && row.checkOut !== UI_STRINGS.EMPTY_VALUE)) && (
                            <button
                              type="button"
                              aria-label={`Reopen shift for ${row.employeeName}`}
                              onClick={() => {
                                setReopenTarget({
                                  employeeCode: row.employeeCode,
                                  employeeName: row.employeeName,
                                });
                                setConfirmAction("REOPEN_SHIFT");
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer"
                            >
                              <RotateCcw size={12} aria-hidden="true" />
                              <span>Reopen</span>
                            </button>
                          )}
                        <button
                          type="button"
                          aria-label={`Edit attendance for ${row.employeeName}`}
                          onClick={() => setEditingRecord(row)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-100 hover:bg-blue-50 hover:text-blue-700 text-slate-700 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
                        >
                          <Edit2 size={12} aria-hidden="true" />
                          <span>Edit & Save</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-600">
            <span>
              Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filtered.length)} of {filtered.length} records
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page === 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="font-mono font-bold px-2">
                {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page === totalPages}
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

      {/* MODAL: Admin Edit / Modify Attendance Record */}
      {editingRecord && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-attendance-title"
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 id="edit-attendance-title" className="text-base font-bold text-slate-900">
                  Modify Attendance Record
                </h3>
                <p className="text-xs text-slate-500">
                  {editingRecord.employeeName} ({editingRecord.employeeCode})
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setEditingRecord(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-full hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4 text-xs">
              <div>
                <label htmlFor="edit-checkin" className="block font-semibold text-slate-700 mb-1">
                  Check In Time
                </label>
                <input
                  id="edit-checkin"
                  type="text"
                  value={editingRecord.checkIn}
                  onChange={(e) => setEditingRecord({ ...editingRecord, checkIn: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </div>

              <div>
                <label htmlFor="edit-checkout" className="block font-semibold text-slate-700 mb-1">
                  Check Out Time
                </label>
                <input
                  id="edit-checkout"
                  type="text"
                  value={editingRecord.checkOut}
                  onChange={(e) => setEditingRecord({ ...editingRecord, checkOut: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-worked-hours" className="block font-semibold text-slate-700 mb-1">
                    Worked Hours
                  </label>
                  <input
                    id="edit-worked-hours"
                    type="number"
                    step="0.1"
                    value={editingRecord.workedHours}
                    onChange={(e) =>
                      setEditingRecord({ ...editingRecord, workedHours: parseFloat(e.target.value) || 0 })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                </div>
                <div>
                  <label htmlFor="edit-overtime-hours" className="block font-semibold text-slate-700 mb-1">
                    Overtime Hours
                  </label>
                  <input
                    id="edit-overtime-hours"
                    type="number"
                    step="0.1"
                    value={editingRecord.overtimeHours}
                    onChange={(e) =>
                      setEditingRecord({ ...editingRecord, overtimeHours: parseFloat(e.target.value) || 0 })
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="edit-classification" className="block font-semibold text-slate-700 mb-1">
                  Day Classification
                </label>
                <select
                  id="edit-classification"
                  value={editingRecord.classification}
                  onChange={(e) =>
                    setEditingRecord({
                      ...editingRecord,
                      classification: e.target.value as AttendanceRecord["classification"],
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <option value="FULL_DAY">Full Day (≥{requiredDailyHours}h)</option>
                  <option value="HALF_DAY">Half Day (≥{Math.round(requiredDailyHours / 2)}h)</option>
                  <option value="PARTIAL_DAY">In Progress / Partial Day</option>
                  <option value="ABSENT">Absent</option>
                </select>
              </div>

              <div>
                <label htmlFor="edit-status" className="block font-semibold text-slate-700 mb-1">
                  Attendance Status
                </label>
                <select
                  id="edit-status"
                  value={editingRecord.status}
                  onChange={(e) =>
                    setEditingRecord({
                      ...editingRecord,
                      status: e.target.value as AttendanceRecord["status"],
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <option value="Present">Present</option>
                  <option value="Absent">Absent</option>
                  <option value="Late">Late</option>
                  <option value="On Break">On Break</option>
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingRecord(null)}
                  className="px-4 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex items-center gap-1.5 px-4 py-2 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl font-semibold shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
                >
                  <Save size={13} aria-hidden="true" />
                  <span>Save Changes</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
