// The approval queue: approvals waiting for the signed-in person, and their own requests.
// Each approval is given on the server, in order, by a different person. A manual journal entry that is fully
// approved is posted from here, using that approval once.
import { db, collection, getDocs, query, where, limit } from "./firebase.js";
import { post } from "./api.js";
import { esc, icon, toast, money, session, canAct, emptyNote } from "./core.js";
import { loadPolicy, canApproveStep, canApproveAny, KINDS } from "./approval-policy.js";
import { postJournalEntry } from "./accounting/post-entry.js";

const LABEL = { discount: "Discount", void: "Void", return: "Return / refund", reopen: "Reopen closed sale", journal: "Manual journal entry" };
const ms = (t) => (t?.toMillis ? t.toMillis() : 0);
const isOpen = (r) => r.status === "pending" || r.status === "partly approved";
const snapshotOf = (r) => ({
  requiredApprovals: r.required || 1, steps: r.steps || [{ roles: [], uids: [] }],
  approverRoles: r.approverRoles || [], approverUids: r.approverUids || [], fallback: r.fallback || "admin",
});

function details(r) {
  const p = r.payload || {};
  if (r.kind === "discount") return `Discount of ${esc(String(p.pct))}%`;
  if (r.kind === "journal") return `${esc(p.memo || "")} · ${money(p.amount)}`;
  return `${esc(p.invoiceNo || "")} · ${esc(p.customerName || "")} · ${money(p.amount)}${p.reason ? ` · ${esc(p.reason)}` : ""}`;
}

async function loadRows(policy, me) {
  const byId = new Map();
  for (const kind of KINDS.filter((k) => canApproveAny(policy[k], me))) {
    const snap = await getDocs(query(collection(db, "approvals"), where("kind", "==", kind), limit(200))).catch(() => null);
    snap?.docs.forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
  }
  const mine = await getDocs(query(collection(db, "approvals"), where("requestedByUid", "==", me.uid), limit(50))).catch(() => null);
  mine?.docs.forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }));
  return [...byId.values()].sort((a, b) => ms(b.requestedAt) - ms(a.requestedAt));
}

function rowHtml(r, me) {
  const snap = snapshotOf(r);
  const done = (r.approvals || []).map((a) => a.uid);
  const canGive = isOpen(r) && canApproveStep(snap, done.length + 1, me, r.requestedByUid, done);
  // A fully approved journal entry that was not posted yet (the posting failed): any approver but the requester may post it.
  const canPost = r.kind === "journal" && r.status === "approved" && !r.usedAt && r.requestedByUid !== me.uid && canApproveAny(snap, me);
  const needed = Math.max(0, snap.requiredApprovals - done.length);
  const actions = canGive
    ? `<button class="btn primary sm" data-approve="${esc(r.id)}" type="button">${done.length + 1 < snap.requiredApprovals ? `Approve (step ${done.length + 1})` : "Approve"}</button><button class="btn ghost sm danger-text" data-reject="${esc(r.id)}" type="button">Reject</button>`
    : canPost ? `<button class="btn primary sm" data-post="${esc(r.id)}" type="button">Post now</button>` : "";
  return `<tr>
    <td data-label="Type">${esc(LABEL[r.kind] || r.kind)}</td>
    <td data-label="Details">${details(r)}</td>
    <td data-label="Requested by">${esc(r.requestedBy || "")}</td>
    <td data-label="Status"><span class="badge ${r.status === "approved" ? "ok" : r.status === "rejected" ? "danger" : "warn"}">${esc(r.usedAt ? "used" : r.status)}</span>
      ${(r.approvals || []).length ? `<div class="muted small">${(r.approvals || []).map((a, i) => `${i + 1}. ${esc(a.name || "")}`).join("<br>")}</div>` : ""}
      ${isOpen(r) ? `<div class="muted small">${needed} approval${needed === 1 ? "" : "s"} still needed</div>` : ""}</td>
    <td class="actions">${actions}</td></tr>`;
}

async function postApprovedJournal(r) {
  const p = r.payload || {};
  const jvNo = await postJournalEntry({ date: p.date, memo: p.memo, ref: p.ref || "", lines: p.lines }, "journal.approved", r.id);
  toast(`Posted · ${jvNo}`, "success");
  return jvNo;
}

/** Renders the queue into `el`. The Approvals page and the Accounting tab both use it. */
export async function renderQueue(el, { title = "Approvals" } = {}) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("check")} ${esc(title)}</h3></header>
      <p class="muted small">Approvals waiting for you, and your own requests. Approvals are given in order, each by a different person.
        Nobody can approve a request they made. The rules are set by the administrator in Admin → Approvals &amp; limits.</p>
      <div id="aq-out"><div class="skeleton"></div></div>
    </section>`;
  const policy = await loadPolicy();
  const me = { uid: session.uid || "", role: session.role || "", superAdmin: session.superAdmin === true, accountingEdit: canAct("accounting", "edit") };
  const rows = await loadRows(policy, me);
  const out = el.querySelector("#aq-out");
  if (!rows.length) { out.innerHTML = emptyNote("Nothing waiting for you", "Requests appear here when a discount, void, refund, reopen or large journal entry needs someone else to approve it. Your own requests show here too, once you make one."); return; }
  out.innerHTML = `<div class="table-wrap"><table class="stack-mobile">
    <thead><tr><th>Type</th><th>Details</th><th>Requested by</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map((r) => rowHtml(r, me)).join("")}</tbody></table></div>`;

  out.onclick = async (e) => {
    const approve = e.target.closest("[data-approve]");
    const reject = e.target.closest("[data-reject]");
    const post_ = e.target.closest("[data-post]");
    const id = approve?.dataset.approve || reject?.dataset.reject || post_?.dataset.post;
    if (!id) return;
    const row = rows.find((x) => x.id === id);
    try {
      if (post_) {
        await postApprovedJournal(row);
      } else {
        const r = await post("/api/till", { action: "approval-act", id, decision: reject ? "reject" : "approve" }, { secure: true });
        if (reject) toast("Rejected", "info");
        else if (r.status === "approved" && row.kind === "journal") await postApprovedJournal(row);
        else toast(`Approval recorded. ${r.needed} more needed.`, "success");
      }
      await renderQueue(el, { title });
    } catch (err) {
      toast(err.message, "error");
    }
  };
}
