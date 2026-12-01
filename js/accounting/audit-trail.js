// Audit trail tab: who posted, changed, reversed or deleted accounting records, and when. Reads the shared audit log.
import { db, collection, getDocs, query, orderBy, limit } from "../firebase.js";
import { esc, money } from "../core.js";

const ACCOUNTING_ACTIONS = /^(journal|voucher|segment|period|account|expense|float|sale|purchase|supplier|bill)/;

function when(at) {
  const d = at?.toDate ? at.toDate() : at ? new Date(at) : null;
  return d ? d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
}

function summary(d = {}) {
  return [d.jvNo, d.code, d.memo, d.amount != null ? money(d.amount) : "", d.level != null ? `T${d.level}` : ""]
    .filter((x) => x !== undefined && x !== null && x !== "").map((x) => esc(String(x))).join(" · ");
}

export async function viewAuditTrail(body) {
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Audit trail</h3></div>
      <p class="muted small">Accounting actions, newest first. Entries are written by the app and cannot be edited.</p>
      <div class="filter-row">
        <input type="search" id="au-q" placeholder="Search by JV number, user or action" aria-label="Search audit trail" />
        <select id="au-kind" aria-label="Action type">
          <option value="">All accounting actions</option>
          <option value="journal">Vouchers</option><option value="segment">Segments</option><option value="period">Periods</option><option value="account">Accounts</option><option value="expense">Expenses</option>
        </select>
      </div>
      <div class="table-wrap" id="au-table"><div class="skeleton"></div></div>
    </section>`;

  let rows = [];
  const draw = () => {
    const q = body.querySelector("#au-q").value.trim().toLowerCase();
    const kind = body.querySelector("#au-kind").value;
    const shown = rows
      .filter((r) => ACCOUNTING_ACTIONS.test(r.action))
      .filter((r) => !kind || r.action.startsWith(kind))
      .filter((r) => !q || `${r.action} ${r.by} ${JSON.stringify(r.details || {})}`.toLowerCase().includes(q));
    body.querySelector("#au-table").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>When</th><th>By</th><th>Action</th><th>Details</th></tr></thead>
        <tbody>${shown.slice(0, 300).map((r) => `<tr>
            <td data-label="When">${esc(when(r.at))}</td>
            <td data-label="By">${esc(r.by || "")}</td>
            <td data-label="Action"><span class="badge">${esc(r.action)}</span></td>
            <td data-label="Details">${summary(r.details)}</td></tr>`).join("") || `<tr><td colspan="4" class="muted center">No accounting actions match.</td></tr>`}
        </tbody>
      </table>`;
  };

  try {
    const snap = await getDocs(query(collection(db, "audit"), orderBy("at", "desc"), limit(400)));
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    draw();
  } catch (err) {
    const denied = err?.code === "permission-denied";
    body.querySelector("#au-table").innerHTML = `<p class="muted">${denied
      ? "The audit trail needs the Audit view permission. Ask an administrator to grant it."
      : `The audit trail could not be loaded: ${esc(err.message || "unknown error")}`}</p>`;
    return;
  }
  body.querySelector("#au-q").addEventListener("input", draw);
  body.querySelector("#au-kind").addEventListener("change", draw);
}
