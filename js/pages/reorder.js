// Reorder: what to buy, worked out from how fast each medicine sells. Days of cover = stock ÷ average sales per day.
// A product is marked when its stock will not last through the supplier's lead time plus a safety margin.
import { db, collection, getDocs, doc, updateDoc, serverTimestamp } from "../firebase.js";
import { esc, icon, toast, canWrite, audit } from "../core.js";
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

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("refresh")} Reorder suggestions</h3></header>
      <p class="muted small">Based on what has actually sold. Change the settings and the list updates at once.</p>
      <div class="form-grid">
        <label>Sales looked at<select id="ro-days">
          <option value="30">Last 30 days</option><option value="60" selected>Last 60 days</option><option value="90">Last 90 days</option></select></label>
        <label>Supplier lead time (days)<input id="ro-lead" type="number" min="1" step="1" value="7" inputmode="numeric" /></label>
        <label>Safety margin (days)<input id="ro-safety" type="number" min="0" step="1" value="3" inputmode="numeric" /></label>
      </div>
      <div id="ro-summary" class="stat-row"></div>
      <div id="ro-table"><div class="skeleton"></div></div>
    </section>`;

  const products = (await getDocs(collection(db, "products"))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => p.active !== false);
  let rates = new Map();
  const days = () => Number(el.querySelector("#ro-days").value) || 60;

  const paint = () => {
    const lead = Math.max(1, Number(el.querySelector("#ro-lead").value) || 7);
    const safety = Math.max(0, Number(el.querySelector("#ro-safety").value) || 0);
    const rows = products.map((p) => {
      const rate = rates.get(p.id) || 0;
      return { p, rate, ...reorderLine(p, rate, lead, safety) };
    });
    // Most urgent first: out of stock, then the shortest cover.
    const order = { out: 0, now: 1, watch: 2, ok: 3, idle: 4 };
    rows.sort((a, b) => order[a.status] - order[b.status] || a.cover - b.cover);
    const count = (s) => rows.filter((r) => r.status === s).length;
    el.querySelector("#ro-summary").innerHTML = `
      <span class="badge danger">${count("out") + count("now")} to order</span>
      <span class="badge warn">${count("watch")} watch</span>
      <span class="badge ok">${count("ok")} covered</span>`;
    const canEdit = canWrite("inventory");
    el.querySelector("#ro-table").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Product</th><th class="r">Stock</th><th class="r">Sold per day</th><th class="r">Days of cover</th><th>Status</th><th class="r">Suggested order</th><th></th></tr></thead>
        <tbody>${rows.filter((r) => r.status !== "idle").map((r) => `
          <tr>
            <td data-label="Product"><strong>${esc(r.p.name)}</strong></td>
            <td data-label="Stock" class="r">${r.stock} ${esc(baseName(r.p))}</td>
            <td data-label="Sold per day" class="r">${r.rate.toFixed(1)}</td>
            <td data-label="Days of cover" class="r">${Number.isFinite(r.cover) ? r.cover.toFixed(0) : "—"}</td>
            <td data-label="Status"><span class="badge ${STATUS[r.status].cls}">${STATUS[r.status].label}</span></td>
            <td data-label="Suggested order" class="r">${r.suggested || "—"}</td>
            <td class="actions">${canEdit && r.suggested && !r.p.orderMarked ? `<button class="btn ghost sm" data-needs="reorder:addToOrder" data-mark="${esc(r.p.id)}" data-qty="${r.suggested}" type="button">${icon("check")}<span>Add to order list</span></button>` : r.p.orderMarked ? `<span class="muted small">On order list</span>` : ""}</td>
          </tr>`).join("") || `<tr><td colspan="7" class="muted center">Nothing to reorder. Every product that sold is covered.</td></tr>`}</tbody>
      </table></div>
      <p class="muted small">Products with no sales in the period are not listed.</p>`;
  };

  const load = async () => {
    el.querySelector("#ro-table").innerHTML = `<div class="skeleton"></div>`;
    rates = await salesRates(days());
    paint();
  };

  el.querySelector("#ro-days").addEventListener("change", load);
  ["#ro-lead", "#ro-safety"].forEach((sel) => el.querySelector(sel).addEventListener("input", paint));
  el.querySelector("#ro-table").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-mark]");
    if (!b) return;
    setBusy(b, true);
    try {
      await updateDoc(doc(db, "products", b.dataset.mark), { orderMarked: true, orderQty: Number(b.dataset.qty) || 1, updatedAt: serverTimestamp() });
      await audit("order.suggested", { productId: b.dataset.mark, qty: Number(b.dataset.qty) || 1 });
      const p = products.find((x) => x.id === b.dataset.mark);
      if (p) p.orderMarked = true;
      toast("Added to the order list", "success");
      paint();
    } catch (err) {
      setBusy(b, false);
      toast(err.message, "error");
    }
  });
  await load();
}
