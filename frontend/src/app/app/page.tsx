"use client";
import { QRScannerModal } from "@/components/QRScannerModal";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import {
  Bell,
  Clock,
  CheckCircle2,
  QrCode,
  Camera,
  Coffee,
  LogOut,
  ShieldCheck,
  ChevronRight,
  X,
  DollarSign,
  User,
  Key,
  Send,
  RefreshCw,
  Smartphone,
  Download,
  AlertTriangle,
  AlertCircle,
  Calendar,
  Package,
  Wallet,
  Headphones,
} from "lucide-react";
import { useAuth } from "@/lib/hooks/use-auth";
import { useLanguage } from "@/lib/i18n";
import { PhoneNotificationBanner } from "@/components/PhoneNotificationBanner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  getCRMStore,
  applyAdvanceInStore,
  submitCorrectionInStore,
  subscribeToCRMStore,
  checkInEmployeeInStore,
  startBreakInStore,
  endBreakInStore,
  checkOutEmployeeInStore,
  getActiveShift,
  isTaskAssignedToEmployee,
  isValidShopQrToken,
  updateEmployeePasswordInStore,
  rollbackRejectedShiftInStore,
  EmployeeItem,
  AdvanceRequest,
} from "@/lib/store";
import { pushStoreToCloud, changePasswordViaSync, getLastPushError } from "@/lib/syncEngine";
import { subscribeToWebPush } from "@/lib/phoneNotifications";

export default function EmployeeHomePage() {
  const { user, logout } = useAuth();
  const { lang } = useLanguage();

  const employeeName = user?.full_name || user?.name || "Staff";
  const employeeCode = user?.employee_id || "";
  const firstName = employeeName.split(" ")[0];

  // Shift States: NOT_STARTED | ACTIVE | ON_BREAK | COMPLETED
  const [shiftState, setShiftState] = useState<"NOT_STARTED" | "ACTIVE" | "ON_BREAK" | "COMPLETED">("NOT_STARTED");
  const [secondsElapsed, setSecondsElapsed] = useState(0);
  const [breakSeconds, setBreakSeconds] = useState(0);
  const [checkInTime, setCheckInTime] = useState<string>("—");
  const [checkOutTime, setCheckOutTime] = useState<string>("—");

  // Modals
  const [showCheckInModal, setShowCheckInModal] = useState(false);
  const [showCorrectionModal, setShowCorrectionModal] = useState(false);
  const [showAdvanceModal, setShowAdvanceModal] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [showCheckOutConfirm, setShowCheckOutConfirm] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [qrInput, setQrInput] = useState("");
  const [gpsState, setGpsState] = useState<"IDLE" | "LOCATING" | "VERIFIED" | "OUTSIDE_GEOFENCE" | "PERMISSION_DENIED" | "UNAVAILABLE">("IDLE");
  const [distanceMeters, setDistanceMeters] = useState<number | null>(null);
  const [userCoords, setUserCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  const [gpsErrorMsg, setGpsErrorMsg] = useState<string | null>(null);
  const [settingsGeofenceRadius, setSettingsGeofenceRadius] = useState<number>(10);

  // Correction Form
  const [correctionForm, setCorrectionForm] = useState({
    requestedTime: "07:00 PM",
    reason: "",
  });

  // Advance Form
  const [advanceForm, setAdvanceForm] = useState({
    amount: "5000",
    repaymentTerm: "SALARY_DEDUCTION" as "SALARY_DEDUCTION" | "INSTALLMENTS" | "CASH",
    reason: "",
  });

  // Password Change State
  const [passwordForm, setPasswordForm] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [checkInError, setCheckInError] = useState<string | null>(null);
  const [correctionError, setCorrectionError] = useState<string | null>(null);
  const [advanceError, setAdvanceError] = useState<string | null>(null);

  // Shift Timing States from Admin Settings
  const [shiftStart, setShiftStart] = useState("09:00");
  const [shiftEnd, setShiftEnd] = useState("19:00");
  const [requiredDailyHours, setRequiredDailyHours] = useState(10);
  const [currentEmployeeProfile, setCurrentEmployeeProfile] = useState<EmployeeItem | null>(null);

  // Dynamic counts from store
  const [openTasksCount, setOpenTasksCount] = useState(0);
  const [availableOrdersCount, setAvailableOrdersCount] = useState(0);

  const loadStoreData = () => {
    const store = getCRMStore();
    if (store.settings?.geofenceRadiusM) {
      setSettingsGeofenceRadius(store.settings.geofenceRadiusM);
    }
    if (store.settings?.shiftStart) setShiftStart(store.settings.shiftStart);
    if (store.settings?.shiftEnd) setShiftEnd(store.settings.shiftEnd);
    if (store.settings?.requiredDailyHours) setRequiredDailyHours(Number(store.settings.requiredDailyHours) || 10);

    const broadcastedOrders = (store.orders || []).filter((o) => o.status === "Broadcasted").length;
    setAvailableOrdersCount(broadcastedOrders);

    // Filter tasks strictly assigned to current employee (canonical code check, no substring leaks)
    const normCode = (employeeCode || "").trim().toUpperCase();
    const assignedTasks = (store.tasks || []).filter(
      (t) => t.status !== "Completed" && isTaskAssignedToEmployee(t, normCode, employeeName)
    ).length;
    setOpenTasksCount(assignedTasks);

    // Find profile of logged-in employee from store
    const foundEmp = (store.employees || []).find(
      (e) => (e.code || "").trim().toUpperCase() === normCode
    );
    if (foundEmp) {
      setCurrentEmployeeProfile(foundEmp);
    }

    // Sync persistent shift state
    const effectiveCode = foundEmp?.code || employeeCode;
    const shift = getActiveShift(effectiveCode, employeeName);
    if (shift) {
      setShiftState(shift.shiftState);
      setCheckInTime(shift.checkInTime || "—");
      if (shift.checkOutTime) setCheckOutTime(shift.checkOutTime);

      const allowedBreakSec = ((store.settings?.allowedBreakMinutes != null ? store.settings.allowedBreakMinutes : 60)) * 60;

      if (shift.shiftState === "ACTIVE") {
        const totalBreak = shift.totalBreakSeconds || 0;
        const excessBreak = Math.max(0, totalBreak - allowedBreakSec);
        const elapsed = Math.max(0, Math.floor((Date.now() - shift.checkInTimestamp) / 1000) - excessBreak);
        setSecondsElapsed(elapsed);
        setBreakSeconds(totalBreak);
      } else if (shift.shiftState === "ON_BREAK") {
        const ongoingBreak = shift.breakStartedAt ? Math.floor((Date.now() - shift.breakStartedAt) / 1000) : 0;
        const totalBreak = (shift.totalBreakSeconds || 0) + ongoingBreak;
        const excessBreak = Math.max(0, totalBreak - allowedBreakSec);
        setBreakSeconds(totalBreak);
        const elapsed = Math.max(0, Math.floor((Date.now() - shift.checkInTimestamp) / 1000) - excessBreak);
        setSecondsElapsed(elapsed);
      } else if (shift.shiftState === "COMPLETED") {
        const totalBreak = shift.totalBreakSeconds || 0;
        const excessBreak = Math.max(0, totalBreak - allowedBreakSec);
        const totalWorked = Math.max(0, Math.floor(((shift.checkOutTimestamp || Date.now()) - shift.checkInTimestamp) / 1000) - excessBreak);
        setSecondsElapsed(totalWorked);
        setBreakSeconds(totalBreak);
      }
    } else {
      setShiftState("NOT_STARTED");
      setCheckInTime("—");
      setCheckOutTime("—");
      setSecondsElapsed(0);
      setBreakSeconds(0);
    }
  };

  useEffect(() => {
    void Promise.resolve().then(loadStoreData);
    const unsubscribe = subscribeToCRMStore(loadStoreData);
    if (employeeCode) {
      subscribeToWebPush(employeeCode);
    }
    return () => unsubscribe();
  }, [employeeCode]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Real-world timestamp ticking timer (resilient to app close, lockscreen, background tab)
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;
    if (shiftState === "ACTIVE" || shiftState === "ON_BREAK") {
      interval = setInterval(() => {
        const effectiveCode = currentEmployeeProfile?.code || employeeCode;
        const shift = getActiveShift(effectiveCode, employeeName);
        if (shift) {
          const store = getCRMStore();
          const allowedBreakSec = ((store.settings?.allowedBreakMinutes != null ? store.settings.allowedBreakMinutes : 60)) * 60;

          if (shift.shiftState === "ACTIVE") {
            const totalBreak = shift.totalBreakSeconds || 0;
            const excessBreak = Math.max(0, totalBreak - allowedBreakSec);
            const elapsed = Math.max(0, Math.floor((Date.now() - shift.checkInTimestamp) / 1000) - excessBreak);
            setSecondsElapsed(elapsed);
          } else if (shift.shiftState === "ON_BREAK") {
            const ongoingBreak = shift.breakStartedAt ? Math.floor((Date.now() - shift.breakStartedAt) / 1000) : 0;
            const totalBreak = (shift.totalBreakSeconds || 0) + ongoingBreak;
            const excessBreak = Math.max(0, totalBreak - allowedBreakSec);
            setBreakSeconds(totalBreak);
            const elapsed = Math.max(0, Math.floor((Date.now() - shift.checkInTimestamp) / 1000) - excessBreak);
            setSecondsElapsed(elapsed);
          }
        }
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [shiftState, employeeCode]);

  const formatHoursMinutes = (secs: number) => {
    if (secs === 0) return lang === "hi" ? "0 सेकंड" : "worked 0s";
    const hrs = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (hrs > 0) return lang === "hi" ? `${hrs} घंटे ${mins} मिनट` : `worked ${hrs}h ${mins}m`;
    if (mins > 0) return lang === "hi" ? `${mins} मिनट ${s} सेकंड` : `worked ${mins}m ${s}s`;
    return lang === "hi" ? `${s} सेकंड` : `worked ${s}s`;
  };

  const targetDailySeconds = (requiredDailyHours || 10) * 3600;
  const shiftProgressPercent = Math.min(100, Math.max(8, (secondsElapsed / targetDailySeconds) * 100));

  const fetchAndVerifyLocation = () => {
    setGpsState("LOCATING");
    setGpsErrorMsg(null);
    const store = getCRMStore();
    const shopLat = store.settings?.latitude;
    const shopLng = store.settings?.longitude;
    const allowedRadius = store.settings?.geofenceRadiusM || 10;
    setSettingsGeofenceRadius(allowedRadius);

    if (typeof shopLat !== "number" || typeof shopLng !== "number") {
      setGpsState("UNAVAILABLE");
      setGpsErrorMsg("दुकान की लोकेशन सेटिंग्स में सेट नहीं है। कृपया एडमिन से संपर्क करें।");
      return;
    }

    if (!navigator.geolocation) {
      setGpsState("UNAVAILABLE");
      setGpsErrorMsg("आपके मोबाइल ब्राउज़र में GPS Geolocation समर्थित नहीं है।");
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const userLat = pos.coords.latitude;
        const userLng = pos.coords.longitude;
        setUserCoords({ lat: userLat, lng: userLng });
        const acc = Math.round(pos.coords.accuracy || 20);
        setGpsAccuracy(acc);

        // Exact Haversine Great-Circle formula
        const R = 6371e3; // Earth radius in metres
        const φ1 = (userLat * Math.PI) / 180;
        const φ2 = (shopLat * Math.PI) / 180;
        const Δφ = ((shopLat - userLat) * Math.PI) / 180;
        const Δλ = ((shopLng - userLng) * Math.PI) / 180;

        const a =
          Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
          Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        const realDistMeters = Math.round(R * c);

        setDistanceMeters(realDistMeters);

        // Strict 10m geofence verification requested by client
        if (realDistMeters <= allowedRadius) {
          setGpsState("VERIFIED");
        } else {
          setGpsState("OUTSIDE_GEOFENCE");
        }
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsState("PERMISSION_DENIED");
          setGpsErrorMsg("लोकेशन अनुमति (GPS) बंद है। कृपया फोन ब्राउज़र में Location Allow करें।");
        } else if (err.code === err.TIMEOUT) {
          setGpsState("UNAVAILABLE");
          setGpsErrorMsg("GPS सिग्नल टाइमआउट हुआ। कृपया फोन का Location ऑन करें और पुनः जांचें।");
        } else {
          setGpsState("UNAVAILABLE");
          setGpsErrorMsg(err.message || "GPS लोकेशन नहीं मिल सकी।");
        }
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleOpenCheckIn = () => {
    setCheckInError(null);
    setQrInput("");
    setShowCheckInModal(true);
    fetchAndVerifyLocation();
  };

  const handleConfirmCheckIn = async () => {
    setCheckInError(null);
    const trimmedQr = qrInput.trim();
    const isQrValid = isValidShopQrToken(trimmedQr);
    const isGpsValid = gpsState === "VERIFIED" && distanceMeters !== null && distanceMeters <= settingsGeofenceRadius;

    if (!isQrValid && !isGpsValid) {
      setCheckInError(
        lang === "hi"
          ? "सत्यापन आवश्यक है: कृपया दुकान परिसर में GPS सत्यापित करें या लाइव दुकान QR कोड स्कैन करें।"
          : "Verification required: Either verify live GPS inside shop geofence or scan the live rotating Shop QR."
      );
      return;
    }

    const effectiveCode = currentEmployeeProfile?.code || employeeCode;
    const effectiveName = currentEmployeeProfile?.name || employeeName;

    const shift = checkInEmployeeInStore({
      employeeCode: effectiveCode,
      employeeName: effectiveName,
      department: currentEmployeeProfile?.department || "Operations",
      distanceM: distanceMeters ?? (isQrValid ? 0 : 15),
      verifiedViaQR: isQrValid,
      latitude: userCoords?.lat,
      longitude: userCoords?.lng,
      accuracyM: gpsAccuracy || undefined,
    });
    setShiftState("ACTIVE");
    setCheckInTime(shift.checkInTime);
    setSecondsElapsed(1);
    setShowCheckInModal(false);

    const synced = await pushStoreToCloud(getCRMStore());
    if (!synced) {
      const err = getLastPushError();
      if (err?.status === 400) {
        rollbackRejectedShiftInStore(effectiveCode);
        setShiftState("NOT_STARTED");
        setCheckInTime("—");
        setSecondsElapsed(0);
        setShowCheckInModal(true);
        setCheckInError(err.message || "Check-in rejected by server validation.");
        return;
      }
      if (err?.status === 401) {
        showToast(
          lang === "hi"
            ? "⚠️ सेशन समाप्त हो गया है — कृपया दोबारा लॉगिन करें।"
            : "⚠️ Session expired — please sign in again to sync."
        );
        return;
      }
    }
    showToast(
      synced
        ? `✓ Check-In confirmed at ${shift.checkInTime} (${isQrValid ? "Shop QR Verified" : `GPS Verified: ${distanceMeters}m`})!`
        : lang === "hi"
        ? `⚠️ चेक-इन लोकल सहेजा गया (${shift.checkInTime}) — क्लाउड सिंक बाकी है`
        : `⚠️ Check-in saved offline (${shift.checkInTime}) — Sync Pending`
    );
  };

  const handleStartBreak = async () => {
    const effectiveCode = currentEmployeeProfile?.code || employeeCode;
    const effectiveName = currentEmployeeProfile?.name || employeeName;
    const success = startBreakInStore(effectiveCode, effectiveName);
    if (success) {
      setShiftState("ON_BREAK");
      const synced = await pushStoreToCloud(getCRMStore());
      showToast(
        synced
          ? (lang === "hi" ? "ब्रेक शुरू हुआ। ब्रेक टाइमर चालू है।" : "Break started. Break timer ticking.")
          : (lang === "hi" ? "ब्रेक शुरू (ऑफलाइन — Sync Pending)" : "Break started (Offline — Sync Pending)")
      );
    } else {
      showToast(lang === "hi" ? "ब्रेक शुरू नहीं हो सका। कृपया पहले चेक-इन करें।" : "Could not start break. Please check in first.");
    }
  };

  const handleEndBreak = async () => {
    const effectiveCode = currentEmployeeProfile?.code || employeeCode;
    const effectiveName = currentEmployeeProfile?.name || employeeName;
    const success = endBreakInStore(effectiveCode, effectiveName);
    if (success) {
      setShiftState("ACTIVE");
      const synced = await pushStoreToCloud(getCRMStore());
      showToast(
        synced
          ? (lang === "hi" ? "ब्रेक समाप्त हुआ। कार्य पुनः शुरू हुआ।" : "Break ended. Resuming active work shift.")
          : (lang === "hi" ? "ब्रेक समाप्त (ऑफलाइन — Sync Pending)" : "Break ended (Offline — Sync Pending)")
      );
    }
  };

  const handleCheckOut = async () => {
    const effectiveCode = currentEmployeeProfile?.code || employeeCode;
    const effectiveName = currentEmployeeProfile?.name || employeeName;
    const shift = checkOutEmployeeInStore(effectiveCode, effectiveName);
    if (shift) {
      setShiftState("COMPLETED");
      if (shift.checkOutTime) setCheckOutTime(shift.checkOutTime);
      const synced = await pushStoreToCloud(getCRMStore());
      showToast(
        synced
          ? `✓ Checked out at ${shift.checkOutTime}. Shift attendance saved!`
          : `⚠️ Checked out offline (${shift.checkOutTime}) — Sync Pending`
      );
    }
  };

  const handleCorrectionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCorrectionError(null);
    if (!correctionForm.reason.trim()) {
      setCorrectionError(lang === "hi" ? "कृपया सुधार का कारण लिखें।" : "Please provide a reason for the attendance correction.");
      return;
    }
    submitCorrectionInStore({
      employeeName,
      employeeCode,
      department: currentEmployeeProfile?.department || "Operations",
      date: new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }),
      requestedTime: correctionForm.requestedTime,
      reason: correctionForm.reason.trim(),
    });
    setShowCorrectionModal(false);
    setCorrectionForm({ requestedTime: "07:00 PM", reason: "" });
    const synced = await pushStoreToCloud(getCRMStore());
    showToast(
      synced
        ? (lang === "hi" ? "✓ हाज़िरी सुधार अनुरोध एडमिन को भेजा गया!" : "✓ Attendance correction request submitted to Admin!")
        : (lang === "hi" ? "⚠️ अनुरोध ऑफलाइन सहेजा गया (Sync Pending)।" : "⚠️ Saved locally — cloud sync pending.")
    );
  };

  const handleAdvanceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdvanceError(null);
    if (!advanceForm.amount || Number(advanceForm.amount) <= 0) {
      setAdvanceError(lang === "hi" ? "कृपया मान्य अग्रिम राशि दर्ज करें।" : "Please enter a valid advance amount.");
      return;
    }

    applyAdvanceInStore({
      employee: employeeName,
      code: employeeCode,
      department: currentEmployeeProfile?.department || "Operations",
      amount: Number(advanceForm.amount),
      reason: advanceForm.reason.trim() || "Emergency expense",
      mode: advanceForm.repaymentTerm,
    });

    setShowAdvanceModal(false);
    const amt = Number(advanceForm.amount);
    setAdvanceForm({
      amount: "5000",
      repaymentTerm: "SALARY_DEDUCTION",
      reason: "",
    });

    const synced = await pushStoreToCloud(getCRMStore());
    showToast(
      synced
        ? `✓ Salary advance request for ₹${amt.toLocaleString()} forwarded to Admin!`
        : `⚠️ Advance request saved offline (₹${amt.toLocaleString()}) — Sync Pending.`
    );
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    if (!passwordForm.currentPassword.trim()) {
      setPasswordError(lang === "hi" ? "कृपया वर्तमान पासवर्ड दर्ज करें।" : "Current password is required.");
      return;
    }
    if (passwordForm.newPassword.length < 6) {
      setPasswordError(lang === "hi" ? "नया पासवर्ड कम से कम 6 अक्षरों का होना चाहिए।" : "Password must be at least 6 characters long.");
      return;
    }
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      setPasswordError(lang === "hi" ? "नया पासवर्ड और पुष्टि पासवर्ड मेल नहीं खाते!" : "New password and confirm password do not match!");
      return;
    }

    setPasswordSaving(true);
    const res = await changePasswordViaSync({
      currentPassword: passwordForm.currentPassword,
      newPassword: passwordForm.newPassword,
    });
    setPasswordSaving(false);

    if (!res.ok) {
      setPasswordError(res.error || (lang === "hi" ? "पासवर्ड अपडेट विफल रहा।" : "Failed to update password."));
      return;
    }

    updateEmployeePasswordInStore(employeeCode, passwordForm.newPassword);
    setIsChangingPassword(false);
    setPasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
    showToast(
      lang === "hi"
        ? "✓ पासवर्ड सफलतापूर्वक बदल दिया गया! अगली बार नए पासवर्ड से लॉगिन करें।"
        : "✓ Password updated successfully! Use your new password on next login."
    );
  };

  return (
    <div className="space-y-6 font-sans pb-12">
      <ConfirmDialog
        open={showCheckOutConfirm}
        title={lang === "hi" ? "चेक-आउट की पुष्टि करें" : "Confirm Shift Check Out"}
        description={
          lang === "hi"
            ? "क्या आप आज की शिफ्ट समाप्त करके चेक-आउट करना चाहते हैं? चेक-आउट के बाद शिफ्ट केवल एडमिन ही पुनः शुरू (Reopen) कर पाएंगे।"
            : "Are you sure you want to end today's shift and check out? Once checked out, only Admin can reopen your shift."
        }
        confirmLabel={lang === "hi" ? "हाँ, चेक-आउट करें" : "Yes, Check Out"}
        cancelLabel={lang === "hi" ? "रद्द करें" : "Cancel"}
        variant="danger"
        onConfirm={() => {
          setShowCheckOutConfirm(false);
          void handleCheckOut();
        }}
        onCancel={() => setShowCheckOutConfirm(false)}
      />

      {/* Toast */}
      {toastMessage && (
        <div className="fixed top-16 inset-x-4 z-50 max-w-md mx-auto bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-2xl border border-slate-700 flex items-center gap-3 animate-in fade-in slide-in-from-top-4">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-xs font-medium">{toastMessage}</span>
        </div>
      )}

      {/* Compact Greeting Bar (Profile shortcut with dynamic department) */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight truncate">
            {lang === "hi" ? `नमस्ते, ${firstName}` : `Hello, ${firstName}`}
          </h1>
          <p className="text-xs text-slate-500 font-medium truncate">
            {currentEmployeeProfile?.designation || currentEmployeeProfile?.department || "Operations"} •{" "}
            {lang === "hi" ? "आज की लाइव शिफ्ट" : "Live Shift & Operations"}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowProfileModal(true)}
          aria-label={lang === "hi" ? "प्रोफ़ाइल व पासवर्ड खोलें" : "Open Profile & Account"}
          className="w-10 h-10 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 flex items-center justify-center transition-all cursor-pointer shadow-2xs shrink-0"
          title={lang === "hi" ? "प्रोफ़ाइल" : "Profile"}
        >
          <User size={18} className="text-slate-700" />
        </button>
      </div>

      {/* Slim Notification Status Pill right above Hero (Ref 1) */}
      <PhoneNotificationBanner userCode={employeeCode} isEmployee={true} />

      {/* DARK-SLATE HERO SHIFT CARD (Ref 1 Daylight Operational Focal Point) */}
      <div className="bg-gradient-to-br from-[#0f172a] via-[#131f38] to-[#1e293b] text-white rounded-3xl p-5 shadow-xl border border-slate-800 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                shiftState === "ACTIVE"
                  ? "bg-emerald-400 animate-pulse"
                  : shiftState === "ON_BREAK"
                  ? "bg-amber-400 animate-pulse"
                  : shiftState === "COMPLETED"
                  ? "bg-blue-400"
                  : "bg-slate-400"
              }`}
            />
            <span className="text-xs font-bold text-slate-200 truncate">
              {lang === "hi" ? "आज की शिफ्ट" : "Today's Shift"} •{" "}
              {shiftState === "COMPLETED"
                ? lang === "hi"
                  ? "पूर्ण"
                  : "Completed"
                : shiftState === "ACTIVE"
                ? lang === "hi"
                  ? "सक्रिय"
                  : "Active"
                : shiftState === "ON_BREAK"
                ? lang === "hi"
                  ? "ब्रेक पर"
                  : "On Break"
                : lang === "hi"
                ? "लंबित"
                : "Not Started"}
            </span>
          </div>

          <span
            className={`text-[10px] font-bold px-2.5 py-1 rounded-full shrink-0 ${
              shiftState === "ACTIVE" || shiftState === "COMPLETED"
                ? "bg-emerald-600/90 text-white"
                : shiftState === "ON_BREAK"
                ? "bg-amber-500/90 text-white"
                : "bg-slate-700/80 text-slate-200"
            }`}
          >
            {shiftState === "ACTIVE" || shiftState === "COMPLETED"
              ? distanceMeters !== null
                ? `${lang === "hi" ? "GPS सत्यापित" : "GPS Verified"} (${distanceMeters}m)`
                : lang === "hi"
                ? "ड्यूटी सत्यापित"
                : "Shift Verified"
              : `${shiftStart} - ${shiftEnd}`}
          </span>
        </div>

        {/* High-Contrast Oversized Monospace Timer (Ref 1) */}
        <div className="flex items-baseline gap-2 pt-0.5">
          <span className="text-3xl sm:text-4xl font-extrabold font-mono tabular-nums tracking-tight text-white">
            {String(Math.floor(secondsElapsed / 3600)).padStart(2, "0")}h{" "}
            {String(Math.floor((secondsElapsed % 3600) / 60)).padStart(2, "0")}m
          </span>
          <span className="text-xs font-medium text-slate-400 tabular-nums">
            / {requiredDailyHours}h {lang === "hi" ? "लक्ष्य" : "target"}
          </span>
        </div>

        {/* Progress Bar */}
        <div className="w-full bg-slate-700/80 rounded-full h-2.5 overflow-hidden">
          <div
            className="bg-blue-500 h-full rounded-full transition-all duration-500"
            style={{ width: `${shiftState === "NOT_STARTED" ? 0 : shiftProgressPercent}%` }}
          />
        </div>

        {/* Compact Check-In & Break Stats */}
        <div className="flex items-center justify-between text-xs text-slate-300 font-mono tabular-nums pt-0.5">
          <span>
            {lang === "hi" ? "चेक-इन:" : "Check-In:"}{" "}
            <strong className="text-white">{checkInTime}</strong>
          </span>
          <span>
            {lang === "hi" ? "ब्रेक:" : "Break:"}{" "}
            <strong className="text-white">{Math.floor(breakSeconds / 60)}m</strong> / 60m
          </span>
        </div>

        {/* Tactile 44px+ Action Controls (No COMPLETED reset bypass) */}
        <div className="pt-1">
          {shiftState === "NOT_STARTED" && (
            <button
              type="button"
              onClick={handleOpenCheckIn}
              className="w-full min-h-[48px] py-3.5 bg-[#1a73e8] hover:bg-blue-600 text-white rounded-2xl font-bold text-sm shadow-lg shadow-blue-950/40 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99]"
            >
              <Clock size={18} />
              <span>{lang === "hi" ? "चेक-इन करें (GPS / दुकान QR)" : "Check In Now (GPS / Shop QR)"}</span>
            </button>
          )}

          {shiftState === "ACTIVE" && (
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={handleStartBreak}
                className="min-h-[46px] py-3 bg-amber-600 hover:bg-amber-500 text-white rounded-2xl font-bold text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-sm"
              >
                <Coffee size={16} />
                <span>{lang === "hi" ? "ब्रेक शुरू करें" : "Start Break"}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowCheckOutConfirm(true)}
                className="min-h-[46px] py-3 bg-white hover:bg-slate-100 text-red-600 rounded-2xl font-bold text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-sm"
              >
                <LogOut size={16} />
                <span>{lang === "hi" ? "चेक-आउट करें" : "Check Out"}</span>
              </button>
            </div>
          )}

          {shiftState === "ON_BREAK" && (
            <button
              type="button"
              onClick={handleEndBreak}
              className="w-full min-h-[48px] py-3.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-2xl font-bold text-sm shadow-sm transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Coffee size={18} />
              <span>{lang === "hi" ? "ब्रेक समाप्त और काम शुरू" : "End Break & Resume Work"}</span>
            </button>
          )}

          {shiftState === "COMPLETED" && (
            <div className="text-center py-3 text-xs font-bold text-emerald-300 bg-emerald-950/60 rounded-2xl border border-emerald-700/50 flex items-center justify-center gap-1.5 tabular-nums">
              <CheckCircle2 size={16} className="text-emerald-400" />
              <span>
                {lang === "hi" ? "आज की शिफ्ट पूरी हुई" : "Day Shift Completed"} ({formatHoursMinutes(secondsElapsed)})
                {checkOutTime !== "—" ? ` • Out ${checkOutTime}` : ""}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* 2-Card Action Grid matching Ref 1 (Order Pool & My Tasks) */}
      <div className="grid grid-cols-2 gap-3">
        <Link
          href="/app/orders"
          className="bg-white border border-slate-200/90 hover:border-blue-300 rounded-3xl p-4 shadow-xs transition-all flex flex-col justify-between group cursor-pointer"
        >
          <div className="flex items-center gap-2 text-slate-600">
            <Package size={16} className="text-slate-700 shrink-0" />
            <span className="text-xs font-bold text-slate-800 truncate">
              {lang === "hi" ? "ऑर्डर पूल" : "Order Pool"}
            </span>
          </div>
          <div className="my-2">
            <span className="text-3xl font-extrabold text-slate-900 font-mono tabular-nums block leading-none">
              {availableOrdersCount}
            </span>
            {availableOrdersCount > 0 ? (
              <span className="inline-block mt-2 text-[10px] bg-red-50 text-red-700 border border-red-200 font-bold px-2 py-0.5 rounded-full animate-pulse">
                {lang === "hi" ? "क्लेम के लिए तैयार" : "Urgent Pool"}
              </span>
            ) : (
              <span className="inline-block mt-2 text-[10px] bg-slate-100 text-slate-500 font-semibold px-2 py-0.5 rounded-full">
                {lang === "hi" ? "कोई लंबित नहीं" : "All Claimed"}
              </span>
            )}
          </div>
          <span className="text-xs text-[#1a73e8] font-bold group-hover:translate-x-0.5 transition-transform">
            {lang === "hi" ? "पूल खोलें →" : "Open Pool →"}
          </span>
        </Link>

        <Link
          href="/app/tasks"
          className="bg-white border border-slate-200/90 hover:border-blue-300 rounded-3xl p-4 shadow-xs transition-all flex flex-col justify-between group cursor-pointer"
        >
          <div className="flex items-center gap-2 text-slate-600">
            <CheckCircle2 size={16} className="text-slate-700 shrink-0" />
            <span className="text-xs font-bold text-slate-800 truncate">
              {lang === "hi" ? "मेरे कार्य" : "My Tasks"}
            </span>
          </div>
          <div className="my-2">
            <span className="text-3xl font-extrabold text-slate-900 font-mono tabular-nums block leading-none">
              {openTasksCount}
            </span>
            {openTasksCount > 0 ? (
              <span className="inline-block mt-2 text-[10px] bg-amber-50 text-amber-800 border border-amber-200 font-bold px-2 py-0.5 rounded-full">
                {lang === "hi" ? "आज देय" : "Due Today"}
              </span>
            ) : (
              <span className="inline-block mt-2 text-[10px] bg-emerald-50 text-emerald-700 font-semibold px-2 py-0.5 rounded-full">
                {lang === "hi" ? "सभी पूर्ण" : "All Caught Up"}
              </span>
            )}
          </div>
          <span className="text-xs text-[#1a73e8] font-bold group-hover:translate-x-0.5 transition-transform">
            {lang === "hi" ? "कार्य देखें →" : "View Tasks →"}
          </span>
        </Link>
      </div>

      {/* Staff Services 4-Tile Strip matching Ref 1 */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
            {lang === "hi" ? "स्टाफ सेवाएं" : "Staff Services"}
          </h3>
          <Link href="/app/payroll" className="text-[11px] font-bold text-blue-600 flex items-center gap-0.5">
            <span>{lang === "hi" ? "सभी देखें" : "All"}</span>
            <ChevronRight size={13} />
          </Link>
        </div>

        <div className="grid grid-cols-4 gap-2">
          <Link
            href="/app/leaves"
            className="bg-white border border-slate-200/90 hover:border-blue-300 rounded-2xl p-2.5 flex flex-col items-center justify-center text-center gap-1.5 shadow-2xs min-h-[76px]"
          >
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <Calendar size={18} />
            </div>
            <span className="text-[11px] font-bold text-slate-800 leading-tight">
              {lang === "hi" ? "छुट्टियां" : "Leaves"}
            </span>
          </Link>

          <button
            type="button"
            onClick={() => {
              setAdvanceError(null);
              setShowAdvanceModal(true);
            }}
            className="bg-white border border-slate-200/90 hover:border-emerald-300 rounded-2xl p-2.5 flex flex-col items-center justify-center text-center gap-1.5 shadow-2xs min-h-[76px] cursor-pointer"
          >
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <DollarSign size={18} />
            </div>
            <span className="text-[11px] font-bold text-slate-800 leading-tight">
              {lang === "hi" ? "एडवांस" : "Advance"}
            </span>
          </button>

          <Link
            href="/app/complaints"
            className="bg-white border border-slate-200/90 hover:border-purple-300 rounded-2xl p-2.5 flex flex-col items-center justify-center text-center gap-1.5 shadow-2xs min-h-[76px]"
          >
            <div className="w-9 h-9 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
              <Headphones size={18} />
            </div>
            <span className="text-[11px] font-bold text-slate-800 leading-tight">
              {lang === "hi" ? "हेल्पडेस्क" : "Helpdesk"}
            </span>
          </Link>

          <Link
            href="/app/payroll"
            className="bg-white border border-slate-200/90 hover:border-amber-300 rounded-2xl p-2.5 flex flex-col items-center justify-center text-center gap-1.5 shadow-2xs min-h-[76px]"
          >
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
              <Wallet size={18} />
            </div>
            <span className="text-[11px] font-bold text-slate-800 leading-tight">
              {lang === "hi" ? "पेस्लिप" : "Payslip"}
            </span>
          </Link>
        </div>
      </div>

      {/* Compact Time Correction & Shift Support Row */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 flex items-center justify-between gap-3 shadow-2xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 flex items-center justify-center shrink-0">
            <Bell size={16} />
          </div>
          <div className="min-w-0">
            <h4 className="text-xs font-bold text-slate-900 truncate">
              {lang === "hi" ? "समय सुधार / शिफ्ट सहायता" : "Attendance Time Correction"}
            </h4>
            <p className="text-[11px] text-slate-500 truncate">
              {lang === "hi"
                ? `शिफ्ट ${shiftStart} - ${shiftEnd} • छूटे हुए पंच ठीक करें`
                : `Shift ${shiftStart} - ${shiftEnd} • Fix missed check-in/out`}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setCorrectionError(null);
            setShowCorrectionModal(true);
          }}
          className="px-3 min-h-[38px] bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold shrink-0 cursor-pointer"
        >
          {lang === "hi" ? "अनुरोध करें" : "Request"}
        </button>
      </div>

      {/* CHECK-IN MODAL (GPS VERIFIED - 1 TAP) */}
      {showCheckInModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#1a73e8]" />
                <h3 className="text-base font-bold text-slate-900">Attendance Verification</h3>
              </div>
              <button
                onClick={() => setShowCheckInModal(false)}
                className="p-1 rounded-full text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Strict GPS Geofence Verification Card */}
            {gpsState === "LOCATING" && (
              <div className="p-4 rounded-2xl bg-blue-50/80 border border-blue-200 space-y-2 animate-pulse">
                <div className="flex items-center justify-between text-xs font-bold text-blue-900">
                  <span className="flex items-center gap-1.5">
                    <RefreshCw className="w-4 h-4 text-blue-600 animate-spin" />
                    GPS उपग्रह से लोकेशन जांची जा रही है...
                  </span>
                  <span className="bg-blue-100 text-blue-800 px-2.5 py-0.5 rounded-full text-[10px] font-bold">
                    माप रहे हैं...
                  </span>
                </div>
                <p className="text-xs text-blue-800">
                  दुकान परिसर से रीयल-टाइम दूरी मापी जा रही है। कृपया 2-3 सेकंड रुकें...
                </p>
              </div>
            )}

            {gpsState === "OUTSIDE_GEOFENCE" && (
              <div className="p-4 rounded-2xl bg-red-50 border-2 border-red-300 space-y-2 animate-in fade-in">
                <div className="flex items-center justify-between text-xs font-bold text-red-900">
                  <span className="flex items-center gap-1.5">
                    <X className="w-4 h-4 text-red-600 stroke-[3]" />
                    ❌ दुकान की सीमा से बाहर (Check-In Blocked)
                  </span>
                  <span className="bg-red-200 text-red-900 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase">
                    अनुमति नहीं है
                  </span>
                </div>
                <div className="bg-white p-3 rounded-xl border border-red-200 font-mono text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-500">दुकान से आपकी दूरी:</span>
                    <strong className="text-red-600 text-sm">{distanceMeters} मीटर</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">अनुमत अधिकतम सीमा:</span>
                    <strong className="text-slate-800">केवल {settingsGeofenceRadius} मीटर</strong>
                  </div>
                  {gpsAccuracy && (
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>GPS Accuracy:</span>
                      <span>±{gpsAccuracy}m</span>
                    </div>
                  )}
                </div>
                <p className="text-xs text-red-700 font-medium leading-relaxed">
                  ⚠️ आप दुकान से काफी दूर हैं। चेक-इन करने के लिए कृपया दुकान परिसर में आएं (दूरी {settingsGeofenceRadius} मीटर के अंदर होनी चाहिए)।
                </p>
                <button
                  type="button"
                  onClick={fetchAndVerifyLocation}
                  className="w-full py-1.5 bg-red-100 hover:bg-red-200 text-red-800 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw size={12} />
                  <span>दूरी दोबारा मापें (Re-check GPS)</span>
                </button>
              </div>
            )}

            {gpsState === "VERIFIED" && (
              <div className="p-4 rounded-2xl bg-emerald-50 border-2 border-emerald-300 space-y-2 animate-in fade-in">
                <div className="flex items-center justify-between text-xs font-bold text-emerald-900">
                  <span className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ✓ दुकान परिसर में उपस्थित (Verified)
                  </span>
                  <span className="bg-emerald-200 text-emerald-900 px-2.5 py-0.5 rounded-full text-[10px] font-bold">
                    सत्यापित
                  </span>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-emerald-200 font-mono text-xs flex justify-between items-center">
                  <span className="text-slate-600">दुकान से दूरी:</span>
                  <span className="font-extrabold text-emerald-700 text-sm">
                    {distanceMeters}m (सीमा: {settingsGeofenceRadius}m)
                  </span>
                </div>
                <p className="text-[11px] text-emerald-800">
                  ✓ आपकी लाइव GPS लोकेशन दुकान की परिधि के अंदर पाई गई है। अब आप चेक-इन कर सकते हैं।
                </p>
              </div>
            )}

            {(gpsState === "PERMISSION_DENIED" || gpsState === "UNAVAILABLE") && (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 space-y-2 animate-in fade-in">
                <div className="flex items-center justify-between text-xs font-bold text-amber-900">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                    लोकेशन अनुमति आवश्यक (GPS Required)
                  </span>
                </div>
                <p className="text-xs text-amber-800 leading-relaxed">
                  {gpsErrorMsg || "चेक-इन के लिए आपके फोन का GPS ऑन होना और ब्राउज़र में Location Allow होना आवश्यक है।"}
                </p>
                <button
                  type="button"
                  onClick={fetchAndVerifyLocation}
                  className="w-full py-1.5 bg-amber-200 hover:bg-amber-300 text-amber-900 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw size={12} />
                  <span>GPS अनुमति दोबारा जांचें (Retry)</span>
                </button>
              </div>
            )}

            <div className="space-y-2.5">
              {/* Legitimate Camera QR Scan Option */}
              <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-2xl space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <QrCode className="w-4 h-4 text-blue-600" />
                    {lang === "hi" ? "दुकान QR कोड सत्यापन" : "Shop Counter Dynamic QR"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowScannerModal(true)}
                  className="w-full min-h-[44px] py-2.5 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer active:scale-95"
                >
                  <Camera size={16} />
                  <span>{lang === "hi" ? "📷 दुकान QR कोड कैमरा से स्कैन करें" : "📷 Scan Rotating Shop QR Code"}</span>
                </button>
              </div>

              {checkInError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs font-semibold text-red-700">
                  {checkInError}
                </div>
              )}

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <QrCode className="w-4 h-4 text-slate-500" /> {lang === "hi" ? "काउंटर QR टोकन दर्ज करें (यदि स्कैन न हो सके)" : "Manual Shop QR Token (WCRM-SHOP-...)"}
                </label>
                <input
                  type="text"
                  placeholder="WCRM-SHOP-..."
                  value={qrInput}
                  onChange={(e) => {
                    setCheckInError(null);
                    setQrInput(e.target.value);
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs text-slate-900 font-mono focus:bg-white"
                />
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowCheckInModal(false)}
                className="w-1/3 min-h-[44px] py-2.5 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer hover:bg-slate-50"
              >
                {lang === "hi" ? "रद्द करें" : "Cancel"}
              </button>
              {(() => {
                const isQrValid = isValidShopQrToken(qrInput);
                const canCheckIn = isQrValid || gpsState === "VERIFIED";

                return (
                  <button
                    type="button"
                    disabled={!canCheckIn}
                    onClick={() => void handleConfirmCheckIn()}
                    className={`w-2/3 min-h-[44px] py-2.5 rounded-xl text-xs font-bold shadow-xs transition-all flex items-center justify-center gap-1.5 ${
                      canCheckIn
                        ? "bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer active:scale-95 shadow-md shadow-emerald-600/20"
                        : "bg-slate-200 text-slate-400 cursor-not-allowed border border-slate-300"
                    }`}
                  >
                    {isQrValid ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{lang === "hi" ? "✓ QR से चेक-इन पक्का करें" : "✓ Confirm Check In (QR Verified)"}</span>
                      </>
                    ) : gpsState === "LOCATING" ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>{lang === "hi" ? "लोकेशन जांच रहे हैं..." : "Locating GPS..."}</span>
                      </>
                    ) : gpsState === "VERIFIED" ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{lang === "hi" ? `✓ GPS से चेक-इन करें (${distanceMeters}m)` : `✓ Confirm GPS Check In (${distanceMeters}m)`}</span>
                      </>
                    ) : (
                      <>
                        <QrCode className="w-4 h-4" />
                        <span>{lang === "hi" ? "GPS या दुकान QR से सत्यापित करें" : "Scan Shop QR or Verify GPS"}</span>
                      </>
                    )}
                  </button>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* SALARY ADVANCE REQUEST MODAL */}
      {showAdvanceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <DollarSign className="w-5 h-5 text-indigo-600" />
                <h3 className="text-base font-bold text-slate-900">
                  {lang === "hi" ? "वेतन अग्रिम के लिए आवेदन" : "Apply for Salary Advance"}
                </h3>
              </div>
              <button
                onClick={() => setShowAdvanceModal(false)}
                className="p-1 rounded-full text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAdvanceSubmit} className="space-y-4">
              {advanceError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-[11px] font-bold text-red-700 flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{advanceError}</span>
                </div>
              )}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">
                  {lang === "hi" ? "अनुरोधित राशि (₹) *" : "Requested Amount (₹) *"}
                </label>
                <input
                  type="number"
                  min={500}
                  step={500}
                  required
                  placeholder="e.g. 5000"
                  value={advanceForm.amount}
                  onChange={(e) => {
                    setAdvanceForm({ ...advanceForm, amount: e.target.value });
                    setAdvanceError(null);
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-base font-bold text-slate-900 font-mono focus:bg-white"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">
                  {lang === "hi" ? "चुकौती का तरीका" : "Repayment Mode"}
                </label>
                <select
                  value={advanceForm.repaymentTerm}
                  onChange={(e) =>
                    setAdvanceForm({
                      ...advanceForm,
                      repaymentTerm: e.target.value as AdvanceRequest["mode"],
                    })
                  }
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 font-medium focus:bg-white"
                >
                  <option value="SALARY_DEDUCTION">
                    {lang === "hi" ? "अगले महीने के वेतन से कटौती" : "Auto-deduct in next monthly payroll"}
                  </option>
                  <option value="INSTALLMENTS">
                    {lang === "hi" ? "2 मासिक किस्तों में (50% प्रत्येक)" : "2 Monthly installments (50% each)"}
                  </option>
                  <option value="CASH">
                    {lang === "hi" ? "सीधा नकद भुगतान" : "Direct cash settlement"}
                  </option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">
                  {lang === "hi" ? "कारण / आपातकालीन आवश्यकता *" : "Reason / Emergency Note *"}
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder={lang === "hi" ? "कारण बताएं (चिकित्सा, पारिवारिक आपातकाल, आदि)..." : "Medical expenses, family emergency, repair..."}
                  value={advanceForm.reason}
                  onChange={(e) => setAdvanceForm({ ...advanceForm, reason: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:bg-white"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAdvanceModal(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer hover:bg-slate-50"
                >
                  {lang === "hi" ? "रद्द करें" : "Cancel"}
                </button>
                <button
                  type="submit"
                  className="flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-xs cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" /> {lang === "hi" ? "आवेदन जमा करें" : "Submit Request"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EMPLOYEE PROFILE & CHANGE PASSWORD MODAL */}
      {showProfileModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 max-h-[90vh] overflow-y-auto space-y-5">
            <div className="flex items-start justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white font-extrabold flex items-center justify-center text-lg shadow-sm">
                  {employeeName.charAt(0)}
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">{employeeName}</h3>
                  <p className="text-xs text-slate-500 font-mono">
                    {employeeCode} • {currentEmployeeProfile?.designation || user?.role || "Operations"}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowProfileModal(false)}
                className="p-1 rounded-full text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Profile Overview */}
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-3.5 rounded-2xl border border-slate-100">
                <div>
                  <span className="text-slate-400 font-bold uppercase text-[10px]">
                    {lang === "hi" ? "मासिक वेतन" : "Monthly Salary"}
                  </span>
                  <div className="font-bold text-slate-900 font-mono mt-0.5">
                    {currentEmployeeProfile?.baseSalary ? `₹${Number(currentEmployeeProfile.baseSalary).toLocaleString()} / mo` : "—"}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400 font-bold uppercase text-[10px]">
                    {lang === "hi" ? "छुट्टी कोटा" : "Leave Quota"}
                  </span>
                  <div className="font-bold text-emerald-700 mt-0.5">
                    {(() => {
                      const cl = Number(currentEmployeeProfile?.casualLeaves) || 0;
                      const sl = Number(currentEmployeeProfile?.sickLeaves) || 0;
                      return cl > 0 || sl > 0 ? `${cl} CL / ${sl} SL` : "—";
                    })()}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400 font-bold uppercase text-[10px]">
                    {lang === "hi" ? "फ़ोन नंबर" : "Contact Phone"}
                  </span>
                  <div className="font-semibold text-slate-800 mt-0.5">
                    {currentEmployeeProfile?.phone || (user as { phone?: string } | null)?.phone || "—"}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400 font-bold uppercase text-[10px]">
                    {lang === "hi" ? "यूपीआई आईडी" : "UPI ID"}
                  </span>
                  <div className="font-mono text-slate-800 mt-0.5">
                    {currentEmployeeProfile?.upiId || "—"}
                  </div>
                </div>
              </div>

              {/* Password Section */}
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Key size={16} className="text-blue-600" />
                    <span className="text-xs font-bold text-slate-900">
                      {lang === "hi" ? "खाता पासवर्ड" : "Account Password"}
                    </span>
                  </div>
                  {!isChangingPassword && (
                    <button
                      onClick={() => setIsChangingPassword(true)}
                      className="text-xs font-bold text-[#1a73e8] hover:underline cursor-pointer"
                    >
                      {lang === "hi" ? "पासवर्ड बदलें" : "Change Password"}
                    </button>
                  )}
                </div>

                {isChangingPassword ? (
                  <form onSubmit={handlePasswordChange} className="space-y-2.5 pt-1">
                    {passwordError && (
                      <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs font-semibold text-red-700">
                        {passwordError}
                      </div>
                    )}
                    <input
                      type="password"
                      required
                      placeholder={lang === "hi" ? "वर्तमान पासवर्ड" : "Current password"}
                      value={passwordForm.currentPassword}
                      onChange={(e) => {
                        setPasswordError(null);
                        setPasswordForm({ ...passwordForm, currentPassword: e.target.value });
                      }}
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                    <input
                      type="password"
                      required
                      placeholder={lang === "hi" ? "नया पासवर्ड (न्यूनतम 6 अक्षर)" : "New password (min 6 chars)"}
                      value={passwordForm.newPassword}
                      onChange={(e) => {
                        setPasswordError(null);
                        setPasswordForm({ ...passwordForm, newPassword: e.target.value });
                      }}
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                    <input
                      type="password"
                      required
                      placeholder={lang === "hi" ? "नए पासवर्ड की पुष्टि करें" : "Confirm new password"}
                      value={passwordForm.confirmPassword}
                      onChange={(e) => {
                        setPasswordError(null);
                        setPasswordForm({ ...passwordForm, confirmPassword: e.target.value });
                      }}
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setIsChangingPassword(false);
                          setPasswordError(null);
                        }}
                        className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-semibold text-slate-600 cursor-pointer"
                      >
                        {lang === "hi" ? "रद्द करें" : "Cancel"}
                      </button>
                      <button
                        type="submit"
                        disabled={passwordSaving}
                        className="px-4 py-1.5 bg-[#1a73e8] hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold cursor-pointer"
                      >
                        {passwordSaving ? "..." : (lang === "hi" ? "पासवर्ड सहेजें" : "Update Password")}
                      </button>
                    </div>
                  </form>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    {lang === "hi" ? "कर्मचारी आईडी से लॉगिन है। व्यक्तिगत पासवर्ड सेट करने हेतु पासवर्ड बदलें पर टैप करें।" : "Logged in with employee credentials. Click change password to set your personal password."}
                  </p>
                )}
              </div>

              {/* Install PWA Prompt inside profile modal */}
              <div className="p-3.5 bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-blue-500/10 border border-emerald-500/30 rounded-2xl flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                    <Smartphone size={16} />
                  </div>
                  <div>
                    <h5 className="text-xs font-bold text-slate-900">
                      {lang === "hi" ? "फोन की होम स्क्रीन पर जोड़ें" : "Add App to Phone Home Screen"}
                    </h5>
                    <p className="text-[10px] text-slate-500">
                      {lang === "hi" ? "फुल स्क्रीन ऐप और तेज परफॉरमेंस के लिए" : "Full-screen native-like app experience"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowProfileModal(false);
                    if (typeof window !== "undefined") {
                      window.dispatchEvent(new CustomEvent("open-pwa-install-modal"));
                    }
                  }}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-xs flex items-center gap-1 cursor-pointer shrink-0 shadow-xs active:scale-95"
                >
                  <Download size={12} />
                  <span>{lang === "hi" ? "जोड़ें" : "Install"}</span>
                </button>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
              <button
                onClick={async () => {
                  await logout();
                  window.location.href = "/";
                }}
                className="flex items-center gap-1.5 px-4 py-2 bg-red-50 hover:bg-red-100 text-red-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
              >
                <LogOut size={14} /> {lang === "hi" ? "लॉग आउट करें" : "Sign Out"}
              </button>

              <button
                onClick={() => setShowProfileModal(false)}
                className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                {lang === "hi" ? "पूर्ण" : "Done"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CORRECTION MODAL */}
      {showCorrectionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                {lang === "hi" ? "हाज़िरी समय सुधार अनुरोध" : "Request Attendance Correction"}
              </h3>
              <button
                onClick={() => setShowCorrectionModal(false)}
                className="p-1 rounded-full text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCorrectionSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">
                  {lang === "hi" ? "अनुरोधित चेक-आउट समय" : "Requested Check-out Time"}
                </label>
                <input
                  type="text"
                  required
                  value={correctionForm.requestedTime}
                  onChange={(e) =>
                    setCorrectionForm({ ...correctionForm, requestedTime: e.target.value })
                  }
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 font-mono focus:bg-white"
                />
              </div>

              {correctionError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs font-semibold text-red-700">
                  {correctionError}
                </div>
              )}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">
                  {lang === "hi" ? "पंच छूटने का कारण *" : "Reason for Missed Punch *"}
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder={lang === "hi" ? "कारण बताएं (जैसे: ग्राहक डिलीवरी पर बाहर थे)..." : "Explain why check-out was missed (e.g. out on client delivery)..."}
                  value={correctionForm.reason}
                  onChange={(e) =>
                    setCorrectionForm({ ...correctionForm, reason: e.target.value })
                  }
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-900 focus:bg-white"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCorrectionModal(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer hover:bg-slate-50"
                >
                  {lang === "hi" ? "रद्द करें" : "Cancel"}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#1a73e8] hover:bg-blue-700 text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  {lang === "hi" ? "अनुमोदन हेतु जमा करें" : "Submit for Approval"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CAMERA QR SCANNER MODAL */}
      <QRScannerModal
        isOpen={showScannerModal}
        onClose={() => setShowScannerModal(false)}
        onScanSuccess={(token) => {
          if (!isValidShopQrToken(token)) {
            setCheckInError(
              lang === "hi"
                ? "अमान्य QR कोड। कृपया केवल दुकान काउंटर का लाइव QR कोड स्कैन करें।"
                : "Invalid QR code. Please scan the live rotating Shop Counter QR."
            );
            return;
          }
          setCheckInError(null);
          setQrInput(token);
          setGpsState("VERIFIED");
          showToast(lang === "hi" ? "✓ दुकान QR कोड सफलतापूर्वक स्कैन हुआ!" : "✓ Shop QR successfully scanned!");
        }}
      />
    </div>
  );
}
