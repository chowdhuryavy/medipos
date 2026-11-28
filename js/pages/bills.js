// Bills: open bills (kept until they are closed or voided), closed bills (charged sales), and voids (every bill, item or sale voided, with its reason).
// Each tab has a date filter (from / to) and a search box. The filter works on the bills loaded for the tab, newest first.
import { db, collection, doc, getDocs, addDoc, deleteDoc, query, orderBy, limit, serverTimestamp } from "../firebase.js";
import { esc, icon, toast, openModal, onSubmit, onDelegated, money, fmtDateTime, calcTotals, round2, audit, session } from "../core.js";
import { printReceipt, saleForPrint } from "../print.js";

const TABS = [["open", "Open bills", "pause"], ["closed", "Closed bills", "accounting"], ["void", "Void", "x"]];

export async function render(el) {
  el.innerHTML = `
    <div class="tabs" role="tablist">
      ${TABS.map(([k, l, ic], i) => `<button class="tab ${i === 0 ? "active" : ""}" data-tab="${k}" role="tab">${icon(ic)}<span>${l}</span></button>`).join("")}
    </div>
    <div id="bills-body"></div>`;
  const body = el.querySelector("#bills-body");
  const show = async (key) => {
    el.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === key));
    body.innerHTML = `<section class="card"><p class="muted">Loading…</p></section>`;
    if (key === "open") return openTab(body);
    if (key === "closed") return closedTab(body);
    return voidTab(body);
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

const filterBar = (placeholder) => `
  <div class="bills-filter">
    <label>From<input type="date" data-f="from" /></label>
    <label>To<input type="date" data-f="to" /></label>
    <label class="bf-search">Search<input type="search" data-f="q" placeholder="${esc(placeholder)}" /></label>
    <button type="button" class="btn ghost sm" data-f="clear">Clear</button>
    <span class="badge bf-count"></span>
  </div>`;

/** Wires the filter bar in root to the rows: each change filters the loaded rows and redraws the list. */
function applyFilter(root, rows, { day, text, render, bind }) {
  const inputs = root.querySelectorAll('[data-f="from"],[data-f="to"],[data-f="q"]');
  const apply = () => {
    const from = root.querySelector('[data-f="from"]').value;
    const to = root.querySelector('[data-f="to"]').value;
    const q = root.querySelector('[data-f="q"]').value.trim().toLowerCase();
    const list = rows.filter((r) => {
      const d = day(r);
      if (from && d < from) return false;
      if (to && d > to) return false;
      return !q || text(r).toLowerCase().includes(q);
    });
    const out = root.querySelector("[data-rows]");
    out.innerHTML = render(list, rows.length);
    bind(out);
    root.querySelector(".bf-count").textContent = `${list.length} of ${rows.length}`;
  };
  inputs.forEach((i) => i.addEventListener("input", apply));
  root.querySelector('[data-f="clear"]').addEventListener("click", () => { inputs.forEach((i) => { i.value = ""; }); apply(); });
  apply();
}

async function openTab(body, ctx = {}) {
  const snap = await getDocs(query(collection(db, "openBills"), orderBy("updatedAt", "desc"), limit(100))).catch(() => ({ docs: [] }));
  const bills = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>Open bills</h3></header>
      <p class="muted small">A bill stays here until it is closed (charged) or voided. Open one to finish it on the Sell screen.</p>
      ${filterBar("Customer, cashier or item")}
      <div data-rows></div>
    </section>`;
  const row = (b) => `
    <div class="held-row">
      <div><strong>${esc(b.customerName || "Walk-in")} · ${esc(b.byName || "")}</strong>
        <small>${fmtDateTime(b.updatedAt || b.createdAt)} · ${itemsText(b.lines)}</small>
        <small><b>${money(billTotal(b))}</b></small></div>
      <div class="row-actions">
        <button class="btn primary sm" data-open-bill="${esc(b.id)}">Open</button>
        <button class="btn ghost sm hover-danger" data-void-open="${esc(b.id)}">Void</button>
      </div>
    </div>`;
  applyFilter(body, bills, {
    day: (b) => dayOf(b.updatedAt || b.createdAt),
    text: (b) => `${b.customerName || ""} ${b.byName || ""} ${(b.lines || []).map((l) => l.name || "").join(" ")}`,
    render: (list, total) => list.length ? `<div class="stack">${list.map(row).join("")}</div>`
      : `<div class="empty-state small">${icon("pause")}<p>${total ? "No bills match this filter." : "No open bills. Use Hold on the Sell screen to keep a bill for later."}</p></div>`,
    bind: (c) => {
      c.querySelectorAll("[data-open-bill]").forEach((b) => b.addEventListener("click", () => {
        // On the Sell screen the bill is loaded straight onto the check; on the Bills page it opens the Sell screen.
        if (ctx.resume) return ctx.resume(b.dataset.openBill);
        sessionStorage.setItem("medipos.resumeBill", b.dataset.openBill);
        location.hash = "#/pos";
      }));
      c.querySelectorAll("[data-void-open]").forEach((b) => b.addEventListener("click", () => {
        const bill = bills.find((x) => x.id === b.dataset.voidOpen);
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
    },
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
      if (reason.length < 3) return toast("Write the reason (at least 3 letters).", "error");
      await onOk(reason);
      close();
    });
  });
}

async function closedTab(body, ctx = {}) {
  const snap = await getDocs(query(collection(db, "sales"), orderBy("createdAt", "desc"), limit(100))).catch(() => ({ docs: [] }));
  const sales = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const statusText = (s) => (s.status === "voided" ? "Voided" : s.status === "partly voided" ? "Partly voided" : s.status === "returned" ? "Returned" : "Closed");
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>Closed bills</h3></header>
      <p class="muted small">Every bill that was charged, newest first. A bill voided later shows its status here and under Void.</p>
      ${filterBar("Invoice, cashier, payment or customer")}
      <div data-rows></div>
    </section>`;
  applyFilter(body, sales, {
    day: (s) => dayOf(s.createdAt),
    text: (s) => `${s.invoiceNo || ""} ${s.cashier || ""} ${s.paymentLabel || s.payment || ""} ${s.customerName || ""}`,
    render: (list, total) => `<div class="table-wrap"><table class="table">
        <thead><tr><th>Invoice</th><th>Date</th><th>Cashier</th><th>Payment</th><th class="r">Total</th><th>Status</th><th></th></tr></thead>
        <tbody>${list.length ? list.map((s) => `<tr>
          <td>${esc(s.invoiceNo || "")}</td><td>${fmtDateTime(s.createdAt)}</td><td>${esc(s.cashier || "")}</td>
          <td>${esc(s.paymentLabel || s.payment || "")}</td><td class="r">${money(s.total)}</td><td>${statusText(s)}</td>
          <td class="r"><button type="button" class="btn ghost sm" data-reprint="${esc(s.id)}">${icon("print")}<span>Reprint</span></button></td></tr>`).join("")
          : `<tr><td colspan="7" class="muted">${total ? "No bills match this filter." : "No closed bills yet."}</td></tr>`}</tbody>
      </table></div>`,
    bind: (c) => c.querySelectorAll("[data-reprint]").forEach((b) => b.addEventListener("click", () => {
      const s = sales.find((x) => x.id === b.dataset.reprint);
      if (s) printReceipt(saleForPrint(s), "thermal");
    })),
  });
}

async function voidTab(body, ctx = {}) {
  const [vSnap, rSnap] = await Promise.all([
    getDocs(query(collection(db, "voidedBills"), orderBy("createdAt", "desc"), limit(100))).catch(() => ({ docs: [] })),
    // Voids of charged sales are returns records with type "void"; they are filtered here to avoid a composite index.
    getDocs(query(collection(db, "returns"), orderBy("createdAt", "desc"), limit(200))).catch(() => ({ docs: [] })),
  ]);
  const rows = [
    ...vSnap.docs.map((d) => {
      const v = d.data();
      const kind = v.source === "item" ? "Item removed" : v.source === "open bill" ? "Open bill voided" : "Bill voided";
      return { when: v.createdAt, kind, ref: v.ref ? `#${String(v.ref).slice(0, 6)}` : "", reason: v.reason, by: v.byName, total: v.total };
    }),
    ...rSnap.docs.filter((d) => d.data().type === "void").map((d) => {
      const r = d.data();
      return { when: r.createdAt, kind: "Sale voided", ref: r.invoiceNo || "", reason: r.reason, by: r.staffName, total: r.total };
    }),
  ].sort((a, b) => (b.when?.toMillis?.() || 0) - (a.when?.toMillis?.() || 0));
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>Void</h3></header>
      <p class="muted small">Every bill, item or sale that was voided, with the reason and who did it.</p>
      ${filterBar("Reference, reason or who did it")}
      <div data-rows></div>
    </section>`;
  applyFilter(body, rows, {
    day: (r) => dayOf(r.when),
    text: (r) => `${r.kind} ${r.ref || ""} ${r.reason || ""} ${r.by || ""}`,
    render: (list, total) => `<div class="table-wrap"><table class="table">
        <thead><tr><th>Date</th><th>What</th><th>Reference</th><th>Reason</th><th>By</th><th class="r">Amount</th></tr></thead>
        <tbody>${list.length ? list.slice(0, 200).map((r) => `<tr>
          <td>${fmtDateTime(r.when)}</td><td>${esc(r.kind)}</td><td>${esc(r.ref || "")}</td><td>${esc(r.reason || "")}</td>
          <td>${esc(r.by || "")}</td><td class="r">${money(r.total || 0)}</td></tr>`).join("")
          : `<tr><td colspan="6" class="muted">${total ? "No voids match this filter." : "No voids yet."}</td></tr>`}</tbody>
      </table></div>`,
    bind: () => {},
  });
}
