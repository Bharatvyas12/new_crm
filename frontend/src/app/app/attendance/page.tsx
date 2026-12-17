"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Camera, CheckCircle, AlertCircle, Clock } from "lucide-react";
import { QRScannerModal } from "@/components/QRScannerModal";
import {
  getCRMStore,
  subscribeToCRMStore,
  checkInEmployeeInStore,
  rollbackRejectedShiftInStore,
  isValidShopQrToken,
  parseLedgerDateToMs,
  AttendanceRecord,
  CorrectionItem,
} from "@/lib/store";
import { pushStoreToCloud, getLastPushError } from "@/lib/syncEngine";
import { useAuth } from "@/lib/hooks/use-auth";
import { useLanguage } from "@/lib/i18n";

function toYearMonthKey(rawDate: string): string {
  const parsed = new Date(rawDate);
  if (!Number.isNaN(parsed.getTime())) {
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}`;
  }
  const isoMatch = rawDate.match(/^(\d{4})-(\d{2})/);
  return isoMatch ? `${isoMatch[1]}-${isoMatch[2]}` : "OTHER";
}

function formatMonthLabel(key: string, lang: string): string {
  if (key === "ALL") return lang === "hi" ? "सभी महीने" : "All Months";
  const [y, m] = key.split("-");
  const date = new Date(Number(y), Number(m) - 1, 1);
  if (Number.isNaN(date.getTime())) return key;
  return date.toLocaleDateString(lang === "hi" ? "hi-IN" : "en-US", {
    month: "short",
    year: "numeric",
  });
}

function getAttendanceSortMs(r: AttendanceRecord): number {
  const dateMs = parseLedgerDateToMs(r.date);
  const idMatch = String(r.id || "").match(/(\d{10,13})/);
  const idMs = idMatch ? Number(idMatch[1]) : 0;
  // Normalize dateMs to midnight local + active-shift boost (+12h so open shift always tops same day)
  const isOpen = !r.checkOut || r.checkOut === "—" || r.checkOut.trim() === "";
  if (dateMs > 0) {
    return dateMs + (isOpen ? 43_200_000 : 0) + (idMs % 86_400_000);
  }
  return idMs;
}

function getCorrectionSortMs(c: CorrectionItem): number {
  const subMs = parseLedgerDateToMs(c.submittedAt);
  if (subMs > 0) return subMs;
  const dMs = parseLedgerDateToMs(c.date);
  if (dMs > 0) return dMs;
  const idMatch = String(c.id || "").match(/(\d{10,13})/);
  return idMatch ? Number(idMatch[1]) : 0;
}

export default function EmployeeAttendancePage() {
  const { user } = useAuth();
  const { lang } = useLanguage();
  const employeeCode = (user?.employee_id || "").trim().toUpperCase();
  const empName = (user?.full_name || user?.name || "").trim().toLowerCase();

  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [corrections, setCorrections] = useState<CorrectionItem[]>([]);
  const [department, setDepartment] = useState("Operations");
  const [selectedMonth, setSelectedMonth] = useState("ALL");
  const [showScanner, setShowScanner] = useState(false);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);

  const loadData = useCallback(() => {
    const store = getCRMStore();
    const profile = (store.employees || []).find(
      (e) => (e.code || "").trim().toUpperCase() === employeeCode
    );
    if (profile?.department) {
      setDepartment(profile.department);
    }

    const myRecords = (store.attendance || [])
      .filter(
        (a) =>
          (employeeCode && (a.employeeCode || "").trim().toUpperCase() === employeeCode) ||
          (!employeeCode && empName && (a.employeeName || "").trim().toLowerCase() === empName)
      )
      .sort((a, b) => getAttendanceSortMs(b) - getAttendanceSortMs(a));
    setRecords(myRecords);

    const myCorrections = (store.corrections || [])
      .filter(
        (c) =>
          (employeeCode && (c.code || "").trim().toUpperCase() === employeeCode) ||
          (!employeeCode && empName && (c.employee || "").trim().toLowerCase() === empName)
      )
      .sort((a, b) => getCorrectionSortMs(b) - getCorrectionSortMs(a));
    setCorrections(myCorrections);
  }, [employeeCode, empName]);

  useEffect(() => {
    void Promise.resolve().then(loadData);
    const unsubscribe = subscribeToCRMStore(loadData);
    return () => unsubscribe();
  }, [loadData]);

  const showNotice = (msg: string, error = false) => {
    setToast({ msg, error });
    setTimeout(() => setToast(null), 4000);
  };

  const monthOptions = useMemo(() => {
    const keys = new Set<string>();
    records.forEach((r) => keys.add(toYearMonthKey(r.date)));
    return ["ALL", ...Array.from(keys).filter((k) => k !== "OTHER").sort().reverse()];
  }, [records]);

  const filteredRecords = useMemo(() => {
    if (selectedMonth === "ALL") return records;
    return records.filter((r) => toYearMonthKey(r.date) === selectedMonth);
  }, [records, selectedMonth]);

  const fullDaysCount = filteredRecords.filter((r) => r.classification === "FULL_DAY").length;
  const halfDaysCount = filteredRecords.filter((r) => r.classification === "HALF_DAY").length;
  const totalOvertime = filteredRecords.reduce((sum, r) => sum + (r.overtimeHours || 0), 0);

  const handleQrCheckIn = async (token: string) => {
    if (!isValidShopQrToken(token)) {
      showNotice(
        lang === "hi"
          ? "अमान्य या पुराना शॉप QR कोड। कृपया काउंटर का लाइव QR स्कैन करें।"
          : "Invalid or expired Shop QR code. Please scan the live counter kiosk QR.",
        true
      );
      return;
    }

    let coords: { latitude: number; longitude: number; accuracyM: number } | undefined;
    if (typeof navigator !== "undefined" && navigator.geolocation) {
      coords = await new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (pos) =>
            resolve({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracyM: Math.round(pos.coords.accuracy || 0),
            }),
          () => resolve(undefined),
          { enableHighAccuracy: true, timeout: 4000 }
        );
      });
    }

    checkInEmployeeInStore({
      employeeCode: employeeCode || "E001",
      employeeName: user?.full_name || user?.name || "Staff",
      department,
      distanceM: coords ? undefined : 0,
      verifiedViaQR: true,
      latitude: coords?.latitude,
      longitude: coords?.longitude,
      accuracyM: coords?.accuracyM,
    });

    const synced = await pushStoreToCloud(getCRMStore());
    if (!synced) {
      const err = getLastPushError();
      if (err?.status === 400) {
        rollbackRejectedShiftInStore(employeeCode || "E001");
        showNotice(err.message || "Check-in rejected by server validation.", true);
        return;
      }
      if (err?.status === 401) {
        showNotice(
          lang === "hi"
            ? "सेशन समाप्त हो गया है — कृपया दोबारा लॉगिन करें।"
            : "Session expired — please sign in again to sync.",
          true
        );
        return;
      }
    }
    showNotice(
      synced
        ? lang === "hi"
          ? "✓ शॉप QR से चेक-इन दर्ज और सिंक हो गया!"
          : "✓ Check-In logged via Shop QR and synced!"
        : lang === "hi"
        ? "चेक-इन डिवाइस पर सहेजा गया (ऑफ़लाइन — सिंक बाकी)।"
        : "Check-In saved locally (offline — sync pending)."
    );
  };

  return (
    <div className="space-y-6 font-sans pb-16">
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            {lang === "hi" ? "मेरी उपस्थिति" : "My Attendance"}
          </h1>
          <p className="text-xs text-slate-500 truncate">
            {lang === "hi"
              ? "कार्य के घंटे, शिफ्ट वर्गीकरण और ओवरटाइम का इतिहास"
              : "History of worked hours, shift classifications, and overtime."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowScanner(true)}
          className="flex items-center gap-1.5 px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md cursor-pointer shrink-0 active:scale-95 transition-all"
        >
          <Camera size={14} />
          <span>{lang === "hi" ? "QR स्कैन" : "Scan QR"}</span>
        </button>
      </div>

      {toast && (
        <div
          className={`p-3 text-white text-xs font-semibold rounded-xl flex items-center justify-between gap-2 ${
            toast.error ? "bg-red-700" : "bg-slate-900"
          }`}
        >
          <span>{toast.msg}</span>
          {toast.error ? (
            <AlertCircle size={14} className="text-red-200 shrink-0" />
          ) : (
            <CheckCircle size={14} className="text-emerald-400 shrink-0" />
          )}
        </div>
      )}

      {/* Month Filter */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
          {lang === "hi" ? "महीने का सारांश" : "Period Summary"}
        </span>
        <select
          aria-label={lang === "hi" ? "महीना चुनें" : "Filter by month"}
          value={selectedMonth}
          onChange={(e) => setSelectedMonth(e.target.value)}
          className="bg-white border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 focus:outline-none"
        >
          {monthOptions.map((key) => (
            <option key={key} value={key}>
              {formatMonthLabel(key, lang)}
            </option>
          ))}
        </select>
      </div>

      {/* Monthly Summary Cards */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 text-center shadow-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
            {lang === "hi" ? "पूरे दिन" : "FULL DAYS"}
          </span>
          <span className="text-xl font-bold font-mono text-emerald-600">{fullDaysCount}</span>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 text-center shadow-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
            {lang === "hi" ? "आधे दिन" : "HALF DAYS"}
          </span>
          <span className="text-xl font-bold font-mono text-amber-600">{halfDaysCount}</span>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 text-center shadow-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
            {lang === "hi" ? "ओवरटाइम" : "OVERTIME"}
          </span>
          <span className="text-xl font-bold font-mono text-blue-600">
            {totalOvertime > 0 ? `+${totalOvertime.toFixed(1)}h` : "0h"}
          </span>
        </div>
      </div>

      {/* Attendance History List */}
      <div className="space-y-3">
        <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider">
          {lang === "hi" ? "हाल की शिफ्ट" : "Recent Shifts"}
        </h3>
        {filteredRecords.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-xs text-slate-400">
            {lang === "hi"
              ? "चुनी गई अवधि में कोई उपस्थिति रिकॉर्ड नहीं मिला।"
              : "No attendance records found for the selected period."}
          </div>
        ) : (
          filteredRecords.map((r) => (
            <div
              key={r.id}
              className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between"
            >
              <div className="space-y-0.5">
                <span className="font-bold text-xs text-slate-900 block">{r.date}</span>
                <span className="text-[11px] text-slate-400">
                  {lang === "hi" ? "इन:" : "In:"} {r.checkIn} • {lang === "hi" ? "आउट:" : "Out:"}{" "}
                  {r.checkOut || "—"}
                </span>
              </div>
              <div className="text-right space-y-0.5">
                <span className="font-mono font-bold text-xs text-slate-800 block">
                  {r.workedHours > 0
                    ? `${r.workedHours}h`
                    : lang === "hi"
                    ? "चालू शिफ्ट"
                    : "In Progress"}
                </span>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${
                    r.classification === "FULL_DAY"
                      ? "bg-emerald-100 text-emerald-700"
                      : r.classification === "HALF_DAY"
                      ? "bg-amber-100 text-amber-700"
                      : "bg-blue-100 text-blue-700"
                  }`}
                >
                  {r.classification === "FULL_DAY"
                    ? lang === "hi"
                      ? "पूरा दिन"
                      : "Full Day"
                    : r.classification === "HALF_DAY"
                    ? lang === "hi"
                      ? "आधा दिन"
                      : "Half Day"
                    : lang === "hi"
                    ? "आंशिक दिन"
                    : "Partial"}
                </span>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Attendance Correction Requests */}
      <div className="space-y-3">
        <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
          <Clock size={13} className="text-slate-500" />
          {lang === "hi" ? "समय सुधार अनुरोध" : "Time Correction Requests"}
        </h3>
        {corrections.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center text-xs text-slate-400">
            {lang === "hi"
              ? "कोई समय सुधार अनुरोध सबमिट नहीं किया गया है।"
              : "No time correction requests submitted."}
          </div>
        ) : (
          corrections.map((corr) => (
            <div
              key={corr.id}
              className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">{corr.date}</span>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    corr.status === "Approved"
                      ? "bg-emerald-100 text-emerald-700"
                      : corr.status === "Rejected"
                      ? "bg-red-100 text-red-700"
                      : "bg-amber-100 text-amber-700"
                  }`}
                >
                  {corr.status}
                </span>
              </div>
              <p className="text-[11px] font-mono text-slate-600">
                {corr.originalTime} → {corr.requestedTime}
              </p>
              <p className="text-xs text-slate-500">{corr.reason}</p>
            </div>
          ))
        )}
      </div>

      <QRScannerModal
        isOpen={showScanner}
        onClose={() => setShowScanner(false)}
        onScanSuccess={handleQrCheckIn}
      />
    </div>
  );
}
