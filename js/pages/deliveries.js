// WhatsApp deliveries: every message the shop sent in a period, and how far it got (sent, delivered, read, failed).
// Status is updated by the WhatsApp webhook; this page only reads the log.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon } from "../core.js";
import { daysAgoISO } from "../sales-rate.js";

const LABEL = { sent: "Sent", delivered: "Delivered", read: "Read", failed: "Failed" };
const RANK = { failed: 0, sent: 1, delivered: 2, read: 3 };

/** Counts outgoing messages by status, and by the document or kind they carried. Pure, so it can be checked on its own. */
export function summarizeDeliveries(messages) {
  const out = messages.filter((m) => m.direction === "out");
  const byStatus = { sent: 0, delivered: 0, read: 0, failed: 0 };
  const byKind = new Map();
  for (const m of out) {
    const s = LABEL[m.status] ? m.status : "sent";
    byStatus[s]++;
    const k = m.docKey || m.kind || "chat";
    if (!byKind.has(k)) byKind.set(k, { total: 0, failed: 0 });
    const b = byKind.get(k);
    b.total++;
    if (s === "failed") b.failed++;
  }
  return { total: out.length, byStatus, byKind: [...byKind.entries()].sort((a, b) => b[1].total - a[1].total), failed: out.filter((m) => m.status === "failed") };
}

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("whatsapp")} WhatsApp deliveries</h3></header>
      <p class="muted small">Messages the shop sent, and whether they were delivered and read. Failed messages need a phone number check.</p>
      <div class="form-grid"><label>From<input id="dl-from" type="date" value="${daysAgoISO(7)}" /></label></div>
      <div id="dl-out"><div class="skeleton"></div></div>
    </section>`;

  const run = async () => {
    const from = el.querySelector("#dl-from").value || daysAgoISO(7);
    el.querySelector("#dl-out").innerHTML = `<div class="skeleton"></div>`;
    const snap = await getDocs(query(collection(db, "whatsappMessages"), where("at", ">=", new Date(`${from}T00:00:00`))));
    const s = summarizeDeliveries(snap.docs.map((d) => d.data()));
    const rate = (n) => (s.total ? Math.round((n / s.total) * 100) : 0);
    el.querySelector("#dl-out").innerHTML = `
      <div class="stat-row">
        <span class="badge">${s.total} sent</span>
        <span class="badge ok">${rate(s.byStatus.delivered + s.byStatus.read)}% delivered or read</span>
        <span class="badge ok">${rate(s.byStatus.read)}% read</span>
        <span class="badge danger">${s.byStatus.failed} failed</span>
      </div>
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Message type</th><th class="r">Sent</th><th class="r">Failed</th></tr></thead>
        <tbody>${s.byKind.map(([k, v]) => `<tr><td data-label="Message type">${esc(k)}</td><td data-label="Sent" class="r">${v.total}</td><td data-label="Failed" class="r">${v.failed || "—"}</td></tr>`).join("") || `<tr><td colspan="3" class="muted center">No messages sent in this period.</td></tr>`}</tbody>
      </table></div>
      ${s.failed.length ? `<h4>Failed messages</h4><div class="table-wrap"><table class="stack-mobile"><thead><tr><th>Date</th><th>To</th><th>Type</th></tr></thead><tbody>${s.failed.slice(0, 100).map((m) => `<tr><td data-label="Date">${esc(m.at?.toDate ? m.at.toDate().toLocaleString("en-GB", { timeZone: "Asia/Qatar" }) : "")}</td><td data-label="To">${esc(m.phone || "")}</td><td data-label="Type">${esc(m.docKey || m.kind || "chat")}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
  };
  el.querySelector("#dl-from").addEventListener("change", run);
  await run();
}
