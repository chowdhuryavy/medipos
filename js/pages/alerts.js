// Alerts: things to check. Voided sales, returns and voids, large discounts, and cash shifts that do not balance.
// Read-only. Anything to act on is handled in Bills, Returns, Shift or Partners.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon, money, todayISO, emptyNote, downloadCSV } from "../core.js";
import { daysAgoISO } from "../sales-rate.js";

/** Discount as a percent of the sale: the percentage given, or the amount as a share of the subtotal. Pure. */
export function discountPercent(sale) {
  const pct = Number(sale.discountPct) || 0;
  if (pct > 0) return pct;
  const sub = Number(sale.subtotal) || 0;
  return sub > 0 ? ((Number(sale.discount) || 0) / sub) * 100 : 0;
}

/** Why a sale is flagged, if at all. Pure. */
export function classify(sale, threshold) {
  const out = [];
  if (sale.status === "voided") out.push("Voided sale");
  const pct = discountPercent(sale);
  if (pct > 0 && pct >= threshold) out.push(`Discount ${Math.round(pct * 10) / 10}%`);
  return out;
}

const FILTERS = [["all", "All"], ["voided", "Voided sales"], ["discount", "Discounts"], ["return", "Returns"], ["void", "Voids"], ["cash", "Cash differences"]];
const SORTS = [["newest", "Newest first"], ["amount", "Largest amount"]];

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("alert")} Alerts</h3></header>
      <p class="muted small">Things to check: voided sales, returns and voids, large discounts, and cash shifts that do not balance. Nothing here changes a sale.</p>
      <div class="form-grid">
        <label>From<input id="al-from" type="date" value="${daysAgoISO(30)}" /></label>
        <label>Flag discounts from (%)<input id="al-pct" type="number" min="0" max="100" step="1" value="10" inputmode="numeric" /></label>
      </div>
      <div class="fchip-row" id="al-periods">
        <button type="button" class="fchip" data-days="0">Today</button>
        <button type="button" class="fchip" data-days="7">7 days</button>
        <button type="button" class="fchip active" data-days="30">30 days</button>
        <button type="button" class="fchip" data-days="90">90 days</button>
      </div>
      <div class="list-tools">
        <input id="al-q" type="search" placeholder="Search reference or staff" aria-label="Search" />
        <select id="al-sort" aria-label="Sort">${SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
        <button class="btn ghost sm" id="al-csv" type="button">${icon("download")}<span>Export (CSV)</span></button>
      </div>
      <div class="fchip-row" id="al-filters">${FILTERS.map(([v, l]) => `<button type="button" class="fchip ${v === "all" ? "active" : ""}" data-filter="${v}">${l} <b data-n="${v}"></b></button>`).join("")}</div>
      <div id="al-out"><div class="skeleton"></div></div>
      <p class="muted small" id="al-checked"></p>
    </section>`;

  let filter = "all";
  let all = [];
  let checked = { sales: 0, returns: 0, shifts: 0 };

  const paint = () => {
    const threshold = Number(el.querySelector("#al-pct").value) || 0;
    const q = el.querySelector("#al-q").value.trim().toLowerCase();
    const sort = el.querySelector("#al-sort").value;
    // Re-flag the sales with the current discount level.
    const rows = all.map((r) => (r.kind === "sale" ? { ...r, flags: classify(r.sale, threshold) } : r))
      .filter((r) => r.kind !== "sale" || r.flags.length);
    const flagged = rows.map((r) => ({ ...r, cat: catOf(r) }));
    const counts = { all: flagged.length };
    for (const [v] of FILTERS) if (v !== "all") counts[v] = flagged.filter((r) => r.cat === v).length;
    el.querySelectorAll("[data-n]").forEach((b) => { b.textContent = counts[b.dataset.n]; });
    el.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));

    const list = flagged
      .filter((r) => (filter === "all" || r.cat === filter) && (!q || `${r.ref} ${r.who}`.toLowerCase().includes(q)))
      .sort((a, b) => (sort === "amount" ? (b.amount || 0) - (a.amount || 0) : a.when < b.when ? 1 : a.when > b.when ? -1 : 0));
    el._alertRows = list;
    el.querySelector("#al-out").innerHTML = list.length ? `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Date</th><th>Reference</th><th>Staff</th><th>Why flagged</th><th class="r">Amount</th></tr></thead>
        <tbody>${list.map((r) => `
          <tr>
            <td data-label="Date">${esc(r.when)}</td>
            <td data-label="Reference">${esc(r.ref)}</td>
            <td data-label="Staff">${esc(r.who)}</td>
            <td data-label="Why flagged">${r.flags.map((f) => `<span class="badge ${r.cat === "cash" ? "danger" : "warn"}">${esc(f)}</span>`).join(" ")}</td>
            <td data-label="Amount" class="r">${r.amount === null ? "—" : money(r.amount || 0)}</td>
          </tr>`).join("")}</tbody>
      </table></div>` : emptyNote("Nothing to check", `In the period from ${esc(el.querySelector("#al-from").value)}, looked at ${checked.sales} sales, ${checked.returns} returns and voids, and ${checked.shifts} cash shifts. Widen the period or lower the discount level to see more.`);
    el.querySelector("#al-checked").textContent = `Checked ${checked.sales} sales, ${checked.returns} returns and voids, and ${checked.shifts} cash shifts from ${el.querySelector("#al-from").value} to today.`;
  };

  const catOf = (r) => {
    if (r.kind === "cash") return "cash";
    if (r.kind === "return") return r.isVoid ? "void" : "return";
    return r.flags.some((f) => f.startsWith("Voided")) ? "voided" : "discount";
  };

  const load = async () => {
    const from = el.querySelector("#al-from").value || daysAgoISO(30);
    el.querySelector("#al-out").innerHTML = `<div class="skeleton"></div>`;
    const [sales, returns, shifts] = await Promise.all([
      getDocs(query(collection(db, "sales"), where("date", ">=", from))),
      getDocs(query(collection(db, "returns"), where("date", ">=", from))),
      getDocs(query(collection(db, "shifts"), where("date", ">=", from))).catch(() => ({ docs: [], forEach() {} })),
    ]);
    checked = { sales: sales.size, returns: returns.size, shifts: shifts.docs.length };
    all = [];
    sales.forEach((d) => {
      const s = d.data();
      all.push({ kind: "sale", sale: s, when: s.date, ref: s.invoiceNo || d.id, who: s.cashier || "", amount: Number(s.total) || 0 });
    });
    returns.forEach((d) => {
      const r = d.data();
      all.push({ kind: "return", isVoid: r.type === "void", when: r.date, ref: r.invoiceNo || d.id, who: r.staffName || "", amount: Number(r.total) || 0, flags: [r.type === "void" ? "Void recorded" : "Return recorded"] });
    });
    shifts.docs.forEach((d) => {
      const x = d.data();
      const diff = Number(x.difference) || 0;
      if (diff !== 0) all.push({ kind: "cash", when: x.date, ref: `Shift ${d.id.slice(0, 6)}`, who: x.openedBy || "", amount: diff, flags: [`Cash ${diff > 0 ? "over" : "short"} ${money(Math.abs(diff))}`] });
    });
    paint();
  };

  el.querySelector("#al-periods").addEventListener("click", (e) => {
    const b = e.target.closest("[data-days]");
    if (!b) return;
    el.querySelector("#al-from").value = Number(b.dataset.days) === 0 ? todayISO() : daysAgoISO(Number(b.dataset.days));
    el.querySelectorAll("[data-days]").forEach((x) => x.classList.toggle("active", x === b));
    load();
  });
  el.querySelector("#al-from").addEventListener("change", load);
  el.querySelector("#al-pct").addEventListener("change", paint);
  el.querySelector("#al-q").addEventListener("input", paint);
  el.querySelector("#al-sort").addEventListener("change", paint);
  el.querySelector("#al-filters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    paint();
  });
  el.querySelector("#al-csv").addEventListener("click", () => {
    const out = [["Date", "Reference", "Staff", "Why flagged", "Amount"]];
    (el._alertRows || []).forEach((r) => out.push([r.when, r.ref, r.who, (r.flags || []).join("; "), r.amount ?? ""]));
    downloadCSV(`alerts-${el.querySelector("#al-from").value}.csv`, out);
  });
  await load();
}
