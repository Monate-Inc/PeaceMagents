import { requireAdmin } from "../../lib/admin-auth.js";
import { supabaseAdmin } from "../../lib/supabase.js";
import { clean, loginEmail, normalisePhone, passwordProblem } from "../../lib/staff.js";
import { SALE_COLUMNS, saleView } from "../staff/sales.js";
import { json, methodNotAllowed } from "../../lib/http.js";

const USERNAME = /^[a-z0-9][a-z0-9._-]{2,23}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FOREVER = "876000h";

async function list(res) {
  const [staff, totals, sales, admins] = await Promise.all([
    supabaseAdmin.from("staff_members").select("id, full_name, username, email, phone, active, created_at").order("created_at"),
    supabaseAdmin.rpc("staff_sales_totals"),
    supabaseAdmin.from("store_sales").select(SALE_COLUMNS).order("created_at", { ascending: false }).limit(100),
    supabaseAdmin.from("profiles").select("id").eq("role", "admin"),
  ]);
  for (const result of [staff, totals, sales, admins]) if (result.error) throw result.error;

  const byId = new Map(totals.data.map((row) => [row.sold_by, row]));
  const names = new Map([...admins.data.map((row) => [row.id, "Owner"]), ...staff.data.map((row) => [row.id, row.full_name])]);

  return json(res, 200, {
    ok: true,
    staff: staff.data.map((row) => ({
      id: row.id, name: row.full_name, username: row.username, email: row.email, phone: row.phone, active: row.active,
      salesToday: Number(byId.get(row.id)?.sales_today || 0), centsToday: Number(byId.get(row.id)?.cents_today || 0),
      salesAll: Number(byId.get(row.id)?.sales_all || 0), centsAll: Number(byId.get(row.id)?.cents_all || 0),
    })),
    sales: sales.data.map((sale) => ({ ...saleView(sale), seller: names.get(sale.sold_by) || "Former staff" })),
  });
}

async function hire(body, adminId, res) {
  const name = clean(body.name, 120);
  const username = clean(body.username, 40).toLowerCase();
  const email = clean(body.email, 180).toLowerCase() || null;
  const phone = clean(body.phone, 40) ? normalisePhone(body.phone) : null;

  if (name.length < 2) return json(res, 400, { ok: false, error: "Enter their full name." });
  if (!USERNAME.test(username)) return json(res, 400, { ok: false, error: "Username: 3 to 24 letters or numbers, no spaces." });
  if (/^\d+$/.test(username)) return json(res, 400, { ok: false, error: "Put at least one letter in the username." });
  if (email && !EMAIL.test(email)) return json(res, 400, { ok: false, error: "That email doesn't look right." });
  if (clean(body.phone, 40) && !phone) return json(res, 400, { ok: false, error: "Enter the phone number like 0771234567 or +263771234567." });
  if (!email && !phone) return json(res, 400, { ok: false, error: "Enter an email or a phone number." });
  const problem = passwordProblem(body.password);
  if (problem) return json(res, 400, { ok: false, error: problem });

  for (const [column, value, label] of [["username", username, "username"], ["email", email, "email"], ["phone", phone, "phone number"]]) {
    if (!value) continue;
    const { data, error } = await supabaseAdmin.from("staff_members").select("id").eq(column, value).maybeSingle();
    if (error) throw error;
    if (data) return json(res, 409, { ok: false, error: `Another staff member already uses that ${label}.` });
  }

  const authEmail = loginEmail(username);
  const created = await supabaseAdmin.auth.admin.createUser({
    email: authEmail, password: body.password, email_confirm: true, user_metadata: { full_name: name },
  });
  if (created.error || !created.data?.user) {
    console.error("Staff login not created:", created.error);
    return json(res, 400, { ok: false, error: "Couldn't create that login. Try a different username or a longer password." });
  }

  const { error } = await supabaseAdmin.from("staff_members").insert({
    id: created.data.user.id, full_name: name, username, email, phone, auth_email: authEmail, created_by: adminId,
  });
  if (error) {
    await supabaseAdmin.auth.admin.deleteUser(created.data.user.id); // never leave half a login behind
    throw error;
  }
  return json(res, 201, { ok: true });
}

async function change(body, adminId, res) {
  if (body.action === "cancel-sale") {
    const { error } = await supabaseAdmin.rpc("void_store_sale", { p_sale_id: clean(body.saleId, 40), p_voided_by: adminId });
    if (error) return json(res, 400, { ok: false, error: error.code === "P0001" ? error.message : "Couldn't cancel that sale." });
    return json(res, 200, { ok: true });
  }

  // Only people in staff_members can be changed here, never the owner's own login.
  const { data: member, error } = await supabaseAdmin.from("staff_members").select("id").eq("id", clean(body.id, 40)).maybeSingle();
  if (error) throw error;
  if (!member) return json(res, 404, { ok: false, error: "Staff member not found." });

  if (body.action === "reset-password") {
    const problem = passwordProblem(body.password);
    if (problem) return json(res, 400, { ok: false, error: problem });
    const reset = await supabaseAdmin.auth.admin.updateUserById(member.id, { password: body.password });
    if (reset.error) return json(res, 400, { ok: false, error: "That password wasn't accepted. Try a longer one." });
    await supabaseAdmin.rpc("login_result", { p_key: `staff:${member.id}`, p_success: true });
    return json(res, 200, { ok: true });
  }

  if (body.action === "switch-off" || body.action === "switch-on") {
    const active = body.action === "switch-on";
    const updated = await supabaseAdmin.from("staff_members").update({ active }).eq("id", member.id);
    if (updated.error) throw updated.error;
    const banned = await supabaseAdmin.auth.admin.updateUserById(member.id, { ban_duration: active ? "none" : FOREVER });
    if (banned.error) throw banned.error;
    return json(res, 200, { ok: true });
  }

  return json(res, 400, { ok: false, error: "Unknown action." });
}

export default async function handler(req, res) {
  if (!["GET", "POST", "PATCH"].includes(req.method)) return methodNotAllowed(res, ["GET", "POST", "PATCH"]);

  try {
    const auth = await requireAdmin(req);
    if (!auth.ok) return json(res, auth.status, { ok: false, error: auth.error });
    if (req.method === "GET") return await list(res);
    return req.method === "POST" ? await hire(req.body || {}, auth.user.id, res) : await change(req.body || {}, auth.user.id, res);
  } catch (error) {
    console.error("Admin staff error:", error);
    return json(res, 500, { ok: false, error: "Something went wrong. Try again." });
  }
}
