/**
 * API configuration from env
 * VITE_API_URL = full base URL (e.g. https://api.example.com)
 * VITE_API_PORT = port when URL is derived from host (default 5000)
 */

const getApiBaseUrl = () => {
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
