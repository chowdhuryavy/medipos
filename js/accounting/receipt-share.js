// Send receipt tab: finds a sale by invoice number and opens WhatsApp with the receipt text ready to send.
// It uses the public wa.me link, so nothing is sent by the app itself: the staff member presses send in WhatsApp.
import { db, doc, getDoc, getDocs, collection, query, where, limit } from "../firebase.js";
import { esc, money, toast, icon, settings } from "../core.js";
import { shopNameFull } from "../branding.js";

const digits = (s) => String(s || "").replace(/\D/g, "");

export function receiptText(sale) {
  const items = (sale.items || []).map((i) => {
    const qty = Number(i.qty) || 1;
    const total = Number(i.total) || (Number(i.price) || 0) * qty;
    return `• ${i.name || "Item"} × ${qty} = ${money(total)}`;
  });
  const date = sale.date || "";
  return [
    shopNameFull(settings),
    `Invoice ${sale.invoiceNo} · ${date}`,
    ...items,
    `Total: ${money(sale.total)}`,
    sale.paymentLabel ? `Paid by ${sale.paymentLabel}` : "",
    "Thank you for your visit.",
  ].filter(Boolean).join("\n");
}

export async function viewReceiptShare(body) {
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Send receipt</h3></div>
      <p class="muted small">Enter the invoice number. The receipt text opens in WhatsApp for the customer's number. Enter the number with its country code, for example 9715XXXXXXXX.</p>
      <form id="rs-form" class="form-grid">
        <label>Invoice number<input name="inv" required placeholder="INV-000003" autocomplete="off" /></label>
        <label>WhatsApp number (with country code)<input name="phone" inputmode="tel" placeholder="Filled from the customer if known" autocomplete="off" /></label>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("search")}<span>Find sale</span></button></div>
      </form>
      <div id="rs-out"></div>
    </section>`;

  body.querySelector("#rs-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const inv = String(f.inv || "").trim().toUpperCase();
    const out = body.querySelector("#rs-out");
    out.innerHTML = `<div class="skeleton"></div>`;
    const snap = await getDocs(query(collection(db, "sales"), where("invoiceNo", "==", inv), limit(1)));
    if (snap.empty) { out.innerHTML = `<p class="muted">No sale with invoice ${esc(inv)}.</p>`; return; }
    const sale = { id: snap.docs[0].id, ...snap.docs[0].data() };
    let phone = digits(f.phone);
    if (!phone && sale.customerId) {
      const c = await getDoc(doc(db, "customers", sale.customerId)).catch(() => null);
      phone = digits(c?.exists() ? c.data().phone : "");
    }
    const text = receiptText(sale);
    out.innerHTML = `
      <pre class="receipt-preview">${esc(text)}</pre>
      <div class="form-actions">
        <button class="btn ghost" id="rs-copy" type="button">Copy text</button>
        <button class="btn primary" id="rs-wa" type="button" ${phone ? "" : "disabled"}>Open in WhatsApp</button>
      </div>
      ${phone ? "" : `<p class="muted small">No WhatsApp number on file. Type one above and find the sale again, or copy the text.</p>`}`;
    out.querySelector("#rs-copy").addEventListener("click", async () => {
      await navigator.clipboard.writeText(text).then(() => toast("Receipt copied", "success")).catch(() => toast("Copy is not allowed here", "error"));
    });
    out.querySelector("#rs-wa")?.addEventListener("click", () => {
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, "_blank", "noopener");
    });
  });
}
