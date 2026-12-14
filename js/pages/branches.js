// Branches: a report of sales for a period, split by branch. Each sale records the branch of the cashier who made it.
// Branches are set on each staff profile in Administration → Staff accounts. Sales made before that were set show under the shop name.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon, money, settings, emptyNote } from "../core.js";
import { daysAgoISO } from "../sales-rate.js";

/** Sales and cash per branch. Voided sales are left out. Pure so it can be checked without the database. */
export function groupByBranch(sales, fallback) {
  const map = new Map();
  for (const s of sales) {
    if (s.status === "voided") continue;
    const b = s.branch || fallback || "Main";
    if (!map.has(b)) map.set(b, { branch: b, count: 0, total: 0, credit: 0 });
    const g = map.get(b);
    g.count++;
    g.total += Number(s.total) || 0;
    g.credit += (s.payments || []).filter((p) => p.key === "credit").reduce((a, p) => a + (Number(p.amount) || 0), 0);
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  return [...map.values()].map((g) => ({ ...g, total: r2(g.total), credit: r2(g.credit) })).sort((a, b) => b.total - a.total);
}

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("partners")} Branches</h3></header>
      <div class="form-grid"><label>From<input id="br-from" type="date" value="${daysAgoISO(30)}" /></label></div>
      <div id="br-out"><div class="skeleton"></div></div>
      <p class="muted small">To change who works in which branch, open Administration → Staff accounts and set Branch on the person's profile.</p>
    </section>`;
  const shop = settings.shopName || "Main";

  const paintSales = async () => {
    const from = el.querySelector("#br-from").value || daysAgoISO(30);
    el.querySelector("#br-out").innerHTML = `<div class="skeleton"></div>`;
    const snap = await getDocs(query(collection(db, "sales"), where("date", ">=", from)));
    const rows = groupByBranch(snap.docs.map((d) => d.data()), shop);
    if (!rows.length) {
      el.querySelector("#br-out").innerHTML = emptyNote("No sales in this period", "Each branch's sales appear here once they are recorded. Move the start date back to look further.");
      return;
    }
    el.querySelector("#br-out").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Branch</th><th class="r">Sales</th><th class="r">Total</th><th class="r">On account</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td data-label="Branch"><strong>${esc(r.branch)}</strong></td><td data-label="Sales" class="r">${r.count}</td><td data-label="Total" class="r">${money(r.total)}</td><td data-label="On account" class="r">${money(r.credit)}</td></tr>`).join("") || `<tr><td colspan="4" class="muted center">No sales in this period.</td></tr>`}</tbody>
      </table></div>`;
  };

  el.querySelector("#br-from").addEventListener("change", paintSales);
  await paintSales();
}
