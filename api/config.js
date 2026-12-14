import { json } from "../lib/http.js";

export default function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      ok: false,
      error: "Method not allowed.",
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return json(res, 500, {
      ok: false,
      error: "Public Supabase configuration is not configured.",
    });
  }

  return json(res, 200, {
    ok: true,
    supabaseUrl,
    supabaseAnonKey,
    // Until Paynow is set up the bag is sent as a WhatsApp order instead.
    payments: Boolean(process.env.PAYNOW_INTEGRATION_ID && process.env.PAYNOW_INTEGRATION_KEY),
  });
}
