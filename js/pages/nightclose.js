// Night close, in three tabs: End of day report (view, preview, print), End of day process (close and reopen days,
// with a review first), and Reopen log (every reopening, with its reason).
import { db, collection, doc, getDoc, getDocs, query, where, orderBy, limit } from "../firebase.js";
import { onAction, esc, money, icon, toast, confirmBox, openModal, todayISO, settings, dmy } from "../core.js";
import { post } from "../api.js";

const TABS = [["report", "End of day report", "reports"], ["process", "End of day process", "check"], ["log", "Reopen log", "history"]];
const KINDS = [["full", "Full end of day report"], ["sales", "Sales"], ["returns", "Returns and voids"], ["shifts", "Cash shifts"], ["methods", "Payment methods"]];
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
    <p class="muted small">Business date ${dmy(today)}${settings.nightRunEnabled ? ` · automatic night run at ${esc(settings.nightRunTime)}` : " · automatic night run is off"}</p>
    <div id="nc-view"><p class="muted">Loading…</p></div>`;
  el.querySelectorAll("[data-nctab]").forEach((b) => b.addEventListener("click", () => showTab(el, b.dataset.nctab)));
  const loaded = await loadCloses(el);
  if (!loaded) return;
  // Coming back from a fix: open the review for that day, and clear the address so a reload does not open it again.
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  if (params.get("review") === "1" && params.get("date")) {
    history.replaceState(null, "", "#/nightclose");
    showTab(el, "process");
    openReview(el, params.get("date"));
    return;
  }
  showTab(el, "report");
}

async function loadCloses(el) {
  try {
    const snap = await getDocs(query(collection(db, "nightCloses"), orderBy("date", "desc"), limit(60)));
    closes = new Map(snap.docs.map((d) => [d.id, d.data()]));
    return true;
  } catch (err) {
    el.querySelector("#nc-view").innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    return false;
  }
}

/** Reloads the day records and redraws the tab that is open. */
async function refresh(el) {
  await loadCloses(el);
  showTab(el, active);
}

function showTab(el, tab) {
  active = tab;
  el.querySelectorAll("[data-nctab]").forEach((b) => b.classList.toggle("active", b.dataset.nctab === tab));
  const view = el.querySelector("#nc-view");
  if (tab === "report") return reportView(el, view);
  if (tab === "process") return processView(el, view);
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
  view.querySelector("#nc-preview").addEventListener("click", () => openPreview(el));
  view.querySelector("#nc-print").addEventListener("click", () => window.print());
  view.querySelector("#nc-refresh").addEventListener("click", () => loadReport(el, reportDate));
  loadReport(el, reportDate);
}

/** Loads one day's records into the report. */
async function loadReport(el, date) {
  const box = el.querySelector("#nc-report");
  if (!box) return;
  box.innerHTML = `<p class="muted">Loading the report for ${date}…</p>`;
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

function openPreview(el) {
  if (!current) return;
  openModal(`${kindLabel(reportKind)} · ${current.date}`, `<div class="nc-report-preview">${reportHtml(reportKind, current)}</div>
    <div class="form-actions"><button type="button" class="btn ghost" data-cancel>Close</button></div>`, (body, close) => {
    body.querySelector("[data-cancel]").addEventListener("click", close);
  });
}

function reportHtml(kind, d) {
  const { date, rec, sales, returns, shifts } = d;
  const gross = sales.reduce((s, x) => s + num(x.total), 0);
  const refunds = returns.filter((r) => r.type !== "void").reduce((s, r) => s + num(r.total), 0);
  const voids = returns.filter((r) => r.type === "void").reduce((s, r) => s + num(r.total), 0);
  const net = gross - refunds - voids;
  const byMethod = {};
  for (const x of sales) byMethod[x.payment || "other"] = (byMethod[x.payment || "other"] || 0) + num(x.total);
  const expected = shifts.reduce((s, x) => s + num(x.expectedCash), 0);
  const counted = shifts.reduce((s, x) => s + num(x.countedCash), 0);
  const diff = shifts.reduce((s, x) => s + num(x.difference), 0);
  const cards = (pairs) => `<div class="nc-cards">${pairs.map(([l, v]) => `<div><span class="muted small">${l}</span><strong>${v}</strong></div>`).join("")}</div>`;
  const table = (head, rows) => rows.length
    ? `<div class="table-wrap"><table class="table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`
    : `<p class="muted small">None.</p>`;
  const status = rec?.status === "closed" ? " · Closed" : rec?.status === "reopened" ? " · Reopened" : " · Open";
  const saved = rec?.status === "closed" ? `<p class="small">Closed by ${esc(rec.by || "")}. Figures are from the records.</p>` : "";
  const methodsT = `<h5>By payment method</h5>${table(["Method", "Amount"], Object.entries(byMethod).map(([k, v]) => `<tr><td>${esc(methodLabel(k))}</td><td class="r">${money(v)}</td></tr>`))}`;
  const shiftsT = `<h5>Cash shifts</h5>${table(["Opened by", "Opening", "Cash in", "Cash out", "Expected", "Counted", "Difference", "Status"], shifts.map((x) => `<tr>
      <td>${esc(x.openedBy || "")}</td><td class="r">${money(x.openingCash)}</td><td class="r">${money(x.cashIn)}</td><td class="r">${money(x.cashRefunds)}</td>
      <td class="r">${money(x.expectedCash)}</td><td class="r">${money(x.countedCash)}</td><td class="r">${money(x.difference)}</td><td>${x.status === "closed" ? "Closed" : "Open"}</td></tr>`))}`;
  const salesT = `<h5>Sales</h5>${table(["Invoice", "Customer", "Payment", "Total", "Status"], sales.map((x) => `<tr>
      <td>${esc(x.invoiceNo || "")}</td><td>${esc(x.customerName || "Walk-in")}</td><td>${esc(methodLabel(x.payment))}</td><td class="r">${money(x.total)}</td><td>${esc(x.status || "sold")}</td></tr>`))}`;
  const returnsT = `<h5>Returns and voids</h5>${table(["Type", "Invoice", "Reason", "Total", "By"], returns.map((r) => `<tr>
      <td>${r.type === "void" ? "Void" : "Return"}</td><td>${esc(r.invoiceNo || "")}</td><td>${esc(r.reason || "")}</td><td class="r">${money(r.total)}</td><td>${esc(r.staffName || "")}</td></tr>`))}`;
  const parts = {
    full: [saved, cards([["Sales", sales.length], ["Gross", money(gross)], ["Returns", money(refunds)], ["Voids", money(voids)], ["Net", money(net)], ["Cash expected", money(expected)], ["Cash counted", money(counted)], ["Difference", money(diff)]]), methodsT, shiftsT, salesT, returnsT],
    sales: [cards([["Sales", sales.length], ["Gross", money(gross)], ["Net", money(net)]]), salesT, methodsT],
    returns: [cards([["Returns", money(refunds)], ["Voids", money(voids)]]), returnsT],
    shifts: [cards([["Cash expected", money(expected)], ["Cash counted", money(counted)], ["Difference", money(diff)]]), shiftsT],
    methods: [methodsT],
  }[kind] || [];
  return `<div class="nc-report"><h4>${kindLabel(kind)} · ${date}${status}</h4>${saved}${parts.join("")}</div>`;
}

/* ───────── End of day process ───────── */

function processView(el, view) {
  const days = Array.from({ length: 15 }, (_, i) => shiftDay(today, -i));
  view.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("check")}<span>End of day process</span></h3></header>
      <p class="muted small eod-note">A closed day is frozen. Closing runs the checks, records any warnings with the day, and saves it. Reopening needs a reason.</p>
      <ul class="eod-list">
        ${days.map((d) => {
          const rec = closes.get(d);
          const st = statusOf(rec);
          const s = rec?.summary || {};
          const last = rec?.history?.at(-1);
          const lastText = last ? `${last.action === "closed" ? "Closed" : "Reopened"} by ${esc(last.by || "")}${last.reason ? ` · ${esc(last.reason)}` : ""}` : "";
          const isToday = d === today;
          const action = st === "Closed"
            ? `<button class="btn ghost sm" type="button" data-reopen="${d}" data-needs="nightclose:reopenDay">${icon("arrowLeft")}<span>Reopen day</span></button>`
            : `<button class="btn primary sm" type="button" data-close="${d}" data-needs="nightclose:closeDay">${icon("check")}<span>End of day process</span></button>`;
          return `<li class="eod-row${isToday ? " is-today" : ""}">
            <div class="eod-day">
              <strong>${d}</strong>
              <span class="eod-meta"><span class="pill ${st === "Closed" ? "ok" : ""}">${st}</span>${isToday ? `<span class="muted small">Today</span>` : ""}</span>
            </div>
            <div class="eod-figs">${rec
              ? `<span><small>Sales</small>${num(s.sales)}</span><span><small>Net</small>${money(s.net || 0)}</span>`
              : `<span class="muted small">Figures appear once the day is closed.</span>`}</div>
            <div class="eod-actions">
              <button class="btn ghost sm" type="button" data-report="${d}">${icon("reports")}<span>Report</span></button>
              ${action}
            </div>
            ${lastText ? `<p class="eod-last muted small">${lastText}</p>` : ""}
          </li>`;
        }).join("")}
      </ul>
    </section>`;
  view.querySelectorAll("[data-report]").forEach((b) => b.addEventListener("click", () => { reportDate = b.dataset.report; showTab(el, "report"); }));
  view.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => openReview(el, b.dataset.close)));
  view.querySelectorAll("[data-reopen]").forEach((b) => b.addEventListener("click", () => reopenDay(el, b.dataset.reopen)));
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
  openModal(`End of day process · ${date}`, `<div id="nc-review" class="form-grid"></div>`, (body, close) => {
    const box = body.querySelector("#nc-review");
    let st = fresh();
    const started = Date.now();
    let timer = null;
    const draw = (note = "", extra = "", actions = "") => {
      box.innerHTML = `
        <h4 class="span-2">End of day process for ${esc(date)}</h4>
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
      if (!(await confirmBox(`Run the end of day process for ${date}? If anything is still open or out of balance, the day will not close until it is fixed. When it closes, the day is frozen.`, { title: "End of day process", confirmText: "Run process" }))) return;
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
        const r = await post("/api/till", { action: "nightclose", op: "close", date, warnings: [] }, { secure: true });
        clearInterval(timer);
        const net = money(r.summary?.net || 0);
        set("total", "done", `Sales ${num(r.summary?.sales)} · Net ${net}`);
        set("freeze", "done", "Frozen");
        set("audit", "done", "Saved");
        draw(`Finished. Net ${net} for ${esc(date)}.`, "", `<button type="button" class="btn primary" data-cancel>Done</button>`);
        toast(`${date} closed. Net ${net}.`, "success");
        await refresh(el);
      } catch (err) {
        clearInterval(timer);
        st.forEach((x) => { if (x.state === "running") x.state = "failed"; });
        draw(`Not closed: ${esc(err.message)} Nothing was changed. Fix it and start the process again.`);
        toast(err.message, "error");
      }
    };
    draw("A closed day is frozen. Start the process to check the day. Anything still open or out of balance must be fixed before the day can close.", "", `<button type="button" class="btn ghost" data-cancel>Cancel</button><button type="button" class="btn primary" data-start>${icon("check")}<span>Start end of day process</span></button>`);
  });
}

function reopenDay(el, date) {
  openModal(`Reopen ${date}`, `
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
        toast(`${date} reopened. Run the end of day process again when the adjustments are done.`, "success");
        await refresh(el);
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}
