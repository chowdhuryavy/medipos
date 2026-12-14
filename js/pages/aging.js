// Customer aging: what each customer owes on account, split by how old the unpaid sales are.
// Receipts are applied to the oldest sales first. Looks back one year; receipts older than that are not counted.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon, money, todayISO } from "../core.js";
import { daysAgoISO } from "../sales-rate.js";
import { allocate, BUCKETS } from "../aging-calc.js";

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("reports")} Customer aging</h3></header>
      <p class="muted small">Unpaid sales on account, oldest first. Receipts are matched to the oldest sales. Looks back one year.</p>
      <div class="form-grid"><label>As of<input id="ag-asof" type="date" value="${todayISO()}" /></label></div>
      <div id="ag-body"><div class="skeleton"></div></div>
    </section>`;

  const from = daysAgoISO(365);
  const [custSnap, saleSnap, recSnap] = await Promise.all([
    getDocs(collection(db, "customers")),
    getDocs(query(collection(db, "sales"), where("date", ">=", from))),
    getDocs(query(collection(db, "customerReceipts"), where("date", ">=", from))),
  ]);
  const customers = custSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const salesBy = new Map();
  saleSnap.forEach((d) => {
    const s = d.data();
    if (!s.customerId) return;
    if (!salesBy.has(s.customerId)) salesBy.set(s.customerId, []);
    salesBy.get(s.customerId).push({ id: d.id, ...s });
  });
  const receiptsBy = new Map();
  recSnap.forEach((d) => {
    const r = d.data();
    receiptsBy.set(r.customerId, (receiptsBy.get(r.customerId) || 0) + (Number(r.amount) || 0));
  });

  const paint = () => {
    const asOf = el.querySelector("#ag-asof").value || todayISO();
    const rows = customers
      .map((c) => {
        const a = allocate(salesBy.get(c.id) || [], receiptsBy.get(c.id) || 0, asOf);
        return { c, a, balance: Number(c.balance) || 0 };
      })
      .filter((r) => r.a.openTotal > 0.005 || Math.abs(r.balance) > 0.005)
      .sort((x, y) => y.a.openTotal - x.a.openTotal);
    const totals = BUCKETS.map((_, i) => rows.reduce((s, r) => s + r.a.buckets[i], 0));
    el.querySelector("#ag-body").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Customer</th>${BUCKETS.map((b) => `<th class="r">${b} days</th>`).join("")}<th class="r">Open total</th><th class="r">Balance on record</th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr>
            <td data-label="Customer"><strong>${esc(r.c.name || "Customer")}</strong>${r.a.unallocated > 0.005 ? `<small class="muted block">Paid ${money(r.a.unallocated)} ahead</small>` : ""}</td>
            ${r.a.buckets.map((v, i) => `<td data-label="${BUCKETS[i]} days" class="r ${i >= 2 && v > 0 ? "danger" : ""}">${v > 0 ? money(v) : "—"}</td>`).join("")}
            <td data-label="Open total" class="r"><strong>${money(r.a.openTotal)}</strong></td>
            <td data-label="Balance on record" class="r ${Math.abs(r.balance - r.a.openTotal) > 0.005 ? "warn" : ""}">${money(r.balance)}</td>
          </tr>`).join("") || `<tr><td colspan="7" class="muted center">No customer owes money on account.</td></tr>`}</tbody>
        ${rows.length ? `<tfoot><tr><th>Total</th>${totals.map((t) => `<th class="r">${money(t)}</th>`).join("")}<th class="r">${money(totals.reduce((a, b) => a + b, 0))}</th><th></th></tr></tfoot>` : ""}
      </table></div>
      <p class="muted small">If "Balance on record" differs from "Open total", the customer's balance was changed outside the normal sales and receipts, or the sales are older than one year. Check the customer ledger before reminding them.</p>`;
  };
  el.querySelector("#ag-asof").addEventListener("change", paint);
  paint();
}
