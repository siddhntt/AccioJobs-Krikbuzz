const TOKEN_KEY = 'krikbuzz_token';
const USER_KEY = 'krikbuzz_user';
const CACHE_PREFIX = 'krikbuzz_cache_';

export function getStoredAuth() {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const userRaw = localStorage.getItem(USER_KEY);
    if (!token || !userRaw) return { token: null, user: null };
    return { token, user: JSON.parse(userRaw) };
  } catch {
    return { token: null, user: null };
  }
}

export function saveStoredAuth(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearStoredAuth() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function saveMatchCache(matchId, data) {
  try {
    localStorage.setItem(`${CACHE_PREFIX}${matchId}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadMatchCache(matchId) {
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${matchId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function apiFetch(path, options = {}) {
  const { token } = getStoredAuth();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  getMatches: () => apiFetch('/api/matches'),
  getMatch: (id) => apiFetch(`/api/matches/${id}`),
  getBalls: (id, since) =>
    apiFetch(
      since !== undefined
        ? `/api/matches/${id}/balls?since=${encodeURIComponent(since)}`
        : `/api/matches/${id}/balls`,
    ),
  signup: (payload) =>
    apiFetch('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  login: (payload) =>
    apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getMyPredictions: (id) => apiFetch(`/api/matches/${id}/predictions/me`),
  placePrediction: (id, payload) =>
    apiFetch(`/api/matches/${id}/predictions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getLeaderboard: (id) => apiFetch(`/api/matches/${id}/leaderboard`),
  getChat: (id) => apiFetch(`/api/matches/${id}/chat`),
  sendChat: (id, text) =>
    apiFetch(`/api/matches/${id}/chat`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  askMatch: (id, question) =>
    apiFetch(`/api/matches/${id}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),
  simulateBall: (id, payload = {}) =>
    apiFetch(`/api/matches/${id}/simulate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
