// Bills: open bills (kept until they are closed or voided), closed bills (charged sales), and voids (every bill, item or sale voided, with its reason).
// Each tab has a date filter (from / to) and a search box. The lists are kept in memory, so a tab shows at once and refreshes in the background.
// Rows can be ticked one by one, or all shown rows at once with the top box, and then voided or deleted together.
import { db, collection, doc, getDocs, addDoc, deleteDoc, query, orderBy, limit, serverTimestamp, runTransaction, increment } from "../firebase.js";
import { esc, icon, toast, openModal, money, fmtDateTime, calcTotals, round2, audit, session, confirmBox, settings, buildJournal, todayISO, onSubmit, canAct, fieldError } from "../core.js";
import { reserveJv, writeVoucher } from "../journal.js";
import { unitsOf } from "../packs.js";
import { choosePrint, saleForPrint } from "../print.js";

const TABS = [["open", "Open bills", "pause"], ["closed", "Closed bills", "receipt"], ["void", "Void", "x"]];
// Last loaded lists, per tab. Opening a tab draws these immediately; the fresh data replaces them when it arrives.
const cache = { open: null, closed: null, void: null };

export async function render(el) {
  el.innerHTML = `
    <div class="tabs" role="tablist">
      ${TABS.map(([k, l, ic], i) => `<button class="tab ${i === 0 ? "active" : ""}" data-tab="${k}" role="tab">${icon(ic)}<span>${l}</span></button>`).join("")}
      <a class="btn ghost sm report-entry" href="#/salesreports" title="Sales reports: daily sales, discounts, voids and items">${icon("reports")}<span>Reports</span></a>
    </div>
    <div id="bills-body"></div>`;
  const body = el.querySelector("#bills-body");
  const show = (key) => {
    el.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === key));
    return billTab(key)(body, {});
  };
  el.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
  await show("open");
}

/** One tab as a function that draws into any container: the Bills page and the Sell screen dialogs both use it. */
export function billTab(key) {
  return key === "open" ? openTab : key === "closed" ? closedTab : voidTab;
}

// A saved bill's total: goods after its discounts and VAT, plus service fees. Transfers are not sales, so they are left out.
function billTotal(b) {
  const lines = b.lines || [];
  const goods = calcTotals(lines.filter((l) => l.kind !== "service"), 0, b.billDisc || null);
  const fees = round2(lines.filter((l) => l.kind === "service").reduce((s, l) => s + (Number(l.price) || 0) * (Number(l.qty) || 1), 0));
  return round2(goods.total + fees);
}
const itemsText = (lines = []) => lines.map((l) => `${l.kind === "service" ? "" : `${l.qty} × `}${esc(l.name || "item")}`).join(", ") || "No items";

// The local calendar day (YYYY-MM-DD) of a saved time, so the date filter matches what staff see.
const dayOf = (ts) => {
  const d = ts?.toDate ? ts.toDate() : ts ? new Date(ts) : null;
  return d && !isNaN(d) ? d.toLocaleDateString("en-CA") : "";
};

/** Draws a tab's layout once, then only refreshes its rows when the data or a filter changes. */
function mount(body, key, cfg) {
  if (body.dataset.tab !== key || !body.querySelector(".bills-filter")) {
    body.dataset.tab = key;
    body._sel = new Set();
    body.innerHTML = `
      <section class="card">
        <header class="card-head"><h3>${icon(TABS.find((t) => t[0] === key)[2])}<span>${esc(cfg.title)}</span></h3></header>
        <p class="muted small">${esc(cfg.note)}</p>
        <div class="bills-filter">
          <label>From<input type="date" data-f="from" /></label>
          <label>To<input type="date" data-f="to" /></label>
          <label class="bf-search">Search<input type="search" data-f="q" placeholder="${esc(cfg.placeholder)}" /></label>
          <button type="button" class="btn ghost sm" data-f="clear">Clear</button>
          <span class="badge bf-count"></span>
        </div>
        <div class="bulk-head" data-bulk-head>
          <label class="sel-all"><input type="checkbox" data-f="all" /><span>Select all shown</span></label>
          <span class="bulk-count" data-bulk-count></span>
          <span class="bulk-actions">${(cfg.bulk || []).map((b) => `<button type="button" class="btn ${b.danger ? "ghost danger-text" : "ghost"} sm" data-bulk="${esc(b.kind)}" data-admin="${b.admin ? 1 : 0}" hidden>${esc(b.label)}</button>`).join("")}</span>
        </div>
        <div data-rows></div>
      </section>`;
    body.querySelectorAll('[data-f="from"],[data-f="to"],[data-f="q"]').forEach((i) => i.addEventListener("input", () => paint(body)));
    body.querySelector('[data-f="clear"]').addEventListener("click", () => {
      body.querySelectorAll('[data-f="from"],[data-f="to"],[data-f="q"]').forEach((i) => { i.value = ""; });
      paint(body);
    });
    bindBulk(body);
  }
  body._cfg = { ...cfg, rows: cache[key] };
  paint(body);
}

/** Applies the filter to the rows of the mounted tab. */
function paint(body) {
  const c = body._cfg;
  const out = body.querySelector("[data-rows]");
  const count = body.querySelector(".bf-count");
  if (!c.rows) { out.innerHTML = `<p class="muted">Loading…</p>`; count.textContent = ""; return; }
  const from = body.querySelector('[data-f="from"]').value;
  const to = body.querySelector('[data-f="to"]').value;
  const q = body.querySelector('[data-f="q"]').value.trim().toLowerCase();
  const list = c.rows.filter((r) => {
    const d = c.day(r);
    if (from && d < from) return false;
    if (to && d > to) return false;
    return !q || c.text(r).toLowerCase().includes(q);
  });
  // Ticked rows that no longer exist (after a delete or a reload) are dropped from the selection.
  const sel = body._sel ||= new Set();
  for (const k of [...sel]) if (!c.rows.some((r) => keyOf(r) === k)) sel.delete(k);
  body._list = list;
  out.innerHTML = c.render(list, c.rows.length);
  c.bind(out, list);
  count.textContent = `${list.length} of ${c.rows.length}`;
  syncBulk(body);
}

// ───── bulk selection ─────
// Each tab keeps its ticked rows in body._sel. The top box ticks the rows shown; the bulk buttons act on the ticked rows.
const keyOf = (r) => r.key || r.id;

function syncBulk(body) {
  const head = body.querySelector("[data-bulk-head]");
  if (!head) return;
  const sel = body._sel || new Set();
  const shown = body._list || [];
  const shownOn = shown.filter((r) => sel.has(keyOf(r))).length;
  const all = head.querySelector('[data-f="all"]');
  all.checked = shown.length > 0 && shownOn === shown.length;
  all.indeterminate = shownOn > 0 && shownOn < shown.length;
  head.querySelector("[data-bulk-count]").textContent = sel.size ? `${sel.size} selected` : "Tick rows to act on several at once";
  head.querySelectorAll("[data-bulk]").forEach((b) => { b.hidden = !sel.size || (b.dataset.admin === "1" && !canDelete()); });
  body.querySelectorAll("[data-sel]").forEach((cb) => { cb.checked = sel.has(cb.dataset.sel); });
}

function bindBulk(body) {
  if (body._bulkBound) return;
  body._bulkBound = true;
  body.addEventListener("change", (e) => {
    const t = e.target;
    const sel = body._sel ||= new Set();
    if (t.matches("[data-sel]")) { if (t.checked) sel.add(t.dataset.sel); else sel.delete(t.dataset.sel); }
    else if (t.matches('[data-f="all"]')) (body._list || []).forEach((r) => { if (t.checked) sel.add(keyOf(r)); else sel.delete(keyOf(r)); });
    else return;
    syncBulk(body);
  });
  body.addEventListener("click", (e) => {
    const b = e.target.closest("[data-bulk]");
    if (!b || !body._cfg) return;
    const sel = body._sel || new Set();
    const rows = (body._cfg.rows || []).filter((r) => sel.has(keyOf(r)));
    const action = (body._cfg.bulk || []).find((x) => x.kind === b.dataset.bulk);
    if (rows.length && action) action.run(rows, body);
  });
}

// Runs an action on each row in turn. One failure does not stop the rest; the result says how many worked.
async function eachRow(rows, fn) {
  let done = 0, failed = 0, first = null;
  for (const r of rows) {
    try { await fn(r); done++; } catch (err) { failed++; first ||= err; }
  }
  return { done, failed, first };
}
function bulkToast(verb, res) {
  if (res.failed) toast(`${res.done} ${verb}, ${res.failed} failed: ${deleteError(res.first)}`, "error");
  else toast(`${res.done} ${verb}`, "success");
}
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

async function openTab(body, ctx = {}) {
  const fresh = () => getDocs(query(collection(db, "openBills"), orderBy("updatedAt", "desc"), limit(50))).catch(() => ({ docs: [] }));
  const reload = () => openTab(body, ctx);
  const cfg = {
    key: "open", title: "Open bills", placeholder: "Customer, cashier or item",
    note: "A bill stays here until it is closed (charged) or voided. Open one to finish it on the Sell screen.",
    day: (b) => dayOf(b.updatedAt || b.createdAt),
    text: (b) => `${b.customerName || ""} ${b.byName || ""} ${(b.lines || []).map((l) => l.name || "").join(" ")}`,
    render: (list, total) => list.length ? `<div class="bill-list">${list.map(openRow).join("")}</div>`
      : `<div class="empty-state small">${icon("pause")}<p>${total ? "No bills match this filter." : "No open bills. Use Hold on the Sell screen to keep a bill for later."}</p></div>`,
    bulk: [
      { kind: "void", label: "Void selected", run: (rows) => askReason(`Void ${plural(rows.length, "open bill")}`, async (reason) => {
          const res = await eachRow(rows, (bill) => voidOpenBill(bill, reason));
          bulkToast("voided", res);
          body._sel = new Set();
          await reload();
        }) },
      { kind: "delete", label: "Delete selected", danger: true, admin: true, run: async (rows) => {
          const ok = await confirmBox(`Delete ${plural(rows.length, "open bill")}? They are removed without a void record.`, { title: "Delete open bills", confirmText: "Delete", tone: "error" });
          if (!ok) return;
          const res = await eachRow(rows, (bill) => deleteDoc(doc(db, "openBills", bill.id)));
          if (res.done) await audit("bill.delete", { source: "open bill", count: res.done });
          bulkToast("deleted", res);
          body._sel = new Set();
          await reload();
        } },
    ],
    bind: (c, list) => {
      c.querySelectorAll("[data-open-bill]").forEach((b) => b.addEventListener("click", () => {
        // On the Sell screen the bill is loaded straight onto the check; on the Bills page it opens the Sell screen.
        if (ctx.resume) return ctx.resume(b.dataset.openBill);
        sessionStorage.setItem("medipos.resumeBill", b.dataset.openBill);
        location.hash = "#/pos";
      }));
      c.querySelectorAll("[data-void-open]").forEach((b) => b.addEventListener("click", () => {
        const bill = list.find((x) => x.id === b.dataset.voidOpen);
        askReason("Void this open bill", async (reason) => {
          await voidOpenBill(bill, reason);
          toast("Open bill voided", "info");
          await reload();
        });
      }));
      c.querySelectorAll("[data-delete-open]").forEach((b) => b.addEventListener("click", async () => {
        const bill = list.find((x) => x.id === b.dataset.deleteOpen);
        const ok = await confirmBox(`Delete the open bill for ${bill.customerName || "Walk-in"}? It is removed without a void record.`, { title: "Delete open bill", confirmText: "Delete", tone: "error" });
        if (!ok) return;
        try { await deleteDoc(doc(db, "openBills", bill.id)); } catch (err) { return toast(deleteError(err), "error"); }
        await audit("bill.delete", { source: "open bill", total: billTotal(bill) });
        toast("Open bill deleted", "info");
        await reload();
      }));
    },
  };
  mount(body, "open", cfg);
  if (!cache.open) body._cfg.rows = null;
  const snap = await fresh();
  cache.open = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (body.dataset.tab === "open") { body._cfg.rows = cache.open; paint(body); }
}

// Voids one open bill: a record is kept in Void, and the bill leaves Open bills.
async function voidOpenBill(bill, reason) {
  const total = billTotal(bill);
  await addDoc(collection(db, "voidedBills"), {
    source: "open bill", ref: bill.id, reason, total, byName: session.name, byUid: session.uid,
    lines: (bill.lines || []).map((l) => ({ name: l.name || "item", qty: l.qty, unit: l.unit || "", price: l.price, total: round2((Number(l.price) || 0) * (Number(l.qty) || 0)) })),
    createdAt: serverTimestamp(),
  });
  await deleteDoc(doc(db, "openBills", bill.id));
  await audit("bill.void", { source: "open bill", total, reason });
}

const openRow = (b) => `
  <div class="bill-row">
    <input type="checkbox" class="sel-box" data-sel="${esc(b.id)}" aria-label="Select this open bill" />
    <div class="bill-row-info">
      <strong>${esc(b.customerName || "Walk-in")} · ${esc(b.byName || "")}</strong>
      <small>${fmtDateTime(b.updatedAt || b.createdAt)} · ${itemsText(b.lines)}</small>
      <small><b>${money(billTotal(b))}</b></small>
    </div>
    <div class="row-actions">
      <button class="btn primary sm" data-open-bill="${esc(b.id)}">Open</button>
      <button class="btn ghost sm" data-void-open="${esc(b.id)}">Void</button>
      ${canDelete() ? `<button class="btn ghost sm danger-text" data-delete-open="${esc(b.id)}">Delete</button>` : ""}
    </div>
  </div>`;

const canDelete = () => canAct("pos", "delete");

/**
 * Voids a closed sale: its stock goes back into the batches it came from, a credit sale comes off the customer's balance,
 * and its journal entry is reversed. With reopen, its items also go back onto a check in Open bills, to change and charge again.
 */
export async function voidSale(saleId, reason, { reopen = false } = {}) {
  const saleRef = doc(db, "sales", saleId);
  return runTransaction(db, async (tx) => {
    // Reads first.
    const snap = await tx.get(saleRef);
    if (!snap.exists()) throw new Error("This sale is no longer there.");
    const s = snap.data();
    if (s.status === "voided") throw new Error(`${s.invoiceNo} is already voided.`);
    if ((Number(s.serviceCount) || 0) > 0) throw new Error("A bill with services cannot be voided here. Reverse it from Accounts.");
    const items = (s.items || []).filter((i) => i.kind !== "service" && i.productId);
    const productIds = [...new Set(items.map((i) => i.productId))];
    const products = {};
    for (const id of productIds) products[id] = await tx.get(doc(db, "products", id));
    const batchIds = [...new Set(items.flatMap((i) => (i.batches || []).map((b) => b.id)))];
    const batches = {};
    for (const id of batchIds) batches[id] = await tx.get(doc(db, "batches", id));
    const jRef = s.journalId ? doc(db, "journal", s.journalId) : null;
    const jSnap = jRef ? await tx.get(jRef) : null;
    const credit = settings.paymentMethods?.find((m) => m.key === s.payment)?.credit;
    const cRef = credit && s.customerId ? doc(db, "customers", s.customerId) : null;
    const cSnap = cRef ? await tx.get(cRef) : null;

    // Writes after the reads.
    let reversalJv = null;
    if (jSnap?.exists() && jSnap.data().status !== "reversed") {
      const v = jSnap.data();
      reversalJv = await reserveJv(tx);
      const entry = buildJournal({
        date: todayISO(),
        memo: `Void of ${s.invoiceNo}${reason ? ` · ${reason}` : ""}`,
        ref: s.invoiceNo,
        lines: (v.lines || []).map((l) => ({ account: l.account, debit: l.credit || 0, credit: l.debit || 0 })),
      });
      writeVoucher(tx, doc(collection(db, "journal")), { ...entry, reverses: v.jvNo }, reversalJv, "reversal");
      tx.update(jRef, { status: "reversed", reversedBy: reversalJv });
    }
    const addStock = {};
    for (const it of items) addStock[it.productId] = (addStock[it.productId] || 0) + (Number(it.pieces) || 0);
    for (const id of productIds) {
      if (products[id].exists()) tx.update(products[id].ref, { stock: (Number(products[id].data().stock) || 0) + addStock[id], updatedAt: serverTimestamp() });
    }
    const addBatch = {};
    for (const it of items) for (const b of it.batches || []) addBatch[b.id] = (addBatch[b.id] || 0) + (Number(b.pieces) || 0);
    for (const id of batchIds) {
      if (batches[id].exists()) tx.update(batches[id].ref, { remaining: (Number(batches[id].data().remaining) || 0) + (addBatch[id] || 0) });
    }
    if (cSnap?.exists()) tx.update(cRef, { balance: increment(-(Number(s.total) || 0)) });
    tx.update(saleRef, { status: "voided", voidReason: reason || "", voidedBy: session.name, voidedAt: serverTimestamp(), voidedJv: reversalJv, reopened: reopen });
    tx.set(doc(collection(db, "voidedBills")), {
      source: reopen ? "closed sale (reopened)" : "closed sale", ref: s.invoiceNo, reason: reason || "", total: Number(s.total) || 0,
      lines: items.map((i) => ({ name: i.name || "item", qty: i.qty, unit: i.unit || "", price: i.price, total: i.lineTotal || 0 })),
      byName: session.name, byUid: session.uid, createdAt: serverTimestamp(),
    });
    let openId = null;
    if (reopen) {
      const openRef = doc(collection(db, "openBills"));
      openId = openRef.id;
      const lines = items.map((it) => {
        const p = products[it.productId].exists() ? products[it.productId].data() : {};
        const units = unitsOf(p);
        const u = units.find((x) => x.name === it.unit) || units[0] || { key: "piece", price: it.price };
        return { key: `${it.productId}|${u.key}`, id: it.productId, unitKey: u.key, qty: Number(it.qty) || 1, price: Number(it.price) || 0, disc: it.itemDiscount || null };
      });
      tx.set(openRef, {
        lines, billDisc: s.billDiscount || null, customerId: s.customerId || "", customerName: s.customerName || "Walk-in",
        pay: s.payment || "cash", status: "open", reopenedFrom: s.invoiceNo, byName: session.name, byUid: session.uid,
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
    }
    return { invoiceNo: s.invoiceNo, openId };
  });
}

function askReason(title, onOk) {
  openModal(title, `
    <form id="rs-form" class="form-grid">
      <label class="span-2">Reason<textarea name="reason" required rows="3" minlength="3" placeholder="Why is this being voided?"></textarea></label>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Back</button><button class="btn primary" type="submit">Void</button></div>
    </form>`, (mb, close) => {
    mb.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(mb.querySelector("#rs-form"), async (e) => {
      const reason = String(new FormData(e.target).get("reason") || "").trim();
      if (reason.length < 3) return fieldError(e.target, "reason", "Write the reason (at least 3 letters).");
      await onOk(reason);
      close();
    });
  }, { stack: true });
}

async function closedTab(body, ctx = {}) {
  const reload = () => closedTab(body, ctx);
  const cfg = {
    key: "closed", title: "Closed bills", placeholder: "Invoice, cashier, payment or customer",
    note: "Every bill that was charged, newest first. A bill voided later shows its status here and under Void.",
    day: (s) => dayOf(s.createdAt),
    text: (s) => `${s.invoiceNo || ""} ${s.cashier || ""} ${s.paymentLabel || s.payment || ""} ${s.customerName || ""}`,
    render: (list, total) => `<div class="table-wrap"><table class="table">
        <thead><tr><th class="sel-col"></th><th>Invoice</th><th>Date</th><th>Cashier</th><th>Payment</th><th class="r">Total</th><th>Status</th><th></th></tr></thead>
        <tbody>${list.length ? list.map((s) => `<tr>
          <td class="sel-col"><input type="checkbox" class="sel-box" data-sel="${esc(s.id)}" aria-label="Select this bill" /></td>
          <td>${esc(s.invoiceNo || "")}</td><td>${fmtDateTime(s.createdAt)}</td><td>${esc(s.cashier || "")}</td>
          <td>${esc(s.paymentLabel || s.payment || "")}</td><td class="r">${money(s.total)}</td><td>${statusText(s)}</td>
          <td class="r row-actions"><button type="button" class="btn ghost sm" data-reprint="${esc(s.id)}">${icon("print")}<span>Reprint</span></button>${s.status === "voided" ? "" : `<button type="button" class="btn ghost sm" data-reopen-sale="${esc(s.id)}">Reopen</button><button type="button" class="btn ghost sm" data-void-sale="${esc(s.id)}">Void</button>`}${canDelete() ? `<button type="button" class="btn ghost sm danger-text" data-delete-sale="${esc(s.id)}">Delete</button>` : ""}</td></tr>`).join("")
          : `<tr><td colspan="8" class="muted">${total ? "No bills match this filter." : "No closed bills yet."}</td></tr>`}</tbody>
      </table></div>`,
    bulk: [
      { kind: "void", label: "Void selected", run: (rows) => {
          // A voided bill is skipped; the rest are voided one by one with the same reason.
          const todo = rows.filter((s) => s.status !== "voided");
          if (!todo.length) return toast("The selected bills are already voided.", "info");
          askReason(`Void ${plural(todo.length, "closed bill")}`, async (reason) => {
            const res = await eachRow(todo, (s) => voidSale(s.id, reason));
            bulkToast("voided. Stock and journal entries reversed", res);
            body._sel = new Set();
            await reload();
          });
        } },
      { kind: "delete", label: "Delete selected", danger: true, admin: true, run: async (rows) => {
          const ok = await confirmBox(`Delete ${plural(rows.length, "closed bill")}? The sale records are removed from the database. Stock and journal entries made for them are not reversed.`, { title: "Delete closed bills", confirmText: "Delete", tone: "error" });
          if (!ok) return;
          const res = await eachRow(rows, (s) => deleteDoc(doc(db, "sales", s.id)));
          if (res.done) await audit("sale.delete", { count: res.done, invoices: rows.map((s) => s.invoiceNo).join(", ") });
          bulkToast("deleted", res);
          body._sel = new Set();
          await reload();
        } },
    ],
    bind: (c, list) => {
      c.querySelectorAll("[data-reprint]").forEach((b) => b.addEventListener("click", () => {
        const s = list.find((x) => x.id === b.dataset.reprint);
        if (s) choosePrint(saleForPrint(s));
      }));
      c.querySelectorAll("[data-void-sale]").forEach((b) => b.addEventListener("click", () => {
        const sale = list.find((x) => x.id === b.dataset.voidSale);
        askReason(`Void ${sale.invoiceNo || "closed bill"}`, async (reason) => {
          try { await voidSale(sale.id, reason); toast("Closed bill voided. Stock and journal entry reversed.", "success"); }
          catch (err) { toast(err.message, "error"); }
          await reload();
        });
      }));
      c.querySelectorAll("[data-reopen-sale]").forEach((b) => b.addEventListener("click", async () => {
        const sale = list.find((x) => x.id === b.dataset.reopenSale);
        const ok = await confirmBox(`Reopen ${sale.invoiceNo || "this bill"}? It is voided, and its items go back to Open bills to change and charge again.`, { title: "Reopen closed bill", confirmText: "Reopen", tone: "warn" });
        if (!ok) return;
        try {
          const r = await voidSale(sale.id, "Reopened for adjustment", { reopen: true });
          toast(`${r.invoiceNo} is open again. Find it under Open bills.`, "success");
        } catch (err) { toast(err.message, "error"); }
        await reload();
      }));
      c.querySelectorAll("[data-delete-sale]").forEach((b) => b.addEventListener("click", async () => {
        const sale = list.find((x) => x.id === b.dataset.deleteSale);
        const ok = await confirmBox(`Delete invoice ${sale.invoiceNo || ""}? The sale record is removed from the database. Stock and journal entries made for it are not reversed.`, { title: "Delete closed bill", confirmText: "Delete", tone: "error" });
        if (!ok) return;
        try { await deleteDoc(doc(db, "sales", sale.id)); } catch (err) { return toast(deleteError(err), "error"); }
        await audit("sale.delete", { invoiceNo: sale.invoiceNo, total: sale.total });
        toast("Closed bill deleted", "info");
        await reload();
      }));
    },
  };
  mount(body, "closed", cfg);
  if (!cache.closed) body._cfg.rows = null;
  const snap = await getDocs(query(collection(db, "sales"), orderBy("createdAt", "desc"), limit(100))).catch(() => ({ docs: [] }));
  cache.closed = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (body.dataset.tab === "closed") { body._cfg.rows = cache.closed; paint(body); }
}

// Why a delete was refused, in words the cashier can act on.
const deleteError = (err) => (err?.code === "permission-denied" ? "Only an administrator can delete this record." : err?.message || "Could not delete.");

const statusText = (s) => (s.status === "voided" ? "Voided" : s.status === "partly voided" ? "Partly voided" : s.status === "returned" ? "Returned" : "Closed");

async function voidTab(body, ctx = {}) {
  const reload = () => voidTab(body, ctx);
  const cfg = {
    key: "void", title: "Void", placeholder: "Reference, reason or who did it",
    note: "Every bill, item or sale that was voided, with the reason and who did it.",
    day: (r) => dayOf(r.when),
    text: (r) => `${r.kind} ${r.ref || ""} ${r.reason || ""} ${r.by || ""}`,
    render: (list, total) => `<div class="table-wrap"><table class="table">
        <thead><tr><th class="sel-col"></th><th>Date</th><th>What</th><th>Reference</th><th>Reason</th><th>By</th><th class="r">Amount</th><th></th></tr></thead>
        <tbody>${list.length ? list.slice(0, 200).map((r) => `<tr>
          <td class="sel-col"><input type="checkbox" class="sel-box" data-sel="${esc(keyOf(r))}" aria-label="Select this record" /></td>
          <td>${fmtDateTime(r.when)}</td><td>${esc(r.kind)}</td><td>${esc(r.ref || "")}</td><td>${esc(r.reason || "")}</td>
          <td>${esc(r.by || "")}</td><td class="r">${money(r.total || 0)}</td>
          <td class="r">${canDelete() ? `<button type="button" class="btn ghost sm danger-text" data-delete-void="${esc(r.id)}" data-coll="${esc(r.coll)}">Delete</button>` : ""}</td></tr>`).join("")
          : `<tr><td colspan="8" class="muted">${total ? "No voids match this filter." : "No voids yet."}</td></tr>`}</tbody>
      </table></div>`,
    bulk: [
      { kind: "delete", label: "Delete selected", danger: true, admin: true, run: async (rows) => {
          const ok = await confirmBox(`Delete ${plural(rows.length, "void record")}? They are removed from the database.`, { title: "Delete void records", confirmText: "Delete", tone: "error" });
          if (!ok) return;
          const res = await eachRow(rows, (r) => deleteDoc(doc(db, r.coll, r.id)));
          if (res.done) await audit("void.delete", { count: res.done });
          bulkToast("deleted", res);
          body._sel = new Set();
          await reload();
        } },
    ],
    bind: (c, list) => c.querySelectorAll("[data-delete-void]").forEach((b) => b.addEventListener("click", async () => {
      const row = list.find((x) => x.id === b.dataset.deleteVoid);
      const ok = await confirmBox(`Delete this void record (${row.kind})? It is removed from the database.`, { title: "Delete void record", confirmText: "Delete", tone: "error" });
      if (!ok) return;
      try { await deleteDoc(doc(db, row.coll, row.id)); } catch (err) { return toast(deleteError(err), "error"); }
      await audit("void.delete", { kind: row.kind, ref: row.ref, total: row.total });
      toast("Void record deleted", "info");
      await reload();
    })),
  };
  mount(body, "void", cfg);
  if (!cache.void) body._cfg.rows = null;
  const [vSnap, rSnap] = await Promise.all([
    getDocs(query(collection(db, "voidedBills"), orderBy("createdAt", "desc"), limit(100))).catch(() => ({ docs: [] })),
    // Voids of charged sales are returns records with type "void"; they are filtered here to avoid a composite index.
    getDocs(query(collection(db, "returns"), orderBy("createdAt", "desc"), limit(100))).catch(() => ({ docs: [] })),
  ]);
  const rows = [
    ...vSnap.docs.map((d) => {
      const v = d.data();
      const kind = v.source === "item" ? "Item removed" : v.source === "open bill" ? "Open bill voided" : "Bill voided";
      return { id: d.id, key: `voidedBills:${d.id}`, coll: "voidedBills", when: v.createdAt, kind, ref: v.ref ? `#${String(v.ref).slice(0, 6)}` : "", reason: v.reason, by: v.byName, total: v.total };
    }),
    ...rSnap.docs.filter((d) => d.data().type === "void").map((d) => {
      const r = d.data();
      return { id: d.id, key: `returns:${d.id}`, coll: "returns", when: r.createdAt, kind: "Sale voided", ref: r.invoiceNo || "", reason: r.reason, by: r.staffName, total: r.total };
    }),
  ].sort((a, b) => (b.when?.toMillis?.() || 0) - (a.when?.toMillis?.() || 0));
  cache.void = rows;
  if (body.dataset.tab === "void") { body._cfg.rows = rows; paint(body); }
}
