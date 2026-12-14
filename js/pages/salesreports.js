import { esc, icon, money, settings, session, todayISO, daysAgoISO } from "../core.js";
import { db, collection, getDocs, query, where, orderBy, limit } from "../firebase.js";
import { branding, shopLabel } from "../branding.js";
import { printThermal } from "../print.js";

// Sales reports for the shop counter. Opened from the Sell and Bills screens; prints on the thermal rolls.
const REPORTS = [
  ["daily", "Daily sales", "Revenue, payments, discounts, VAT and voids", "accounting"],
  ["discounts", "Discount report", "Every bill that had a discount", "receipt"],
  ["voids", "Void report", "Voided bills and removed items", "x"],
  ["items", "Sales by item", "Quantity and amount for each product", "inventory"],
  ["cashiers", "Sales by cashier", "Bills, revenue and discounts per cashier", "partners"],
];
const LOAD_LIMIT = 1000;

const state = { from: todayISO(), to: todayISO(), report: "daily", narrow: false, data: null };

export async function render(el) {
  el.innerHTML = `
    <div class="sr-page">
      <section class="card sr-filter">
        <label>From<input type="date" id="sr-from" value="${state.from}" /></label>
        <label>To<input type="date" id="sr-to" value="${state.to}" /></label>
        <div class="sr-quick">
          <button type="button" class="btn ghost sm" data-range="today">Today</button>
          <button type="button" class="btn ghost sm" data-range="yesterday">Yesterday</button>
          <button type="button" class="btn ghost sm" data-range="week">Last 7 days</button>
        </div>
      </section>
      <div class="sr-layout">
        <nav class="sr-list card" id="sr-list" aria-label="Reports"></nav>
        <section class="card sr-preview" id="sr-preview"></section>
      </div>
    </div>`;

  el.querySelector("#sr-from").addEventListener("change", (e) => { state.from = e.target.value; load(el); });
  el.querySelector("#sr-to").addEventListener("change", (e) => { state.to = e.target.value; load(el); });
  el.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => {
    const key = b.dataset.range;
    if (key === "today") { state.from = todayISO(); state.to = todayISO(); }
    if (key === "yesterday") { state.from = daysAgoISO(1); state.to = daysAgoISO(1); }
    if (key === "week") { state.from = daysAgoISO(6); state.to = todayISO(); }
    el.querySelector("#sr-from").value = state.from;
    el.querySelector("#sr-to").value = state.to;
    load(el);
  }));
  await load(el);
}

async function load(el) {
  if (state.from > state.to) [state.from, state.to] = [state.to, state.from];
  const box = el.querySelector("#sr-preview");
  box.innerHTML = `<p class="muted">Loading reports…</p>`;
  try {
    state.data = await fetchRange(state.from, state.to);
  } catch (err) {
    console.error(err);
    box.innerHTML = `<p class="muted">Could not load the sales for this period. Check your connection and try again.</p>`;
    return;
  }
  paint(el);
}

async function fetchRange(from, to) {
  const [salesSnap, voidSnap, retSnap] = await Promise.all([
    getDocs(query(collection(db, "sales"), orderBy("createdAt", "desc"), limit(LOAD_LIMIT))).catch(() => ({ docs: [] })),
    getDocs(query(collection(db, "voidedBills"), orderBy("createdAt", "desc"), limit(500))).catch(() => ({ docs: [] })),
    getDocs(query(collection(db, "returns"), where("date", ">=", from), where("date", "<=", to))).catch(() => ({ docs: [] })),
  ]);
  const returns = retSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const sales = salesSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((s) => s.date >= from && s.date <= to);
  const voids = voidSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((v) => {
    const day = dayOf(v.createdAt);
    return day >= from && day <= to;
  });
  return { sales, voids, returns, from, to, truncated: salesSnap.docs.length >= LOAD_LIMIT };
}

function paint(el) {
  const list = el.querySelector("#sr-list");
  list.innerHTML = REPORTS.map(([key, label, sub, ic]) => `
    <button type="button" class="sr-rep" data-report="${key}" aria-pressed="${state.report === key}">
      <span class="sr-rep-title">${icon(ic)}<strong>${esc(label)}</strong></span>
      <small>${esc(sub)}</small>
    </button>`).join("");
  list.querySelectorAll("[data-report]").forEach((b) => b.addEventListener("click", () => {
    state.report = b.dataset.report;
    paint(el);
  }));

  const { title, body, note } = buildReport(state.report, state.data);
  const preview = el.querySelector("#sr-preview");
  preview.innerHTML = `
    <div class="sr-toolbar">
      <div class="sr-paper" role="group" aria-label="Paper width">
        <button type="button" class="btn ghost sm ${state.narrow ? "" : "active"}" data-paper="80">80mm roll</button>
        <button type="button" class="btn ghost sm ${state.narrow ? "active" : ""}" data-paper="58">58mm roll</button>
      </div>
      <button type="button" class="btn primary sm" data-print>${icon("print")}<span>Print</span></button>
    </div>
    ${note ? `<p class="muted small">${esc(note)}</p>` : ""}
    <div class="rc-preview">
      <div class="print-root ${state.narrow ? "thermal narrow58" : "thermal"}">${body}</div>
    </div>`;
  preview.querySelectorAll("[data-paper]").forEach((b) => b.addEventListener("click", () => {
    state.narrow = b.dataset.paper === "58";
    paint(el);
  }));
  preview.querySelector("[data-print]").addEventListener("click", () => printThermal(title, body, { narrow: state.narrow }));
}

/* ───────── report bodies (thermal layout, necessary lines in bold) ───────── */

function buildReport(key, data) {
  const meta = REPORTS.find(([k]) => k === key);
  const title = meta ? meta[1] : "Sales report";
  const period = data.from === data.to ? data.from : `${data.from} to ${data.to}`;
  const live = data.sales.filter((s) => s.status !== "voided");
  const note = data.truncated ? `Only the latest ${LOAD_LIMIT} bills are loaded. Narrow the dates to see the rest.` : "";
  const head = header(title, period);
  const bodies = {
    daily: () => daily(data, live),
    discounts: () => discounts(live),
    voids: () => voidsReport(data.voids),
    items: () => items(live),
    cashiers: () => cashiers(live),
  };
  return { title, body: head + (bodies[key] || bodies.daily)(), note };
}

function daily(data, live) {
  const total = (arr, f) => arr.reduce((a, s) => a + (Number(f(s)) || 0), 0);
  // Revenue is shown without VAT, and partial returns on sales that are still live are taken off.
  // A voided sale is already left out above, and its void record is not counted again.
  const liveIds = new Set(live.map((s) => s.id));
  const partRet = (data.returns || []).filter((r) => r.type !== "void" && liveIds.has(r.saleId));
  const retNet = total(partRet, (r) => r.net);
  const retVat = total(partRet, (r) => r.vat);
  const revenue = Math.round((total(live, (s) => s.net) - retNet) * 100) / 100;
  const discount = total(live, (s) => s.discount);
  const subtotal = total(live, (s) => s.subtotal);
  const vat = Math.round((total(live, (s) => s.vat) - retVat) * 100) / 100;
  const fees = total(live, (s) => s.serviceFees);
  const pay = {};
  live.forEach((s) => {
    const parts = s.payments?.length ? s.payments : [{ label: s.paymentLabel || "Other", amount: s.total }];
    parts.forEach((p) => {
      const k = p.label || p.key || "Other";
      pay[k] = (pay[k] || 0) + (Number(p.amount) || 0);
    });
  });
  const voided = data.voids.filter((v) => v.source !== "item");
  return `
    ${row("Bills", live.length, true)}
    ${row("Sales before discount", money(subtotal))}
    ${row("Discount", "− " + money(discount), true)}
    ${retNet ? row("Returns (before VAT)", "− " + money(retNet), true) : ""}
    ${row("VAT", money(vat))}
    ${fees ? row("Service fees", money(fees)) : ""}
    ${dash()}
    ${row("REVENUE (excl. VAT)", money(revenue), "t-big")}
    ${dash()}
    <div class="t-b">Payments</div>
    ${Object.entries(pay).map(([k, v]) => row(esc(k), money(v), true)).join("") || row("No payments", "")}
    ${dash()}
    ${row("Average bill", money(live.length ? revenue / live.length : 0))}
    ${row("Voided bills", voided.length, true)}
    ${row("Voided amount", money(total(voided, (v) => v.total)))}`;
}

function discounts(live) {
  const rows = live.filter((s) => Number(s.discount) > 0);
  const list = rows.map((s) => `
    <div class="t-item">
      <div class="t-row t-b"><span>${esc(s.invoiceNo || "")}</span><span>− ${money(s.discount)}</span></div>
      <div class="t-row"><span>${esc(clock(s.createdAt))} · ${esc(s.cashier || "")}</span><span>${esc(discountLabel(s))}</span></div>
    </div>`).join("");
  return `
    ${list || `<div class="t-center">No discounts in this period</div>`}
    ${dash()}
    ${row("Bills with discount", rows.length, true)}
    ${row("TOTAL DISCOUNT", money(rows.reduce((a, s) => a + (Number(s.discount) || 0), 0)), "t-big")}`;
}

function voidsReport(voids) {
  const bills = voids.filter((v) => v.source !== "item");
  const removed = voids.filter((v) => v.source === "item");
  const list = voids.map((v) => `
    <div class="t-item">
      <div class="t-row t-b"><span>${esc(v.ref || v.source || "")}</span><span>${money(v.total)}</span></div>
      <div class="t-row"><span>${esc(clock(v.createdAt))} · ${esc(v.source || "")}</span><span>${esc(v.byName || "")}</span></div>
      <div class="t-addr">Reason: ${esc(v.reason || "—")}</div>
    </div>`).join("");
  return `
    ${list || `<div class="t-center">No voids in this period</div>`}
    ${dash()}
    ${row("Voided bills", bills.length, true)}
    ${row("Voided bills amount", money(sumOf(bills, (v) => v.total)), true)}
    ${row("Items removed", removed.length)}
    ${row("Items removed amount", money(sumOf(removed, (v) => v.total)))}`;
}

function items(live) {
  const map = {};
  let serviceTotal = 0;
  live.forEach((s) => (s.items || []).forEach((i) => {
    if (i.kind === "service") { serviceTotal += Number(i.lineTotal) || 0; return; }
    const k = i.name || "Item";
    const m = map[k] || (map[k] = { name: k, qty: 0, amount: 0 });
    m.qty += Number(i.qty) || 0;
    m.amount += Number(i.lineTotal) || 0;
  }));
  const rows = Object.values(map).sort((a, b) => b.amount - a.amount);
  const list = rows.map((r) => `
    <div class="t-item">
      <div class="t-name">${esc(r.name)}</div>
      <div class="t-row t-b"><span>Qty ${r.qty}</span><span>${money(r.amount)}</span></div>
    </div>`).join("");
  const qty = rows.reduce((a, r) => a + r.qty, 0);
  return `
    ${list || `<div class="t-center">No item sales in this period</div>`}
    ${dash()}
    ${row("Items sold", qty, true)}
    ${serviceTotal ? row("Services", money(serviceTotal)) : ""}
    ${row("TOTAL ITEMS", money(rows.reduce((a, r) => a + r.amount, 0)), "t-big")}`;
}

function cashiers(live) {
  const map = {};
  live.forEach((s) => {
    const k = s.cashier || "—";
    const m = map[k] || (map[k] = { name: k, bills: 0, revenue: 0, discount: 0 });
    m.bills += 1;
    m.revenue += Number(s.net) || 0; // net sales, excluding VAT; returns are not deducted per cashier
    m.discount += Number(s.discount) || 0;
  });
  const rows = Object.values(map).sort((a, b) => b.revenue - a.revenue);
  const list = rows.map((r) => `
    <div class="t-item">
      <div class="t-row t-b"><span>${esc(r.name)}</span><span>${money(r.revenue)}</span></div>
      <div class="t-row"><span>Bills ${r.bills}</span><span>Discount ${money(r.discount)}</span></div>
    </div>`).join("");
  return `
    ${list || `<div class="t-center">No sales in this period</div>`}
    ${dash()}
    ${row("TOTAL REVENUE", money(rows.reduce((a, r) => a + r.revenue, 0)), "t-big")}`;
}

/* ───────── helpers ───────── */

function header(title, period) {
  const name = shopLabel(settings);
  return `
    <div class="t-center">
      ${branding.logoUrl ? `<img class="t-logo" src="${esc(branding.logoUrl)}" alt="" />` : ""}
      <div class="t-shop">${esc(name)}</div>
      ${settings.shopAddress ? `<div class="t-addr">${esc(settings.shopAddress)}</div>` : ""}
      ${settings.shopPhone ? `<div class="t-addr">Tel: ${esc(settings.shopPhone)}</div>` : ""}
      <div class="t-title">${esc(title.toUpperCase())}</div>
      <div class="t-b">${esc(period)}</div>
      <div class="t-addr">Printed ${esc(new Date().toLocaleString([], { hourCycle: "h23" }))} by ${esc(session.name || "")}</div>
    </div>
    ${dash()}`;
}

const row = (k, v, cls = "") => `<div class="t-row ${cls === true ? "t-b" : cls}"><span>${k}</span><span>${v}</span></div>`;
const dash = () => `<div class="t-dash"></div>`;
const sumOf = (arr, f) => arr.reduce((a, x) => a + (Number(f(x)) || 0), 0);

function discountLabel(s) {
  if (s.billDiscount) {
    const name = s.billDiscount.name || "Bill discount";
    return s.billDiscount.reference ? `${name} ${s.billDiscount.reference}` : name;
  }
  return s.discountPct ? `${s.discountPct}% item discount` : "Item discount";
}

const dayOf = (ts) => (ts?.toDate ? ts.toDate().toLocaleDateString("en-CA") : "");
const clock = (ts) => (ts?.toDate ? ts.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "");
