// Cycle count: count the shelf, compare with the system, and post the difference with a reason.
// A loss is written off FEFO (the same way as a write-off); a gain is received into stock with an expiry date you enter.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { onAction, esc, icon, toast, confirmBox, audit, todayISO } from "../core.js";
import { setBusy } from "../core.js";
import { postWithVoucher } from "../journal.js";
import { baseName } from "../packs.js";
import { receiveStock, writeOff } from "./inventory.js";

/** Difference in pieces between the shelf count and the system. Null when the product was not counted. Pure. */
export function countDiff(system, counted) {
  if (counted === null || counted === undefined || counted === "") return null;
  const n = Math.round(Number(counted));
  if (!Number.isFinite(n) || n < 0) return null;
  return n - (Number(system) || 0);
}

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("sync")} Cycle count</h3></header>
      <p class="muted small">Type what is on the shelf for each product you counted. Leave the others blank. Quantities are in the smallest unit. Each change is posted to the journal.</p>
      <div class="form-grid"><label>Search<input id="cc-q" type="search" placeholder="Product name" /></label></div>
      <div id="cc-out"><div class="skeleton"></div></div>
      <div class="form-actions"><button class="btn primary" id="cc-post" data-needs="cyclecount:postCount" type="button">${icon("check")}<span>Post differences</span></button></div>
      <div id="cc-result" class="muted small"></div>
    </section>`;

  const [prodSnap, batchSnap] = await Promise.all([
    getDocs(collection(db, "products")),
    getDocs(query(collection(db, "batches"), where("remaining", ">", 0))),
  ]);
  const products = prodSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => p.active !== false).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const batches = batchSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const counts = new Map();

  const paint = () => {
    const q = el.querySelector("#cc-q").value.trim().toLowerCase();
    const list = products.filter((p) => !q || String(p.name || "").toLowerCase().includes(q));
    el.querySelector("#cc-out").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Product</th><th class="r">System</th><th class="r">Counted</th><th class="r">Difference</th><th>Expiry (if found)</th></tr></thead>
        <tbody>${list.map((p) => {
          const diff = countDiff(p.stock, counts.get(p.id)?.count);
          return `<tr>
            <td data-label="Product">${esc(p.name)}</td>
            <td data-label="System" class="r">${Number(p.stock) || 0} ${esc(baseName(p))}</td>
            <td data-label="Counted" class="r"><input type="number" min="0" step="1" inputmode="numeric" data-count="${esc(p.id)}" value="${counts.get(p.id)?.count ?? ""}" style="width:7em" /></td>
            <td data-label="Difference" class="r" data-diff>${diff === null ? "—" : `<span class="badge ${diff < 0 ? "danger" : diff > 0 ? "warn" : "ok"}">${diff > 0 ? "+" : ""}${diff}</span>`}</td>
            <td data-label="Expiry"><input type="date" data-expiry="${esc(p.id)}" value="${counts.get(p.id)?.expiry ?? ""}" ${diff > 0 ? "" : "disabled"} /></td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>`;
  };
  el.querySelector("#cc-q").addEventListener("input", paint);
  // Typing updates only the row's difference, so the field keeps focus.
  el.querySelector("#cc-out").addEventListener("input", (e) => {
    const id = e.target.dataset.count, x = e.target.dataset.expiry;
    if (id) {
      counts.set(id, { ...(counts.get(id) || {}), count: e.target.value });
      const p = products.find((q) => q.id === id);
      const diff = countDiff(p?.stock, e.target.value);
      const row = e.target.closest("tr");
      row.querySelector("[data-diff]").innerHTML = diff === null ? "—" : `<span class="badge ${diff < 0 ? "danger" : diff > 0 ? "warn" : "ok"}">${diff > 0 ? "+" : ""}${diff}</span>`;
      const exp = row.querySelector("[data-expiry]");
      exp.disabled = !(diff > 0);
    }
    if (x) counts.set(x, { ...(counts.get(x) || {}), expiry: e.target.value });
  });
  paint();

  onAction(el.querySelector("#cc-post"), async () => {
    const changes = [];
    for (const p of products) {
      const entry = counts.get(p.id);
      const diff = countDiff(p.stock, entry?.count);
      if (diff === null || diff === 0) continue;
      if (diff > 0 && !entry?.expiry) return toast(`Enter the expiry date for the extra stock of ${p.name}`, "error");
      changes.push({ p, diff, expiry: entry?.expiry || "" });
    }
    if (!changes.length) return toast("No differences to post", "info");
    const ok = await confirmBox(`Post ${changes.length} stock difference${changes.length === 1 ? "" : "s"} to the journal?`, { title: "Post cycle count", confirmText: "Post" });
    if (!ok) return;
    const btn = el.querySelector("#cc-post");
    setBusy(btn, true);
    const done = [];
    try {
      for (const { p, diff, expiry } of changes) {
        if (diff < 0) {
          const ids = batches.filter((b) => b.productId === p.id).map((b) => b.id);
          await postWithVoucher(() => writeOff({ productId: p.id, pieces: -diff, reason: "Cycle count", batchIds: ids }));
        } else {
          await postWithVoucher(() => receiveStock({ productId: p.id, pieces: diff, cost: Number(p.costPrice) || 0, expiry, batchNo: `COUNT-${todayISO()}` }));
        }
        done.push({ product: p.name, diff });
      }
      await audit("cycle.count", { lines: done.length, changes: done });
      el.querySelector("#cc-result").textContent = `Posted ${done.length} change${done.length === 1 ? "" : "s"}.`;
      toast("Cycle count posted", "success");
    } catch (err) {
      el.querySelector("#cc-result").textContent = `Stopped after ${done.length} of ${changes.length}. ${err.message}. Check the journal before counting again.`;
      if (done.length) await audit("cycle.count.partial", { posted: done.length, of: changes.length }).catch(() => {});
      toast(err.message, "error");
    } finally {
      setBusy(btn, false);
    }
  });
}
