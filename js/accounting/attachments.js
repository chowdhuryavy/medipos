// Attachments tab: a bill, invoice or receipt photo kept with a voucher. Files are stored in voucherFiles, one document each.
import { db, collection, getDoc, getDocs, query, where, limit, deleteDoc, doc } from "../firebase.js";
import { esc, money, toast, icon, canAct } from "../core.js";
import { setBusy } from "../core.js";
import { billInputHtml, readBillsFrom, uploadBills, openStoredBill } from "../bills.js";


function bytesOf(dataUrl) {
  const [head, b64] = String(dataUrl).split(",");
  const type = head.match(/^data:([^;,]+)/)?.[1] || "application/octet-stream";
  const bin = atob(b64 || "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, type };
}

export async function viewAttachments(body) {
  const canAdd = canAct("accounting", "edit");
  const canDelete = canAct("accounting", "delete");
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Attachments</h3></div>
      <p class="muted small">Attach the supplier bill, invoice or receipt to a voucher: a photo, PDF, Excel, Word or any other file. Files are kept in the shop's Google Drive and listed in the Bills tab of the report sheet.</p>
      <form id="at-find" class="filter-row">
        <input name="jv" placeholder="JV number, e.g. JV-000006" autocomplete="off" aria-label="JV number" />
        <button class="btn primary sm" type="submit">${icon("search")}<span>Find voucher</span></button>
      </form>
      <div id="at-out"></div>
    </section>`;

  const show = async (jvNo) => {
    const out = body.querySelector("#at-out");
    out.innerHTML = `<div class="skeleton"></div>`;
    const v = await getDocs(query(collection(db, "journal"), where("jvNo", "==", jvNo), limit(1)));
    if (v.empty) { out.innerHTML = `<p class="muted">No voucher ${esc(jvNo)}.</p>`; return; }
    const entry = v.docs[0].data();
    const files = await getDocs(query(collection(db, "voucherFiles"), where("jvNo", "==", jvNo)));
    const list = files.docs.map((d) => ({ id: d.id, ...d.data() }));
    out.innerHTML = `
      <div class="pc-summary ok"><div><strong>${esc(jvNo)} · ${esc(entry.memo || "")}</strong><small>${esc(entry.date)} · ${money(entry.debit)}</small></div></div>
      <ul class="sr-list">${list.map((f) => `<li><span><strong>${esc(f.name)}</strong> <span class="muted small">${esc(f.type)} · ${Math.round((f.size || 0) / 1024)} KB · ${esc(f.by || "")}</span></span>
          <span class="actions"><button class="btn ghost sm" data-open="${esc(f.id)}" type="button">Open</button>${f.fileId ? `<button class="btn ghost sm" data-print="${esc(f.fileId)}" type="button">Print</button>` : ""}${canDelete ? `<button class="btn ghost sm danger-text" data-del="${esc(f.id)}" type="button">Remove</button>` : ""}</span></li>`).join("") || `<li class="muted">No attachments yet.</li>`}</ul>
      ${canAdd ? `<form id="at-add" class="form-grid">${billInputHtml()}<div class="form-actions span-2"><button class="btn primary" type="submit">${icon("upload")}<span>Attach file</span></button></div></form>` : ""}`;
    out.dataset.jv = jvNo;
    out.querySelector("#at-add")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      try {
        const bills = await readBillsFrom(e.target);
        if (!bills.length) return toast("Choose a file first", "error");
        setBusy(btn, true);
        await uploadBills("voucher", jvNo, bills);
        toast("Attached", "success");
        show(jvNo);
      } catch (err) {
        toast(err.message, "error");
      } finally {
        setBusy(btn, false);
      }
    });
  };

  body.querySelector("#at-find").addEventListener("submit", (e) => {
    e.preventDefault();
    const jv = String(new FormData(e.target).get("jv") || "").trim().toUpperCase();
    const full = /^\d+$/.test(jv) ? `JV-${jv.padStart(6, "0")}` : jv;
    if (full) show(full);
  });
  body.querySelector("#at-out").addEventListener("click", async (e) => {
    const op = e.target.closest("[data-open]");
    const del = e.target.closest("[data-del]");
    const print = e.target.closest("[data-print]");
    if (print) return openStoredBill(print.dataset.print, { print: true });
    if (op) {
      const snap = await getDoc(doc(db, "voucherFiles", op.dataset.open));
      const f = snap.exists() ? snap.data() : null;
      if (!f) return;
      // Attachments saved before this change hold the file in the database; newer ones are stored in Drive.
      if (f.fileId) return openStoredBill(f.fileId);
      const { bytes, type } = bytesOf(f.data);
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    if (del) {
      await deleteDoc(doc(db, "voucherFiles", del.dataset.del));
      toast("Removed", "info");
      show(body.querySelector("#at-out").dataset.jv);
    }
  });

}
