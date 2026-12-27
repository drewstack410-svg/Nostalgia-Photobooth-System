/**
 * Per-machine booth identity.
 *
 * WHY THIS EXISTS
 * ---------------
 * The kiosk id and PocketBase URL were `VITE_*` env vars. Vite inlines those
 * at BUILD time, which is invisible with one booth and fatal with a fleet:
 *
 *  - every booth installed from the same build reports the same `kiosk_id`,
 *    and since every dashboard collection filters on it, all their sales
 *    collapse into one indistinguishable bucket;
 *  - the only way to give each booth its own identity would be to produce a
 *    separate build per booth — and rebuild all of them for every fix.
 *
 * So identity is read at runtime instead, from userData/booth-config.json
 * (or the KIOSK_ID / POCKETBASE_URL env vars). It is set once per machine and
 * survives app updates, because userData is not touched by a reinstall.
 */
import { ref } from "vue";
import { setKioskId } from "@/lib/dashboardPb";
import { checkPocketBaseConnection, setPocketBaseUrl } from "@/lib/pocketbase";

export type ScreenOrientation = "landscape" | "portrait";

export interface BoothSettings {
  kioskId: string;
  pocketBaseUrl: string;
  screenOrientation: ScreenOrientation;
  firebaseBoothId?: string;
  firebaseBoothToken?: string;
  boothName?: string;
}

const current: BoothSettings = {
  kioskId: "",
  pocketBaseUrl: "",
  screenOrientation: "landscape",
};

/** CSS orientation: portrait when the viewport height is at least its width. */
export function orientationFromViewport(): ScreenOrientation {
  if (typeof window === "undefined") return "landscape";
  return window.matchMedia("(orientation: portrait)").matches
    ? "portrait"
    : "landscape";
}

/**
 * Follows the window. Taller than wide is portrait (newspaper, receipt,
 * enclose). Wider than tall is landscape. Not a saved setting.
 */
export const screenOrientation = ref<ScreenOrientation>(
  orientationFromViewport(),
);

export function isScreenOrientation(value: unknown): value is ScreenOrientation {
  return value === "landscape" || value === "portrait";
}

/** The values in force right now (after applyBoothConfig has run). */
export function getBoothSettings(): BoothSettings {
  return { ...current, screenOrientation: screenOrientation.value };
}

/** Reads this machine's config and applies it. Safe to call outside Electron. */
export async function applyBoothConfig(): Promise<BoothSettings> {
  const api = window.electronAPI;
  try {
    const cfg: Partial<BoothSettings> = api?.getBoothConfig
      ? await api.getBoothConfig()
      : {
          kioskId: localStorage.getItem("nostalgia-kiosk-id") || "",
          boothName: localStorage.getItem("nostalgia-booth-name") || "",
          firebaseBoothId: localStorage.getItem("nostalgia-firebase-booth-id") || "",
        };
    if (cfg?.kioskId?.trim()) {
      current.kioskId = cfg.kioskId.trim();
      setKioskId(current.kioskId);
    }
    if (cfg?.pocketBaseUrl) {
      current.pocketBaseUrl = cfg.pocketBaseUrl;
      setPocketBaseUrl(cfg.pocketBaseUrl);
    }
    if (cfg?.firebaseBoothId) current.firebaseBoothId = cfg.firebaseBoothId;
    if (cfg?.firebaseBoothToken) current.firebaseBoothToken = cfg.firebaseBoothToken;
    if (cfg?.boothName) current.boothName = cfg.boothName;
  } catch (e) {
    console.error("[Booth] Could not read booth config:", e);
  }
  return getBoothSettings();
}

/** Persists a change and applies it immediately. */
export async function saveBoothConfig(
  patch: Partial<BoothSettings>,
): Promise<boolean> {
  const api = window.electronAPI;
  if (patch.kioskId !== undefined && !patch.kioskId.trim()) return false;
  if (!api?.setBoothConfig) {
    if (api || !patch.kioskId) return false;
    localStorage.setItem("nostalgia-kiosk-id", patch.kioskId.trim());
    if (patch.boothName) localStorage.setItem("nostalgia-booth-name", patch.boothName.trim());
  } else {
    const res = await api.setBoothConfig(patch);
    if (!res?.success) {
      console.error("[Booth] Save failed:", res?.error);
      return false;
    }
  }
  if (typeof patch.kioskId === "string" && patch.kioskId.trim()) {
    current.kioskId = patch.kioskId.trim();
    setKioskId(current.kioskId);
  }
  if (typeof patch.pocketBaseUrl === "string" && patch.pocketBaseUrl.trim()) {
    current.pocketBaseUrl = patch.pocketBaseUrl.trim();
    setPocketBaseUrl(current.pocketBaseUrl);
    void checkPocketBaseConnection();
  }
  if (typeof patch.firebaseBoothId === "string") {
    current.firebaseBoothId = patch.firebaseBoothId.trim();
  }
  if (typeof patch.firebaseBoothToken === "string") {
    current.firebaseBoothToken = patch.firebaseBoothToken.trim();
  }
  if (typeof patch.boothName === "string") {
    current.boothName = patch.boothName.trim();
  }
  return true;
}
