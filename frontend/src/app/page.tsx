"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/hooks/use-auth";
import { useLanguage } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { registerActiveSessionInStore } from "@/lib/store";
import {
  getApiBaseUrl,
  syncLogin,
  pullStoreFromCloud,
  getSyncToken,
  getOrCreateDeviceId,
  syncStoreActorContext,
} from "@/lib/syncEngine";
import { unlockAudio, ensureWebPushSubscribed } from "@/lib/phoneNotifications";
import { ArrowRight, ShieldCheck, AlertTriangle, RefreshCw, Loader2 } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const { user, isLoading, login } = useAuth();
  const { lang } = useLanguage();

  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isWarmingCloud, setIsWarmingCloud] = useState(false);

  const wakeCloudGateway = async () => {
    setIsWarmingCloud(true);
    try {
      await fetch(`${getApiBaseUrl()}/sync/vapid-public-key`, { cache: "no-store" });
    } catch {
      // Ignore cold-start wake note
    } finally {
      setIsWarmingCloud(false);
    }
  };

  useEffect(() => {
    void Promise.resolve().then(() => wakeCloudGateway());
  }, []);

  // Auto-resume active portal if already logged in with a valid syncToken
  useEffect(() => {
    if (isLoading || !user || typeof window === "undefined") return;
    if (!getSyncToken()) return;
    if (user.role === "ADMIN") {
      if (sessionStorage.getItem("wcrm_admin_unlocked") === "true") {
        router.replace("/admin");
      }
    } else {
      router.replace("/app");
    }
  }, [isLoading, user, router]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setErrorMessage(null);
    unlockAudio();

    const deviceName =
      typeof navigator !== "undefined"
        ? navigator.userAgent.includes("Mobile")
          ? "Mobile Phone"
          : "Browser"
        : "Device";
    const deviceId = getOrCreateDeviceId();

    const res = await syncLogin({
      identifier: identifier.trim(),
      password: password.trim(),
      deviceName,
      deviceId,
    });

    if (!res.ok || !res.user) {
      setIsSubmitting(false);
      if (res.conflict) {
        const formattedTime = res.loggedInAt
          ? new Date(res.loggedInAt).toLocaleString([], {
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            })
          : "";
        setErrorMessage(
          lang === "hi"
            ? `यह अकाउंट पहले से "${res.deviceName || "अन्य डिवाइस"}" पर लॉगिन है${formattedTime ? ` (${formattedTime})` : ""}। पहले उस डिवाइस से लॉग आउट करें या एडमिन से अनलॉक कराएं।`
            : `Account is already active on "${res.deviceName || "another device"}"${formattedTime ? ` (since ${formattedTime})` : ""}. Log out from Device 1 first or ask Admin to unlock.`
        );
      } else if (res.accountInactive) {
        setErrorMessage(
          lang === "hi"
            ? "आपका अकाउंट अभी निष्क्रिय (Inactive) है। कृपया एडमिन से संपर्क करें।"
            : res.message || "Your account is currently Inactive. Contact Admin."
        );
      } else if (res.networkError) {
        setErrorMessage(
          lang === "hi"
            ? "सर्वर से संपर्क नहीं हो सका। कृपया इंटरनेट जांचें और पुनः प्रयास करें।"
            : res.message || "Unable to connect to authentication server."
        );
      } else {
        setErrorMessage(
          lang === "hi"
            ? "अमान्य कर्मचारी कोड या पासवर्ड। कृपया अपनी लॉगिन जानकारी जांचें।"
            : "Invalid Employee Code or Password. Please verify your credentials."
        );
      }
      return;
    }

    if (res.role === "ADMIN") {
      if (typeof window !== "undefined") {
        sessionStorage.setItem("wcrm_admin_unlocked", "true");
      }
      syncStoreActorContext("ADMIN", res.user.employee_id || res.user.id);
      login(res.user);
      void ensureWebPushSubscribed("ADMIN");
      await pullStoreFromCloud(true, true);
      router.push("/admin");
      return;
    }

    if (res.sessionId && typeof window !== "undefined") {
      localStorage.setItem("wcrm_lock_verified", res.sessionId);
    }
    syncStoreActorContext(res.role || "EMPLOYEE", res.user.employee_id || res.user.id);
    registerActiveSessionInStore(
      {
        employeeCode: res.user.employee_id,
        employeeName: res.user.name,
        deviceName,
        deviceId,
        sessionId: res.sessionId,
      },
      { skipCloudPush: true }
    );
    login(res.user);
    void ensureWebPushSubscribed(res.user.employee_id);
    await pullStoreFromCloud(true, true);
    router.push("/app");
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-br from-slate-900 via-slate-800 to-slate-950 text-slate-100 relative overflow-hidden font-sans">
      {/* Background glow effects */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-blue-600/15 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md relative z-10 space-y-5">
        {/* Top bar with Language Switcher */}
        <div className="flex justify-between items-center">
          <div className="flex items-center gap-2 text-xs text-slate-400 font-semibold tracking-wider uppercase">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            <span>Enterprise Gateway</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => wakeCloudGateway()}
              className="p-1.5 bg-slate-800/80 border border-slate-700 rounded-xl text-slate-300 hover:text-white"
              title="Wake Cloud Gateway"
            >
              <RefreshCw size={13} className={isWarmingCloud ? "animate-spin text-emerald-400" : ""} />
            </button>
            <LanguageSwitcher className="bg-slate-800/80 border-slate-700" />
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 backdrop-blur-md rounded-3xl p-7 sm:p-9 shadow-2xl space-y-5">
          <div className="text-center space-y-2.5">
            <div className="w-16 h-16 rounded-2xl bg-white/10 border border-white/20 p-1.5 flex items-center justify-center mx-auto shadow-inner overflow-hidden">
              <img src="/mahesh-logo.png" alt="Mahesh Enterprises" className="w-full h-full object-contain" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-white">Mahesh Enterprises</h1>
              <p className="text-xs text-slate-400 mt-1">
                {lang === "hi"
                  ? "हाज़िरी, टास्क, ऑर्डर्स और पेरोल कंट्रोल पोर्टल"
                  : "Field Operations, Attendance & Dispatch Control"}
              </p>
            </div>
          </div>

          {errorMessage && (
            <div className="p-3.5 bg-red-500/10 border border-red-500/30 rounded-2xl text-xs text-red-400 flex items-center gap-2.5 animate-in fade-in">
              <AlertTriangle size={16} className="shrink-0 text-red-400" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-slate-300">
                  {lang === "hi" ? "कर्मचारी कोड / नाम / मोबाइल" : "Employee Code / Name / Phone"}
                </label>
                              </div>
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={lang === "hi" ? "उदा: E001, Somesh, 7878999502" : "e.g. E001, Somesh, 7878999502"}
                className="w-full px-4 py-3 bg-slate-950/70 border border-slate-700/80 rounded-xl text-sm text-white placeholder-slate-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all font-mono"
              />

              
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-slate-300">
                  {lang === "hi" ? "पासवर्ड" : "Password"}
                </label>
              </div>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-4 py-3 bg-slate-950/70 border border-slate-700/80 rounded-xl text-sm text-white placeholder-slate-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition-all"
              />
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-sm font-bold shadow-lg shadow-blue-600/25 transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <span>{isSubmitting ? "Verifying..." : lang === "hi" ? "लॉगिन करें" : "Sign In to Workspace"}</span>
              {isSubmitting ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />}
            </button>
          </form>

          <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
            <div className="flex items-center gap-1 text-emerald-400 font-medium">
              <ShieldCheck size={14} />
              <span>Multi-Device Sync Active</span>
            </div>
            <span>v2.5.0</span>
          </div>
        </div>

        {/* Global Footer */}
        <div className="text-center space-y-1 text-xs text-slate-500">
          <p>© 2026 Mahesh Enterprises • All rights reserved.</p>
          <div className="flex items-center justify-center gap-3 text-[11px] text-slate-400">
            <Link href="/privacy" className="hover:text-blue-400 underline underline-offset-2 transition-colors">
              Privacy Policy & Terms
            </Link>
            <span>•</span>
            <span>Geofenced & Encrypted PWA</span>
          </div>
        </div>
      </div>
    </div>
  );
}
