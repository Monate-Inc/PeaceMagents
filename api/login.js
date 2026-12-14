import { supabaseAdmin } from "../lib/supabase.js";
import { clean, normalisePhone, passwordSession } from "../lib/staff.js";
import { json, methodNotAllowed } from "../lib/http.js";

const WRONG = "That login and password don't match.";

/* Staff sign-in with a username, email or phone number. The owner can
   use their email here too. The answer never says which part was wrong. */
export default async function handler(req, res) {
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);

  try {
    const login = clean(req.body?.login, 180).toLowerCase();
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!login || !password) return json(res, 400, { ok: false, error: "Enter your login and password." });

    const phone = normalisePhone(login);
    const [column, value] = login.includes("@") ? ["email", login] : phone ? ["phone", phone] : ["username", login];

    const { data: staff, error } = await supabaseAdmin
      .from("staff_members").select("id, auth_email, active").eq(column, value).maybeSingle();
    if (error) throw error;

    const key = staff ? `staff:${staff.id}` : `${column}:${value}`;
    const allowed = await supabaseAdmin.rpc("login_allowed", { p_key: key });
    if (allowed.error) throw allowed.error;
    if (allowed.data === false) {
      return json(res, 429, { ok: false, error: "Too many wrong passwords. Wait 15 minutes and try again." });
    }

    const email = staff ? staff.auth_email : column === "email" ? login : null;
    const session = email ? await passwordSession(email, password) : null;
    const counted = await supabaseAdmin.rpc("login_result", { p_key: key, p_success: Boolean(session) });
    if (counted.error) throw counted.error;

    if (!session) return json(res, 401, { ok: false, error: WRONG });
    if (staff && !staff.active) {
      return json(res, 403, { ok: false, error: "This staff login is switched off. Speak to the owner." });
    }

    return json(res, 200, {
      ok: true,
      session: { access_token: session.access_token, refresh_token: session.refresh_token, expires_in: session.expires_in, expires_at: session.expires_at },
    });
  } catch (error) {
    console.error("Login error:", error);
    return json(res, 500, { ok: false, error: "Couldn't sign in right now. Try again." });
  }
}
