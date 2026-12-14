// Refill reminders: customers who have not bought for a chosen number of days. Sends a WhatsApp reminder you review first.
// Only send to customers who have agreed to hear from the shop. Messages are capped at 100 per run.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { onAction, esc, icon, toast, settings, confirmBox, audit, emptyNote, todayISO, downloadCSV, money } from "../core.js";
import { setBusy } from "../core.js";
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

const PERIODS = [30, 60, 90, 180];

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("whatsapp")} Refill reminders</h3></header>
      <p class="muted small">Customers who have not bought for a while. Tick the ones to remind, check the message, then send. Only send to customers who have agreed to hear from the shop.</p>
      <div class="form-grid">
        <label>Not bought for (days)<input id="rf-days" type="number" min="7" step="1" value="60" inputmode="numeric" /></label>
      </div>
      <div class="fchip-row" id="rf-periods">${PERIODS.map((d) => `<button type="button" class="fchip ${d === 60 ? "active" : ""}" data-period="${d}">${d} days <b data-pn="${d}"></b></button>`).join("")}</div>
      <label>Message<textarea id="rf-text" rows="3" maxlength="600">${esc(DEFAULT_TEMPLATE)}</textarea></label>
      <p class="muted small" id="rf-preview"></p>
      <div class="list-tools">
        <input id="rf-q" type="search" placeholder="Search name or phone" aria-label="Search customer" />
        <button class="btn ghost sm" id="rf-all" type="button">Select all shown</button>
        <button class="btn ghost sm" id="rf-none" type="button">Clear selection</button>
        <button class="btn ghost sm" id="rf-csv" type="button">${icon("download")}<span>Export (CSV)</span></button>
      </div>
      <div id="rf-summary" class="stat-row"></div>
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
  const spentBy = new Map();
  saleSnap.forEach((d) => {
    const s = d.data();
    if (!s.customerId || s.status === "voided") return;
    if (!lastSaleBy.has(s.customerId) || s.date > lastSaleBy.get(s.customerId)) lastSaleBy.set(s.customerId, s.date);
    spentBy.set(s.customerId, (spentBy.get(s.customerId) || 0) + (Number(s.total) || 0));
  });
  const today = todayISO();
  const selected = new Set();
  let shown = [];
  let lastDays = null;
  const dayCount = () => Math.max(7, Number(el.querySelector("#rf-days").value) || 60);
  const ago = (iso) => (iso ? Math.round((new Date(`${today}T00:00:00`) - new Date(`${iso}T00:00:00`)) / 86400000) : null);

  const paintPreview = () => {
    const template = el.querySelector("#rf-text").value;
    const first = shown.find((c) => selected.has(c.id)) || shown[0];
    el.querySelector("#rf-preview").textContent = first
      ? `Preview for ${first.name || "Customer"}: ${fillTemplate(template, first.name)}`
      : "No customer selected yet.";
  };

  const paint = () => {
    const days = dayCount();
    el.querySelectorAll("[data-period]").forEach((b) => b.classList.toggle("active", Number(b.dataset.period) === days));
    PERIODS.forEach((d) => { const n = el.querySelector(`[data-pn="${d}"]`); if (n) n.textContent = lapsedCustomers(customers, lastSaleBy, d, today).length; });

    const due = lapsedCustomers(customers, lastSaleBy, days, today);
    const q = el.querySelector("#rf-q").value.trim().toLowerCase();
    const list = due.filter((c) => !q || String(c.name).toLowerCase().includes(q) || String(c.phone).includes(q));
    shown = list.slice(0, MAX_PER_RUN).map((c) => ({ ...c, spent: spentBy.get(c.id) || 0 }));
    const chosen = shown.filter((c) => selected.has(c.id)).length;
    el.querySelector("#rf-summary").innerHTML = `
      <span class="badge warn">${due.length} due</span>
      <span class="badge">${list.length} match the search</span>
      <span class="badge ok">${chosen} selected</span>`;

    if (!shown.length) {
      el.querySelector("#rf-list").innerHTML = emptyNote("No one is due a reminder", "Customers appear here when they have not bought for the number of days chosen above. Try a shorter period to see more.");
    } else {
      el.querySelector("#rf-list").innerHTML = `
        <div class="table-wrap"><table class="stack-mobile">
          <thead><tr><th class="r"></th><th>Customer</th><th>Phone</th><th class="r">Last purchase</th><th class="r">Spent (2 years)</th></tr></thead>
          <tbody>${shown.map((c) => `<tr>
            <td data-label="Send" class="r"><input type="checkbox" class="list-check" data-pick="${esc(c.id)}" ${selected.has(c.id) ? "checked" : ""} aria-label="Remind ${esc(c.name || "customer")}" /></td>
            <td data-label="Customer">${esc(c.name || "Customer")}</td>
            <td data-label="Phone">${esc(c.phone)}</td>
            <td data-label="Last purchase" class="r">${c.last ? `${esc(c.last)} <small class="muted">${ago(c.last)} days ago</small>` : "never"}</td>
            <td data-label="Spent (2 years)" class="r">${c.spent ? money(c.spent) : "—"}</td>
          </tr>`).join("")}</tbody>
        </table></div>
        <p class="muted small">${shown.length} listed${shown.length === MAX_PER_RUN ? ` (capped at ${MAX_PER_RUN} per run)` : ""}. Only ticked customers are sent.</p>`;
    }
    el.querySelector("#rf-send").disabled = chosen === 0;
    paintPreview();
  };

  const load = () => {
    const days = dayCount();
    if (days !== lastDays) {
      // A new period selects everyone due in that period, so nothing is sent by surprise.
      selected.clear();
      lapsedCustomers(customers, lastSaleBy, days, today).slice(0, MAX_PER_RUN).forEach((c) => selected.add(c.id));
      lastDays = days;
    }
    paint();
  };

  el.querySelector("#rf-days").addEventListener("change", () => { el.querySelector("#rf-days").value = dayCount(); load(); });
  el.querySelector("#rf-periods").addEventListener("click", (e) => {
    const b = e.target.closest("[data-period]");
    if (!b) return;
    el.querySelector("#rf-days").value = b.dataset.period;
    load();
  });
  el.querySelector("#rf-q").addEventListener("input", paint);
  el.querySelector("#rf-text").addEventListener("input", paintPreview);
  el.querySelector("#rf-all").addEventListener("click", () => { shown.forEach((c) => selected.add(c.id)); paint(); });
  el.querySelector("#rf-none").addEventListener("click", () => { selected.clear(); paint(); });
  el.querySelector("#rf-list").addEventListener("change", (e) => {
    const c = e.target.closest("[data-pick]");
    if (!c) return;
    if (c.checked) selected.add(c.dataset.pick); else selected.delete(c.dataset.pick);
    paint();
  });
  el.querySelector("#rf-csv").addEventListener("click", () => {
    const rows = [["Customer", "Phone", "Last purchase", "Days since last purchase", "Spent (2 years)"]];
    shown.forEach((c) => rows.push([c.name, c.phone, c.last || "never", ago(c.last) ?? "", c.spent.toFixed(2)]));
    downloadCSV(`refill-reminders-${today}.csv`, rows);
  });

  onAction(el.querySelector("#rf-send"), async () => {
    const template = el.querySelector("#rf-text").value.trim();
    if (!template) return toast("Write a message first", "error");
    const batch = shown.filter((c) => selected.has(c.id));
    if (!batch.length) return toast("Tick the customers to remind first", "error");
    const ok = await confirmBox(`Send this reminder to ${batch.length} customer${batch.length === 1 ? "" : "s"} on WhatsApp?`, { title: "Send reminders", confirmText: "Send" });
    if (!ok) return;
    const btn = el.querySelector("#rf-send");
    setBusy(btn, true);
    let sent = 0, failed = 0;
    const out = el.querySelector("#rf-result");
    for (const c of batch) {
      try {
        await post("/api/till", { action: "send", to: c.phone, text: fillTemplate(template, c.name), name: c.name }, { secure: true });
        sent++;
      } catch {
        failed++;
      }
      out.textContent = `Sending… ${sent + failed} of ${batch.length}`;
    }
    out.textContent = `Sent ${sent}${failed ? `, failed ${failed}` : ""}.`;
    await audit("refill.sent", { sent, failed });
    setBusy(btn, false);
  });
  load();
}
