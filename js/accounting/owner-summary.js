// Owner summary tab: one screen for the phone: today's sales and cash, till variance, stock alerts,
// money owed to and by the shop, and anything waiting for approval. Each figure needs its own permission;
// a figure you cannot read shows a dash instead of failing the whole page.
import { db, collection, getDocs, query, where, limit } from "../firebase.js";
import { esc, money, settings, icon, todayISO, localDateOf, round2 } from "../core.js";
import { shopNameFull } from "../branding.js";
import { dayDiff } from "./shared.js";

const safe = (p) => p.then((v) => v).catch(() => null);

export async function viewOwnerSummary(body) {
  body.innerHTML = `<section class="card"><div class="toolbar wrap"><h3>Owner summary</h3></div><div class="skeleton"></div></section>`;
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const [salesToday, shifts, products, batches, customers, suppliers, pending] = await Promise.all([
    safe(getDocs(query(collection(db, "sales"), where("createdAt", ">=", start), limit(1000)))),
    safe(getDocs(query(collection(db, "shifts"), limit(60)))),
    safe(getDocs(query(collection(db, "products"), limit(2000)))),
    safe(getDocs(query(collection(db, "batches"), where("remaining", ">", 0), limit(3000)))),
    safe(getDocs(query(collection(db, "customers"), limit(1000)))),
    safe(getDocs(query(collection(db, "suppliers"), limit(1000)))),
    safe(getDocs(query(collection(db, "approvals"), where("kind", "==", "journal"), where("status", "in", ["pending", "partly approved"]), limit(100)))),
  ]);

  const today = todayISO();
  const sales = salesToday ? salesToday.docs.map((d) => d.data()) : null;
  const salesTotal = sales ? round2(sales.reduce((s, x) => s + (Number(x.collect ?? x.total) || 0), 0)) : null;
  const cashToday = sales ? round2(sales.filter((x) => x.payment === "cash").reduce((s, x) => s + (Number(x.collect ?? x.total) || 0), 0)) : null;
  const shiftList = shifts ? shifts.docs.map((d) => d.data()) : null;
  const openShifts = shiftList ? shiftList.filter((s) => s.status === "open").length : null;
  const variance = shiftList ? round2(shiftList.filter((s) => s.status === "closed" && localDateOf(s.closedAt) === today)
    .reduce((s, x) => s + (Number(x.difference) || 0), 0)) : null;
  const productList = products ? products.docs.map((d) => d.data()) : null;
  const lowStock = productList ? productList.filter((p) => Number(p.reorderLevel) > 0 && (Number(p.stock) || 0) <= Number(p.reorderLevel)).length : null;
  const batchList = batches ? batches.docs.map((d) => d.data()).filter((b) => b.expiry) : null;
  const expiring = batchList ? batchList.filter((b) => { const d = dayDiff(b.expiry, today); return d >= 0 && d <= 30; }).length : null;
  const expired = batchList ? batchList.filter((b) => dayDiff(b.expiry, today) < 0).length : null;
  const owedToUs = customers ? round2(customers.docs.reduce((s, d) => s + (Number(d.data().balance) || 0), 0)) : null;
  const owedByUs = suppliers ? round2(suppliers.docs.reduce((s, d) => s + (Number(d.data().balance) || 0), 0)) : null;
  const waiting = pending ? pending.size : null;

  const card = (label, value, tone = "", note = "") => `<div class="owner-card ${tone}"><small>${esc(label)}</small><strong>${value === null ? "—" : value}</strong>${note ? `<span>${esc(note)}</span>` : ""}</div>`;
  const text = [
    `${shopNameFull(settings)} · ${today}`,
    `Sales today: ${salesTotal === null ? "—" : money(salesTotal)} (${sales ? sales.length : "—"} bills)`,
    `Cash today: ${cashToday === null ? "—" : money(cashToday)}`,
    `Till variance today: ${variance === null ? "—" : money(variance)}`,
    `Low stock items: ${lowStock === null ? "—" : lowStock}`,
    `Expiring within 30 days: ${expiring === null ? "—" : expiring} batch(es), expired: ${expired === null ? "—" : expired}`,
    `Owed to us: ${owedToUs === null ? "—" : money(owedToUs)} · We owe: ${owedByUs === null ? "—" : money(owedByUs)}`,
    `Waiting for approval: ${waiting === null ? "—" : waiting}`,
  ].join("\n");

  body.innerHTML = `
    <section class="card owner">
      <div class="toolbar wrap"><h3>Owner summary</h3><div class="grow"></div>
        <button class="btn ghost sm" id="os-refresh" type="button">Refresh</button></div>
      <p class="muted small">${esc(today)} · figures you cannot read show a dash.</p>
      <div class="owner-grid">
        ${card("Sales today", salesTotal === null ? null : money(salesTotal), "", sales ? `${sales.length} bill(s)` : "")}
        ${card("Cash today", cashToday === null ? null : money(cashToday))}
        ${card("Till variance today", variance === null ? null : money(variance), variance && variance < 0 ? "warn" : "")}
        ${card("Open shifts", openShifts)}
        ${card("Low stock", lowStock, lowStock ? "warn" : "", "at or below reorder level")}
        ${card("Expiring in 30 days", expiring, expiring ? "warn" : "", "batches")}
        ${card("Already expired", expired, expired ? "danger" : "", "batches still on hand")}
        ${card("Owed to us", owedToUs === null ? null : money(owedToUs), "", "customers")}
        ${card("We owe", owedByUs === null ? null : money(owedByUs), "", "suppliers")}
        ${card("Waiting for approval", waiting, waiting ? "warn" : "", "manual entries")}
      </div>
      <div class="form-actions"><button class="btn primary" id="os-share" type="button">${icon("send")}<span>Share on WhatsApp</span></button></div>
    </section>`;
  body.querySelector("#os-refresh").addEventListener("click", () => viewOwnerSummary(body));
  body.querySelector("#os-share").addEventListener("click", () => window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener"));
}
