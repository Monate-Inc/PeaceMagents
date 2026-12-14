/**
 * Admin sign-in against Supabase Auth's REST API.
 *
 * The admin page deliberately loads no third-party scripts, so this
 * talks to Supabase Auth directly instead of pulling the SDK from a CDN.
 * The session (access + refresh token) is kept in localStorage, the
 * access token is refreshed shortly before it expires, and every admin
 * API call is still checked server-side (valid token AND role = admin).
 */

let KEY = "pm_admin_session";
let config = null;
let session = null;
let refreshing = null;

/** The staff till keeps its own session, so one device can hold both. Call before initAuth. */
export function useSession(key) {
  KEY = key;
}

/** Keeps a session our own server signed in. */
export function adoptSession(data) {
  save(toSession(data));
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function save(value) {
  session = value;
  try {
    if (value) localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
  } catch {
    /* session lasts for this page view only */
  }
}

async function authRequest(path, body, token) {
  const response = await fetch(`${config.supabaseUrl}/auth/v1/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: config.supabaseAnonKey,
      Authorization: `Bearer ${token || config.supabaseAnonKey}`,
    },
    body: JSON.stringify(body || {}),
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const error = new Error(
      data?.error_description || data?.msg || data?.message || "Unable to sign in."
    );
    error.status = response.status;
    throw error;
  }

  return data;
}

function toSession(data) {
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_at
      ? data.expires_at * 1000
      : Date.now() + (data.expires_in || 3600) * 1000,
    email: data.user?.email || null,
  };
}

export async function initAuth() {
  const response = await fetch("/api/config", { cache: "no-store" });
  const data = await response.json().catch(() => null);

  if (!response.ok || !data?.supabaseUrl || !data?.supabaseAnonKey) {
    throw new Error("The shop's sign-in service isn't configured yet.");
  }

  config = data;
  session = load();
}

export async function signIn(email, password) {
  const data = await authRequest("token?grant_type=password", { email, password });
  save(toSession(data));
  return session;
}

export async function signOut() {
  const token = session?.accessToken;
  save(null);
  if (token) {
    try {
      await authRequest("logout", {}, token);
    } catch {
      /* the local session is already gone */
    }
  }
}

/** A valid access token, refreshed if it is about to expire; null when signed out. */
export async function getAccessToken() {
  if (!session) return null;
  if (session.expiresAt - Date.now() > 60_000) return session.accessToken;

  if (!refreshing) {
    refreshing = authRequest("token?grant_type=refresh_token", {
      refresh_token: session.refreshToken,
    })
      .then((data) => save(toSession(data)))
      .catch(() => save(null))
      .finally(() => {
        refreshing = null;
      });
  }

  await refreshing;
  return session?.accessToken || null;
}

export function currentEmail() {
  return session?.email || null;
}

export function forgetSession() {
  save(null);
}
