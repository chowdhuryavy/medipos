import { adminDb } from "../server/firebase-admin.js";

// Serves the shop logo as a real image so it can appear inside emails.
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();
  try {
    const b = (await adminDb().doc("branding/public").get()).data() || {};
    // The phone icon (?icon=1) must be a PNG: use the 180 px icon when it was saved, else the logo if it is a PNG.
    const png = (v) => String(v || "").match(/^data:(image\/png);base64,(.+)$/);
    const m = req.query?.favicon
      ? (png(b.favicon32Png) || png(b.iconPng) || png(b.logoUrl))
      : req.query?.icon
      ? (png(b.iconPng) || png(b.logoUrl))
      : String(b.logoUrl || "").match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
    if (!m) return res.status(404).end();
    const bytes = Buffer.from(m[2], "base64");
    res.setHeader("Content-Type", m[1]);
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.status(200).send(bytes);
  } catch (err) {
    console.error(err);
    return res.status(500).end();
  }
}
