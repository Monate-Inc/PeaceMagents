import { supabaseAdmin } from "../../lib/supabase.js";
import { passwordProblem, passwordSession, requireSeller } from "../../lib/staff.js";
import { json, methodNotAllowed } from "../../lib/http.js";

/* Staff replace the password the owner gave them with their own. */
export default async function handler(req, res) {
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);

  try {
    const seller = await requireSeller(req);
    if (!seller.ok) return json(res, seller.status, { ok: false, error: seller.error });

    const { current, next } = req.body || {};
    const problem = passwordProblem(next);
    if (problem) return json(res, 400, { ok: false, error: problem });

    const key = `staff:${seller.id}`;
    const allowed = await supabaseAdmin.rpc("login_allowed", { p_key: key });
    if (allowed.error) throw allowed.error;
    if (allowed.data === false) return json(res, 429, { ok: false, error: "Too many wrong passwords. Wait 15 minutes and try again." });

    const right = typeof current === "string" && current && (await passwordSession(seller.authEmail, current));
    await supabaseAdmin.rpc("login_result", { p_key: key, p_success: Boolean(right) });
    if (!right) return json(res, 400, { ok: false, error: "Your current password isn't right." });

    const { error } = await supabaseAdmin.auth.admin.updateUserById(seller.id, { password: next });
    if (error) return json(res, 400, { ok: false, error: "That password wasn't accepted. Try a longer one." });
    return json(res, 200, { ok: true });
  } catch (error) {
    console.error("Staff password error:", error);
    return json(res, 500, { ok: false, error: "Couldn't change the password. Try again." });
  }
}
