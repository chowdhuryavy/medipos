// Night close, in three tabs: End of day report (view, preview, print), End of day process (close and reopen days,
// with a review first), and Reopen log (every reopening, with its reason).
import { db, collection, doc, getDoc, getDocs, query, where, orderBy, limit } from "../firebase.js";
import { onAction, esc, money, icon, toast, confirmBox, alertBox, openModal, todayISO, calendarToday, settings, session, dmy, shopZoneNow, setDayRecords } from "../core.js";
import { post } from "../api.js";
import { dateIn, minutesIn, shiftISO } from "../timezones.js";
import { nightRunDue } from "../business-date.js";
import { branding, shopNameFull } from "../branding.js";
import { holdEodPrompt } from "../day-watch.js";

/** A day as DD/MM/YYYY, for display only. Stored and linked values stay as YYYY-MM-DD. */
const slashDate = (iso) => { const [y, m, d] = String(iso || "").split("-"); return y ? `${d}/${m}/${y}` : ""; };


const TABS = [["report", "End of day report", "reports"], ["process", "End of day process", "check"], ["months", "Closed months", "calendar"], ["log", "Reopen log", "history"]];
const KINDS = [
  ["full", "Full end of day report"], ["sales", "Sales summary"], ["items", "Item sales and profit"], ["payments", "Payments"],
  ["discounts", "Discounts"], ["customers", "Customers"], ["returns", "Returns and voids"], ["shifts", "Cash shifts"],
  ["tax", "Tax (VAT)"], ["services", "Services and transfers"],
];
const kindLabel = (k) => KINDS.find((x) => x[0] === k)?.[1] || "Report";

const shiftDay = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString("en-CA");
};
const statusOf = (rec) => (rec?.status === "closed" ? "Closed" : rec?.status === "reopened" ? "Reopened" : "Open");
const num = (v) => Number(v) || 0;
const methodLabel = (k) => settings.paymentMethods?.find((m) => m.key === k)?.label || k || "Other";
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// State for this screen.
let today = "";
let closes = new Map();
let active = "report";
let reportDate = "";
let reportKind = "full";
let current = null;

export async function render(el) {
  today = todayISO();
  reportDate = today;
  el.innerHTML = `
    <div class="tabs" role="tablist">${TABS.map(([k, l, i], n) => `<button class="tab${n === 0 ? " active" : ""}" role="tab" data-nctab="${k}">${icon(i)}<span>${l}</span></button>`).join("")}</div>
    <p class="muted small" id="nc-biz">${bizLine()}</p>
    <p class="adm-warn" id="nc-nightwarn" role="status" hidden></p>
    <div id="nc-view"><p class="muted">Loading…</p></div>`;
  el.querySelectorAll("[data-nctab]").forEach((b) => b.addEventListener("click", () => showTab(el, b.dataset.nctab)));
  const loaded = await loadCloses(el);
  // The page may have been left while the records loaded.
  if (!loaded || !el.querySelector("#nc-view")) return;
  setToday(el);
  nightRunWarning().then((msg) => {
    const p = el.querySelector("#nc-nightwarn");
    if (p && msg) { p.textContent = msg; p.hidden = false; }
  });
  // Coming back from a fix: open the review for that day, and clear the address so a reload does not open it again.
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  if (params.get("review") === "1" && params.get("date")) {
    history.replaceState(null, "", "#/nightclose");
    showTab(el, "process", { quiet: true });
    openReview(el, params.get("date"));
    return;
  }
  showTab(el, "report");
}

async function loadCloses(el) {
  try {
    const snap = await getDocs(query(collection(db, "nightCloses"), orderBy("date", "desc"), limit(400)));
    closes = new Map(snap.docs.map((d) => [d.id, d.data()]));
    // The same records feed the header and the business date, so they cannot show different days.
    setDayRecords(new Map([...closes].map(([id, d]) => [id, d.status])));
    return true;
  } catch (err) {
    const view = el.querySelector("#nc-view");
    if (view) view.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    return false;
  }
}

/** Reloads the day records and redraws the tab that is open. The business date is worked out again, so a closed day moves on. */
async function refresh(el) {
  await loadCloses(el);
  // The page may have been left while the records loaded: then there is nothing to draw.
  if (!el.querySelector("#nc-view")) return;
  setToday(el);
  showTab(el, active);
}

const bizLine = () => `Business date ${dmy(today)}${settings.nightRunEnabled ? ` · automatic night run at ${esc(settings.nightRunTime)}` : " · automatic night run is off"}`;
// The business date comes from the same records as the header. It is set again after every load, never kept from the first draw.
function setToday(el) {
  today = todayISO();
  reportDate = today;
  const line = el.querySelector("#nc-biz");
  if (line) line.innerHTML = bizLine();
}

/**
 * A warning when the automatic night run should have closed the business date by now (run time plus an hour) but has not:
 * the run is blocked (for example an open cash shift), or the scheduled call did not happen. Nothing is shown when the
 * night run is off, when the business date is already today or ahead, or when the run has recorded today.
 */
async function nightRunWarning() {
  if (!settings.nightRunEnabled) return "";
  const [h, m] = String(settings.nightRunTime || "").split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return "";
  const zone = shopZoneNow(settings);
  const now = new Date();
  const calendarDate = dateIn(now, zone);
  const runMinutes = h * 60 + m;
  if (minutesIn(now, zone) < runMinutes + 60) return "";
  // The same rule the automatic run uses, so the warning appears only for a day the run should already have closed.
  if (!nightRunDue({ business: today, calendar: calendarDate, runMinutes, runMomentMs: now.getTime() - (minutesIn(now, zone) - runMinutes) * 60000 })) return "";
  const snap = await getDoc(doc(db, "settings", "general")).catch(() => null);
  if (!snap) return "";
  if (snap.data()?.nightRunLastFor === calendarDate) return "";
  return `The automatic night run has not closed ${dmy(today)} yet. Check for an open cash shift, then run the end of day process below.`;
}

function showTab(el, tab, { quiet = false } = {}) {
  active = tab;
  el.querySelectorAll("[data-nctab]").forEach((b) => b.classList.toggle("active", b.dataset.nctab === tab));
  const view = el.querySelector("#nc-view");
  if (!view) return; // The page was left before this tab could be drawn.
  if (tab === "report") return reportView(el, view);
  if (tab === "process") {
    processView(el, view);
    if (!quiet) dayPopup(el);
    return;
  }
  if (tab === "months") return monthsView(el, view);
  return logView(view);
}

/* ───────── End of day report ───────── */

function reportView(el, view) {
  view.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("reports")}<span>End of day report</span></h3></header>
      <div class="nc-split">
        <nav class="nc-list" aria-label="Reports">
          ${KINDS.map(([v, l]) => `<button type="button" class="nc-pick ${v === reportKind ? "active" : ""}" data-kind="${v}">${esc(l)}</button>`).join("")}
        </nav>
        <div class="nc-main">
          <div class="nc-filter">
            <label>Report date<input type="date" id="nc-date" value="${reportDate}" max="${today}" /></label>
            <div class="nc-actions">
              <button class="btn ghost sm" type="button" id="nc-preview">${icon("reports")}<span>Preview</span></button>
              <button class="btn primary sm" type="button" id="nc-print">${icon("print")}<span>Print</span></button>
              <button class="btn ghost sm" type="button" id="nc-refresh">${icon("refresh")}<span>Refresh</span></button>
            </div>
          </div>
          <div id="nc-report" class="nc-print-area"><p class="muted">Loading the report…</p></div>
        </div>
      </div>
    </section>`;
  view.querySelector("#nc-date").addEventListener("change", (e) => {
    const v = e.target.value;
    reportDate = !v || v > today ? today : v;
    e.target.value = reportDate;
    loadReport(el, reportDate);
  });
  view.querySelectorAll("[data-kind]").forEach((b) => b.addEventListener("click", () => {
    reportKind = b.dataset.kind;
    view.querySelectorAll("[data-kind]").forEach((x) => x.classList.toggle("active", x === b));
    drawReport(el);
  }));
  view.querySelector("#nc-preview").addEventListener("click", () => openPreview());
  view.querySelector("#nc-print").addEventListener("click", () => window.print());
  view.querySelector("#nc-refresh").addEventListener("click", () => loadReport(el, reportDate));
  loadReport(el, reportDate);
}

/** Loads one day's records into the report. */
async function loadReport(el, date) {
  const box = el.querySelector("#nc-report");
  if (!box) return;
  box.innerHTML = `<p class="muted">Loading the report for ${slashDate(date)}…</p>`;
  try {
    const [rec, sales, returns, shifts] = await Promise.all([
      getDoc(doc(db, "nightCloses", date)).then((d) => (d.exists() ? d.data() : null)),
      getDocs(query(collection(db, "sales"), where("date", "==", date))),
      getDocs(query(collection(db, "returns"), where("date", "==", date))),
      getDocs(query(collection(db, "shifts"), where("date", "==", date))),
    ]);
    if (el.querySelector("#nc-date")?.value !== date) return;
    current = { date, rec, sales: sales.docs.map((d) => d.data()), returns: returns.docs.map((d) => d.data()), shifts: shifts.docs.map((d) => d.data()) };
    drawReport(el);
  } catch (err) {
    box.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
}

function drawReport(el) {
  const box = el.querySelector("#nc-report");
  if (box && current) box.innerHTML = reportHtml(reportKind, current);
}

/** Opens the chosen report as its own page in a new tab, ready to print. */
function openPreview() {
  if (!current) return;
  // Opened straight from the click, so the browser does not block it as a pop-up.
  const w = window.open("", "_blank");
  if (!w) { toast("Allow pop-ups for this site to open the report in a new tab.", "error"); return; }
  const title = `${kindLabel(reportKind)} · ${current.date}`;
  w.document.open();
  w.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${esc(title)}</title>
    <link rel="stylesheet" href="/css/styles.css" />
    <style>
      body { background: #e2e8f0; margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
      .bar { position: sticky; top: 0; z-index: 2; display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 20px; background: #0f172a; color: #e2e8f0; font-size: 14px; }
      .bar button { padding: 8px 16px; border: 0; border-radius: 8px; background: #14b8a6; color: #042f2e; font: inherit; font-weight: 700; cursor: pointer; }
      .page { max-width: 210mm; margin: 24px auto; background: #fff; padding: 14mm 16mm; box-shadow: 0 4px 18px rgba(15,23,42,.18); }
      @page { size: A4; margin: 14mm; }
      @media print { body { background: #fff; } .page { box-shadow: none; margin: 0; padding: 0; max-width: none; } .bar { display: none; } }
    </style></head><body>
      <div class="bar"><span>${esc(title)}</span><button type="button" id="np-print">Print or save as PDF</button></div>
      <div class="page">${reportHtml(reportKind, current)}</div>
    </body></html>`);
  w.document.close();
  w.document.getElementById("np-print")?.addEventListener("click", () => w.print());
}

function reportHtml(kind, d) {
  const { date, rec, sales, returns, shifts } = d;
  const S = (arr, f) => arr.reduce((t, x) => t + num(f(x)), 0);
  const m0 = (v) => money(v || 0);
  const voidsList = returns.filter((r) => r.type === "void");
  const refundsList = returns.filter((r) => r.type !== "void");
  const gross = S(sales, (x) => x.subtotal);
  const discount = S(sales, (x) => x.discount);
  const net = S(sales, (x) => x.net);
  const vat = S(sales, (x) => x.vat);
  const total = S(sales, (x) => x.total);
  const cogs = S(sales, (x) => x.cogs);
  const refunds = S(refundsList, (r) => r.total);
  const voids = S(voidsList, (r) => r.total);
  const profit = net - cogs;
  const margin = net ? Math.round((profit / net) * 1000) / 10 : 0;
  const expected = S(shifts, (x) => x.expectedCash);
  const counted = S(shifts, (x) => x.countedCash);
  const diff = S(shifts, (x) => x.difference);
  const status = rec?.status === "closed" ? "Closed" : rec?.status === "reopened" ? "Reopened" : "Open";
  const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : "—");
  const NUMERIC = /^(Count|Qty|Total|Amount|Net|Gross|VAT|Cost|Profit|Margin|Expected|Counted|Difference|Discount|Change|Fees|Given|Share|Opening|Cash in|Cash out|Taxable|Revenue|On credit)/;
  const table = (head, rows, foot = "") => rows.length
    ? `<div class="table-wrap"><table class="table rp-table"><thead><tr>${head.map((h) => `<th${NUMERIC.test(h) ? ' class="r"' : ""}>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody>${foot}</table></div>`
    : `<p class="muted small">Nothing recorded for this day.</p>`;
  const td = (v, right = false) => `<td${right ? ' class="r"' : ""}>${v}</td>`;
  const cards = (pairs) => `<div class="nc-cards">${pairs.map(([l, v]) => `<div><span class="muted small">${esc(l)}</span><strong>${v}</strong></div>`).join("")}</div>`;
  const section = (title, body) => `<section class="rp-sec"><h5>${esc(title)}</h5>${body}</section>`;
  const hourOf = (x) => {
    const t = x.createdAt?.toDate ? x.createdAt.toDate() : null;
    if (!t) return null;
    return Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: shopZoneNow() }).format(t));
  };
  const groupBy = (arr, keyOf) => {
    const map = new Map();
    for (const x of arr) {
      const k = keyOf(x);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(x);
    }
    return map;
  };
  const goodsLines = sales.flatMap((x) => (x.items || []).filter((i) => i.kind !== "service"));
  const serviceLines = sales.flatMap((x) => (x.items || []).filter((i) => i.kind === "service"));

  const salesT = () => table(["Invoice", "Customer", "Payment", "Total", "Cashier"], sales.map((x) =>
    `<tr>${td(esc(x.invoiceNo || ""))}${td(esc(x.customerName || "Walk-in"))}${td(esc(methodLabel(x.payment)))}${td(m0(x.total), true)}${td(esc(x.cashier || ""))}</tr>`));
  const cashierT = () => table(["Cashier", "Count", "Total"], [...groupBy(sales, (x) => x.cashier || "—").entries()].map(([k, list]) =>
    `<tr>${td(esc(k))}${td(list.length, true)}${td(m0(S(list, (x) => x.total)), true)}</tr>`));
  const hourlyT = () => {
    const byHour = groupBy(sales.filter((x) => hourOf(x) !== null), (x) => hourOf(x));
    const rows = [...byHour.entries()].sort((a, b) => a[0] - b[0]).map(([h, list]) =>
      `<tr>${td(`${String(h).padStart(2, "0")}:00 – ${String(h).padStart(2, "0")}:59`)}${td(list.length, true)}${td(m0(S(list, (x) => x.total)), true)}</tr>`);
    return table(["Hour", "Count", "Total"], rows);
  };
  const itemRows = () => [...groupBy(goodsLines, (i) => i.name || "—").entries()].map(([name, list]) => {
    const qty = S(list, (i) => i.qty);
    const revenue = S(list, (i) => i.lineTotal);
    const cost = S(list, (i) => i.cogs);
    return { name, qty, revenue, cost, profit: revenue - cost };
  });
  const itemsT = () => table(["Item", "Qty", "Revenue", "Cost", "Profit", "Margin"],
    itemRows().sort((a, b) => b.revenue - a.revenue).map((r) =>
      `<tr>${td(esc(r.name))}${td(r.qty, true)}${td(m0(r.revenue), true)}${td(m0(r.cost), true)}${td(m0(r.profit), true)}${td(pct(r.profit, r.revenue), true)}</tr>`));
  const topItemsT = () => table(["Item", "Qty", "Revenue"],
    itemRows().sort((a, b) => b.qty - a.qty).slice(0, 10).map((r) => `<tr>${td(esc(r.name))}${td(r.qty, true)}${td(m0(r.revenue), true)}</tr>`));

  const paymentMap = () => {
    const map = new Map();
    for (const x of sales) for (const pay of x.payments || []) {
      const k = pay.label || methodLabel(pay.key);
      const cur = map.get(k) || { amount: 0, count: 0 };
      cur.amount += num(pay.amount);
      cur.count += 1;
      map.set(k, cur);
    }
    return map;
  };
  const paymentsT = () => {
    const map = paymentMap();
    const all = [...map.values()].reduce((t, v) => t + v.amount, 0);
    const change = S(sales, (x) => (num(x.change) > 0 ? x.change : 0));
    const foot = change ? `<tfoot><tr><th>Change given</th><th></th><th class="r">${m0(change)}</th><th></th></tr></tfoot>` : "";
    return table(["Method", "Count", "Amount", "Share"],
      [...map.entries()].map(([k, v]) => `<tr>${td(esc(k))}${td(v.count, true)}${td(m0(v.amount), true)}${td(pct(v.amount, all), true)}</tr>`), foot);
  };

  const discountsT = () => table(["Invoice", "Customer", "Reason", "Discount", "Cashier"],
    sales.filter((x) => num(x.discount) > 0).map((x) => {
      const reason = x.billDiscount?.name || (x.discountPct ? `${x.discountPct}%` : "Item discount");
      return `<tr>${td(esc(x.invoiceNo || ""))}${td(esc(x.customerName || "Walk-in"))}${td(esc(reason))}${td(m0(x.discount), true)}${td(esc(x.cashier || ""))}</tr>`;
    }));

  const customersT = () => table(["Customer", "Count", "Total", "On credit"],
    [...groupBy(sales, (x) => x.customerName || "Walk-in").entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, list]) =>
      `<tr>${td(esc(k))}${td(list.length, true)}${td(m0(S(list, (x) => x.total)), true)}${td(m0(S(list.filter((x) => x.payment === "credit"), (x) => x.total)), true)}</tr>`));

  const returnsT = () => {
    const byReason = [...groupBy(returns, (r) => r.reason || "No reason").entries()].map(([k, list]) =>
      `<tr>${td(esc(k))}${td(list.length, true)}${td(m0(S(list, (r) => r.total)), true)}</tr>`);
    const all = returns.map((r) => `<tr>${td(r.type === "void" ? "Void" : "Return")}${td(esc(r.invoiceNo || ""))}${td(esc(r.reason || ""))}${td(m0(r.total), true)}${td(esc(r.staffName || ""))}</tr>`);
    return section("By reason", table(["Reason", "Count", "Total"], byReason)) + section("All entries", table(["Type", "Invoice", "Reason", "Total", "By"], all));
  };

  const shiftsT = () => table(["Opened by", "Opening", "Cash in", "Cash out", "Expected", "Counted", "Difference", "Status"], shifts.map((x) =>
    `<tr>${td(esc(x.openedBy || ""))}${td(m0(x.openingCash), true)}${td(m0(x.cashIn), true)}${td(m0(x.cashRefunds), true)}${td(m0(x.expectedCash), true)}${td(m0(x.countedCash), true)}${td(m0(x.difference), true)}${td(x.status === "closed" ? "Closed" : "Open")}</tr>`));

  const taxT = () => table(["VAT rate", "Taxable", "VAT", "Total"], [...groupBy(goodsLines, (i) => `${i.vatRate ?? 0}%`).entries()].map(([rate, list]) =>
    `<tr>${td(rate)}${td(m0(S(list, (i) => i.lineNet)), true)}${td(m0(S(list, (i) => i.lineVat)), true)}${td(m0(S(list, (i) => i.lineTotal)), true)}</tr>`));

  const servicesT = () => {
    const rows = [...groupBy(serviceLines, (i) => i.serviceType || i.name || "Service").entries()].map(([k, list]) =>
      `<tr>${td(esc(k))}${td(list.length, true)}${td(m0(S(list, (i) => i.lineTotal)), true)}</tr>`);
    const transfers = table(["Direction", "Amount"], [
      `<tr>${td("Transfers in")}${td(m0(S(sales, (x) => x.transfersIn)), true)}</tr>`,
      `<tr>${td("Transfers out")}${td(m0(S(sales, (x) => x.transfersOut)), true)}</tr>`,
    ]);
    return table(["Service", "Count", "Fees"], rows) + section("Transfers", transfers);
  };

  const kpis = cards([
    ["Sales", sales.length], ["Gross", m0(gross)], ["Discounts", m0(discount)], ["Net sales", m0(net)],
    ["VAT", m0(vat)], ["Total collected", m0(total)], ["Returns", m0(refunds)], ["Voids", m0(voids)],
    ["Net after returns", m0(net - refunds - voids)], ["Cost of goods", m0(cogs)], ["Gross profit", m0(profit)], ["Margin", `${margin}%`],
  ]);
  const cashKpis = cards([["Cash expected", m0(expected)], ["Cash counted", m0(counted)], ["Difference", m0(diff)]]);
  const nothing = !sales.length && !returns.length && !shifts.length;

  const body = {
    full: [section("Summary", kpis), section("Payments", paymentsT()), section("Cash shifts", cashKpis + shiftsT()), section("Sales", salesT()), section("Returns and voids", returnsT())],
    sales: [section("Summary", kpis), section("By cashier", cashierT()), section("By hour", hourlyT()), section("Sales", salesT())],
    items: [section("Item sales and profit", itemsT()), section("Top items", topItemsT())],
    payments: [section("By payment method", paymentsT())],
    discounts: [section("Discounts given", discountsT())],
    customers: [section("By customer", customersT())],
    returns: [section("Returns and voids", returnsT())],
    shifts: [section("Cash reconciliation", cashKpis), section("Shifts", shiftsT())],
    tax: [section("VAT by rate", taxT()), section("Totals", cards([["Net sales", m0(net)], ["VAT", m0(vat)], ["Total", m0(total)]]))],
    services: [section("Services", servicesT())],
  }[kind] || [];

  const color = /^#[0-9a-f]{6}$/i.test(branding.brandColor || "") ? branding.brandColor : "#0f766e";
  const contact = [settings.shopAddress, settings.shopPhone ? `Tel ${settings.shopPhone}` : "", settings.taxNumber ? `Tax no. ${settings.taxNumber}` : ""].filter(Boolean);
  const head = `<div class="nc-report-root" style="--rp:${esc(color)}">
    <header class="rp-head">
      <div class="rp-brand">
        ${branding.logoUrl ? `<img class="rp-logo" src="${esc(branding.logoUrl)}" alt="" />` : ""}
        <div>
          <div class="rp-shop">${esc(shopNameFull(settings))}</div>
          ${settings.shopNameBn ? `<div class="rp-bn">${esc(settings.shopNameBn)}</div>` : ""}
          ${contact.length ? `<div class="rp-contact">${contact.map(esc).join(" · ")}</div>` : ""}
        </div>
      </div>
      <div class="rp-title">
        <div class="rp-kind">${esc(kindLabel(kind))}</div>
        <div class="rp-date">Business date <strong>${esc(dmy(date))}</strong></div>
      </div>
    </header>
    <div class="rp-meta">
      <div><span>Status</span><strong>${status}</strong></div>
      <div><span>Closed by</span><strong>${esc(rec?.by || "—")}</strong></div>
      <div><span>Printed</span><strong>${esc(new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }))}${session?.name ? ` by ${esc(session.name)}` : ""}</strong></div>
    </div>`;
  const foot = `<footer class="rp-foot"><div>Prepared by${session?.name ? `: ${esc(session.name)}` : ""}</div><div>Checked and approved by</div></footer>
    <p class="rp-note">${esc(shopNameFull(settings))} · ${esc(kindLabel(kind))} · Business date ${esc(dmy(date))} · Generated by MediPOS</p>`;
  const notice = `<p class="rp-empty">No sales, returns or cash shifts were recorded on ${esc(dmy(date))}.</p>`;
  return `<div class="nc-report rp">${head}${nothing ? notice : body.join("")}${foot}</div></div>`;
}

/* ───────── End of day process ───────── */

function processView(el, view) {
  // Only the current business date is processed here. Earlier days are in the report (date picker) and the Reopen log.
  const days = [today];
  view.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("check")}<span>End of day process</span></h3></header>
      <p class="muted small eod-note">Only the current business date is listed. Closing runs the checks, records any warnings with the day, and saves it. Earlier days are in the End of day report (choose the date) and the Reopen log.</p>
      ${today > calendarToday() ? `<p class="adm-warn" role="status">The business date ${dmy(today)} is ahead of today's date ${dmy(calendarToday())}, because the day before it is already closed. You can run the end of day for ${dmy(today)} now. Check the figures first.</p>` : ""}
      <ul class="eod-list">
        ${days.map((d) => {
          const rec = closes.get(d);
          const st = statusOf(rec);
          const s = rec?.summary || {};
          const last = rec?.history?.at(-1);
          const lastText = last ? `${last.action === "closed" ? "Closed" : "Reopened"} by ${esc(last.by || "")}${last.reason ? ` · ${esc(last.reason)}` : ""}` : "";
          // The listed day is the business date, which can differ from the calendar date.
          const isToday = d === today;
          const action = st === "Closed"
            ? `<button class="btn ghost sm" type="button" data-reopen="${d}" data-needs="nightclose:reopenDay">${icon("arrowLeft")}<span>Reopen day</span></button>`
            : `<button class="btn primary sm" type="button" data-close="${d}" data-needs="nightclose:closeDay">${icon("check")}<span>End of day process</span></button>`;
          return `<li class="eod-row${isToday ? " is-today" : ""}">
            <div class="eod-day">
              <strong>${slashDate(d)}</strong>
              <span class="eod-meta"><span class="pill ${st === "Closed" ? "ok" : ""}">${st}</span>${isToday ? `<span class="muted small">Business date</span>` : ""}</span>
            </div>
            <div class="eod-figs">${rec
              ? `<span><small>Sales</small>${num(s.sales)}</span><span><small>Net</small>${money(s.net || 0)}</span>`
              : `<span class="muted small">Figures appear once the day is closed.</span>`}</div>
            <div class="eod-actions">
              ${action}
            </div>
            ${lastText ? `<p class="eod-last muted small">${lastText}</p>` : ""}
          </li>`;
        }).join("")}
      </ul>
    </section>`;
  view.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => openReview(el, b.dataset.close)));
  view.querySelectorAll("[data-reopen]").forEach((b) => b.addEventListener("click", () => reopenDay(el, b.dataset.reopen)));
}

/** Shown each time the End of day process tab is opened: the business date and what closing it does. */
function dayPopup(el) {
  const st = statusOf(closes.get(today));
  const next = shiftISO(today, 1);
  const open = st !== "Closed";
  openModal(`Business date ${dmy(today)}`, `
    <div class="app-alert${open ? " tone-warn" : ""}">
      <h3 class="aa-title">Business date ${esc(dmy(today))} · ${esc(st)}</h3>
      <p class="aa-msg">${open
        ? `Sales and shifts are recorded on ${esc(dmy(today))} until you run the end of day process for it. After it closes, the business date becomes ${esc(dmy(next))}.`
        : `${esc(dmy(today))} is already closed. The next business date is ${esc(dmy(next))}.`}</p>
      <div class="form-actions">
        <button class="btn ghost" type="button" data-ok>Not now</button>
        ${open ? `<button class="btn primary" type="button" data-run>Run end of day</button>` : ""}
      </div>
    </div>`, (body, close) => {
    body.querySelector("[data-ok]").addEventListener("click", () => close());
    body.querySelector("[data-run]")?.addEventListener("click", () => { close(); openReview(el, today); });
  }, { center: true, stack: true });
}

/* ───────── Closed months ───────── */

/** Closed days grouped by month, each month opens to its days. Days before the operation start date are left out. */
function monthsView(el, view) {
  const start = settings.operationStart;
  const byMonth = new Map();
  for (const [date, rec] of closes) {
    if (rec.status !== "closed" && rec.status !== "reopened") continue;
    if (start && /^\d{4}-\d{2}-\d{2}$/.test(start) && date < start) continue;
    const m = date.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push({ date, rec });
  }
  const months = [...byMonth.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  const label = (m) => {
    const [y, mo] = m.split("-").map(Number);
    return new Date(y, mo - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  };
  view.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("calendar")}<span>Closed months</span></h3></header>
      <p class="muted small eod-note">Each month lists its closed days. Open a month to see its days, the report for a day, or reopen a day.</p>
      ${months.length ? months.map(([m, days]) => {
        const closed = days.filter((d) => d.rec.status === "closed");
        const sales = closed.reduce((t, d) => t + num(d.rec.summary?.sales), 0);
        const net = closed.reduce((t, d) => t + num(d.rec.summary?.net), 0);
        return `<details class="eod-month">
          <summary><strong>${esc(label(m))}</strong>
            <span class="muted small">${closed.length} closed${days.length > closed.length ? `, ${days.length - closed.length} reopened` : ""} · ${num(sales)} sales · Net ${money(net)}</span></summary>
          <ul class="eod-list">${days.sort((a, b) => (a.date < b.date ? 1 : -1)).map(({ date, rec }) => `
            <li class="eod-row">
              <div class="eod-day"><strong>${slashDate(date)}</strong><span class="eod-meta"><span class="pill ${rec.status === "closed" ? "ok" : ""}">${rec.status === "closed" ? "Closed" : "Reopened"}</span></span></div>
              <div class="eod-figs">${rec.summary ? `<span><small>Sales</small>${num(rec.summary.sales)}</span><span><small>Net</small>${money(rec.summary.net || 0)}</span>` : ""}</div>
              <div class="eod-actions">
                <button class="btn ghost sm" type="button" data-mreport="${date}">${icon("reports")}<span>Report</span></button>
                ${rec.status === "closed" ? `<button class="btn ghost sm" type="button" data-mreopen="${date}" data-needs="nightclose:reopenDay">${icon("arrowLeft")}<span>Reopen day</span></button>` : ""}
              </div>
            </li>`).join("")}</ul>
        </details>`;
      }).join("") : `<div class="empty-state">${icon("calendar")}<h3>No closed months yet</h3><p class="muted">Closed days appear here, grouped by month.</p></div>`}
    </section>`;
  view.querySelectorAll("[data-mreport]").forEach((b) => b.addEventListener("click", () => { reportDate = b.dataset.mreport; showTab(el, "report"); }));
  view.querySelectorAll("[data-mreopen]").forEach((b) => b.addEventListener("click", () => reopenDay(el, b.dataset.mreopen)));
}

/* ───────── Reopen log ───────── */

function logView(view) {
  const rows = [];
  for (const [date, rec] of closes) {
    for (const h of rec.history || []) {
      if (h.action === "reopened") rows.push({ date, by: h.by, at: h.at, reason: h.reason });
    }
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  view.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("history")}<span>Reopen log</span></h3></header>
      <p class="muted small">Every day that was reopened, who reopened it and why.</p>
      ${rows.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Day</th><th>Reopened by</th><th>When</th><th>Reason</th></tr></thead><tbody>${rows.map((r) => `<tr>
        <td>${esc(r.date)}</td><td>${esc(r.by || "")}</td><td>${esc(new Date(r.at).toLocaleString())}</td><td>${esc(r.reason || "")}</td></tr>`).join("")}</tbody></table></div>`
        : `<p class="muted">No day has been reopened.</p>`}
    </section>`;
}

/* ───────── Review before closing ───────── */

/** Everything still open for a day: shifts, open bills, cash differences, approvals and journal entries waiting. */
async function collectChecks(date) {
  const checks = [];
  const failed = (what) => { checks.push({ key: "failed", severity: "warn", title: `Could not check ${what}`, detail: "Check it by hand before closing.", fix: null }); return null; };
  const [openShifts, dayShifts, openBills, approvals, pending] = await Promise.all([
    getDocs(query(collection(db, "shifts"), where("status", "==", "open"))).catch(() => failed("open cash shifts")),
    getDocs(query(collection(db, "shifts"), where("date", "==", date))).catch(() => failed("the cash shifts of the day")),
    getDocs(collection(db, "openBills")).catch(() => failed("open bills")),
    getDocs(query(collection(db, "approvals"), where("status", "in", ["pending", "partly approved"]))).catch(() => null),
    getDocs(query(collection(db, "pendingEntries"), where("status", "==", "pending"))).catch(() => null),
  ]);
  if (openShifts?.size) checks.push({ key: "shifts", severity: "block", title: `${plural(openShifts.size, "cash shift is", "cash shifts are")} still open`, detail: "Close each one with its counted cash first.", fix: { label: "Go to Cash shift", page: "shift" } });
  if (openBills?.size) checks.push({ key: "bills", severity: "warn", title: `${plural(openBills.size, "open bill", "open bills")} in the till`, detail: "Charge or void them. Open bills are not part of the day's sales.", fix: { label: "Go to Bills", page: "bills" } });
  for (const d of dayShifts?.docs || []) {
    const x = d.data();
    const diff = num(x.difference);
    if (x.status === "closed" && diff !== 0) {
      checks.push({ key: "cash", severity: "warn", title: `Cash difference ${money(diff)} on ${x.openedBy || "a"} shift`, detail: `Expected ${money(x.expectedCash)}, counted ${money(x.countedCash)}.${x.note ? ` Note: ${x.note}` : " No note was written."}`, fix: { label: "View day report", report: true } });
    }
  }
  if (approvals?.size) checks.push({ key: "approvals", severity: "warn", title: `${plural(approvals.size, "approval request is", "approval requests are")} waiting`, detail: "Approve or reject them in the approval queue.", fix: { label: "Go to Approvals", page: "approvals" } });
  if (pending?.size) checks.push({ key: "entries", severity: "warn", title: `${plural(pending.size, "journal entry is", "journal entries are")} waiting for approval`, detail: "Post or reject them in Accounting.", fix: { label: "Go to Accounting", page: "accounting" } });
  return checks;
}

/**
 * The end of day process asks for confirmation, then checks the day. Anything still open or out of balance
 * stops it, and the person fixes it and starts again. When nothing is found, the day is totalled, frozen and saved.
 */
function openReview(el, date) {
  const STEPS = [
    { key: "shifts", label: "Open cash shifts" },
    { key: "bills", label: "Open bills in the till" },
    { key: "cash", label: "Cash differences on the day" },
    { key: "approvals", label: "Approvals waiting" },
    { key: "entries", label: "Journal entries waiting" },
    { key: "total", label: "Totalling the day's sales, returns and voids" },
    { key: "freeze", label: "Freezing the day and saving it" },
    { key: "audit", label: "Recording it in the audit log" },
  ];
  const fresh = () => STEPS.map((x) => ({ ...x, state: "pending", note: "" }));
  openModal(`End of day process · ${slashDate(date)}`, `<div id="nc-review" class="form-grid"></div>`, (body, close) => {
    const box = body.querySelector("#nc-review");
    let st = fresh();
    const started = Date.now();
    let timer = null;
    const draw = (note = "", extra = "", actions = "") => {
      box.innerHTML = `
        <h4 class="span-2">End of day process for ${esc(slashDate(date))}</h4>
        ${note ? `<p class="span-2 muted small">${note}</p>` : ""}
        <ol class="nc-progress span-2">${st.map((x) => `<li class="nc-step ${x.state}">
          <span class="nc-dot" aria-hidden="true">${x.state === "done" ? "✓" : x.state === "failed" ? "!" : x.state === "running" ? "…" : ""}</span>
          <span class="nc-step-text"><span>${esc(x.label)}${x.state === "running" ? ` <span class="muted small">· working (${Math.round((Date.now() - started) / 1000)}s)</span>` : ""}</span>${x.note ? `<span class="muted small nc-step-note">${x.note}</span>` : ""}</span>
        </li>`).join("")}</ol>
        ${extra}
        <div class="form-actions span-2">${actions || `<button type="button" class="btn ghost" data-cancel>Close this window</button>`}</div>`;
      box.querySelector("[data-cancel]")?.addEventListener("click", close);
      box.querySelector("[data-start]")?.addEventListener("click", start);
      box.querySelector("[data-view-report]")?.addEventListener("click", () => { close(); reportDate = date; showTab(el, "report"); });
    };
    const set = (key, state, note) => { const x = st.find((y) => y.key === key); if (x) { x.state = state; x.note = note || ""; } };
    const working = "The app is working through the day. Keep this window open until it finishes.";
    const start = async () => {
      if (!(await confirmBox(`Run the end of day process for ${slashDate(date)}? If anything is still open or out of balance, the day will not close until it is fixed. When it closes, the day is frozen.`, { title: "End of day process", confirmText: "Run process" }))) return;
      st = fresh();
      st.slice(0, 5).forEach((x) => { x.state = "running"; });
      draw(working);
      timer = setInterval(() => { if (box.isConnected && st.some((x) => x.state === "running")) draw(working); }, 1000);
      try {
        // 1–5. Checks. Anything found stops the process until it is fixed.
        const checks = await collectChecks(date);
        const found = (key) => checks.filter((c) => c.key === key);
        const mark = (key, ok, bad) => {
          const list = found(key);
          if (!list.length) set(key, "done", ok);
          else set(key, "failed", bad(list.length));
        };
        mark("shifts", "None open", (n) => `${plural(n, "cash shift", "cash shifts")} still open. Close ${n === 1 ? "it" : "them"} first.`);
        mark("bills", "None open", (n) => `${plural(n, "open bill", "open bills")}. Charge or void first.`);
        mark("cash", "No difference", (n) => `${plural(n, "cash difference", "cash differences")}. Explain or correct first.`);
        mark("approvals", "None waiting", (n) => `${plural(n, "request", "requests")} waiting. Approve or reject first.`);
        mark("entries", "None waiting", (n) => `${plural(n, "entry", "entries")} waiting. Post or reject first.`);
        clearInterval(timer);
        if (checks.length) {
          const list = `<ul class="nc-checks span-2">${checks.map((c) => `<li class="nc-check block">
            <div><strong>Fix first:</strong> ${esc(c.title)}<div class="muted small">${esc(c.detail)}</div></div>
            <div>${c.fix?.page ? `<a class="btn ghost sm" href="#/${c.fix.page}?back=nightclose|${esc(date)}">${esc(c.fix.label)}</a>` : c.fix?.report ? `<button class="btn ghost sm" type="button" data-view-report="1">${esc(c.fix.label)}</button>` : ""}</div>
          </li>`).join("")}</ul>`;
          st.slice(5).forEach((x) => { x.state = "pending"; });
          draw(`The day is not closed. Fix each item below, then start the process again. Nothing was changed.`, list);
          toast(`${plural(checks.length, "item", "items")} to fix before closing.`, "error");
          return;
        }
        // 6–8. The server totals, freezes and saves the day in one request.
        st[5].state = "running";
        draw(working);
        timer = setInterval(() => { if (box.isConnected && st.some((x) => x.state === "running")) draw(working); }, 1000);
        holdEodPrompt(true);
        const r = await post("/api/till", { action: "nightclose", op: "close", date, warnings: [] }, { secure: true });
        clearInterval(timer);
        const net = money(r.summary?.net || 0);
        set("total", "done", `Sales ${num(r.summary?.sales)} · Net ${net}`);
        set("freeze", "done", "Frozen");
        set("audit", "done", "Saved");
        draw(`Finished. Net ${net} for ${esc(slashDate(date))}.`, "", `<button type="button" class="btn primary" data-cancel>Done</button>`);
        toast(`${slashDate(date)} closed. Net ${net}.`, "success");
        await refresh(el);
        // A new business day starts now: reload the app and open the dashboard, so the new day begins clean.
        setTimeout(() => { location.hash = "#/dashboard"; location.reload(); }, 1500);
      } catch (err) {
        clearInterval(timer);
        holdEodPrompt(false);
        st.forEach((x) => { if (x.state === "running") x.state = "failed"; });
        // Each stop from the server gets a button to the screen that fixes it. The process comes back from that screen.
        const msg = String(err.message || "");
        let fix = "";
        if (/cash shift/i.test(msg)) fix = `<a class="btn ghost sm" href="#/shift?back=nightclose|${esc(date)}">Go to Cash shift</a>`;
        const list = `<ul class="nc-checks span-2"><li class="nc-check block"><div><strong>Fix first:</strong> ${esc(msg)}</div><div>${fix}</div></li></ul>`;
        draw(`Not closed. Nothing was changed. Use the button to fix it, then start the process again.`, list);
        toast(msg, "error");
      }
    };
    draw("A closed day is frozen. Start the process to check the day. Anything still open or out of balance must be fixed before the day can close.", "", `<button type="button" class="btn ghost" data-cancel>Cancel</button><button type="button" class="btn primary" data-start>${icon("check")}<span>Start end of day process</span></button>`);
  });
}

// Days after this one that are still closed. They must be reopened first, latest first.
async function closedAfter(date) {
  try {
    const snap = await getDocs(query(collection(db, "nightCloses"), where("date", ">", date)));
    return snap.docs.map((d) => d.data()).filter((r) => r.status === "closed").map((r) => r.date).sort().reverse();
  } catch {
    return []; // If the page cannot read the days, the server still refuses the reopen in the wrong order.
  }
}

async function reopenDay(el, date) {
  const later = await closedAfter(date);
  if (later.length) {
    alertBox({
      title: "Reopen the later days first",
      tone: "warn",
      message: `${slashDate(date)} can be reopened only after the later closed days are reopened, latest first: ${later.map(slashDate).join(", ")}.`,
    });
    return;
  }
  openModal(`Reopen ${slashDate(date)}`, `
    <form id="nc-reopen" class="form-grid">
      <p class="muted small span-2">The day becomes editable again. Make the adjustments, then run the end of day process once more.</p>
      <label class="span-2">Reason for reopening<textarea name="reason" rows="2" required minlength="3" placeholder="e.g. wrong payment method on a sale"></textarea></label>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">${icon("arrowLeft")}<span>Reopen day</span></button></div>
    </form>`, (body, close) => {
    body.querySelector("[data-cancel]").addEventListener("click", close);
    body.querySelector("#nc-reopen").addEventListener("submit", async (e) => {
      e.preventDefault();
      const reason = String(new FormData(e.target).get("reason") || "").trim();
      try {
        await post("/api/till", { action: "nightclose", op: "reopen", date, reason }, { secure: true });
        close();
        toast(`${slashDate(date)} reopened. Run the end of day process again when the adjustments are done.`, "success");
        await refresh(el);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}
