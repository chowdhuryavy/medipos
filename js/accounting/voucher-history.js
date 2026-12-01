// Voucher history tab: a timeline for one voucher. Posting details come from the voucher itself;
// deletions, approvals and other actions come from the audit log (needs the Audit view permission).
import { db, collection, getDocs, query, where, limit } from "../firebase.js";
import { esc, money, icon } from "../core.js";
import { showVoucher } from "../journal.js";

const LABEL = {
  "journal.delete": "Deleted",
  "journal.approved": "Approved and posted",
  "journal.requested": "Sent for approval",
  "journal.recurring": "Posted from a recurring entry",
  "journal.reverse": "Reversed",
  "journal.reversal": "Reversed",
};

const when = (ts) => {
  const d = ts?.toDate ? ts.toDate() : ts ? new Date(ts) : null;
  return d ? d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
};

export async function viewVoucherHistory(body) {
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Voucher history</h3></div>
      <p class="muted small">Who posted this voucher, when, and what happened to it afterwards.</p>
      <form id="vh-form" class="filter-row">
        <input name="jv" placeholder="JV number, e.g. JV-000006" autocomplete="off" aria-label="JV number" />
        <button class="btn primary sm" type="submit">${icon("search")}<span>Show history</span></button>
      </form>
      <div id="vh-out"></div>
    </section>`;

  body.querySelector("#vh-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = String(new FormData(e.target).get("jv") || "").trim().toUpperCase();
    const jvNo = /^\d+$/.test(raw) ? `JV-${raw.padStart(6, "0")}` : raw;
    const out = body.querySelector("#vh-out");
    if (!jvNo) return;
    out.innerHTML = `<div class="skeleton"></div>`;
    const snap = await getDocs(query(collection(db, "journal"), where("jvNo", "==", jvNo), limit(1)));
    if (snap.empty) { out.innerHTML = `<p class="muted">No voucher ${esc(jvNo)}.</p>`; return; }
    const v = { id: snap.docs[0].id, ...snap.docs[0].data() };

    const events = [];
    if (v.reverses) events.push({ at: v.createdAt, by: v.by, text: `Reversal of ${v.reverses}` });
    events.unshift({ at: v.createdAt, by: v.by, text: `Posted${v.type ? ` as ${v.type}` : ""}` });
    if (v.status === "reversed") events.push({ at: null, by: "", text: `Reversed by ${v.reversedBy}` });

    let auditNote = "";
    try {
      const a = await getDocs(query(collection(db, "audit"), where("details.jvNo", "==", jvNo), limit(100)));
      a.docs.map((d) => d.data())
        .filter((x) => x.action !== "journal.manual" && x.action !== "journal.recurring")
        .forEach((x) => events.push({ at: x.at, by: x.by, text: LABEL[x.action] || x.action }));
    } catch (err) {
      auditNote = err?.code === "permission-denied"
        ? "Deletions and approvals are in the audit log, which needs the Audit view permission."
        : `The audit log could not be read: ${esc(err.message || "")}`;
    }
    events.sort((a, b) => (a.at?.toMillis?.() || 0) - (b.at?.toMillis?.() || 0));

    out.innerHTML = `
      <div class="pc-summary ok"><div><strong>${esc(v.jvNo)} · ${esc(v.memo || "")}</strong><small>${esc(v.date)} · ${money(v.debit)} · ${esc(v.status || "posted")}</small></div>
        <button class="btn ghost sm" id="vh-open" type="button">Open voucher</button></div>
      <ol class="timeline">${events.map((e) => `<li>
          <span class="tl-dot"></span>
          <div><strong>${esc(e.text)}</strong><small>${esc(e.by || "")}${e.at ? ` · ${esc(when(e.at))}` : ""}</small></div></li>`).join("")}
      </ol>
      ${auditNote ? `<p class="muted small">${auditNote}</p>` : ""}`;
    out.querySelector("#vh-open").addEventListener("click", () => showVoucher(v.jvNo));
  });
}
