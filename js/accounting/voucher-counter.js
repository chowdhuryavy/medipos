// Voucher counter tab: shows the number the next voucher will get, and can move the counter back to the highest
// voucher number that still exists. Only an administrator (Reset transactions permission) can move it back.
// Numbers of deleted vouchers become free again, so they can be used by the next voucher.
import { db, collection, doc, getDoc, getDocs, query, orderBy, limit, setDoc, serverTimestamp } from "../firebase.js";
import { esc, toast, canAct, confirmBox, audit } from "../core.js";

const jvNumber = (n) => `JV-${String(n).padStart(6, "0")}`;

export async function viewVoucherCounter(body) {
  const canReset = canAct("admin-reset", "delete");
  body.innerHTML = `<section class="card"><div class="toolbar wrap"><h3>Voucher counter</h3></div><div class="skeleton"></div></section>`;

  const [counterSnap, topSnap] = await Promise.all([
    getDoc(doc(db, "counters", "main")),
    getDocs(query(collection(db, "journal"), orderBy("jvNo", "desc"), limit(1))),
  ]);
  const counter = Number(counterSnap.exists() ? counterSnap.data().jv : 0) || 0;
  const highest = topSnap.empty ? 0 : Number(String(topSnap.docs[0].data().jvNo || "").replace(/\D/g, "")) || 0;
  const next = counter + 1;
  const canMoveBack = counter > highest;

  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Voucher counter</h3></div>
      <div class="kpi-grid journal-kpis">
        <div class="kpi"><div><small>Next voucher number</small><strong>${esc(jvNumber(next))}</strong></div></div>
        <div class="kpi"><div><small>Highest voucher that exists</small><strong>${highest ? esc(jvNumber(highest)) : "None"}</strong></div></div>
      </div>
      <p class="muted small">The counter only moves forward during normal posting. After vouchers are deleted, the next number can be far above the highest one that exists. Moving the counter back to the highest existing number makes the next voucher follow on from it.</p>
      ${canReset
        ? `<div class="form-actions"><button class="btn primary" id="vc-reset" type="button" ${canMoveBack ? "" : "disabled"}>Set next number to follow ${highest ? esc(jvNumber(highest)) : "zero"}</button></div>
           ${canMoveBack ? "" : `<p class="muted small">The counter is already at or below the highest existing number.</p>`}`
        : `<p class="muted small">Only an administrator with the Reset transactions permission can move the counter back.</p>`}
    </section>`;

  body.querySelector("#vc-reset")?.addEventListener("click", async () => {
    if (!(await confirmBox(`Move the counter from ${counter} to ${highest}? The next voucher will be ${jvNumber(highest + 1)}. Numbers above ${highest} that were used by deleted vouchers can then be used again.`, { title: "Reset voucher counter", confirmText: "Move counter", tone: "error" }))) return;
    try {
      await setDoc(doc(db, "counters", "main"), { jv: highest, jvResetAt: serverTimestamp() }, { merge: true });
      await audit("counter.jv.reset", { from: counter, to: highest });
      toast(`Next voucher will be ${jvNumber(highest + 1)}`, "success");
      viewVoucherCounter(body);
    } catch (err) {
      toast(err?.code === "permission-denied" ? "You do not have permission to move the counter." : err.message, "error");
    }
  });

}
