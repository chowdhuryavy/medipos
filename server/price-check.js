// Server-side price check. Before a sale is saved, the till sends its product lines here. The server reads each product's
// price list from the database and refuses the sale if a list price does not match the list, or a price is below the
// lowest allowed price. Service fees (recharge and wallet amounts) are typed by the cashier and are not checked here.
import { adminDb } from "./firebase-admin.js";
import { httpError } from "./errors.js";
import { staffActs } from "./till.js";

const TOLERANCE = 0.005;
const MAX_LINES = 300;

/** The list and lowest price for the unit a line is sold in. Packs have their own prices; the piece uses the product's. */
export function unitPriceOf(product, unitName, unitKey) {
  const packs = Array.isArray(product.packs) ? product.packs : [];
  const pack = packs.find((k) => k && k.name && Math.round(Number(k.size)) > 1 && String(k.name).trim() === String(unitName || "").trim());
  if (pack) {
    const price = Number(pack.price) || 0;
    return { price, minPrice: Number(pack.minPrice ?? price) || 0 };
  }
  if (unitKey !== "piece") return null;
  const price = Number(product.salePrice) || 0;
  return { price, minPrice: Number(product.minPrice ?? product.salePrice) || 0 };
}

export async function checkSalePrices(staff, body) {
  await staffActs(staff, "pos", "add");
  const lines = Array.isArray(body?.lines) ? body.lines : [];
  if (!lines.length) throw httpError(400, "The bill is empty.");
  if (lines.length > MAX_LINES) throw httpError(400, "This bill has too many lines to check at once.");
  const db = adminDb();
  const products = new Map();
  const problems = [];
  for (const l of lines) {
    if (l.kind === "service") continue;
    const name = String(l.name || "An item").slice(0, 80);
    const id = String(l.id || "");
    if (!id) { problems.push(`${name}: no product`); continue; }
    if (!(Number.isInteger(Number(l.qty)) && Number(l.qty) > 0)) { problems.push(`${name}: quantity must be a whole number above zero`); continue; }
    if (!products.has(id)) {
      const snap = await db.doc(`products/${id}`).get();
      products.set(id, snap.exists ? snap.data() : null);
    }
    const p = products.get(id);
    if (!p) { problems.push(`${name}: product not found`); continue; }
    const u = unitPriceOf(p, l.unit, l.unitKey);
    if (!u) { problems.push(`${p.name}: unit ${l.unit || ""} not found`); continue; }
    if (Math.abs((Number(l.listPrice) || 0) - u.price) > TOLERANCE) {
      problems.push(`${p.name}: the price list says ${u.price} per ${l.unit || "unit"}, not ${l.listPrice}`);
    }
    if ((Number(l.price) || 0) < u.minPrice - TOLERANCE) {
      problems.push(`${p.name}: cannot be sold below ${u.minPrice} per ${l.unit || "unit"}`);
    }
  }
  if (problems.length) throw httpError(409, `Some prices do not match the price list. Refresh the page and try again.\n${problems.join("\n")}`);
  return { ok: true, checked: lines.length };
}
