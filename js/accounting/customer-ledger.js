// Customer ledger tab: credit sales (charges) and receipts (payments) for one customer, as a running statement.
// Receipts are itemised from the release that added them; earlier receipts only lower the customer's recorded balance,
// so the tab shows that gap as "before the ledger started" rather than guessing.
import { db, collection, getDocs, query, where, limit } from "../firebase.js";
import { esc, money, round2, icon, settings, paymentMethod, todayISO, toast, localDateOf } from "../core.js";
import { shopNameFull } from "../branding.js";
import { dayDiff } from "./shared.js";

const digits = (s) => String(s || "").replace(/\D/g, "");

export async function viewCustomerLedger(body) {
  const cust = (await getDocs(query(collection(db, "customers"), limit(1000)))).docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (Number(b.balance) || 0) - (Number(a.balance) || 0) || String(a.name).localeCompare(String(b.name)));
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Customer ledger</h3></div>
      <p class="muted small">Credit sales and receipts for one customer. Customers with a balance are listed first.</p>
      <div class="filter-row">
        <select id="cl-cust" aria-label="Customer"><option value="">Choose a customer</option>${cust.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${Number(c.balance) ? ` · owes ${money(c.balance)}` : ""}</option>`).join("")}</select>
      </div>
      <div id="cl-out"></div>
    </section>`;

  body.querySelector("#cl-cust").addEventListener("change", async (e) => {
    const id = e.target.value;
    const out = body.querySelector("#cl-out");
    if (!id) { out.innerHTML = ""; return; }
    out.innerHTML = `<div class="skeleton"></div>`;
    const c = cust.find((x) => x.id === id);
    const [salesSnap, recSnap, retSnap] = await Promise.all([
      getDocs(query(collection(db, "sales"), where("customerId", "==", id), limit(1000))),
      getDocs(query(collection(db, "customerReceipts"), where("customerId", "==", id), limit(1000))),
      getDocs(query(collection(db, "returns"), where("customerId", "==", id), limit(1000))),
    ]);
    const charges = salesSnap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((s) => paymentMethod(s.payment)?.credit)
      .map((s) => ({ date: String(s.date || (s.createdAt ? localDateOf(s.createdAt) : "")), kind: "charge", ref: s.invoiceNo || "", amount: round2(Number(s.saleTotal ?? s.total) || 0) }));
    // Returns and voids on account reduce what the customer owes, the same as a receipt. Voided sales stay as charges,
    // and their void record reduces the balance, so the two cancel out.
    const returnsOnAccount = retSnap.docs.map((d) => d.data()).filter((r) => r.paymentKey === "credit")
      .map((r) => ({ date: String(r.date || ""), kind: "return", ref: r.jvNo || "", amount: round2(Number(r.total) || 0) }));
    const receipts = [
      ...recSnap.docs.map((d) => d.data()).map((r) => ({ date: String(r.date || ""), kind: "receipt", ref: r.jvNo || "", amount: round2(Number(r.amount) || 0) })),
      ...returnsOnAccount,
    ];
    const rows = [...charges, ...receipts].sort((a, b) => a.date.localeCompare(b.date));
    let running = 0;
    const lines = rows.map((r) => { running = round2(running + (r.kind === "charge" ? r.amount : -r.amount)); return { ...r, running }; });
    const ledgerBalance = running;
    const recorded = round2(Number(c?.balance) || 0);
    const gap = round2(recorded - ledgerBalance);

    // Overdue: the oldest charge still open after the credit period. Receipts settle the oldest charges first.
    const days = Math.max(0, Math.round(Number(c?.creditDays) || 30));
    const open = [];
    let toSettle = 0;
    const queue = charges.slice().sort((a, b) => a.date.localeCompare(b.date)).map((x) => ({ ...x }));
    receipts.forEach((r) => { toSettle += r.amount; });
    for (const q of queue) {
      const take = Math.min(q.amount, toSettle);
      toSettle = round2(toSettle - take);
      const left = round2(q.amount - take);
      if (left > 0.004) open.push({ ...q, left });
    }
    const oldest = open[0];
    const overdueDays = oldest ? dayDiff(todayISO(), oldest.date) : 0;
    const overdue = oldest && overdueDays > days;
    const phone = digits(c?.phone);
    const reminder = `Dear ${c?.name || "customer"}, your balance at ${shopNameFull(settings)} is ${money(recorded)}. Please pay at your earliest convenience. Thank you.`;

    out.innerHTML = `
      <div class="kpi-grid journal-kpis">
        <div class="kpi"><div><small>Balance on record</small><strong>${money(recorded)}</strong></div></div>
        <div class="kpi"><div><small>Charges</small><strong>${money(charges.reduce((s, x) => s + x.amount, 0))}</strong></div></div>
        <div class="kpi"><div><small>Receipts</small><strong>${money(receipts.reduce((s, x) => s + x.amount, 0))}</strong></div></div>
        <div class="kpi"><div><small>Credit period</small><strong>${days} days</strong><small class="${overdue ? "danger-text" : ""}">${overdue ? `Overdue by ${overdueDays - days} day(s)` : oldest ? "Within credit period" : "Nothing open"}</small></div></div>
      </div>
      ${gap ? `<p class="badge warn">${money(Math.abs(gap))} ${gap > 0 ? "more" : "less"} than the itemised ledger: receipts from before the ledger started are not itemised.</p>` : `<p class="badge ok">The itemised ledger matches the balance on record.</p>`}
      <table class="stack-mobile">
        <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th class="r">Charge</th><th class="r">Receipt</th><th class="r">Balance</th></tr></thead>
        <tbody>${lines.slice().reverse().slice(0, 300).map((r) => `<tr>
            <td data-label="Date">${esc(r.date)}</td><td data-label="Type">${r.kind === "charge" ? "Credit sale" : "Receipt"}</td>
            <td data-label="Reference">${esc(r.ref)}</td>
            <td data-label="Charge" class="r">${r.kind === "charge" ? money(r.amount) : ""}</td>
            <td data-label="Receipt" class="r">${r.kind === "receipt" ? money(r.amount) : ""}</td>
            <td data-label="Balance" class="r">${money(r.running)}</td></tr>`).join("") || `<tr><td colspan="6" class="muted center">No credit sales or receipts for this customer.</td></tr>`}
        </tbody>
      </table>
      ${recorded > 0 ? `<div class="form-actions"><button class="btn primary" id="cl-remind" type="button">${icon("send")}<span>Send WhatsApp reminder</span></button></div>
        ${phone ? "" : `<p class="muted small">No phone number on this customer. The reminder can be copied instead.</p>`}` : ""}`;
    out.querySelector("#cl-remind")?.addEventListener("click", () => {
      if (phone) window.open(`https://wa.me/${phone}?text=${encodeURIComponent(reminder)}`, "_blank", "noopener");
      else navigator.clipboard?.writeText(reminder).then(() => toast("Reminder copied", "success"));
    });
  });
}
