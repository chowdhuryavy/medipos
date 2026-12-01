// Purchase orders tab: write an order to a supplier, send it, and mark it received. An order does not change stock:
// goods are received through Purchasing, which keeps stock and the journal correct.
import { db, collection, doc, getDocs, query, orderBy, limit, runTransaction, updateDoc, serverTimestamp } from "../firebase.js";
import { esc, money, toast, icon, canAct, session, todayISO, round2, confirmBox } from "../core.js";
import { autoSendToParty } from "../whatsapp-auto.js";

const STATUS = { draft: "Draft", sent: "Sent", received: "Received", cancelled: "Cancelled" };
const BADGE = { draft: "", sent: "warn", received: "ok", cancelled: "danger" };

export async function viewPurchaseOrders(body) {
  const canEdit = canAct("purchasing", "edit") || canAct("purchasing", "add") || canAct("accounting", "edit");
  const suppliers = (await getDocs(collection(db, "suppliers"))).docs.map((d) => ({ id: d.id, ...d.data() }));
  const supOpts = suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Purchase orders</h3></div>
      <p class="muted small">An order is a request to a supplier. Receiving the goods still happens in Purchasing, so stock and accounts stay correct.</p>
      ${canEdit ? `<form id="po-form" class="form-grid">
        <label>Supplier<select name="supplier" required><option value="">Choose a supplier</option>${supOpts}</select></label>
        <label>Order date<input name="date" type="date" required value="${todayISO()}" /></label>
        <label>Expected by<input name="expected" type="date" /></label>
        <label class="span-2">Notes<input name="notes" autocomplete="off" /></label>
        <div class="span-2" id="po-lines"></div>
        <div class="form-actions span-2"><button class="btn ghost" type="button" id="po-addline">${icon("plus")}<span>Add line</span></button></div>
        <div class="span-2 muted small" id="po-total"></div>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("check")}<span>Save order</span></button></div>
      </form>` : ""}
      <div class="table-wrap" id="po-list"><div class="skeleton"></div></div>
    </section>`;

  const lineRow = () => `<div class="po-line">
      <input name="item" placeholder="Item name" required autocomplete="off" aria-label="Item" />
      <input name="qty" type="number" min="1" step="1" inputmode="numeric" placeholder="Qty" required aria-label="Quantity" />
      <input name="cost" type="number" min="0" step="0.01" inputmode="decimal" placeholder="Unit cost" required aria-label="Unit cost" />
      <button class="icon-btn sm" type="button" data-rm aria-label="Remove line">${icon("x")}</button></div>`;
  const linesBox = body.querySelector("#po-lines");
  const recalc = () => {
    const total = [...linesBox.querySelectorAll(".po-line")].reduce((s, row) => s + (Number(row.querySelector('[name="qty"]').value) || 0) * (Number(row.querySelector('[name="cost"]').value) || 0), 0);
    body.querySelector("#po-total").textContent = `Order total ${money(round2(total))}`;
  };
  const addLine = () => { linesBox.insertAdjacentHTML("beforeend", lineRow()); recalc(); };
  if (canEdit) {
    addLine();
    body.querySelector("#po-addline").addEventListener("click", addLine);
    linesBox.addEventListener("click", (e) => { if (e.target.closest("[data-rm]") && linesBox.querySelectorAll(".po-line").length > 1) { e.target.closest(".po-line").remove(); recalc(); } });
    linesBox.addEventListener("input", recalc);
  }

  let orders = [];
  const load = async () => {
    const snap = await getDocs(query(collection(db, "purchaseOrders"), orderBy("createdAt", "desc"), limit(200))).catch(() => null);
    if (!snap) { body.querySelector("#po-list").innerHTML = `<p class="muted">Purchase orders could not be loaded. Publish the latest firestore.rules.</p>`; return; }
    orders = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    body.querySelector("#po-list").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>Order</th><th>Supplier</th><th>Date</th><th class="r">Total</th><th>Status</th><th></th></tr></thead>
        <tbody>${orders.map((o) => `<tr>
            <td data-label="Order"><strong>${esc(o.number)}</strong></td>
            <td data-label="Supplier">${esc(o.supplierName || "")}</td>
            <td data-label="Date">${esc(o.date)}${o.expected ? `<div class="muted small">by ${esc(o.expected)}</div>` : ""}</td>
            <td data-label="Total" class="r">${money(o.total)}</td>
            <td data-label="Status"><span class="badge ${BADGE[o.status] || ""}">${esc(STATUS[o.status] || o.status)}</span></td>
            <td class="actions">${canEdit && o.status === "draft" ? `<button class="btn ghost sm" data-set="sent" data-id="${esc(o.id)}" type="button">Mark sent</button>` : ""}
              ${canEdit && (o.status === "sent" || o.status === "draft") ? `<button class="btn ghost sm" data-set="received" data-id="${esc(o.id)}" type="button">Mark received</button>` : ""}
              ${canEdit && o.status === "draft" ? `<button class="btn ghost sm danger-text" data-set="cancelled" data-id="${esc(o.id)}" type="button">Cancel</button>` : ""}
            </td></tr>`).join("") || `<tr><td colspan="6" class="muted center">No purchase orders yet.</td></tr>`}
        </tbody>
      </table>`;
  };

  body.querySelector("#po-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const supplier = suppliers.find((s) => s.id === f.supplier);
    const lines = [...linesBox.querySelectorAll(".po-line")].map((row) => ({
      item: row.querySelector('[name="item"]').value.trim(),
      qty: Number(row.querySelector('[name="qty"]').value) || 0,
      cost: round2(Number(row.querySelector('[name="cost"]').value) || 0),
    })).map((l) => ({ ...l, total: round2(l.qty * l.cost) }));
    try {
      if (!supplier) throw new Error("Choose a supplier.");
      if (!lines.length || lines.some((l) => !l.item || l.qty <= 0)) throw new Error("Each line needs an item and a quantity above zero.");
      const total = round2(lines.reduce((s, l) => s + l.total, 0));
      // The order number comes from a counter in a transaction, so two orders never share a number.
      const counter = doc(db, "counters", "purchaseOrders");
      let number = "";
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(counter);
        const next = (Number(snap.data()?.po) || 0) + 1;
        tx.set(counter, { po: next }, { merge: true });
        number = `PO-${String(next).padStart(6, "0")}`;
        tx.set(doc(collection(db, "purchaseOrders")), {
          number, supplierId: supplier.id, supplierName: supplier.name, date: f.date, expected: f.expected || "",
          notes: f.notes || "", lines, total, status: "draft",
          createdBy: session.name || "", createdByUid: session.uid || "", createdAt: serverTimestamp(),
        });
      });
      autoSendToParty("lpo", { phone: supplier.phone, docKey: "lpo", recipient: "suppliers", name: supplier.name, data: { ref: number, date: f.date, items: lines.map((l) => ({ name: l.item, qty: l.qty, total: l.total })), total } });
      toast("Purchase order saved", "success");
      e.target.reset();
      linesBox.innerHTML = "";
      addLine();
      load();
    } catch (err) {
      toast(err?.code === "permission-denied" ? "You do not have permission to save purchase orders." : err.message, "error");
    }
  });

  body.querySelector("#po-list").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-set]");
    if (!b) return;
    const next = b.dataset.set;
    if (next === "cancelled" && !(await confirmBox("Cancel this purchase order?", { title: "Cancel order", confirmText: "Cancel order", tone: "error" }))) return;
    try {
      await updateDoc(doc(db, "purchaseOrders", b.dataset.id), { status: next, [`${next}At`]: serverTimestamp(), [`${next}By`]: session.name || "" });
      toast(`Order ${STATUS[next].toLowerCase()}`, "success");
      load();
    } catch (err) {
      toast(err?.code === "permission-denied" ? "You do not have permission to change this order." : err.message, "error");
    }
  });
  load();
}
