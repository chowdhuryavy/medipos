// Approval engine (server). Staff ask for an approval, approvers give it in order, and a finished approval can be
// used once. The browser never decides whether an approval is complete; the server and the database rules do.
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin.js";
import { httpError } from "./errors.js";
import { normalisePolicy, needsApprovalFor, canApproveStep, approvalsStillNeeded, KINDS } from "../js/approval-core.js";

// The screen permission a person needs to ask for each kind of approval.
const ASK_PERMISSION = { discount: ["pos", "add"], void: ["returns", "view"], return: ["returns", "view"], reopen: ["pos", "add"], journal: ["accounting", "add"] };

const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

export async function loadPolicy() {
  const db = adminDb();
  const [a, g] = await Promise.all([db.doc("settings/approvals").get(), db.doc("settings/general").get()]);
  return normalisePolicy(a.data() || {}, Number(g.data()?.maxDiscountPct) || 100);
}

/** Keeps only the fields the approver needs. Sale amounts are read from the sale itself, never from the browser. */
async function cleanPayload(kind, body) {
  const p = body.payload && typeof body.payload === "object" ? body.payload : {};
  if (kind === "discount") {
    const pct = Number(p.pct);
    if (!(pct > 0 && pct <= 100)) throw httpError(400, "Enter a discount between 0 and 100.");
    return { pct };
  }
  if (kind === "journal") {
    const lines = (Array.isArray(p.lines) ? p.lines : []).slice(0, 300).map((l) => ({
      account: String(l.account || "").slice(0, 20),
      debit: money(l.debit),
      credit: money(l.credit),
      ...(l.seg && typeof l.seg === "object" ? { seg: { t0: String(l.seg.t0 || "").slice(0, 40), t1: String(l.seg.t1 || "").slice(0, 40) } } : {}),
    }));
    const debit = money(lines.reduce((s, l) => s + l.debit, 0));
    const credit = money(lines.reduce((s, l) => s + l.credit, 0));
    if (!lines.length || debit <= 0 || Math.abs(debit - credit) > 0.005) throw httpError(400, "The entry is not balanced.");
    return {
      date: String(p.date || "").slice(0, 10), memo: String(p.memo || "").slice(0, 200), ref: String(p.ref || "").slice(0, 80),
      lines, amount: debit,
    };
  }
  // void, return and reopen: the sale says what the amount is.
  const saleId = String(p.saleId || "");
  if (!saleId) throw httpError(400, "Choose the sale first.");
  const snap = await adminDb().collection("sales").doc(saleId).get();
  if (!snap.exists) throw httpError(404, "Sale not found.");
  const s = snap.data();
  return {
    saleId, invoiceNo: s.invoiceNo || "", customerName: s.customerName || "Walk-in",
    amount: money(s.total), reason: String(p.reason || "").trim().slice(0, 300), reopen: kind === "reopen",
  };
}

/**
 * A staff member asks for an approval. `canDo(page, act)` says whether the signed-in person has a permission.
 * The request stores the rules as they were when it was made, so changing the settings later does not move it.
 */
export async function createRequest(staff, body, canDo) {
  const kind = String(body.kind || "");
  if (!KINDS.includes(kind)) throw httpError(400, "Unknown approval type.");
  const [page, act] = ASK_PERMISSION[kind];
  if (!(await canDo(page, act))) throw httpError(403, "Your role does not allow this.");
  const policy = await loadPolicy();
  const me = { uid: staff.uid, role: staff.profile.role, accountingEdit: await canDo("accounting", "edit") };
  const payload = await cleanPayload(kind, body);
  const value = kind === "discount" ? payload.pct : kind === "journal" || kind === "return" ? payload.amount : 0;
  if (!needsApprovalFor(kind, value, policy, me)) throw httpError(400, "This does not need an approval.");
  const sec = policy[kind];
  const ref = adminDb().collection("approvals").doc();
  await ref.set({
    kind, status: "pending", payload,
    requestedBy: staff.name, requestedByUid: staff.uid, requestedAt: FieldValue.serverTimestamp(),
    required: sec.requiredApprovals, steps: sec.steps, approverRoles: sec.approverRoles, approverUids: sec.approverUids,
    fallback: sec.fallback, approvals: [],
  });
  // Bell reminder for whoever can approve it (by role, or named). Failure here must not block the request.
  const LABEL = { discount: "discount", void: "void", return: "refund", reopen: "reopen", journal: "journal entry" };
  await adminDb().collection("notifications").add({
    roles: sec.approverRoles, uids: sec.approverUids,
    title: `Approval needed: ${LABEL[kind] || kind}`.slice(0, 160),
    body: `${staff.name || "A staff member"} asked for approval. Open the Approval queue to review it.`.slice(0, 400),
    kind: "approval", link: "approvals", readBy: [], createdBy: "system", createdAt: new Date(),
  }).catch(() => {});
  return { id: ref.id, status: "pending", needed: sec.requiredApprovals };
}

/** An approver gives the next approval, or rejects the request. Steps must come in order, by different people. */
export async function actOnRequest(staff, body, canDo) {
  const decision = body.decision === "reject" ? "reject" : "approve";
  const db = adminDb();
  const ref = db.collection("approvals").doc(String(body.id || ""));
  const me = { uid: staff.uid, role: staff.profile.role, accountingEdit: await canDo("accounting", "edit") };
  // The validity of a discount approval comes from the admin's setting, read before the transaction.
  const validMs = (await loadPolicy()).discount.validMinutes * 60 * 1000;
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError(404, "This approval was not found.");
    const a = snap.data();
    if (!["pending", "partly approved"].includes(a.status)) throw httpError(400, "This request is no longer waiting for approval.");
    const done = (a.approvals || []).map((x) => x.uid);
    const sec = { requiredApprovals: a.required, steps: a.steps, approverRoles: a.approverRoles || [], approverUids: a.approverUids || [], fallback: a.fallback };
    if (!canApproveStep(sec, done.length + 1, me, a.requestedByUid, done)) {
      throw httpError(403, "You are not allowed to give this approval, or you already approved this request.");
    }
    if (decision === "reject") {
      tx.update(ref, { status: "rejected", rejectedBy: staff.name, rejectedAt: FieldValue.serverTimestamp() });
      return { status: "rejected" };
    }
    const approvals = [...(a.approvals || []), { uid: staff.uid, name: staff.name, at: new Date().toISOString() }];
    const complete = approvals.length >= a.required;
    const update = { approvals, status: complete ? "approved" : "partly approved" };
    if (complete) update.approvedAt = FieldValue.serverTimestamp();
    // A discount approval is usable for the time the admin set, once it is complete.
    if (complete && a.kind === "discount") update.expiresAt = Timestamp.fromMillis(Date.now() + validMs);
    tx.update(ref, update);
    return { status: update.status, needed: approvalsStillNeeded(sec, approvals.map((x) => x.uid)) };
  });
}

/**
 * Uses a complete approval inside a transaction. The approval must be of this kind, complete, unused, and `matches`
 * its payload (for example the same sale, and an amount at least as large). Call before any writes in the transaction.
 */
export async function consumeApproval(tx, id, kind, matches) {
  const ref = adminDb().collection("approvals").doc(String(id || ""));
  const snap = await tx.get(ref);
  if (!snap.exists) throw httpError(403, "This approval was not found. Ask for a new one.");
  const a = snap.data();
  if (a.kind !== kind || a.status !== "approved") throw httpError(403, "This approval is not complete.");
  if (a.usedAt) throw httpError(403, "This approval was already used. Ask for a new one.");
  if (!matches(a.payload || {})) throw httpError(403, "This approval is for a different sale or amount. Ask for a new one.");
  tx.update(ref, { usedAt: FieldValue.serverTimestamp() });
  return a;
}
