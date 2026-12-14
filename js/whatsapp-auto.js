// Automatic WhatsApp documents. Called after a sale: sends the receipt when WhatsApp is active, the receipt is set to
// Automatic, and the customer has a phone number. Never blocks the sale: any failure is only logged.
import { db, doc, getDoc } from "./firebase.js";
import { post } from "./api.js";
import { whatsapp, settings } from "./core.js";
import { docSettings, normalizePhone } from "./whatsapp-docs.js";
import { renderReceiptPng } from "./receipt-image.js";

export async function autoSendReceipt(sale) {
  try {
    if (!whatsapp.enabled || !whatsapp.active || !sale?.customerId) return;
    const rules = docSettings(whatsapp.cfg, "receipt");
    if (!rules.auto || !rules.customers) return;
    const snap = await getDoc(doc(db, "customers", sale.customerId));
    const cust = snap.data();
    const phone = normalizePhone(cust?.phone, whatsapp.cfg.defaultCountryCode || "880");
    if (phone.length < 8) return;
    const total = Number(sale.total) || 0;
    const data = {
      ref: sale.invoiceNo || "",
      date: sale.date || "",
      items: (sale.items || []).map((i) => ({ name: i.name, qty: i.qty, total: Number(i.lineTotal) || 0 })),
      total,
      paidBy: sale.paymentLabel || "",
      // Template values, in order: shop name, invoice number, total.
      params: [settings.shopName || "", sale.invoiceNo || "", total.toFixed(2)],
    };
    if (whatsapp.cfg?.triggers?.receiptImage) {
      const dataUrl = renderReceiptPng(settings.shopName || "", { ref: data.ref, date: data.date, items: data.items, total, paidBy: data.paidBy });
      await post("/api/till", { action: "image", to: phone, dataUrl, caption: `Receipt ${sale.invoiceNo || ""}`.trim(), invoiceNo: sale.invoiceNo || "", kind: "auto", name: cust?.name || "" }, { secure: true });
      return;
    }
    await post("/api/till", { action: "send", to: phone, docKey: "receipt", data, recipient: "customers", kind: "auto", name: cust?.name || "" }, { secure: true });
  } catch (err) {
    console.warn("WhatsApp receipt not sent:", err.message);
  }
}

// Sends a document to the staff numbers (for example the daily summary) when its trigger is on.
export async function autoSendToStaff(trigger, docKey, data) {
  try {
    if (!whatsapp.enabled || !whatsapp.active || !whatsapp.cfg?.triggers?.[trigger]) return;
    const phones = String(whatsapp.cfg.staffPhones || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    for (const to of phones) {
      await post("/api/till", { action: "send", to, docKey, data, recipient: "staff", kind: "auto" }, { secure: true });
    }
  } catch (err) {
    console.warn("WhatsApp not sent:", err.message);
  }
}

// Sends a document to one customer or supplier when its trigger is on. phone is the saved number.
export async function autoSendToParty(trigger, { phone, docKey, recipient, data, name = "" }) {
  try {
    if (!whatsapp.enabled || !whatsapp.active || !whatsapp.cfg?.triggers?.[trigger]) return;
    const to = normalizePhone(phone, whatsapp.cfg.defaultCountryCode || "880");
    if (to.length < 8) return;
    await post("/api/till", { action: "send", to, docKey, data, recipient, kind: "auto", name }, { secure: true });
  } catch (err) {
    console.warn("WhatsApp not sent:", err.message);
  }
}
