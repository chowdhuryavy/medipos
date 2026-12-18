// Till actions that must not run in the browser: returns, voids and discount approvals.
// Each one checks the signed-in cashier's permissions and an administrator's password on the server.
import { FieldValue } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "./firebase-admin.js";
import { httpError } from "./errors.js";
import { switchedOff } from "./http.js";
import { loadPolicy, consumeApproval } from "./approvals.js";
import { needsApprovalFor } from "../js/approval-core.js";
import { localNow } from "./report-job.js";
import { notifyVoid } from "./whatsapp.js";
import { assertDayOpen, currentBusinessDate } from "./nightclose.js";
import { planReturn, applyAgg, summarize, returnJournal, refundSplits, fullyReturned, round2, ACCOUNTS } from "./till-calc.js";


/** The signed-in staff member, checked the same way the app checks it: active, password changed, sign-in code done. */
export async function tillStaff(req) {
  const m = String(req.headers.authorization || "").match(/^Bearer (.+)$/);
  if (!m) throw httpError(401, "Sign in first.");
  const decoded = await adminAuth().verifyIdToken(m[1]);
  const profile = (await adminDb().doc(`users/${decoded.uid}`).get()).data();
  if (!profile || profile.active !== true) throw httpError(403, "This account is not active.");
  if (profile.mustChangePassword === true) throw httpError(403, "Change your password before continuing.");
  if (profile.requireOtp === true && decoded.otp !== true) throw httpError(403, "Enter your sign-in code first.");
  return { uid: decoded.uid, name: profile.name || decoded.email || "staff", profile };
}

/**
 * Throws unless the staff member may do this action on this screen. Follows the same order as the database rules:
 * the person’s own actions, else the role’s actions, else the older page and area lists.
 */
export async function staffActs(staff, page, act) {
  if (await switchedOff(staff.profile, page, act)) throw httpError(403, "The super admin has switched this off for the shop.");
  if (staff.profile.role === "admin" || staff.profile.superAdmin === true) return;
  const roles = (await adminDb().doc("settings/roles").get()).data() || {};
  const access = staff.profile.access || null;
  const actions = access != null ? (access.actions ?? null) : (roles[staff.profile.role]?.actions ?? null);
  let ok;
  if (actions) {
    ok = (actions[page] || []).includes(act);
  } else if (act === "view" || act === "print") {
    const pages = access?.pages ?? roles[staff.profile.role]?.pages ?? [];
    ok = pages.includes(page);
  } else {
    const writes = access?.write ?? roles[staff.profile.role]?.write ?? [];
    ok = writes.includes(page);
  }
  if (!ok) throw httpError(403, "Your role does not allow this.");
}

/** Throws unless the staff member may use this page, and may write to this area when one is given. */
export async function staffCan(staff, page, writeArea) {
  if (await switchedOff(staff.profile, page, "view")) throw httpError(403, "The super admin has switched this off for the shop.");
  if (writeArea && (await switchedOff(staff.profile, writeArea, "edit"))) throw httpError(403, "The super admin has switched this off for the shop.");
  if (staff.profile.role === "admin" || staff.profile.superAdmin === true) return;
  const roles = (await adminDb().doc("settings/roles").get()).data() || {};
  const access = staff.profile.access || null;
  const pages = access?.pages ?? roles[staff.profile.role]?.pages ?? [];
  const writes = access?.write ?? roles[staff.profile.role]?.write ?? [];
  if (!pages.includes(page)) throw httpError(403, "Your role does not allow this.");
  if (writeArea && !writes.includes(writeArea)) throw httpError(403, "Your role does not allow this.");
}

/** Records a return or a void. Stock and money go back in one transaction, and the journal gets a numbered reversal. */
export async function processReturn(staff, body) {
  await staffCan(staff, "returns", "pos");
  // Each button has its own saved permission: a return, a void of selected items, a void of the whole sale, or a reopen.
  const isVoid = body.kind === "void";
  if (isVoid && body.reopen === true) await staffActs(staff, "pos", "reopenSale");
  else if (isVoid) {
    await staffActs(staff, "pos", "void");
    await staffActs(staff, "returns", Array.isArray(body.lines) && body.lines.length ? "voidItems" : "voidSale");
  } else await staffActs(staff, "returns", "returnItems");
  const kind = body.kind === "void" ? "void" : "return";
  const reason = String(body.reason || "").trim();
  if (reason.length < 3) throw httpError(400, "Write the reason for this (at least 3 letters).");
  const saleId = String(body.saleId || "");
  if (!saleId) throw httpError(400, "Choose the sale first.");
  const policy = await loadPolicy();
  const approverInfo = { uid: "", name: "" };

  const db = adminDb();
  const general = (await db.doc("settings/general").get()).data() || {};
  const shopDate = await currentBusinessDate(db, general, new Date());
  const saleRef = db.collection("sales").doc(saleId);
  const aggRef = db.collection("saleReturns").doc(saleId);
  const counterRef = db.doc("counters/main");
  const retRef = db.collection("returns").doc();
  const jvRef = db.collection("journal").doc();
  const shop = general.shopName || "";

  let alertInfo = null;
  const result = await db.runTransaction(async (tx) => {
    const sSnap = await tx.get(saleRef);
    if (!sSnap.exists) throw httpError(404, "Sale not found.");
    const sale = sSnap.data();
    if (sale.status === "voided") throw httpError(400, "This sale was already voided.");
    await assertDayOpen(tx, db, sale.date);
    const aSnap = await tx.get(aggRef);
    const agg = aSnap.exists ? aSnap.data() : {};
    const method = (general.paymentMethods || []).find((m) => m.key === sale.payment) || { account: sale.paymentAccount, credit: sale.payment === "credit" };
    const paymentAccount = sale.paymentAccount || method.account;
    if (!paymentAccount) throw httpError(400, "This sale has no payment account recorded, so it cannot be reversed.");

    let want;
    if (kind === "void") {
      const picked = Array.isArray(body.lines) ? body.lines.filter((l) => Number(l.qty) > 0) : [];
      // Selected items only, or the whole remaining sale when nothing is selected.
      want = picked.length ? picked : (sale.items || []).map((it, i) => ({ index: i, qty: it.qty - (agg.items?.[i] || 0) })).filter((l) => l.qty > 0);
      if (!want.length) throw httpError(400, "Everything on this sale has already been returned.");
    } else {
      want = Array.isArray(body.lines) ? body.lines : [];
    }
    if (kind === "void" && (sale.items || []).some((it) => it.kind === "service")) {
      throw httpError(400, "This sale has mobile-money or service lines, so it cannot be voided here. Reverse it in Accounting.");
    }
    const plan = planReturn(sale, agg, want);

    // Every read happens before the first write, as transactions require.
    const productSnaps = {};
    for (const p of plan) {
      if (!productSnaps[p.productId]) productSnaps[p.productId] = await tx.get(db.collection("products").doc(p.productId));
    }
    const batchSnaps = {};
    for (const p of plan) for (const r of p.restores) {
      if (!batchSnaps[r.batchId]) batchSnaps[r.batchId] = await tx.get(db.collection("batches").doc(r.batchId));
    }
    const refunds = refundSplits(summarize(plan).total, sale, paymentAccount);
    // Every account this return posts to must be active.
    for (const code of [ACCOUNTS.SALES, ACCOUNTS.VAT_PAYABLE, ACCOUNTS.INVENTORY, ACCOUNTS.COGS, ...refunds.map((r) => r.account)]) {
      const aSnap2 = await tx.get(db.collection("accounts").doc(code));
      if (!aSnap2.exists) throw httpError(400, `Account ${code} does not exist in the chart of accounts.`);
      const acc = aSnap2.data();
      if (acc.status && acc.status !== "active") {
        throw httpError(400, `Account ${code} · ${acc.name || ""} is ${acc.status}, so this return cannot be posted. Make it active in Chart of accounts first.`);
      }
    }
    const customerRef = sale.customerId ? db.collection("customers").doc(sale.customerId) : null;
    const cSnap = customerRef ? await tx.get(customerRef) : null;
    const counter = await tx.get(counterRef);

    // Stock back into products and batches.
    const productAdd = {};
    const batchAdd = {};
    for (const p of plan) {
      const ps = productSnaps[p.productId];
      if (!ps.exists) throw httpError(400, `"${p.name}" no longer exists, so its stock cannot be returned.`);
      productAdd[p.productId] = (productAdd[p.productId] || 0) + p.pieces;
      for (const r of p.restores) {
        if (!batchSnaps[r.batchId].exists) throw httpError(400, `The batch for ${p.name} no longer exists, so its stock cannot be returned.`);
        batchAdd[r.batchId] = (batchAdd[r.batchId] || 0) + r.pieces;
      }
    }

    const totals = summarize(plan);
    // A return or void above the limit, or any reopen, needs a complete approval for this sale and amount.
    const approvalKind = kind === "void" && body.reopen === true ? "reopen" : kind;
    if (needsApprovalFor(approvalKind, totals.total, policy, { uid: staff.uid, role: staff.profile.role, accountingEdit: false })) {
      if (!body.approvalId) throw httpError(409, "An approval is needed before this can be done.", { approvalRequired: true, approvalKind, amount: totals.total });
      const used = await consumeApproval(tx, body.approvalId, approvalKind, (pl) => pl.saleId === saleId && Number(pl.amount) >= totals.total);
      approverInfo.uid = (used.approvals || []).at(-1)?.uid || "";
      approverInfo.name = (used.approvals || []).map((x) => x.name).join(", ");
    }
    const nextAgg = applyAgg(agg, plan);
    const nextJv = (Number(counter.data()?.jv) || 0) + 1;
    const jvNo = `JV-${String(nextJv).padStart(6, "0")}`;
    const memo = `${kind === "void" ? "Void" : "Return"} of ${sale.invoiceNo}${reason ? ` · ${reason}` : ""}`;
    const entry = returnJournal({ ...totals, paymentAccount, refunds, memo, ref: sale.invoiceNo });
    const isFull = fullyReturned(sale, nextAgg);
    const newStatus = kind === "void"
      ? (isFull ? "voided" : "partly voided")
      : (isFull ? "returned" : "partly returned");

    for (const [pid, add] of Object.entries(productAdd)) {
      const cur = Number(productSnaps[pid].data().stock) || 0;
      tx.update(db.collection("products").doc(pid), { stock: cur + add, updatedAt: FieldValue.serverTimestamp() });
    }
    for (const [bid, add] of Object.entries(batchAdd)) {
      const cur = Number(batchSnaps[bid].data().remaining) || 0;
      tx.update(db.collection("batches").doc(bid), { remaining: cur + add });
    }
    if (method.credit && cSnap?.exists) {
      const bal = Number(cSnap.data().balance) || 0;
      tx.update(customerRef, { balance: round2(bal - totals.total), updatedAt: FieldValue.serverTimestamp() });
    }
    tx.set(counterRef, { jv: nextJv }, { merge: true });
    tx.set(jvRef, {
      ...entry, date: shopDate, jvNo, type: kind, status: "posted",
      by: staff.name, byUid: staff.uid, createdAt: FieldValue.serverTimestamp(),
    });
    tx.set(retRef, {
      type: kind, saleId, invoiceNo: sale.invoiceNo, date: shopDate, refunds,
      lines: plan.map((p) => ({ index: p.index, name: p.name, productId: p.productId, qty: p.qty, pieces: p.pieces, net: p.net, vat: p.vat, total: p.total, cogs: p.cogs })),
      net: totals.net, vat: totals.vat, total: totals.total, cogs: totals.cogs,
      paymentKey: sale.payment || "", paymentAccount, customerId: sale.customerId || null, customerName: sale.customerName || "Walk-in",
      reason, jvNo, journalId: jvRef.id,
      staffUid: staff.uid, staffName: staff.name, approverUid: approverInfo.uid, approverName: approverInfo.name,
      shop, createdAt: FieldValue.serverTimestamp(),
    });
    tx.set(aggRef, nextAgg);
    tx.update(saleRef, { status: newStatus, returnedTotal: nextAgg.refunded, updatedAt: FieldValue.serverTimestamp() });
    tx.set(db.collection("audit").doc(), {
      action: kind === "void" ? "sale.void" : "sale.return", by: staff.name, byUid: staff.uid,
      details: { invoiceNo: sale.invoiceNo, total: totals.total, approvedBy: approverInfo.name, jvNo, reason },
      at: FieldValue.serverTimestamp(),
    });
    alertInfo = {
      ref: sale.invoiceNo, date: shopDate, status: newStatus, customer: sale.customerName || "Walk-in",
      items: plan.map((p) => ({ name: p.name, qty: p.qty, total: p.total })), total: totals.total,
      reason, staff: staff.name, approver: approverInfo.name, jvNo,
    };
    return { ok: true, returnId: retRef.id, jvNo, refund: totals.total, status: newStatus, approvedBy: approverInfo.name };
  });
  if (kind === "void" && alertInfo) await notifyVoid(alertInfo);
  return result;
}

