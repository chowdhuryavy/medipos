// VAT summary for a period: output VAT on sales (less VAT on returns and voids) and input VAT on purchases.
// Reads the saved documents only; the rates are the ones stored on each sale and purchase line.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon, money, todayISO } from "../core.js";

const firstOfMonth = () => todayISO().slice(0, 8) + "01";

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("reports")} VAT summary</h3></header>
      <div class="form-grid">
        <label>From<input id="vat-from" type="date" value="${firstOfMonth()}" /></label>
        <label>To<input id="vat-to" type="date" value="${todayISO()}" /></label>
      </div>
      <div class="form-actions"><button class="btn primary" id="vat-run" type="button">${icon("reports")}<span>Show summary</span></button></div>
      <div id="vat-out"></div>
    </section>`;

  const run = async () => {
    const from = el.querySelector("#vat-from").value, to = el.querySelector("#vat-to").value;
    if (!from || !to || from > to) return;
    el.querySelector("#vat-out").innerHTML = `<div class="skeleton"></div>`;
    const [sales, returns, purchases] = await Promise.all([
      getDocs(query(collection(db, "sales"), where("date", ">=", from), where("date", "<=", to))),
      getDocs(query(collection(db, "returns"), where("date", ">=", from), where("date", "<=", to))),
      getDocs(query(collection(db, "purchases"), where("date", ">=", from), where("date", "<=", to))),
    ]);
    let outNet = 0, outVat = 0, saleCount = 0;
    sales.forEach((d) => {
      const s = d.data();
      if (s.status === "voided") return;
      saleCount++; outNet += Number(s.net) || 0; outVat += Number(s.vat) || 0;
    });
    let backNet = 0, backVat = 0;
    returns.forEach((d) => { const r = d.data(); backNet += Number(r.net) || 0; backVat += Number(r.vat) || 0; });
    let inNet = 0, inVat = 0, purCount = 0;
    purchases.forEach((d) => { const p = d.data(); purCount++; inNet += Number(p.net) || 0; inVat += Number(p.vat) || 0; });
    const r2 = (n) => Math.round(n * 100) / 100;
    const outputVat = r2(outVat - backVat), inputVat = r2(inVat), payable = r2(outputVat - inputVat);
    el.querySelector("#vat-out").innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr><th>Item</th><th class="r">Net</th><th class="r">VAT</th></tr></thead>
        <tbody>
          <tr><td>Sales (${saleCount} sales, voids excluded)</td><td class="r">${money(outNet)}</td><td class="r">${money(outVat)}</td></tr>
          <tr><td>Less returns and credit notes (${returns.size})</td><td class="r">${money(-backNet)}</td><td class="r">${money(-backVat)}</td></tr>
          <tr><td><strong>Output VAT</strong></td><td></td><td class="r"><strong>${money(outputVat)}</strong></td></tr>
          <tr><td>Purchases (${purCount} invoices)</td><td class="r">${money(inNet)}</td><td class="r">${money(inVat)}</td></tr>
          <tr><td><strong>Input VAT</strong></td><td></td><td class="r"><strong>${money(inputVat)}</strong></td></tr>
          <tr class="total"><td><strong>${payable >= 0 ? "VAT to pay" : "VAT to claim"}</strong></td><td></td><td class="r"><strong>${money(Math.abs(payable))}</strong></td></tr>
        </tbody>
      </table></div>
      <p class="muted small">Check the figures with your accountant before filing. Items on sales and purchases are taken as saved.</p>`;
  };
  el.querySelector("#vat-run").addEventListener("click", run);
  run();
}
