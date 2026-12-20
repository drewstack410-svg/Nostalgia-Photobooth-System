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
const DEFAULT_NAME = "Nostalgia Photobooth";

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

export type BoothCloudState = {
  initialized: boolean;
  initializing: boolean;
  id: string;
  name: string;
  error: string;
};

const state = ref<BoothCloudState>({
  initialized: false,
  initializing: false,
  id: "",
  name: DEFAULT_NAME,
  error: "",
});

let token = "";
let initPromise: Promise<BoothCloudState> | null = null;
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let lastStatusJson = "";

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
  writeLocal(ID_KEY, id);
  writeLocal(TOKEN_KEY, nextToken);
  writeLocal(NAME_KEY, name);
  if (window.electronAPI?.setBoothConfig) {
    await saveBoothConfig({
      firebaseBoothId: id,
      firebaseBoothToken: nextToken,
      boothName: name,
    });
  }
}

function boothHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    "X-Booth-Id": state.value.id,
    "X-Booth-Token": token,
  };
}

async function parseResponse(res: Response) {
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || `Booth API failed (${res.status})`);
  }
  return payload.data;
}

async function registerBooth(name: string) {
  const res = await fetch(`${API_BASE_URL}/api/booths/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return parseResponse(res) as Promise<{ id: string; name: string; token: string }>;
}

async function fetchBooth() {
  const res = await fetch(`${API_BASE_URL}/api/booths/me`, {
    headers: boothHeaders(),
    cache: "no-store",
  });
  return parseResponse(res) as Promise<{ id: string; name: string }>;
}

export async function initializeBoothCloud(): Promise<BoothCloudState> {
  if (state.value.initialized && state.value.id && token) return state.value;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    state.value = { ...state.value, initializing: true, error: "" };
    const stored = await readStoredIdentity();
    const fallbackName =
      stored.name || getBoothSettings().kioskId || DEFAULT_NAME;

    try {
      if (stored.id && stored.token) {
        state.value = {
          ...state.value,
          id: stored.id,
          name: stored.name || fallbackName,
        };
        token = stored.token;
        try {
          const remote = await fetchBooth();
          await persistIdentity(remote.id, stored.token, remote.name);
          state.value = {
            initialized: true,
            initializing: false,
            id: remote.id,
            name: remote.name,
            error: "",
          };
          return state.value;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/not registered|authentication|token/i.test(message)) {
            throw error;
          }
        }
      }

      const created = await registerBooth(fallbackName);
      token = created.token;
      await persistIdentity(created.id, created.token, created.name);
      state.value = {
        initialized: true,
        initializing: false,
        id: created.id,
        name: created.name,
        error: "",
      };
      return state.value;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not initialize booth.";
      state.value = {
        ...state.value,
        initialized: false,
        initializing: false,
        error: message,
      };
      return state.value;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

export async function updateBoothName(name: string): Promise<string> {
  const nextName = String(name || "").trim() || DEFAULT_NAME;
  if (!state.value.initialized || !token) {
    await initializeBoothCloud();
  }
  if (!state.value.initialized || !token) {
    throw new Error(state.value.error || "Booth is not initialized.");
  }

  const res = await fetch(`${API_BASE_URL}/api/booths/me`, {
    method: "PATCH",
    headers: boothHeaders(),
    body: JSON.stringify({ name: nextName }),
  });
  const remote = (await parseResponse(res)) as { id: string; name: string };
  await persistIdentity(remote.id, token, remote.name);
  state.value = { ...state.value, name: remote.name, error: "" };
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
    const res = await fetch(`${API_BASE_URL}/api/booths/me/upload-status`, {
      method: "PUT",
      headers: boothHeaders(),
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
