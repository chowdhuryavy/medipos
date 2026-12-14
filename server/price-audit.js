import { shopZone } from "../js/timezones.js";
// Daily check of yesterday's sales (runs from the Vercel cron, once per shop day). The till works in the browser,
// so the database cannot refuse a sale priced below the lowest price or a discount above the cashier limit that has
// no administrator approval. This check finds those sales the same day and tells the administrators.
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin.js";
import { localNow } from "./report-job.js";

const TOLERANCE = 0.005;

/** The lowest price allowed for the unit a line was sold in. Packs have their own lowest price. */
function lowestPrice(product, item) {
  const packs = Array.isArray(product.packs) ? product.packs : [];
  const pack = packs.find((k) => k && k.name && String(k.name).trim() === String(item.unit || "").trim());
  if (pack) return Number(pack.minPrice ?? pack.price) || 0;
  return Number(product.minPrice ?? product.salePrice) || 0;
}

function previousDay(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function notifyAdmins(title, body) {
  await adminDb().collection("notifications").add({
    roles: ["admin"], title: title.slice(0, 160), body: body.slice(0, 400), kind: "report", link: "admin",
    readBy: [], createdBy: "system", createdAt: new Date(),
  }).catch(() => {});
}

export async function runPriceAudit(now = new Date()) {
  const db = adminDb();
  const general = (await db.doc("settings/general").get()).data() || {};
  const today = localNow(now, shopZone(general)).date;
  const day = previousDay(today);
  const state = db.doc("settings/priceAudit");
  if ((await state.get()).data()?.lastDay === day) return { skipped: "already checked", day };

  const maxDiscount = Number(general.maxDiscountPct);
  const limit = Number.isFinite(maxDiscount) ? maxDiscount : 100;
  const sales = await db.collection("sales").where("date", "==", day).get();
  const products = new Map();
  const problems = [];

  for (const sDoc of sales.docs) {
    const s = sDoc.data();
    if (s.status === "voided") continue;
    if (Number(s.discountPct) > limit && !s.approvalId) {
      problems.push(`${s.invoiceNo || sDoc.id}: discount ${s.discountPct}% with no approval`);
    }
    for (const item of s.items || []) {
      if (item.kind === "service" || !item.productId) continue;
      if (!products.has(item.productId)) {
        const ps = await db.doc(`products/${item.productId}`).get();
        products.set(item.productId, ps.exists ? ps.data() : null);
      }
      const product = products.get(item.productId);
      if (!product) continue;
      const floor = lowestPrice(product, item);
      if (floor > 0 && Number(item.price) < floor - TOLERANCE) {
        problems.push(`${s.invoiceNo || sDoc.id}: ${item.name || product.name} sold at ${Number(item.price).toFixed(2)}, lowest is ${floor.toFixed(2)}`);
      }
    }
  }

  await state.set({ lastDay: day, lastRunAt: FieldValue.serverTimestamp(), lastCount: problems.length }, { merge: true });
  if (problems.length) {
    await notifyAdmins(`Price check: ${problems.length} sale${problems.length === 1 ? "" : "s"} to review (${day})`,
      problems.slice(0, 10).join("; ") + (problems.length > 10 ? `; and ${problems.length - 10} more` : ""));
  }
  return { day, checked: sales.size, flagged: problems.length, problems: problems.slice(0, 50) };
}
