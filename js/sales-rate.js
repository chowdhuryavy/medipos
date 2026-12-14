// Average units sold per day for each product over the last N days, from the till's sales. Used by Reorder and Expiry actions.
// Sales are read once per screen opening; nothing is kept in the browser.
import { db, collection, getDocs, query, where } from "./firebase.js";
import { todayISO } from "./core.js";

/** The date N days before today, as yyyy-mm-dd (local calendar). */
export function daysAgoISO(n) {
  const d = new Date(`${todayISO()}T00:00:00`);
  d.setDate(d.getDate() - n);
  return d.toLocaleDateString("en-CA");
}

/** Whole days from today to a yyyy-mm-dd date. Negative means the date has passed. */
export const daysUntil = (iso) => Math.round((new Date(`${iso}T00:00:00`) - new Date(`${todayISO()}T00:00:00`)) / 86400000);

/** Map of productId → average pieces sold per day over the last `days` days. Voided sales are not counted. */
export async function salesRates(days) {
  const snap = await getDocs(query(collection(db, "sales"), where("date", ">=", daysAgoISO(days))));
  const pieces = new Map();
  snap.forEach((d) => {
    const s = d.data();
    if (s.status === "voided") return;
    for (const it of s.items || []) {
      if (!it.productId || it.kind === "service") continue;
      pieces.set(it.productId, (pieces.get(it.productId) || 0) + (Number(it.pieces) || 0));
    }
  });
  const rates = new Map();
  for (const [id, total] of pieces) rates.set(id, total / days);
  return rates;
}
