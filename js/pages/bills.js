// Bills: open bills (kept until they are closed or voided), closed bills (charged sales), and voids (every bill, item or sale voided, with its reason).
// Each tab has a date filter (from / to) and a search box. The lists are kept in memory, so a tab shows at once and refreshes in the background.
import { db, collection, doc, getDocs, addDoc, deleteDoc, query, orderBy, limit, serverTimestamp } from "../firebase.js";
import { esc, icon, toast, openModal, money, fmtDateTime, calcTotals, round2, audit, session, confirmBox } from "../core.js";
import { printReceipt, saleForPrint } from "../print.js";

const TABS = [["open", "Open bills", "pause"], ["closed", "Closed bills", "receipt"], ["void", "Void", "x"]];
// Last loaded lists, per tab. Opening a tab draws these immediately; the fresh data replaces them when it arrives.
const cache = { open: null, closed: null, void: null };

export async function render(el) {
  el.innerHTML = `
    <div class="tabs" role="tablist">
      ${TABS.map(([k, l, ic], i) => `<button class="tab ${i === 0 ? "active" : ""}" data-tab="${k}" role="tab">${icon(ic)}<span>${l}</span></button>`).join("")}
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
        <div data-rows></div>
      </section>`;
    body.querySelectorAll('[data-f="from"],[data-f="to"],[data-f="q"]').forEach((i) => i.addEventListener("input", () => paint(body)));
    body.querySelector('[data-f="clear"]').addEventListener("click", () => {
      body.querySelectorAll('[data-f="from"],[data-f="to"],[data-f="q"]').forEach((i) => { i.value = ""; });
      paint(body);
    });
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
  out.innerHTML = c.render(list, c.rows.length);
  c.bind(out, list);
  count.textContent = `${list.length} of ${c.rows.length}`;
}

async function openTab(body, ctx = {}) {
  const fresh = () => getDocs(query(collection(db, "openBills"), orderBy("updatedAt", "desc"), limit(50))).catch(() => ({ docs: [] }));
  const cfg = {
    key: "open", title: "Open bills", placeholder: "Customer, cashier or item",
    note: "A bill stays here until it is closed (charged) or voided. Open one to finish it on the Sell screen.",
    day: (b) => dayOf(b.updatedAt || b.createdAt),
    text: (b) => `${b.customerName || ""} ${b.byName || ""} ${(b.lines || []).map((l) => l.name || "").join(" ")}`,
    render: (list, total) => list.length ? `<div class="bill-list">${list.map(openRow).join("")}</div>`
      : `<div class="empty-state small">${icon("pause")}<p>${total ? "No bills match this filter." : "No open bills. Use Hold on the Sell screen to keep a bill for later."}</p></div>`,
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
          const total = billTotal(bill);
          await addDoc(collection(db, "voidedBills"), {
            source: "open bill", ref: bill.id, reason, total, byName: session.name, byUid: session.uid,
            lines: (bill.lines || []).map((l) => ({ name: l.name || "item", qty: l.qty, unit: l.unit || "", price: l.price, total: round2((Number(l.price) || 0) * (Number(l.qty) || 0)) })),
            createdAt: serverTimestamp(),
          });
          await deleteDoc(doc(db, "openBills", bill.id));
          await audit("bill.void", { source: "open bill", total, reason });
          toast("Open bill voided", "info");
          await openTab(body, ctx);
        });
      }));
      c.querySelectorAll("[data-delete-open]").forEach((b) => b.addEventListener("click", async () => {
        const bill = list.find((x) => x.id === b.dataset.deleteOpen);
        const ok = await confirmBox(`Delete the open bill for ${bill.customerName || "Walk-in"}? It is removed without a void record.`, { title: "Delete open bill", confirmText: "Delete", tone: "error" });
        if (!ok) return;
        await deleteDoc(doc(db, "openBills", bill.id));
        await audit("bill.delete", { source: "open bill", total: billTotal(bill) });
        toast("Open bill deleted", "info");
        await openTab(body, ctx);
      }));
    },
  };
  mount(body, "open", cfg);
  if (!cache.open) body._cfg.rows = null;
  const snap = await fresh();
  cache.open = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (body.dataset.tab === "open") { body._cfg.rows = cache.open; paint(body); }
}

const openRow = (b) => `
  <div class="bill-row">
    <div class="bill-row-info">
      <strong>${esc(b.customerName || "Walk-in")} · ${esc(b.byName || "")}</strong>
      <small>${fmtDateTime(b.updatedAt || b.createdAt)} · ${itemsText(b.lines)}</small>
      <small><b>${money(billTotal(b))}</b></small>
    </div>
    <div class="row-actions">
      <button class="btn primary sm" data-open-bill="${esc(b.id)}">Open</button>
      <button class="btn ghost sm" data-void-open="${esc(b.id)}">Void</button>
      <button class="btn ghost sm danger-text" data-delete-open="${esc(b.id)}">Delete</button>
    </div>
  </div>`;

function askReason(title, onOk) {
  openModal(title, `
    <form id="rs-form" class="form-grid">
      <label class="span-2">Reason<textarea name="reason" required rows="3" minlength="3" placeholder="Why is this being voided?"></textarea></label>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Back</button><button class="btn primary" type="submit">Void</button></div>
    </form>`, (mb, close) => {
    mb.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(mb.querySelector("#rs-form"), async (e) => {
      const reason = String(new FormData(e.target).get("reason") || "").trim();
      if (reason.length < 3) return toast("Write the reason (at least 3 letters).", "error");
      await onOk(reason);
      close();
    });
  });
}

async function closedTab(body, ctx = {}) {
  const cfg = {
    key: "closed", title: "Closed bills", placeholder: "Invoice, cashier, payment or customer",
    note: "Every bill that was charged, newest first. A bill voided later shows its status here and under Void.",
    day: (s) => dayOf(s.createdAt),
    text: (s) => `${s.invoiceNo || ""} ${s.cashier || ""} ${s.paymentLabel || s.payment || ""} ${s.customerName || ""}`,
    render: (list, total) => `<div class="table-wrap"><table class="table">
        <thead><tr><th>Invoice</th><th>Date</th><th>Cashier</th><th>Payment</th><th class="r">Total</th><th>Status</th><th></th></tr></thead>
        <tbody>${list.length ? list.map((s) => `<tr>
          <td>${esc(s.invoiceNo || "")}</td><td>${fmtDateTime(s.createdAt)}</td><td>${esc(s.cashier || "")}</td>
          <td>${esc(s.paymentLabel || s.payment || "")}</td><td class="r">${money(s.total)}</td><td>${statusText(s)}</td>
          <td class="r row-actions"><button type="button" class="btn ghost sm" data-reprint="${esc(s.id)}">${icon("print")}<span>Reprint</span></button><button type="button" class="btn ghost sm danger-text" data-delete-sale="${esc(s.id)}">Delete</button></td></tr>`).join("")
          : `<tr><td colspan="7" class="muted">${total ? "No bills match this filter." : "No closed bills yet."}</td></tr>`}</tbody>
      </table></div>`,
    bind: (c, list) => {
      c.querySelectorAll("[data-reprint]").forEach((b) => b.addEventListener("click", () => {
        const s = list.find((x) => x.id === b.dataset.reprint);
        if (s) printReceipt(saleForPrint(s), "thermal");
      }));
      c.querySelectorAll("[data-delete-sale]").forEach((b) => b.addEventListener("click", async () => {
        const sale = list.find((x) => x.id === b.dataset.deleteSale);
        const ok = await confirmBox(`Delete invoice ${sale.invoiceNo || ""}? The sale record is removed from the database. Stock and journal entries made for it are not reversed.`, { title: "Delete closed bill", confirmText: "Delete", tone: "error" });
        if (!ok) return;
        await deleteDoc(doc(db, "sales", sale.id));
        await audit("sale.delete", { invoiceNo: sale.invoiceNo, total: sale.total });
        toast("Closed bill deleted", "info");
        await closedTab(body, ctx);
      }));
    },
  };
  mount(body, "closed", cfg);
  if (!cache.closed) body._cfg.rows = null;
  const snap = await getDocs(query(collection(db, "sales"), orderBy("createdAt", "desc"), limit(100))).catch(() => ({ docs: [] }));
  cache.closed = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (body.dataset.tab === "closed") { body._cfg.rows = cache.closed; paint(body); }
}

const statusText = (s) => (s.status === "voided" ? "Voided" : s.status === "partly voided" ? "Partly voided" : s.status === "returned" ? "Returned" : "Closed");

async function voidTab(body, ctx = {}) {
  const cfg = {
    key: "void", title: "Void", placeholder: "Reference, reason or who did it",
    note: "Every bill, item or sale that was voided, with the reason and who did it.",
    day: (r) => dayOf(r.when),
    text: (r) => `${r.kind} ${r.ref || ""} ${r.reason || ""} ${r.by || ""}`,
    render: (list, total) => `<div class="table-wrap"><table class="table">
        <thead><tr><th>Date</th><th>What</th><th>Reference</th><th>Reason</th><th>By</th><th class="r">Amount</th><th></th></tr></thead>
        <tbody>${list.length ? list.slice(0, 200).map((r) => `<tr>
          <td>${fmtDateTime(r.when)}</td><td>${esc(r.kind)}</td><td>${esc(r.ref || "")}</td><td>${esc(r.reason || "")}</td>
          <td>${esc(r.by || "")}</td><td class="r">${money(r.total || 0)}</td>
          <td class="r"><button type="button" class="btn ghost sm danger-text" data-delete-void="${esc(r.id)}" data-coll="${esc(r.coll)}">Delete</button></td></tr>`).join("")
          : `<tr><td colspan="7" class="muted">${total ? "No voids match this filter." : "No voids yet."}</td></tr>`}</tbody>
      </table></div>`,
    bind: (c, list) => c.querySelectorAll("[data-delete-void]").forEach((b) => b.addEventListener("click", async () => {
      const row = list.find((x) => x.id === b.dataset.deleteVoid);
      const ok = await confirmBox(`Delete this void record (${row.kind})? It is removed from the database.`, { title: "Delete void record", confirmText: "Delete", tone: "error" });
      if (!ok) return;
      await deleteDoc(doc(db, row.coll, row.id));
      await audit("void.delete", { kind: row.kind, ref: row.ref, total: row.total });
      toast("Void record deleted", "info");
      await voidTab(body, ctx);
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
      return { id: d.id, coll: "voidedBills", when: v.createdAt, kind, ref: v.ref ? `#${String(v.ref).slice(0, 6)}` : "", reason: v.reason, by: v.byName, total: v.total };
    }),
    ...rSnap.docs.filter((d) => d.data().type === "void").map((d) => {
      const r = d.data();
      return { id: d.id, coll: "returns", when: r.createdAt, kind: "Sale voided", ref: r.invoiceNo || "", reason: r.reason, by: r.staffName, total: r.total };
    }),
  ].sort((a, b) => (b.when?.toMillis?.() || 0) - (a.when?.toMillis?.() || 0));
  cache.void = rows;
  if (body.dataset.tab === "void") { body._cfg.rows = rows; paint(body); }
}
