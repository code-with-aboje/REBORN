// Paystack top-ups. Players buy TOKEN packs (shop_items, category "topup") with NGN.
// Spending tokens in the shop is unchanged (claim_item RPC).
//
// Endpoints (all under /paystack):
//   POST /paystack/init     Authorization: Bearer <supabase access token>, body {item_id}  -> {url, reference}
//   GET  /paystack/verify?reference=...   (same auth)                                     -> {status, tokens?, total?}
//   POST /paystack/webhook  (called by Paystack, signature checked)
//
// Env: PAYSTACK_SECRET_KEY (sk_test_... first, sk_live_... later), ALLOWED_ORIGIN (your Vercel URL, optional), GAME_URL (page players return to after paying, e.g. your Vercel URL)
import { createHmac, timingSafeEqual, randomBytes } from "crypto";

const API = "https://api.paystack.co";

export function createPaystack({ supabase, onCredited }) {
  const SECRET = process.env.PAYSTACK_SECRET_KEY;
  const ORIGINS = (process.env.ALLOWED_ORIGIN || "*").split(",").map(s => s.trim()).filter(Boolean);
  if (!SECRET) console.log("PAYSTACK_SECRET_KEY not set: top-ups are disabled.");

  function cors(req, res) {
    const o = req.headers.origin;
    const allow = ORIGINS.includes("*") ? "*" : (ORIGINS.includes(o) ? o : ORIGINS[0]);
    res.setHeader("Access-Control-Allow-Origin", allow);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
  function json(res, code, obj) {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(obj));
  }
  function readBody(req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on("data", c => { n += c.length; if (n > limit) { reject(new Error("too big")); req.destroy(); } else chunks.push(c); });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }
  async function authUser(req) {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    if (!token) return null;
    const { data, error } = await supabase.auth.getUser(token);
    return error || !data?.user ? null : data.user;
  }
  async function paystack(path, opts = {}) {
    const r = await fetch(API + path, {
      ...opts,
      headers: { Authorization: "Bearer " + SECRET, "Content-Type": "application/json" },
    });
    return r.json();
  }

  // asks Paystack for the truth, then credits (idempotent). Used by verify and the webhook.
  async function settle(reference) {
    const v = await paystack("/transaction/verify/" + encodeURIComponent(reference));
    if (!v.status || !v.data) return { status: "pending" };
    if (v.data.status !== "success") {
      return { status: v.data.status === "failed" || v.data.status === "abandoned" ? "failed" : "pending" };
    }
    if (v.data.currency !== "NGN") return { status: "failed" };
    const { data, error } = await supabase.rpc("credit_payment", { p_reference: reference, p_paid_kobo: v.data.amount });
    if (error || !data?.ok) { console.log("credit_payment failed:", reference, error?.message || data?.error); return { status: "failed" }; }
    if (!data.already) onCredited?.(data.user_id, data.tokens, Number(data.total));
    return { status: "success", tokens: Number(data.tokens), total: Number(data.total) };
  }

  async function init(req, res) {
    const user = await authUser(req);
    if (!user) return json(res, 401, { error: "Please log in again." });
    let body; try { body = JSON.parse((await readBody(req)).toString() || "{}"); } catch { return json(res, 400, { error: "Bad request" }); }
    const { data: item, error } = await supabase.from("shop_items").select("id, price, stats, category, is_active")
      .eq("id", body.item_id).maybeSingle();
    if (error || !item || item.category !== "topup" || !item.is_active) return json(res, 400, { error: "That pack is not available." });
    const naira = Number(item.price) || 0;
    const tokens = (Number(item.stats?.t) || 0) + (Number(item.stats?.b) || 0);
    if (naira < 100 || tokens <= 0) return json(res, 400, { error: "That pack is not available." });   // Paystack NGN minimum is ₦100
    const reference = "tp_" + randomBytes(12).toString("hex");
    const amount_kobo = Math.round(naira * 100);
    const ins = await supabase.from("payments").insert({ reference, user_id: user.id, item_id: String(item.id), amount_kobo, tokens });
    if (ins.error) { console.log("payment insert failed:", ins.error.message); return json(res, 500, { error: "Could not start payment." }); }
    // where Paystack sends the player back to: GAME_URL, else the page's own origin if it is on our allow-list
    const origin = req.headers.origin;
    const back = process.env.GAME_URL || (origin && !ORIGINS.includes("*") && ORIGINS.includes(origin) ? origin : null);
    const email = user.email || `${user.id}@players.invalid`;
    const p = await paystack("/transaction/initialize", {
      method: "POST",
      body: JSON.stringify({ email, amount: amount_kobo, currency: "NGN", reference, ...(back ? { callback_url: back } : {}), metadata: { user_id: user.id, item_id: item.id } }),
    });
    if (!p.status) { console.log("paystack init failed:", p.message); return json(res, 502, { error: "Paystack could not start the payment." }); }
    json(res, 200, { url: p.data.authorization_url, reference });
  }

  async function verify(req, res, url) {
    const user = await authUser(req);
    if (!user) return json(res, 401, { error: "Please log in again." });
    const reference = url.searchParams.get("reference") || "";
    const { data: pay } = await supabase.from("payments").select("user_id, status, tokens").eq("reference", reference).maybeSingle();
    if (!pay || pay.user_id !== user.id) return json(res, 404, { error: "Unknown payment." });
    if (pay.status === "success") {
      const { data: prof } = await supabase.from("profiles").select("coins").eq("id", user.id).single();
      return json(res, 200, { status: "success", tokens: Number(pay.tokens), total: Number(prof?.coins) });
    }
    json(res, 200, await settle(reference));
  }

  async function webhook(req, res) {
    const raw = await readBody(req);
    const sig = String(req.headers["x-paystack-signature"] || "");
    const expect = createHmac("sha512", SECRET).update(raw).digest("hex");
    const a = Buffer.from(sig), b = Buffer.from(expect);
    if (a.length !== b.length || !timingSafeEqual(a, b)) { res.writeHead(401); return res.end(); }
    try {
      const ev = JSON.parse(raw.toString());
      if (ev.event === "charge.success" && ev.data?.reference) await settle(ev.data.reference);
    } catch (e) { console.log("webhook error:", e.message); }
    res.writeHead(200); res.end();   // always 200 once the signature is valid, so Paystack stops retrying
  }

  // returns true if the request was a /paystack route
  return async function handle(req, res) {
    const url = new URL(req.url, "http://x");
    if (!url.pathname.startsWith("/paystack/")) return false;
    cors(req, res);
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return true; }
    try {
      if (!SECRET) json(res, 503, { error: "Payments are not set up yet." });
      else if (url.pathname === "/paystack/init" && req.method === "POST") await init(req, res);
      else if (url.pathname === "/paystack/verify" && req.method === "GET") await verify(req, res, url);
      else if (url.pathname === "/paystack/webhook" && req.method === "POST") await webhook(req, res);
      else json(res, 404, { error: "Not found" });
    } catch (e) {
      console.log("paystack route error:", e.message);
      if (!res.headersSent) json(res, 500, { error: "Server error" });
    }
    return true;
  };
}