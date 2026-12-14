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
  view.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("check")}<span>End of day process</span></h3></header>
      <p class="muted small">Closing a day freezes its sales, returns, voids and cash shifts until someone with Reopen day reopens it, which needs a reason. Each close is checked first: open cash shifts, open bills, cash differences, and approvals or journal entries still waiting.</p>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Day</th><th>Status</th><th class="r">Sales</th><th class="r">Gross</th><th class="r">Returns</th><th class="r">Voids</th><th class="r">Net</th><th>Last action</th><th></th></tr></thead>
        <tbody>${Array.from({ length: 15 }, (_, i) => shiftDay(today, -i)).map((d) => {
          const rec = closes.get(d);
          const st = statusOf(rec);
          const s = rec?.summary || {};
          const last = rec?.history?.at(-1);
          const lastText = last ? `${last.action === "closed" ? "Closed" : "Reopened"} by ${esc(last.by || "")}${last.reason ? ` · ${esc(last.reason)}` : ""}` : "";
          const process = st === "Closed"
            ? `<button class="btn ghost sm" type="button" data-reopen="${d}" data-needs="nightclose:reopenDay">${icon("arrowLeft")}<span>Reopen day</span></button>`
            : `<button class="btn primary sm" type="button" data-close="${d}" data-needs="nightclose:closeDay">${icon("check")}<span>End of day process</span></button>`;
          return `<tr>
            <td data-label="Day"><strong>${d}</strong>${d === today ? ` <span class="muted small">today</span>` : ""}</td>
            <td data-label="Status"><span class="pill ${st === "Closed" ? "ok" : ""}">${st}</span></td>
            <td data-label="Sales" class="r">${rec ? num(s.sales) : "—"}</td>
            <td data-label="Gross" class="r">${rec ? money(s.gross || 0) : "—"}</td>
            <td data-label="Returns" class="r">${rec ? money(s.returns || 0) : "—"}</td>
            <td data-label="Voids" class="r">${rec ? money(s.voids || 0) : "—"}</td>
            <td data-label="Net" class="r">${rec ? money(s.net || 0) : "—"}</td>
            <td data-label="Last action" class="small">${lastText}</td>
            <td class="r row-actions"><button class="btn ghost sm" type="button" data-report="${d}">${icon("reports")}<span>End of day report</span></button>${process}</td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>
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
  const failed = (what) => { checks.push({ severity: "warn", title: `Could not check ${what}`, detail: "Check it by hand before closing.", fix: null }); return null; };
  const [openShifts, dayShifts, openBills, approvals, pending] = await Promise.all([
    getDocs(query(collection(db, "shifts"), where("status", "==", "open"))).catch(() => failed("open cash shifts")),
    getDocs(query(collection(db, "shifts"), where("date", "==", date))).catch(() => failed("the cash shifts of the day")),
    getDocs(collection(db, "openBills")).catch(() => failed("open bills")),
    getDocs(query(collection(db, "approvals"), where("status", "in", ["pending", "partly approved"]))).catch(() => null),
    getDocs(query(collection(db, "pendingEntries"), where("status", "==", "pending"))).catch(() => null),
  ]);
  if (openShifts?.size) checks.push({ severity: "block", title: `${plural(openShifts.size, "cash shift is", "cash shifts are")} still open`, detail: "Close each one with its counted cash first.", fix: { label: "Go to Cash shift", page: "shift" } });
  if (openBills?.size) checks.push({ severity: "warn", title: `${plural(openBills.size, "open bill", "open bills")} in the till`, detail: "Charge or void them. Open bills are not part of the day's sales.", fix: { label: "Go to Bills", page: "bills" } });
  for (const d of dayShifts?.docs || []) {
    const x = d.data();
    const diff = num(x.difference);
    if (x.status === "closed" && diff !== 0) {
      checks.push({ severity: "warn", title: `Cash difference ${money(diff)} on ${x.openedBy || "a"} shift`, detail: `Expected ${money(x.expectedCash)}, counted ${money(x.countedCash)}.${x.note ? ` Note: ${x.note}` : " No note was written."}`, fix: { label: "View day report", report: true } });
    }
  }
  if (approvals?.size) checks.push({ severity: "warn", title: `${plural(approvals.size, "approval request is", "approval requests are")} waiting`, detail: "Approve or reject them in the approval queue.", fix: { label: "Go to Approvals", page: "approvals" } });
  if (pending?.size) checks.push({ severity: "warn", title: `${plural(pending.size, "journal entry is", "journal entries are")} waiting for approval`, detail: "Post or reject them in Accounting.", fix: { label: "Go to Accounting", page: "accounting" } });
  return checks;
}

/**
 * One click runs the whole end of day process: the app checks the day, records the warnings,
 * totals and freezes it, and saves it. Only open cash shifts stop it, because those must be closed first.
 */
function openReview(el, date) {
  const steps = () => [
    { label: "Checking open shifts, bills, cash and approvals", state: "pending" },
    { label: "Totalling the day's sales, returns and voids, and freezing the day", state: "pending" },
    { label: "Saving the day and recording it in the audit log", state: "pending" },
  ];
  openModal(`End of day process · ${date}`, `<div id="nc-review" class="form-grid"></div>`, (body, close) => {
    const box = body.querySelector("#nc-review");
    const st = steps();
    const started = Date.now();
    let timer = null;
    const draw = (note = "", extra = "", actions = "") => {
      box.innerHTML = `
        <h4 class="span-2">End of day process for ${esc(date)}</h4>
        <ol class="nc-progress span-2">${st.map((x) => `<li class="nc-step ${x.state}">
          <span class="nc-dot" aria-hidden="true">${x.state === "done" ? "✓" : x.state === "failed" ? "!" : x.state === "running" ? "…" : ""}</span>
          <span>${esc(x.label)}${x.state === "running" ? ` <span class="muted small">· working (${Math.round((Date.now() - started) / 1000)}s)</span>` : ""}</span>
        </li>`).join("")}</ol>
        ${note ? `<p class="span-2 ${extra ? "" : "muted small"}">${note}</p>` : ""}
        ${extra}
        <div class="form-actions span-2">${actions || `<button type="button" class="btn ghost" data-cancel>Close this window</button>`}</div>`;
      box.querySelector("[data-cancel]")?.addEventListener("click", close);
      box.querySelector("[data-start]")?.addEventListener("click", run);
    };
    const run = async () => {
      draw("The app is working through the day. Keep this window open until it finishes.");
      timer = setInterval(() => { if (box.isConnected && st.some((x) => x.state === "running")) draw("The app is working through the day. Keep this window open until it finishes."); }, 1000);
      try {
        // 1. Checks. Open cash shifts block the process; everything else is recorded as a warning.
        st[0].state = "running"; draw("");
        const checks = await collectChecks(date);
        const blocking = checks.filter((c) => c.severity === "block");
        const warnings = checks.filter((c) => c.severity === "warn").map((c) => c.title);
        if (blocking.length) {
          clearInterval(timer);
          st[0].state = "failed";
          const list = `<ul class="nc-checks span-2">${blocking.map((c) => `<li class="nc-check block"><div><strong>Must fix:</strong> ${esc(c.title)}<div class="muted small">${esc(c.detail)}</div></div></li>`).join("")}</ul>`;
          draw("The day was not closed. Close these first, then start the process again. Nothing was changed.", list);
          toast("The day was not closed. See the list.", "error");
          return;
        }
        st[0].state = "done";
        // 2 and 3. The server totals, freezes and saves the day.
        st[1].state = "running"; draw("");
        const r = await post("/api/till", { action: "nightclose", op: "close", date, warnings }, { secure: true });
        clearInterval(timer);
        st[1].state = "done";
        st[2].state = "done";
        const warnNote = warnings.length ? `<p class="span-2 small">Recorded with the day: ${warnings.map(esc).join("; ")}.</p>` : "";
        draw(`Finished. Net ${money(r.summary?.net || 0)} for ${esc(date)}.`, warnNote, `<button type="button" class="btn primary" data-cancel>Done</button>`);
        toast(`${date} closed. Net ${money(r.summary?.net || 0)}.`, "success");
        await refresh(el);
      } catch (err) {
        clearInterval(timer);
        st.forEach((x) => { if (x.state === "running") x.state = "failed"; });
        draw(`Not closed: ${esc(err.message)} Nothing was changed. Fix it and start the process again.`);
        toast(err.message, "error");
      }
    };
    draw("", "", `<button type="button" class="btn ghost" data-cancel>Cancel</button><button type="button" class="btn primary" data-start>${icon("check")}<span>Start end of day process</span></button>`);
    box.querySelector("#nc-intro")?.remove();
    box.insertAdjacentHTML("afterbegin", `<p class="span-2 muted" id="nc-intro">The app checks the day, records any warnings with it, totals it, freezes it and saves it. Start it once; you do not need to go through the checks one by one. Open cash shifts are the only thing that stops it.</p>`);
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
