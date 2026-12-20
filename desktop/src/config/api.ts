/**
 * API server used by the desktop booth for Firebase identity and upload status.
 * VITE_USE_VERCEL = true uses the deployed Vercel server, false uses the local server.
 */

const VERCEL_API_URL = String(
  import.meta.env.VITE_VERCEL_API_URL ||
    "https://nostalgia-photobooth-system-server.vercel.app",
).replace(/\/$/, "");

export const USE_VERCEL =
  String(import.meta.env.VITE_USE_VERCEL || "").toLowerCase() === "true";

export function getApiBaseUrl(): string {
  if (USE_VERCEL) return VERCEL_API_URL;
  const envUrl = String(import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
  if (envUrl) return envUrl;
  return "http://localhost:5000";
}

export const API_BASE_URL = getApiBaseUrl();
