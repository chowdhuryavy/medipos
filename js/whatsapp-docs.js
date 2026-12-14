// WhatsApp documents: which documents exist, who may receive each one, and the text of each message.
// Shared by the browser and the server, so it must not use any browser-only or Node-only API.

// to: who may receive it. auto: may be sent automatically (for example after a sale).
export const WA_DOCUMENTS = [
  { key: "receipt", label: "Sales receipt", hint: "After a sale to a customer with a phone number.", to: { customers: true, suppliers: false, staff: false }, auto: true },
  { key: "invoice", label: "Tax invoice", hint: "Invoice with items, VAT and total.", to: { customers: true, suppliers: false, staff: false }, auto: false },
  { key: "cheque", label: "Cheque notice", hint: "A cheque received or deposited: number, bank, amount and date.", to: { customers: true, suppliers: true, staff: true }, auto: false },
  { key: "lpo", label: "LPO (purchase order)", hint: "Purchase order sent to a supplier.", to: { customers: false, suppliers: true, staff: true }, auto: false },
  { key: "reminder", label: "Payment reminder", hint: "Overdue balance reminder for a customer.", to: { customers: true, suppliers: false, staff: false }, auto: false },
  { key: "return", label: "Return / credit note", hint: "Items returned and the refund given.", to: { customers: true, suppliers: false, staff: false }, auto: false },
  { key: "journal", label: "Journal voucher copy", hint: "A posted voucher for the accounts team.", to: { customers: false, suppliers: false, staff: true }, auto: false },
  { key: "stockAlert", label: "Low stock and expiry alert", hint: "Items to reorder or batches close to expiry.", to: { customers: false, suppliers: false, staff: true }, auto: true },
  { key: "voidAlert", label: "Sale voided alert", hint: "Sale voided: invoice, items, refund, reason, who did it and who approved it.", to: { customers: false, suppliers: false, staff: true }, auto: false },
  { key: "refill", label: "Refill reminder", hint: "Friendly reminder to a customer who has not bought for a while.", to: { customers: true, suppliers: false, staff: false }, auto: false },
  { key: "creditNotice", label: "Credit balance notice", hint: "Sent after a sale on account: the sale and the balance owed.", to: { customers: true, suppliers: false, staff: false }, auto: false },
  { key: "birthday", label: "Birthday greeting", hint: "Greeting to a customer on their birthday.", to: { customers: true, suppliers: false, staff: false }, auto: false },
  { key: "dailySummary", label: "Daily sales summary", hint: "Sales, cash and variance for the day, for the owner.", to: { customers: false, suppliers: false, staff: true }, auto: false },
];

export const waDocument = (key) => WA_DOCUMENTS.find((d) => d.key === key);

// The saved setting for one document, with the defaults for anything not yet saved.
export function docSettings(cfg, key) {
  const d = waDocument(key);
  const saved = cfg?.documents?.[key] || {};
  return {
    customers: saved.customers ?? d.to.customers,
    suppliers: saved.suppliers ?? d.to.suppliers,
    staff: saved.staff ?? d.to.staff,
    auto: d.auto && (saved.auto ?? false),
    template: String(saved.template || "").trim(),
  };
}

const money = (n, cur = "৳") => `${cur} ${(Number(n) || 0).toFixed(2)}`;

/** Builds the text of one document. data holds the figures; shop is the shop name. */
export function buildDocText(key, data = {}, shop = "Pharmacy") {
  const cur = data.currency || "৳";
  const m = (n) => money(n, cur);
  const lines = (data.items || []).map((i) => `• ${i.name} × ${i.qty} = ${m(i.total)}`);
  const head = `*${shop}*`;
  switch (key) {
    case "receipt":
      return [head, `Receipt ${data.ref || ""}`.trim(), data.date ? `Date: ${data.date}` : "", "", ...lines, "",
        `*Total: ${m(data.total)}*`, data.paidBy ? `Paid by: ${data.paidBy}` : "", "Thank you for shopping with us."].join("\n");
    case "invoice":
      return [head, `Tax invoice ${data.ref || ""}`.trim(), data.date ? `Date: ${data.date}` : "", "", ...lines, "",
        `Subtotal: ${m(data.subtotal)}`, `VAT: ${m(data.vat)}`, `*Total: ${m(data.total)}*`].join("\n");
    case "cheque":
      return [head, "Cheque notice", `Cheque no.: ${data.chequeNo || "—"}`, `Bank: ${data.bank || "—"}`, `Amount: ${m(data.amount)}`,
        `Cheque date: ${data.chequeDate || "—"}`, data.status ? `Status: ${data.status}` : ""].join("\n");
    case "lpo":
      return [head, `Local purchase order ${data.ref || ""}`.trim(), data.date ? `Date: ${data.date}` : "", "", ...lines, "",
        `*Total: ${m(data.total)}*`, "Please confirm availability and delivery date."].join("\n");
    case "reminder":
      return [`Dear ${data.name || "customer"},`, `Your balance of *${m(data.balance)}* is overdue${data.days ? ` (oldest ${data.days} days)` : ""}.`,
        "Please settle at your earliest convenience. Thank you."].join("\n");
    case "return":
      return [head, `Return ${data.ref || ""}`.trim(), data.date ? `Date: ${data.date}` : "", "", ...lines, "", `*Refund: ${m(data.total)}*`].join("\n");
    case "journal":
      return [head, `Journal voucher ${data.ref || ""}`.trim(), data.date ? `Date: ${data.date}` : "", data.memo ? `Narration: ${data.memo}` : "",
        ...(data.lines || []).map((l) => `• ${l.account} Dr ${Number(l.debit) || 0} Cr ${Number(l.credit) || 0}`), "", `Amount: ${m(data.total)}`].join("\n");
    case "stockAlert":
      return [head, "Stock alert", ...(data.lines || []).map((l) => `• ${l}`)].join("\n");
    case "voidAlert":
      return [head, `Sale voided ${data.ref || ""}`.trim(), data.date ? `Date: ${data.date}` : "", `Status: ${data.status || "voided"}`,
        `Customer: ${data.customer || "Walk-in"}`, "", ...lines, "", `*Refund: ${m(data.total)}*`,
        `Reason: ${data.reason || "-"}`, `Done by: ${data.staff || "-"}`, data.approver ? `Approved by: ${data.approver}` : "",
        data.jvNo ? `Voucher: ${data.jvNo}` : ""].filter((x) => x !== "").join("\n");
    case "refill":
      return [`Dear ${data.name || "customer"},`, `It has been a while since your last visit to *${shop}*.`,
        "Your medicines and refills are ready whenever you need them. Thank you."].join("\n");
    case "creditNotice":
      return [head, `Sale ${data.ref || ""} on account`.trim(), data.date ? `Date: ${data.date}` : "", "", ...lines, "",
        `Sale total: ${m(data.total)}`, `*Balance owed: ${m(data.balance)}*`, "Thank you."].join("\n");
    case "birthday":
      return [`Dear ${data.name || "customer"},`, `Wishing you a very happy birthday from *${shop}*.`,
        "Thank you for being our customer."].join("\n");
    case "dailySummary":
      return [head, `Summary for ${data.date || "today"}`, `Bills: ${data.bills ?? 0}`, `Sales: ${m(data.sales)}`, `Cash: ${m(data.cash)}`,
        `Till variance: ${m(data.variance)}`].join("\n");
    default:
      return data.text || "";
  }
}

/** Digits only, with the country code. A leading 0 is replaced by the default country code. */
export function normalizePhone(raw, countryCode = "880") {
  let d = String(raw || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0")) d = String(countryCode).replace(/\D/g, "") + d.slice(1);
  return d;
}
