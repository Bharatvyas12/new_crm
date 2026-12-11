"use client";

// Unified High-Speed Cross-Device Real-Time Cloud Synchronization Engine
import { CRMStoreData, STORAGE_KEY, OFFICIAL_STAFF_CODES } from "./store";
import { sendSystemPhoneNotification, playNotificationTune } from "./phoneNotifications";

const VERSION_KEY = "wcrm_store_version_v5";
const UPDATED_AT_KEY = "wcrm_store_updated_at_v5";
const SYNC_TOKEN_KEY = "wcrm_sync_token";
const DEVICE_ID_KEY = "wcrm_device_id";
let isSyncing = false;
let hasCompletedCloudPull = false;
let lastPushSucceeded = true;

export const hasCloudSyncedThisSession = (): boolean => hasCompletedCloudPull;
export const isSyncOfflineOrPending = (): boolean => !isCloudOnline || !lastPushSucceeded;

export const getOrCreateDeviceId = (): string => {
  if (typeof window === "undefined") return "";
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `dev_${crypto.randomUUID()}`
        : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return "";
  }
};

export const getSyncToken = (): string | null => {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(SYNC_TOKEN_KEY);
  } catch {
    return null;
  }
};

export const setSyncToken = (token: string | null) => {
  if (typeof window === "undefined") return;
  try {
    if (token) {
      localStorage.setItem(SYNC_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(SYNC_TOKEN_KEY);
    }
  } catch {}
};

const getSyncHeaders = (extra?: Record<string, string>): Record<string, string> => {
  const token = getSyncToken();
  return {
    ...NO_CACHE_HEADERS,
    ...(token ? { "X-Sync-Token": token } : {}),
    ...(extra || {}),
  };
};
let syncInitialized = false;
let pollingTimer: NodeJS.Timeout | null = null;
let lastKnownUpdatedAt = "";
let isCloudOnline = true;

const DIRECT_RENDER_URL = "https://new-crm-c339.onrender.com/api/v1";

export const getApiBaseUrl = (): string => {
  // When running locally in development, route to local FastAPI backend
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return process.env.NEXT_PUBLIC_LOCAL_API_URL || "http://localhost:8000/api/v1";
    }
    // In production on Vercel or any deployed domain, use same-origin relative path "/api/v1".
    // Next.js rewrites proxy this directly to Render, bypassing mobile ISP DNS blocks & CORS preflights.
    return "/api/v1";
  }
  return process.env.NEXT_PUBLIC_API_URL || DIRECT_RENDER_URL;
};

export const getCloudOnlineStatus = () => isCloudOnline;

export const getLocalStoreVersion = (): number => {
  if (typeof window === "undefined") return 0;
  try {
    const v = localStorage.getItem(VERSION_KEY);
    return v ? parseInt(v, 10) || 0 : 0;
  } catch {
    return 0;
  }
};

export const setLocalStoreVersion = (v: number) => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(VERSION_KEY, v.toString());
  } catch {}
};

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-cache, no-store, must-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

/**
 * Play a crystal-clear Web Audio notification sound when new tasks/orders arrive
 */
export const playLiveSoundNotification = () => {
  if (typeof window === "undefined") return;
  try {
    const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    
    // Crisp two-tone chime (587Hz -> 880Hz)
    osc.type = "sine";
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.08);
    
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    
    osc.connect(gain);
    gain.connect(ctx.destination);
    
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch {}
};

/**
 * Pushes local CRM store updates to the cloud backend
 */
export const pushStoreToCloud = async (
  storeData: CRMStoreData,
  options?: { deletedTaskIds?: string[]; deletedOrderIds?: string[] }
): Promise<boolean> => {
  if (typeof window === "undefined") return false;
  try {
    const baseUrl = getApiBaseUrl();
    const currentVersion = getLocalStoreVersion();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);

    const localDeletedOrders = (() => {
      try {
        const raw = localStorage.getItem("wcrm_deleted_order_ids");
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    })();
    const allDeletedOrders = Array.from(new Set([...localDeletedOrders, ...(options?.deletedOrderIds || [])]));

    // Include tombstones in orders payload so backend explicitly purges them & prune huge base64
    const cleanOrders = (storeData.orders || []).filter(
      (o: any) => o && o.id && !allDeletedOrders.includes(o.id) && !o.isDeleted
    ).map((o: any) => {
      if (o.receiptPhoto && typeof o.receiptPhoto === "string" && o.receiptPhoto.length > 500) {
        return { ...o, receiptPhoto: "uploaded_slip.jpg" };
      }
      return o;
    });
    const tombstoneOrders = allDeletedOrders.map((id) => ({ id, isDeleted: true }));
    const outgoingData = {
      ...storeData,
      orders: [...cleanOrders, ...tombstoneOrders],
      deletedOrderIds: allDeletedOrders,
    };

    let response: Response;
    try {
      response = await fetch(`${baseUrl}/sync/store?_t=${Date.now()}`, {
        method: "POST",
        headers: getSyncHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          data: outgoingData,
          client_version: currentVersion,
          client_id: typeof navigator !== "undefined" ? navigator.userAgent.substring(0, 50) : "client",
          deleted_task_ids: options?.deletedTaskIds,
          deleted_order_ids: allDeletedOrders,
        }),
        signal: controller.signal,
      });
    } catch (primaryErr) {
      if (baseUrl !== DIRECT_RENDER_URL) {
        // Fallback to direct Render URL if Vercel proxy rewrite encounters network glitch
        response = await fetch(`${DIRECT_RENDER_URL}/sync/store?_t=${Date.now()}`, {
          method: "POST",
          headers: getSyncHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            data: outgoingData,
            client_version: currentVersion,
            client_id: typeof navigator !== "undefined" ? navigator.userAgent.substring(0, 50) : "client",
            deleted_task_ids: options?.deletedTaskIds,
            deleted_order_ids: allDeletedOrders,
          }),
          signal: controller.signal,
        });
      } else {
        throw primaryErr;
      }
    }
    clearTimeout(timeout);

    if (response.status === 401 && typeof window !== "undefined") {
      if (getSyncToken()) {
        setSyncToken(null);
        window.dispatchEvent(new Event("wcrm_auth_expired"));
      }
      return false;
    }

    if (response.ok) {
      isCloudOnline = true;
      lastPushSucceeded = true;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("wcrm_sync_health"));
      }
      const result = await response.json();
      if (result.version) {
        setLocalStoreVersion(result.version);
      }
      if (result.updated_at) {
        lastKnownUpdatedAt = result.updated_at;
        localStorage.setItem(UPDATED_AT_KEY, result.updated_at);
      }
      if (result.data && typeof result.data === "object") {
        const serverDeleted = Array.isArray(result.data.deletedOrderIds) ? result.data.deletedOrderIds : [];
        const mergedDeleted = Array.from(new Set([...allDeletedOrders, ...serverDeleted]));
        const delSet = new Set(mergedDeleted);
        try {
          localStorage.setItem("wcrm_deleted_order_ids", JSON.stringify(mergedDeleted));
        } catch {}

        if (Array.isArray(result.data.orders)) {
          result.data.orders = result.data.orders.filter(
            (o: any) => o && o.id && !delSet.has(o.id) && !o.isDeleted
          );
        }
        result.data.deletedOrderIds = mergedDeleted;

        localStorage.setItem(STORAGE_KEY, JSON.stringify(result.data));
        window.dispatchEvent(new Event("wcrm_store_updated"));
      }
      return true;
    }
  } catch (err) {
    console.debug("[SyncEngine] Push to cloud error:", err);
    isCloudOnline = false;
  }
  lastPushSucceeded = false;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("wcrm_sync_health"));
  }
  return false;
};

/**
 * Pulls the latest CRM store state from the cloud backend
 */
let activePullPromise: Promise<CRMStoreData | null> | null = null;

export const pullStoreFromCloud = async (force: boolean = false): Promise<CRMStoreData | null> => {
  if (typeof window === "undefined") return null;
  if (!getSyncToken()) return null;
  if (!force && activePullPromise) {
    return activePullPromise;
  }

  activePullPromise = (async () => {
    isSyncing = true;
    try {
      const baseUrl = getApiBaseUrl();
      const localVersion = getLocalStoreVersion();
      const localUpdatedAt = localStorage.getItem(UPDATED_AT_KEY) || "";

      if (!force) {
        // Fast version check
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 8000);

          const verRes = await fetch(`${baseUrl}/sync/version?_t=${Date.now()}`, {
            cache: "no-store",
            headers: getSyncHeaders(),
            signal: controller.signal,
          });
          clearTimeout(timeout);

          if (verRes.status === 401) {
            setSyncToken(null);
            window.dispatchEvent(new Event("wcrm_auth_expired"));
            isSyncing = false;
            return null;
          }
          if (verRes.ok) {
            isCloudOnline = true;
            const verData = await verRes.json();
            // If server version AND updated_at matches local, skip downloading full store
            if (verData.version === localVersion && verData.updated_at === localUpdatedAt) {
              isSyncing = false;
              return null;
            }
          }
        } catch {
          // Fall through to full fetch
        }
      }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);

    let response: Response;
    try {
      response = await fetch(`${baseUrl}/sync/store?_t=${Date.now()}`, {
        cache: "no-store",
        headers: getSyncHeaders(),
        signal: controller.signal,
      });
    } catch (primaryErr) {
      if (baseUrl !== DIRECT_RENDER_URL) {
        response = await fetch(`${DIRECT_RENDER_URL}/sync/store?_t=${Date.now()}`, {
          cache: "no-store",
          headers: getSyncHeaders(),
          signal: controller.signal,
        });
      } else {
        throw primaryErr;
      }
    }
    clearTimeout(timeout);

    if (response.status === 401) {
      if (getSyncToken()) {
        setSyncToken(null);
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("wcrm_auth_expired"));
        }
      }
      return null;
    }

    if (response.ok) {
      isCloudOnline = true;
      hasCompletedCloudPull = true;
      lastPushSucceeded = true;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("wcrm_sync_health"));
      }
      const payload = await response.json();
      if (
        payload.data &&
        typeof payload.data === "object" &&
        (
          (Array.isArray(payload.data.employees) && payload.data.employees.length > 0) ||
          (Array.isArray(payload.data.orders) && payload.data.orders.length > 0) ||
          payload.data.settings?.shopName
        )
      ) {
        const prevRaw = localStorage.getItem(STORAGE_KEY);
        const prevStore = prevRaw ? JSON.parse(prevRaw) : null;

        // 1. Sanitize employees: strictly keep official 14 staff and purge any legacy dummy employees
        if (Array.isArray(payload.data.employees)) {
          payload.data.employees = payload.data.employees.filter(
            (e: any) => e && e.code && OFFICIAL_STAFF_CODES.has((e.code || "").toUpperCase())
          );
        }
        if (prevStore && Array.isArray(prevStore.employees) && prevStore.employees.length > 0) {
          const serverEmpCodes = new Set((payload.data.employees || []).map((e: any) => (e.code || "").toUpperCase()));
          const missingLocalEmps = prevStore.employees.filter(
            (e: any) => e && e.code && OFFICIAL_STAFF_CODES.has((e.code || "").toUpperCase()) && !serverEmpCodes.has((e.code || "").toUpperCase())
          );
          if (missingLocalEmps.length > 0) {
            payload.data.employees = [...(payload.data.employees || []), ...missingLocalEmps];
          }
        }

        setLocalStoreVersion(payload.version || 1);
        if (payload.updated_at) {
          lastKnownUpdatedAt = payload.updated_at;
          localStorage.setItem(UPDATED_AT_KEY, payload.updated_at);
        }

        const localDeletedOrdersSet = new Set<string>();
        try {
          const raw = localStorage.getItem("wcrm_deleted_order_ids");
          if (raw) JSON.parse(raw).forEach((id: string) => localDeletedOrdersSet.add(id));
        } catch {}

        if (Array.isArray(payload.data.deletedOrderIds)) {
          payload.data.deletedOrderIds.forEach((id: string) => localDeletedOrdersSet.add(id));
          localStorage.setItem("wcrm_deleted_order_ids", JSON.stringify(Array.from(localDeletedOrdersSet)));
        }

        // Filter payload.data.orders against tombstones
        payload.data.orders = (payload.data.orders || []).filter(
          (o: any) => o && o.id && !localDeletedOrdersSet.has(o.id) && !o.isDeleted
        );

        // 2. Preserve ALL local valid orders that are not tombstoned
        let hasLocalOrdersToSync = false;
        if (prevStore && Array.isArray(prevStore.orders) && prevStore.orders.length > 0) {
          const serverOrderIds = new Set((payload.data.orders || []).map((o: any) => o.id));
          const validLocalOrders = prevStore.orders.filter((o: any) => {
            return o && o.id && !serverOrderIds.has(o.id) && !o.isDeleted && !localDeletedOrdersSet.has(o.id);
          });
          if (validLocalOrders.length > 0) {
            payload.data.orders = [...validLocalOrders, ...(payload.data.orders || [])];
            hasLocalOrdersToSync = true;
          }
        }

        // 3. Preserve attendance records & sync to cloud
        let hasLocalAttToSync = false;
        if (prevStore && Array.isArray(prevStore.attendance) && prevStore.attendance.length > 0) {
          const serverAttKeys = new Set((payload.data.attendance || []).map((a: any) => a.id || `${a.employeeCode}_${a.date}`));
          const validLocalAtt = prevStore.attendance.filter((a: any) => {
            const key = a.id || `${a.employeeCode}_${a.date}`;
            return a && !serverAttKeys.has(key);
          });
          if (validLocalAtt.length > 0) {
            payload.data.attendance = [...(payload.data.attendance || []), ...validLocalAtt];
            hasLocalAttToSync = true;
          }
        }

        // 4. Preserve active shifts with intelligent timestamp & date check
        let hasLocalShiftToSync = false;
        const nowTs = Date.now();
        const todayStrVal = new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
        const todayISOVal = new Date().toISOString().split("T")[0];
        const mergedShifts: Record<string, any> = {};

        // Start with server shifts that belong to today (<24h)
        for (const [k, s] of Object.entries(payload.data.activeShifts || {})) {
          if (!s || typeof s !== "object") continue;
          const sObj = s as any;
          const sTs = Number(sObj.checkInTimestamp || 0);
          const sDate = String(sObj.date || "");
          const isRecent = sTs > 0 && (nowTs - sTs < 24 * 3600 * 1000);
          const isActive = sObj.shiftState === "ACTIVE" || sObj.shiftState === "ON_BREAK";
          const isToday = sDate === todayStrVal || sDate.includes(todayStrVal) || sDate === todayISOVal || isRecent || isActive;
          if (isToday) {
            mergedShifts[k] = s;
          }
        }

        // Overlay local shifts: local shift always wins if newer or missing on server
        if (prevStore && prevStore.activeShifts && typeof prevStore.activeShifts === "object") {
          for (const [k, l] of Object.entries(prevStore.activeShifts)) {
            if (!l || typeof l !== "object") continue;
            const lObj = l as any;
            const lTs = Number(lObj.checkInTimestamp || 0);
            const lDate = String(lObj.date || "");
            const isRecent = lTs > 0 && (nowTs - lTs < 24 * 3600 * 1000);
            const isActive = lObj.shiftState === "ACTIVE" || lObj.shiftState === "ON_BREAK";
            const isToday = lDate === todayStrVal || lDate.includes(todayStrVal) || lDate === todayISOVal || isRecent || isActive;

            if (isToday) {
              const currentServerShift = mergedShifts[k];
              const sTs = Number(currentServerShift?.checkInTimestamp || 0);
              if (!currentServerShift || lTs >= sTs) {
                mergedShifts[k] = l;
                if (!currentServerShift || lTs > sTs) {
                  hasLocalShiftToSync = true;
                }
              }
            }
          }
        }
        payload.data.activeShifts = mergedShifts;

        // 5. Preserve tasks & sync to cloud
        let hasLocalTasksToSync = false;
        if (prevStore && Array.isArray(prevStore.tasks) && prevStore.tasks.length > 0) {
          const serverTaskIds = new Set((payload.data.tasks || []).map((t: any) => t.id));
          const validLocalTasks = prevStore.tasks.filter((t: any) => t && t.id && !serverTaskIds.has(t.id));
          if (validLocalTasks.length > 0) {
            payload.data.tasks = [...validLocalTasks, ...(payload.data.tasks || [])];
            hasLocalTasksToSync = true;
          }
        }

        // 6. Preserve leaves & sync to cloud (prevents employee leaves from being wiped by polling)
        let hasLocalLeavesToSync = false;
        if (prevStore && Array.isArray(prevStore.leaves) && prevStore.leaves.length > 0) {
          const serverLeaveIds = new Set((payload.data.leaves || []).map((l: any) => l.id));
          const validLocalLeaves = prevStore.leaves.filter((l: any) => l && l.id && !serverLeaveIds.has(l.id));
          if (validLocalLeaves.length > 0) {
            payload.data.leaves = [...validLocalLeaves, ...(payload.data.leaves || [])];
            hasLocalLeavesToSync = true;
          }
        }

        // 7. Preserve complaints & sync to cloud
        let hasLocalComplaintsToSync = false;
        if (prevStore && Array.isArray(prevStore.complaints) && prevStore.complaints.length > 0) {
          const serverCompIds = new Set((payload.data.complaints || []).map((c: any) => c.id));
          const validLocalComplaints = prevStore.complaints.filter((c: any) => c && c.id && !serverCompIds.has(c.id));
          if (validLocalComplaints.length > 0) {
            payload.data.complaints = [...validLocalComplaints, ...(payload.data.complaints || [])];
            hasLocalComplaintsToSync = true;
          }
        }

        // 8. Preserve corrections & sync to cloud
        let hasLocalCorrectionsToSync = false;
        if (prevStore && Array.isArray(prevStore.corrections) && prevStore.corrections.length > 0) {
          const serverCorrIds = new Set((payload.data.corrections || []).map((c: any) => c.id));
          const validLocalCorrections = prevStore.corrections.filter((c: any) => c && c.id && !serverCorrIds.has(c.id));
          if (validLocalCorrections.length > 0) {
            payload.data.corrections = [...validLocalCorrections, ...(payload.data.corrections || [])];
            hasLocalCorrectionsToSync = true;
          }
        }

        // 9. Preserve advances & sync to cloud
        let hasLocalAdvancesToSync = false;
        if (prevStore && Array.isArray(prevStore.advances) && prevStore.advances.length > 0) {
          const serverAdvIds = new Set((payload.data.advances || []).map((a: any) => a.id));
          const validLocalAdvances = prevStore.advances.filter((a: any) => a && a.id && !serverAdvIds.has(a.id));
          if (validLocalAdvances.length > 0) {
            payload.data.advances = [...validLocalAdvances, ...(payload.data.advances || [])];
            hasLocalAdvancesToSync = true;
          }
        }

        // 10. Preserve ledger
        if (prevStore && Array.isArray(prevStore.ledger) && prevStore.ledger.length > 0) {
          const serverLedgerIds = new Set((payload.data.ledger || []).map((e: any) => e.id));
          const validLocalLedger = prevStore.ledger.filter((e: any) => e && e.id && !serverLedgerIds.has(e.id));
          if (validLocalLedger.length > 0) {
            payload.data.ledger = [...validLocalLedger, ...(payload.data.ledger || [])];
          }
        }

        // 11. Merge auditLogs without losing local entries
        if (prevStore && Array.isArray(prevStore.auditLogs) && prevStore.auditLogs.length > 0) {
          const serverAuditIds = new Set((payload.data.auditLogs || []).map((a: any) => a.id));
          const validLocalAudits = prevStore.auditLogs.filter((a: any) => a && a.id && !serverAuditIds.has(a.id));
          if (validLocalAudits.length > 0) {
            payload.data.auditLogs = [...validLocalAudits, ...(payload.data.auditLogs || [])].slice(0, 500);
          }
        }

        const needsCloudPush = hasLocalOrdersToSync || hasLocalAttToSync || hasLocalShiftToSync || 
                               hasLocalLeavesToSync || hasLocalTasksToSync || hasLocalComplaintsToSync || 
                               hasLocalCorrectionsToSync || hasLocalAdvancesToSync;

        if (needsCloudPush) {
          // Push merged state back to cloud so server catches up immediately without losing any device's data
          setTimeout(() => {
            const fullStore = { ...prevStore, ...payload.data };
            pushStoreToCloud(fullStore, { deletedOrderIds: Array.from(localDeletedOrdersSet) });
          }, 300);
        }

        // Server-authoritative device lock & on-demand location ping state
        payload.data.activeSessions = payload.data.activeSessions || {};
        payload.data.locationRequests = payload.data.locationRequests || {};
        payload.data.locationResponses = payload.data.locationResponses || {};

        // Save safely merged store to local storage
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload.data));

        // Detect updates across Orders, Tasks, Shifts, Leaves, Advances, Corrections & Complaints
        if (prevStore) {
          const currentOrders = payload.data.orders || [];
          const prevOrders = prevStore.orders || [];
          const currentTasks = payload.data.tasks || [];
          const prevTasks = prevStore.tasks || [];

          const fireForegroundAlert = (title: string, body: string, url: string) => {
            playNotificationTune();
            sendSystemPhoneNotification(title, body, url);
            try {
              window.dispatchEvent(new CustomEvent("wcrm_live_toast", { detail: { title, body, url } }));
            } catch {}
          };

          let userObj: { employee_id?: string; id?: string; full_name?: string; name?: string; role?: string } | null = null;
          try {
            const rawAuth = localStorage.getItem("wcrm_user");
            if (rawAuth) userObj = JSON.parse(rawAuth);
          } catch {}

          const role = (userObj?.role || "").trim().toUpperCase();
          const myCode = (userObj?.employee_id || userObj?.id || "").trim().toUpperCase();
          const myName = (userObj?.full_name || userObj?.name || "").trim().toLowerCase();

          if (role === "ADMIN") {
            const prevOrdMap = new Map(prevOrders.map((o: any) => [o?.id, o]));
            const prevTaskMap = new Map(prevTasks.map((t: any) => [t?.id, t]));
            const prevLeaveIds = new Set((prevStore.leaves || []).map((l: any) => l?.id));
            const prevAdvIds = new Set((prevStore.advances || []).map((a: any) => a?.id));
            const prevCorrIds = new Set((prevStore.corrections || []).map((c: any) => c?.id));
            const prevCompMap = new Map((prevStore.complaints || []).map((c: any) => [c?.id, c]));

            const newSubmittedTask = (currentTasks || []).find((t: any) => {
              if (!t || !t.id || t.status !== "Submitted") return false;
              const prevT: any = prevTaskMap.get(t.id);
              return !prevT || prevT.status !== "Submitted";
            });
            const newOrderUpdate = (currentOrders || []).find((o: any) => {
              if (!o || !o.id) return false;
              const prevO: any = prevOrdMap.get(o.id);
              return prevO && prevO.status !== o.status;
            });
            const newPendingLeave = (payload.data.leaves || []).find(
              (l: any) => l && l.id && !prevLeaveIds.has(l.id) && l.status === "PENDING"
            );
            const newPendingAdv = (payload.data.advances || []).find(
              (a: any) => a && a.id && !prevAdvIds.has(a.id) && a.status === "Pending Approval"
            );
            const newPendingCorr = (payload.data.corrections || []).find(
              (c: any) => c && c.id && !prevCorrIds.has(c.id) && c.status === "Pending"
            );
            const newComplaintActivity = (payload.data.complaints || []).find((c: any) => {
              if (!c || !c.id) return false;
              const prevC: any = prevCompMap.get(c.id);
              if (!prevC) return c.status === "OPEN";
              const prevLen = (prevC.comments || []).length;
              const curCmts = c.comments || [];
              if (curCmts.length > prevLen) {
                const lastC = curCmts[curCmts.length - 1];
                return String(lastC?.role || "").toUpperCase() !== "ADMIN";
              }
              return false;
            });
            const prevShiftsObj = prevStore.activeShifts || {};
            const curShiftsObj = payload.data.activeShifts || {};
            const changedShiftKey = Object.keys(curShiftsObj).find((k) => {
              const curS = curShiftsObj[k];
              const prevS = prevShiftsObj[k];
              if (!curS) return false;
              if (!prevS) return curS.shiftState === "ACTIVE";
              return prevS.shiftState !== curS.shiftState || prevS.date !== curS.date;
            });

            if (newSubmittedTask) {
              fireForegroundAlert(
                `📋 Task Review Needed: ${newSubmittedTask.title || "Task"}`,
                `Submitted by ${newSubmittedTask.assignee || "Staff"} with proof.`,
                "/admin/tasks/review"
              );
            } else if (newPendingLeave) {
              fireForegroundAlert(
                `🗓️ Leave Application: ${newPendingLeave.employeeName || "Staff"}`,
                `${newPendingLeave.leaveType || "Leave"} (${newPendingLeave.days || 1}d) pending review.`,
                "/admin/leaves"
              );
            } else if (newPendingAdv) {
              fireForegroundAlert(
                `💰 Advance Request: ${newPendingAdv.employee || "Staff"}`,
                `Requested ₹${newPendingAdv.amount || 0} advance.`,
                "/admin/ledger/advances"
              );
            } else if (newPendingCorr) {
              fireForegroundAlert(
                `🕒 Correction Request: ${newPendingCorr.employee || "Staff"}`,
                `Submitted for ${newPendingCorr.date || "shift"}.`,
                "/admin/attendance/corrections"
              );
            } else if (newComplaintActivity) {
              fireForegroundAlert(
                `⚠️ Grievance Update: ${newComplaintActivity.subject || "Issue"}`,
                `Activity from ${newComplaintActivity.raisedBy || "Staff"}.`,
                "/admin/complaints"
              );
            } else if (newOrderUpdate) {
              fireForegroundAlert(
                `📦 Order ${newOrderUpdate.orderCode || "ORD"}: ${newOrderUpdate.status}`,
                `Updated by ${newOrderUpdate.claimedBy || newOrderUpdate.driverName || "Staff"}.`,
                "/admin/orders"
              );
            } else if (changedShiftKey) {
              const sh = curShiftsObj[changedShiftKey];
              const label =
                sh.shiftState === "COMPLETED"
                  ? "🏁 Check-Out"
                  : sh.shiftState === "ON_BREAK"
                  ? "☕ Break Started"
                  : "🟢 Shift Active";
              fireForegroundAlert(
                `${label}: ${sh.employeeName || changedShiftKey}`,
                `Status updated (${sh.checkOutTime || sh.checkInTime || "now"}).`,
                "/admin/attendance"
              );
            }
          } else {
            const prevOrderIds = new Set(prevOrders.map((o: any) => o.id));
            const newOrders = currentOrders.filter((o: any) => o && o.id && !prevOrderIds.has(o.id));
            const newBroadcasted = newOrders.filter((o: any) => o.status === "Broadcasted");

            const prevTaskMap = new Map(prevTasks.map((t: any) => [t?.id, t]));
            const matchesMe = (code?: string, name?: string) => {
              const c = (code || "").trim().toUpperCase();
              const n = (name || "").trim().toLowerCase();
              return Boolean((myCode && c === myCode) || (!myCode && myName && n === myName));
            };

            const myNewlyAssignedTask = (currentTasks || []).find((t: any) => {
              if (!t || !t.id || prevTaskMap.has(t.id)) return false;
              const tName = (t.assignee || "").trim().toLowerCase();
              return matchesMe(t.assigneeCode, t.assignee) || tName === "all" || tName === "all employees";
            });
            const myRevisionTask = (currentTasks || []).find((t: any) => {
              if (!t || !t.id || t.status !== "In Progress") return false;
              const prevT: any = prevTaskMap.get(t.id);
              return prevT?.status === "Submitted" && matchesMe(t.assigneeCode, t.assignee);
            });
            const myLeaveDecision = (payload.data.leaves || []).find((l: any) => {
              if (!l || !l.id || !matchesMe(l.employeeCode, l.employeeName)) return false;
              const prevL = (prevStore.leaves || []).find((x: any) => x?.id === l.id);
              return prevL?.status === "PENDING" && (l.status === "APPROVED" || l.status === "REJECTED");
            });
            const myAdvDecision = (payload.data.advances || []).find((a: any) => {
              if (!a || !a.id || !matchesMe(a.code, a.employee)) return false;
              const prevA = (prevStore.advances || []).find((x: any) => x?.id === a.id);
              return prevA && prevA.status !== a.status && (a.status === "Disbursed" || a.status === "Rejected");
            });
            const myCorrDecision = (payload.data.corrections || []).find((c: any) => {
              if (!c || !c.id || !matchesMe(c.code, c.employee)) return false;
              const prevC = (prevStore.corrections || []).find((x: any) => x?.id === c.id);
              return prevC?.status === "Pending" && (c.status === "Approved" || c.status === "Rejected");
            });
            const myCompUpdate = (payload.data.complaints || []).find((c: any) => {
              if (!c || !c.id || !matchesMe(c.employeeCode, c.raisedBy)) return false;
              const prevC = (prevStore.complaints || []).find((x: any) => x?.id === c.id);
              if (!prevC) return false;
              const prevLen = (prevC.comments || []).length;
              const curCmts = c.comments || [];
              const lastC = curCmts.length > prevLen ? curCmts[curCmts.length - 1] : null;
              return prevC.status !== c.status || (lastC && String(lastC.role || "").toUpperCase() === "ADMIN");
            });

            if (newBroadcasted.length > 0) {
              const top = newBroadcasted[0];
              fireForegroundAlert(
                `📦 New Order in Pool: ${top.orderCode || "ORD"}`,
                `🚨 ${top.customerName || "Customer"} (${top.itemsCount || 1} items) ready in shop pool. Tap to claim!`,
                "/app/orders"
              );
            } else if (newOrders.length > 0) {
              fireForegroundAlert(
                "📦 New Order in Store!",
                `🚨 ${newOrders.length} new dispatch order(s) available. Tap to view.`,
                "/app/orders"
              );
            } else if (myNewlyAssignedTask) {
              fireForegroundAlert(
                "📋 New Task Assigned to You!",
                `⏰ ${myNewlyAssignedTask.title || "Task"} has been assigned to you. Tap to review.`,
                "/app/tasks"
              );
            } else if (myRevisionTask) {
              fireForegroundAlert(
                `🔄 Task Revision Requested: ${myRevisionTask.title || "Task"}`,
                "Management asked for updates on your submitted proof. Tap to inspect.",
                "/app/tasks"
              );
            } else if (myLeaveDecision) {
              fireForegroundAlert(
                `🗓️ Leave ${myLeaveDecision.status}`,
                `Your ${myLeaveDecision.leaveType || "leave"} request was ${String(myLeaveDecision.status).toLowerCase()}.`,
                "/app/leaves"
              );
            } else if (myAdvDecision) {
              fireForegroundAlert(
                `💰 Advance ${myAdvDecision.status}`,
                `Your ₹${myAdvDecision.amount || 0} advance request is ${myAdvDecision.status}.`,
                "/app/payroll"
              );
            } else if (myCorrDecision) {
              fireForegroundAlert(
                `🕒 Time Correction ${myCorrDecision.status}`,
                `Your request for ${myCorrDecision.date || "shift"} was ${String(myCorrDecision.status).toLowerCase()}.`,
                "/app/attendance"
              );
            } else if (myCompUpdate) {
              fireForegroundAlert(
                `💬 Grievance Update: ${myCompUpdate.subject || "Ticket"}`,
                `Management replied or updated status to ${myCompUpdate.status}.`,
                "/app/complaints"
              );
            }
          }
        }

        // Notify all local components & active tabs
        window.dispatchEvent(new Event("wcrm_store_updated"));
        if (typeof BroadcastChannel !== "undefined") {
          try {
            const bc = new BroadcastChannel("wcrm_sync_channel");
            bc.postMessage({ type: "CLOUD_SYNC", timestamp: Date.now() });
            bc.close();
          } catch {}
        }

        isSyncing = false;
        return payload.data;
      }
    }
  } catch (err) {
    console.debug("[SyncEngine] Pull failed:", err);
  } finally {
    isSyncing = false;
    activePullPromise = null;
  }
  return null;
  })();
  return activePullPromise;
};

/**
 * Force manual immediate synchronization
 */
export const forceSyncNow = async (): Promise<boolean> => {
  const data = await pullStoreFromCloud(true);
  return data !== null;
};

/**
 * Initializes the background real-time cloud sync engine
 */
export const initCloudSync = () => {
  if (typeof window === "undefined" || syncInitialized) return;
  syncInitialized = true;

  // Unconditional initial force-pull immediately on page load
  pullStoreFromCloud(true);

  // Periodic polling every 1.5 seconds for instant cross-device sync
  if (pollingTimer) clearInterval(pollingTimer);
  pollingTimer = setInterval(() => {
    pullStoreFromCloud(false);
  }, 1500);

  // Sync immediately when user switches back to tab or screen turns on
  const handleVisibilityOrFocus = () => {
    if (document.visibilityState === "visible") {
      pullStoreFromCloud(true);
    }
  };

  window.addEventListener("focus", handleVisibilityOrFocus);
  document.addEventListener("visibilitychange", handleVisibilityOrFocus);
  window.addEventListener("online", () => pullStoreFromCloud(true));

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "PUSH_SYNC_NOW") {
        pullStoreFromCloud(true);
      }
    });
  }

  // Expose helper on window for debugging/testing
  (window as any).wcrm_sync_now = () => forceSyncNow();
  (window as any).wcrm_play_sound = () => playLiveSoundNotification();
};

/**
 * Hard-resets any stale/corrupted local caches, purges legacy dummy data, and re-syncs from Render
 */
export const resetAndResyncFromCloud = async (): Promise<boolean> => {
  if (typeof window === "undefined") return false;
  try {
    [
      "wcrm_unified_store_v1", "wcrm_unified_store_v2", "wcrm_unified_store_v3",
      "wcrm_unified_store_v4", "wcrm_unified_store_v5",
      "wcrm_store_version", "wcrm_store_version_v3", "wcrm_store_version_v4", "wcrm_store_version_v5",
      "wcrm_store_updated_at", "wcrm_store_updated_at_v3", "wcrm_store_updated_at_v4", "wcrm_store_updated_at_v5",
    ].forEach((k) => {
      try { localStorage.removeItem(k); } catch {}
    });

    if ("caches" in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      } catch {}
    }

    await pullStoreFromCloud(true);
    window.location.reload();
    return true;
  } catch {
    window.location.reload();
    return false;
  }
};

export interface SyncLoginResult {
  ok: boolean;
  conflict?: boolean;
  invalidCredentials?: boolean;
  networkError?: boolean;
  syncToken?: string;
  sessionId?: string;
  role?: "ADMIN" | "EMPLOYEE";
  user?: {
    id: string;
    email: string;
    full_name: string;
    name: string;
    role: "ADMIN" | "EMPLOYEE";
    employee_id: string;
    is_superuser?: boolean;
    sessionId?: string;
  };
  deviceName?: string;
  loggedInAt?: string;
  message?: string;
}

export const syncLogin = async (params: {
  identifier: string;
  password: string;
  deviceName?: string;
  deviceId?: string;
}): Promise<SyncLoginResult> => {
  try {
    const payload = {
      ...params,
      deviceId: params.deviceId || getOrCreateDeviceId(),
    };
    const res = await fetch(`${getApiBaseUrl()}/sync/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...NO_CACHE_HEADERS },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 409) {
      const detail = body?.detail && typeof body.detail === "object" ? body.detail : {};
      return {
        ok: false,
        conflict: true,
        deviceName: detail.deviceName || "another device",
        loggedInAt: detail.loggedInAt || "",
        message: detail.message || "Account already active on another device.",
      };
    }
    if (res.status === 401 || res.status === 400) {
      return {
        ok: false,
        invalidCredentials: true,
        message: typeof body?.detail === "string" ? body.detail : "Invalid credentials.",
      };
    }
    if (!res.ok) {
      return { ok: false, message: "Login failed." };
    }
    if (body?.syncToken) {
      setSyncToken(body.syncToken);
    }
    return {
      ok: true,
      syncToken: body.syncToken,
      sessionId: body.sessionId,
      role: body.role,
      user: body.user,
    };
  } catch {
    return { ok: false, networkError: true, message: "Unable to connect to authentication server." };
  }
};

export const changePasswordViaSync = async (params: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ ok: boolean; error?: string }> => {
  try {
    const res = await fetch(`${getApiBaseUrl()}/sync/change-password`, {
      method: "POST",
      headers: getSyncHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(params),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: typeof body?.detail === "string" ? body.detail : "Failed to update password." };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Network error communicating with server." };
  }
};

export interface ClaimSessionResponse {
  ok: boolean;
  conflict?: boolean;
  exempt?: boolean;
  networkError?: boolean;
  deviceName?: string;
  loggedInAt?: string;
  message?: string;
}

export const claimSessionLock = async (params: {
  employeeCode: string;
  employeeName?: string;
  sessionId: string;
  deviceName?: string;
  deviceId?: string;
  role?: string;
}): Promise<ClaimSessionResponse> => {
  try {
    const res = await fetch(`${getApiBaseUrl()}/sync/session/claim`, {
      method: "POST",
      headers: getSyncHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        ...params,
        deviceId: params.deviceId || getOrCreateDeviceId(),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 409) {
      const detail = body?.detail && typeof body.detail === "object" ? body.detail : {};
      return {
        ok: false,
        conflict: true,
        deviceName: detail.deviceName || "another device",
        loggedInAt: detail.loggedInAt || "",
        message: detail.message || "Already logged in on another device.",
      };
    }
    if (!res.ok) {
      return { ok: false, message: body?.detail || "Failed to claim session lock." };
    }
    return { ok: true, exempt: Boolean(body?.exempt) };
  } catch {
    return { ok: false, networkError: true, message: "Network error verifying device lock." };
  }
};

export const releaseSessionLock = async (params: {
  employeeCode: string;
  sessionId?: string;
  force?: boolean;
}): Promise<boolean> => {
  try {
    const res = await fetch(`${getApiBaseUrl()}/sync/session/release`, {
      method: "POST",
      headers: getSyncHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(params),
    });
    if (res.ok) {
      pullStoreFromCloud(true).catch(() => {});
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

export interface LocationRequestDispatchResult {
  ok: boolean;
  requestId?: string;
  pushQueued?: number;
  error?: string;
}

export const requestEmployeeLocationPing = async (
  employeeCode: string,
  requestedBy: string = "Admin"
): Promise<LocationRequestDispatchResult> => {
  try {
    const res = await fetch(`${getApiBaseUrl()}/sync/location/request`, {
      method: "POST",
      headers: getSyncHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ employeeCode, requestedBy }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) {
      return {
        ok: false,
        error: "Admin session token missing or expired. Please sign out and sign in to Admin Portal again.",
      };
    }
    if (!res.ok) {
      return { ok: false, error: body?.detail || "Failed to dispatch location request." };
    }
    return {
      ok: true,
      requestId: body?.request?.requestId,
      pushQueued: typeof body?.pushQueued === "number" ? body.pushQueued : 0,
    };
  } catch {
    return { ok: false, error: "Network error dispatching location ping." };
  }
};

export const respondEmployeeLocationPing = async (params: {
  employeeCode: string;
  requestId?: string;
  lat?: number;
  lng?: number;
  accuracy?: number;
  error?: string;
}): Promise<boolean> => {
  try {
    const res = await fetch(`${getApiBaseUrl()}/sync/location/respond`, {
      method: "POST",
      headers: getSyncHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        ...params,
        capturedAt: new Date().toISOString(),
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
};

export interface RemoteLocationSnapshot {
  lat: number;
  lng: number;
  accuracy?: number | null;
  distanceM?: number;
  capturedAt?: string;
  respondedTimestamp?: number;
  source?: string;
}

export interface EmployeeLocationStatusResponse {
  employeeCode: string;
  status: "IDLE" | "PENDING" | "COMPLETED" | "FAILED" | "TIMEOUT";
  request?: {
    requestId: string;
    requestedAt: string;
    requestedTimestamp: number;
    status: string;
    errorMessage?: string;
  } | null;
  liveLocation?: RemoteLocationSnapshot | null;
  lastKnownLocation?: RemoteLocationSnapshot | null;
  activeSession?: {
    sessionId: string;
    deviceName?: string;
    loggedInAt?: string;
    lastSeenAt?: string;
  } | null;
}

export const fetchEmployeeLocationStatus = async (
  employeeCode: string
): Promise<EmployeeLocationStatusResponse | null> => {
  try {
    const res = await fetch(`${getApiBaseUrl()}/sync/location/status/${encodeURIComponent(employeeCode)}`, {
      headers: getSyncHeaders(),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as EmployeeLocationStatusResponse;
  } catch {
    return null;
  }
};
