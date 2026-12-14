// Cycle count: count the shelf, compare with the system, and post the difference with a reason.
// A loss is written off FEFO (the same way as a write-off); a gain is received into stock with an expiry date you enter.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { onAction, esc, icon, toast, confirmBox, audit, todayISO, downloadCSV } from "../core.js";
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

/** Shelf-count status for one product. Pure. */
export function countStatus(system, counted) {
  const diff = countDiff(system, counted);
  if (diff === null) return "todo";
  if (diff < 0) return "loss";
  if (diff > 0) return "gain";
  return "same";
}

const FILTERS = [["all", "All"], ["todo", "Not counted"], ["counted", "Counted"], ["diff", "Differences"], ["loss", "Losses"], ["gain", "Gains"]];
const badge = (diff) => diff === null ? "—" : `<span class="badge ${diff < 0 ? "danger" : diff > 0 ? "warn" : "ok"}">${diff > 0 ? "+" : ""}${diff}</span>`;

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("sync")} Cycle count</h3></header>
      <p class="muted small">Type what is on the shelf. Leave the others blank. Press Enter to go to the next product. Quantities are in the smallest unit. Each change is posted to the journal.</p>
      <div class="cc-progress"><div class="cc-bar"><span id="cc-fill"></span></div><small id="cc-progress" class="muted"></small></div>
      <div id="cc-summary" class="stat-row"></div>
      <div class="list-tools">
        <input id="cc-q" type="search" placeholder="Search product" aria-label="Search product" />
        <select id="cc-sort" aria-label="Sort">
          <option value="name">Sort: name</option>
          <option value="diff">Sort: biggest difference</option>
          <option value="system">Sort: system stock, high to low</option>
        </select>
        <button class="btn ghost sm" id="cc-csv" type="button">${icon("download")}<span>Count sheet (CSV)</span></button>
      </div>
      <div class="fchip-row" id="cc-filters">${FILTERS.map(([v, l]) => `<button type="button" class="fchip ${v === "all" ? "active" : ""}" data-filter="${v}">${l} <b data-n="${v}"></b></button>`).join("")}</div>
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
  let filter = "all";

  const countedOf = (id) => counts.get(id)?.count;
  const diffOf = (p) => countDiff(p.stock, countedOf(p.id));
  const valueOf = (p) => (diffOf(p) || 0) * (Number(p.costPrice) || 0);

  const money2 = (v) => Math.round(v * 100) / 100;
  const statusOf = (p) => countStatus(p.stock, countedOf(p.id));
  // The totals, progress and filter counts. Typing calls only this, so the field keeps focus.
  const paintSummary = () => {
    const all = products.length;
    const countedN = products.filter((p) => countedOf(p.id) !== undefined && countedOf(p.id) !== "").length;
    const losses = products.filter((p) => statusOf(p) === "loss");
    const gains = products.filter((p) => statusOf(p) === "gain");
    const lossPieces = losses.reduce((t, p) => t - diffOf(p), 0);
    const gainPieces = gains.reduce((t, p) => t + diffOf(p), 0);
    el.querySelector("#cc-fill").style.width = `${all ? Math.round((countedN / all) * 100) : 0}%`;
    el.querySelector("#cc-progress").textContent = `${countedN} of ${all} counted`;
    el.querySelector("#cc-summary").innerHTML = `
      <span class="badge danger">${losses.length} short · ${lossPieces} pieces</span>
      <span class="badge warn">${gains.length} extra · ${gainPieces} pieces</span>
      <span class="badge">Value difference ${money2(products.reduce((t, p) => t + valueOf(p), 0))}</span>`;
    const counts2 = { all, todo: all - countedN, counted: countedN, diff: losses.length + gains.length, loss: losses.length, gain: gains.length };
    el.querySelectorAll("[data-n]").forEach((b) => { b.textContent = counts2[b.dataset.n]; });
    el.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));
  };

  const paint = () => {
    const q = el.querySelector("#cc-q").value.trim().toLowerCase();
    const sort = el.querySelector("#cc-sort").value;
    paintSummary();
    const keep = (p) => {
      if (q && !String(p.name || "").toLowerCase().includes(q)) return false;
      const st = statusOf(p);
      if (filter === "todo") return st === "todo";
      if (filter === "counted") return st !== "todo";
      if (filter === "diff") return st === "loss" || st === "gain";
      if (filter === "loss") return st === "loss";
      if (filter === "gain") return st === "gain";
      return true;
    };
    const list = products.filter(keep);
    if (sort === "diff") list.sort((a, b) => Math.abs(diffOf(b) ?? -1) - Math.abs(diffOf(a) ?? -1));
    if (sort === "system") list.sort((a, b) => (Number(b.stock) || 0) - (Number(a.stock) || 0));

    el.querySelector("#cc-out").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Product</th><th class="r">System</th><th class="r">Counted</th><th class="r">Difference</th><th class="r">Value</th><th>Expiry (if found)</th></tr></thead>
        <tbody>${list.map((p) => {
          const diff = diffOf(p);
          return `<tr>
            <td data-label="Product">${esc(p.name)}</td>
            <td data-label="System" class="r">${Number(p.stock) || 0} ${esc(baseName(p))}</td>
            <td data-label="Counted" class="r"><span class="cc-count"><input type="number" min="0" step="1" inputmode="numeric" data-count="${esc(p.id)}" value="${countedOf(p.id) ?? ""}" style="width:6.5em" />
              <button type="button" class="btn ghost sm" data-same="${esc(p.id)}" title="Set to the system quantity">Same</button></span></td>
            <td data-label="Difference" class="r" data-diff>${badge(diff)}</td>
            <td data-label="Value" class="r" data-value>${diff ? money2(valueOf(p)) : "—"}</td>
            <td data-label="Expiry"><input type="date" data-expiry="${esc(p.id)}" value="${counts.get(p.id)?.expiry ?? ""}" ${diff > 0 ? "" : "disabled"} /></td>
          </tr>`;
        }).join("") || `<tr><td colspan="6" class="muted center">No products match this view.</td></tr>`}</tbody>
      </table></div>`;
  };

  el.querySelector("#cc-q").addEventListener("input", paint);
  el.querySelector("#cc-sort").addEventListener("change", paint);
  el.querySelector("#cc-filters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    filter = b.dataset.filter;
    paint();
  });
  el.querySelector("#cc-csv").addEventListener("click", () => {
    const rows = [["Product", "Unit", "System", "Counted", "Expiry if found"]];
    products.forEach((p) => rows.push([p.name, baseName(p), Number(p.stock) || 0, countedOf(p.id) ?? "", counts.get(p.id)?.expiry ?? ""]));
    downloadCSV(`cycle-count-${todayISO()}.csv`, rows);
  });
  // Typing updates only the row, so the field keeps focus. Enter moves to the next product.
  el.querySelector("#cc-out").addEventListener("input", (e) => {
    const id = e.target.dataset.count, x = e.target.dataset.expiry;
    if (id) {
      counts.set(id, { ...(counts.get(id) || {}), count: e.target.value });
      const p = products.find((q) => q.id === id);
      const diff = countDiff(p?.stock, e.target.value);
      const row = e.target.closest("tr");
      row.querySelector("[data-diff]").innerHTML = badge(diff);
      row.querySelector("[data-value]").textContent = diff ? money2(diff * (Number(p?.costPrice) || 0)) : "—";
      row.querySelector("[data-expiry]").disabled = !(diff > 0);
      paintSummary();
    }
    if (x) counts.set(x, { ...(counts.get(x) || {}), expiry: e.target.value });
  });
  el.querySelector("#cc-out").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !e.target.dataset.count) return;
    e.preventDefault();
    const inputs = [...el.querySelectorAll("[data-count]")];
    inputs[inputs.indexOf(e.target) + 1]?.focus();
  });
  el.querySelector("#cc-out").addEventListener("click", (e) => {
    const b = e.target.closest("[data-same]");
    if (!b) return;
    const p = products.find((q) => q.id === b.dataset.same);
    if (!p) return;
    counts.set(p.id, { ...(counts.get(p.id) || {}), count: String(Number(p.stock) || 0) });
    paint();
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
