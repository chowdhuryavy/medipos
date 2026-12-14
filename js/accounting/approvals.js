// Manual entries above the threshold are sent for approval on the server. Approvers give their approvals in the
// shared queue, and the final approver posts the entry from there.
import { post } from "../api.js";
import { audit } from "../core.js";
import { renderQueue } from "../approval-queue.js";

export async function sendForApproval(lines, { date, memo, ref = "" }) {
  const amount = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  await post("/api/till", { action: "approval-request", kind: "journal", payload: { date, memo, ref, lines } }, { secure: true });
  await audit("journal.requested", { memo, amount });
}

export async function viewApprovals(body) {
  await renderQueue(body, { title: "Approvals" });
}
