"use client";

// Unified High-Speed Cross-Device Real-Time Cloud Synchronization Engine
import { CRMStoreData, STORAGE_KEY, OFFICIAL_STAFF_CODES, isShiftForToday, invalidateCRMStoreCache } from "./store";
import { sendSystemPhoneNotification, playNotificationTune } from "./phoneNotifications";

const VERSION_KEY = "wcrm_store_version_v5";
const UPDATED_AT_KEY = "wcrm_store_updated_at_v5";
const SYNC_TOKEN_KEY = "wcrm_sync_token";
const DEVICE_ID_KEY = "wcrm_device_id";
const PENDING_PUSH_KEY = "wcrm_pending_cloud_push";
const ACTOR_ROLE_KEY = "wcrm_store_actor_role";
const ACTOR_CODE_KEY = "wcrm_store_actor_code";
let isSyncing = false;
let hasCompletedCloudPull = false;
let lastFullPullAt = 0;
let lastFullPullToken = "";
let lastPushSucceeded = true;
let lastPushError: { status?: number; message?: string } | null = null;

export const getLastPushError = () => lastPushError;
export const hasPendingCloudPush = (): boolean => {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(PENDING_PUSH_KEY) === "1";
  } catch {
    return false;
  }
};
const setPendingCloudPush = (pending: boolean) => {
  if (typeof window === "undefined") return;
  try {
    if (pending) localStorage.setItem(PENDING_PUSH_KEY, "1");
    else localStorage.removeItem(PENDING_PUSH_KEY);
  } catch {}
};

export const hasCloudSyncedThisSession = (): boolean => hasCompletedCloudPull;
export const isSyncOfflineOrPending = (): boolean => !isCloudOnline || !lastPushSucceeded || hasPendingCloudPush();

export const clearLocalSyncStoreCache = (): void => {
  if (typeof window === "undefined") return;
  try {
    [
      STORAGE_KEY,
      "wcrm_crm_store_v5",
      VERSION_KEY,
      UPDATED_AT_KEY,
      PENDING_PUSH_KEY,
      ACTOR_ROLE_KEY,
      ACTOR_CODE_KEY,
    ].forEach((k) => {
      try {
        localStorage.removeItem(k);
      } catch {}
    });
  } catch {}
  hasCompletedCloudPull = false;
  lastFullPullAt = 0;
  lastKnownUpdatedAt = "";
};

export const syncStoreActorContext = (role?: string | null, code?: string | null): void => {
  if (typeof window === "undefined") return;
  const normRole = String(role || "").trim().toUpperCase();
  const normCode = String(code || "").trim().toUpperCase();
  if (!normRole && !normCode) return;

  try {
    const prevRole = String(localStorage.getItem(ACTOR_ROLE_KEY) || "").trim().toUpperCase();
    const prevCode = String(localStorage.getItem(ACTOR_CODE_KEY) || "").trim().toUpperCase();
    const roleChanged = Boolean(prevRole && normRole && prevRole !== normRole);
    const codeChanged = Boolean(prevCode && normCode && prevCode !== normCode);

    if (roleChanged || codeChanged) {
      clearLocalSyncStoreCache();
    } else if (normRole === "ADMIN") {
      // Never allow an Admin session to keep an employee-redacted store cached locally
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw && raw.includes('"_redactedForActor"')) {
        clearLocalSyncStoreCache();
      }
    }

    if (normRole) localStorage.setItem(ACTOR_ROLE_KEY, normRole);
    if (normCode) localStorage.setItem(ACTOR_CODE_KEY, normCode);
  } catch {}
};

const getStoredAuthUser = (): { role?: string; employee_id?: string; id?: string } | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem("wcrm_user");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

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

export const DIRECT_RENDER_URL = "https://new-crm-c339.onrender.com/api/v1";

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

const getLocalResetEpoch = (): number => {
  if (typeof window === "undefined") return 0;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    return Number(parsed?.resetEpoch || 0);
  } catch {
    return 0;
  }
};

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

const compactOldMediaForWire = (storeData: CRMStoreData): CRMStoreData => {
  const now = Date.now();
  const isFreshEdit = (ts?: unknown) => typeof ts === "number" && now - ts < 60_000;

  const orders = (storeData.orders || []).map((o) => {
    if (!o || typeof o !== "object") return o;
    if (isFreshEdit(o._updatedTimestamp || o._createdTimestamp)) return o;
    const copy = { ...o };
    if (typeof copy.receiptPhoto === "string" && copy.receiptPhoto.length > 50_000) {
      copy.receiptPhoto = "__synced_media__";
    }
    if (Array.isArray(copy.receiptPhotos)) {
      copy.receiptPhotos = copy.receiptPhotos.map((p) =>
        typeof p === "string" && p.length > 50_000 ? "__synced_media__" : p
      );
    }
    if (typeof copy.podPhoto === "string" && copy.podPhoto.length > 50_000) {
      copy.podPhoto = "__synced_media__";
    }
    return copy;
  });

  const tasks = (storeData.tasks || []).map((t) => {
    if (!t || typeof t !== "object") return t;
    if (isFreshEdit(t._updatedTimestamp)) return t;
    const copy = { ...t };
    if (typeof copy.evidenceFile === "string" && copy.evidenceFile.length > 50_000) {
      copy.evidenceFile = "__synced_media__";
    }
    if (Array.isArray(copy.evidenceFiles)) {
      copy.evidenceFiles = copy.evidenceFiles.map((p) =>
        typeof p === "string" && p.length > 50_000 ? "__synced_media__" : p
      );
    }
    return copy;
  });

  return { ...storeData, orders, tasks };
};

let activePushPromise: Promise<boolean> | null = null;
let queuedPush: {
  storeData: CRMStoreData;
  options?: { deletedTaskIds?: string[]; deletedOrderIds?: string[] };
  resolvers: Array<(ok: boolean) => void>;
} | null = null;

const executePushStoreToCloud = async (
  storeData: CRMStoreData,
  options?: { deletedTaskIds?: string[]; deletedOrderIds?: string[] },
  retriedLegacyShiftCleanup: boolean = false
): Promise<boolean> => {
  if (typeof window === "undefined") return false;
  lastPushError = null;
  setPendingCloudPush(true);

  const authUser = getStoredAuthUser();
  const currentActorRole = String(authUser?.role || "").trim().toUpperCase();
  if (storeData?._redactedForActor && currentActorRole === "ADMIN") {
    // Block redacted Employee payload from ever overwriting Admin/server employee fields; pull unredacted Admin store first
    try {
      localStorage.removeItem(VERSION_KEY);
      localStorage.removeItem(UPDATED_AT_KEY);
    } catch {}
    setPendingCloudPush(false);
    lastPushError = {
      status: 409,
      message: "Refreshing unredacted Admin data from cloud before saving.",
    };
    await pullStoreFromCloud(true, true);
    return false;
  }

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

    const compacted = compactOldMediaForWire(storeData);
    // Include tombstones in orders payload so backend explicitly purges them
    const cleanOrders = (compacted.orders || []).filter(
      (o: any) => o && o.id && !allDeletedOrders.includes(o.id) && !o.isDeleted
    );
    const tombstoneOrders = allDeletedOrders.map((id) => ({ id, isDeleted: true }));
    const outgoingData = {
      ...compacted,
      orders: [...cleanOrders, ...tombstoneOrders],
      deletedOrderIds: allDeletedOrders,
    };

    const requestBody = JSON.stringify({
      data: outgoingData,
      client_version: currentVersion,
      client_id: typeof navigator !== "undefined" ? navigator.userAgent.substring(0, 50) : "client",
      deleted_task_ids: options?.deletedTaskIds,
      deleted_order_ids: allDeletedOrders,
    });

    let response: Response;
    try {
      response = await fetch(`${baseUrl}/sync/store?_t=${Date.now()}`, {
        method: "POST",
        headers: getSyncHeaders({ "Content-Type": "application/json" }),
        body: requestBody,
        signal: controller.signal,
      });
      if ((response.status === 413 || response.status >= 500) && baseUrl !== DIRECT_RENDER_URL) {
        response = await fetch(`${DIRECT_RENDER_URL}/sync/store?_t=${Date.now()}`, {
          method: "POST",
          headers: getSyncHeaders({ "Content-Type": "application/json" }),
          body: requestBody,
          signal: controller.signal,
        });
      }
    } catch (primaryErr) {
      if (baseUrl !== DIRECT_RENDER_URL) {
        // Fallback to direct Render URL if Vercel proxy rewrite encounters network glitch
        response = await fetch(`${DIRECT_RENDER_URL}/sync/store?_t=${Date.now()}`, {
          method: "POST",
          headers: getSyncHeaders({ "Content-Type": "application/json" }),
          body: requestBody,
          signal: controller.signal,
        });
      } else {
        throw primaryErr;
      }
    }
    clearTimeout(timeout);

    if (response.status === 401 && typeof window !== "undefined") {
      lastPushError = { status: 401, message: "Session expired. Please sign in again." };
      lastPushSucceeded = false;
      setSyncToken(null);
      window.dispatchEvent(new Event("wcrm_sync_health"));
      window.dispatchEvent(new Event("wcrm_auth_expired"));
      return false;
    }

    if (response.ok) {
      isCloudOnline = true;
      lastPushSucceeded = true;
      lastPushError = null;
      setPendingCloudPush(false);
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
      if (!queuedPush && result.data && typeof result.data === "object") {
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
        invalidateCRMStoreCache();
        window.dispatchEvent(new Event("wcrm_store_updated"));
      }
      return true;
    }

    // Parse backend validation / error details honestly
    const errBody = await response.json().catch(() => ({}));
    const errDetail =
      typeof errBody?.detail === "string"
        ? errBody.detail
        : errBody?.detail?.message || `Sync rejected (HTTP ${response.status})`;
    const errCode = typeof errBody?.detail === "object" ? errBody?.detail?.code : undefined;
    lastPushError = { status: response.status, message: errDetail };
    isCloudOnline = response.status < 500;

    if (response.status === 409 && (errCode === "STALE_REDACTED_CACHE" || errCode === "RESET_EPOCH_STALE")) {
      try {
        localStorage.removeItem(VERSION_KEY);
        localStorage.removeItem(UPDATED_AT_KEY);
        if (errCode === "RESET_EPOCH_STALE") {
          localStorage.removeItem(STORAGE_KEY);
          localStorage.removeItem("wcrm_deleted_order_ids");
        }
      } catch {}
      setPendingCloudPush(false);
      await pullStoreFromCloud(true, true);
      return false;
    }

    // Auto-recover if a pre-fix shift (no verifiedViaQR & no GPS coords) blocked an unrelated Task/Leave/Order push
    if (
      !retriedLegacyShiftCleanup &&
      response.status === 400 &&
      errDetail.includes("Check-in") &&
      storeData.activeShifts &&
      Object.keys(storeData.activeShifts).length > 0
    ) {
      const cleanedShifts: Record<string, any> = {};
      let strippedLegacyShift = false;
      for (const [k, sh] of Object.entries(storeData.activeShifts)) {
        const hasQr = Boolean((sh as any)?.verifiedViaQR);
        const hasGps = (sh as any)?.latitude != null && (sh as any)?.longitude != null;
        if (!hasQr && !hasGps) {
          strippedLegacyShift = true;
        } else {
          cleanedShifts[k] = sh;
        }
      }
      if (strippedLegacyShift) {
        const recoveredStore = { ...storeData, activeShifts: cleanedShifts };
        return executePushStoreToCloud(recoveredStore, options, true);
      }
    }
  } catch (err) {
    console.debug("[SyncEngine] Push to cloud error:", err);
    lastPushError = { message: "Network offline or cloud unreachable." };
    isCloudOnline = false;
  }
  lastPushSucceeded = false;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("wcrm_sync_health"));
  }
  return false;
};

/**
 * Pushes local CRM store updates to the cloud backend (single-flight serialized queue)
 */
export const pushStoreToCloud = async (
  storeData: CRMStoreData,
  options?: { deletedTaskIds?: string[]; deletedOrderIds?: string[] }
): Promise<boolean> => {
  if (typeof window === "undefined") return false;
  if (activePushPromise) {
    return new Promise<boolean>((resolve) => {
      if (!queuedPush) {
        queuedPush = { storeData, options, resolvers: [resolve] };
      } else {
        queuedPush.storeData = storeData;
        if (options) queuedPush.options = options;
        queuedPush.resolvers.push(resolve);
      }
    });
  }

  const runLoop = async (): Promise<boolean> => {
    const firstResult = await executePushStoreToCloud(storeData, options);
    while (queuedPush) {
      const next = queuedPush;
      queuedPush = null;
      const latestRaw = localStorage.getItem(STORAGE_KEY);
      let latestData = next.storeData;
      try {
        if (latestRaw) latestData = JSON.parse(latestRaw) as CRMStoreData;
      } catch {}
      const ok = await executePushStoreToCloud(latestData, next.options);
      next.resolvers.forEach((r) => r(ok));
    }
    return firstResult;
  };

  activePushPromise = runLoop().finally(() => {
    activePushPromise = null;
  });
  return activePushPromise;
};

/**
 * Pulls the latest CRM store state from the cloud backend
 */
let activePullPromise: Promise<CRMStoreData | null> | null = null;

export const pullStoreFromCloud = async (force: boolean = false, bypassThrottle: boolean = false): Promise<CRMStoreData | null> => {
  if (typeof window === "undefined") return null;
  const currentToken = getSyncToken() || "";
  if (!currentToken) return null;
  const effectiveForce =
    force &&
    !bypassThrottle &&
    hasCompletedCloudPull &&
    lastFullPullAt > 0 &&
    lastFullPullToken === currentToken &&
    Date.now() - lastFullPullAt < 10000
      ? false
      : force;

  if (!effectiveForce && activePullPromise) {
    return activePullPromise;
  }

  activePullPromise = (async () => {
    isSyncing = true;
    try {
      const baseUrl = getApiBaseUrl();
      const localVersion = getLocalStoreVersion();
      const localUpdatedAt = localStorage.getItem(UPDATED_AT_KEY) || "";

      if (!effectiveForce) {
        // Fast version check
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 15000);

          let verRes = await fetch(`${baseUrl}/sync/version?_t=${Date.now()}`, {
            cache: "no-store",
            headers: getSyncHeaders(),
            signal: controller.signal,
          });
          if (verRes.status >= 502 && baseUrl !== DIRECT_RENDER_URL) {
            verRes = await fetch(`${DIRECT_RENDER_URL}/sync/version?_t=${Date.now()}`, {
              cache: "no-store",
              headers: getSyncHeaders(),
              signal: controller.signal,
            });
          }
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
            // If server resetEpoch advanced, wipe stale local store immediately & force full download
            const serverResetEpoch = Number(verData.resetEpoch || 0);
            const localResetEpoch = getLocalResetEpoch();
            const resetEpochAdvanced = serverResetEpoch > 0 && serverResetEpoch > localResetEpoch;
            if (resetEpochAdvanced) {
              try {
                localStorage.removeItem(STORAGE_KEY);
                localStorage.removeItem("wcrm_deleted_order_ids");
                localStorage.removeItem(VERSION_KEY);
                localStorage.removeItem(UPDATED_AT_KEY);
              } catch {}
              setPendingCloudPush(false);
              invalidateCRMStoreCache();
            } else {
              if (hasPendingCloudPush() && !activePushPromise) {
                try {
                  const rawLocal = localStorage.getItem(STORAGE_KEY);
                  if (rawLocal) {
                    void pushStoreToCloud(JSON.parse(rawLocal) as CRMStoreData);
                  }
                } catch {}
              } else if (!hasPendingCloudPush() && !lastPushSucceeded) {
                lastPushSucceeded = true;
                window.dispatchEvent(new Event("wcrm_sync_health"));
              }
              // If server version AND updated_at matches local, skip downloading full store
              if (verData.version === localVersion && verData.updated_at === localUpdatedAt) {
                isSyncing = false;
                return null;
              }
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
      lastFullPullAt = Date.now();
      lastFullPullToken = getSyncToken() || "";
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
        const prevStoreRaw = prevRaw ? JSON.parse(prevRaw) : null;
        const serverResetEpoch = Number(payload.data.resetEpoch || 0);
        const localResetEpoch = Number(prevStoreRaw?.resetEpoch || 0);
        const isFreshServerReset = serverResetEpoch > 0 && serverResetEpoch > localResetEpoch;
        if (isFreshServerReset) {
          try {
            localStorage.removeItem("wcrm_deleted_order_ids");
          } catch {}
          setPendingCloudPush(false);
          invalidateCRMStoreCache();
        }
        const prevStore = isFreshServerReset ? null : prevStoreRaw;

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

        const mergeCollectionPreferringNewer = <T extends { id?: string; _updatedTimestamp?: number }>(
          serverList: T[] | undefined,
          localList: T[] | undefined,
          skipIds?: Set<string>
        ): { items: T[]; hasLocalUpdates: boolean } => {
          const sList = Array.isArray(serverList) ? serverList : [];
          const lList = Array.isArray(localList) ? localList : [];
          if (lList.length === 0) return { items: sList, hasLocalUpdates: false };

          const localById = new Map<string, T>();
          for (const item of lList) {
            if (item && item.id && !(skipIds && skipIds.has(item.id))) {
              localById.set(item.id, item);
            }
          }

          let hasLocalUpdates = false;
          const serverIds = new Set<string>();
          const merged = sList.map((sItem) => {
            if (!sItem || !sItem.id) return sItem;
            serverIds.add(sItem.id);
            const lItem = localById.get(sItem.id);
            if (!lItem) return sItem;
            const lTs = typeof lItem._updatedTimestamp === "number" ? lItem._updatedTimestamp : 0;
            const sTs = typeof sItem._updatedTimestamp === "number" ? sItem._updatedTimestamp : 0;
            if (lTs > 0 && lTs > sTs) {
              hasLocalUpdates = true;
              return lItem;
            }
            return sItem;
          });

          const missingOnServer = lList.filter(
            (lItem) =>
              lItem &&
              lItem.id &&
              !serverIds.has(lItem.id) &&
              !(skipIds && skipIds.has(lItem.id)) &&
              !(lItem as { isDeleted?: boolean }).isDeleted
          );
          if (missingOnServer.length > 0) {
            hasLocalUpdates = true;
          }
          return {
            items: missingOnServer.length > 0 ? [...missingOnServer, ...merged] : merged,
            hasLocalUpdates,
          };
        };

        // 2. Preserve ALL local valid/newer orders that are not tombstoned
        const ordMerge = mergeCollectionPreferringNewer(payload.data.orders, prevStore?.orders, localDeletedOrdersSet);
        payload.data.orders = ordMerge.items;
        const hasLocalOrdersToSync = ordMerge.hasLocalUpdates;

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

        // 4. Preserve active shifts belonging strictly to today's calendar day (or active overnight <24h)
        let hasLocalShiftToSync = false;
        const mergedShifts: Record<string, any> = {};

        // Start with server shifts valid for today
        for (const [k, s] of Object.entries(payload.data.activeShifts || {})) {
          if (!s || typeof s !== "object") continue;
          if (isShiftForToday(s)) {
            mergedShifts[k] = s;
          }
        }

        // Overlay local shifts: local shift always wins if newer or missing on server
        if (prevStore && prevStore.activeShifts && typeof prevStore.activeShifts === "object") {
          for (const [k, l] of Object.entries(prevStore.activeShifts)) {
            if (!l || typeof l !== "object") continue;
            const lObj = l as any;
            if (isShiftForToday(lObj)) {
              const lTs = Number(lObj.checkInTimestamp || 0);
              const currentServerShift = mergedShifts[k];
              const sTs = Number(currentServerShift?.checkInTimestamp || 0);
              const sState = String(currentServerShift?.shiftState || "");
              const lState = String(lObj.shiftState || "");
              const lOutTs = Number(lObj.checkOutTimestamp || 0);
              const sOutTs = Number(currentServerShift?.checkOutTimestamp || 0);
              const lReopen = Number(lObj.reopenedTimestamp || 0);
              const sReopen = Number(currentServerShift?.reopenedTimestamp || 0);
              const serverIsFreshReopen = sReopen > lReopen && sReopen > lOutTs;
              const localIsFreshReopen = lReopen > sReopen && lReopen > sOutTs;
              const shouldKeepLocal =
                !serverIsFreshReopen &&
                (!currentServerShift ||
                  lTs > sTs ||
                  localIsFreshReopen ||
                  (lTs === sTs && lOutTs > sOutTs) ||
                  (lTs === sTs && (lState === "COMPLETED" || sState !== "COMPLETED")));
              if (shouldKeepLocal) {
                mergedShifts[k] = l;
                if (
                  !currentServerShift ||
                  lTs > sTs ||
                  localIsFreshReopen ||
                  (lTs === sTs && lState === "COMPLETED" && sState !== "COMPLETED")
                ) {
                  hasLocalShiftToSync = true;
                }
              }
            }
          }
        }
        payload.data.activeShifts = mergedShifts;

        // 5. Preserve tasks (new + newer edits) & sync to cloud
        const taskMerge = mergeCollectionPreferringNewer(payload.data.tasks, prevStore?.tasks);
        payload.data.tasks = taskMerge.items;
        const hasLocalTasksToSync = taskMerge.hasLocalUpdates;

        // 6. Preserve leaves (new + newer edits) & sync to cloud
        const leaveMerge = mergeCollectionPreferringNewer(payload.data.leaves, prevStore?.leaves);
        payload.data.leaves = leaveMerge.items;
        const hasLocalLeavesToSync = leaveMerge.hasLocalUpdates;

        // 7. Preserve complaints (new + newer replies) & sync to cloud
        const compMerge = mergeCollectionPreferringNewer(payload.data.complaints, prevStore?.complaints);
        payload.data.complaints = compMerge.items;
        const hasLocalComplaintsToSync = compMerge.hasLocalUpdates;

        // 8. Preserve corrections (new + newer edits) & sync to cloud
        const corrMerge = mergeCollectionPreferringNewer(payload.data.corrections, prevStore?.corrections);
        payload.data.corrections = corrMerge.items;
        const hasLocalCorrectionsToSync = corrMerge.hasLocalUpdates;

        // 9. Preserve advances (new + newer edits) & sync to cloud
        const advMerge = mergeCollectionPreferringNewer(payload.data.advances, prevStore?.advances);
        payload.data.advances = advMerge.items;
        const hasLocalAdvancesToSync = advMerge.hasLocalUpdates;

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
            void pushStoreToCloud(fullStore, { deletedOrderIds: Array.from(localDeletedOrdersSet) });
          }, 300);
        } else if (!activePushPromise && hasPendingCloudPush()) {
          setPendingCloudPush(false);
          lastPushSucceeded = true;
          lastPushError = null;
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event("wcrm_sync_health"));
          }
        }

        // Server-authoritative device lock & on-demand location ping state
        payload.data.activeSessions = payload.data.activeSessions || {};
        payload.data.locationRequests = payload.data.locationRequests || {};
        payload.data.locationResponses = payload.data.locationResponses || {};

        // Save safely merged store to local storage
        const curAuth = getStoredAuthUser();
        const curAuthRole = String(curAuth?.role || "").trim().toUpperCase();
        const curAuthCode = String(curAuth?.employee_id || curAuth?.id || "").trim().toUpperCase();
        if (curAuthRole === "ADMIN" && payload.data._redactedForActor) {
          // Refuse to persist employee-redacted data under an Admin session
          isSyncing = false;
          return null;
        }
        try {
          if (curAuthRole) localStorage.setItem(ACTOR_ROLE_KEY, curAuthRole);
          if (curAuthCode) localStorage.setItem(ACTOR_CODE_KEY, curAuthCode);
        } catch {}
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload.data));
        invalidateCRMStoreCache();

        // Detect updates across Orders, Tasks, Shifts, Leaves, Advances, Corrections & Complaints
        if (prevStore) {
          const currentOrders = payload.data.orders || [];
          const prevOrders = prevStore.orders || [];
          const currentTasks = payload.data.tasks || [];
          const prevTasks = prevStore.tasks || [];

          const alertsToFire: Array<{ title: string; body: string; url: string; tag?: string }> = [];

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
              alertsToFire.push({
                title: `📋 Task Review Needed: ${newSubmittedTask.title || "Task"}`,
                body: `Submitted by ${newSubmittedTask.assignee || "Staff"} with proof.`,
                url: "/admin/tasks/review",
                tag: `wcrm-admin-task-${newSubmittedTask.id}`,
              });
            }
            if (newPendingLeave) {
              alertsToFire.push({
                title: `🗓️ Leave Application: ${newPendingLeave.employeeName || "Staff"}`,
                body: `${newPendingLeave.leaveType || "Leave"} (${newPendingLeave.days || 1}d) pending review.`,
                url: "/admin/leaves",
                tag: `wcrm-admin-leave-${newPendingLeave.id}`,
              });
            }
            if (newPendingAdv) {
              alertsToFire.push({
                title: `💰 Advance Request: ${newPendingAdv.employee || "Staff"}`,
                body: `Requested ₹${newPendingAdv.amount || 0} advance.`,
                url: "/admin/ledger/advances",
                tag: `wcrm-admin-adv-${newPendingAdv.id}`,
              });
            }
            if (newPendingCorr) {
              alertsToFire.push({
                title: `🕒 Correction Request: ${newPendingCorr.employee || "Staff"}`,
                body: `Submitted for ${newPendingCorr.date || "shift"}.`,
                url: "/admin/attendance/corrections",
                tag: `wcrm-admin-corr-${newPendingCorr.id}`,
              });
            }
            if (newComplaintActivity) {
              alertsToFire.push({
                title: `⚠️ Grievance Update: ${newComplaintActivity.subject || "Issue"}`,
                body: `Activity from ${newComplaintActivity.raisedBy || "Staff"}.`,
                url: "/admin/complaints",
                tag: `wcrm-admin-comp-${newComplaintActivity.id}`,
              });
            }
            if (newOrderUpdate) {
              alertsToFire.push({
                title: `📦 Order ${newOrderUpdate.orderCode || "ORD"}: ${newOrderUpdate.status}`,
                body: `Updated by ${newOrderUpdate.claimedBy || newOrderUpdate.driverName || "Staff"}.`,
                url: "/admin/orders",
                tag: `wcrm-admin-order-${newOrderUpdate.id}`,
              });
            }
            if (changedShiftKey) {
              const sh = curShiftsObj[changedShiftKey];
              const label =
                sh.shiftState === "COMPLETED"
                  ? "🏁 Check-Out"
                  : sh.shiftState === "ON_BREAK"
                  ? "☕ Break Started"
                  : "🟢 Shift Active";
              alertsToFire.push({
                title: `${label}: ${sh.employeeName || changedShiftKey}`,
                body: `Status updated (${sh.checkOutTime || sh.checkInTime || "now"}).`,
                url: "/admin/attendance",
                tag: `wcrm-admin-shift-${changedShiftKey}`,
              });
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
              alertsToFire.push({
                title: `📦 New Order in Pool: ${top.orderCode || "ORD"}`,
                body: `🚨 ${top.customerName || "Customer"} (${top.itemsCount || 1} items) ready in shop pool. Tap to claim!`,
                url: "/app/orders",
                tag: "wcrm-order-unclaimed-5m",
              });
            } else if (newOrders.length > 0) {
              alertsToFire.push({
                title: "📦 New Order in Store!",
                body: `🚨 ${newOrders.length} new dispatch order(s) available. Tap to view.`,
                url: "/app/orders",
                tag: "wcrm-order-new",
              });
            }
            if (myNewlyAssignedTask) {
              alertsToFire.push({
                title: "📋 New Task Assigned to You!",
                body: `⏰ ${myNewlyAssignedTask.title || "Task"} has been assigned to you. Tap to review.`,
                url: "/app/tasks",
                tag: "wcrm-task-ungrabbed-5m",
              });
            }
            if (myRevisionTask) {
              alertsToFire.push({
                title: `🔄 Task Revision Requested: ${myRevisionTask.title || "Task"}`,
                body: "Management asked for updates on your submitted proof. Tap to inspect.",
                url: "/app/tasks",
                tag: "wcrm-task-ungrabbed-5m",
              });
            }
            if (myLeaveDecision) {
              alertsToFire.push({
                title: `🗓️ Leave ${myLeaveDecision.status}`,
                body: `Your ${myLeaveDecision.leaveType || "leave"} request was ${String(myLeaveDecision.status).toLowerCase()}.`,
                url: "/app/leaves",
                tag: `wcrm-leave-${myLeaveDecision.id}`,
              });
            }
            if (myAdvDecision) {
              alertsToFire.push({
                title: `💰 Advance ${myAdvDecision.status}`,
                body: `Your ₹${myAdvDecision.amount || 0} advance request is ${myAdvDecision.status}.`,
                url: "/app/payroll",
                tag: `wcrm-adv-${myAdvDecision.id}`,
              });
            }
            if (myCorrDecision) {
              alertsToFire.push({
                title: `🕒 Time Correction ${myCorrDecision.status}`,
                body: `Your request for ${myCorrDecision.date || "shift"} was ${String(myCorrDecision.status).toLowerCase()}.`,
                url: "/app/attendance",
                tag: `wcrm-corr-${myCorrDecision.id}`,
              });
            }
            if (myCompUpdate) {
              alertsToFire.push({
                title: `💬 Grievance Update: ${myCompUpdate.subject || "Ticket"}`,
                body: `Management replied or updated status to ${myCompUpdate.status}.`,
                url: "/app/complaints",
                tag: `wcrm-comp-${myCompUpdate.id}`,
              });
            }
          }

          if (alertsToFire.length > 0) {
            playNotificationTune();
            alertsToFire.forEach((a) => {
              void sendSystemPhoneNotification(a.title, a.body, a.url, a.tag, true);
            });
            const primary = alertsToFire[0];
            try {
              window.dispatchEvent(
                new CustomEvent("wcrm_live_toast", {
                  detail: {
                    title: primary.title,
                    body:
                      alertsToFire.length > 1
                        ? `${primary.body} (+${alertsToFire.length - 1} more alert)`
                        : primary.body,
                    url: primary.url,
                  },
                })
              );
            } catch {}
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
  if (typeof window === "undefined") return false;
  if (!getSyncToken()) {
    lastPushError = {
      status: 401,
      message: "Sync session missing or expired — please log out and sign in once.",
    };
    lastPushSucceeded = false;
    window.dispatchEvent(new Event("wcrm_sync_health"));
    return false;
  }
  if (hasPendingCloudPush()) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        await pushStoreToCloud(JSON.parse(raw) as CRMStoreData);
      }
    } catch {}
  }
  const data = await pullStoreFromCloud(true, true);
  const ok = (data !== null || isCloudOnline) && !hasPendingCloudPush() && lastPushSucceeded;
  window.dispatchEvent(new Event("wcrm_sync_health"));
  return ok;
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
  accountInactive?: boolean;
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
    const baseUrl = getApiBaseUrl();
    const reqInit: RequestInit = {
      method: "POST",
      headers: { "Content-Type": "application/json", ...NO_CACHE_HEADERS },
      body: JSON.stringify(payload),
    };
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/sync/login`, reqInit);
      if (res.status >= 502 && baseUrl !== DIRECT_RENDER_URL) {
        res = await fetch(`${DIRECT_RENDER_URL}/sync/login`, reqInit);
      }
    } catch (err) {
      if (baseUrl !== DIRECT_RENDER_URL) {
        res = await fetch(`${DIRECT_RENDER_URL}/sync/login`, reqInit);
      } else {
        throw err;
      }
    }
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
    if (res.status === 403) {
      const detail = body?.detail && typeof body.detail === "object" ? body.detail : {};
      return {
        ok: false,
        accountInactive: detail.code === "ACCOUNT_INACTIVE",
        message: detail.message || (typeof body?.detail === "string" ? body.detail : "Account is inactive."),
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

export interface EmployeePushStatusEntry {
  count: number;
  lastSubscribedAt?: string;
}

export interface AdminPushStatusResponse {
  subscribersByCode: Record<string, EmployeePushStatusEntry>;
  totalSubscribers: number;
}

export const fetchAdminPushStatus = async (): Promise<AdminPushStatusResponse | null> => {
  if (typeof window === "undefined") return null;
  if (!getSyncToken()) return null;
  const headers = getSyncHeaders();
  for (const base of [getApiBaseUrl(), DIRECT_RENDER_URL]) {
    try {
      const res = await fetch(`${base}/sync/push-status?_t=${Date.now()}`, {
        headers,
        cache: "no-store",
      });
      if (res.ok) {
        return (await res.json()) as AdminPushStatusResponse;
      }
      if (res.status === 401 || res.status === 403) return null;
    } catch {
      // retry direct Render URL
    }
  }
  return null;
};
