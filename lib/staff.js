import { supabaseAdmin } from "./supabase.js";

export { clean, normalisePhone, passwordProblem, periodStart } from "./staff-rules.js";

/* Staff sign in with a username, email or phone, but Supabase needs one
   email per login. Each gets a private one here that never receives mail. */
const LOGIN_DOMAIN = "staff.peacemagents-production.workers.dev";

export const loginEmail = (username) => `${username}@${LOGIN_DOMAIN}`;

/** Asks Supabase Auth whether an email and password match. Null when they don't. */
export async function passwordSession(email, password) {
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: process.env.SUPABASE_ANON_KEY },
    body: JSON.stringify({ email, password }),
  });
  if (response.ok) return response.json();
  if (response.status === 400 || response.status === 403) return null;
  throw new Error(`Sign-in service answered ${response.status}.`);
}

/** Anyone allowed to sell: active staff, or the owner. Checked on every request. */
export async function requireSeller(req) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return { ok: false, status: 401, error: "Sign in first." };

  const { data, error } = await supabaseAdmin.auth.getUser(token);
  const user = data?.user;
  if (error || !user) return { ok: false, status: 401, error: "Your session has ended. Sign in again." };

  const staff = await supabaseAdmin
    .from("staff_members").select("id, full_name, username, auth_email, active").eq("id", user.id).maybeSingle();
  if (staff.error) throw staff.error;
  if (staff.data) {
    return staff.data.active
      ? { ok: true, role: "staff", id: user.id, name: staff.data.full_name, username: staff.data.username, authEmail: staff.data.auth_email }
      : { ok: false, status: 403, error: "This staff login is switched off. Speak to the owner." };
  }

  const profile = await supabaseAdmin.from("profiles").select("id, full_name, role").eq("id", user.id).maybeSingle();
  if (profile.error) throw profile.error;
  if (profile.data?.role !== "admin") return { ok: false, status: 403, error: "This login is not for staff." };
  return { ok: true, role: "admin", id: user.id, name: profile.data.full_name || user.email, username: null, authEmail: user.email };
}
