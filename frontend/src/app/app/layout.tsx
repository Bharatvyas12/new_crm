"use client";

import React, { useEffect, useState, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Home,
  Clock,
  CheckSquare,
  Package,
  LayoutGrid,
  RefreshCw,
  Calendar,
  AlertTriangle,
  Wallet,
  LogOut,
  WifiOff,
  X,
  ChevronRight,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useLanguage } from "@/lib/i18n";
import { useAuth } from "@/lib/hooks/use-auth";
import {
  getCRMStore,
  subscribeToCRMStore,
  isTaskAssignedToEmployee,
  isOrderAssignedToEmployee,
  isShiftForToday,
} from "@/lib/store";
import {
  pullStoreFromCloud,
  respondEmployeeLocationPing,
  forceSyncNow,
  hasCloudSyncedThisSession,
  isSyncOfflineOrPending,
  getLastPushError,
  getSyncToken,
} from "@/lib/syncEngine";
import { NotificationCenter } from "@/components/NotificationCenter";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  sendSystemPhoneNotification,
  ensureWebPushSubscribed,
} from "@/lib/phoneNotifications";

const employeeNav = [
  { href: "/app", labelKey: "dashboard", defaultLabel: "Home", icon: Home, badgeKey: "home" },
  { href: "/app/attendance", labelKey: "attendance", defaultLabel: "Attendance", icon: Clock, badgeKey: "attendance" },
  { href: "/app/tasks", labelKey: "tasks", defaultLabel: "Tasks", icon: CheckSquare, badgeKey: "tasks" },
  { href: "/app/orders", labelKey: "orders", defaultLabel: "Orders", icon: Package, badgeKey: "orders" },
];

const EMP_SEEN_KEYS = {
  home: "wcrm_emp_seen_home",
  attendance: "wcrm_emp_seen_attendance",
  leaves: "wcrm_emp_seen_leaves",
  complaints: "wcrm_emp_seen_complaints",
  payroll: "wcrm_emp_seen_payroll",
};

function parseEmpTimestamp(raw?: string | number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (!raw) return 0;
  const parsed = new Date(String(raw).replace(/\s+at\s+/i, ", ")).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function parseTimeString(timeStr?: string): { hours: number; minutes: number } | null {
  if (!timeStr) return null;
  const match = timeStr.match(/(\d+):(\d+)(?:\s*(AM|PM))?/i);
  if (!match) return null;
  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const ampm = match[3]?.toUpperCase();
  if (ampm === "PM" && h < 12) h += 12;
  if (ampm === "AM" && h === 12) h = 0;
  return { hours: h, minutes: m };
}

export default function EmployeeLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, isLoading, logout } = useAuth();
  const { t, lang } = useLanguage();
  const [sessionTerminated, setSessionTerminated] = useState(false);

  const [hasHomeAlert, setHasHomeAlert] = useState(false);
  const [hasAttendanceAlert, setHasAttendanceAlert] = useState(false);
  const [hasPendingTasks, setHasPendingTasks] = useState(false);
  const [hasRevisionTask, setHasRevisionTask] = useState(false);
  const [ordersBadgeCount, setOrdersBadgeCount] = useState(0);
  const [hasLeavesAlert, setHasLeavesAlert] = useState(false);
  const [hasComplaintsAlert, setHasComplaintsAlert] = useState(false);
  const [hasPayrollAlert, setHasPayrollAlert] = useState(false);
  const [liveToast, setLiveToast] = useState<{ title: string; body: string; url: string } | null>(null);
  const [showServicesSheet, setShowServicesSheet] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [syncOffline, setSyncOffline] = useState(false);
  const [isManualSyncing, setIsManualSyncing] = useState(false);
  const respondedLocReqRef = useRef<string | null>(null);
  const [navigatingToHref, setNavigatingToHref] = useState<string | null>(null);
  const navTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingHref = navigatingToHref && navigatingToHref !== pathname ? navigatingToHref : null;

  const startRouteFeedback = (href: string) => {
    if (href === pathname) return;
    setNavigatingToHref(href);
    if (navTimeoutRef.current) clearTimeout(navTimeoutRef.current);
    navTimeoutRef.current = setTimeout(() => {
      setNavigatingToHref(null);
    }, 8000);
  };

  useEffect(() => {
    if (!isLoading && !user) {
      router.replace("/");
    }
  }, [user, isLoading, router]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      import("@/lib/syncEngine").then((mod) => mod.initCloudSync());
    }
    const updateHealth = () => {
      const missingToken = !getSyncToken();
      setSyncOffline(
        missingToken ||
          isSyncOfflineOrPending() ||
          (typeof navigator !== "undefined" && !navigator.onLine)
      );
    };
    updateHealth();
    window.addEventListener("wcrm_sync_health", updateHealth);
    window.addEventListener("wcrm_store_updated", updateHealth);
    window.addEventListener("online", updateHealth);
    window.addEventListener("offline", updateHealth);
    return () => {
      window.removeEventListener("wcrm_sync_health", updateHealth);
      window.removeEventListener("wcrm_store_updated", updateHealth);
      window.removeEventListener("online", updateHealth);
      window.removeEventListener("offline", updateHealth);
    };
  }, []);

  // Single Device Session Lock Listener (Only runs admin-unlock check after cloud pull completes)
  useEffect(() => {
    if (!user || user.role === "ADMIN") return;
    const empCode = (user.employee_id || user.id || "").trim().toUpperCase();
    if (!empCode) return;

    const checkDeviceSession = () => {
      const store = getCRMStore();
      const activeSession = store.activeSessions?.[empCode];
      const localSessionId =
        user.sessionId ||
        (typeof window !== "undefined" ? localStorage.getItem("wcrm_session_id") : null);
      const verifiedLock =
        typeof window !== "undefined" ? localStorage.getItem("wcrm_lock_verified") : null;

      const mismatch = Boolean(
        activeSession && localSessionId && activeSession.sessionId !== localSessionId
      );
      const unlockedByAdmin = Boolean(
        hasCloudSyncedThisSession() &&
          localSessionId &&
          verifiedLock === localSessionId &&
          store.activeSessions &&
          !activeSession
      );

      if (mismatch || unlockedByAdmin) {
        setSessionTerminated(true);
        void logout();
      }
    };

    checkDeviceSession();
    const unsubscribe = subscribeToCRMStore(checkDeviceSession);
    return () => unsubscribe();
  }, [user, logout]);

  // On-Demand Location Ping Listener (Single-shot GPS only when Admin requests Track)
  useEffect(() => {
    if (!user || user.role === "ADMIN") return;
    const empCode = (user.employee_id || user.id || "").trim().toUpperCase();
    if (!empCode) return;

    const handlePendingLocationPing = () => {
      const store = getCRMStore();
      const req = store.locationRequests?.[empCode];
      if (!req || req.status !== "PENDING" || !req.requestId) return;
      if (respondedLocReqRef.current === req.requestId) return;
      if (Date.now() - req.requestedTimestamp > 5 * 60 * 1000) return;

      respondedLocReqRef.current = req.requestId;

      if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
        void respondEmployeeLocationPing({
          employeeCode: empCode,
          requestId: req.requestId,
          error: "Geolocation unsupported on this device.",
        });
        return;
      }

      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          await respondEmployeeLocationPing({
            employeeCode: empCode,
            requestId: req.requestId,
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
          });
          await pullStoreFromCloud(true);
        },
        async (err) => {
          await respondEmployeeLocationPing({
            employeeCode: empCode,
            requestId: req.requestId,
            error: err?.message || "GPS permission denied or unavailable.",
          });
          await pullStoreFromCloud(true);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
      );
    };

    handlePendingLocationPing();
    const unsub = subscribeToCRMStore(handlePendingLocationPing);
    return () => unsub();
  }, [user]);

  useEffect(() => {
    if (user?.employee_id || user?.id) {
      ensureWebPushSubscribed(user.employee_id || user.id);
    }
  }, [user]);

  // Mark seen timestamps when user visits Employee sections
  useEffect(() => {
    if (typeof window === "undefined") return;
    const nowStr = String(Date.now());
    try {
      if (pathname === "/app") localStorage.setItem(EMP_SEEN_KEYS.home, nowStr);
      if (pathname.startsWith("/app/attendance")) localStorage.setItem(EMP_SEEN_KEYS.attendance, nowStr);
      if (pathname.startsWith("/app/leaves")) localStorage.setItem(EMP_SEEN_KEYS.leaves, nowStr);
      if (pathname.startsWith("/app/complaints")) localStorage.setItem(EMP_SEEN_KEYS.complaints, nowStr);
      if (pathname.startsWith("/app/payroll")) localStorage.setItem(EMP_SEEN_KEYS.payroll, nowStr);
    } catch {}
  }, [pathname]);

  // Listen for live foreground push alerts from syncEngine
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleToast = (ev: Event) => {
      const detail = (ev as CustomEvent<{ title?: string; body?: string; url?: string }>).detail;
      if (detail?.title) {
        setLiveToast({ title: detail.title, body: detail.body || "", url: detail.url || "/app" });
        setTimeout(() => setLiveToast(null), 5000);
      }
    };
    window.addEventListener("wcrm_live_toast", handleToast);
    return () => window.removeEventListener("wcrm_live_toast", handleToast);
  }, []);

  // Compute live badges across all 5 tabs & Services drawer and run independent 5-min reminder checks
  useEffect(() => {
    if (!user) return;

    const empCode = (user.employee_id || user.id || "").trim().toUpperCase();
    const empName = (user.full_name || user.name || "").trim();

    const getSeen = (key: string): number => {
      try {
        return parseInt(localStorage.getItem(key) || "0", 10) || 0;
      } catch {
        return 0;
      }
    };

    const matchesMe = (code?: string, name?: string) => {
      const c = (code || "").trim().toUpperCase();
      const n = (name || "").trim().toLowerCase();
      return Boolean((empCode && c === empCode) || (!empCode && empName && n === empName.toLowerCase()));
    };

    const checkBadgesAndReminders = () => {
      const store = getCRMStore();

      // 1. Canonical Task Badge & Revision Detection
      const pendingTasks = (store.tasks || []).filter(
        (task) => task.status !== "Completed" && isTaskAssignedToEmployee(task, empCode, empName)
      );
      setHasPendingTasks(pendingTasks.length > 0);
      setHasRevisionTask(
        pendingTasks.some(
          (t) =>
            t.status === "In Progress" &&
            (Boolean(t.revisionRequested) ||
              Boolean(t.evidenceNote?.includes("[REJECTED")) ||
              Boolean(t.evidenceFile) ||
              Boolean(t.evidenceFiles?.length))
        )
      );

      // 2. Order Badge Calculation (broadcasted pool orders + active claimed orders)
      const poolOrders = (store.orders || []).filter((o) => o.status === "Broadcasted" && !o.isDeleted);
      const myActiveOrders = (store.orders || []).filter(
        (o) =>
          !o.isDeleted &&
          (o.status === "Claimed" || o.status === "Packing") &&
          isOrderAssignedToEmployee(o, empCode, empName)
      );
      setOrdersBadgeCount(poolOrders.length + myActiveOrders.length);

      // 3. Independent 5-minute reminder cooldowns
      const nowTs = Date.now();
      const fiveMinutesMs = 5 * 60 * 1000;
      const canNotifyKey = (key: string) => {
        const last = parseInt(localStorage.getItem(`wcrm_rem_${key}`) || "0", 10);
        return nowTs - last >= fiveMinutesMs;
      };
      const markNotifiedKey = (key: string) => {
        localStorage.setItem(`wcrm_rem_${key}`, nowTs.toString());
      };

      const shift = store.activeShifts?.[empCode] || store.activeShifts?.[empCode.toUpperCase()];
      const shiftToday = Boolean(shift && isShiftForToday(shift));
      const isCheckedIn = shiftToday && (shift?.shiftState === "ACTIVE" || shift?.shiftState === "ON_BREAK");
      const isCompleted = shiftToday && shift?.shiftState === "COMPLETED";

      const now = new Date();
      const currentMinuteOfDay = now.getHours() * 60 + now.getMinutes();
      const shiftStartObj = parseTimeString(store.settings?.shiftStart || "09:00");
      const shiftEndObj = parseTimeString(store.settings?.shiftEnd || "19:00");
      const shiftStartMinute = shiftStartObj ? shiftStartObj.hours * 60 + shiftStartObj.minutes : 9 * 60;
      const shiftEndMinute = shiftEndObj ? shiftEndObj.hours * 60 + shiftEndObj.minutes : 19 * 60;

      const needsShiftCheckIn =
        currentMinuteOfDay >= shiftStartMinute && currentMinuteOfDay < shiftEndMinute && !isCheckedIn && !isCompleted;

      // 4. Section Red Dots (Home, Attendance, Leaves, Complaints, Payroll)
      const seenHome = getSeen(EMP_SEEN_KEYS.home);
      const seenAtt = getSeen(EMP_SEEN_KEYS.attendance);
      const seenLeaves = getSeen(EMP_SEEN_KEYS.leaves);
      const seenComp = getSeen(EMP_SEEN_KEYS.complaints);
      const seenPay = getSeen(EMP_SEEN_KEYS.payroll);

      const advDecisionUnseen = (store.advances || []).some(
        (a) =>
          matchesMe(a.code, a.employee) &&
          (a.status === "Disbursed" || a.status === "Rejected") &&
          parseEmpTimestamp(a.disbursedAt || a.requestedAt) > seenHome
      );
      setHasHomeAlert(advDecisionUnseen);

      const corrDecisionUnseen = (store.corrections || []).some(
        (c) =>
          matchesMe(c.code, c.employee) &&
          (c.status === "Approved" || c.status === "Rejected") &&
          parseEmpTimestamp(c.submittedAt) > seenAtt
      );
      setHasAttendanceAlert(needsShiftCheckIn || corrDecisionUnseen);

      const leaveDecisionUnseen = (store.leaves || []).some(
        (l) =>
          matchesMe(l.employeeCode, l.employeeName) &&
          (l.status === "APPROVED" || l.status === "REJECTED") &&
          parseEmpTimestamp(l.appliedAt) > seenLeaves
      );
      setHasLeavesAlert(leaveDecisionUnseen);

      const compUpdateUnseen = (store.complaints || []).some((c) => {
        if (!matchesMe(c.employeeCode, c.raisedBy)) return false;
        const cmts = (c.comments || []).filter((x) => !x.isInternal);
        const lastCmt = cmts[cmts.length - 1];
        if (lastCmt && lastCmt.role === "ADMIN" && parseEmpTimestamp(lastCmt.time) > seenComp) return true;
        return c.status === "RESOLVED" && parseEmpTimestamp(c.createdAt) > seenComp;
      });
      setHasComplaintsAlert(compUpdateUnseen);

      const payrollUnseen =
        (store.advances || []).some(
          (a) =>
            matchesMe(a.code, a.employee) &&
            (a.status === "Disbursed" || a.status === "Rejected") &&
            parseEmpTimestamp(a.disbursedAt || a.requestedAt) > seenPay
        ) ||
        (store.ledger || []).some(
          (led) => matchesMe(led.employeeCode, led.employeeName) && parseEmpTimestamp(led.date) > seenPay
        );
      setHasPayrollAlert(payrollUnseen);

      const todayLocalISO = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
        now.getDate()
      ).padStart(2, "0")}`;

      if (needsShiftCheckIn) {
        if (canNotifyKey("checkin")) {
          sendSystemPhoneNotification(
            "⏰ Attendance Check-In Reminder",
            `Shift started at ${store.settings?.shiftStart || "09:00"}. Open app to check in.`,
            "/app/attendance",
            `wcrm-shift-checkin-${todayLocalISO}`
          );
          markNotifiedKey("checkin");
        }
      } else if (currentMinuteOfDay >= shiftEndMinute && isCheckedIn) {
        if (canNotifyKey("checkout")) {
          sendSystemPhoneNotification(
            "🏁 Shift Concluded - Check Out",
            `Shift ended at ${store.settings?.shiftEnd || "19:00"}. Please complete check out.`,
            "/app",
            `wcrm-shift-checkout-${todayLocalISO}`
          );
          markNotifiedKey("checkout");
        }
      }

      if (poolOrders.length > 0 && canNotifyKey("orders")) {
        sendSystemPhoneNotification(
          "📦 New Broadcast Orders Waiting!",
          `${poolOrders.length} order(s) waiting in open pool. Tap to claim!`,
          "/app/orders",
          "wcrm-order-unclaimed-5m"
        );
        markNotifiedKey("orders");
      }

      if (pendingTasks.length > 0 && canNotifyKey("tasks")) {
        sendSystemPhoneNotification(
          "📋 Pending Tasks Reminder",
          `You have ${pendingTasks.length} pending task(s) assigned. Tap to review.`,
          "/app/tasks",
          "wcrm-task-ungrabbed-5m"
        );
        markNotifiedKey("tasks");
      }
    };

    void Promise.resolve().then(checkBadgesAndReminders);
    const unsub = subscribeToCRMStore(checkBadgesAndReminders);
    const interval = setInterval(checkBadgesAndReminders, 30000);

    return () => {
      unsub();
      clearInterval(interval);
    };
  }, [user, pathname]);

  const handleManualSync = async () => {
    setIsManualSyncing(true);
    const ok = await forceSyncNow();
    setSyncOffline(!ok);
    setIsManualSyncing(false);
    if (ok) {
      setLiveToast({
        title: lang === "hi" ? "✓ क्लाउड सिंक पूर्ण" : "✓ Live Cloud Synced",
        body: lang === "hi" ? "सभी अपडेट एडमिन पोर्टल से जुड़ चुके हैं।" : "All updates are synced with Admin.",
        url: pathname || "/app",
      });
    } else {
      const err = getLastPushError();
      setLiveToast({
        title: lang === "hi" ? "⚠️ सिंक अटका हुआ है" : "⚠️ Cloud Sync Issue",
        body:
          err?.message ||
          (lang === "hi"
            ? "सर्वर से संपर्क नहीं हो सका या दोबारा लॉगिन आवश्यक है।"
            : "Unable to reach server or re-login required."),
        url: pathname || "/app",
      });
    }
    setTimeout(() => setLiveToast(null), 4500);
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
        <div className="w-8 h-8 border-3 border-emerald-500 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  const isServicesRoute =
    pathname.startsWith("/app/leaves") ||
    pathname.startsWith("/app/complaints") ||
    pathname.startsWith("/app/payroll");

  const servicesAlert = hasLeavesAlert || hasComplaintsAlert || hasPayrollAlert;

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col font-sans relative overflow-x-hidden">
      {pendingHref && (
        <div
          role="progressbar"
          aria-label="Loading section"
          className="fixed top-0 inset-x-0 z-[100] h-1 bg-blue-100 overflow-hidden pointer-events-none"
        >
          <div className="h-full w-2/5 bg-[#1a73e8] rounded-full animate-pulse" />
        </div>
      )}
      {liveToast && (
        <Link
          href={liveToast.url}
          onClick={() => setLiveToast(null)}
          className="fixed top-16 inset-x-3 max-w-md mx-auto z-50 bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-2xl border border-slate-700 flex items-start gap-2.5 animate-in fade-in slide-in-from-top-3"
        >
          <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse mt-1 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-bold truncate">{liveToast.title}</div>
            {liveToast.body && <div className="text-[11px] text-slate-300 truncate">{liveToast.body}</div>}
          </div>
        </Link>
      )}

      {/* Slim Sticky App Header matching Ref 1 (56px, crisp brand + sync status + compact Bell & EN/HI) */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-lg mx-auto px-3.5 sm:px-5 h-14 flex items-center justify-between gap-2">
          <Link href="/app" className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white font-extrabold flex items-center justify-center text-sm shrink-0 shadow-xs overflow-hidden">
              {(user.full_name || user.name || "S").charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-extrabold text-slate-900 truncate leading-tight">
                Mahesh Enterprises
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-slate-500 truncate">
                <span className="truncate font-semibold">{user.full_name || user.name || "Staff"}</span>
                <span>•</span>
                <span className="font-mono font-bold text-slate-600">{user.employee_id || "STAFF"}</span>
              </div>
            </div>
          </Link>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleManualSync}
              aria-label={lang === "hi" ? "क्लाउड सिंक करें" : "Sync with cloud"}
              className={cn(
                "w-9 h-9 rounded-xl border flex items-center justify-center transition-all cursor-pointer",
                syncOffline
                  ? "bg-amber-50 border-amber-300 text-amber-700"
                  : "bg-emerald-50 hover:bg-emerald-100 border-emerald-200 text-emerald-700"
              )}
              title={syncOffline ? (lang === "hi" ? "सिंक बाकी" : "Sync Pending") : (lang === "hi" ? "लाइव सिंक" : "Synced")}
            >
              {syncOffline ? (
                <WifiOff size={15} />
              ) : (
                <RefreshCw size={15} className={isManualSyncing ? "animate-spin" : ""} />
              )}
            </button>
            <NotificationCenter isEmployee={true} />
            <LanguageSwitcher />
          </div>
        </div>
      </header>

      {/* Main Page Area with comfortable bottom padding so all cards scroll above nav */}
      <main className="flex-1 max-w-lg w-full mx-auto p-3.5 sm:p-5 pb-28">
        {children}
        <div className="pt-8 pb-4 text-center space-y-1">
          <p className="text-xs text-slate-400">© 2026 Mahesh Enterprises</p>
          <Link href="/privacy" className="text-xs text-slate-400 hover:text-blue-600 underline underline-offset-2">
            Privacy Policy & Data Security
          </Link>
        </div>
      </main>

      {/* Persistent 5-Tab Bottom Navigation Bar (All sections support red dots) */}
      <nav className="fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-slate-200 z-40 max-w-lg mx-auto shadow-lg">
        <div className="flex items-center justify-around h-16 px-1">
          {employeeNav.map((item) => {
            const isActive = pathname === item.href;
            const isPendingNav = pendingHref === item.href;
            const Icon = item.icon;
            const badgeCount = item.badgeKey === "orders" ? ordersBadgeCount : 0;
            const hasDot =
              (item.badgeKey === "home" && hasHomeAlert) ||
              (item.badgeKey === "attendance" && hasAttendanceAlert) ||
              (item.badgeKey === "tasks" && (hasPendingTasks || hasRevisionTask)) ||
              (item.badgeKey === "orders" && ordersBadgeCount > 0);

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => startRouteFeedback(item.href)}
                className={cn(
                  "flex flex-col items-center justify-center flex-1 py-1.5 min-h-[44px] transition-colors text-center cursor-pointer relative",
                  isActive || isPendingNav ? "text-[#1a73e8] font-bold" : "text-slate-500 hover:text-slate-900"
                )}
              >
                {(isActive || isPendingNav) && (
                  <span className="absolute top-0 inset-x-4 h-0.5 bg-[#1a73e8] rounded-b-full" />
                )}
                <div className="relative">
                  {isPendingNav ? (
                    <Loader2 size={20} className="mb-0.5 animate-spin text-[#1a73e8]" />
                  ) : (
                    <Icon size={20} className={cn("mb-0.5", isActive && "stroke-[2.5px]")} />
                  )}
                  {badgeCount > 0 ? (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 bg-red-600 text-white border border-white rounded-full text-[9px] font-extrabold flex items-center justify-center shadow-xs font-mono">
                      {badgeCount > 9 ? "9+" : badgeCount}
                    </span>
                  ) : hasDot ? (
                    <span
                      className={cn(
                        "absolute -top-1 -right-1 w-2.5 h-2.5 border-2 border-white rounded-full animate-pulse shadow-xs",
                        item.badgeKey === "tasks" && hasRevisionTask ? "bg-rose-600" : "bg-red-500"
                      )}
                    />
                  ) : null}
                </div>
                <span className="text-[11px] leading-tight font-medium">{t(item.labelKey, item.defaultLabel)}</span>
              </Link>
            );
          })}

          <button
            type="button"
            onClick={() => setShowServicesSheet(true)}
            aria-label={lang === "hi" ? "अन्य सेवाएं" : "More Services"}
            className={cn(
              "flex flex-col items-center justify-center flex-1 py-1.5 min-h-[44px] transition-colors text-center cursor-pointer relative",
              isServicesRoute || showServicesSheet
                ? "text-[#1a73e8] font-bold"
                : "text-slate-500 hover:text-slate-900"
            )}
          >
            {isServicesRoute && (
              <span className="absolute top-0 inset-x-4 h-0.5 bg-[#1a73e8] rounded-b-full" />
            )}
            <div className="relative">
              <LayoutGrid size={20} className={cn("mb-0.5", isServicesRoute && "stroke-[2.5px]")} />
              {servicesAlert && (
                <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-500 border-2 border-white rounded-full animate-pulse shadow-xs" />
              )}
            </div>
            <span className="text-[11px] leading-tight font-medium">
              {lang === "hi" ? "सेवाएं" : "Services"}
            </span>
          </button>
        </div>
      </nav>

      {/* Services Bottom Sheet Drawer (Leaves, Complaints, Salary/Advances/Payslips, Sign Out) */}
      {showServicesSheet && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-end justify-center animate-in fade-in"
          onClick={() => setShowServicesSheet(false)}
        >
          <div
            className="bg-white w-full max-w-lg rounded-t-3xl p-5 pb-8 shadow-2xl border-t border-slate-200 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                {lang === "hi" ? "कर्मचारी सेवाएं" : "Staff Services & HR"}
              </h3>
              <button
                type="button"
                aria-label="Close services menu"
                onClick={() => setShowServicesSheet(false)}
                className="w-10 h-10 rounded-full text-slate-500 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-2">
              <Link
                href="/app/payroll"
                onClick={() => {
                  setShowServicesSheet(false);
                  startRouteFeedback("/app/payroll");
                }}
                className="flex items-center justify-between p-3.5 rounded-2xl border border-slate-200 hover:border-indigo-300 bg-indigo-50/40 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center relative">
                    <Wallet size={18} />
                    {hasPayrollAlert && (
                      <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-red-500 border-2 border-white animate-pulse" />
                    )}
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <span>{lang === "hi" ? "मेरा वेतन, अग्रिम व पेस्लिप" : "My Salary, Advances & Payslips"}</span>
                      {hasPayrollAlert && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">NEW</span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">
                      {lang === "hi" ? "अग्रिम आवेदन, खाता और मासिक पेस्लिप देखें" : "View advance requests, ledger & monthly payslip"}
                    </div>
                  </div>
                </div>
                <ChevronRight size={18} className="text-slate-400" />
              </Link>

              <Link
                href="/app/leaves"
                onClick={() => {
                  setShowServicesSheet(false);
                  startRouteFeedback("/app/leaves");
                }}
                className="flex items-center justify-between p-3.5 rounded-2xl border border-slate-200 hover:border-blue-300 bg-white transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center relative">
                    <Calendar size={18} />
                    {hasLeavesAlert && (
                      <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-red-500 border-2 border-white animate-pulse" />
                    )}
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <span>{lang === "hi" ? "छुट्टी आवेदन व बैलेंस" : "Leave Applications & Balance"}</span>
                      {hasLeavesAlert && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">UPDATE</span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">
                      {lang === "hi" ? "अवकाश के लिए आवेदन या रद्द करें" : "Apply, view balances or cancel pending leave"}
                    </div>
                  </div>
                </div>
                <ChevronRight size={18} className="text-slate-400" />
              </Link>

              <Link
                href="/app/complaints"
                onClick={() => {
                  setShowServicesSheet(false);
                  startRouteFeedback("/app/complaints");
                }}
                className="flex items-center justify-between p-3.5 rounded-2xl border border-slate-200 hover:border-amber-300 bg-white transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center relative">
                    <AlertTriangle size={18} />
                    {hasComplaintsAlert && (
                      <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-red-500 border-2 border-white animate-pulse" />
                    )}
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <span>{lang === "hi" ? "सहायता व शिकायतें" : "Helpdesk & Grievances"}</span>
                      {hasComplaintsAlert && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">REPLY</span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">
                      {lang === "hi" ? "अपने टिकट देखें और प्रबंधन से बात करें" : "Track your private tickets & reply to updates"}
                    </div>
                  </div>
                </div>
                <ChevronRight size={18} className="text-slate-400" />
              </Link>

              <button
                type="button"
                onClick={() => {
                  setShowServicesSheet(false);
                  setShowLogoutConfirm(true);
                }}
                className="w-full flex items-center justify-between p-3.5 rounded-2xl border border-red-200 bg-red-50/70 hover:bg-red-100 text-red-700 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-red-100 text-red-700 flex items-center justify-center">
                    <LogOut size={18} />
                  </div>
                  <span className="text-sm font-bold">
                    {lang === "hi" ? "लॉग आउट (डिवाइस अनलॉक)" : "Sign Out & Release Device"}
                  </span>
                </div>
                <ChevronRight size={18} />
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={showLogoutConfirm}
        title={lang === "hi" ? "लॉग आउट की पुष्टि करें" : "Confirm Sign Out"}
        description={
          lang === "hi"
            ? "लॉग आउट करने पर आपका सिंगल-डिवाइस लॉक हट जाएगा और आप किसी अन्य डिवाइस पर लॉगिन कर पाएंगे।"
            : "Signing out releases your single-device lock so you can sign in on another phone."
        }
        confirmLabel={lang === "hi" ? "हाँ, लॉग आउट करें" : "Sign Out"}
        cancelLabel={lang === "hi" ? "रद्द करें" : "Cancel"}
        variant="danger"
        onConfirm={async () => {
          setShowLogoutConfirm(false);
          await logout();
          window.location.href = "/";
        }}
        onCancel={() => setShowLogoutConfirm(false)}
      />

      {/* SINGLE DEVICE LOCK TERMINATION MODAL */}
      {sessionTerminated && (
        <div className="fixed inset-0 z-100 bg-black/85 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-sm w-full p-6 text-center space-y-4 shadow-2xl border border-red-200">
            <div className="w-14 h-14 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center mx-auto shadow-inner">
              <span className="text-2xl">⚠️</span>
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {lang === "hi" ? "सत्र समाप्त (Session Terminated)" : "Session Terminated"}
              </h3>
              <p className="text-xs text-slate-600 mt-2 leading-relaxed">
                {lang === "hi"
                  ? "आपका अकाउंट एडमिन द्वारा अनलॉक या दूसरे डिवाइस पर सत्र बदला गया है। कृपया पुनः लॉगिन करें।"
                  : "Your device session was unlocked by Admin or changed elsewhere. Please log in again."}
              </p>
            </div>
            <button
              onClick={() => router.replace("/")}
              className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs"
            >
              {lang === "hi" ? "लॉगिन पेज पर जाएं" : "Go to Login Page"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
