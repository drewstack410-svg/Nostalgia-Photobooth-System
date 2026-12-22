/**
 * Desktop booth identity in Firebase, created through the API server.
 * The machine stores the booth id and token locally after first launch.
 */
import { computed, ref } from "vue";
import { API_BASE_URL } from "@/config/api";
import { getBoothSettings, saveBoothConfig } from "@/lib/boothConfig";

const ID_KEY = "nostalgia-firebase-booth-id";
const TOKEN_KEY = "nostalgia-firebase-booth-token";
const NAME_KEY = "nostalgia-booth-name";
const CONFIRMED_NAME = "nostalgia-confirmed-booth-name";
export const boothNameRequired = ref(false);
let registrationName = "";

export function confirmRegistrationName(name: string) {
  registrationName = name.trim();
  writeLocal(CONFIRMED_NAME, registrationName);
  boothNameRequired.value = false;
}

export function needsBoothName(value: string | undefined, kioskId: string) {
  const name = value?.trim();
  if (!name) return true;
  return (name === "Nostalgia Photobooth" || name === kioskId) && readLocal(CONFIRMED_NAME) !== name;
}

export type BoothUploadStatus = {
  status: "idle" | "pending" | "uploading" | "failed" | "done";
  progress: number;
  pendingCount: number;
  uploadingCount: number;
  failedCount: number;
  doneCount: number;
  currentSessionId: string;
  currentShortCode: string;
  message: string;
};

export type BoothGallerySession = {
  code: string;
  sessionId: string;
  title?: string;
  createdAt?: string;
  photoCount?: number;
  videoCount?: number;
  coverUrl?: string;
  printUrl?: string;
  gifUrl?: string;
  photos: string[];
  videos?: string[];
  galleryUrl?: string;
  email?: string;
  eventId?: string;
  eventName?: string;
  boothMode?: string;
};

export type BoothSessionAssignment = {
  code: string;
  sessionId: string;
  eventId: string;
  eventName: string;
  boothMode?: string;
  email?: string;
};

export type BoothGalleryEvent = {
  id: string;
  name: string;
  description?: string;
  date?: string;
  mode?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type BoothCloudState = {
  initialized: boolean;
  initializing: boolean;
  id: string;
  name: string;
  error: string;
  fingerprint: string;
  deviceSynced: boolean;
};

const state = ref<BoothCloudState>({
  initialized: false,
  initializing: false,
  id: "",
  name: "",
  error: "",
  fingerprint: "",
  deviceSynced: false,
});

let token = "";
let initPromise: Promise<BoothCloudState> | null = null;
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let lastStatusJson = "";
let lastFingerprint = "";
let lastKioskId = "";

export const boothCloud = computed(() => state.value);

function readLocal(key: string): string {
  try {
    return String(localStorage.getItem(key) || "").trim();
  } catch {
    return "";
  }
}

function writeLocal(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* ignore quota */
  }
}

async function readStoredIdentity(): Promise<{
  id: string;
  token: string;
  name: string;
}> {
  const api = window.electronAPI;
  if (api?.getBoothConfig) {
    try {
      const cfg = await api.getBoothConfig();
      return {
        id: String(cfg?.firebaseBoothId || "").trim(),
        token: String(cfg?.firebaseBoothToken || "").trim(),
        name: String(cfg?.boothName || "").trim(),
      };
    } catch {
      /* fall through to localStorage */
    }
  }
  return {
    id: readLocal(ID_KEY),
    token: readLocal(TOKEN_KEY),
    name: readLocal(NAME_KEY),
  };
}

async function persistIdentity(id: string, nextToken: string, name: string) {
  if (window.electronAPI?.setBoothConfig) {
    const saved = await saveBoothConfig({
      firebaseBoothId: id,
      firebaseBoothToken: nextToken,
      boothName: name,
    });
    if (!saved) throw new Error("Could not save booth credentials on this machine.");
    return;
  }
  writeLocal(ID_KEY, id);
  writeLocal(TOKEN_KEY, nextToken);
  writeLocal(NAME_KEY, name);
}

function boothHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    "X-Booth-Id": state.value.id,
    "X-Booth-Token": token,
  };
}

class BoothAuthError extends Error {}

async function boothRequest(path: string, options: RequestInit, duringSetup = false) {
  const sentToken = token;
  const url = `${API_BASE_URL}/api/booths/me${path}`;
  const res = await fetch(url, { ...options, headers: boothHeaders() });
  // Startup handles its own authentication. Never wait on the same init promise.
  if (res.status !== 401 || duringSetup) return res;
  if (initPromise) {
    await initPromise;
  } else if (token === sentToken) {
    state.value = { ...state.value, initialized: false, deviceSynced: false,
      error: "Booth authentication expired. Reconnecting…" };
    token = "";
    lastStatusJson = "";
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token || token === sentToken) return res;
  return fetch(url, { ...options, headers: boothHeaders() });
}

async function parseResponse(res: Response) {
  const payload = await res.json().catch(() => ({}));
  if (res.status === 401) throw new BoothAuthError(payload.error || "Booth authentication failed");
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || `Booth API failed (${res.status})`);
  }
  return payload.data;
}

async function registerBooth(name: string, fingerprint: string) {
  const res = await fetch(`${API_BASE_URL}/api/booths/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, fingerprint, kioskId: getBoothSettings().kioskId,
      nameConfirmed: registrationName === name }),
  });
  if (res.status === 409) {
    const problem = await res.clone().json().catch(() => ({}));
    if (["BOOTH_NAME_REQUIRED", "BOOTH_NAME_TAKEN"].includes(problem.code)) boothNameRequired.value = true;
  }
  return parseResponse(res) as Promise<{
    id: string;
    name: string;
    token: string;
    fingerprint?: string;
    reused?: boolean;
  }>;
}

async function fetchBooth() {
  const res = await fetch(`${API_BASE_URL}/api/booths/me`, {
    headers: boothHeaders(),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  return parseResponse(res) as Promise<{ id: string; name: string; fingerprint?: string }>;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function readDeviceFingerprint(): Promise<string> {
  try {
    const result = await window.electronAPI?.getDeviceFingerprint?.();
    const fingerprint = String(result?.fingerprint || "").trim().toLowerCase();
    if (result?.success && /^[a-f0-9]{64}$/.test(fingerprint)) return fingerprint;
  } catch {
    /* fall through to a browser hash */
  }
  return sha256Hex(
    [navigator.userAgent, navigator.platform, navigator.language].join("|"),
  );
}

export async function syncBoothDeviceDetails(): Promise<string> {
  if (!state.value.initialized || !token) {
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token) return state.value.fingerprint;

  try {
    const fingerprint = await readDeviceFingerprint();
    state.value = { ...state.value, fingerprint };
    const kioskId = getBoothSettings().kioskId;
    if (fingerprint === lastFingerprint && kioskId === lastKioskId && state.value.deviceSynced) {
      return state.value.fingerprint;
    }

    const res = await fetch(`${API_BASE_URL}/api/booths/me/device`, {
      method: "PUT",
      headers: boothHeaders(),
      body: JSON.stringify({ fingerprint, kioskId }),
    });
    const remote = (await parseResponse(res)) as { fingerprint?: string };
    lastFingerprint = fingerprint;
    lastKioskId = kioskId;
    state.value = {
      ...state.value,
      fingerprint: remote.fingerprint || fingerprint,
      deviceSynced: true,
      error: "",
    };
    return state.value.fingerprint;
  } catch (error) {
    lastFingerprint = "";
    state.value = { ...state.value, deviceSynced: false };
    console.warn(
      "[Booth] Could not write device fingerprint to Firebase:",
      error instanceof Error ? error.message : error,
    );
    return state.value.fingerprint;
  }
}

export async function initializeBoothCloud(): Promise<BoothCloudState> {
  if (boothNameRequired.value) return state.value;
  if (state.value.initialized && state.value.id && token) return state.value;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    state.value = { ...state.value, initializing: true, error: "" };
    const stored = await readStoredIdentity();
    const name = registrationName || stored.name.trim();

    try {
      if (!name) throw new Error("Booth name is required.");
      if (stored.id && stored.token) {
        state.value = {
          ...state.value,
          id: stored.id,
          name,
        };
        token = stored.token;
        try {
          const remote = await fetchBooth();
          if (remote.name !== name && (readLocal(CONFIRMED_NAME) === name ||
              needsBoothName(remote.name, getBoothSettings().kioskId))) {
            remote.name = await patchBoothName(name, true);
          }
          await persistIdentity(remote.id, stored.token, remote.name);
          registrationName = "";
          state.value = {
            ...state.value,
            initialized: true,
            initializing: false,
            id: remote.id,
            name: remote.name,
            fingerprint: remote.fingerprint || "",
            error: "",
          };
          await syncBoothDeviceDetails();
          return state.value;
        } catch (error) {
          if (!(error instanceof BoothAuthError)) throw error;
          if (!registrationName && error.message === "Booth is not registered.") {
            boothNameRequired.value = true;
            throw error;
          }
        }
      }

      if (!registrationName && (!stored.id || !stored.token)) {
        boothNameRequired.value = true;
        throw new Error("Booth name is required.");
      }
      const fingerprint = await readDeviceFingerprint();
      const created = await registerBooth(name, fingerprint);
      token = created.token;
      state.value = { ...state.value, id: created.id };
      await persistIdentity(created.id, created.token, name);
      registrationName = "";
      if (created.name !== name) created.name = await patchBoothName(name, true);
      state.value = {
        ...state.value,
        initialized: true,
        initializing: false,
        id: created.id,
        name: created.name,
        fingerprint: created.fingerprint || fingerprint,
        deviceSynced: true,
        error: "",
      };
      lastFingerprint = created.fingerprint || fingerprint;
      return state.value;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not initialize booth.";
      state.value = {
        ...state.value,
        initialized: false,
        initializing: false,
        error: message,
        deviceSynced: false,
      };
      return state.value;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

export async function updateBoothName(name: string): Promise<string> {
  const nextName = String(name || "").trim();
  if (!nextName) throw new Error("Booth name is required.");
  if (!state.value.initialized || !token) {
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token) {
    throw new Error(state.value.error || "Booth is not initialized.");
  }

  const savedName = await patchBoothName(nextName);
  writeLocal(CONFIRMED_NAME, savedName);
  await persistIdentity(state.value.id, token, savedName);
  state.value = { ...state.value, name: savedName, error: "" };
  return savedName;
}

async function patchBoothName(nextName: string, duringSetup = false): Promise<string> {
  const res = await boothRequest("", {
    method: "PATCH",
    body: JSON.stringify({ name: nextName }),
  }, duringSetup);
  const remote = (await parseResponse(res)) as { id: string; name: string };
  return remote.name;
}

export async function syncBoothUploadStatus(
  status: BoothUploadStatus,
): Promise<void> {
  if (!state.value.initialized || !token) return;
  const json = JSON.stringify(status);
  if (json === lastStatusJson) return;
  lastStatusJson = json;

  try {
    const res = await boothRequest("/upload-status", {
      method: "PUT",
      body: json,
    });
    await parseResponse(res);
  } catch (error) {
    lastStatusJson = "";
    console.warn(
      "[Booth] Could not write upload status to Firebase:",
      error instanceof Error ? error.message : error,
    );
  }
}

export function queueBoothUploadStatus(status: BoothUploadStatus): void {
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusTimer = null;
    void syncBoothUploadStatus(status);
  }, 350);
}

export async function publishBoothSession(
  session: BoothGallerySession,
): Promise<void> {
  if (!state.value.initialized || !token) {
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token) throw new Error(state.value.error || "Booth offline");

  const res = await boothRequest("/sessions", {
    method: "PUT",
    body: JSON.stringify(session),
    signal: AbortSignal.timeout(45000),
  });
  const saved = await parseResponse(res);
  if (saved?.code !== session.code || saved.sessionId !== session.sessionId) {
    throw new Error("Firebase did not confirm the session");
  }
}

export async function listSyncedSessions(): Promise<Pick<BoothGallerySession, "sessionId" | "code">[]> {
  await initializeBoothCloud();
  if (!state.value.initialized || !token) throw new Error(state.value.error || "Booth offline");
  const response = await boothRequest("/sessions", {
    method: "GET",
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
  });
  const data = await parseResponse(response);
  if (!Array.isArray(data)) throw new Error("Missing Firebase session list");
  return data;
}

export async function assignBoothSessions(assignments: BoothSessionAssignment[]): Promise<void> {
  if (!assignments.length) return;
  if (!state.value.initialized || !token) {
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token) return;
  const res = await boothRequest("/sessions/assign", {
    method: "PUT",
    body: JSON.stringify({ assignments }),
    signal: AbortSignal.timeout(60000),
  });
  await parseResponse(res);
}

export async function syncBoothSessionsFromR2(payload: {
  sessionIds: string[];
  shortCodes: string[];
  assignments?: BoothSessionAssignment[];
}, onSaved: (session: Pick<BoothGallerySession, "sessionId" | "code">) => void,
onScan: (checked: number, count: number) => void,
onSkipped: (code: string) => void): Promise<void> {
  if (!state.value.initialized || !token) {
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token) {
    throw new Error(state.value.error || "Booth offline");
  }

  const res = await boothRequest("/sessions/sync-r2", {
    method: "PUT",
    body: JSON.stringify({ ...payload, stream: true }),
    signal: AbortSignal.timeout(300000),
  });
  if (res.ok && res.body && res.headers.get("content-type")?.includes("application/x-ndjson")) {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let complete = false;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (buffer + value).split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.error) throw new Error(event.error);
        if (event.session) onSaved(event.session);
        if (event.skipped) onSkipped(event.skipped);
        if (event.checked !== undefined) onScan(event.checked, event.count);
        if (event.done) complete = true;
      }
    }
    if (!complete) throw new Error("Session sync interrupted");
    return;
  }
  // Older servers return one JSON response.
  const data = await parseResponse(res);
  if (!Array.isArray(data)) throw new Error("Missing Firebase confirmations");
  data.forEach(onSaved);
}

export async function syncBoothEvents(events: BoothGalleryEvent[]): Promise<void> {
  if (!state.value.initialized || !token) {
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token) return;

  const res = await boothRequest("/events", {
    method: "PUT",
    body: JSON.stringify({
      events: events.map((event) => ({
        id: event.id,
        name: event.name,
        description: event.description || "",
        date: event.date || "",
        mode: event.mode || "",
        createdAt: event.createdAt || "",
        updatedAt: event.updatedAt || "",
      })),
    }),
  });
  await parseResponse(res);
}

export async function syncBoothSessions(
  sessions: BoothGallerySession[],
): Promise<void> {
  if (!sessions.length) return;
  if (!state.value.initialized || !token) {
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token) return;

  const res = await boothRequest("/sessions/sync", {
    method: "PUT",
    body: JSON.stringify({ sessions }),
  });
  await parseResponse(res);
}
