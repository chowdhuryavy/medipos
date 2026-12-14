// Expiry actions: for every batch that will expire soon, compares what is left with what the medicine is expected to sell
// before its expiry date, and suggests what to do with the rest: sell it first, discount it, return it, or write it off.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon, toast, confirmBox, downloadCSV, todayISO } from "../core.js";
import { setBusy } from "../core.js";
import { writeOff } from "./inventory.js";
import { baseName } from "../packs.js";
import { salesRates, daysUntil } from "../sales-rate.js";

/** What to do with one batch. Pure, so it can be tested without the database. */
export function expiryAdvice(batch, rate) {
  const left = Number(batch.remaining) || 0;
  const days = daysUntil(batch.expiry);
  if (days < 0) return { days, left, expected: 0, surplus: left, action: "write-off", discount: 0 };
  const expected = Math.min(left, rate * days);
  const surplus = Math.max(0, left - expected);
  if (surplus <= 0) return { days, left, expected, surplus, action: "sells-in-time", discount: 0 };
  // Share of the batch that will not sell in time. The discount is a starting point to sell the surplus.
  const share = surplus / left;
  const discount = Math.min(50, Math.round(share * 40));
  // Returns to the supplier are only worth raising for a few weeks before expiry.
  const action = days <= 60 && share >= 0.5 ? "return-or-discount" : "discount";
  return { days, left, expected: Math.round(expected), surplus: Math.round(surplus), action, discount };
}

const ACTION_TEXT = {
  "write-off": { label: "Expired · write off", cls: "danger" },
  "return-or-discount": { label: "Return to supplier or discount", cls: "danger" },
  "discount": { label: "Sell first · discount", cls: "warn" },
  "sells-in-time": { label: "Will sell before expiry", cls: "ok" },
};

const FILTERS = [["all", "All"], ["write-off", "Expired"], ["return-or-discount", "Return or discount"], ["discount", "Sell first"], ["sells-in-time", "On track"]];
const SORTS = [["soonest", "Expiring soonest"], ["surplus", "Largest surplus"], ["left", "Most left"]];

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("alert")} Expiry actions</h3></header>
      <p class="muted small">Each batch is compared with how fast its medicine sells. The suggestions are a starting point; the pharmacist decides.</p>
      <div class="form-grid">
        <label>Show batches expiring within<select id="ea-horizon">
          <option value="30">30 days</option><option value="60" selected>60 days</option><option value="90">90 days</option><option value="9999">All batches</option></select></label>
        <label>Sales looked at<select id="ea-days">
          <option value="30">Last 30 days</option><option value="60" selected>Last 60 days</option><option value="90">Last 90 days</option></select></label>
      </div>
      <div id="ea-summary" class="stat-row"></div>
      <div class="list-tools">
        <input id="ea-q" type="search" placeholder="Search product" aria-label="Search product" />
        <select id="ea-sort" aria-label="Sort">${SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
        <button class="btn ghost sm" id="ea-csv" type="button">${icon("download")}<span>Export (CSV)</span></button>
      </div>
      <div class="fchip-row" id="ea-filters">${FILTERS.map(([v, l]) => `<button type="button" class="fchip ${v === "all" ? "active" : ""}" data-filter="${v}">${l} <b data-n="${v}"></b></button>`).join("")}</div>
      <div id="ea-table"><div class="skeleton"></div></div>
    </section>`;

  const [batchSnap, prodSnap] = await Promise.all([
    getDocs(query(collection(db, "batches"), where("remaining", ">", 0))),
    getDocs(collection(db, "products")),
  ]);
  const batches = batchSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((b) => b.expiry);
  const names = new Map(prodSnap.docs.map((d) => [d.id, d]));
  let rates = new Map();
  let filter = "all";

  const allRows = () => {
    const horizon = Number(el.querySelector("#ea-horizon").value) || 60;
    return batches
      .map((b) => ({ b, p: names.get(b.productId)?.data() || {}, ...expiryAdvice(b, rates.get(b.productId) || 0) }))
      .filter((r) => r.days <= horizon);
  };

  const paint = () => {
    const rows = allRows();
    const count = (a) => rows.filter((r) => r.action === a).length;
    const surplusPieces = rows.reduce((t, r) => t + r.surplus, 0);
    el.querySelector("#ea-summary").innerHTML = `
      <span class="badge danger">${count("write-off")} expired</span>
      <span class="badge danger">${count("return-or-discount")} to return or discount</span>
      <span class="badge warn">${count("discount")} to sell first</span>
      <span class="badge ok">${count("sells-in-time")} on track</span>
      <span class="badge">${surplusPieces} pieces at risk</span>`;
    const counts = { all: rows.length, "write-off": count("write-off"), "return-or-discount": count("return-or-discount"), discount: count("discount"), "sells-in-time": count("sells-in-time") };
    el.querySelectorAll("[data-n]").forEach((b) => { b.textContent = counts[b.dataset.n]; });
    el.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));

    const q = el.querySelector("#ea-q").value.trim().toLowerCase();
    const sort = el.querySelector("#ea-sort").value;
    const list = rows
      .filter((r) => (filter === "all" || r.action === filter) && (!q || String(r.p.name || "").toLowerCase().includes(q)))
      .sort((a, b) => sort === "surplus" ? b.surplus - a.surplus : sort === "left" ? b.left - a.left : a.days - b.days);
    el.querySelector("#ea-table").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Product</th><th>Batch</th><th>Expiry</th><th class="r">Left</th><th class="r">Will sell</th><th class="r">Surplus</th><th>Suggested action</th></tr></thead>
        <tbody>${list.map((r) => `
          <tr>
            <td data-label="Product"><strong>${esc(r.p.name || "Item")}</strong></td>
            <td data-label="Batch">${esc(r.b.batchNo || "-")}</td>
            <td data-label="Expiry">${esc(r.b.expiry)} <small class="muted">${r.days < 0 ? `${-r.days} days ago` : `in ${r.days} days`}</small></td>
            <td data-label="Left" class="r">${r.left} ${esc(baseName(r.p))}</td>
            <td data-label="Will sell" class="r">${r.expected}</td>
            <td data-label="Surplus" class="r">${r.surplus}</td>
            <td data-label="Suggested action"><span class="badge ${ACTION_TEXT[r.action].cls}">${ACTION_TEXT[r.action].label}</span>
              ${r.discount ? `<small class="muted block">Start with about ${r.discount}% off the surplus</small>` : ""}
              ${r.action === "write-off" && r.left > 0 ? `<button class="btn ghost sm" data-needs="expiryactions:writeOffExpired" type="button" data-wo="${esc(r.b.id)}">${icon("trash")}<span>Write off</span></button>` : ""}
              ${r.action === "return-or-discount" || r.action === "discount" ? `<small class="muted block">Sell it, discount it, or return it to the supplier from Purchasing</small>` : ""}</td>
          </tr>`).join("") || `<tr><td colspan="7" class="muted center">${rows.length ? "Nothing matches this view." : "No batches expire in this period."}</td></tr>`}</tbody>
      </table></div>`;
    el._eaRows = list;
  };

  const load = async () => {
    el.querySelector("#ea-table").innerHTML = `<div class="skeleton"></div>`;
    rates = await salesRates(Number(el.querySelector("#ea-days").value) || 60);
    paint();
  };
  el.querySelector("#ea-filters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    paint();
  });
  el.querySelector("#ea-q").addEventListener("input", paint);
  el.querySelector("#ea-sort").addEventListener("change", paint);
  el.querySelector("#ea-csv").addEventListener("click", () => {
    const rows = [["Product", "Batch", "Expiry", "Days to expiry", "Left", "Will sell", "Surplus", "Suggested action", "Discount %"]];
    (el._eaRows || []).forEach((r) => rows.push([r.p.name, r.b.batchNo || "", r.b.expiry, r.days, r.left, r.expected, r.surplus, ACTION_TEXT[r.action].label, r.discount]));
    downloadCSV(`expiry-actions-${todayISO()}.csv`, rows);
  });
  // Write off an expired batch: the same write-off as Inventory, for this batch only, after a confirmation.
  el.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-wo]");
    if (!btn) return;
    const b = batches.find((x) => x.id === btn.dataset.wo);
    if (!b) return;
    const pieces = Number(b.remaining) || 0;
    const name = names.get(b.productId)?.data()?.name || "this item";
    const ok = await confirmBox(`Write off ${pieces} of ${name} from batch ${b.batchNo || "-"} as expired? It is removed from stock and posted to the journal.`, { title: "Write off expired stock", confirmText: "Write off" });
    if (!ok) return;
    setBusy(btn, true);
    try {
      await writeOff({ productId: b.productId, pieces, reason: "Expired", batchIds: [b.id] });
      toast("Written off as expired", "success");
      await load();
    } catch (err) {
      toast(err.message || "Could not write off", "error");
      setBusy(btn, false);
    }
  });
  el.querySelector("#ea-horizon").addEventListener("change", paint);
  el.querySelector("#ea-days").addEventListener("change", load);
  await load();
  if (!batches.length) toast("No batches with stock are recorded yet.", "info");
}
