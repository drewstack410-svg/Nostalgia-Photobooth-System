/**
 * API configuration from env
 * VITE_USE_VERCEL = true uses the deployed Vercel server, false uses the local server
 * VITE_VERCEL_API_URL = deployed API base URL
 * VITE_API_URL = optional local/full base URL override
 * VITE_API_PORT = port when URL is derived from host (default 5000)
 */

const VERCEL_API_URL = String(
  import.meta.env.VITE_VERCEL_API_URL || 'https://nostalgia-photobooth-system-server.vercel.app'
).replace(/\/$/, '');

export const USE_VERCEL = String(import.meta.env.VITE_USE_VERCEL || '').toLowerCase() === 'true';

const getApiBaseUrl = () => {
  if (USE_VERCEL) return VERCEL_API_URL;

  const envUrl = import.meta.env.VITE_API_URL;
  if (envUrl) return String(envUrl).replace(/\/$/, ''); // strip trailing slash

  const { protocol, hostname } = typeof window !== 'undefined' ? window.location : { protocol: 'http:', hostname: 'localhost' };
  const port = import.meta.env.VITE_API_PORT || '5000';
  const base = `${protocol}//${hostname}:${port}`;
  return base;
};

export const API_BASE_URL = getApiBaseUrl();

export const HEALTH_URL = `${API_BASE_URL}/health`;
export const CURRENT_USER_URL = `${API_BASE_URL}/api/users/me`;
export const SESSIONS_URL = `${API_BASE_URL}/api/sessions`;
export const BOOTHS_URL = `${API_BASE_URL}/api/booths`;

/**
 * Load the signed-in user's Firestore profile through the API server.
 * @param {string} token
 * @param {AbortSignal} [signal]
 */
export const fetchCurrentUserProfile = async (token, signal) => {
  const res = await fetch(CURRENT_USER_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    signal,
    cache: 'no-store',
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || 'Failed to load user profile.');
  }

  return payload.data;
};

/**
 * Load booth gallery sessions through the API server.
 * @param {string} token
 * @param {AbortSignal} [signal]
 */
export const fetchGallerySessions = async (token, signal, { limit = 24, offset = 0, preview = false } = {}) => {
  const url = new URL(SESSIONS_URL);
  if (preview) url.searchParams.set('preview', '1');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('offset', String(offset));

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    signal,
    cache: 'no-store',
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || 'Failed to load booth sessions.');
  }

  return {
    sessions: Array.isArray(payload.data) ? payload.data : [],
    total: Number(payload.total) || 0,
    nextOffset: payload.nextOffset ?? null,
  };
};

/**
 * Load registered photobooths for the signed-in dashboard.
 * @param {string} token
 * @param {AbortSignal} [signal]
 */
export const fetchGalleryBooths = async (token, signal) => {
  const res = await fetch(BOOTHS_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    signal,
    cache: 'no-store',
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || 'Failed to load photobooths.');
  }

  return Array.isArray(payload.data) ? payload.data : [];
};

/**
 * Load Firebase events for one photobooth.
 * @param {string} token
 * @param {string} boothId
 * @param {AbortSignal} [signal]
 */
export const fetchBoothEvents = async (token, boothId, signal) => {
  const res = await fetch(`${BOOTHS_URL}/${encodeURIComponent(boothId)}/events`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    signal,
    cache: 'no-store',
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || 'Failed to load booth events.');
  }

  return {
    booth: payload.booth || null,
    events: Array.isArray(payload.data) ? payload.data : [],
    total: Number(payload.total) || 0,
  };
};

/**
 * Load Firebase sessions for one photobooth event.
 * @param {string} token
 * @param {string} boothId
 * @param {AbortSignal} [signal]
 */
export const fetchBoothSessions = async (token, boothId, signal, preview = false, eventId = '') => {
  const eventPath = eventId
    ? `/events/${encodeURIComponent(eventId)}/sessions`
    : '/sessions';
  const res = await fetch(`${BOOTHS_URL}/${encodeURIComponent(boothId)}${eventPath}${preview ? '?preview=1' : ''}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    signal,
    cache: 'no-store',
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.success) {
    throw new Error(payload.error || 'Failed to load booth sessions.');
  }

  return {
    booth: payload.booth || null,
    sessions: Array.isArray(payload.data) ? payload.data : [],
    total: Number(payload.total) || 0,
  };
};

/**
 * Check server connection is secured and responsive
 * @param {AbortSignal} [signal]
 * @returns {Promise<boolean>} true if server responded with OK
 */
export const checkServerConnection = async (signal) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);
  const actualSignal = signal || controller.signal;

  try {
    const res = await fetch(HEALTH_URL, {
      method: 'GET',
      mode: 'cors',
      signal: actualSignal,
      cache: 'no-store',
    });
    clearTimeout(timeoutId);
    return res.ok;
  } catch {
    clearTimeout(timeoutId);
    return false;
  }
};
