"use client";

import React, { useState, useEffect } from "react";
import {
  MapPin,
  Clock,
  Save,
  CheckCircle2,
  LocateFixed,
  Sparkles,
  Phone,
  Mail,
  Store,
  RefreshCw,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Upload,
  Database,
} from "lucide-react";
import {
  getCRMStore,
  updateShopSettingsInStore,
  resetCRMStoreToClean,
  subscribeToCRMStore,
  computeEmployeeUnifiedAdvanceDue,
  getLedgerEntrySortMs,
  ShopSettings,
} from "@/lib/store";
import { useToast } from "@/lib/providers/toast-provider";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { validateSettingsNumber } from "@/lib/ui-utils";

export default function SettingsPage() {
  const { showToast } = useToast();
  const [settings, setSettings] = useState<ShopSettings>({
    shopName: "Mahesh Enterprises (Tata Tiscon)",
    ownerName: "somesh sharma",
    phone: "9214843291",
    email: "somesh9497@gmail.com",
    address: "near tehsil office , kuchaman road , parbatsar 341512",
    latitude: 26.893062,
    longitude: 74.76912,
    geofenceRadiusM: 10,
    shiftStart: "08:00",
    shiftEnd: "20:00",
    requiredDailyHours: 12,
    allowedBreakMinutes: 60,
    gracePeriodMinutes: 20,
    qrRotationSeconds: 45,
    lastUpdated: "Today",
  });

  // Raw string buffers for numeric fields so invalid text like "10h" shows inline error instead of silently turning into NaN/0
  const [numericDrafts, setNumericDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(new Set());

  const [isDetectingLocation, setIsDetectingLocation] = useState(false);
  const [gpsAccuracyM, setGpsAccuracyM] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<"SHOP_PROFILE" | "GEOFENCE" | "TIMINGS">("SHOP_PROFILE");
  const [pasteInput, setPasteInput] = useState("");
  const [confirmModal, setConfirmModal] = useState<"SAVE" | "RESET_SANDBOX" | "RESET_CLOUD" | null>(null);
  const [showAdvancedRules, setShowAdvancedRules] = useState(true);
  const [autoExcessDeduction, setAutoExcessDeduction] = useState(true);
  const [isDownloadingBackup, setIsDownloadingBackup] = useState(false);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);
  const [restorePreview, setRestorePreview] = useState<{
    fileName: string;
    exportedAt?: string;
    shopName?: string;
    counts: Record<string, number>;
    data: Record<string, unknown>;
  } | null>(null);
  const [restorePhrase, setRestorePhrase] = useState("");
  const [resetPhrase, setResetPhrase] = useState("");
  const [isResettingCloud, setIsResettingCloud] = useState(false);
  const backupFileInputRef = React.useRef<HTMLInputElement>(null);

  const markDirty = (field: string) => {
    setDirtyFields((prev) => {
      const next = new Set(prev);
      next.add(field);
      return next;
    });
  };

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      const store = getCRMStore();
      if (store && store.settings) {
        setSettings(store.settings);
      }
    });
    const unsub = subscribeToCRMStore(() => {
      const updated = getCRMStore();
      if (updated && updated.settings) {
        setSettings(updated.settings);
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleNumericChange = (
    key: keyof ShopSettings,
    rawVal: string,
    min: number,
    max: number,
    label: string,
    allowFloat = false
  ) => {
    setNumericDrafts((prev) => ({ ...prev, [key]: rawVal }));
    markDirty(key);

    const res = validateSettingsNumber(rawVal, min, max, label, allowFloat);
    if (!res.valid) {
      setFieldErrors((prev) => ({ ...prev, [key]: res.error || "Invalid number" }));
      return;
    }

    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setSettings((prev) => ({ ...prev, [key]: res.value }));
  };

  const getNumericInputValue = (key: keyof ShopSettings, fallback: number) => {
    if (numericDrafts[key] !== undefined) return numericDrafts[key];
    return String(settings[key] ?? fallback);
  };

  const dirtyBorderClass = (field: string) => {
    if (fieldErrors[field]) return "border-red-500 ring-1 ring-red-200";
    if (dirtyFields.has(field)) return "border-blue-400 ring-1 ring-blue-200";
    return "border-slate-200";
  };

  const handleApplyPastedCoords = () => {
    if (!pasteInput.trim()) return;
    const match = pasteInput.match(/(-?\d+\.\d{3,})[,\s/]+(-?\d+\.\d{3,})/);
    if (match) {
      const lat = parseFloat(parseFloat(match[1]).toFixed(6));
      const lng = parseFloat(parseFloat(match[2]).toFixed(6));
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        showToast("⚠️ Coordinates out of valid GPS range (-90..90, -180..180).", { type: "error" });
        return;
      }
      setSettings((prev) => ({ ...prev, latitude: lat, longitude: lng }));
      setNumericDrafts((prev) => ({ ...prev, latitude: String(lat), longitude: String(lng) }));
      setGpsAccuracyM(2);
      updateShopSettingsInStore({ latitude: lat, longitude: lng });
      setPasteInput("");
      showToast(`✓ Pinpoint coordinates locked: ${lat}, ${lng} & Saved!`);
    } else {
      showToast("⚠️ Please paste valid coordinates (e.g. 26.892485, 74.768920) or Google Maps link.", {
        type: "error",
      });
    }
  };

  // 1-CLICK REAL HIGH-ACCURACY GPS DETECTION
  const handleAutoDetectLocation = () => {
    setIsDetectingLocation(true);

    if (!navigator.geolocation) {
      showToast("⚠️ Geolocation is not supported by your browser.", { type: "error" });
      setIsDetectingLocation(false);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = parseFloat(pos.coords.latitude.toFixed(6));
        const lng = parseFloat(pos.coords.longitude.toFixed(6));
        const acc = Math.round(pos.coords.accuracy);

        setSettings((prev) => ({ ...prev, latitude: lat, longitude: lng }));
        setNumericDrafts((prev) => ({ ...prev, latitude: String(lat), longitude: String(lng) }));
        setGpsAccuracyM(acc);
        setIsDetectingLocation(false);

        updateShopSettingsInStore({ latitude: lat, longitude: lng });
        showToast(`✓ Shop GPS Locked: ${lat}, ${lng} (Accuracy: ±${acc}m) & Saved!`);
      },
      (error) => {
        setIsDetectingLocation(false);
        let msg = "Could not detect GPS location.";
        if (error.code === error.PERMISSION_DENIED) {
          msg = "Location permission denied. Allow Location access in browser settings.";
        } else if (error.code === error.TIMEOUT) {
          msg = "GPS request timed out. Enable High Accuracy Location and retry.";
        } else if (error.code === error.POSITION_UNAVAILABLE) {
          msg = "GPS position unavailable on this device.";
        }
        showToast(`⚠️ GPS detection failed: ${msg}`, { type: "error", duration: 6000 });
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  const handleSaveRequest = (e: React.FormEvent) => {
    e.preventDefault();
    if (Object.keys(fieldErrors).length > 0) {
      showToast("⚠️ Please fix highlighted validation errors before saving.", { type: "error" });
      return;
    }
    setConfirmModal("SAVE");
  };

  const handleConfirmedModalAction = async () => {
    if (confirmModal === "SAVE") {
      updateShopSettingsInStore(settings);
      setDirtyFields(new Set());
      setNumericDrafts({});
      setConfirmModal(null);
      showToast("✓ Shop profile & geofence settings saved successfully!");
    } else if (confirmModal === "RESET_SANDBOX") {
      resetCRMStoreToClean();
      setConfirmModal(null);
      window.location.reload();
    }
  };

  const handleExecuteFreshStartReset = async () => {
    if (resetPhrase.trim().toUpperCase() !== "RESET") return;
    setIsResettingCloud(true);
    try {
      const { getApiBaseUrl, getSyncToken, setLocalStoreVersion, DIRECT_RENDER_URL } = await import("@/lib/syncEngine");
      const token = getSyncToken();
      if (!token) {
        showToast("⚠️ Admin sync token missing — please re-login first.", { type: "error" });
        return;
      }
      const headers = {
        "Content-Type": "application/json",
        "X-Sync-Token": token,
      };
      const bodyStr = JSON.stringify({ mode: "FRESH_START", confirmPhrase: "RESET" });
      let res = await fetch(`${getApiBaseUrl()}/sync/reset`, { method: "POST", headers, body: bodyStr }).catch(() => null);
      if ((!res || res.status >= 502) && DIRECT_RENDER_URL) {
        res = await fetch(`${DIRECT_RENDER_URL}/sync/reset`, { method: "POST", headers, body: bodyStr }).catch(() => null);
      }
      if (!res || !res.ok) {
        const errBody = await res?.json().catch(() => ({}));
        showToast(`⚠️ Fresh Start Reset failed: ${errBody?.detail || res?.statusText || "Server error"}`, {
          type: "error",
        });
        return;
      }
      const payload = await res.json().catch(() => null);
      if (payload?.version) {
        setLocalStoreVersion(Number(payload.version));
      }
      if (payload?.updated_at) {
        try {
          localStorage.setItem("wcrm_store_updated_at_v5", String(payload.updated_at));
        } catch {}
      }
      resetCRMStoreToClean(payload?.data);
      if (typeof window !== "undefined" && "caches" in window) {
        try {
          const cacheKeys = await caches.keys();
          await Promise.all(cacheKeys.map((k) => caches.delete(k)));
        } catch {}
      }
      setConfirmModal(null);
      setResetPhrase("");
      showToast("✓ Fresh Start complete! Old records, salary/bank & leave defaults cleared across cloud & devices.");
      setTimeout(() => window.location.reload(), 800);
    } finally {
      setIsResettingCloud(false);
    }
  };

  const handleDownloadFullBackup = async () => {
    setIsDownloadingBackup(true);
    try {
      const { getApiBaseUrl, getSyncToken, DIRECT_RENDER_URL } = await import("@/lib/syncEngine");
      const token = getSyncToken();
      if (!token) {
        showToast("⚠️ Sync session expired — please sign in as Admin first.", { type: "error" });
        return;
      }
      const headers = { "X-Sync-Token": token };
      let res = await fetch(`${getApiBaseUrl()}/sync/backup`, { headers, cache: "no-store" }).catch(() => null);
      if ((!res || res.status >= 502) && DIRECT_RENDER_URL) {
        res = await fetch(`${DIRECT_RENDER_URL}/sync/backup`, { headers, cache: "no-store" }).catch(() => null);
      }
      if (!res || !res.ok) {
        const errBody = await res?.json().catch(() => ({}));
        showToast(`⚠️ Backup download failed: ${errBody?.detail || res?.statusText || "Network error"}`, {
          type: "error",
        });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const d = new Date();
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      a.href = url;
      a.download = `wcrm-full-backup-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast("✓ Full CRM Cloud Backup (.json) downloaded!");
    } finally {
      setIsDownloadingBackup(false);
    }
  };

  const handleExportAccountantCSV = () => {
    const store = getCRMStore();
    const staff = (store.employees || []).filter(
      (e) => e && e.code && !e.code.includes("ADMIN") && e.department !== "Management"
    );
    const lines: string[] = [];
    lines.push("SECTION,Code,Name,Type/Mode,Date,Description,Amount,RunningBalanceOrAdvanceDue");
    staff.forEach((emp) => {
      const empLedger = (store.ledger || [])
        .filter((l) => (l.employeeCode || "").trim().toUpperCase() === (emp.code || "").trim().toUpperCase())
        .sort((a, b) => getLedgerEntrySortMs(b) - getLedgerEntrySortMs(a));
      const closingBal = empLedger.length > 0 ? empLedger[0].runningBalance : 0;
      const advDue = computeEmployeeUnifiedAdvanceDue(store, emp.code);
      lines.push(
        `SUMMARY,"${emp.code}","${emp.name}","Base ₹${emp.baseSalary || 0}","Today","Unified Advance Due ₹${advDue}",${advDue},${closingBal}`
      );
    });
    const sortedLedger = [...(store.ledger || [])].sort((a, b) => getLedgerEntrySortMs(b) - getLedgerEntrySortMs(a));
    sortedLedger.forEach((l) => {
      const descSafe = String(l.description || "").replace(/"/g, '""');
      lines.push(
        `LEDGER,"${l.employeeCode}","${l.employeeName}","${l.type} (${l.paymentMode})","${l.date}","${descSafe}",${l.amount},${l.runningBalance}`
      );
    });
    const csvContent = "data:text/csv;charset=utf-8," + lines.join("\n");
    const link = document.createElement("a");
    link.href = encodeURI(csvContent);
    const d = new Date();
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    link.download = `wcrm-accounting-pack-${dateStr}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast("✓ Accounting Ledger & Staff Balances CSV downloaded!");
  };

  const handleSelectBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const dataObj = parsed?.data && typeof parsed.data === "object" ? parsed.data : parsed;
      if (!dataObj || typeof dataObj.settings !== "object" || !Array.isArray(dataObj.employees)) {
        showToast("⚠️ Invalid backup file: missing settings or employees array.", { type: "error" });
        return;
      }
      setRestorePhrase("");
      setRestorePreview({
        fileName: file.name,
        exportedAt: parsed?.exportedAt,
        shopName: parsed?.shopName || dataObj.settings?.shopName,
        counts: parsed?.counts || {
          employees: Array.isArray(dataObj.employees) ? dataObj.employees.length : 0,
          attendance: Array.isArray(dataObj.attendance) ? dataObj.attendance.length : 0,
          orders: Array.isArray(dataObj.orders) ? dataObj.orders.length : 0,
          ledger: Array.isArray(dataObj.ledger) ? dataObj.ledger.length : 0,
          advances: Array.isArray(dataObj.advances) ? dataObj.advances.length : 0,
        },
        data: dataObj,
      });
    } catch {
      showToast("⚠️ Could not read JSON backup file.", { type: "error" });
    }
  };

  const handleExecuteRestore = async () => {
    if (!restorePreview || restorePhrase.trim().toUpperCase() !== "RESTORE") return;
    setIsRestoringBackup(true);
    try {
      const { getApiBaseUrl, getSyncToken, pullStoreFromCloud, DIRECT_RENDER_URL } = await import("@/lib/syncEngine");
      const token = getSyncToken();
      if (!token) {
        showToast("⚠️ Admin sync token missing — please re-login first.", { type: "error" });
        return;
      }
      const bodyStr = JSON.stringify({
        backupSchemaVersion: 1,
        confirmPhrase: "RESTORE",
        data: restorePreview.data,
      });
      const headers = {
        "Content-Type": "application/json",
        "X-Sync-Token": token,
      };
      let res = await fetch(`${getApiBaseUrl()}/sync/restore`, { method: "POST", headers, body: bodyStr }).catch(() => null);
      if ((!res || res.status >= 502) && DIRECT_RENDER_URL) {
        res = await fetch(`${DIRECT_RENDER_URL}/sync/restore`, { method: "POST", headers, body: bodyStr }).catch(() => null);
      }
      if (!res || !res.ok) {
        const errBody = await res?.json().catch(() => ({}));
        showToast(`⚠️ Restore failed: ${errBody?.detail || res?.statusText || "Server error"}`, {
          type: "error",
        });
        return;
      }
      await pullStoreFromCloud(true, true);
      setRestorePreview(null);
      setRestorePhrase("");
      showToast("✓ Full backup restored cleanly! Pre-restore snapshot saved in database.");
    } finally {
      setIsRestoringBackup(false);
    }
  };

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={confirmModal === "SAVE" || confirmModal === "RESET_SANDBOX"}
        title={
          confirmModal === "SAVE"
            ? "Save Business Settings?"
            : "Reset Sandbox Data?"
        }
        description={
          confirmModal === "SAVE"
            ? "Are you sure you want to apply and sync these shop profile, geofence, and shift policy changes across all staff devices?"
            : "Reset CRM database to fresh testing sandbox defaults? All test records will be cleaned."
        }
        confirmLabel={
          confirmModal === "SAVE"
            ? "Save & Sync"
            : "Reset Sandbox"
        }
        variant={confirmModal === "SAVE" ? "primary" : "danger"}
        onConfirm={handleConfirmedModalAction}
        onCancel={() => setConfirmModal(null)}
      />

      {/* Fresh Start Reset Confirmation Modal */}
      {confirmModal === "RESET_CLOUD" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-red-200 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">Fresh Start Reset (New Period)?</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Start clean from today across cloud and all staff phones.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setConfirmModal(null);
                  setResetPhrase("");
                }}
                className="text-xs font-bold text-slate-500 hover:text-slate-800 px-2 py-1 rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="bg-red-50 border border-red-200 rounded-2xl p-3.5 text-xs space-y-1.5 text-red-950">
              <div className="font-bold text-red-800">Will be PERMANENTLY DELETED:</div>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                <li>All Orders, Tasks, Attendance, Corrections, Leaves &amp; Complaints</li>
                <li>All Advances, Financial Ledger entries, Active Shifts &amp; Audit Logs</li>
                <li>Every Employee&apos;s Base Salary (`₹0`), Bank A/C, IFSC &amp; UPI ID</li>
              </ul>
            </div>

            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3.5 text-xs space-y-1 text-emerald-950">
              <div className="font-bold text-emerald-800">Will be PRESERVED:</div>
              <div className="text-[11px]">
                Employee login accounts &amp; passwords, Shop Settings &amp; Geofence, Custom Roles, and Web Push notification alerts.
              </div>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 font-medium">
              🛡️ Safety Guarantee: Current live database is automatically backed up inside PostgreSQL as <code className="font-mono">pre_reset_snapshot</code> before clearing.
            </div>

            <div className="space-y-1.5">
              <label htmlFor="reset-phrase-input" className="text-xs font-bold text-slate-700">
                Type <span className="font-mono text-red-700">RESET</span> to confirm
              </label>
              <input
                id="reset-phrase-input"
                type="text"
                placeholder="RESET"
                value={resetPhrase}
                onChange={(e) => setResetPhrase(e.target.value)}
                className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2 text-sm font-mono font-bold text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-500/30"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmModal(null);
                  setResetPhrase("");
                }}
                className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isResettingCloud || resetPhrase.trim().toUpperCase() !== "RESET"}
                onClick={handleExecuteFreshStartReset}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                {isResettingCloud ? "Resetting..." : "Confirm Fresh Start Reset"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Backup Restore Preview Confirmation Modal */}
      {restorePreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">Restore Cloud Backup?</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  File: <span className="font-mono font-semibold text-slate-700">{restorePreview.fileName}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRestorePreview(null)}
                className="text-xs font-bold text-slate-500 hover:text-slate-800 px-2 py-1 rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 text-xs space-y-1.5">
              {restorePreview.shopName && (
                <div>
                  <span className="text-slate-500">Shop:</span>{" "}
                  <strong className="text-slate-900">{restorePreview.shopName}</strong>
                </div>
              )}
              {restorePreview.exportedAt && (
                <div>
                  <span className="text-slate-500">Exported:</span>{" "}
                  <span className="font-mono text-slate-800">
                    {new Date(restorePreview.exportedAt).toLocaleString()}
                  </span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-[11px] text-slate-700">
                <span>Staff: {restorePreview.counts.employees ?? 0}</span>
                <span>Attendance: {restorePreview.counts.attendance ?? 0}</span>
                <span>Orders: {restorePreview.counts.orders ?? 0}</span>
                <span>Ledger: {restorePreview.counts.ledger ?? 0}</span>
                <span>Advances: {restorePreview.counts.advances ?? 0}</span>
              </div>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 font-medium">
              🛡️ Safety Guarantee: Before overwriting, your current live database is automatically backed up inside PostgreSQL as <code className="font-mono">pre_restore_snapshot</code>, and staff Web Push keys stay intact.
            </div>

            <div className="space-y-1.5">
              <label htmlFor="restore-phrase-input" className="text-xs font-bold text-slate-700">
                Type <span className="font-mono text-red-700">RESTORE</span> to confirm
              </label>
              <input
                id="restore-phrase-input"
                type="text"
                placeholder="RESTORE"
                value={restorePhrase}
                onChange={(e) => setRestorePhrase(e.target.value)}
                className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2 text-sm font-mono font-bold text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-500/30"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRestorePreview(null)}
                className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRestoringBackup || restorePhrase.trim().toUpperCase() !== "RESTORE"}
                onClick={handleExecuteRestore}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                {isRestoringBackup ? "Restoring..." : "Confirm & Restore Cloud"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Business & Shop Settings</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Configure shop profile, 1-click GPS geofence boundary, and operational shift rules.
          </p>
        </div>
        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setConfirmModal("RESET_SANDBOX")}
            className="flex items-center gap-1.5 px-4 py-2.5 border border-red-200 hover:bg-red-50 text-red-700 rounded-xl text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 cursor-pointer"
            title="Wipe test data and reset to fresh baseline"
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>Reset Test Data</span>
          </button>

          <button
            type="button"
            onClick={handleSaveRequest}
            className="flex items-center justify-center gap-2 px-5 py-2.5 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-sm font-semibold shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <Save size={18} aria-hidden="true" />
            <span>Save All Settings</span>
          </button>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3" role="tablist" aria-label="Settings sections">
        {(
          [
            { id: "SHOP_PROFILE", label: "Shop Profile & Details", icon: Store },
            { id: "GEOFENCE", label: "1-Tap GPS Geofence", icon: MapPin },
            { id: "TIMINGS", label: "Shift Timings & Policies", icon: Clock },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
                isActive
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-100"
              }`}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Form Content */}
      <form onSubmit={handleSaveRequest} className="space-y-6">
        {/* TAB 1: SHOP & BUSINESS PROFILE */}
        {activeTab === "SHOP_PROFILE" && (
          <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-xs space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Shop / Business Profile</h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  General shop branding and contact details displayed on payslips and reports.
                </p>
              </div>
              <span className="text-xs font-semibold text-slate-600 bg-slate-100 px-3 py-1 rounded-xl">
                Last updated: {settings.lastUpdated}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div className="space-y-1.5">
                <label htmlFor="settings-shop-name" className="text-xs font-bold text-slate-700">
                  Shop / Business Name *
                </label>
                <input
                  id="settings-shop-name"
                  type="text"
                  required
                  value={settings.shopName}
                  onChange={(e) => {
                    markDirty("shopName");
                    setSettings({ ...settings, shopName: e.target.value });
                  }}
                  className={`w-full bg-slate-50 border ${dirtyBorderClass(
                    "shopName"
                  )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-bold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="settings-owner-name" className="text-xs font-bold text-slate-700">
                  Owner / Manager Name *
                </label>
                <input
                  id="settings-owner-name"
                  type="text"
                  required
                  value={settings.ownerName}
                  onChange={(e) => {
                    markDirty("ownerName");
                    setSettings({ ...settings, ownerName: e.target.value });
                  }}
                  className={`w-full bg-slate-50 border ${dirtyBorderClass(
                    "ownerName"
                  )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-semibold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-phone"
                  className="text-xs font-bold text-slate-700 flex items-center gap-1.5"
                >
                  <Phone size={14} className="text-slate-400" aria-hidden="true" /> Official Contact Phone
                </label>
                <input
                  id="settings-phone"
                  type="tel"
                  value={settings.phone}
                  onChange={(e) => {
                    markDirty("phone");
                    setSettings({ ...settings, phone: e.target.value });
                  }}
                  className={`w-full bg-slate-50 border ${dirtyBorderClass(
                    "phone"
                  )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-mono focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-email"
                  className="text-xs font-bold text-slate-700 flex items-center gap-1.5"
                >
                  <Mail size={14} className="text-slate-400" aria-hidden="true" /> Official Email Address
                </label>
                <input
                  id="settings-email"
                  type="email"
                  value={settings.email}
                  onChange={(e) => {
                    markDirty("email");
                    setSettings({ ...settings, email: e.target.value });
                  }}
                  className={`w-full bg-slate-50 border ${dirtyBorderClass(
                    "email"
                  )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                />
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <label htmlFor="settings-address" className="text-xs font-bold text-slate-700">
                  Physical Shop Address & Location
                </label>
                <textarea
                  id="settings-address"
                  rows={2}
                  value={settings.address}
                  onChange={(e) => {
                    markDirty("address");
                    setSettings({ ...settings, address: e.target.value });
                  }}
                  className={`w-full bg-slate-50 border ${dirtyBorderClass(
                    "address"
                  )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                />
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: 1-CLICK GPS GEOFENCE DETECTOR */}
        {activeTab === "GEOFENCE" && (
          <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <MapPin className="text-primary" aria-hidden="true" /> Shop GPS Coordinates & Geofence Boundary
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Owner doesn&apos;t need to manually type coordinates. Click the button while sitting in the shop to auto-detect!
                </p>
              </div>

              <button
                type="button"
                onClick={handleAutoDetectLocation}
                disabled={isDetectingLocation}
                className="flex items-center gap-2 px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl text-xs font-bold shadow-md transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 cursor-pointer self-start sm:self-auto shrink-0"
              >
                <LocateFixed className={`w-4 h-4 ${isDetectingLocation ? "animate-spin" : ""}`} aria-hidden="true" />
                <span>
                  {isDetectingLocation ? "Detecting GPS Position..." : "📍 Auto-Detect Current Shop Location"}
                </span>
              </button>
            </div>

            <div className="p-5 rounded-2xl bg-gradient-to-br from-emerald-50 to-teal-50 border border-emerald-200 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold text-emerald-900 uppercase tracking-wider flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" aria-hidden="true" /> Active Shop GPS Geofence Lock
                </span>
                {gpsAccuracyM && (
                  <span className="text-[11px] font-mono text-emerald-800 bg-emerald-100 px-2.5 py-0.5 rounded-full font-bold">
                    Accuracy: ±{gpsAccuracyM}m
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 font-mono text-xs pt-1">
                <div className="bg-white p-3 rounded-xl border border-emerald-100">
                  <span className="text-slate-400 font-bold uppercase text-[10px] block">Latitude</span>
                  <span className="text-sm font-bold text-slate-900 block mt-0.5">{settings.latitude}</span>
                </div>
                <div className="bg-white p-3 rounded-xl border border-emerald-100">
                  <span className="text-slate-400 font-bold uppercase text-[10px] block">Longitude</span>
                  <span className="text-sm font-bold text-slate-900 block mt-0.5">{settings.longitude}</span>
                </div>
                <div className="bg-white p-3 rounded-xl border border-emerald-100">
                  <span className="text-slate-400 font-bold uppercase text-[10px] block">Allowed Radius</span>
                  <span className="text-sm font-bold text-emerald-700 block mt-0.5">
                    {settings.geofenceRadiusM} meters
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs pt-1 border-t border-emerald-100/80">
                <span className="text-emerald-900/80 font-medium">Verify shop GPS pin location:</span>
                <a
                  href={`https://www.google.com/maps?q=${settings.latitude},${settings.longitude}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-emerald-700 hover:text-emerald-900 underline flex items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded cursor-pointer"
                >
                  📍 Open Pin in Google Maps ↗
                </a>
              </div>
            </div>

            {/* 1-Tap Verified Shop Roof Preset */}
            <div className="p-4 bg-gradient-to-r from-amber-50 to-orange-50 border-2 border-amber-300 rounded-2xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
                  <Store size={15} className="text-amber-600" aria-hidden="true" />
                  महेश स्टील्स (Tata Tiscon, कुचामन रोड) — 1-क्लिक वेरिफाइड पिनपॉइंट काउंटर लॉक
                </span>
                <span className="text-[10px] bg-amber-200 text-amber-900 font-extrabold px-2 py-0.5 rounded-full">
                  Verified Roof
                </span>
              </div>
              <p className="text-xs text-amber-900 leading-relaxed">
                यह आपके मैप में दिख रही असली <strong>&ldquo;Tata Tiscon Mahesh Steels&rdquo;</strong> दुकान की छत/काउंटर का 100% सटीक पिन है:
              </p>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
                <div className="font-mono text-xs font-bold text-amber-950 bg-white/80 border border-amber-200 px-3 py-2 rounded-xl">
                  📍 Lat: <span className="text-emerald-700">26.892728</span>, Lng: <span className="text-emerald-700">74.769150</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const lat = 26.892728;
                    const lng = 74.76915;
                    setSettings((prev) => ({
                      ...prev,
                      shopName: "Mahesh Enterprises (Tata Tiscon)",
                      latitude: lat,
                      longitude: lng,
                    }));
                    setNumericDrafts((prev) => ({ ...prev, latitude: String(lat), longitude: String(lng) }));
                    setGpsAccuracyM(1);
                    updateShopSettingsInStore({
                      shopName: "Mahesh Enterprises (Tata Tiscon)",
                      latitude: lat,
                      longitude: lng,
                    });
                    showToast("✓ Mahesh Enterprises (Tata Tiscon) exact roof locked & Synced!");
                  }}
                  className="px-5 py-2.5 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white rounded-xl text-xs font-bold transition-all shadow-xs shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Check size={14} aria-hidden="true" />
                  <span>Lock Mahesh Steels Exact Roof (1-Tap)</span>
                </button>
              </div>
            </div>

            {/* Quick Paste Tool */}
            <div className="p-4 bg-gradient-to-r from-blue-50 to-indigo-50 border-2 border-blue-200 rounded-2xl space-y-2.5">
              <div className="flex items-center justify-between">
                <label htmlFor="paste-coords-input" className="text-xs font-bold text-blue-900 flex items-center gap-1.5">
                  <Sparkles size={14} className="text-blue-600" aria-hidden="true" />
                  100% पिनपॉइंट (Pinpoint) लोकेशन — Google Maps से सीधे पेस्ट करें
                </label>
                <span className="text-[10px] bg-blue-100 text-blue-800 font-extrabold px-2 py-0.5 rounded-full">
                  Zero Error
                </span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="paste-coords-input"
                  type="text"
                  placeholder="उदा. 26.892485, 74.768920 या Google Maps लिंक पेस्ट करें..."
                  value={pasteInput}
                  onChange={(e) => setPasteInput(e.target.value)}
                  className="flex-1 bg-white border border-blue-300 rounded-xl px-3.5 py-2.5 text-xs font-mono font-bold text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
                <button
                  type="button"
                  onClick={handleApplyPastedCoords}
                  className="px-5 py-2.5 bg-primary hover:bg-primary/90 active:scale-95 text-primary-foreground rounded-xl text-xs font-bold transition-all shadow-xs shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <MapPin size={13} aria-hidden="true" />
                  <span>Apply & Lock Pin</span>
                </button>
              </div>
            </div>

            {/* Geofence Parameters */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
              <div className="space-y-1.5">
                <label htmlFor="settings-latitude" className="text-xs font-bold text-slate-700">
                  Latitude
                </label>
                <input
                  id="settings-latitude"
                  type="text"
                  inputMode="decimal"
                  value={getNumericInputValue("latitude", 26.893062)}
                  onChange={(e) =>
                    handleNumericChange("latitude", e.target.value, -90, 90, "Latitude", true)
                  }
                  aria-invalid={Boolean(fieldErrors.latitude)}
                  className={`w-full bg-slate-50 border ${dirtyBorderClass(
                    "latitude"
                  )} rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                />
                {fieldErrors.latitude && (
                  <p className="text-[11px] text-red-600 font-medium" role="alert">
                    {fieldErrors.latitude}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label htmlFor="settings-longitude" className="text-xs font-bold text-slate-700">
                  Longitude
                </label>
                <input
                  id="settings-longitude"
                  type="text"
                  inputMode="decimal"
                  value={getNumericInputValue("longitude", 74.76912)}
                  onChange={(e) =>
                    handleNumericChange("longitude", e.target.value, -180, 180, "Longitude", true)
                  }
                  aria-invalid={Boolean(fieldErrors.longitude)}
                  className={`w-full bg-slate-50 border ${dirtyBorderClass(
                    "longitude"
                  )} rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                />
                {fieldErrors.longitude && (
                  <p className="text-[11px] text-red-600 font-medium" role="alert">
                    {fieldErrors.longitude}
                  </p>
                )}
              </div>

              <div className="space-y-1.5 sm:col-span-3 lg:col-span-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="settings-radius" className="text-xs font-bold text-slate-700">
                    Custom Geofence Radius (Meters)
                  </label>
                  <span className="text-[11px] font-mono text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                    {settings.geofenceRadiusM}m Lock
                  </span>
                </div>
                <div className="relative">
                  <input
                    id="settings-radius"
                    type="text"
                    inputMode="numeric"
                    value={getNumericInputValue("geofenceRadiusM", 10)}
                    onChange={(e) =>
                      handleNumericChange(
                        "geofenceRadiusM",
                        e.target.value,
                        5,
                        1000,
                        "Geofence Radius"
                      )
                    }
                    aria-invalid={Boolean(fieldErrors.geofenceRadiusM)}
                    placeholder="Enter precise radius (e.g. 10, 15, 25)"
                    className={`w-full bg-slate-50 border ${dirtyBorderClass(
                      "geofenceRadiusM"
                    )} rounded-xl px-3.5 py-2 text-xs font-mono font-bold text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 pr-16`}
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 font-mono pointer-events-none">
                    meters
                  </span>
                </div>
                {fieldErrors.geofenceRadiusM && (
                  <p className="text-[11px] text-red-600 font-medium" role="alert">
                    {fieldErrors.geofenceRadiusM}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-1 pt-1">
                  <span className="text-[10px] text-slate-400 font-medium">Presets:</span>
                  {[10, 15, 25, 40, 60, 100].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setSettings({ ...settings, geofenceRadiusM: preset });
                        setNumericDrafts((prev) => ({ ...prev, geofenceRadiusM: String(preset) }));
                        setFieldErrors((prev) => {
                          const next = { ...prev };
                          delete next.geofenceRadiusM;
                          return next;
                        });
                        updateShopSettingsInStore({ geofenceRadiusM: preset });
                        showToast(`✓ Radius set to ${preset}m & saved!`);
                      }}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold font-mono transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 cursor-pointer ${
                        settings.geofenceRadiusM === preset
                          ? "bg-emerald-600 text-white shadow-2xs"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                      }`}
                    >
                      {preset}m
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: SHIFT TIMINGS & POLICIES */}
        {activeTab === "TIMINGS" && (
          <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-xs space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Shift Timings & Work Hour Rules</h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Configure daily shift thresholds, grace periods, and dynamic QR rotation.
                </p>
              </div>
              <button
                type="button"
                aria-expanded={showAdvancedRules}
                onClick={() => setShowAdvancedRules((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900 bg-slate-100 px-3 py-1.5 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <span>{showAdvancedRules ? "Collapse Panel" : "Expand Panel"}</span>
                {showAdvancedRules ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            </div>

            {showAdvancedRules && (
              <div className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div className="space-y-1.5">
                    <label htmlFor="settings-shift-start" className="text-xs font-bold text-slate-700">
                      Shift Start Time
                    </label>
                    <input
                      id="settings-shift-start"
                      type="time"
                      value={settings.shiftStart}
                      onChange={(e) => {
                        markDirty("shiftStart");
                        setSettings({ ...settings, shiftStart: e.target.value });
                      }}
                      className={`w-full bg-slate-50 border ${dirtyBorderClass(
                        "shiftStart"
                      )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-mono font-bold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="settings-shift-end" className="text-xs font-bold text-slate-700">
                      Shift End Time
                    </label>
                    <input
                      id="settings-shift-end"
                      type="time"
                      value={settings.shiftEnd}
                      onChange={(e) => {
                        markDirty("shiftEnd");
                        setSettings({ ...settings, shiftEnd: e.target.value });
                      }}
                      className={`w-full bg-slate-50 border ${dirtyBorderClass(
                        "shiftEnd"
                      )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-mono font-bold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="settings-daily-hours" className="text-xs font-bold text-slate-700">
                      Daily Required Work Hours
                    </label>
                    <input
                      id="settings-daily-hours"
                      type="text"
                      inputMode="numeric"
                      value={getNumericInputValue("requiredDailyHours", 12)}
                      onChange={(e) =>
                        handleNumericChange(
                          "requiredDailyHours",
                          e.target.value,
                          1,
                          16,
                          "Daily Required Work Hours"
                        )
                      }
                      aria-invalid={Boolean(fieldErrors.requiredDailyHours)}
                      className={`w-full bg-slate-50 border ${dirtyBorderClass(
                        "requiredDailyHours"
                      )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-mono font-bold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                    />
                    {fieldErrors.requiredDailyHours && (
                      <p className="text-[11px] text-red-600 font-medium" role="alert">
                        {fieldErrors.requiredDailyHours}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="settings-break-mins" className="text-xs font-bold text-slate-700">
                        Allowed Break Duration (Minutes)
                      </label>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autoExcessDeduction}
                        aria-label="Toggle auto excess break deduction"
                        onClick={() => setAutoExcessDeduction((v) => !v)}
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
                          autoExcessDeduction
                            ? "bg-amber-50 text-amber-800 border-amber-200"
                            : "bg-slate-100 text-slate-500 border-slate-200"
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            autoExcessDeduction ? "bg-amber-500" : "bg-slate-400"
                          }`}
                          aria-hidden="true"
                        />
                        Auto Excess Deduction: {autoExcessDeduction ? "ON" : "OFF"}
                      </button>
                    </div>
                    <input
                      id="settings-break-mins"
                      type="text"
                      inputMode="numeric"
                      value={getNumericInputValue("allowedBreakMinutes", 60)}
                      onChange={(e) =>
                        handleNumericChange(
                          "allowedBreakMinutes",
                          e.target.value,
                          0,
                          240,
                          "Allowed Break Duration"
                        )
                      }
                      aria-invalid={Boolean(fieldErrors.allowedBreakMinutes)}
                      className={`w-full bg-slate-50 border ${dirtyBorderClass(
                        "allowedBreakMinutes"
                      )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-mono font-bold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                    />
                    {fieldErrors.allowedBreakMinutes && (
                      <p className="text-[11px] text-red-600 font-medium" role="alert">
                        {fieldErrors.allowedBreakMinutes}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="settings-grace-mins" className="text-xs font-bold text-slate-700">
                      Late Check-in Grace Period (Minutes)
                    </label>
                    <input
                      id="settings-grace-mins"
                      type="text"
                      inputMode="numeric"
                      value={getNumericInputValue("gracePeriodMinutes", 20)}
                      onChange={(e) =>
                        handleNumericChange(
                          "gracePeriodMinutes",
                          e.target.value,
                          0,
                          60,
                          "Grace Period"
                        )
                      }
                      aria-invalid={Boolean(fieldErrors.gracePeriodMinutes)}
                      className={`w-full bg-slate-50 border ${dirtyBorderClass(
                        "gracePeriodMinutes"
                      )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-mono font-bold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                    />
                    {fieldErrors.gracePeriodMinutes && (
                      <p className="text-[11px] text-red-600 font-medium" role="alert">
                        {fieldErrors.gracePeriodMinutes}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="settings-qr-rotation" className="text-xs font-bold text-slate-700">
                      Shop Dynamic QR Rotation (Seconds)
                    </label>
                    <input
                      id="settings-qr-rotation"
                      type="text"
                      inputMode="numeric"
                      value={getNumericInputValue("qrRotationSeconds", 45)}
                      onChange={(e) =>
                        handleNumericChange(
                          "qrRotationSeconds",
                          e.target.value,
                          15,
                          300,
                          "QR Rotation Seconds"
                        )
                      }
                      aria-invalid={Boolean(fieldErrors.qrRotationSeconds)}
                      className={`w-full bg-slate-50 border ${dirtyBorderClass(
                        "qrRotationSeconds"
                      )} rounded-xl px-3.5 py-2.5 text-sm text-slate-900 font-mono font-bold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
                    />
                    {fieldErrors.qrRotationSeconds && (
                      <p className="text-[11px] text-red-600 font-medium" role="alert">
                        {fieldErrors.qrRotationSeconds}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Data Backup & Recovery Card */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-50 text-[#1a73e8] flex items-center justify-center shrink-0">
                <Database size={20} />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Data Backup & Recovery</h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Download a 1-click full cloud snapshot (.json), export accounting balances CSV, or safely restore from a saved backup.
                </p>
              </div>
            </div>
          </div>

          <input
            ref={backupFileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleSelectBackupFile}
            className="hidden"
          />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              disabled={isDownloadingBackup}
              onClick={handleDownloadFullBackup}
              className="flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1a73e8] hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer"
            >
              <Download size={15} />
              <span>{isDownloadingBackup ? "Preparing Backup..." : "Download Full Backup (.JSON)"}</span>
            </button>

            <button
              type="button"
              onClick={handleExportAccountantCSV}
              className="flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-bold transition-colors cursor-pointer"
            >
              <Download size={15} />
              <span>Export Accounting Pack (.CSV)</span>
            </button>

            <button
              type="button"
              onClick={() => backupFileInputRef.current?.click()}
              className="flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold transition-colors cursor-pointer"
            >
              <Upload size={15} />
              <span>Restore Backup (.JSON)</span>
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2">
          <button
            type="button"
            onClick={() => {
              setResetPhrase("");
              setConfirmModal("RESET_CLOUD");
            }}
            className="px-4 py-2.5 bg-danger-bg hover:bg-red-100 text-danger border border-red-200 rounded-2xl text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 cursor-pointer"
          >
            🗑️ Fresh Start Reset (Clear Old Data, Keep Staff &amp; Settings)
          </button>

          <button
            type="submit"
            className="flex items-center justify-center gap-2 px-6 py-3 bg-primary hover:bg-primary/90 text-primary-foreground rounded-2xl text-xs font-bold shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <Save size={16} aria-hidden="true" /> Save All Business Settings
          </button>
        </div>
      </form>
    </div>
  );
}
