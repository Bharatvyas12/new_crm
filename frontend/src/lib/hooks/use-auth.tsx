"use client";

import React, { createContext, useContext, useState, ReactNode, useEffect } from "react";
import { clearActiveSessionInStore } from "@/lib/store";
import { releaseSessionLock, setSyncToken, clearLocalSyncStoreCache, syncStoreActorContext } from "@/lib/syncEngine";

export type User = {
  id: string;
  email: string;
  full_name?: string;
  name?: string;
  is_superuser?: boolean;
  role?: "ADMIN" | "EMPLOYEE";
  permissions?: string[];
  employee_id?: string;
  sessionId?: string;
};

type AuthContextType = {
  user: User | null;
  isLoading: boolean;
  login: (user: User) => void;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const storedUser = localStorage.getItem("wcrm_user");
    if (storedUser) {
      try {
        setUser(JSON.parse(storedUser));
      } catch {
        localStorage.removeItem("wcrm_user");
      }
    }
    setIsLoading(false);

    const handleExpired = () => {
      localStorage.removeItem("wcrm_user");
      localStorage.removeItem("wcrm_session_id");
      localStorage.removeItem("wcrm_lock_verified");
      clearLocalSyncStoreCache();
      setUser(null);
    };
    window.addEventListener("wcrm_auth_expired", handleExpired);
    return () => window.removeEventListener("wcrm_auth_expired", handleExpired);
  }, []);

  const login = (newUser: User) => {
    syncStoreActorContext(newUser.role, newUser.employee_id || newUser.id);
    setUser(newUser);
    localStorage.setItem("wcrm_user", JSON.stringify(newUser));
    if (newUser.sessionId) {
      localStorage.setItem("wcrm_session_id", newUser.sessionId);
    }
  };

  const logout = async () => {
    let activeUser = user;
    if (!activeUser && typeof window !== "undefined") {
      try {
        const raw = localStorage.getItem("wcrm_user");
        if (raw) activeUser = JSON.parse(raw) as User;
      } catch {
        activeUser = null;
      }
    }

    const sessionId =
      activeUser?.sessionId ||
      (typeof window !== "undefined" ? localStorage.getItem("wcrm_session_id") : null) ||
      undefined;
    const empCode = (activeUser?.employee_id || activeUser?.id || "").trim().toUpperCase();

    if (typeof window !== "undefined") {
      localStorage.removeItem("wcrm_lock_verified");
      localStorage.removeItem("wcrm_user");
      localStorage.removeItem("wcrm_session_id");
    }
    setUser(null);

    // Release device lock on server while sync token is still available, then clear local store cache & token
    if (activeUser && activeUser.role !== "ADMIN" && empCode && !empCode.startsWith("ADMIN")) {
      clearActiveSessionInStore(empCode, { skipCloudPush: true });
      await releaseSessionLock({ employeeCode: empCode, sessionId });
    }
    clearLocalSyncStoreCache();
    setSyncToken(null);
  };

  return (
    <AuthContext.Provider value={{ user, isLoading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
