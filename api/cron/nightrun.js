import { timingSafeEqual } from "node:crypto";
import { runAutoNightRun } from "../../server/nightclose.js";

// Called every few minutes by an outside scheduler (the free Vercel plan allows only one daily cron).
// It runs only the automatic night run, so the daily emails, backups and WhatsApp jobs are not repeated.
// Vercel and the scheduler send "Authorization: Bearer <CRON_SECRET>", so nobody else can trigger it.
export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  const given = Buffer.from(String(req.headers.authorization || ""));
  const want = Buffer.from(`Bearer ${secret || ""}`);
  if (!secret || given.length !== want.length || !timingSafeEqual(given, want)) {
    return res.status(401).json({ error: "Not allowed." });
  }
  try {
    const nightRun = await runAutoNightRun(new Date());
    return res.status(200).json({ ok: true, nightRun });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "The automatic night run could not run. Check the server logs." });
  }
}
