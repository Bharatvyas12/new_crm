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
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useLanguage } from "@/lib/i18n";
import { useAuth } from "@/lib/hooks/use-auth";
import {
  getCRMStore,
  subscribeToCRMStore,
  isTaskAssignedToEmployee,
  isShiftForToday,
} from "@/lib/store";
import {
  pullStoreFromCloud,
  respondEmployeeLocationPing,
  forceSyncNow,
  hasCloudSyncedThisSession,
  isSyncOfflineOrPending,
} from "@/lib/syncEngine";
import { NotificationCenter } from "@/components/NotificationCenter";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  sendSystemPhoneNotification,
  ensureWebPushSubscribed,
} from "@/lib/phoneNotifications";

const employeeNav = [
  { href: "/app", labelKey: "dashboard", defaultLabel: "Home", icon: Home },
  { href: "/app/attendance", labelKey: "attendance", defaultLabel: "Attendance", icon: Clock },
  { href: "/app/tasks", labelKey: "tasks", defaultLabel: "Tasks", icon: CheckSquare, badgeKey: "tasks" },
  { href: "/app/orders", labelKey: "orders", defaultLabel: "Orders", icon: Package, badgeKey: "orders" },
];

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

  const [hasPendingTasks, setHasPendingTasks] = useState(false);
  const [hasUnclaimedOrders, setHasUnclaimedOrders] = useState(false);
  const [showServicesSheet, setShowServicesSheet] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [syncOffline, setSyncOffline] = useState(false);
  const [isManualSyncing, setIsManualSyncing] = useState(false);
  const respondedLocReqRef = useRef<string | null>(null);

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
      setSyncOffline(isSyncOfflineOrPending() || (typeof navigator !== "undefined" && !navigator.onLine));
    };
    updateHealth();
    window.addEventListener("wcrm_sync_health", updateHealth);
    window.addEventListener("online", updateHealth);
    window.addEventListener("offline", updateHealth);
    return () => {
      window.removeEventListener("wcrm_sync_health", updateHealth);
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

  // Compute live badges and run independent 5-minute recurring reminder checks per category
  useEffect(() => {
    if (!user) return;

    const empCode = user.employee_id || user.id || "";
    const empName = user.full_name || user.name || "";

    const checkBadgesAndReminders = () => {
      const store = getCRMStore();

      // 1. Canonical Task Badge Calculation (no substring .includes leaks)
      const pendingTasks = (store.tasks || []).filter(
        (task) => task.status !== "Completed" && isTaskAssignedToEmployee(task, empCode, empName)
      );
      setHasPendingTasks(pendingTasks.length > 0);

      // 2. Order Badge Calculation (unclaimed broadcast orders in pool)
      const poolOrders = (store.orders || []).filter((o) => o.status === "Broadcasted" && !o.isDeleted);
      setHasUnclaimedOrders(poolOrders.length > 0);

      // 3. Independent 5-minute reminder cooldowns so orders do not starve tasks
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

      if (currentMinuteOfDay >= shiftStartMinute && currentMinuteOfDay < shiftEndMinute && !isCheckedIn && !isCompleted) {
        if (canNotifyKey("checkin")) {
          sendSystemPhoneNotification(
            "⏰ Attendance Check-In Reminder",
            `Shift started at ${store.settings?.shiftStart || "09:00"}. Open app to check in.`,
            "/app/attendance"
          );
          markNotifiedKey("checkin");
        }
      } else if (currentMinuteOfDay >= shiftEndMinute && isCheckedIn) {
        if (canNotifyKey("checkout")) {
          sendSystemPhoneNotification(
            "🏁 Shift Concluded - Check Out",
            `Shift ended at ${store.settings?.shiftEnd || "19:00"}. Please complete check out.`,
            "/app"
          );
          markNotifiedKey("checkout");
        }
      }

      if (poolOrders.length > 0 && canNotifyKey("orders")) {
        sendSystemPhoneNotification(
          "📦 New Broadcast Orders Waiting!",
          `${poolOrders.length} order(s) waiting in open pool. Tap to claim!`,
          "/app/orders"
        );
        markNotifiedKey("orders");
      }

      if (pendingTasks.length > 0 && canNotifyKey("tasks")) {
        sendSystemPhoneNotification(
          "📋 Pending Tasks Reminder",
          `You have ${pendingTasks.length} pending task(s) assigned. Tap to review.`,
          "/app/tasks"
        );
        markNotifiedKey("tasks");
      }
    };

    checkBadgesAndReminders();
    const unsub = subscribeToCRMStore(checkBadgesAndReminders);
    const interval = setInterval(checkBadgesAndReminders, 30000);

    return () => {
      unsub();
      clearInterval(interval);
    };
  }, [user]);

  const handleManualSync = async () => {
    setIsManualSyncing(true);
    const ok = await forceSyncNow();
    setSyncOffline(!ok);
    setIsManualSyncing(false);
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

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col font-sans relative overflow-x-hidden">
      {/* Sticky App Header across ALL Employee pages with 40px+ touch targets */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-lg mx-auto px-3.5 sm:px-5 h-14 flex items-center justify-between gap-2">
          <Link href="/app" className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white font-extrabold flex items-center justify-center text-sm shrink-0 shadow-2xs">
              {(user.full_name || user.name || "S").charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 truncate">
                {user.full_name || user.name || "Staff"}
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-mono font-bold text-slate-500">
                  {user.employee_id || "STAFF"}
                </span>
                {syncOffline ? (
                  <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-1.5 py-0.2 rounded-full">
                    <WifiOff size={9} />
                    {lang === "hi" ? "ऑफलाइन" : "Sync Pending"}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[9px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.2 rounded-full">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    {lang === "hi" ? "लाइव" : "Synced"}
                  </span>
                )}
              </div>
            </div>
          </Link>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleManualSync}
              aria-label={lang === "hi" ? "क्लाउड सिंक करें" : "Sync with cloud"}
              className="w-10 h-10 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-[#1a73e8] flex items-center justify-center transition-all cursor-pointer"
              title={lang === "hi" ? "सिंक करें" : "Sync Now"}
            >
              <RefreshCw size={16} className={isManualSyncing ? "animate-spin" : ""} />
            </button>
            <NotificationCenter isEmployee={true} />
            <LanguageSwitcher />
          </div>
        </div>
      </header>

      {/* Main Page Area with comfortable bottom padding so all cards scroll above nav */}
      <main className="flex-1 max-w-lg w-full mx-auto p-4 sm:p-5 pb-28">
        {children}
        <div className="pt-8 pb-4 text-center space-y-1">
          <p className="text-xs text-slate-400">© 2026 Mahesh Enterprises</p>
          <Link href="/privacy" className="text-xs text-slate-400 hover:text-blue-600 underline underline-offset-2">
            Privacy Policy & Data Security
          </Link>
        </div>
      </main>

      {/* Persistent 5-Tab Bottom Navigation Bar */}
      <nav className="fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-slate-200 z-40 max-w-lg mx-auto shadow-lg">
        <div className="flex items-center justify-around h-16 px-1">
          {employeeNav.map((item) => {
            const isActive = pathname === item.href;
            const Icon = item.icon;
            const hasBadge =
              (item.badgeKey === "tasks" && hasPendingTasks) ||
              (item.badgeKey === "orders" && hasUnclaimedOrders);

            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "flex flex-col items-center justify-center flex-1 py-1.5 min-h-[44px] transition-colors text-center cursor-pointer relative",
                  isActive ? "text-[#1a73e8] font-bold" : "text-slate-500 hover:text-slate-900"
                )}
              >
                <div className="relative">
                  <Icon size={21} className={cn("mb-0.5", isActive && "stroke-[2.5px]")} />
                  {hasBadge && (
                    <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-500 border-2 border-white rounded-full animate-pulse shadow-xs" />
                  )}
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
              "flex flex-col items-center justify-center flex-1 py-1.5 min-h-[44px] transition-colors text-center cursor-pointer",
              isServicesRoute || showServicesSheet
                ? "text-[#1a73e8] font-bold"
                : "text-slate-500 hover:text-slate-900"
            )}
          >
            <LayoutGrid size={21} className={cn("mb-0.5", isServicesRoute && "stroke-[2.5px]")} />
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
                {lang === "hi" ? "कर्मचारी सेवाएं" : "Staff Services & Account"}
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
                onClick={() => setShowServicesSheet(false)}
                className="flex items-center justify-between p-3.5 rounded-2xl border border-slate-200 hover:border-indigo-300 bg-indigo-50/40 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
                    <Wallet size={18} />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900">
                      {lang === "hi" ? "मेरा वेतन, अग्रिम व पेस्लिप" : "My Salary, Advances & Payslips"}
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
                onClick={() => setShowServicesSheet(false)}
                className="flex items-center justify-between p-3.5 rounded-2xl border border-slate-200 hover:border-blue-300 bg-white transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                    <Calendar size={18} />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900">
                      {lang === "hi" ? "छुट्टी आवेदन व बैलेंस" : "Leave Applications & Balance"}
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
                onClick={() => setShowServicesSheet(false)}
                className="flex items-center justify-between p-3.5 rounded-2xl border border-slate-200 hover:border-amber-300 bg-white transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                    <AlertTriangle size={18} />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900">
                      {lang === "hi" ? "सहायता व शिकायतें" : "Helpdesk & Grievances"}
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
