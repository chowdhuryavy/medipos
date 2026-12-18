import { adminAuth, adminDb } from "./firebase-admin.js";

import { HttpError, httpError } from "./errors.js";
export { HttpError, httpError };

/** Wraps an endpoint: POST only, JSON in/out, no internal error details leak to the browser. */
export function handle(fn) {
  return async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });
    try {
      const out = await fn(req);
      return res.status(200).json(out || { ok: true });
    } catch (err) {
      if (err instanceof HttpError || err.expose) return res.status(err.status || 500).json({ error: err.message, ...(err.data || {}) });
      console.error(err);
      return res.status(500).json({ error: "Something went wrong. Please try again." });
    }
  };
}

/** Requires a valid Firebase ID token from an active administrator who has already changed their password. */
/**
 * True when the super admin has switched this screen or button off for this person (settings/adminAccess).
 * The super admin is never restricted. Administration areas and modules apply to everyone; refused buttons to administrators.
 */
export async function switchedOff(profile, page, act) {
  if (profile?.superAdmin === true) return false;
  const ad = (await adminDb().doc("settings/adminAccess").get()).data() || {};
  if (String(page).startsWith("admin-") && ad.tabs?.[page] === false) return true;
  if (act !== "view" && (ad.modulesOff || []).includes(page)) return true;
  if (profile?.role === "admin" && (ad.denyActions?.[page] || []).includes(act)) return true;
  return false;
}

export async function requireAdmin(req, page = "", act = "view") {
  const m = String(req.headers.authorization || "").match(/^Bearer (.+)$/);
  if (!m) throw httpError(401, "Sign in first.");
  const decoded = await adminAuth().verifyIdToken(m[1]);
  const snap = await adminDb().doc(`users/${decoded.uid}`).get();
  const p = snap.data();
  // The super admin (the superAdmin flag, set in the console) counts as an administrator whatever the role name says.
  if (!p || p.active !== true || (p.role !== "admin" && p.superAdmin !== true)) throw httpError(403, "Administrators only.");
  if (p.mustChangePassword === true) throw httpError(403, "Change your password before continuing.");
  if (page && (await switchedOff(p, page, act))) throw httpError(403, "The super admin has switched this off for the shop.");
  return { uid: decoded.uid, name: p.name || decoded.email || "admin" };
}

/** Requires a valid Firebase ID token from any active staff member (used for the sign-in code). */
export async function requireStaff(req) {
  const m = String(req.headers.authorization || "").match(/^Bearer (.+)$/);
  if (!m) throw httpError(401, "Sign in first.");
  const decoded = await adminAuth().verifyIdToken(m[1]);
  const profile = (await adminDb().doc(`users/${decoded.uid}`).get()).data();
  if (!profile || profile.active !== true) throw httpError(403, "This account is not active.");
  return { uid: decoded.uid, email: decoded.email || profile.email || "", profile };
}
