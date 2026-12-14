// Night close, in three tabs: End of day report (view, preview, print), End of day process (close and reopen days,
// with a review first), and Reopen log (every reopening, with its reason).
import { db, collection, doc, getDoc, getDocs, query, where, orderBy, limit } from "../firebase.js";
import { esc, money, icon, toast, confirmBox, openModal, todayISO, settings, dmy } from "../core.js";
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
      <div class="nc-filter">
        <label>Report date<input type="date" id="nc-date" value="${reportDate}" max="${today}" /></label>
        <label>Report<select id="nc-kind">${KINDS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
        <button class="btn ghost sm" type="button" id="nc-preview">${icon("reports")}<span>Preview</span></button>
        <button class="btn primary sm" type="button" id="nc-print">${icon("print")}<span>Print</span></button>
      </div>
      <div id="nc-report" class="nc-print-area"><p class="muted">Loading the report…</p></div>
    </section>`;
  view.querySelector("#nc-date").addEventListener("change", (e) => {
    const v = e.target.value;
    reportDate = !v || v > today ? today : v;
    e.target.value = reportDate;
    loadReport(el, reportDate);
  });
  view.querySelector("#nc-kind").addEventListener("change", () => drawReport(el));
  view.querySelector("#nc-preview").addEventListener("click", () => openPreview(el));
  view.querySelector("#nc-print").addEventListener("click", () => window.print());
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
  const kind = el.querySelector("#nc-kind")?.value || "full";
  if (box && current) box.innerHTML = reportHtml(kind, current);
}

function openPreview(el) {
  if (!current) return;
  const kind = el.querySelector("#nc-kind").value;
  openModal(`${kindLabel(kind)} · ${current.date}`, `<div class="nc-report-preview">${reportHtml(kind, current)}</div>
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

/** Shows the review before closing. Blocking items stop the close; warnings need a tick to go ahead. */
function openReview(el, date) {
  openModal(`End of day process · ${date}`, `<div id="nc-review" class="form-grid"><p class="muted span-2">Checking the day…</p></div>`, async (body, close) => {
    const checks = await collectChecks(date);
    const blocking = checks.filter((c) => c.severity === "block");
    const warns = checks.filter((c) => c.severity === "warn");
    const box = body.querySelector("#nc-review");
    box.innerHTML = `
      ${checks.length ? "" : `<p class="span-2"><strong>All checks passed.</strong> Nothing is left open and the cash balances.</p>`}
      <ul class="nc-checks span-2">${checks.map((c, i) => `<li class="nc-check ${c.severity}">
        <div><strong>${c.severity === "block" ? "Must fix" : "Check"}:</strong> ${esc(c.title)}<div class="muted small">${esc(c.detail)}</div></div>
        <div>${c.fix?.page ? `<a class="btn ghost sm" href="#/${c.fix.page}?back=nightclose|${esc(date)}">${icon("arrowLeft")}<span>${esc(c.fix.label)}</span></a>` : c.fix?.report ? `<button class="btn ghost sm" type="button" data-view-report="${i}">${icon("reports")}<span>${esc(c.fix.label)}</span></button>` : ""}</div>
      </li>`).join("")}</ul>
      ${warns.length ? `<label class="check span-2"><input type="checkbox" id="nc-accept" /> <span>I have checked these and want to run the end of day process anyway. They will be recorded with the day.</span></label>` : ""}
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button>
        <button class="btn primary" type="button" id="nc-run">${icon("check")}<span>Run end of day process</span></button></div>`;
    const run = box.querySelector("#nc-run");
    const accept = box.querySelector("#nc-accept");
    const refreshButton = () => { run.disabled = blocking.length > 0 || (warns.length > 0 && !accept?.checked); };
    accept?.addEventListener("change", refreshButton);
    refreshButton();
    box.querySelector("[data-cancel]").addEventListener("click", close);
    box.querySelectorAll("[data-view-report]").forEach((b) => b.addEventListener("click", () => {
      close();
      reportDate = date;
      showTab(el, "report");
    }));
    run.addEventListener("click", async () => {
      run.disabled = true;
      const steps = [
        { label: "Checked the day's open items", state: "done" },
        { label: "Totalling the day's sales, returns and voids, and freezing the day", state: "running" },
        { label: "Saving the day and recording it in the audit log", state: "pending" },
      ];
      const started = Date.now();
      const show = (note = "") => {
        box.innerHTML = `
          <h4 class="span-2">Running the end of day process for ${esc(date)}</h4>
          <ol class="nc-progress span-2">${steps.map((st) => `<li class="nc-step ${st.state}">
            <span class="nc-dot" aria-hidden="true">${st.state === "done" ? "✓" : st.state === "failed" ? "!" : st.state === "running" ? "…" : ""}</span>
            <span>${esc(st.label)}${st.state === "running" ? ` <span class="muted small">· working (${Math.round((Date.now() - started) / 1000)}s)</span>` : ""}</span>
          </li>`).join("")}</ol>
          ${note ? `<p class="span-2 muted small">${esc(note)}</p>` : ""}
          <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Close this window</button></div>`;
        box.querySelector("[data-cancel]").addEventListener("click", close);
      };
      show("The day is being totalled on the server. Keep this window open until it finishes.");
      const timer = setInterval(() => { if (box.isConnected && steps[1].state === "running") show("The day is being totalled on the server. Keep this window open until it finishes."); }, 1000);
      try {
        const warnings = warns.map((c) => c.title);
        const r = await post("/api/till", { action: "nightclose", op: "close", date, warnings }, { secure: true });
        clearInterval(timer);
        steps[1].state = "done";
        steps[2].state = "done";
        show(`Finished. Net ${money(r.summary?.net || 0)} for ${date}.`);
        toast(`${date} closed. Net ${money(r.summary?.net || 0)}.`, "success");
        await refresh(el);
        setTimeout(() => close(), 900);
      } catch (err) {
        clearInterval(timer);
        steps[1].state = "failed";
        steps[2].state = "pending";
        show(`Not closed: ${err.message} Nothing was changed. Fix it and run the process again.`);
        toast(err.message, "error");
      }
    });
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
