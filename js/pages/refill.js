// Refill reminders: customers who have not bought for a chosen number of days. Sends a WhatsApp reminder you review first.
// Only send to customers who have agreed to hear from the shop. Messages are capped at 100 per run.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon, toast, settings, confirmBox, audit, emptyNote } from "../core.js";
import { post } from "../api.js";
import { daysAgoISO } from "../sales-rate.js";

export const DEFAULT_TEMPLATE = "Hello {name}, this is {shop}. It may be time to restock with us. Reply to this message if you would like us to prepare your order.";
export const MAX_PER_RUN = 100;

/** Customers with a phone number whose last sale is older than `days`, oldest first. Pure. */
export function lapsedCustomers(customers, lastSaleBy, days, todayIso) {
  const cutoff = new Date(`${todayIso}T00:00:00`);
  cutoff.setDate(cutoff.getDate() - days);
  const cut = cutoff.toLocaleDateString("en-CA");
  return customers
    .filter((c) => c.phone && String(c.phone).replace(/\D/g, "").length >= 8)
    .map((c) => ({ id: c.id, name: c.name || "", phone: c.phone, last: lastSaleBy.get(c.id) || "" }))
    .filter((c) => !c.last || c.last < cut)
    .sort((a, b) => (a.last < b.last ? -1 : a.last > b.last ? 1 : 0));
}

/** Fills the template for one customer. */
export function fillTemplate(template, name) {
  return String(template).replaceAll("{name}", name || "there").replaceAll("{shop}", settings.shopName || "our shop");
}

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("whatsapp")} Refill reminders</h3></header>
      <p class="muted small">Customers who have not bought for a while. Review the list and the message, then send. Only send to customers who have agreed to hear from the shop.</p>
      <div class="form-grid">
        <label>Not bought for (days)<input id="rf-days" type="number" min="7" step="1" value="60" inputmode="numeric" /></label>
      </div>
      <label>Message<textarea id="rf-text" rows="3" maxlength="600">${esc(DEFAULT_TEMPLATE)}</textarea></label>
      <p class="muted small">{name} and {shop} are filled in for each customer.</p>
      <div id="rf-list"><div class="skeleton"></div></div>
      <div class="form-actions"><button class="btn primary" id="rf-send" data-needs="refill:sendReminders" type="button">${icon("whatsapp")}<span>Send reminders</span></button></div>
      <div id="rf-result" class="muted small"></div>
    </section>`;

  const [custSnap, saleSnap] = await Promise.all([
    getDocs(collection(db, "customers")),
    getDocs(query(collection(db, "sales"), where("date", ">=", daysAgoISO(730)))),
  ]);
  const customers = custSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const lastSaleBy = new Map();
  saleSnap.forEach((d) => {
    const s = d.data();
    if (!s.customerId || s.status === "voided") return;
    if (!lastSaleBy.has(s.customerId) || s.date > lastSaleBy.get(s.customerId)) lastSaleBy.set(s.customerId, s.date);
  });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Qatar" });
  let shown = [];
  const paint = () => {
    const days = Math.max(7, Number(el.querySelector("#rf-days").value) || 60);
    shown = lapsedCustomers(customers, lastSaleBy, days, today).slice(0, MAX_PER_RUN);
    if (!shown.length) {
      el.querySelector("#rf-list").innerHTML = emptyNote("No one is due a reminder", "Customers appear here when they have not bought for the number of days chosen above. Try a shorter period to see more.");
      return;
    }
    el.querySelector("#rf-list").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Customer</th><th>Phone</th><th>Last purchase</th></tr></thead>
        <tbody>${shown.map((c) => `<tr><td data-label="Customer">${esc(c.name || "Customer")}</td><td data-label="Phone">${esc(c.phone)}</td><td data-label="Last purchase">${esc(c.last || "never")}</td></tr>`).join("") || `<tr><td colspan="3" class="muted center">No customers match.</td></tr>`}</tbody>
      </table></div>
      <p class="muted small">${shown.length} customer${shown.length === 1 ? "" : "s"} listed${shown.length === MAX_PER_RUN ? ` (capped at ${MAX_PER_RUN} per run)` : ""}.</p>`;
  };
  el.querySelector("#rf-days").addEventListener("change", paint);
  paint();

  el.querySelector("#rf-send").addEventListener("click", async () => {
    const template = el.querySelector("#rf-text").value.trim();
    if (!template) return toast("Write a message first", "error");
    if (!shown.length) return toast("No customers to send to", "error");
    const ok = await confirmBox(`Send this reminder to ${shown.length} customer${shown.length === 1 ? "" : "s"} on WhatsApp?`, { title: "Send reminders", confirmText: "Send" });
    if (!ok) return;
    const btn = el.querySelector("#rf-send");
    btn.disabled = true;
    let sent = 0, failed = 0;
    const out = el.querySelector("#rf-result");
    for (const c of shown) {
      try {
        await post("/api/till", { action: "send", to: c.phone, text: fillTemplate(template, c.name), name: c.name }, { secure: true });
        sent++;
      } catch {
        failed++;
      }
      out.textContent = `Sending… ${sent + failed} of ${shown.length}`;
    }
    out.textContent = `Sent ${sent}${failed ? `, failed ${failed}` : ""}.`;
    await audit("refill.sent", { sent, failed });
    btn.disabled = false;
  });
}
