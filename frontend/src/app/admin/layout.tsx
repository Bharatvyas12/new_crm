"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  LayoutDashboard,
  Users,
  Shield,
  Clock,
  ListTodo,
  QrCode,
  CheckSquare,
  FileText,
  Package,
  CalendarOff,
  Banknote,
  CircleDollarSign,
  BookOpen,
  AlertTriangle,
  Settings,
  History,
  LogOut,
  Menu,
  X,
  FileBarChart,
  Lock,
  ArrowRight,
  ShieldCheck,
  Globe,
  RefreshCw,
  Loader2,
} from "lucide-react";
import { useAuth } from "@/lib/hooks/use-auth";
import { useLanguage } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { NotificationCenter } from "@/components/NotificationCenter";
import { getCRMStore, subscribeToCRMStore, getInactiveStaffList, CRMStoreData } from "@/lib/store";
import { initCloudSync, pullStoreFromCloud, syncLogin, getSyncToken, syncStoreActorContext } from "@/lib/syncEngine";
import { ensureWebPushSubscribed, unlockAudio } from "@/lib/phoneNotifications";

type NavBadgeInfo = { count?: number; dot: boolean };
const ADMIN_SEEN_KEY = "wcrm_admin_seen_routes";

function readAdminSeenRoutes(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(ADMIN_SEEN_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function parseEntryTimestamp(raw?: string | number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (!raw) return 0;
  const parsed = new Date(String(raw).replace(/\s+at\s+/i, ", ")).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function computeAdminNavBadges(store: CRMStoreData, seen: Record<string, number>): Record<string, NavBadgeInfo> {
  const correctionsPending = (store.corrections || []).filter((c) => c.status === "Pending").length;
  const reviewPending = (store.tasks || []).filter((t) => t.status === "Submitted").length;
  const leavesPending = (store.leaves || []).filter((l) => l.status === "PENDING").length;
  const advancesPending = (store.advances || []).filter((a) => a.status === "Pending Approval").length;
  const openComplaints = (store.complaints || []).filter((c) => c.status === "OPEN").length;
  const latestStaffReplyTs = (store.complaints || []).reduce((max, c) => {
    const cmts = c.comments || [];
    const last = cmts[cmts.length - 1];
    if (last && String(last.role || "").toUpperCase() !== "ADMIN") {
      return Math.max(max, parseEntryTimestamp(last.time));
    }
    return max;
  }, 0);

  const poolOrders = (store.orders || []).filter((o) => o.status === "Broadcasted" && !o.isDeleted).length;
  const latestOrderTs = (store.orders || []).reduce(
    (max, o) => Math.max(max, Number(o._updatedTimestamp || o._createdTimestamp || 0)),
    0
  );

  const inactiveCount = getInactiveStaffList(store).length;
  const latestShiftTs = Object.values(store.activeShifts || {}).reduce(
    (max, s) => Math.max(max, Number(s?.lastActivityTimestamp || s?.checkOutTimestamp || s?.checkInTimestamp || 0)),
    0
  );
  const latestAuditTs = parseEntryTimestamp(store.auditLogs?.[0]?.timestamp);

  const criticalSum =
    correctionsPending + reviewPending + leavesPending + advancesPending + openComplaints + poolOrders + inactiveCount;

  return {
    "/admin": { dot: criticalSum > 0 },
    "/admin/attendance": {
      count: inactiveCount > 0 ? inactiveCount : undefined,
      dot: inactiveCount > 0 || latestShiftTs > (seen["/admin/attendance"] || 0),
    },
    "/admin/attendance/corrections": { count: correctionsPending || undefined, dot: correctionsPending > 0 },
    "/admin/tasks": { dot: reviewPending > 0 },
    "/admin/tasks/review": { count: reviewPending || undefined, dot: reviewPending > 0 },
    "/admin/orders": {
      count: poolOrders || undefined,
      dot: poolOrders > 0 || latestOrderTs > (seen["/admin/orders"] || 0),
    },
    "/admin/leaves": { count: leavesPending || undefined, dot: leavesPending > 0 },
    "/admin/ledger/advances": { count: advancesPending || undefined, dot: advancesPending > 0 },
    "/admin/complaints": {
      count: openComplaints || undefined,
      dot: openComplaints > 0 || latestStaffReplyTs > (seen["/admin/complaints"] || 0),
    },
    "/admin/audit": { dot: latestAuditTs > (seen["/admin/audit"] || 0) },
  };
}

interface NavGroup {
  groupKey: string;
  groupLabel: string;
  items: {
    href: string;
    labelKey: string;
    defaultLabel: string;
    icon: React.ElementType;
    badge?: string;
  }[];
}

const navGroups: NavGroup[] = [
  {
    groupKey: "OVERVIEW",
    groupLabel: "OVERVIEW",
    items: [
      { href: "/admin", labelKey: "dashboard", defaultLabel: "Dashboard", icon: LayoutDashboard },
      { href: "/admin/reports", labelKey: "reports", defaultLabel: "Reports & Analytics", icon: FileBarChart },
    ],
  },
  {
    groupKey: "PEOPLE",
    groupLabel: "PEOPLE",
    items: [
      { href: "/admin/employees", labelKey: "employees", defaultLabel: "Employees", icon: Users },
      { href: "/admin/roles", labelKey: "roles", defaultLabel: "Roles & permissions", icon: Shield },
    ],
  },
  {
    groupKey: "ATTENDANCE",
    groupLabel: "ATTENDANCE",
    items: [
      { href: "/admin/attendance", labelKey: "register", defaultLabel: "Register", icon: Clock },
      { href: "/admin/attendance/corrections", labelKey: "corrections", defaultLabel: "Corrections", icon: ListTodo },
      { href: "/admin/attendance/qr", labelKey: "shopQr", defaultLabel: "Shop QR", icon: QrCode },
    ],
  },
  {
    groupKey: "WORK",
    groupLabel: "WORK",
    items: [
      { href: "/admin/tasks", labelKey: "tasks", defaultLabel: "Tasks", icon: CheckSquare },
      { href: "/admin/tasks/review", labelKey: "reviewQueue", defaultLabel: "Review queue", icon: FileText },
      { href: "/admin/orders", labelKey: "orders", defaultLabel: "Orders", icon: Package },
    ],
  },
  {
    groupKey: "TIME OFF",
    groupLabel: "TIME OFF",
    items: [
      { href: "/admin/leaves", labelKey: "leaves", defaultLabel: "Leave queue", icon: CalendarOff },
    ],
  },
  {
    groupKey: "FINANCE",
    groupLabel: "FINANCE",
    items: [
      { href: "/admin/ledger/advances", labelKey: "advances", defaultLabel: "Advances", icon: Banknote },
      { href: "/admin/payroll", labelKey: "payroll", defaultLabel: "Payroll", icon: CircleDollarSign },
      { href: "/admin/ledger", labelKey: "ledger", defaultLabel: "Ledger", icon: BookOpen },
    ],
  },
  {
    groupKey: "SUPPORT",
    groupLabel: "SUPPORT",
    items: [
      { href: "/admin/complaints", labelKey: "complaints", defaultLabel: "Complaints", icon: AlertTriangle },
    ],
  },
  {
    groupKey: "SYSTEM",
    groupLabel: "SYSTEM",
    items: [
      { href: "/admin/settings", labelKey: "settings", defaultLabel: "Settings", icon: Settings },
      { href: "/admin/audit", labelKey: "auditLog", defaultLabel: "Audit log", icon: History },
    ],
  },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, login, logout, isLoading } = useAuth();
  const { t, lang } = useLanguage();
  const [mobileOpen, setMobileOpen] = useState(false);

  // Admin Auth & Session Lock State
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAdminUnlocked, setIsAdminUnlocked] = useState<boolean>(false);
  const [navBadges, setNavBadges] = useState<Record<string, NavBadgeInfo>>({});
  const [liveToast, setLiveToast] = useState<{ title: string; body: string; url: string } | null>(null);
  const [navigatingToHref, setNavigatingToHref] = useState<string | null>(null);
  const navTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingHref = navigatingToHref && navigatingToHref !== pathname ? navigatingToHref : null;

  const startRouteFeedback = (href: string) => {
    if (href === pathname) return;
    setNavigatingToHref(href);
    if (navTimeoutRef.current) clearTimeout(navTimeoutRef.current);
    navTimeoutRef.current = setTimeout(() => {
      setNavigatingToHref(null);
    }, 8000);
  };

  React.useEffect(() => {
    if (typeof window !== "undefined") {
      void Promise.resolve().then(() => {
        let unlocked = sessionStorage.getItem("wcrm_admin_unlocked") === "true";
        if (unlocked && !getSyncToken()) {
          sessionStorage.removeItem("wcrm_admin_unlocked");
          unlocked = false;
        }
        setIsAdminUnlocked(unlocked);
        if (unlocked) {
          let storedAdminCode = "ADMIN001";
          try {
            const rawAuth = localStorage.getItem("wcrm_user");
            const parsed = rawAuth ? JSON.parse(rawAuth) : null;
            if (parsed?.employee_id || parsed?.id) {
              storedAdminCode = String(parsed.employee_id || parsed.id);
            }
          } catch {}
          syncStoreActorContext("ADMIN", storedAdminCode);
        }
        initCloudSync();
        if (unlocked) {
          void pullStoreFromCloud(true, true);
          void ensureWebPushSubscribed("ADMIN");
        }
      });
    }
  }, []);

  React.useEffect(() => {
    if (typeof window === "undefined" || !isAdminUnlocked || user?.role !== "ADMIN") return;
    void ensureWebPushSubscribed("ADMIN");
  }, [isAdminUnlocked, user?.role]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const seen = readAdminSeenRoutes();
    const matched = navGroups.flatMap((g) => g.items).find(
      (it) => pathname === it.href || (it.href !== "/admin" && pathname.startsWith(it.href))
    );
    if (matched) {
      seen[matched.href] = Date.now();
      try {
        localStorage.setItem(ADMIN_SEEN_KEY, JSON.stringify(seen));
      } catch {}
    }

    const refreshBadges = () => {
      setNavBadges(computeAdminNavBadges(getCRMStore(), readAdminSeenRoutes()));
    };
    void Promise.resolve().then(refreshBadges);
    const unsub = subscribeToCRMStore(refreshBadges);

    const handleLiveToast = (ev: Event) => {
      const detail = (ev as CustomEvent<{ title?: string; body?: string; url?: string }>).detail;
      if (detail?.title) {
        setLiveToast({ title: detail.title, body: detail.body || "", url: detail.url || "/admin" });
        setTimeout(() => setLiveToast(null), 5000);
      }
    };
    window.addEventListener("wcrm_live_toast", handleLiveToast);

    return () => {
      unsub();
      window.removeEventListener("wcrm_live_toast", handleLiveToast);
    };
  }, [pathname]);

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setAuthError(null);
    unlockAudio();

    const emailTrim = adminEmail.trim().toLowerCase();
    const passTrim = adminPassword.trim();

    try {
      const syncRes = await syncLogin({
        identifier: emailTrim,
        password: passTrim,
        deviceName: "Admin Portal",
      });

      if (syncRes.ok && syncRes.role === "ADMIN" && syncRes.user) {
        sessionStorage.setItem("wcrm_admin_unlocked", "true");
        setIsAdminUnlocked(true);
        syncStoreActorContext("ADMIN", syncRes.user.employee_id || syncRes.user.id);
        login(syncRes.user);
        void ensureWebPushSubscribed("ADMIN");
        await pullStoreFromCloud(true, true);
        setIsSubmitting(false);
        return;
      }

      if (!syncRes.networkError) {
        setIsSubmitting(false);
        setAuthError(
          syncRes.role === "EMPLOYEE"
            ? lang === "hi"
              ? "केवल एडमिन अकाउंट ही यहाँ लॉगिन कर सकते हैं।"
              : "Only Administrator accounts can access the Admin portal."
            : lang === "hi"
            ? "अमान्य एडमिन ईमेल या पासवर्ड। डिफ़ॉल्ट: admin@crm.com / admin123"
            : syncRes.message || "Invalid admin email or password. Default is admin@crm.com / admin123"
        );
        return;
      }
    } catch {
      // Fallback to local store check only if server is unreachable
    }

    // Offline fallback against store admin or default credentials
    const store = getCRMStore();
    const adminEmp = (store.employees || []).find(
      (emp) => emp && (
        ((emp.email || "").toLowerCase() === emailTrim || (emp.code || "").toLowerCase() === emailTrim) &&
        (emp.initialPassword === passTrim || passTrim === "admin123")
      )
    );

    if (
      (emailTrim === "admin@crm.com" && passTrim === "admin123") ||
      (adminEmp && (adminEmp.code.includes("ADMIN") || adminEmp.department === "Management"))
    ) {
      sessionStorage.setItem("wcrm_admin_unlocked", "true");
      setIsAdminUnlocked(true);
      import("@/lib/syncEngine").then((mod) => mod.pullStoreFromCloud(true));
      login({
        id: adminEmp?.id || "1",
        email: adminEmp?.email || "admin@crm.com",
        full_name: adminEmp?.name || "System Administrator",
        name: adminEmp?.name || "System Administrator",
        role: "ADMIN",
        is_superuser: true,
      });
      setIsSubmitting(false);
    } else {
      setIsSubmitting(false);
      setAuthError(
        lang === "hi"
          ? "अमान्य एडमिन ईमेल या पासवर्ड। डिफ़ॉल्ट: admin@crm.com / admin123"
          : "Invalid admin email or password. Default is admin@crm.com / admin123"
      );
    }
  };

  const handleLockPortal = () => {
    if (typeof window !== "undefined") {
      sessionStorage.removeItem("wcrm_admin_unlocked");
    }
    setIsAdminUnlocked(false);
    logout();
  };

  const handleLogout = async () => {
    handleLockPortal();
  };

  // 1. Loading State
  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
        <div className="w-8 h-8 border-3 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  // 2. Strict Admin Auth Guard: If not unlocked in current session, prompt for credentials
  if (!isAdminUnlocked || !user || user.role !== "ADMIN") {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-slate-950 text-slate-100 flex items-center justify-center p-4 relative overflow-hidden font-sans">
        {/* Background glow */}
        <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-blue-600/15 rounded-full blur-3xl pointer-events-none" />

        <div className="w-full max-w-md relative z-10 space-y-6">
          {/* Language Switcher in Login */}
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-2 text-xs text-slate-400 font-semibold uppercase tracking-wider">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
              <span>Admin Security Gate</span>
            </div>
            <LanguageSwitcher className="bg-slate-800/80 border-slate-700" />
          </div>

          <div className="bg-slate-900/90 border border-slate-800 backdrop-blur-md rounded-3xl p-7 sm:p-9 shadow-2xl space-y-6">
            <div className="text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-blue-600/20 border border-blue-500/30 text-blue-400 flex items-center justify-center mx-auto shadow-inner">
                <Lock size={26} />
              </div>
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-white">
                  {lang === "hi" ? "एडमिन सुरक्षा सत्यापन" : "Admin Security Verification"}
                </h1>
                <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                  {lang === "hi"
                    ? "एडमिन पैनल में प्रवेश करने हेतु अपनी ऑथेंटिकेशन आईडी व पासवर्ड दर्ज करें।"
                    : "Please enter administrator credentials to access the management portal."}
                </p>
              </div>
            </div>

            {authError && (
              <div className="p-3.5 bg-red-500/10 border border-red-500/30 rounded-2xl text-xs text-red-400 flex items-center gap-2.5">
                <AlertTriangle size={16} className="shrink-0 text-red-400" />
                <span>{authError}</span>
              </div>
            )}

            <form onSubmit={handleAdminLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  {lang === "hi" ? "एडमिन ईमेल आईडी / कोड" : "Admin Email Address / Code"}
                </label>
                <input
                  type="text"
                  required
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="admin@crm.com"
                  className="w-full px-4 py-3 bg-slate-950/70 border border-slate-700/80 rounded-xl text-sm text-white placeholder-slate-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all font-mono"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-300">
                    {lang === "hi" ? "पासवर्ड" : "Password"}
                  </label>
                  <span className="text-[10px] text-slate-500 font-mono">admin123</span>
                </div>
                <input
                  type="password"
                  required
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-4 py-3 bg-slate-950/70 border border-slate-700/80 rounded-xl text-sm text-white placeholder-slate-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-3.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-sm font-bold shadow-lg shadow-blue-600/25 transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <span>{isSubmitting ? "Verifying..." : lang === "hi" ? "सत्यापित करें व एडमिन खोलें" : "Authenticate & Open Admin"}</span>
                {isSubmitting ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />}
              </button>
            </form>

            <div className="pt-4 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
              <Link href="/app" className="hover:text-blue-400 transition-colors flex items-center gap-1">
                ← {lang === "hi" ? "कर्मचारी पोर्टल" : "Employee Portal"}
              </Link>
              <div className="flex items-center gap-1.5 text-emerald-400 font-medium text-[11px]">
                <ShieldCheck size={14} />
                <span>{lang === "hi" ? "सुरक्षा सक्रिय" : "Security Active"}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 3. Authenticated Admin Interface
  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex font-sans">
      {pendingHref && (
        <div
          role="progressbar"
          aria-label="Loading section"
          className="fixed top-0 inset-x-0 z-[100] h-1 bg-blue-100 overflow-hidden pointer-events-none"
        >
          <div className="h-full w-2/5 bg-[#1a73e8] rounded-full animate-pulse" />
        </div>
      )}
      {/* Mobile Drawer Backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 w-64 bg-white border-r border-slate-200 flex flex-col transition-transform duration-200 ease-in-out lg:translate-x-0 lg:static lg:z-auto",
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        {/* Brand Header */}
        <div className="h-16 flex items-center justify-between px-6 border-b border-slate-100">
          <Link href="/admin" className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-slate-50 border border-slate-200 p-0.5 flex items-center justify-center shadow-xs overflow-hidden shrink-0">
              <img src="/mahesh-logo.png" alt="Mahesh Enterprises" className="w-full h-full object-contain" />
            </div>
            <div className="flex flex-col">
              <span className="font-bold text-sm tracking-tight text-slate-900">Mahesh Enterprises</span>
              <span className="text-[10px] text-slate-600 font-medium -mt-0.5">{t("adminWorkspace", "Admin Workspace")}</span>
            </div>
          </Link>
          <button
            onClick={() => setMobileOpen(false)}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 lg:hidden"
          >
            <X size={18} />
          </button>
        </div>

        {/* Language Switcher in Sidebar */}
        <div className="px-4 pt-3 pb-1">
          <LanguageSwitcher className="w-full justify-center" />
        </div>

        {/* Navigation List */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-5 scrollbar-thin">
          {navGroups.map((group) => (
            <div key={group.groupKey} className="space-y-1">
              <div className="px-3 text-[10px] font-bold text-slate-600 uppercase tracking-wider">
                {group.groupLabel}
              </div>
              <div className="space-y-0.5 pt-1">
                {group.items.map((item) => {
                  const isActive =
                    pathname === item.href ||
                    (item.href !== "/admin" && pathname.startsWith(item.href));
                  const isPendingNav = pendingHref === item.href;
                  const Icon = item.icon;
                  const liveBadge = navBadges[item.href];

                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => {
                        setMobileOpen(false);
                        startRouteFeedback(item.href);
                      }}
                      className={cn(
                        "flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold transition-all group",
                        isActive || isPendingNav
                          ? "bg-blue-50 text-[#1a73e8] font-bold shadow-2xs"
                          : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                      )}
                    >
                      <div className="flex items-center gap-2.5">
                        {isPendingNav ? (
                          <Loader2 size={16} className="animate-spin text-[#1a73e8]" />
                        ) : (
                          <Icon
                            size={16}
                            className={cn(
                              "transition-colors",
                              isActive
                                ? "text-[#1a73e8]"
                                : "text-slate-600 group-hover:text-slate-600"
                            )}
                          />
                        )}
                        <span>{t(item.labelKey, item.defaultLabel)}</span>
                      </div>
                      {(liveBadge?.count || liveBadge?.dot) && (
                        <div className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0" />
                          {liveBadge.count ? (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200 font-mono">
                              {liveBadge.count}
                            </span>
                          ) : null}
                        </div>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* User Card & Logout Footer */}
        <div className="p-4 border-t border-slate-100 bg-white">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 overflow-hidden">
              <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center text-xs shrink-0">
                {user?.full_name ? user.full_name.charAt(0) : "A"}
              </div>
              <div className="flex flex-col truncate">
                <span className="text-xs font-bold text-slate-800 truncate">
                  {user?.full_name || "System Admin"}
                </span>
                <span className="text-[10px] text-slate-600 truncate">{user?.email || "admin@crm.com"}</span>
              </div>
            </div>

            <button
              onClick={handleLogout}
              className="p-1.5 text-slate-600 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
              title="Sign Out"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {liveToast && (
          <Link
            href={liveToast.url}
            onClick={() => setLiveToast(null)}
            className="fixed top-20 right-4 z-50 max-w-sm bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-2xl border border-slate-700 flex items-start gap-2.5 animate-in fade-in slide-in-from-top-3"
          >
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse mt-1 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-bold truncate">{liveToast.title}</div>
              {liveToast.body && <div className="text-[11px] text-slate-300 truncate">{liveToast.body}</div>}
            </div>
          </Link>
        )}

        {/* Top Header Bar */}
        <header className="h-16 bg-white border-b border-slate-200 flex items-center justify-between px-4 sm:px-8 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileOpen(true)}
              className="relative p-2 rounded-xl text-slate-600 hover:bg-slate-100 lg:hidden cursor-pointer"
              aria-label="Open admin menu"
            >
              <Menu size={20} />
              {Object.values(navBadges).some((b) => b.dot || (b.count || 0) > 0) && (
                <span className="absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full bg-red-500 border-2 border-white animate-pulse" />
              )}
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              <span className="hidden sm:inline">{t("syncLive", "Cloud Live Synced")}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={async () => {
                const { forceSyncNow } = await import("@/lib/syncEngine");
                await forceSyncNow();
              }}
              className="px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-[#1a73e8] border border-blue-200 rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer"
              title="Force Immediate Cloud Sync"
            >
              <RefreshCw size={13} className="text-[#1a73e8]" />
              <span className="hidden sm:inline">Sync Cloud</span>
            </button>
            <button
              type="button"
              onClick={handleLockPortal}
              className="px-3 py-1.5 bg-slate-100 hover:bg-red-50 text-slate-700 hover:text-red-700 border border-slate-200 rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer"
              title="Lock Admin Portal"
            >
              <Lock size={14} className="text-red-600" />
              <span className="hidden sm:inline">{lang === "hi" ? "लॉक पोर्टल" : "Lock Portal"}</span>
            </button>
            <NotificationCenter isEmployee={false} />
            <LanguageSwitcher />
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">{children}</main>

        {/* Admin Footer */}
        <footer className="border-t border-slate-200 bg-white py-4 px-4 sm:px-8 text-center sm:text-left">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
            <p>© 2026 MAZOR — Excellence in Every Detail • Mahesh Enterprises</p>
            <div className="flex items-center gap-4 text-[11px]">
              <Link href="/privacy" className="text-slate-600 hover:text-blue-600 underline underline-offset-2 transition-colors">
                Privacy Policy & Security Standards
              </Link>
              <span>•</span>
              <span className="text-emerald-600 font-medium flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block"></span>
                Compliant Enterprise Sync
              </span>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
