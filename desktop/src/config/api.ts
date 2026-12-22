/**
 * API server used by the desktop booth for Firebase identity and upload status.
 * VITE_USE_VERCEL = true uses the deployed Vercel server, false uses the local server.
 * Production builds default to the Vercel server unless the flag is explicitly false.
 */

const VERCEL_API_URL = String(
  import.meta.env.VITE_VERCEL_API_URL ||
    "https://nostalgia-photobooth-system-server.vercel.app",
).replace(/\/$/, "");

const vercelFlag = String(import.meta.env.VITE_USE_VERCEL || "").toLowerCase();

export const USE_VERCEL =
  vercelFlag === "true" || (import.meta.env.PROD && vercelFlag !== "false");

export function getApiBaseUrl(): string {
  if (USE_VERCEL) return VERCEL_API_URL;
  const envUrl = String(import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
  if (envUrl) return envUrl;
  return "http://localhost:5000";
}

export const API_BASE_URL = getApiBaseUrl();
