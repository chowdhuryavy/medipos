// Supplier returns tab: send stock back to a supplier. The chosen batch and the product stock go down, and one balanced
// journal voucher is posted: the supplier debt is reduced (or cash is refunded) against inventory, at cost.
// VAT on the return is not adjusted here: confirm the VAT treatment with your accountant.
import { db, collection, doc, getDocs, query, where, limit, runTransaction, serverTimestamp } from "../firebase.js";
import { esc, money, toast, icon, canAct, session, todayISO, round2, ACCOUNTS, buildJournal } from "../core.js";
import { reserveJv, writeVoucher } from "../journal.js";

export async function viewSupplierReturns(body) {
  const canEdit = canAct("purchasing", "edit") || canAct("purchasing", "add") || canAct("accounting", "edit");
  const [supSnap, prodSnap] = await Promise.all([getDocs(collection(db, "suppliers")), getDocs(query(collection(db, "products"), limit(2000)))]);
  const suppliers = supSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const products = prodSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const productName = new Map(products.map((p) => [p.id, p.name]));
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Supplier returns</h3></div>
      <p class="muted small">Return stock to a supplier. Choose the batch the goods came from. The return is valued at the batch cost.</p>
      ${canEdit ? `<form id="sr-form" class="form-grid">
        <label>Supplier<select name="supplier" required><option value="">Choose a supplier</option>${suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${Number(s.balance) ? ` · owed ${money(s.balance)}` : ""}</option>`).join("")}</select></label>
        <label>Date<input name="date" type="date" required value="${todayISO()}" /></label>
        <label>Settled as<select name="settle"><option value="owed">Reduce what we owe this supplier</option><option value="cash">Refund received in cash</option></select></label>
        <label>Reason<input name="reason" autocomplete="off" placeholder="e.g. near expiry, damaged" /></label>
        <div class="span-2" id="sr-lines"></div>
        <div class="form-actions span-2"><button class="btn ghost" type="button" id="sr-addline">${icon("plus")}<span>Add line</span></button></div>
        <div class="span-2 muted small" id="sr-total"></div>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("check")}<span>Post return</span></button></div>
      </form>` : ""}
      <h4>Recent returns</h4>
      <div class="table-wrap" id="sr-list"><div class="skeleton"></div></div>
    </section>`;

  const prodOpts = `<option value="">Choose an item</option>${products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}`;
  const linesBox = body.querySelector("#sr-lines");
  const lineRow = () => `<div class="sr-line">
      <select name="product" aria-label="Item">${prodOpts}</select>
      <select name="batch" aria-label="Batch"><option value="">Choose a product first</option></select>
      <input name="qty" type="number" min="1" step="1" inputmode="numeric" placeholder="Pieces" aria-label="Pieces to return" />
      <button class="icon-btn sm" type="button" data-rm aria-label="Remove line">${icon("x")}</button></div>`;
  const batchCache = new Map();
  const loadBatches = async (productId, select) => {
    if (!productId) return;
    if (!batchCache.has(productId)) {
      const snap = await getDocs(query(collection(db, "batches"), where("productId", "==", productId), where("remaining", ">", 0), limit(200)));
      batchCache.set(productId, snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.expiry || "").localeCompare(String(b.expiry || ""))));
    }
    select.innerHTML = `<option value="">Choose a batch</option>${batchCache.get(productId).map((b) => `<option value="${esc(b.id)}">${esc(b.batchNo || b.id)} · exp ${esc(b.expiry || "—")} · ${Number(b.remaining) || 0} left · cost ${money(b.cost)}</option>`).join("")}`;
  };
  const recalc = () => {
    // Estimate only: the transaction values each line at its batch cost.
    const rows = [...linesBox.querySelectorAll(".sr-line")];
    body.querySelector("#sr-total").textContent = rows.length ? `${rows.length} line(s). Each line is valued at its batch cost when you post.` : "";
  };
  const addLine = () => { linesBox.insertAdjacentHTML("beforeend", lineRow()); recalc(); };
  if (canEdit) {
    addLine();
    body.querySelector("#sr-addline").addEventListener("click", addLine);
    linesBox.addEventListener("click", (e) => { if (e.target.closest("[data-rm]") && linesBox.querySelectorAll(".sr-line").length > 1) { e.target.closest(".sr-line").remove(); recalc(); } });
    linesBox.addEventListener("change", (e) => {
      if (e.target.matches('[name="product"]')) loadBatches(e.target.value, e.target.closest(".sr-line").querySelector('[name="batch"]'));
    });
  }

  body.querySelector("#sr-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const lines = [...linesBox.querySelectorAll(".sr-line")].map((r) => ({
      productId: r.querySelector('[name="product"]').value,
      batchId: r.querySelector('[name="batch"]').value,
      qty: Math.round(Number(r.querySelector('[name="qty"]').value) || 0),
    }));
    try {
      if (!f.supplier) throw new Error("Choose a supplier.");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(f.date || ""))) throw new Error("Choose the date of the return.");
      if (!lines.length || lines.some((l) => !l.productId || !l.batchId || l.qty <= 0)) throw new Error("Each line needs an item, a batch and pieces above zero.");
      const supplier = suppliers.find((s) => s.id === f.supplier);
      const srCounter = doc(db, "counters", "supplierReturns");
      const result = await runTransaction(db, async (tx) => {
        // All reads first, then writes (Firestore rule for transactions).
        const sup = await tx.get(doc(db, "suppliers", supplier.id));
        const owed = Number(sup.data()?.balance) || 0;
        const prodRefs = lines.map((l) => doc(db, "products", l.productId));
        const batchRefs = lines.map((l) => doc(db, "batches", l.batchId));
        const prods = await Promise.all(prodRefs.map((r) => tx.get(r)));
        const batches = await Promise.all(batchRefs.map((r) => tx.get(r)));
        const srSnap = await tx.get(srCounter);
        const priced = lines.map((l, i) => {
          const p = prods[i].data(), b = batches[i].data();
          if (!prods[i].exists() || !batches[i].exists()) throw new Error("A product or batch no longer exists.");
          if (b.productId !== l.productId) throw new Error("The batch does not belong to that item.");
          if (l.qty > (Number(b.remaining) || 0)) throw new Error(`${p.name}: only ${Number(b.remaining) || 0} pieces left in batch ${b.batchNo || l.batchId}.`);
          if (l.qty > (Number(p.stock) || 0)) throw new Error(`${p.name}: stock is ${Number(p.stock) || 0}.`);
          const value = round2(l.qty * (Number(b.cost) || 0));
          // The VAT claimed on this stock when it was bought is reversed too (at the product's VAT rate).
          const vat = round2(value * (Number(p.vatRate) || 0) / 100);
          return { ...l, name: p.name, cost: Number(b.cost) || 0, batchNo: b.batchNo || l.batchId, value, vat, gross: round2(value + vat), pRef: prodRefs[i], bRef: batchRefs[i], p, b };
        });
        const total = round2(priced.reduce((s, x) => s + x.gross, 0));
        const vatTotal = round2(priced.reduce((s, x) => s + x.vat, 0));
        const netTotal = round2(total - vatTotal);
        if (f.settle === "owed" && total > owed + 0.005) throw new Error(`The return (${money(total)}) is more than the ${money(owed)} owed to this supplier. Choose a cash refund for the rest.`);
        const seq = ((srSnap.exists() && srSnap.data().sr) || 0) + 1;
        const srNo = `SR-${String(seq).padStart(6, "0")}`;
        const jvNo = await reserveJv(tx);
        tx.set(srCounter, { sr: seq }, { merge: true });
        for (const x of priced) {
          tx.update(x.pRef, { stock: (Number(x.p.stock) || 0) - x.qty, updatedAt: serverTimestamp() });
          tx.update(x.bRef, { remaining: (Number(x.b.remaining) || 0) - x.qty });
        }
        if (f.settle === "owed") tx.update(doc(db, "suppliers", supplier.id), { balance: round2(Math.max(0, owed - total)) });
        writeVoucher(tx, doc(collection(db, "journal")), buildJournal({
          date: f.date,
          memo: `Supplier return ${srNo} to ${supplier.name}${f.reason ? ` (${f.reason})` : ""}`,
          ref: srNo,
          lines: [
            { account: f.settle === "owed" ? ACCOUNTS.AP : ACCOUNTS.CASH, debit: total },
            { account: ACCOUNTS.INVENTORY, credit: netTotal },
            ...(vatTotal > 0 ? [{ account: ACCOUNTS.VAT_INPUT, credit: vatTotal }] : []),
          ],
        }), jvNo, "return");
        tx.set(doc(collection(db, "supplierReturns")), {
          srNo, supplierId: supplier.id, supplierName: supplier.name, date: f.date, settle: f.settle, reason: f.reason || "",
          items: priced.map((x) => ({ productId: x.productId, name: x.name, batchNo: x.batchNo, pieces: x.qty, cost: x.cost, value: x.value })),
          total, netTotal, vatTotal, jvNo, by: session.name || "", byUid: session.uid || "", createdAt: serverTimestamp(),
        });
        return { srNo, total, jvNo };
      });
      toast(`${result.srNo} posted · ${money(result.total)} · ${result.jvNo}`, "success");
      e.target.reset();
      linesBox.innerHTML = ""; addLine();
      batchCache.clear();
      load();
    } catch (err) {
      toast(err?.code === "permission-denied" ? "You do not have permission to post supplier returns." : err.message, "error");
    }
  });

  const load = async () => {
    const snap = await getDocs(query(collection(db, "supplierReturns"), limit(100))).catch(() => null);
    if (!snap) { body.querySelector("#sr-list").innerHTML = `<p class="muted">Returns could not be loaded. Publish the latest firestore.rules.</p>`; return; }
    const rows = snap.docs.map((d) => d.data()).sort((a, b) => String(b.srNo).localeCompare(String(a.srNo)));
    body.querySelector("#sr-list").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>Return</th><th>Date</th><th>Supplier</th><th>Items</th><th class="r">Value</th><th>Settled as</th></tr></thead>
        <tbody>${rows.map((r) => `<tr>
            <td data-label="Return"><strong>${esc(r.srNo)}</strong><div class="muted small">${esc(r.jvNo || "")}</div></td>
            <td data-label="Date">${esc(r.date)}</td><td data-label="Supplier">${esc(r.supplierName)}</td>
            <td data-label="Items">${(r.items || []).map((i) => `${esc(i.name)} × ${i.pieces}`).join("<br>")}</td>
            <td data-label="Value" class="r">${money(r.total)}</td>
            <td data-label="Settled as">${r.settle === "cash" ? "Cash refund" : "Reduced debt"}</td></tr>`).join("") || `<tr><td colspan="6" class="muted center">No supplier returns yet.</td></tr>`}
        </tbody>
      </table>`;
  };

  load();
}
