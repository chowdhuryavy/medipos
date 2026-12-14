import { timingSafeEqual } from "node:crypto";
import { runDueSchedules } from "../../server/report-job.js";
import { runDueBackup } from "../../server/backup-job.js";
import { runBillCopies } from "../../server/bill-copy.js";
import { runDailyWhatsApp } from "../../server/whatsapp.js";
import { runPriceAudit } from "../../server/price-audit.js";
import { runAutoNightRun } from "../../server/nightclose.js";

// Called by Vercel Cron. Vercel sends "Authorization: Bearer <CRON_SECRET>", so nobody else can trigger it.
export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  const given = Buffer.from(String(req.headers.authorization || ""));
  const want = Buffer.from(`Bearer ${secret || ""}`);
  if (!secret || given.length !== want.length || !timingSafeEqual(given, want)) {
    return res.status(401).json({ error: "Not allowed." });
  }
  try {
    // The frequent outside scheduler calls this with ?only=nightrun: it runs only the automatic night run,
    // so the daily emails, backups and WhatsApp jobs are not repeated every few minutes.
    if (req.query?.only === "nightrun") {
      return res.status(200).json({ ok: true, nightRun: await runAutoNightRun(new Date()) });
    }
    const nightRun = await runAutoNightRun(new Date()).catch((err) => ({ error: err.message }));
    const results = await runDueSchedules(new Date());
    const backup = await runDueBackup(new Date());
    // A failure here (for example a missing Firestore index) must not stop the WhatsApp and price jobs below.
    const bills = await runBillCopies().catch((err) => ({ error: err.message }));
    const whatsapp = await runDailyWhatsApp(new Date()).catch((err) => ({ error: err.message }));
    const priceAudit = await runPriceAudit(new Date()).catch((err) => ({ error: err.message }));
    return res.status(200).json({ ok: true, nightRun, ran: results.length, results, backup, bills, whatsapp, priceAudit });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Scheduled reports could not run. Check the server logs." });
  }
}
