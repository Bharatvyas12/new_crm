// Mobile & System Notifications with Crystal Clear Audio Tune
// Supports Service Worker Push Notifications, HTML5 Notification API & Web Audio Synthesizer

let sharedAudioCtx: AudioContext | null = null;
let isAudioUnlocked = false;

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };
const DIRECT_RENDER_URL = "https://new-crm-c339.onrender.com/api/v1";

/**
 * Unlocks AudioContext on user gesture (required by iOS Safari and Android Chrome)
 */
export const unlockAudio = () => {
  if (typeof window === "undefined") return;
  if (isAudioUnlocked && sharedAudioCtx?.state === "running") return;
  try {
    const AudioContextClass = window.AudioContext || (window as AudioWindow).webkitAudioContext;
    if (!AudioContextClass) return;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioContextClass();
    if (sharedAudioCtx.state === "running") {
      isAudioUnlocked = true;
      return;
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx
        .resume()
        .then(() => {
          if (sharedAudioCtx?.state === "running") {
            isAudioUnlocked = true;
            console.log("[Audio] AudioContext unlocked successfully");
          }
        })
        .catch((err) => {
          console.debug("[Audio] Resume retry needed on next gesture:", err);
        });
    }
  } catch (e) {
    console.warn("[Audio] Unlock error:", e);
  }
};

// Auto-bind user gesture listeners until AudioContext genuinely enters "running" state
if (typeof window !== "undefined") {
  const unlockEvents = ["touchstart", "touchend", "mousedown", "click", "keydown"];
  const handleInteraction = () => {
    unlockAudio();
    if (isAudioUnlocked && sharedAudioCtx?.state === "running") {
      unlockEvents.forEach((ev) => window.removeEventListener(ev, handleInteraction));
    }
  };
  unlockEvents.forEach((ev) => window.addEventListener(ev, handleInteraction, { passive: true }));
}

/**
 * Plays a loud, crisp 3-tone notification tune (E5 -> G5 -> C6 chime)
 */
export const playNotificationTune = () => {
  if (typeof window === "undefined") return;
  try {
    const AudioContextClass = window.AudioContext || (window as AudioWindow).webkitAudioContext;
    if (!AudioContextClass) return;

    if (!sharedAudioCtx) sharedAudioCtx = new AudioContextClass();
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume();
    }

    const ctx = sharedAudioCtx;
    const now = ctx.currentTime;

    // Tone 1: E5 (659.25 Hz)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(659.25, now);
    gain1.gain.setValueAtTime(0.25, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.12);

    // Tone 2: G5 (783.99 Hz)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(783.99, now + 0.1);
    gain2.gain.setValueAtTime(0.3, now + 0.1);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.1);
    osc2.stop(now + 0.22);

    // Tone 3: High C6 (1046.50 Hz) - Bright ringing sustain
    const osc3 = ctx.createOscillator();
    const gain3 = ctx.createGain();
    osc3.type = "sine";
    osc3.frequency.setValueAtTime(1046.5, now + 0.2);
    gain3.gain.setValueAtTime(0.35, now + 0.2);
    gain3.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);
    osc3.connect(gain3);
    gain3.connect(ctx.destination);
    osc3.start(now + 0.2);
    osc3.stop(now + 0.55);
  } catch (err) {
    console.debug("[PhoneNotification] Audio play failed:", err);
  }
};

// VAPID Public Key generated for Workforce CRM Web Push
export const VAPID_PUBLIC_KEY =
  "BIYt7ALGeT9f89rRzL6tAldELMO9kt7P-D3ZDAE8Af23y1fq5MX_pl-owRktAeaAhTe4IX0uqcaSw0mIfZJDRQQ";

/**
 * Converts URL-safe base64 string to Uint8Array for PushManager
 */
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function fetchActiveVapidPublicKey(apiBaseUrl: string): Promise<string> {
  for (const base of [apiBaseUrl, DIRECT_RENDER_URL]) {
    try {
      const res = await fetch(`${base}/sync/vapid-public-key`, { cache: "no-store" });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        if (typeof body?.publicKey === "string" && body.publicKey.trim()) {
          return body.publicKey.trim();
        }
      }
    } catch {
      // try next base URL
    }
  }
  return VAPID_PUBLIC_KEY;
}

async function postSubscriptionToBackend(
  apiBaseUrl: string,
  token: string,
  subJSON: PushSubscriptionJSON,
  employeeCode: string,
  forceRefresh: boolean = false
): Promise<{ ok: boolean; resubscribeRequired?: boolean }> {
  const bodyStr = JSON.stringify({
    subscription: subJSON,
    employeeCode,
    userAgent: navigator.userAgent,
    forceRefresh,
  });
  const headers = {
    "Content-Type": "application/json",
    "X-Sync-Token": token,
  };
  for (const base of [apiBaseUrl, DIRECT_RENDER_URL]) {
    try {
      const res = await fetch(`${base}/sync/push-subscribe`, {
        method: "POST",
        headers,
        body: bodyStr,
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        return { ok: true, resubscribeRequired: Boolean(data?.resubscribeRequired) };
      }
      if (res.status < 500) return { ok: false };
    } catch {
      // retry next URL
    }
  }
  return { ok: false };
}

/**
 * Subscribes the device to background OS push notifications via W3C Push Service
 */
export const subscribeToWebPush = async (userCode?: string): Promise<boolean> => {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return false;
  }

  try {
    const { API_BASE_URL } = await import("@/lib/api");
    const { getSyncToken } = await import("@/lib/syncEngine");
    const token = getSyncToken();
    if (!token) {
      return false;
    }

    // 1. Ensure service worker is registered
    await navigator.serviceWorker.register("/sw.js").catch((err) => {
      console.warn("[WebPush] sw.js registration note:", err);
    });

    const reg = await navigator.serviceWorker.ready;
    if (!reg.pushManager) return false;

    // 2. Compare existing subscription key against backend VAPID key; re-subscribe if drifted
    const activeVapidKey = await fetchActiveVapidPublicKey(API_BASE_URL);
    const expectedKeyBytes = urlBase64ToUint8Array(activeVapidKey);

    let subscription = await reg.pushManager.getSubscription();
    if (subscription?.options?.applicationServerKey) {
      const existingBytes = new Uint8Array(subscription.options.applicationServerKey);
      if (!arraysEqual(existingBytes, expectedKeyBytes)) {
        await subscription.unsubscribe().catch(() => {});
        subscription = null;
      }
    }
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKeyBytes as unknown as BufferSource,
      });
    }

    if (subscription) {
      const subJSON = subscription.toJSON();
      let resolvedCode = (userCode || "").trim();
      if (!resolvedCode) {
        try {
          const rawUser = localStorage.getItem("wcrm_user");
          if (rawUser) {
            const parsed = JSON.parse(rawUser);
            resolvedCode =
              parsed?.role === "ADMIN"
                ? "ADMIN"
                : parsed?.employee_id || parsed?.id || "";
          }
        } catch {}
      }
      const code = (resolvedCode || "ALL").trim().toUpperCase();

      // 3. Send subscription to backend (with DIRECT_RENDER_URL fallback & single auto-heal pass)
      const firstAttempt = await postSubscriptionToBackend(API_BASE_URL, token, subJSON, code, false);
      if (firstAttempt.ok && !firstAttempt.resubscribeRequired) {
        return true;
      }

      if (firstAttempt.resubscribeRequired) {
        const oldEndpoint = subJSON.endpoint || "";
        await subscription.unsubscribe().catch(() => {});
        const freshSubscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKeyBytes as unknown as BufferSource,
        });
        if (!freshSubscription) return false;
        const freshJSON = freshSubscription.toJSON();
        const sameEndpointReturned = Boolean(freshJSON.endpoint && freshJSON.endpoint === oldEndpoint);
        const retryAttempt = await postSubscriptionToBackend(
          API_BASE_URL,
          token,
          freshJSON,
          code,
          sameEndpointReturned
        );
        return Boolean(retryAttempt.ok && !retryAttempt.resubscribeRequired);
      }

      return false;
    }
    return false;
  } catch (err) {
    console.debug("[WebPush] Subscription setup note:", err);
    return false;
  }
};

/**
 * Triggers an immediate backend Web Push to test sound and vibration on phone
 */
export const triggerTestPhonePush = async (
  scope?: "ADMIN" | "ALL"
): Promise<{ success: boolean; registered: number; sent?: number; message: string }> => {
  try {
    const { API_BASE_URL } = await import("@/lib/api");
    const { getSyncToken } = await import("@/lib/syncEngine");
    const token = getSyncToken();
    if (!token) {
      return {
        success: false,
        registered: 0,
        message: "Please sign in again to test server Web Push alerts.",
      };
    }

    let lastError = "Backend error triggering push.";
    for (const base of [API_BASE_URL, DIRECT_RENDER_URL]) {
      try {
        const res = await fetch(`${base}/sync/test-push`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Sync-Token": token,
          },
          body: JSON.stringify(scope ? { scope } : {}),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          const regCount = data.registered_subscribers || 0;
          const sentCount = typeof data.sent_count === "number" ? data.sent_count : regCount;
          return {
            success: true,
            registered: regCount,
            sent: sentCount,
            message: `Alert sent to ${sentCount}/${regCount} subscribed phone(s)!`,
          };
        }
        lastError =
          typeof data?.detail === "string"
            ? data.detail
            : `Push test failed (HTTP ${res.status}).`;
        if (res.status < 500) {
          return { success: false, registered: 0, message: lastError };
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.message) {
          lastError = err.message;
        }
      }
    }
    return { success: false, registered: 0, message: lastError };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Network error";
    console.error("[WebPush] Test push error:", e);
    return { success: false, registered: 0, message: msg };
  }
};

/**
 * Ensures device is subscribed to Web Push if permission is granted
 */
export const ensureWebPushSubscribed = async (userCode?: string) => {
  if (typeof window === "undefined" || !("Notification" in window)) return;
  if (Notification.permission === "granted") {
    try {
      await subscribeToWebPush(userCode);
    } catch {}
  }
};

/**
 * Requests notification permission from phone operating system
 */
export const requestPhoneNotificationPermission = async (userCode?: string): Promise<boolean> => {
  if (typeof window === "undefined" || !("Notification" in window)) return false;
  try {
    unlockAudio();
    const perm = await Notification.requestPermission();
    localStorage.setItem("wcrm_notification_permission", perm);
    if (perm === "granted") {
      // Play confirmation tune
      playNotificationTune();
      sendSystemPhoneNotification(
        "🔔 Notifications Active!",
        "You will now receive sound alerts for new tasks & orders even when app is closed.",
        "/app"
      );

      // Register background Web Push subscription
      await subscribeToWebPush(userCode);
      return true;
    }
    return false;
  } catch (err) {
    console.warn("[PhoneNotification] Permission request failed:", err);
    return false;
  }
};

/**
 * Checks if notification permission is currently granted
 */
export const isNotificationPermissionGranted = (): boolean => {
  if (typeof window === "undefined" || !("Notification" in window)) return false;
  return Notification.permission === "granted";
};

/**
 * Sends OS-level system notification to phone screen / notification bar with tune & vibration
 */
export const sendSystemPhoneNotification = async (
  title: string,
  body: string,
  url: string = "/app",
  tag?: string,
  skipAudio: boolean = false
) => {
  // 1. Play sound tune unless caller already played chime in a batch
  if (!skipAudio) {
    playNotificationTune();
  }

  // 2. Hardware vibration (if phone hardware supports vibration)
  if (typeof navigator !== "undefined" && navigator.vibrate) {
    try {
      navigator.vibrate([200, 100, 200, 100, 300]);
    } catch {}
  }

  const resolvedTag = tag || "crm-alert-" + Date.now();

  // 3. Operating System Notification via Service Worker (shows in notification shade even when app in background)
  if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.ready;
        if (reg && reg.showNotification) {
          await reg.showNotification(title, {
            body,
            icon: "/icon-192.png",
            badge: "/icon-192.png",
            data: { url },
            vibrate: [200, 100, 200, 100, 300],
            tag: resolvedTag,
            renotify: true,
          } as NotificationOptions & { vibrate?: number[]; renotify?: boolean });
          return;
        }
      }

      // Fallback to desktop / browser Notification constructor
      new Notification(title, {
        body,
        icon: "/icon-192.png",
        tag: resolvedTag,
      });
    } catch (e) {
      console.warn("[PhoneNotification] System notification dispatch note:", e);
    }
  }
};

