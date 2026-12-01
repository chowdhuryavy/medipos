// Tax summary tab: VAT collected (output, account 2100) and VAT paid (input, account 1300) by month.
// Net payable is output minus input. Check the return format with your accountant before filing.
import { todayISO, money, esc, downloadCSV } from "../core.js";
import { journalBetween, monthsBack, monthLabel, monthRange, naturalAmount } from "./shared.js";

export async function viewTaxSummary(body) {

  const months = monthsBack(12);
  const [from] = monthRange(months[0]);
  const to = todayISO();
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Tax summary</h3><div class="grow"></div>
        <button class="btn ghost sm" id="tx-csv" type="button">Download CSV</button></div>
      <p class="muted small">VAT by month for the last 12 months. Output VAT is account 2100; input VAT is account 1300.</p>
      <div class="table-wrap" id="tx-out"><div class="skeleton"></div></div>
    </section>`;
  const vouchers = await journalBetween(from, to);
  const rows = new Map(months.map((m) => [m, { out: 0, inp: 0 }]));
  for (const v of vouchers) {
    const key = String(v.date || "").slice(0, 7);
    if (!rows.has(key)) continue;
    for (const l of v.lines || []) {
      const debit = Number(l.debit) || 0, credit = Number(l.credit) || 0;
      if (l.account === "2100") rows.get(key).out += naturalAmount("liability", debit, credit);
      if (l.account === "1300") rows.get(key).inp += naturalAmount("asset", debit, credit);
    }
  }
  const total = months.reduce((s, m) => ({ out: s.out + rows.get(m).out, inp: s.inp + rows.get(m).inp }), { out: 0, inp: 0 });
  const net = (r) => r.out - r.inp;
  body.querySelector("#tx-out").innerHTML = `
    <table class="stack-mobile">
      <thead><tr><th>Month</th><th class="r">Output VAT</th><th class="r">Input VAT</th><th class="r">Net payable</th></tr></thead>
      <tbody>${months.map((m) => { const r = rows.get(m); return `<tr>
          <td data-label="Month">${esc(monthLabel(m))}</td><td data-label="Output VAT" class="r">${money(r.out)}</td>
          <td data-label="Input VAT" class="r">${money(r.inp)}</td><td data-label="Net payable" class="r"><strong>${money(net(r))}</strong></td></tr>`; }).join("")}
      </tbody>
      <tfoot><tr><th>Total</th><th class="r">${money(total.out)}</th><th class="r">${money(total.inp)}</th><th class="r">${money(net(total))}</th></tr></tfoot>
    </table>`;
  body.querySelector("#tx-csv").addEventListener("click", () => {
    const out = [["Month", "Output VAT", "Input VAT", "Net payable"]];
    months.forEach((m) => { const r = rows.get(m); out.push([m, r.out, r.inp, net(r)]); });
    downloadCSV(`tax-summary-${todayISO()}.csv`, out);
  });
}
