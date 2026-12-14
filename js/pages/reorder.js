// Reorder: what to buy, worked out from how fast each medicine sells. Days of cover = stock ÷ average sales per day.
// A product is marked when its stock will not last through the supplier's lead time plus a safety margin.
import { db, collection, getDocs, doc, updateDoc, serverTimestamp } from "../firebase.js";
import { onAction, esc, icon, toast, canWrite, audit, downloadCSV, todayISO } from "../core.js";
import { setBusy } from "../core.js";
import { baseName } from "../packs.js";
import { salesRates } from "../sales-rate.js";

const STATUS = {
  out: { label: "Out of stock", cls: "danger" },
  now: { label: "Reorder now", cls: "danger" },
  watch: { label: "Watch", cls: "warn" },
  ok: { label: "Covered", cls: "ok" },
  idle: { label: "No sales", cls: "" },
};

/** Works out the status and the suggested order for one product. Pure, so it can be tested without the database. */
export function reorderLine(p, rate, leadDays, safetyDays) {
  const stock = Number(p.stock) || 0;
  const cover = rate > 0 ? stock / rate : Infinity;
  let status = "idle";
  if (rate > 0) {
    if (stock <= 0) status = "out";
    else if (cover < leadDays) status = "now";
    else if (cover < leadDays + safetyDays) status = "watch";
    else status = "ok";
  }
  const target = rate * (leadDays + safetyDays);
  const suggested = status === "ok" || status === "idle" ? 0 : Math.max(1, Math.ceil(target - stock));
  return { stock, cover, status, suggested };
}

const FILTERS = [["all", "All"], ["order", "To order"], ["watch", "Watch"], ["ok", "Covered"], ["idle", "No sales"]];
const SORTS = [["urgent", "Most urgent"], ["cover", "Shortest cover"], ["stock", "Lowest stock"], ["suggested", "Largest order"]];
const ORDER_RANK = { out: 0, now: 1, watch: 2, ok: 3, idle: 4 };

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("refresh")} Reorder suggestions</h3></header>
      <p class="muted small">Based on what has actually sold. Change the settings and the list updates at once. Tick the products to add them to the order list together.</p>
      <div class="form-grid">
        <label>Sales looked at<select id="ro-days">
          <option value="30">Last 30 days</option><option value="60" selected>Last 60 days</option><option value="90">Last 90 days</option></select></label>
        <label>Supplier lead time (days)<input id="ro-lead" type="number" min="1" step="1" value="7" inputmode="numeric" /></label>
        <label>Safety margin (days)<input id="ro-safety" type="number" min="0" step="1" value="3" inputmode="numeric" /></label>
      </div>
      <div id="ro-summary" class="stat-row"></div>
      <div class="list-tools">
        <input id="ro-q" type="search" placeholder="Search product" aria-label="Search product" />
        <select id="ro-sort" aria-label="Sort">${SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
        <button class="btn ghost sm" id="ro-csv" type="button">${icon("download")}<span>Export (CSV)</span></button>
      </div>
      <div class="fchip-row" id="ro-filters">${FILTERS.map(([v, l]) => `<button type="button" class="fchip ${v === "all" ? "active" : ""}" data-filter="${v}">${l} <b data-n="${v}"></b></button>`).join("")}</div>
      <div id="ro-table"><div class="skeleton"></div></div>
      <div class="form-actions"><button class="btn ghost" id="ro-all" type="button">Select all shown</button>
        <button class="btn primary" id="ro-bulk" type="button" data-needs="reorder:addToOrder">${icon("check")}<span>Add selected to order list</span></button></div>
    </section>`;

  const products = (await getDocs(collection(db, "products"))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => p.active !== false);
  let rates = new Map();
  let filter = "all";
  const selected = new Set();
  const canEdit = canWrite("inventory");
  const days = () => Number(el.querySelector("#ro-days").value) || 60;

  const computeRows = () => {
    const lead = Math.max(1, Number(el.querySelector("#ro-lead").value) || 7);
    const safety = Math.max(0, Number(el.querySelector("#ro-safety").value) || 0);
    return products.map((p) => {
      const rate = rates.get(p.id) || 0;
      return { p, rate, ...reorderLine(p, rate, lead, safety) };
    });
  };
  const eligible = (r) => canEdit && r.suggested > 0 && !r.p.orderMarked;

  const paint = () => {
    const all = computeRows();
    const count = (st) => all.filter((r) => r.status === st).length;
    const toOrder = all.filter((r) => r.status === "out" || r.status === "now");
    el.querySelector("#ro-summary").innerHTML = `
      <span class="badge danger">${toOrder.length} to order</span>
      <span class="badge warn">${count("watch")} watch</span>
      <span class="badge ok">${count("ok")} covered</span>
      <span class="badge">${toOrder.filter((r) => r.p.orderMarked).length} already on the order list</span>`;

    const q = el.querySelector("#ro-q").value.trim().toLowerCase();
    const sort = el.querySelector("#ro-sort").value;
    const keep = (r) => {
      if (q && !String(r.p.name || "").toLowerCase().includes(q)) return false;
      if (filter === "all") return r.status !== "idle";
      if (filter === "order") return r.status === "out" || r.status === "now";
      return r.status === filter;
    };
    const list = all.filter(keep).sort((a, b) => {
      if (sort === "cover") return a.cover - b.cover;
      if (sort === "stock") return a.stock - b.stock;
      if (sort === "suggested") return b.suggested - a.suggested;
      return ORDER_RANK[a.status] - ORDER_RANK[b.status] || a.cover - b.cover;
    });
    const counts = { all: all.filter((r) => r.status !== "idle").length, order: toOrder.length, watch: count("watch"), ok: count("ok"), idle: count("idle") };
    el.querySelectorAll("[data-n]").forEach((b) => { b.textContent = counts[b.dataset.n]; });
    el.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));

    el.querySelector("#ro-table").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr>${canEdit ? '<th class="r"></th>' : ""}<th>Product</th><th class="r">Stock</th><th class="r">Sold per day</th><th class="r">Days of cover</th><th>Status</th><th class="r">Suggested order</th><th></th></tr></thead>
        <tbody>${list.map((r) => `
          <tr>
            ${canEdit ? `<td data-label="Select" class="r">${eligible(r) ? `<input type="checkbox" class="list-check" data-pick="${esc(r.p.id)}" ${selected.has(r.p.id) ? "checked" : ""} aria-label="Select ${esc(r.p.name)}" />` : ""}</td>` : ""}
            <td data-label="Product"><strong>${esc(r.p.name)}</strong></td>
            <td data-label="Stock" class="r">${r.stock} ${esc(baseName(r.p))}</td>
            <td data-label="Sold per day" class="r">${r.rate.toFixed(1)}</td>
            <td data-label="Days of cover" class="r">${Number.isFinite(r.cover) ? r.cover.toFixed(0) : "—"}</td>
            <td data-label="Status"><span class="badge ${STATUS[r.status].cls}">${STATUS[r.status].label}</span>${r.p.orderMarked ? ' <span class="badge">On order list</span>' : ""}</td>
            <td data-label="Suggested order" class="r">${r.suggested || "—"}</td>
            <td class="actions">${eligible(r) ? `<button class="btn ghost sm" data-needs="reorder:addToOrder" data-mark="${esc(r.p.id)}" data-qty="${r.suggested}" type="button">${icon("check")}<span>Add to order</span></button>` : ""}</td>
          </tr>`).join("") || `<tr><td colspan="${canEdit ? 8 : 7}" class="muted center">${filter === "idle" ? "No products without sales in this period." : "Nothing matches this view."}</td></tr>`}</tbody>
      </table></div>
      <p class="muted small">Products with no sales in the period are only shown under "No sales".</p>`;
    const bulk = el.querySelector("#ro-bulk");
    if (bulk) { bulk.disabled = selected.size === 0; bulk.querySelector("span").textContent = `Add ${selected.size} selected to order list`; }
  };

  const load = async () => {
    el.querySelector("#ro-table").innerHTML = `<div class="skeleton"></div>`;
    rates = await salesRates(days());
    paint();
  };

  el.querySelector("#ro-days").addEventListener("change", load);
  ["#ro-lead", "#ro-safety"].forEach((sel) => el.querySelector(sel).addEventListener("input", paint));
  el.querySelector("#ro-q").addEventListener("input", paint);
  el.querySelector("#ro-sort").addEventListener("change", paint);
  el.querySelector("#ro-filters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    paint();
  });
  el.querySelector("#ro-csv").addEventListener("click", () => {
    const rows = [["Product", "Unit", "Stock", "Sold per day", "Days of cover", "Status", "Suggested order"]];
    computeRows().filter((r) => r.status !== "idle").forEach((r) => rows.push([r.p.name, baseName(r.p), r.stock, r.rate.toFixed(1), Number.isFinite(r.cover) ? r.cover.toFixed(0) : "", STATUS[r.status].label, r.suggested]));
    downloadCSV(`reorder-${todayISO()}.csv`, rows);
  });
  el.querySelector("#ro-table").addEventListener("change", (e) => {
    const c = e.target.closest("[data-pick]");
    if (!c) return;
    if (c.checked) selected.add(c.dataset.pick); else selected.delete(c.dataset.pick);
    const bulk = el.querySelector("#ro-bulk");
    bulk.disabled = selected.size === 0;
    bulk.querySelector("span").textContent = `Add ${selected.size} selected to order list`;
  });
  el.querySelector("#ro-all").addEventListener("click", () => {
    el.querySelectorAll("[data-pick]").forEach((c) => { c.checked = true; selected.add(c.dataset.pick); });
    paint();
  });
  // Single product, and the bulk add. Each writes the order fields on the product, then one audit entry.
  const markOne = async (id, qty) => {
    await updateDoc(doc(db, "products", id), { orderMarked: true, orderQty: qty, updatedAt: serverTimestamp() });
    const p = products.find((x) => x.id === id);
    if (p) p.orderMarked = true;
    selected.delete(id);
  };
  el.querySelector("#ro-table").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-mark]");
    if (!b) return;
    setBusy(b, true);
    try {
      await markOne(b.dataset.mark, Number(b.dataset.qty) || 1);
      await audit("order.suggested", { productId: b.dataset.mark, qty: Number(b.dataset.qty) || 1 });
      toast("Added to the order list", "success");
      paint();
    } catch (err) {
      setBusy(b, false);
      toast(err.message, "error");
    }
  });
  onAction(el.querySelector("#ro-bulk"), async () => {
    const rows = computeRows().filter((r) => selected.has(r.p.id) && eligible(r));
    if (!rows.length) return toast("Tick the products to add first", "info");
    let done = 0;
    for (const r of rows) {
      await markOne(r.p.id, r.suggested);
      done++;
    }
    await audit("order.suggested.bulk", { count: done });
    toast(`Added ${done} to the order list`, "success");
    paint();
  });
  await load();
}
