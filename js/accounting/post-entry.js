// One place that posts a balanced entry as a numbered voucher, used by recurring entries and approvals.
// The manual entry tab keeps its own copy of this path, so it is unchanged.
import { db, collection, doc, runTransaction, serverTimestamp } from "../firebase.js";
import { audit, buildJournal } from "../core.js";
import { reserveJv, writeVoucher } from "../journal.js";
import { assertPeriodsOpen } from "../periods.js";
import { sendForApproval } from "./approvals.js";
import { loadPolicy, journalNeedsApproval } from "../approval-policy.js";

// approvalId: the approved request this entry is posted under. The approval is used up in the same transaction.
export async function postJournalEntry({ date, memo, ref = "", lines, type = "manual" }, auditAction = "journal.manual", approvalId = null) {
  const journal = buildJournal({ date, memo, ref, lines });
  const jvNo = await runTransaction(db, async (tx) => {
    await assertPeriodsOpen([journal.date], (r) => tx.get(r));
    const number = await reserveJv(tx);
    if (approvalId) tx.update(doc(db, "approvals", approvalId), { usedAt: serverTimestamp(), usedJv: number });
    writeVoucher(tx, doc(collection(db, "journal")), { ...journal, approvalId: approvalId || null }, number, type);
    return number;
  });
  await audit(auditAction, { memo: journal.memo, amount: journal.debit, jvNo });
  return jvNo;
}

/**
 * Posts an entry now, or, when the approval rules require it (the same rule as the Vouchers tab), sends it to the
 * approval queue. The approver posts it from there. Returns { requested: true } or { requested: false, jvNo }.
 */
export async function postOrRequest(entry, auditAction) {
  const debit = entry.lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  if (journalNeedsApproval(debit, await loadPolicy())) {
    // Check the period now, so a request for a closed month is not queued to fail later.
    await assertPeriodsOpen([entry.date]);
    await sendForApproval(entry.lines, { date: entry.date, memo: entry.memo, ref: entry.ref || "" });
    return { requested: true };
  }
  const jvNo = await postJournalEntry(entry, auditAction);
  return { requested: false, jvNo };
}
