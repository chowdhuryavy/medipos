// Customer aging: what each customer owes on account, split by how old the unpaid sales are.
// Receipts are applied to the oldest sales first. Looks back one year; receipts older than that are not counted.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon, money, todayISO, settings, emptyNote, downloadCSV } from "../core.js";
import { daysAgoISO } from "../sales-rate.js";
import { allocate, BUCKETS } from "../aging-calc.js";

const FILTERS = [["all", "All customers"], ["over60", "Over 60 days"], ["over90", "Over 90 days"], ["mismatch", "Balance differs"]];
const SORTS = [["owed", "Owed most"], ["oldest", "Oldest debt"], ["name", "Name"]];

/** Payment methods that count as "on account" (the method's credit flag), so renamed methods still age. */
export function creditKeysOf(paymentMethods) {
  const keys = (paymentMethods || []).filter((m) => m.credit).map((m) => m.key);
  return keys.length ? keys : ["credit"];
}

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("reports")} Customer aging</h3></header>
      <p class="muted small">Unpaid sales on account, oldest first. Receipts are matched to the oldest sales. Looks back one year. Tap a customer to see the open invoices.</p>
      <div class="form-grid"><label>As of<input id="ag-asof" type="date" value="${todayISO()}" /></label></div>
      <div id="ag-summary" class="stat-row"></div>
      <div class="list-tools">
        <input id="ag-q" type="search" placeholder="Search customer" aria-label="Search customer" />
        <select id="ag-sort" aria-label="Sort">${SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
        <button class="btn ghost sm" id="ag-csv" type="button">${icon("download")}<span>Export (CSV)</span></button>
      </div>
      <div class="fchip-row" id="ag-filters">${FILTERS.map(([v, l]) => `<button type="button" class="fchip ${v === "all" ? "active" : ""}" data-filter="${v}">${l} <b data-n="${v}"></b></button>`).join("")}</div>
      <div id="ag-body"><div class="skeleton"></div></div>
      <p class="muted small" id="ag-note"></p>
    </section>`;

  const creditKeys = creditKeysOf(settings.paymentMethods);
  const from = daysAgoISO(365);
  const [custSnap, saleSnap, recSnap] = await Promise.all([
    getDocs(collection(db, "customers")),
    getDocs(query(collection(db, "sales"), where("date", ">=", from))),
    getDocs(query(collection(db, "customerReceipts"), where("date", ">=", from))),
  ]);
  const customers = custSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const salesBy = new Map();
  let creditSales = 0;
  saleSnap.forEach((d) => {
    const s = d.data();
    if (!s.customerId) return;
    // Treat every on-account method as the "credit" payment the calculation reads.
    const payments = (s.payments || []).map((p) => ({ ...p, key: creditKeys.includes(p.key) ? "credit" : p.key }));
    if (payments.some((p) => p.key === "credit" && Number(p.amount) > 0)) creditSales++;
    if (!salesBy.has(s.customerId)) salesBy.set(s.customerId, []);
    salesBy.get(s.customerId).push({ id: d.id, ...s, payments });
  });
  const receiptsBy = new Map();
  recSnap.forEach((d) => {
    const r = d.data();
    receiptsBy.set(r.customerId, (receiptsBy.get(r.customerId) || 0) + (Number(r.amount) || 0));
  });
  const saleCount = saleSnap.size;
  let filter = "all";

  const compute = (asOf) => customers
    .map((c) => {
      const a = allocate(salesBy.get(c.id) || [], receiptsBy.get(c.id) || 0, asOf);
      const balance = Number(c.balance) || 0;
      const oldest = a.open.reduce((m, o) => Math.max(m, o.days), 0);
      return { c, a, balance, oldest, mismatch: Math.abs(balance - a.openTotal) > 0.005 };
    })
    .filter((r) => r.a.openTotal > 0.005 || Math.abs(r.balance) > 0.005);

  const money2 = (v) => Math.round(v * 100) / 100;
  let lastRows = [];

  const paint = () => {
    const asOf = el.querySelector("#ag-asof").value || todayISO();
    const all = compute(asOf);
    const q = el.querySelector("#ag-q").value.trim().toLowerCase();
    const sort = el.querySelector("#ag-sort").value;
    const isOver = (r, d) => r.a.open.some((o) => o.days > d);
    const keep = (r) => {
      if (q && !String(r.c.name || "").toLowerCase().includes(q) && !String(r.c.phone || "").includes(q)) return false;
      if (filter === "over60") return isOver(r, 60);
      if (filter === "over90") return isOver(r, 90);
      if (filter === "mismatch") return r.mismatch;
      return true;
    };
    const rows = all.filter(keep).sort((x, y) => {
      if (sort === "oldest") return y.oldest - x.oldest;
      if (sort === "name") return String(x.c.name || "").localeCompare(String(y.c.name || ""));
      return y.a.openTotal - x.a.openTotal;
    });
    lastRows = rows;

    const totals = BUCKETS.map((_, i) => all.reduce((s, r) => s + r.a.buckets[i], 0));
    const grand = money2(totals.reduce((a, b) => a + b, 0));
    el.querySelector("#ag-summary").innerHTML = `
      <span class="badge">${all.length} owe money</span>
      <span class="badge danger">${money(totals[2] + totals[3])} over 60 days</span>
      <span class="badge warn">${money(grand)} open in total</span>`;
    const counts = { all: all.length, over60: all.filter((r) => isOver(r, 60)).length, over90: all.filter((r) => isOver(r, 90)).length, mismatch: all.filter((r) => r.mismatch).length };
    el.querySelectorAll("[data-n]").forEach((b) => { b.textContent = counts[b.dataset.n]; });
    el.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));

    if (!all.length) {
      el.querySelector("#ag-body").innerHTML = emptyNote(
        "No customer owes money on account",
        `Looked at ${saleCount} sales from the last year, ${creditSales} of them on account, and ${customers.length} customers on file. On-account methods: ${creditKeys.join(", ")}.`
      );
      el.querySelector("#ag-note").textContent = "";
      return;
    }
    el.querySelector("#ag-body").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Customer</th>${BUCKETS.map((b) => `<th class="r">${b} days</th>`).join("")}<th class="r">Open total</th><th class="r">Balance on record</th></tr></thead>
        <tbody>${rows.map((r) => `
          <tr class="ag-row" data-cust="${esc(r.c.id)}">
            <td data-label="Customer"><button type="button" class="linkish" data-toggle="${esc(r.c.id)}"><strong>${esc(r.c.name || "Customer")}</strong> <span class="muted small">${r.a.open.length} open</span></button>${r.a.unallocated > 0.005 ? `<small class="muted block">Paid ${money(r.a.unallocated)} ahead</small>` : ""}</td>
            ${r.a.buckets.map((v, i) => `<td data-label="${BUCKETS[i]} days" class="r ${i >= 2 && v > 0 ? "danger" : ""}">${v > 0 ? money(v) : "—"}</td>`).join("")}
            <td data-label="Open total" class="r"><strong>${money(r.a.openTotal)}</strong></td>
            <td data-label="Balance on record" class="r ${r.mismatch ? "warn" : ""}">${money(r.balance)}</td>
          </tr>
          <tr class="ag-detail" data-detail="${esc(r.c.id)}" hidden><td colspan="7">
            ${r.a.open.length ? `<table class="rp-table"><thead><tr><th>Invoice</th><th>Date</th><th class="r">Still owed</th><th class="r">Days</th><th>Age</th></tr></thead><tbody>${r.a.open.map((o) => `<tr><td>${esc(o.invoiceNo || o.id)}</td><td>${esc(o.date)}</td><td class="r">${money(o.due)}</td><td class="r">${o.days}</td><td>${BUCKETS[o.bucket]} days</td></tr>`).join("")}</tbody></table>` : `<p class="muted small">No open invoices in the last year.</p>`}
            <p class="small"><a href="#/partners">Open customer ledger to record a payment</a></p>
          </td></tr>`).join("") || `<tr><td colspan="7" class="muted center">Nothing matches this view.</td></tr>`}</tbody>
        ${rows.length ? `<tfoot><tr><th>Total</th>${totals.map((t) => `<th class="r">${money(t)}</th>`).join("")}<th class="r">${money(grand)}</th><th></th></tr></tfoot>` : ""}
      </table></div>`;
    el.querySelector("#ag-note").textContent = "If \"Balance on record\" differs from \"Open total\", the balance was changed outside normal sales and receipts, or the sales are older than one year. Check the customer ledger before collecting.";
  };

  el.querySelector("#ag-asof").addEventListener("change", paint);
  el.querySelector("#ag-q").addEventListener("input", paint);
  el.querySelector("#ag-sort").addEventListener("change", paint);
  el.querySelector("#ag-filters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    paint();
  });
  el.querySelector("#ag-body").addEventListener("click", (e) => {
    const t = e.target.closest("[data-toggle]");
    if (!t) return;
    const row = el.querySelector(`[data-detail="${t.dataset.toggle}"]`);
    if (row) row.hidden = !row.hidden;
  });
  el.querySelector("#ag-csv").addEventListener("click", () => {
    const asOf = el.querySelector("#ag-asof").value || todayISO();
    const out = [["Customer", "Phone", ...BUCKETS.map((b) => `${b} days`), "Open total", "Balance on record", "Mismatch"]];
    lastRows.forEach((r) => out.push([r.c.name || "", r.c.phone || "", ...r.a.buckets, r.a.openTotal, r.balance, r.mismatch ? "yes" : ""]));
    downloadCSV(`customer-aging-${asOf}.csv`, out);
  });
  paint();
}
