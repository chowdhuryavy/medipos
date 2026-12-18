// Browser side of the approval rules. The rules themselves live in approval-core.js, which the server also uses.
// The screens use these helpers to decide what to show; the database rules and the server make the final decision.
import { db, doc, getDoc } from "./firebase.js";
import { session, settings, canAct } from "./core.js";
import { normalisePolicy, needsApprovalFor, canApproveAny, canApproveStep, approvalsStillNeeded, stepLists, isExempt, KINDS, DISCOUNT_APPROVAL_SECONDS } from "./approval-core.js";

export { normalisePolicy, canApproveAny, canApproveStep, approvalsStillNeeded, stepLists, isExempt, KINDS, DISCOUNT_APPROVAL_SECONDS };

/** The person using the app, in the shape the shared rules expect. */
export function me() {
  return { uid: session.uid || "", role: session.role || "", superAdmin: session.superAdmin === true, accountingEdit: canAct("accounting", "edit") };
}

export async function loadPolicy() {
  const snap = await getDoc(doc(db, "settings", "approvals")).catch(() => null);
  return normalisePolicy(snap?.exists() ? snap.data() : {}, Number(settings.maxDiscountPct) || 100);
}

export const discountNeedsApproval = (pct, policy) => needsApprovalFor("discount", pct, policy, me());
export const returnNeedsApproval = (amount, policy) => needsApprovalFor("return", amount, policy, me());
export const journalNeedsApproval = (amount, policy) => needsApprovalFor("journal", amount, policy, me());
export const voidNeedsApproval = (policy) => needsApprovalFor("void", 0, policy, me());
export const reopenNeedsApproval = (policy) => needsApprovalFor("reopen", 0, policy, me());
