// Alerts: sales and returns that need a look. Lists voided sales, returns and voids, and discounts at or above a chosen level.
// Read-only. Anything to act on is handled in Bills, Returns or Partners.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon, money, todayISO } from "../core.js";
import { daysAgoISO } from "../sales-rate.js";

export function classify(sale, threshold) {
  const out = [];
  if (sale.status === "voided") out.push("Voided sale");
  if ((Number(sale.discountPct) || 0) >= threshold) out.push(`Discount ${sale.discountPct}%`);
  return out;
}

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("alert")} Alerts</h3></header>
      <p class="muted small">Things to check: voided sales, returns, and large discounts. Nothing here changes a sale.</p>
      <div class="form-grid">
        <label>From<input id="al-from" type="date" value="${daysAgoISO(7)}" /></label>
        <label>Flag discounts from (%)<input id="al-pct" type="number" min="0" max="100" step="1" value="10" inputmode="numeric" /></label>
      </div>
      <div id="al-out"><div class="skeleton"></div></div>
    </section>`;

  const run = async () => {
    const from = el.querySelector("#al-from").value || daysAgoISO(7);
    const threshold = Number(el.querySelector("#al-pct").value) || 0;
    el.querySelector("#al-out").innerHTML = `<div class="skeleton"></div>`;
    const [sales, returns] = await Promise.all([
      getDocs(query(collection(db, "sales"), where("date", ">=", from))),
      getDocs(query(collection(db, "returns"), where("date", ">=", from))),
    ]);
    const rows = [];
    sales.forEach((d) => {
      const s = d.data();
      const flags = classify(s, threshold);
      if (flags.length) rows.push({ when: s.date, ref: s.invoiceNo || d.id, who: s.cashier || "", flags, amount: s.total });
    });
    returns.forEach((d) => {
      const r = d.data();
      rows.push({ when: r.date, ref: r.invoiceNo || d.id, who: r.staffName || "", flags: [r.type === "void" ? "Void recorded" : "Return recorded"], amount: r.total });
    });
    rows.sort((a, b) => (a.when < b.when ? 1 : -1));
    el.querySelector("#al-out").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Date</th><th>Reference</th><th>Staff</th><th>Why flagged</th><th class="r">Amount</th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr>
            <td data-label="Date">${esc(r.when)}</td>
            <td data-label="Reference">${esc(r.ref)}</td>
            <td data-label="Staff">${esc(r.who)}</td>
            <td data-label="Why flagged">${r.flags.map((f) => `<span class="badge warn">${esc(f)}</span>`).join(" ")}</td>
            <td data-label="Amount" class="r">${money(r.amount || 0)}</td>
          </tr>`).join("") || `<tr><td colspan="5" class="muted center">Nothing to check in this period.</td></tr>`}</tbody>
      </table></div>`;
  };
  el.querySelector("#al-from").addEventListener("change", run);
  el.querySelector("#al-pct").addEventListener("change", run);
  await run();
}
