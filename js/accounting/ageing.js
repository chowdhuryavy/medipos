// Ageing tab: receivables (account 1100) and payables (account 2000) split into age buckets.
// Each receipt or payment settles the oldest open invoices first (first in, first out).
// Balances are per control account: the journal lines do not carry a customer or supplier.
import { todayISO, money, esc, icon } from "../core.js";
import { loadAccounts, journalBetween, dayDiff, moneyCell } from "./shared.js";

const BUCKETS = [["0–30 days", 0, 30], ["31–60 days", 31, 60], ["61–90 days", 61, 90], ["Over 90 days", 91, Infinity]];

// Open invoices after FIFO settlement. sign +1 when invoices are debits (receivables), -1 when credits (payables).
export function openInvoices(lines, sign, asOf) {
  const queue = [];
  for (const l of lines) {
    if (l.date > asOf) break;
    const amt = sign * l.amt;
    if (amt > 0) queue.push({ date: l.date, jvNo: l.jvNo, memo: l.memo, amount: amt });
    else {
      let pay = -amt;
      while (pay > 0.004 && queue.length) {
        const take = Math.min(pay, queue[0].amount);
        queue[0].amount = Math.round((queue[0].amount - take) * 100) / 100;
        pay = Math.round((pay - take) * 100) / 100;
        if (queue[0].amount <= 0.004) queue.shift();
      }
    }
  }
  return queue;
}

export function bucketOf(days) {
  const hit = BUCKETS.find(([, from, to]) => days >= from && days <= to);
  return hit ? hit[0] : BUCKETS[BUCKETS.length - 1][0];
}

export async function viewAgeing(body) {
  const accounts = await loadAccounts();
  const nameOf = new Map(accounts.map((a) => [a.code, a.name]));
  const controls = [
    { code: "1100", label: "Receivables (customers)", sign: 1 },
    { code: "2000", label: "Payables (suppliers)", sign: -1 },
  ];
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Ageing</h3><div class="grow"></div>
        <label class="inline">As of<input type="date" id="ag-asof" value="${todayISO()}" /></label>
        <button class="btn primary" id="ag-run" type="button">${icon("reports")}<span>Show</span></button>
      </div>
      <div class="tabs" role="tablist" id="ag-which">${controls.map((c, i) => `<button class="tab ${i === 0 ? "active" : ""}" data-code="${c.code}" type="button">${esc(c.label)}</button>`).join("")}</div>
      <div id="ag-out"><div class="skeleton"></div></div>
    </section>`;

  let current = controls[0].code;
  const run = async () => {
    const asOf = body.querySelector("#ag-asof").value || todayISO();
    const control = controls.find((c) => c.code === current);
    body.querySelector("#ag-out").innerHTML = `<div class="skeleton"></div>`;
    const vouchers = await journalBetween("0000-01-01", asOf, 10000);
    const lines = [];
    for (const v of vouchers) for (const l of v.lines || []) {
      if (l.account !== control.code) continue;
      lines.push({ date: v.date, jvNo: v.jvNo || "", memo: v.memo || "", amt: (Number(l.debit) || 0) - (Number(l.credit) || 0) });
    }
    lines.sort((a, b) => a.date.localeCompare(b.date));
    const open = openInvoices(lines, control.sign, asOf);
    const totals = Object.fromEntries(BUCKETS.map(([label]) => [label, 0]));
    const rows = open.map((o) => ({ ...o, days: Math.max(0, dayDiff(asOf, o.date)) }));
    rows.forEach((r) => { totals[bucketOf(r.days)] += r.amount; });
    const total = rows.reduce((s, r) => s + r.amount, 0);
    body.querySelector("#ag-out").innerHTML = `
      <div class="kpi-grid journal-kpis">
        ${BUCKETS.map(([label]) => `<div class="kpi"><div><small>${esc(label)}</small><strong>${money(totals[label])}</strong></div></div>`).join("")}
        <div class="kpi"><div><small>Total open</small><strong>${money(total)}</strong><small>${esc(control.code)} · ${esc(nameOf.get(control.code) || "")}</small></div></div>
      </div>
      <table class="stack-mobile">
        <thead><tr><th>Invoice date</th><th>Voucher</th><th>Narration</th><th class="r">Days</th><th class="r">Open amount</th></tr></thead>
        <tbody>${rows.slice(0, 300).map((r) => `<tr>
            <td data-label="Invoice date">${esc(r.date)}</td><td data-label="Voucher">${esc(r.jvNo)}</td>
            <td data-label="Narration">${esc(r.memo)}</td><td data-label="Days" class="r">${r.days}</td>
            <td data-label="Open amount" class="r">${moneyCell(r.amount)}</td></tr>`).join("") || `<tr><td colspan="5" class="muted center">Nothing is open at this date.</td></tr>`}
        </tbody>
      </table>
      <p class="muted small">Ageing counts from the voucher date. Settlement is first in, first out across the control account.</p>`;
  };

  body.querySelector("#ag-which").addEventListener("click", (e) => {
    const b = e.target.closest("[data-code]");
    if (!b) return;
    current = b.dataset.code;
    body.querySelectorAll("#ag-which .tab").forEach((t) => t.classList.toggle("active", t === b));
    run();
  });
  body.querySelector("#ag-run").addEventListener("click", run);
  body.querySelector("#ag-asof").addEventListener("change", run);
  run();
}
