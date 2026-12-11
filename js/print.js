import { esc, money, settings, session, openModal, icon } from "./core.js";
import { branding } from "./branding.js";
import { qrSvg } from "./qr.js";

// Printing renders into #print-root; the print stylesheet shows only that element.
const ROOT_ID = "print-root";

function printNow(mode, html, docTitle = "") {
  let root = document.getElementById(ROOT_ID);
  if (!root) {
    root = document.createElement("div");
    root.id = ROOT_ID;
    document.body.appendChild(root);
  }
  root.className = `print-root ${mode}`;
  root.innerHTML = html;
  const cleanup = () => {
    document.getElementById(ROOT_ID)?.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  // The browser suggests the document title as the file name when saving as PDF.
  const oldTitle = document.title;
  if (docTitle) document.title = docTitle;
  window.addEventListener("afterprint", () => { document.title = oldTitle; }, { once: true });
  setTimeout(() => window.print(), 60);
}

const logo = (cls = "print-logo") => (branding.logoUrl ? `<img class="${cls}" src="${esc(branding.logoUrl)}" alt="" />` : "");
const stamp = () => new Date().toLocaleString([], { hourCycle: "h23" });

/** Receipt: "thermal" (80mm roll printer) or "a4" (full tax invoice). */
export function printReceipt(sale, mode = "thermal") {
  if (mode === "a4") return printNow("a4", a4Frame("Tax invoice", `${sale.invoiceNo}`, invoiceBody(sale)), sale.invoiceNo);
  // 58mm rolls use the same layout at a narrower width.
  if (mode === "thermal58") return printNow("thermal narrow58", thermalBody(sale));
  printNow("thermal", thermalBody(sale));
}

// Shop details printed on every document. The name falls back to the app name, so it is never blank.
function shopInfo() {
  return {
    name: settings.shopName || branding.shopName || branding.appName || "Pharmacy",
    bn: String(settings.shopNameBn || "").trim(),
    address: settings.shopAddress || "",
    phone: settings.shopPhone || "",
    tax: settings.taxNumber || "",
  };
}

function thermalBody(sale) {
  const row = (k, v, cls = "") => `<div class="t-row ${cls}"><span>${k}</span><span>${v}</span></div>`;
  const items = sale.lines.map((l) => `
    <div class="t-item">
      <div class="t-name">${esc(l.name)}</div>
      <div class="t-row"><span>${l.qty} × ${money(l.price)}</span><span>${money(l.lineTotal)}</span></div>
    </div>`).join("");
  const s = shopInfo();
  return `
    <div class="thermal">
      <div class="t-center">
        ${branding.logoUrl ? `<img class="t-logo" src="${esc(branding.logoUrl)}" alt="" />` : ""}
        <div class="t-shop">${esc(s.name)}${s.bn ? `<div class="t-bn">${esc(s.bn)}</div>` : ""}</div>
        ${s.address ? `<div class="t-addr">${esc(s.address)}</div>` : ""}
        ${s.phone ? `<div class="t-addr">Tel: ${esc(s.phone)}</div>` : ""}
        ${s.tax ? `<div class="t-addr">Tax no. ${esc(s.tax)}</div>` : ""}
        <div class="t-title">SALES RECEIPT</div>
      </div>
      <div class="t-dash"></div>
      ${row("Invoice", esc(sale.invoiceNo), "t-b")}
      ${row("Date", esc(stamp()))}
      ${row("Cashier", esc(session.name || ""))}
      ${row("Customer", esc(sale.customerName || "Walk-in"))}
      <div class="t-dash"></div>
      ${items}
      <div class="t-dash"></div>
      ${row("Subtotal", money(sale.subtotal))}
      ${sale.discount ? row("Discount", "− " + money(sale.discount), "t-b") : ""}
      ${row("VAT", money(sale.vat))}
      <div class="t-dash"></div>
      ${row("TOTAL", money(sale.total), "t-big")}
      ${row("Paid by", esc(sale.paymentLabel), "t-b")}
      ${sale.tendered != null ? row("Cash", money(sale.tendered), "t-b") + row("Change", money(Math.max(0, sale.change)), "t-b") : ""}
      <div class="t-dash"></div>
      <div class="t-center t-foot">${esc(settings.receiptFooter || "Thank you for your visit")}</div>
      ${returnCode(sale, "t")}
    </div>`;
}

// The return code at the foot of a bill: scanning it on the Returns screen opens this sale with its items.
function returnCode(sale, kind) {
  if (!sale.invoiceNo) return "";
  return `
    <div class="${kind}-return">
      <div class="${kind}-qr">${qrSvg(sale.invoiceNo)}</div>
      <div class="${kind}-return-txt"><strong>To return medicine</strong><span>Show this code at the counter. Invoice ${esc(sale.invoiceNo)}</span></div>
    </div>`;
}

function invoiceBody(sale) {
  const rows = sale.lines.map((l, i) => `
    <tr><td>${i + 1}</td><td>${esc(l.name)}</td><td class="r">${l.qty}</td><td class="r">${money(l.price)}</td>
    <td class="r">${money(l.lineNet || 0)}</td><td class="r">${money(l.lineVat || 0)}</td><td class="r">${money(l.lineTotal)}</td></tr>`).join("");
  return `
    <div class="inv-bill">
      <div><small>Bill to</small><strong>${esc(sale.customerName || "Walk-in")}</strong></div>
      <div class="r"><small>Paid by</small><strong>${esc(sale.paymentLabel)}</strong></div>
    </div>
    <table class="p-table">
      <thead><tr><th>#</th><th>Item</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Net</th><th class="r">VAT</th><th class="r">Total</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="inv-totals">
      <div><span>Subtotal</span><span>${money(sale.subtotal)}</span></div>
      <div><span>Discount</span><span>− ${money(sale.discount || 0)}</span></div>
      <div><span>VAT</span><span>${money(sale.vat)}</span></div>
      <div class="grand"><span>Total</span><span>${money(sale.total)}</span></div>
      ${sale.tendered != null ? `<div><span>Cash received</span><span>${money(sale.tendered)}</span></div><div><span>Change</span><span>${money(Math.max(0, sale.change))}</span></div>` : ""}
    </div>
    ${returnCode(sale, "inv")}
    <p class="inv-sign">Received by ______________________</p>
    <p class="muted-print">${esc(settings.receiptFooter || "")}</p>`;
}

/** Thermal report (Sales reports page): the same roll paper, with the given body inside. */
export function printThermal(title, body, { narrow = false } = {}) {
  printNow(narrow ? "thermal narrow58" : "thermal", `<div class="thermal">${body}</div>`, title);
}

/** A4 report from a table (used by Reports). */
export function printReport({ title, from, to, summary = [], headers, rows, numeric = [] }) {
  const kpis = summary.length
    ? `<div class="p-kpis">${summary.map(([l, v]) => `<div class="p-kpi"><small>${esc(l)}</small><strong>${esc(v)}</strong></div>`).join("")}</div>` : "";
  const body = `${kpis}
    <table class="p-table">
      <thead><tr>${headers.map((h, i) => `<th class="${numeric.includes(i) ? "r" : ""}">${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((v, i) => `<td class="${numeric.includes(i) ? "r" : ""}">${numeric.includes(i) && typeof v === "number" ? money(v) : esc(v)}</td>`).join("")}</tr>`).join("")
        || `<tr><td colspan="${headers.length}">Nothing to show for this period.</td></tr>`}</tbody>
    </table>`;
  printNow("a4", a4Frame(title, from ? `${from} to ${to}` : "", body));
}

/** A4 print of already-rendered HTML (used by Statements). */
export function printHtml(title, html) {
  printNow("a4", a4Frame(title, "", html));
}

function a4Frame(title, period, body) {
  const s = shopInfo();
  return `
    <div class="a4">
      <div class="a4-head">
        <div class="a4-logo-cell">${branding.logoUrl ? `<img class="a4-logo" src="${esc(branding.logoUrl)}" alt="" />` : ""}</div>
        <div class="a4-shop">
          <strong class="a4-shop-name">${esc(s.name)}${s.bn ? `<br /><span class="a4-shop-bn">${esc(s.bn)}</span>` : ""}</strong>
          ${s.address ? `<small>${esc(s.address)}</small>` : ""}
          ${s.phone ? `<small>Tel: ${esc(s.phone)}</small>` : ""}
          ${s.tax ? `<small>Tax no. ${esc(s.tax)}</small>` : ""}
        </div>
        <div class="a4-title">
          <h1>${esc(title)}</h1>
          ${period ? `<small>${esc(period)}</small>` : ""}
          <small>Printed ${esc(stamp())}</small>
        </div>
      </div>
      ${body}
      <footer class="a4-foot"><span>${esc(s.name)}</span><span>Printed by ${esc(session.name || "")}</span></footer>
    </div>`;
}

/** Turns a saved sale (items as stored) into the shape the receipt printer uses. */
export function saleForPrint(sale) {
  return {
    ...sale,
    lines: (sale.items || []).map((i) => ({
      name: i.name, qty: i.qty, price: i.price, lineNet: i.lineNet, lineVat: i.lineVat, lineTotal: i.lineTotal, service: i.service || "",
    })),
  };
}

/** Paper choices. "ask" shows the chooser each time; the others print straight away after the preview. */
export const PAPER_OPTIONS = [
  ["ask", "Ask each time"],
  ["thermal", "Thermal receipt 80mm"],
  ["thermal58", "Thermal receipt 58mm"],
  ["a4", "A4 tax invoice"],
];
const PAPER_LABEL = Object.fromEntries(PAPER_OPTIONS);
const printClass = (mode) => (mode === "a4" ? "a4" : mode === "thermal58" ? "thermal narrow58" : "thermal");
const receiptHtml = (sale, mode) => (mode === "a4" ? a4Frame("Tax invoice", `${sale.invoiceNo}`, invoiceBody(sale)) : thermalBody(sale));

/** Shows the receipt as it will print on the chosen paper, with Print and Change paper. */
export function previewReceipt(sale, mode) {
  openModal(`Print preview · ${PAPER_LABEL[mode] || mode}`, `
    <div class="rc-preview">
      <div class="print-root ${printClass(mode)}">${receiptHtml(sale, mode)}</div>
    </div>
    <p class="muted small rc-hint">To save a PDF, choose "Save as PDF" as the destination in the print window.</p>
    <div class="form-actions">
      <button class="btn ghost" type="button" data-back>${icon("refresh")}<span>Change paper</span></button>
      <button class="btn primary" type="button" data-print>${icon("print")}<span>Print</span></button>
    </div>`, (body, close) => {
      body.querySelector("[data-print]").addEventListener("click", () => { close(); printReceipt(sale, mode); });
      body.querySelector("[data-back]").addEventListener("click", () => choosePrint(sale, { ignoreDefault: true }));
    }, { dialog: true });
}

/** Before printing: uses the paper set by the administrator, or asks which paper to use. Then shows the preview. */
// The receipt as it is shown on screen (for example inside a voucher), in the thermal layout.
export function receiptBlock(sale, mode = "thermal") {
  return `<div class="print-root ${printClass(mode)}">${receiptHtml(sale, mode)}</div>`;
}

export function choosePrint(sale, { ignoreDefault = false } = {}) {
  const def = settings.defaultReceiptPaper;
  if (!ignoreDefault && def && def !== "ask" && PAPER_LABEL[def]) return previewReceipt(sale, def);
  const options = [
    ["thermal", "Thermal receipt 80mm", "For the 80mm receipt printer"],
    ["thermal58", "Thermal receipt 58mm", "For the narrow 58mm printer"],
    ["a4", "A4 tax invoice", "Full page, for the office printer"],
  ];
  openModal("Print receipt", `
    <div class="print-choice">
      <p class="muted small">Choose the paper for invoice ${esc(sale.invoiceNo || "")}.</p>
      ${options.map(([mode, label, sub]) => `
        <button type="button" class="pc-opt" data-mode="${mode}">
          <span class="pc-ico">${icon("print")}</span>
          <span class="pc-txt"><strong>${label}</strong><small>${sub}</small></span>
        </button>`).join("")}
      <div class="form-actions"><button type="button" class="btn ghost" data-skip>Don't print</button></div>
    </div>`, (body, close) => {
      body.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => previewReceipt(sale, b.dataset.mode)));
      body.querySelector("[data-skip]").addEventListener("click", close);
    }, { dialog: true });
}
