// Approvals: a manual entry above the threshold, entered by someone without Accounting edit rights, waits for an approver.
// The approver checks it and posts it, or rejects it. Approvers with Accounting edit rights post directly.
import { db, collection, doc, getDoc, getDocs, query, orderBy, limit, addDoc, updateDoc, setDoc, serverTimestamp } from "../firebase.js";
import { esc, money, toast, icon, session, canAct, audit } from "../core.js";
import { postJournalEntry } from "./post-entry.js";

export async function approvalThreshold() {
  const snap = await getDoc(doc(db, "settings", "accountingApprovals")).catch(() => null);
  return Number(snap?.exists() ? snap.data().threshold : 0) || 0;
}

export const needsApproval = (amount, threshold) => threshold > 0 && amount > threshold && !canAct("accounting", "edit");

export async function sendForApproval(entry) {
  await addDoc(collection(db, "pendingEntries"), {
    ...entry, amount: entry.amount, status: "pending",
    requestedBy: session.name || "", requestedByUid: session.uid || "", requestedAt: serverTimestamp(),
  });
  await audit("journal.requested", { memo: entry.memo, amount: entry.amount });
}

export async function viewApprovals(body) {
  const canApprove = canAct("accounting", "edit");
  const threshold = await approvalThreshold();
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Approvals</h3></div>
      <p class="muted small">Manual entries above the threshold, from staff without Accounting edit rights, wait here until an approver posts or rejects them.</p>
      ${canApprove ? `<form id="ap-threshold" class="form-grid">
        <label>Approval threshold (entries above this need approval)<input name="threshold" type="number" min="0" step="0.01" inputmode="decimal" value="${threshold || ""}" placeholder="0 = no approval" /></label>
        <div class="form-actions"><button class="btn primary" type="submit">${icon("check")}<span>Save threshold</span></button></div>
      </form>` : `<p class="muted small">Threshold: ${threshold ? money(threshold) : "none set"}</p>`}
      <div class="table-wrap" id="ap-list"><div class="skeleton"></div></div>
    </section>`;

  const load = async () => {
    const snap = await getDocs(query(collection(db, "pendingEntries"), orderBy("requestedAt", "desc"), limit(100))).catch(() => null);
    if (!snap) { body.querySelector("#ap-list").innerHTML = `<p class="muted">Pending entries could not be loaded.</p>`; return; }
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    body.querySelector("#ap-list").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>Date</th><th>Narration</th><th>Requested by</th><th class="r">Amount</th><th>Status</th><th></th></tr></thead>
        <tbody>${rows.map((r) => `<tr>
            <td data-label="Date">${esc(r.date)}</td><td data-label="Narration">${esc(r.memo || "")}</td>
            <td data-label="Requested by">${esc(r.requestedBy || "")}</td><td data-label="Amount" class="r">${money(r.amount)}</td>
            <td data-label="Status"><span class="badge ${r.status === "approved" ? "ok" : r.status === "rejected" ? "danger" : "warn"}">${esc(r.status)}${r.jvNo ? ` · ${esc(r.jvNo)}` : ""}</span></td>
            <td class="actions">${canApprove && r.status === "pending"
              ? `<button class="btn primary sm" data-approve="${esc(r.id)}" type="button">Approve and post</button><button class="btn ghost sm danger-text" data-reject="${esc(r.id)}" type="button">Reject</button>`
              : ""}</td></tr>`).join("") || `<tr><td colspan="6" class="muted center">Nothing waiting for approval.</td></tr>`}
        </tbody>
      </table>`;
    body.querySelector("#ap-list").onclick = async (e) => {
      const ap = e.target.closest("[data-approve]");
      const rj = e.target.closest("[data-reject]");
      if (ap) {
        const row = rows.find((r) => r.id === ap.dataset.approve);
        if (!row || row.status !== "pending") return;
        // Nobody approves their own entry: the person who asked for it cannot post it.
        if (row.requestedByUid && row.requestedByUid === session.uid) return toast("You cannot approve an entry you requested. Another accountant must approve it.", "error");
        try {
          const jvNo = await postJournalEntry({ date: row.date, memo: row.memo, ref: row.ref || "", lines: row.lines }, "journal.approved");
          await updateDoc(doc(db, "pendingEntries", row.id), { status: "approved", jvNo, approvedBy: session.name || "", approvedAt: serverTimestamp() });
          toast(`Approved and posted · ${jvNo}`, "success");
          load();
        } catch (err) {
          toast(err.message, "error");
        }
      }
      if (rj) {
        await updateDoc(doc(db, "pendingEntries", rj.dataset.reject), { status: "rejected", rejectedBy: session.name || "", rejectedAt: serverTimestamp() })
          .then(() => { toast("Rejected", "info"); load(); })
          .catch((err) => toast(err.message, "error"));
      }
    };
  };

  body.querySelector("#ap-threshold")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const value = Number(new FormData(e.target).get("threshold")) || 0;
    try {
      await setDoc(doc(db, "settings", "accountingApprovals"), { threshold: value, updatedBy: session.name || "", updatedAt: serverTimestamp() }, { merge: true });
      await audit("approvals.threshold", { threshold: value });
      toast("Threshold saved", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  });
  load();
}
