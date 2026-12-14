// One place that posts a balanced entry as a numbered voucher, used by recurring entries and approvals.
// The manual entry tab keeps its own copy of this path, so it is unchanged.
import { db, collection, doc, runTransaction, serverTimestamp } from "../firebase.js";
import { audit, buildJournal } from "../core.js";
import { reserveJv, writeVoucher } from "../journal.js";
import { assertPeriodsOpen } from "../periods.js";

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
