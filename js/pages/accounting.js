import { isPostable, ACCOUNT_STATUSES, statusLabel } from "../core.js";
import { reserveJv, writeVoucher, reverseVoucher, numberExistingVouchers, voucherHtml, postWithVoucher, showVoucher, isPastDay } from "../journal.js";
import { billInputHtml, readBillFrom, billRecord, viewBills } from "../bills.js";
import { branding, shopNameFull } from "../branding.js";
import { manageExpenseCategories, expenseCategories } from "../expense-categories.js";
import { periodOf, closedDateCheck, assertPeriodsOpen, setOpenRange, openRange, openRangeText, isOpenMonth } from "../periods.js";
import { onSubmit, onAction, downloadCSV, canAct, fieldError, kpiTone } from "../core.js";
import { printHtml, printReceipt, receiptBlock, previewReceipt } from "../print.js";
import { SERVICE_TYPES, serviceProviders, floatKey } from "../services.js";
import { db, collection, doc, getDoc, getDocs, query, where, orderBy, limit, addDoc, setDoc, updateDoc, deleteDoc, runTransaction, serverTimestamp } from "../firebase.js";
import {
  session, money, esc, icon, toast, openModal, confirmBox, alertBox, canWrite, todayISO, monthStartISO, round2,
  buildJournal, audit, ACCOUNTS, ensureChartOfAccounts, settings, paymentMethod,
} from "../core.js";

// Each tab that was added later lives in its own file under js/accounting/.
import { viewInsights } from "../accounting/insights.js";
import { viewPeriodClose } from "../accounting/period-close.js";
import { viewAuditTrail } from "../accounting/audit-trail.js";
import { viewBudget } from "../accounting/budget.js";
import { viewSegmentMatrix } from "../accounting/segment-matrix.js";
import { viewSearch } from "../accounting/search.js";
import { viewBankRec } from "../accounting/bank-rec.js";
import { viewRecurring } from "../accounting/recurring.js";
import { viewApprovals, approvalThreshold, needsApproval, sendForApproval } from "../accounting/approvals.js";
import { viewAgeing } from "../accounting/ageing.js";
import { viewTaxSummary } from "../accounting/tax-summary.js";
import { viewAttachments } from "../accounting/attachments.js";
import { viewAccountTree } from "../accounting/account-tree.js";
import { viewExport } from "../accounting/report-export.js";
import { viewReceiptShare } from "../accounting/receipt-share.js";
import { viewPurchaseOrders } from "../accounting/purchase-orders.js";
import { viewVoucherHistory } from "../accounting/voucher-history.js";
import { viewEntryTemplates } from "../accounting/entry-templates.js";
import { viewVarianceLog } from "../accounting/variance-log.js";
import { viewExpiryBatches } from "../accounting/expiry-batches.js";
import { viewCustomerLedger } from "../accounting/customer-ledger.js";
import { viewSupplierReturns } from "../accounting/supplier-returns.js";
import { viewOwnerSummary } from "../accounting/owner-summary.js";
import { viewVoucherCounter } from "../accounting/voucher-counter.js";
import { installShortcuts } from "../accounting/shortcuts.js";
import { setDrill, takeDrill } from "../accounting/shared.js";

const TABS = [
  ["overview", "Overview"],
  ["insights", "Insights"],
  ["journal", "Vouchers"],
  ["find", "Find voucher"],
  ["search", "Search"],
  ["segments", "Segments"],
  ["ledger", "General ledger"],
  ["trial", "Trial balance"],
  ["income", "Income statement"],
  ["matrix", "Segment matrix"],
  ["budget", "Budget"],
  ["chart", "Chart of accounts"],
  ["periods", "Periods"],
  ["close", "Close checklist"],
  ["audit", "Audit trail"],
  ["expenses", "Expenses"],
  ["statements", "Statements"],
  ["bank", "Bank reconciliation"],
  ["recurring", "Recurring entries"],
  ["approvals", "Approvals"],
  ["ageing", "Ageing"],
  ["tax", "Tax summary"],
  ["attachments", "Attachments"],
  ["tree", "Account tree"],
  ["export", "Export pack"],
  ["receipt", "Send receipt"],
  ["orders", "Purchase orders"],
  ["history", "Voucher history"],
  ["templates", "Entry templates"],
  ["variance", "Cash variance"],
  ["expiry", "Batch expiry"],
  ["customers", "Customer ledger"],
  ["returns", "Supplier returns"],
  ["owner", "Owner summary"],
  ["counter", "Voucher counter"],
];

const VIEWS = {
  overview: viewOverview, insights: viewInsights, journal: viewJournal, find: viewFind, search: viewSearch, segments: viewSegments,
  ledger: viewLedger, trial: viewTrialBalance, income: viewIncomeStatement, matrix: viewSegmentMatrix, budget: viewBudget,
  chart: viewChart, periods: viewPeriods, close: viewPeriodClose, audit: viewAuditTrail, expenses: viewExpenses, statements: viewStatements,
  bank: viewBankRec, recurring: viewRecurring, approvals: viewApprovals, ageing: viewAgeing, tax: viewTaxSummary,
  attachments: viewAttachments, tree: viewAccountTree, export: viewExport, receipt: viewReceiptShare, orders: viewPurchaseOrders,
  history: viewVoucherHistory, templates: viewEntryTemplates, variance: viewVarianceLog, expiry: viewExpiryBatches,
  customers: viewCustomerLedger, returns: viewSupplierReturns, owner: viewOwnerSummary, counter: viewVoucherCounter,
};

export async function render(el) {
  el.innerHTML = `
    <p class="muted small" id="acc-period">Open for posting: loading…</p>
    <div class="tabs" role="tablist">
      ${TABS.map(([k, l], i) => `<button class="tab ${i === 0 ? "active" : ""}" data-tab="${k}" role="tab">${l}</button>`).join("")}
    </div>
    <div id="acc-body"></div>`;
  const body = el.querySelector("#acc-body");
  const pageTitle = document.getElementById("page-title");
  const pageName = pageTitle?.textContent || "Accounting";

  const go = async (tab) => {
    el.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
    // The header shows the open tab under the page name, in smaller text.
    const tabLabel = TABS.find(([k]) => k === tab)?.[1] || "";
    if (pageTitle) pageTitle.innerHTML = `${esc(pageName)} <span class="topbar-tab">(${esc(tabLabel)})</span>`;
    body.innerHTML = `<div class="skeleton"></div>`;
    await VIEWS[tab](body, go);
  };
  el.querySelector(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab");
    if (b) go(b.dataset.tab);
  });
  // A row in a report (trial balance, income statement) opens the ledger on that account.
  el.onclick = (e) => {
    const row = e.target.closest("[data-drill]");
    if (row && el.contains(row)) { setDrill(row.dataset.drill); go("ledger"); }
  };
  installShortcuts(el, go, TABS.map(([k]) => k), {
    // "n" opens a new manual entry: switch to Vouchers, then press its Manual entry button.
    onQuickEntry: async () => { await go("journal"); el.querySelector("#j-new")?.click(); },
  });
  openRange()
    .then((range) => { const p = el.querySelector("#acc-period"); if (p) p.textContent = `Open for posting: ${openRangeText(range)}`; })
    .catch(() => { const p = el.querySelector("#acc-period"); if (p) p.textContent = "Open for posting: unavailable. Publish the latest firestore.rules."; });
  go("overview");
}

async function loadAccounts() {
  const snap = await getDocs(collection(db, "accounts"));
  return snap.docs.map((d) => ({ code: d.id, ...d.data() })).sort((a, b) => a.code.localeCompare(b.code));
}

/* ───────── Overview ───────── */

const monthKey = (d) => d.slice(0, 7);

async function viewOverview(body, go) {
  body.innerHTML = `<div class="skeleton"></div><div class="skeleton"></div>`;
  const [accounts, jSnap, floatSnap] = await Promise.all([loadAccounts(), getDocs(collection(db, "journal")), getDocs(collection(db, "floats")).catch(() => ({ docs: [] }))]);
  const entries = jSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const expenseAccounts = accounts.filter((a) => a.type === "expense" && isPostable(a));
  const all = accumulate(entries, accounts, "0000-00-00");
  const byCode = Object.fromEntries(all.map((a) => [a.code, a]));
  const balanceOf = (code) => {
    const a = byCode[code];
    if (!a) return 0;
    return a.type === "liability" || a.type === "equity" || a.type === "revenue" ? round2(a.credit - a.debit) : round2(a.debit - a.credit);
  };

  // Revenue and expenses per month, from the journal. Revenue is credit-minus-debit on revenue accounts.
  const perMonth = new Map();
  const monthOf = (k) => perMonth.get(k) || perMonth.set(k, { rev: 0, exp: 0 }).get(k);
  const typeOf = Object.fromEntries(accounts.map((a) => [a.code, a.type]));
  for (const e of entries) {
    const m = monthOf(monthKey(e.date));
    for (const l of e.lines || []) {
      const t = typeOf[l.account];
      if (t === "revenue") m.rev += (l.credit || 0) - (l.debit || 0);
      if (t === "expense") m.exp += (l.debit || 0) - (l.credit || 0);
    }
  }
  const now = new Date();
  const trend = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const m = perMonth.get(k) || { rev: 0, exp: 0 };
    trend.push({ key: k, label: d.toLocaleString("en", { month: "short" }), rev: round2(m.rev), exp: round2(m.exp) });
  }
  const thisMonth = trend[trend.length - 1];
  const tMax = Math.max(1, ...trend.flatMap((t) => [t.rev, t.exp]));

  const totalDr = round2(entries.reduce((s, e) => s + (e.debit || 0), 0));
  const totalCr = round2(entries.reduce((s, e) => s + (e.credit || 0), 0));
  const balanced = Math.abs(totalDr - totalCr) < 0.01;
  const recent = [...entries].sort((a, b) => (b.date || "").localeCompare(a.date || "")).slice(0, 8);

  // Wallet and operator floats: each balance is kept by the sales and top-ups. Their total must match ledger account 1020.
  const floatRows = floatSnap.docs.map((d) => ({ id: d.id, balance: round2(Number(d.data().balance) || 0) }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const floatTotal = round2(floatRows.reduce((s, f) => s + f.balance, 0));
  const ledgerFloat = balanceOf(ACCOUNTS.WALLET_FLOAT);
  const floatName = (id) => id.replace(/^wallet_/, "Wallet · ").replace(/^operator_/, "Operator · ").replace(/_/g, " ");
  const floatOk = Math.abs(floatTotal - ledgerFloat) < 0.01;

  const kpi = (ico, label, value, tone = "") => `
    <article class="card kpi hover-lift kpi-tone-${kpiTone(label)} ${tone}"><div class="kpi-ico">${icon(ico)}</div><div><small>${esc(label)}</small><strong>${esc(value)}</strong></div></article>`;

  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <h3>Accounts overview</h3>
        <span class="badge ${balanced ? "ok" : "danger"}">${balanced ? "Books balance" : "Books out of balance"}</span>
        <div class="grow"></div>
        <button class="btn primary" data-qa="manual">${icon("plus")}<span>Manual entry</span></button>
        <button class="btn ghost" data-qa="expense">${icon("currency")}<span>Record expense</span></button>
        <button class="btn ghost" data-qa="statements">${icon("reports")}<span>Statements</span></button>
      </div>
    </section>
    <section class="kpi-grid">
      ${kpi("currency", "Cash on hand", money(balanceOf(ACCOUNTS.CASH)))}
      ${kpi("accounting", "Bank", money(balanceOf(ACCOUNTS.BANK)))}
      ${kpi("currency", "Mobile wallet float", money(balanceOf(ACCOUNTS.WALLET_FLOAT)))}
      ${kpi("partners", "Customers owe you", money(balanceOf(ACCOUNTS.AR)))}
      ${kpi("inventory", "Stock value", money(balanceOf(ACCOUNTS.INVENTORY)))}
      ${kpi("partners", "You owe suppliers", money(balanceOf(ACCOUNTS.AP)))}
      ${kpi("reports", "Revenue this month", money(thisMonth.rev))}
      ${kpi("reports", "Expenses this month", money(thisMonth.exp))}
      ${kpi("reports", "Profit this month", money(round2(thisMonth.rev - thisMonth.exp)), thisMonth.rev >= thisMonth.exp ? "" : "tone-warn")}
    </section>
    <section class="card">
      <header class="card-head"><h3>Wallet & operator floats</h3><button class="btn primary sm" data-qa="topup">${icon("plus")}<span>Add to float</span></button></header>
      <p class="muted small">Money the shop holds to send to wallets and top up operators. Cash-in and recharge take from these; cash-out adds to them.</p>
      <div class="recent-list">
        ${floatRows.map((f) => `<div class="recent-row"><strong>${esc(floatName(f.id))}</strong><strong class="r ${f.balance < 0 ? "bad-text" : ""}">${money(f.balance)}</strong></div>`).join("")
          || `<p class="muted center">No float yet. Add money to a wallet or operator to start selling these services.</p>`}
      </div>
      <p class="badge ${floatOk ? "ok" : "danger"}">${floatOk ? `Matches ledger account ${ACCOUNTS.WALLET_FLOAT}` : `Differs from ledger ${ACCOUNTS.WALLET_FLOAT} by ${money(Math.abs(floatTotal - ledgerFloat))}`}</p>
    </section>
    <section class="card">
      <header class="card-head"><h3>Last 6 months</h3><span class="muted small"><i class="sw sw-rev"></i> Revenue <i class="sw sw-exp"></i> Expenses</span></header>
      <div class="chart trend">
        ${trend.map((t, i) => `
          <div class="bar-col" title="${esc(t.label)}: revenue ${esc(money(t.rev))}, expenses ${esc(money(t.exp))}">
            <div class="pair">
              <div class="bar rev" style="--h:${Math.max(2, Math.round((t.rev / tMax) * 100))}%; --i:${i}"></div>
              <div class="bar exp" style="--h:${Math.max(2, Math.round((t.exp / tMax) * 100))}%; --i:${i}"></div>
            </div>
            <span class="bar-label">${esc(t.label)}</span>
          </div>`).join("")}
      </div>
    </section>
    <section class="card">
      <header class="card-head"><h3>Latest entries</h3><button class="btn ghost sm" data-qa="journal">View all</button></header>
      <div class="recent-list">
        ${recent.map((e) => `
          <div class="recent-row">
            <div><strong>${esc(e.memo)}</strong><small>${esc(e.date)}${e.ref ? " · " + esc(e.ref) : ""}</small></div>
            <strong class="r">${money(e.debit)}</strong>
          </div>`).join("") || `<p class="muted center">No entries yet. Make a sale or record an expense to see them here.</p>`}
      </div>
    </section>`;

  body.querySelectorAll("[data-qa]").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.qa;
    if (k === "manual") openManualEntry(accounts.filter(isPostable), () => viewOverview(body, go));
    else if (k === "expense") openExpenseForm(expenseAccounts, accounts, () => viewOverview(body, go));
    else if (k === "topup") openFloatTopUp(accounts.filter(isPostable), () => viewOverview(body, go));
    else go(k);
  }));
}

/* Adds money to a wallet or operator float: cash or bank goes into the float, and the journal shows it. */
function openFloatTopUp(accounts, reload) {
  const payMethods = settings.paymentMethods.filter((m) => !m.credit && m.active !== false);
  const kindOpts = [["wallet", "Wallet", settings.walletProviders || []], ["operator", "Operator", settings.rechargeOperators || []]];
  openModal("Add to float", `
    <form id="ftf" class="form-grid">
      <label>Type
        <select name="kind">${kindOpts.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
      </label>
      <label>Provider
        <select name="provider" required>${kindOpts[0][2].map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("")}</select>
      </label>
      <label>Amount<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required /></label>
      <label>Paid from
        <select name="method">${payMethods.map((m) => `<option value="${esc(m.account)}">${esc(m.label)}</option>`).join("")}</select>
      </label>
      <label class="span-2">Note<input name="note" /></label>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">Add to float</button></div>
    </form>`, (body, close) => {
    const kind = body.querySelector('[name="kind"]');
    const prov = body.querySelector('[name="provider"]');
    kind.addEventListener("change", () => {
      const list = kindOpts.find(([k]) => k === kind.value)[2];
      prov.innerHTML = list.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
    });
    body.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(body.querySelector("#ftf"), async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const amount = round2(Number(f.get("amount")) || 0);
      const provider = String(f.get("provider"));
      const method = String(f.get("method"));
      if (!(amount > 0)) return fieldError(e.target, "amount", "Enter an amount above 0");
      const type = String(f.get("kind")) === "operator" ? "recharge" : "cashin";
      const key = floatKey(type, provider);
      try {
        const jvNo = await postWithVoucher(() => runTransaction(db, async (tx) => {
          const ref = doc(db, "floats", key);
          const snap = await tx.get(ref);
          const before = snap.exists() ? Number(snap.data().balance) || 0 : 0;
          const jvNo = await reserveJv(tx);
          tx.set(ref, { balance: round2(before + amount), kind: String(f.get("kind")), provider, updatedAt: serverTimestamp() }, { merge: true });
          writeVoucher(tx, doc(collection(db, "journal")), buildJournal({
            date: todayISO(),
            memo: `Float top-up · ${provider}${f.get("note") ? " · " + f.get("note") : ""}`,
            ref: key,
            lines: [{ account: ACCOUNTS.WALLET_FLOAT, debit: amount }, { account: method, credit: amount }],
          }), jvNo, "float");
          return jvNo;
        }));
        await audit("float.topup", { key, amount });
        toast(`Float updated · ${jvNo}`, "success");
        close();
        reload();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

/* ───────── Journal ───────── */

// Voucher kinds used by the type chips. A reversal is its own kind, whatever it reverses.
const VOUCHER_KINDS = [["all", "All"], ["sale", "Sales"], ["purchase", "Purchases"], ["payment", "Payments"], ["receipt", "Receipts"], ["expense", "Expenses"], ["manual", "Manual"], ["reversal", "Reversals"]];
const voucherKind = (e) => (e.reverses ? "reversal" : e.type || "manual");

// Date range presets for the Vouchers tab, as [from, to] in ISO dates. An empty from means no lower limit.
function rangeFor(key) {
  const t = todayISO();
  const [y, m] = t.split("-").map(Number);
  const pad = (n) => String(n).padStart(2, "0");
  if (key === "month") return [`${y}-${pad(m)}-01`, t];
  if (key === "year") return [`${y}-01-01`, t];
  if (key === "last") {
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    return [`${py}-${pad(pm)}-01`, `${py}-${pad(pm)}-${pad(new Date(py, pm, 0).getDate())}`];
  }
  return ["", t];
}

async function viewJournal(body) {
  const accounts = await loadAccounts();
  const name = (code) => accounts.find((a) => a.code === code)?.name || code;
  const today = todayISO();
  const canEdit = canWrite("accounting");
  const isClosed = await closedDateCheck();
  let byId = new Map();
  let shown = [];
  let kindFilter = "all";
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <h3>Journal vouchers</h3>
        <div class="grow"></div>
        ${canEdit ? `<button class="btn ghost hidden" id="j-number">${icon("sync")}<span>Number existing entries</span></button>` : ""}
        ${canEdit ? `<button class="btn primary" id="j-new">${icon("plus")}<span>Manual entry</span></button>` : ""}
      </div>
      <div class="filter-row">
        <label class="inline">From<input type="date" id="j-from" /></label>
        <label class="inline">To<input type="date" id="j-to" value="${today}" /></label>
        <select id="j-status" aria-label="Status">
          <option value="">All vouchers</option><option value="posted">Posted</option><option value="reversed">Reversed</option><option value="reversal">Reversal vouchers</option>
        </select>
        <input type="search" id="j-q" placeholder="Search JV no, narration, reference, account or amount" aria-label="Search vouchers" />
        <button class="btn ghost sm" id="j-apply">${icon("search")}<span>Search</span></button>
        <button class="btn ghost sm" id="j-clear">Reset</button>
        <button class="btn ghost sm" id="j-csv">${icon("download")}<span>CSV</span></button>
      </div>
      <div class="chips" id="j-range" role="group" aria-label="Date range">
        <button class="chip sub" data-range="month" type="button">This month</button>
        <button class="chip sub" data-range="last" type="button">Last month</button>
        <button class="chip sub" data-range="year" type="button">This year</button>
        <button class="chip sub" data-range="all" type="button">All time</button>
      </div>
      <div class="chips" id="j-type" role="group" aria-label="Voucher type"></div>
      <div class="kpi-grid journal-kpis" id="j-kpi"></div>
      <p class="muted small" id="j-info">Tap a voucher to see its lines. Use View to print it.</p>
      <div class="table-wrap" id="j-table"></div>
    </section>`;

  const statusBadge = (e) => {
    if (e.status === "reversed") return `<span class="badge danger">Reversed by ${esc(e.reversedBy)}</span>`;
    if (e.reverses) return `<span class="badge warn">Reversal of ${esc(e.reverses)}</span>`;
    return `<span class="badge ok">Posted</span>`;
  };

  // Type chips show how many vouchers of each kind match the search, so the register can be narrowed at a glance.
  const renderKinds = (counts) => {
    body.querySelector("#j-type").innerHTML = VOUCHER_KINDS
      .filter(([k]) => k === "all" || counts[k])
      .map(([k, l]) => `<button class="chip sub ${k === kindFilter ? "active" : ""}" data-kind="${k}" type="button">${l} <span class="muted">${counts[k] || 0}</span></button>`).join("");
  };

  // The books check: total debits against total credits of the vouchers shown. A difference is flagged in red.
  const renderSummary = (list) => {
    const lineSum = (key) => list.reduce((s, e) => s + (e.lines || []).reduce((a, l) => a + (Number(l[key]) || 0), 0), 0);
    const dr = lineSum("debit");
    const cr = lineSum("credit");
    const diff = round2(dr - cr);
    const reversed = list.filter((e) => e.status === "reversed").length;
    body.querySelector("#j-kpi").innerHTML = `
      <div class="kpi"><div><small>Vouchers shown</small><strong>${list.length}</strong></div></div>
      <div class="kpi"><div><small>Total debit</small><strong>${money(dr)}</strong></div></div>
      <div class="kpi"><div><small>Total credit</small><strong>${money(cr)}</strong></div></div>
      <div class="kpi"><div><small>Reversed</small><strong>${reversed}</strong></div></div>
      <div class="kpi"><div><small>Books check</small><strong class="${diff ? "danger-text" : ""}">${diff ? `Out by ${money(Math.abs(diff))}` : "Balanced"}</strong></div></div>`;
  };

  const load = async () => {
    const from = body.querySelector("#j-from").value;
    const to = body.querySelector("#j-to").value || today;
    const q = body.querySelector("#j-q").value.trim().toLowerCase();
    const status = body.querySelector("#j-status").value;
    body.querySelector("#j-table").innerHTML = `<div class="skeleton"></div>`;
    const snap = from
      ? await getDocs(query(collection(db, "journal"), where("date", ">=", from), where("date", "<=", to), orderBy("date", "desc"), limit(500)))
      : await getDocs(query(collection(db, "journal"), where("date", "<=", to), orderBy("date", "desc"), limit(200)));
    const all = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    byId = new Map(all.map((e) => [e.id, e]));
    const unnumbered = all.filter((e) => !e.jvNo).length;
    if (canEdit) body.querySelector("#j-number")?.classList.toggle("hidden", !unnumbered);
    const base = all
      .filter((e) => !status || (status === "reversal" ? !!e.reverses : e.status === status))
      .filter((e) => !q || [e.jvNo, e.memo, e.ref, e.by, ...(e.lines || []).map((l) => `${l.account} ${name(l.account)} ${l.debit || ""} ${l.credit || ""}`)]
        .some((v) => String(v || "").toLowerCase().includes(q)))
      .sort((a, b) => String(b.jvNo || "").localeCompare(String(a.jvNo || "")) || String(b.date).localeCompare(String(a.date)));
    const counts = Object.fromEntries(VOUCHER_KINDS.map(([k]) => [k, 0]));
    base.forEach((e) => { counts.all++; counts[voucherKind(e)] = (counts[voucherKind(e)] || 0) + 1; });
    shown = base.filter((e) => kindFilter === "all" || voucherKind(e) === kindFilter);
    renderKinds(counts);
    renderSummary(shown);
    body.querySelector("#j-info").textContent = `${shown.length} voucher${shown.length === 1 ? "" : "s"}${from ? ` from ${from}` : ""} to ${to}.${unnumbered ? ` ${unnumbered} entr${unnumbered === 1 ? "y has" : "ies have"} no JV number yet.` : ""}`;
    body.querySelector("#j-table").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>JV no.</th><th>Date</th><th>Narration</th><th>Ref</th><th class="r">Debit</th><th class="r">Credit</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${shown.slice(0, 300).map((e) => `
            <tr class="expandable ${e.status === "reversed" ? "row-reversed" : e.reverses ? "row-reversal" : ""}" data-jid="${esc(e.id)}">
              <td data-label="JV no."><strong>${esc(e.jvNo || "—")}</strong></td>
              <td data-label="Date">${esc(e.date)}</td><td data-label="Narration">${esc(e.memo)}</td><td data-label="Ref">${esc(e.ref || "")}</td>
              <td data-label="Debit" class="r">${money(e.debit)}</td><td data-label="Credit" class="r">${money(e.credit)}</td>
              <td data-label="Status">${statusBadge(e)}</td>
              <td class="actions">
                <button class="icon-btn sm" data-view="${esc(e.id)}" aria-label="View ${esc(e.jvNo || "entry")}">${icon("search")}</button>
                ${e.jvNo ? `<button class="btn ghost sm" data-tab="${esc(e.jvNo)}" type="button">Open</button>` : ""}
                ${e.ref && e.type === "sale" ? `<button class="btn ghost sm" data-receipt="${esc(e.ref)}" type="button">Receipt</button>` : ""}
                ${canEdit && e.jvNo && !e.reverses && e.status !== "reversed" && !isClosed(e.date)
                  ? `<button class="btn ghost sm" data-reverse="${esc(e.id)}">Reverse</button>`
                  : isClosed(e.date) ? `<span class="badge">Period closed</span>` : ""}
                ${canAct("accounting", "delete") && !isClosed(e.date) ? `<button class="btn ghost sm danger-text" data-delete-jv="${esc(e.id)}">Delete</button>` : ""}
              </td>
            </tr>
            <tr class="detail hidden" data-detail="${esc(e.id)}"><td colspan="8">
              <table class="mini">${(e.lines || []).map((l) => `<tr><td>${esc(l.account)} · ${esc(name(l.account))}${l.seg?.t0 ? ` <span class="muted small">[${esc(l.seg.t0)}${l.seg.t1 ? ` / ${esc(l.seg.t1)}` : ""}]</span>` : ""}</td><td class="r">${l.debit ? money(l.debit) : ""}</td><td class="r">${l.credit ? money(l.credit) : ""}</td></tr>`).join("")}</table>
            </td></tr>`).join("") || `<tr><td colspan="8" class="muted center">No vouchers match.</td></tr>`}
        </tbody>
      </table>`;
  };

  body.querySelector("#j-table").addEventListener("click", (e) => {
    const tab = e.target.closest("[data-tab]");
    if (tab) return showVoucher(tab.dataset.tab);
    const rc = e.target.closest("[data-receipt]");
    if (rc) return showReceiptFor(rc.dataset.receipt);
    const view = e.target.closest("[data-view]");
    if (view) return openVoucher(byId.get(view.dataset.view), name, () => load());
    const rev = e.target.closest("[data-reverse]");
    if (rev) return openReverse(byId.get(rev.dataset.reverse), () => load());
    const del = e.target.closest("[data-delete-jv]");
    if (del) return deleteVoucher(byId.get(del.dataset.deleteJv), () => load());
    if (e.target.closest("button, a")) return;
    const tr = e.target.closest(".expandable");
    if (tr) body.querySelector(`[data-detail="${CSS.escape(tr.dataset.jid)}"]`)?.classList.toggle("hidden");
  });
  body.querySelector("#j-apply").addEventListener("click", load);
  body.querySelector("#j-status").addEventListener("change", load);
  body.querySelector("#j-q").addEventListener("keydown", (e) => { if (e.key === "Enter") load(); });
  body.querySelector("#j-type").addEventListener("click", (e) => {
    const b = e.target.closest("[data-kind]");
    if (!b) return;
    kindFilter = b.dataset.kind;
    load();
  });
  const clearRangeChips = () => body.querySelectorAll("#j-range .chip").forEach((c) => c.classList.remove("active"));
  body.querySelector("#j-range").addEventListener("click", (e) => {
    const b = e.target.closest("[data-range]");
    if (!b) return;
    const [from, to] = rangeFor(b.dataset.range);
    body.querySelector("#j-from").value = from;
    body.querySelector("#j-to").value = to;
    body.querySelectorAll("#j-range .chip").forEach((c) => c.classList.toggle("active", c === b));
    load();
  });
  body.querySelector("#j-from").addEventListener("change", clearRangeChips);
  body.querySelector("#j-to").addEventListener("change", clearRangeChips);
  body.querySelector("#j-clear").addEventListener("click", () => {
    body.querySelector("#j-from").value = ""; body.querySelector("#j-to").value = today;
    body.querySelector("#j-q").value = ""; body.querySelector("#j-status").value = "";
    kindFilter = "all"; clearRangeChips(); load();
  });
  body.querySelector("#j-csv").addEventListener("click", () => {
    const rows = [["JV no.", "Date", "Narration", "Ref", "Status", "Account", "Account name", "Debit", "Credit"]];
    shown.forEach((e) => (e.lines || []).forEach((l) => rows.push([e.jvNo || "", e.date, e.memo, e.ref || "", e.status || "posted", l.account, name(l.account), l.debit || 0, l.credit || 0])));
    downloadCSV(`vouchers-${todayISO()}.csv`, rows);
  });
  body.querySelector("#j-new")?.addEventListener("click", () => openManualEntry(accounts, () => viewJournal(body)));
  onAction(body.querySelector("#j-number"), async () => {
    const n = await numberExistingVouchers();
    toast(n ? `${n} entries numbered` : "Nothing to number", "success");
    load();
  });
  load();
}

// Printable voucher, shown in a dialog first.
// Admin only: removes a voucher from the journal (for example a test posting). Stock, balances on sales and
// other records are not changed, so use it for test data or a voucher entered by mistake.
async function deleteVoucher(v, reload) {
  if (!v) return;
  const ok = await confirmBox(`Delete voucher ${v.jvNo || "(no number)"}? It is removed from the journal and every report. Stock and sales are not changed.`, { title: "Delete voucher", confirmText: "Delete", tone: "error" });
  if (!ok) return;
  try {
    await deleteDoc(doc(db, "journal", v.id));
  } catch (err) {
    return toast(err?.code === "permission-denied" ? "Only an administrator can delete a voucher." : err.message || "Could not delete.", "error");
  }
  await audit("journal.delete", { jvNo: v.jvNo || "", amount: v.debit || v.credit || 0, memo: v.memo || "" });
  toast("Voucher deleted", "info");
  reload();
}

// Opens the thermal receipt of the sale that carries this invoice number (from a voucher's reference).
async function showReceiptFor(invoiceNo) {
  try {
    const snap = await getDocs(query(collection(db, "sales"), where("invoiceNo", "==", invoiceNo), limit(1)));
    if (snap.empty) return toast(`No sale found for ${invoiceNo}.`, "error");
    previewReceipt({ id: snap.docs[0].id, ...snap.docs[0].data() }, "thermal");
  } catch (err) {
    toast(err.message, "error");
  }
}

function openVoucher(v, name, reload) {
  if (!v) return;
  const html = voucherHtml(v, {
    shop: shopNameFull(settings), address: settings.shopAddress || "", phone: settings.shopPhone || "", logo: branding.logoUrl || "", tax: settings.taxNumber || "", by: session.name || "", accountName: name,
  });
  openModal(v.jvNo ? `Voucher ${v.jvNo}` : "Voucher", `<div class="jv-view">${html}</div>
    ${v.ref ? `<div class="form-actions"><button class="btn ghost" id="jv-receipt" type="button">Show receipt ${esc(v.ref)}</button></div><div id="jv-receipt-box"></div>` : ""}
    <div class="form-actions"><button class="btn ghost" data-cancel>Close</button><button class="btn primary" id="jv-print">${icon("print")}<span>Print</span></button></div>`,
  (body, close) => {
    body.querySelector("[data-cancel]").addEventListener("click", close);
    body.querySelector("#jv-print").addEventListener("click", () => printHtml(`Journal voucher ${v.jvNo || ""}`, html));
    // The receipt is rebuilt from the sale that carries this invoice number, so it always matches the sale.
    body.querySelector("#jv-receipt")?.addEventListener("click", async () => {
      const box = body.querySelector("#jv-receipt-box");
      box.innerHTML = `<div class="skeleton"></div>`;
      try {
        const snap = await getDocs(query(collection(db, "sales"), where("invoiceNo", "==", v.ref), limit(1)));
        if (snap.empty) { box.innerHTML = `<p class="muted small">No sale found for ${esc(v.ref)}.</p>`; return; }
        const sale = { id: snap.docs[0].id, ...snap.docs[0].data() };
        box.innerHTML = `${receiptBlock(sale)}<div class="form-actions"><button class="btn primary" id="rc-print" type="button">${icon("print")}<span>Print receipt</span></button></div>`;
        body.querySelector("#rc-print").addEventListener("click", () => printReceipt(sale, "thermal"));
      } catch (err) {
        box.innerHTML = `<p class="muted small">The receipt could not be loaded: ${esc(err.message)}</p>`;
      }
    });
  });
}

// A reversal is a new voucher with its own number. The original is kept, marked reversed.
function openReverse(v, reload) {
  if (!v) return;
  openModal(`Reverse ${v.jvNo}`, `
    <form id="rv" class="form-grid">
      <p class="span-2 muted small">A reversal posts a new voucher with its own JV number that cancels ${esc(v.jvNo)}. Nothing is deleted; both vouchers stay in the books.</p>
      <label class="span-2">Reason<input name="reason" maxlength="120" placeholder="e.g. wrong account, duplicate" /></label>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn danger" type="submit">Post reversal</button></div>
    </form>`, (body, close) => {
    body.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(body.querySelector("#rv"), async (e) => {
      e.preventDefault();
      const jvNo = await postWithVoucher(() => reverseVoucher(v.id, String(new FormData(e.target).get("reason") || "").trim()));
      toast(`Reversed. New voucher ${jvNo}`, "success");
      close();
      reload();
    });
  });
}

// A small line of the running balance, so the direction of an account is visible at a glance.
function balanceTrend(values, opening) {
  if (values.length < 2) return "";
  const pts = [opening, ...values];
  const min = Math.min(...pts);
  const span = Math.max(...pts) - min || 1;
  const w = 600, h = 80;
  const xy = pts.map((v, i) => `${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 4 - ((v - min) / span) * (h - 8)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Running balance trend">
    <polyline points="${xy.join(" ")}" fill="none" style="stroke:var(--brand)" stroke-width="2" vector-effect="non-scaling-stroke" /></svg>`;
}

async function viewLedger(body) {
  const accounts = await loadAccounts();
  const today = todayISO();
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>General ledger</h3></div>
      <p class="muted small">Every voucher line for one account, in date order, with the running balance. Debit balances show as Dr, credit balances as Cr.</p>
      <div class="filter-row">
        <label class="inline">Account<select id="g-acc">${accounts.map((a) => `<option value="${esc(a.code)}">${esc(a.code)} · ${esc(a.name)}</option>`).join("")}</select></label>
        <label class="inline">From<input type="date" id="g-from" value="${today.slice(0, 4)}-01-01" /></label>
        <label class="inline">To<input type="date" id="g-to" value="${today}" /></label>
        <button class="btn ghost sm" id="g-apply">${icon("search")}<span>Show</span></button>
        <button class="btn ghost sm" id="g-csv">${icon("download")}<span>CSV</span></button>
      </div>
      <div class="kpi-grid journal-kpis" id="g-kpi"></div>
      <div id="g-trend"></div>
      <div class="table-wrap" id="g-out"></div>
    </section>`;
  const name = (code) => accounts.find((a) => a.code === code)?.name || code;
  const bal = (x) => `${money(Math.abs(x))} ${x >= 0 ? "Dr" : "Cr"}`;
  let table = [];
  let byId = new Map();

  const load = async () => {
    const code = body.querySelector("#g-acc").value;
    const from = body.querySelector("#g-from").value || "0000-01-01";
    const to = body.querySelector("#g-to").value || today;
    body.querySelector("#g-out").innerHTML = `<div class="skeleton"></div>`;
    const snap = await getDocs(query(collection(db, "journal"), where("date", "<=", to), orderBy("date", "asc")));
    byId = new Map(snap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
    let opening = 0;
    const lines = [];
    for (const e of byId.values()) {
      for (const l of e.lines || []) {
        if (l.account !== code) continue;
        const amt = (Number(l.debit) || 0) - (Number(l.credit) || 0);
        if (e.date < from) opening += amt;
        else lines.push({ id: e.id, date: e.date, jvNo: e.jvNo || "", memo: e.memo, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, amt });
      }
    }
    let run = opening, dr = 0, cr = 0;
    table = lines.map((r) => { run += r.amt; dr += r.debit; cr += r.credit; return { ...r, running: run }; });
    body.querySelector("#g-out").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>Date</th><th>JV no.</th><th>Narration</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th></tr></thead>
        <tbody>
          <tr class="muted"><td colspan="5"><strong>Opening balance</strong> ${from === "0000-01-01" ? "" : `before ${esc(from)}`}</td><td class="r">${bal(opening)}</td></tr>
          ${table.map((r) => `<tr>
              <td data-label="Date">${esc(r.date)}</td>
              <td data-label="JV no."><button class="link-btn" data-gview="${esc(r.id)}">${esc(r.jvNo || "—")}</button></td>
              <td data-label="Narration">${esc(r.memo)}</td>
              <td data-label="Debit" class="r">${r.debit ? money(r.debit) : ""}</td>
              <td data-label="Credit" class="r">${r.credit ? money(r.credit) : ""}</td>
              <td data-label="Balance" class="r">${bal(r.running)}</td></tr>`).join("")
            || `<tr><td colspan="6" class="muted center">No lines for ${esc(code)} in this period.</td></tr>`}
        </tbody>
        <tfoot><tr><th colspan="3">Period total · ${esc(code)} ${esc(name(code))}</th><th class="r">${money(dr)}</th><th class="r">${money(cr)}</th><th class="r">${bal(run)}</th></tr></tfoot>
      </table>`;
    body.querySelector("#g-out").dataset.acc = code;
    body.querySelector("#g-kpi").innerHTML = `
      <div class="kpi"><div><small>Opening balance</small><strong>${bal(opening)}</strong></div></div>
      <div class="kpi"><div><small>Debits</small><strong>${money(dr)}</strong></div></div>
      <div class="kpi"><div><small>Credits</small><strong>${money(cr)}</strong></div></div>
      <div class="kpi"><div><small>Closing balance</small><strong>${bal(run)}</strong></div></div>
      <div class="kpi"><div><small>Lines in period</small><strong>${table.length}</strong></div></div>`;
    body.querySelector("#g-trend").innerHTML = table.length > 1
      ? `<p class="muted small">Running balance trend</p>${balanceTrend(table.map((r) => r.running), opening)}` : "";
  };

  body.querySelector("#g-apply").addEventListener("click", load);
  body.querySelector("#g-out").addEventListener("click", (e) => {
    const b = e.target.closest("[data-gview]");
    if (b) openVoucher(byId.get(b.dataset.gview), name, () => {});
  });
  body.querySelector("#g-csv").addEventListener("click", () => {
    const code = body.querySelector("#g-acc").value;
    const rows = [["Date", "JV no.", "Narration", "Debit", "Credit", "Balance"]];
    table.forEach((r) => rows.push([r.date, r.jvNo, r.memo, r.debit, r.credit, r.running]));
    downloadCSV(`ledger-${code}-${todayISO()}.csv`, rows);
  });
  // Opened from a report row: start on that account.
  const drilled = takeDrill();
  if (drilled) body.querySelector("#g-acc").value = drilled;
  load();
}

async function openManualEntry(accounts, reload) {
  const opts = accounts.filter(isPostable).map((a) => `<option value="${esc(a.code)}">${esc(a.code)} · ${esc(a.name)}</option>`).join("");
  const { t0, t1 } = await loadSegments();
  const accountOf = new Map(accounts.map((a) => [a.code, a]));
  const segOpt = (s) => `<option value="${esc(s.code)}">${esc(s.code)} · ${esc(s.name)}</option>`;
  const t0Opts = t0.map(segOpt).join("");
  const t1For = (parent) => t1.filter((s) => s.parent === parent).map(segOpt).join("");
  const rowHtml = () => `
    <div class="jl-row">
      <select data-k="account" aria-label="Account"><option value="">Account…</option>${opts}</select>
      <input data-k="debit" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Debit" aria-label="Debit" />
      <input data-k="credit" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Credit" aria-label="Credit" />
      <button type="button" class="icon-btn sm hover-danger" data-rm aria-label="Remove line">${icon("x")}</button>
      <div class="jl-seg">
        <select data-k="t0" aria-label="Segment T0"><option value="">T0 segment…</option>${t0Opts}</select>
        <select data-k="t1" aria-label="Segment T1"><option value="">T1 segment…</option></select>
      </div>
    </div>`;

  openModal("Manual journal entry", `
    <form id="me" class="form-grid">
      <label>Date<input name="date" type="date" value="" required /></label>
      <p class="span-2 muted small" id="me-period">Checking period…</p>
      <label>Reference<input name="ref" placeholder="Optional" /></label>
      <label class="span-2">Memo<input name="memo" required /></label>
    </form>
    <div id="jl">${rowHtml()}${rowHtml()}</div>
    <div class="row-between">
      <button class="btn ghost sm" type="button" id="jl-add">${icon("plus")}<span>Add line</span></button>
      <span id="jl-bal" class="badge">Debit 0 · Credit 0</span>
    </div>
    <div class="form-actions">
      <button class="btn ghost" type="button" data-cancel>Cancel</button>
      <button class="btn primary" type="button" id="me-save">Post entry</button>
    </div>`, (body, close) => {
    const jl = body.querySelector("#jl");
    const badge = body.querySelector("#jl-bal");
    const recalc = () => {
      let d = 0, c = 0;
      jl.querySelectorAll(".jl-row").forEach((r) => {
        d += Number(r.querySelector('[data-k="debit"]').value) || 0;
        c += Number(r.querySelector('[data-k="credit"]').value) || 0;
      });
      d = round2(d); c = round2(c);
      const ok = Math.abs(d - c) < 0.005 && d > 0;
      badge.textContent = ok ? `Balanced · ${money(d)}` : `Out by ${money(Math.abs(d - c))}`;
      badge.className = `badge ${ok ? "ok" : "danger"}`;
    };
    jl.addEventListener("input", recalc);
    // Choosing a T0 fills the T1 choices with the sub-segments under it.
    jl.addEventListener("change", (e) => {
      if (!e.target.matches('[data-k="t0"]')) return;
      e.target.closest(".jl-row").querySelector('[data-k="t1"]').innerHTML = `<option value="">T1 segment…</option>${t1For(e.target.value)}`;
    });

    // Shows which period the date falls in, and whether it is open for posting.
    const dateIn = body.querySelector('#me [name="date"]');
    const periodLine = body.querySelector("#me-period");
    // With no date chosen, the form shows the period entries will go to by default: the current month if it is open,
    // otherwise the first open month.
    const showPeriod = async () => {
      try {
        const range = await openRange();
        const thisMonth = todayISO().slice(0, 7);
        const key = dateIn.value ? periodOf(dateIn.value) : (isOpenMonth(thisMonth, range) ? thisMonth : (range?.from || thisMonth));
        const open = isOpenMonth(key, range);
        const prefix = dateIn.value ? "Period" : "Default period";
        periodLine.textContent = `${prefix} ${key}: ${open ? "open for posting" : "closed. Entries cannot be dated in this period."}`;
        periodLine.style.color = open ? "" : "var(--danger, #b91c1c)";
      } catch {
        periodLine.textContent = "Period: could not be checked.";
      }
    };
    dateIn.addEventListener("input", showPeriod);
    dateIn.addEventListener("change", showPeriod);
    showPeriod();

    body.querySelector("#jl-add").addEventListener("click", () => {
      jl.insertAdjacentHTML("beforeend", rowHtml());
    });
    jl.addEventListener("click", (e) => {
      const b = e.target.closest("[data-rm]");
      if (b && jl.querySelectorAll(".jl-row").length > 2) { b.closest(".jl-row").remove(); recalc(); }
    });
    body.querySelector("[data-cancel]").addEventListener("click", close);
    onAction(body.querySelector("#me-save"), async () => {
      const f = new FormData(body.querySelector("#me"));
      if (!String(f.get("date") || "")) { toast("Choose a date for the entry.", "error"); return; }
      const lines = [...jl.querySelectorAll(".jl-row")].map((r) => {
        const t0v = r.querySelector('[data-k="t0"]').value;
        const t1v = r.querySelector('[data-k="t1"]').value;
        return {
          account: r.querySelector('[data-k="account"]').value,
          debit: Number(r.querySelector('[data-k="debit"]').value) || 0,
          credit: Number(r.querySelector('[data-k="credit"]').value) || 0,
          ...(t0v ? { seg: { t0: t0v, ...(t1v ? { t1: t1v } : {}) } } : {}),
        };
      }).filter((l) => l.account);
      try {
        // Mandatory segments are set per account in the Chart of accounts: a line to a marked account needs that segment.
        for (const l of lines.filter((x) => x.debit || x.credit)) {
          const acc = accountOf.get(l.account);
          if (acc?.segT0Required && !l.seg?.t0) throw new Error(`Choose a T0 segment on the line for ${l.account} · ${acc.name}.`);
          if (acc?.segT1Required && !l.seg?.t1) throw new Error(`Choose a T1 segment on the line for ${l.account} · ${acc.name}.`);
        }
        const journal = buildJournal({ date: String(f.get("date")), memo: String(f.get("memo")), ref: String(f.get("ref") || ""), lines });
        // Above the approval threshold, staff without Accounting edit rights send the entry to an approver instead of posting it.
        if (needsApproval(journal.debit, await approvalThreshold())) {
          await sendForApproval({ date: journal.date, memo: journal.memo, ref: journal.ref || "", lines, amount: journal.debit });
          toast("Sent for approval. An approver will post it.", "info");
          close();
          reload();
          return;
        }
        const jvNo = await postWithVoucher(() => runTransaction(db, async (tx) => {
          await assertPeriodsOpen([journal.date], (r) => tx.get(r));
          const jvNo = await reserveJv(tx);
          writeVoucher(tx, doc(collection(db, "journal")), journal, jvNo, "manual");
          return jvNo;
        }));
        await audit("journal.manual", { memo: journal.memo, amount: journal.debit });
        toast(`Entry posted · ${jvNo}`, "success");
        close();
        reload();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

/* ───────── Segments ───────── */

// T0 is a department; T1 is a sub-segment under one T0. The rules say which levels are mandatory on income and expense lines.
async function loadSegments() {
  const [snap, rulesSnap] = await Promise.all([
    getDocs(collection(db, "segments")),
    getDoc(doc(db, "settings", "segments")).catch(() => null),
  ]);
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));
  const r = rulesSnap?.exists() ? rulesSnap.data() : {};
  return {
    list,
    t0: list.filter((s) => s.level === 0),
    t1: list.filter((s) => s.level === 1),
    rules: { t0Required: !!r.t0Required, t1Required: !!r.t1Required },
  };
}

async function viewSegments(body) {
  const canEdit = canWrite("accounting") || session.role === "admin";
  const { list, t0 } = await loadSegments();
  const t0Opts = t0.map((s) => `<option value="${esc(s.code)}">${esc(s.code)} · ${esc(s.name)}</option>`).join("");
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Segments</h3></div>
      <p class="muted small">T0 is a department. T1 is a sub-segment under one T0, for example T0 "Food" with T1 "Breakfast". Manual entries carry the segments on each income and expense line, and the income statement can be filtered by them.</p>
      ${canEdit ? `
      <form id="sg-form" class="form-grid">
        <label>Level<select name="level"><option value="0">T0 · Department</option><option value="1">T1 · Sub-segment</option></select></label>
        <label>Code<input name="code" required placeholder="e.g. T0-01" autocomplete="off" /></label>
        <label class="span-2">Name<input name="name" required autocomplete="off" /></label>
        <label class="span-2" id="sg-parent-wrap" hidden>Under T0<select name="parent">${t0Opts}</select></label>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("plus")}<span>Add segment</span></button></div>
      </form>` : ""}
      <div class="table-wrap">
        <table class="stack-mobile">
          <thead><tr><th>Code</th><th>Name</th><th>Level</th><th>Under</th><th></th></tr></thead>
          <tbody>
            ${list.map((s) => `
              <tr>
                <td data-label="Code"><strong>${esc(s.code)}</strong></td>
                <td data-label="Name">${esc(s.name)}</td>
                <td data-label="Level">${s.level === 0 ? "T0 · Department" : "T1 · Sub-segment"}</td>
                <td data-label="Under">${esc(s.parent || "—")}</td>
                <td class="actions">${canEdit ? `<button class="btn ghost sm danger-text" data-del="${esc(s.id)}" type="button">Delete</button>` : ""}</td>
              </tr>`).join("") || `<tr><td colspan="5" class="muted center">No segments yet.</td></tr>`}
          </tbody>
        </table>
      </div>
    </section>`;
  if (!canEdit) return;

  const form = body.querySelector("#sg-form");
  form.level.addEventListener("change", () => { form.parent.closest("label").hidden = form.level.value === "0"; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const code = String(f.code || "").trim().toUpperCase();
    const level = Number(f.level);
    try {
      if (!code) throw new Error("Enter a code.");
      if (list.some((s) => s.code === code)) throw new Error(`Code ${code} already exists.`);
      if (level === 1 && !f.parent) throw new Error("Choose the T0 this sub-segment belongs to.");
      await setDoc(doc(db, "segments", code), { code, name: String(f.name || "").trim(), level, parent: level === 1 ? String(f.parent) : "" });
      await audit("segment.add", { code, level });
      toast(`Segment ${code} added`, "success");
      viewSegments(body);
    } catch (err) {
      toast(err.message, "error");
    }
  });
  body.querySelector(".table-wrap").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-del]");
    if (!b) return;
    const seg = list.find((s) => s.id === b.dataset.del);
    if (seg?.level === 0 && list.some((s) => s.parent === seg.code)) {
      return toast(`Delete the T1 segments under ${seg.code} first.`, "error");
    }
    if (!(await confirmBox(`Delete segment ${seg?.code}? Existing vouchers keep the code they were posted with.`, { title: "Delete segment", confirmText: "Delete", tone: "error" }))) return;
    try {
      await deleteDoc(doc(db, "segments", b.dataset.del));
      await audit("segment.delete", { code: seg?.code });
      viewSegments(body);
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

/* ───────── Find a voucher ───────── */

// Its own tab: finds one voucher by its number, reference, narration, account, amount, type, status or date.
// Typing just a number finds it by number, so "6" finds JV-000006.
async function viewFind(body) {
  const accounts = await loadAccounts();
  const name = (code) => accounts.find((a) => a.code === code)?.name || code;
  const accountOpts = accounts.filter(isPostable).map((a) => `<option value="${esc(a.code)}">${esc(a.code)} · ${esc(a.name)}</option>`).join("");
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Find a voucher</h3></div>
      <form id="f-form" class="form-grid">
        <label>JV number<input name="jv" placeholder="e.g. 6 or JV-000006" autocomplete="off" /></label>
        <label>Reference<input name="ref" placeholder="e.g. INV-000003" autocomplete="off" /></label>
        <label class="span-2">Narration contains<input name="memo" autocomplete="off" /></label>
        <label>Account<select name="account"><option value="">Any account</option>${accountOpts}</select></label>
        <label>Amount<input name="amount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Any" /></label>
        <label>From<input name="from" type="date" /></label>
        <label>To<input name="to" type="date" value="${todayISO()}" /></label>
        <label>Type<select name="type">
          <option value="">Any type</option><option value="sale">Sales</option><option value="purchase">Purchase</option><option value="payment">Payment</option>
          <option value="receipt">Receipt</option><option value="expense">Expense</option><option value="float">Float top-up</option>
          <option value="stock">Stock movement</option><option value="manual">Manual entry</option><option value="reversal">Reversal</option>
        </select></label>
        <label>Status<select name="status"><option value="">Any status</option><option value="posted">Posted</option><option value="reversed">Reversed</option></select></label>
        <div class="form-actions span-2">
          <button class="btn ghost" type="reset" id="f-reset">Reset</button>
          <button class="btn ghost" type="button" id="f-csv">${icon("download")}<span>CSV</span></button>
          <button class="btn primary" type="submit">${icon("search")}<span>Search</span></button>
        </div>
      </form>
      <p class="muted small" id="f-info"></p>
      <div class="table-wrap" id="f-table"></div>
    </section>`;

  let byId = new Map();
  let lastFound = [];
  const run = async () => {
    const f = Object.fromEntries(new FormData(body.querySelector("#f-form")));
    const to = f.to || todayISO();
    body.querySelector("#f-table").innerHTML = `<div class="skeleton"></div>`;
    const snap = f.from
      ? await getDocs(query(collection(db, "journal"), where("date", ">=", f.from), where("date", "<=", to), orderBy("date", "desc"), limit(500)))
      : await getDocs(query(collection(db, "journal"), where("date", "<=", to), orderBy("date", "desc"), limit(500)));
    const all = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    byId = new Map(all.map((e) => [e.id, e]));

    const jv = String(f.jv || "").trim().toLowerCase();
    const jvNum = /^\d+$/.test(jv) ? Number(jv) : null;
    const ref = String(f.ref || "").trim().toLowerCase();
    const memo = String(f.memo || "").trim().toLowerCase();
    const amount = f.amount !== "" && f.amount != null ? Number(f.amount) : null;
    const amountMatch = (e) => (e.lines || []).some((l) => Math.abs((Number(l.debit) || 0) - amount) < 0.005 || Math.abs((Number(l.credit) || 0) - amount) < 0.005)
      || Math.abs((Number(e.debit) || 0) - amount) < 0.005;

    const found = all
      .filter((e) => !jv || (jvNum !== null
        ? Number(String(e.jvNo || "").replace(/\D/g, "")) === jvNum
        : String(e.jvNo || "").toLowerCase().includes(jv)))
      .filter((e) => !ref || String(e.ref || "").toLowerCase().includes(ref))
      .filter((e) => !memo || String(e.memo || "").toLowerCase().includes(memo))
      .filter((e) => !f.account || (e.lines || []).some((l) => l.account === f.account))
      .filter((e) => amount === null || amountMatch(e))
      .filter((e) => !f.type || e.type === f.type)
      .filter((e) => !f.status || e.status === f.status)
      .sort((a, b) => (Number(String(b.jvNo || "").replace(/\D/g, "")) - Number(String(a.jvNo || "").replace(/\D/g, ""))) || String(b.date).localeCompare(String(a.date)));

    lastFound = found;
    const total = found.reduce((s, e) => s + (Number(e.debit) || 0), 0);
    const reversed = found.filter((e) => e.status === "reversed").length;
    body.querySelector("#f-info").textContent = `${found.length} voucher${found.length === 1 ? "" : "s"} found · total ${money(total)}${reversed ? ` · ${reversed} reversed` : ""}${found.length >= 500 ? " (only the first 500 are searched; add a From date to narrow it)" : ""}.`;
    body.querySelector("#f-table").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>JV no.</th><th>Date</th><th>Narration</th><th>Ref</th><th class="r">Amount</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${found.slice(0, 300).map((e) => `
            <tr>
              <td data-label="JV no."><strong>${esc(e.jvNo || "—")}</strong></td>
              <td data-label="Date">${esc(e.date)}</td><td data-label="Narration">${esc(e.memo)}</td><td data-label="Ref">${esc(e.ref || "")}</td>
              <td data-label="Amount" class="r">${money(e.debit)}</td>
              <td data-label="Status">${e.status === "reversed" ? `<span class="badge danger">Reversed</span>` : `<span class="badge ok">Posted</span>`}</td>
              <td class="actions">
                <button class="btn ghost sm" data-open="${esc(e.id)}" type="button">Open</button>
                ${e.ref && e.type === "sale" ? `<button class="btn ghost sm" data-receipt="${esc(e.ref)}" type="button">Receipt</button>` : ""}
              </td>
            </tr>`).join("") || `<tr><td colspan="7" class="muted center">No vouchers match.</td></tr>`}
        </tbody>
      </table>`;
  };

  body.querySelector("#f-csv").addEventListener("click", () => {
    const rows = [["JV no.", "Date", "Narration", "Ref", "Type", "Status", "Amount"]];
    lastFound.forEach((e) => rows.push([e.jvNo || "", e.date, e.memo, e.ref || "", voucherKind(e), e.status || "posted", e.debit || 0]));
    downloadCSV(`find-vouchers-${todayISO()}.csv`, rows);
  });
  body.querySelector("#f-form").addEventListener("submit", (e) => { e.preventDefault(); run(); });
  body.querySelector("#f-reset").addEventListener("click", () => setTimeout(run, 0));
  body.querySelector("#f-table").addEventListener("click", (e) => {
    const b = e.target.closest("[data-open]");
    if (b) return openVoucher(byId.get(b.dataset.open), name, run);
    const rc = e.target.closest("[data-receipt]");
    if (rc) showReceiptFor(rc.dataset.receipt);
  });
  run();
}

/* ───────── Periods ───────── */

// One open range decides what can be posted: its months are open, and every other month is closed.
const monthIdx = (k) => Number(k.slice(0, 4)) * 12 + Number(k.slice(5, 7)) - 1;
const keyAt = (i) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
const lastDayOf = (ym) => `${ym}-${String(new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate()).padStart(2, "0")}`;

async function viewPeriods(body) {
  try {
    await drawPeriods(body);
  } catch (err) {
    console.error(err);
    body.innerHTML = `
      <section class="card">
        <div class="toolbar wrap"><h3>Accounting periods</h3></div>
        <p class="muted small">The periods could not be loaded: ${esc(err.message || "unknown error")}</p>
        <p class="muted small">If this is the first time, publish the latest <code>firestore.rules</code> in Firebase Console. It includes the periods rule.</p>
      </section>`;
  }
}

// The line under the tabs that shows the open range. Kept in step after the range is set.
async function refreshOpenRangeLine() {
  const p = document.getElementById("acc-period");
  if (!p) return;
  try { p.textContent = `Open for posting: ${openRangeText(await openRange())}`; }
  catch { p.textContent = "Open for posting: unavailable. Publish the latest firestore.rules."; }
}

async function drawPeriods(body) {
  // The administrator, or anyone given the Close action on Accounting, sets the open range.
  const isAdminUser = session.role === "admin" || canAct("accounting", "close");
  const range = await openRange();
  const current = todayISO().slice(0, 7);

  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <h3>Accounting periods</h3>
        <div class="grow"></div>
        ${isAdminUser ? `<button class="btn primary" id="pe-range">Set range</button>` : ""}
      </div>
      <p class="muted small">Open for posting: <strong>${esc(openRangeText(range))}</strong></p>
      <p class="muted small">The months from and to the range you set are open. Every other month is closed: its vouchers cannot be reversed and no entries can be dated in it.</p>
    </section>`;

  // Set range: pick months, or pick dates (a date counts as the whole month it falls in).
  body.querySelector("#pe-range")?.addEventListener("click", () => openModal("Set range", `
    <form id="pr" class="form-grid">
      <p class="span-2 muted small">The months from and to these will be open for posting. Every other month will be closed. With dates, each month that the dates touch counts as a whole month.</p>
      <div class="span-2 seg" role="radiogroup">
        <label><input type="radio" name="mode" value="month" checked /><span>Months</span></label>
        <label><input type="radio" name="mode" value="date" /><span>Dates</span></label>
      </div>
      <label>From<input type="month" name="from" value="${range?.from || current}" required /></label>
      <label>To<input type="month" name="to" value="${range?.to || current}" required /></label>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">Apply range</button></div>
    </form>`, (dlg, close) => {
    const f = dlg.querySelector("#pr");
    f.addEventListener("change", (e) => {
      if (e.target.name !== "mode") return;
      const asDate = e.target.value === "date";
      const fromM = f.from.value.slice(0, 7) || current, toM = f.to.value.slice(0, 7) || current;
      f.from.type = asDate ? "date" : "month";
      f.to.type = asDate ? "date" : "month";
      f.from.value = asDate ? `${fromM}-01` : fromM;
      f.to.value = asDate ? lastDayOf(toM) : toM;
    });
    dlg.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(f, async (e) => {
      e.preventDefault();
      const from = f.from.value.slice(0, 7), to = f.to.value.slice(0, 7);
      if (!(monthIdx(from) <= monthIdx(to))) throw new Error("The From month must not be after the To month.");
      if (!(await confirmBox(`Open ${from === to ? from : `${from} to ${to}`} for posting? Every other month will be closed.`))) return;
      await setOpenRange(from, to);
      toast("Range set", "success");
      close();
      drawPeriods(body);
      refreshOpenRangeLine();
    });
  }));
}

/* ───────── Chart of accounts ───────── */

async function viewChart(body, go) {
  const [accounts, journalSnap] = await Promise.all([loadAccounts(), getDocs(collection(db, "journal"))]);
  // Entries per account. An account with entries keeps its place in the books, so it cannot be deleted.
  const entries = new Map();
  journalSnap.docs.forEach((d) => (d.data().lines || []).forEach((l) => entries.set(l.account, (entries.get(l.account) || 0) + 1)));
  const systemCodes = new Set(Object.values(ACCOUNTS));
  const paymentCodes = new Set(settings.paymentMethods.map((m) => m.account));
  const isSystem = (code) => systemCodes.has(code);
  const deleteBlock = (a) => {
    if (isSystem(a.code)) return "The system posts sales, purchases and payments to this account, so it cannot be deleted. You can still rename it.";
    if (paymentCodes.has(a.code)) return "A payment method posts to this account. Point that payment method somewhere else first.";
    const n = entries.get(a.code) || 0;
    if (n) return `This account has ${n} journal ${n === 1 ? "entry" : "entries"}, so it cannot be deleted.`;
    return "";
  };
  body.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <h3>Chart of accounts</h3>
        <div class="grow"></div>
        <button class="btn ghost" id="ch-seg" type="button">${icon("reports")}<span>Segment codes</span></button>
        <button class="btn ghost" id="ch-seed">${icon("sync")}<span>Load defaults</span></button>
        <button class="btn primary" id="ch-new">${icon("plus")}<span>New account</span></button>
      </div>
      <p class="muted small">Rename any account or change its type. The code is fixed once created. Accounts with journal entries cannot be deleted. Accounts marked “System” are used by sales, purchases and payments.</p>
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Code</th><th>Name</th><th>Type</th><th class="r">Entries</th><th></th></tr></thead>
        <tbody>
          ${accounts.map((a) => `<tr class="row-in">
            <td data-label="Code">${esc(a.code)}${isSystem(a.code) ? ` <span class="badge">System</span>` : ""}</td>
            <td data-label="Name">${esc(a.name)}${statusLabel(a) ? ` <span class="badge">${esc(statusLabel(a))}</span>` : ""}</td>
            <td data-label="Type"><span class="badge">${esc(a.type)}</span>${a.segT0Required ? ` <span class="badge warn">T0 required</span>` : ""}${a.segT1Required ? ` <span class="badge warn">T1 required</span>` : ""}</td>
            <td data-label="Entries" class="r">${entries.get(a.code) || 0}</td>
            <td class="actions">
              <button class="icon-btn sm" data-acc-edit="${esc(a.code)}" aria-label="Edit account ${esc(a.code)}">${icon("edit")}</button>
              <button class="icon-btn sm hover-danger" data-acc-del="${esc(a.code)}" aria-label="Delete account ${esc(a.code)}">${icon("trash")}</button>
            </td></tr>`).join("")
            || `<tr><td colspan="5" class="muted center">No accounts yet. Tap “Load defaults”.</td></tr>`}
        </tbody>
      </table></div>
    </section>`;
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  onAction(body.querySelector("#ch-seed"), async () => {
    await ensureChartOfAccounts();
    toast("Default accounts loaded", "success");
    viewChart(body, go);
  });
  body.querySelector("#ch-new").addEventListener("click", () => openAccountForm(null, () => viewChart(body, go), isSystem));
  // Segment codes have their own tab, with the list and the form for creating them.
  body.querySelector("#ch-seg")?.addEventListener("click", () => go?.("segments"));
  body.querySelectorAll("[data-acc-edit]").forEach((b) => b.addEventListener("click", () =>
    openAccountForm(byCode.get(b.dataset.accEdit), () => viewChart(body, go), isSystem)));
  body.querySelectorAll("[data-acc-del]").forEach((b) => b.addEventListener("click", async () => {
    const a = byCode.get(b.dataset.accDel);
    const why = deleteBlock(a);
    if (why) return alertBox({ title: "Cannot delete", tone: "warn", message: why });
    if (!(await confirmBox(`Delete account ${a.code} · ${a.name}? This cannot be undone.`))) return;
    await deleteDoc(doc(db, "accounts", a.code));
    await audit("account.delete", { code: a.code, name: a.name });
    toast("Account deleted", "success");
    viewChart(body, go);
  }));
}

// One form for create and edit. The code is fixed after creation; accounts the system uses keep their type.
function openAccountForm(account, reload, isSystem = () => false) {
  const editing = !!account;
  const locked = editing && isSystem(account.code);
  const a = account || { code: "", name: "", type: "asset" };
  openModal(editing ? `Edit ${a.code}` : "New account", `
    <form id="af" class="form-grid">
      <label>Code<input name="code" inputmode="numeric" required placeholder="e.g. 6500" value="${esc(a.code)}" ${editing ? "readonly" : ""} /></label>
      <label>Type
        <select name="type" ${locked ? "disabled" : ""}>
          ${[["asset", "Asset"], ["liability", "Liability"], ["equity", "Equity"], ["revenue", "Revenue"], ["expense", "Expense"]]
            .map(([v, l]) => `<option value="${v}" ${a.type === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
      </label>
      <label>Status
        <select name="status" ${locked ? "disabled" : ""}>
          ${ACCOUNT_STATUSES.map(([v, l]) => `<option value="${v}" ${(a.status || "active") === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
      </label>
      <label class="span-2">Name<input name="name" required maxlength="80" value="${esc(a.name)}" /></label>
      <fieldset class="span-2 seg-req">
        <legend>Segment required when posting to this account</legend>
        <label class="inline"><input type="checkbox" name="segT0Required" ${a.segT0Required ? "checked" : ""} /> T0 (department)</label>
        <label class="inline"><input type="checkbox" name="segT1Required" ${a.segT1Required ? "checked" : ""} /> T1 (sub-segment)</label>
      </fieldset>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">${editing ? "Save changes" : "Create"}</button></div>
    </form>`, (body, close) => {
    body.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(body.querySelector("#af"), async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const name = String(f.get("name")).trim();
      if (!name) throw new Error("Give the account a name.");
      const segFlags = { segT0Required: f.has("segT0Required"), segT1Required: f.has("segT1Required") };
      if (editing) {
        const patch = { name, status: locked ? "active" : String(f.get("status") || "active"), ...segFlags };
        if (!locked) patch.type = String(f.get("type"));
        await updateDoc(doc(db, "accounts", a.code), patch);
        await audit("account.update", { code: a.code, ...patch });
        toast("Account saved", "success");
      } else {
        const code = String(f.get("code")).trim();
        if (!/^\d{4,6}$/.test(code)) throw new Error("The code must be 4 to 6 digits.");
        const ref = doc(db, "accounts", code);
        if ((await getDoc(ref)).exists()) throw new Error("That code already exists.");
        await setDoc(ref, { code, name, type: String(f.get("type")), status: String(f.get("status") || "active"), ...segFlags });
        await audit("account.create", { code });
        toast("Account created", "success");
      }
      close();
      reload();
    });
  });
}

/* ───────── Expenses ───────── */

async function viewExpenses(body) {
  const [snap, accounts] = await Promise.all([
    getDocs(query(collection(db, "expenses"), orderBy("date", "desc"), limit(100))),
    loadAccounts(),
  ]);
  const expenseAccounts = accounts.filter((a) => a.type === "expense" && isPostable(a));
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  body.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <h3>Recent expenses</h3>
        <div class="grow"></div>
        <button class="btn ghost" id="ex-cats">${icon("label")}<span>Categories</span></button>
        <button class="btn primary" id="ex-new">${icon("plus")}<span>Record expense</span></button>
      </div>
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Date</th><th>Category</th><th>Payee</th><th>Note</th><th>Paid from</th><th class="r">Amount</th><th>Bill</th></tr></thead>
        <tbody>
          ${rows.map((x) => `<tr>
            <td data-label="Date">${esc(x.date)}</td>
            <td data-label="Category">${esc(x.category || x.accountName)}</td>
            <td data-label="Payee">${esc(x.payee || "—")}</td>
            <td data-label="Note">${esc(x.note || "")}</td>
            <td data-label="Paid from">${esc(x.paidFromName)}</td>
            <td data-label="Amount" class="r">${money(x.amount)}</td>
            <td data-label="Bill"><button class="btn ghost" type="button" data-bills="${esc(x.id)}">Bills</button></td></tr>`).join("")
            || `<tr><td colspan="7" class="muted center">No expenses recorded</td></tr>`}
        </tbody>
      </table></div>
    </section>`;
  body.querySelector("#ex-new").addEventListener("click", () => openExpenseForm(expenseAccounts, accounts, () => viewExpenses(body)));
  body.querySelector("#ex-cats").addEventListener("click", () => manageExpenseCategories(() => viewExpenses(body)));
  body.querySelectorAll("[data-bills]").forEach((b) => b.addEventListener("click", () => viewBills(doc(db, "expenses", b.dataset.bills), "expense")));
}

function openExpenseForm(expenseAccounts, accounts, reload) {
  const payMethods = settings.paymentMethods.filter((m) => !m.credit && m.active !== false);
  openModal("Record expense", `
    <form id="exf" class="form-grid">
      <label>Date<input name="date" type="date" value="${todayISO()}" required /></label>
      <label>Amount<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required /></label>
      <label class="span-2">Category
        <select name="account" required>${expenseCategories(expenseAccounts).map((c) => `<option value="${esc(c.account)}">${esc(c.name)}</option>`).join("")}</select>
      </label>
      <label>Payee<input name="payee" /></label>
      <label>Paid from
        <select name="method">${payMethods.map((m) => `<option value="${esc(m.account)}">${esc(m.label)}</option>`).join("")}</select>
      </label>
      <label class="span-2">Note<input name="note" /></label>
      ${billInputHtml()}
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">Save expense</button></div>
    </form>`, (body, close) => {
    body.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(body.querySelector("#exf"), async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const amount = round2(Number(f.get("amount")) || 0);
      const account = String(f.get("account"));
      const method = String(f.get("method"));
      const accName = accounts.find((a) => a.code === account)?.name || account;
      const category = expenseCategories(expenseAccounts).find((c) => c.account === account)?.name || accName;
      const paidFromName = payMethods.find((m) => m.account === method)?.label || method;
      if (!(amount > 0)) return fieldError(e.target, "amount", "Enter an amount above 0");
      try {
        const expRef = doc(collection(db, "expenses"));
        const jvNo = await postWithVoucher(async () => {
          const bill = await readBillFrom(f.get("bill"));
          return runTransaction(db, async (tx) => {
          const jvNo = await reserveJv(tx);
          tx.set(expRef, {
            date: String(f.get("date")), amount, account, accountName: accName, category,
            payee: String(f.get("payee") || ""), note: String(f.get("note") || ""),
            paidFrom: method, paidFromName, jvNo, by: session.name, createdAt: serverTimestamp(),
          });
          writeVoucher(tx, doc(collection(db, "journal")), buildJournal({
            date: String(f.get("date")),
            memo: `Expense: ${accName}${f.get("payee") ? " · " + f.get("payee") : ""}`,
            ref: `EXP-${expRef.id.slice(0, 6)}`,
            lines: [{ account, debit: amount }, { account: method, credit: amount }],
          }), jvNo, "expense");
          if (bill) tx.set(doc(collection(expRef, "bills")), billRecord(bill));
          return jvNo;
          });
        });
        await audit("expense.create", { amount, account });
        toast(`Expense recorded · ${jvNo}`, "success");
        close();
        reload();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

/* ───────── Statements ───────── */

async function viewStatements(body) {
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <div class="seg" id="st-kind" role="radiogroup">
          <label><input type="radio" name="kind" value="pl" checked /><span>Profit & Loss</span></label>
          <label><input type="radio" name="kind" value="bs" /><span>Balance Sheet</span></label>
          <label><input type="radio" name="kind" value="tb" /><span>Trial Balance</span></label>
        </div>
        <div class="grow"></div>
        <label class="inline">From<input type="date" id="st-from" value="${monthStartISO()}" /></label>
        <label class="inline">To<input type="date" id="st-to" value="${todayISO()}" /></label>
        <button class="btn primary" id="st-run">${icon("reports")}<span>Show</span></button>
        <button class="btn ghost" id="st-print">${icon("print")}<span>Print</span></button>
      </div>
      <div id="st-out" class="statement"></div>
    </section>`;

  const out = body.querySelector("#st-out");
  const run = async () => {
    const kind = body.querySelector('input[name="kind"]:checked').value;
    const from = body.querySelector("#st-from").value || "0000-01-01";
    const to = body.querySelector("#st-to").value || todayISO();
    out.innerHTML = `<div class="skeleton"></div>`;
    const [jSnap, accounts] = await Promise.all([
      getDocs(query(collection(db, "journal"), where("date", "<=", to))),
      loadAccounts(),
    ]);
    const accts = accumulate(jSnap.docs.map((d) => d.data()), accounts, from);
    out.innerHTML = kind === "pl" ? profitLoss(accts, from, to)
      : kind === "bs" ? balanceSheet(accts, to)
      : trialBalance(accts, to);
  };
  body.querySelector("#st-run").addEventListener("click", run);
  body.querySelector("#st-print").addEventListener("click", () => {
    if (!out.innerHTML.trim()) return;
    printHtml("Statement", out.innerHTML);
  });
  body.querySelector("#st-kind").addEventListener("change", run);
  run();
}

function accumulate(entries, accounts, from, lineOk = () => true) {
  const map = new Map(accounts.map((a) => [a.code, { code: a.code, name: a.name, type: a.type, debit: 0, credit: 0, pDebit: 0, pCredit: 0 }]));
  for (const e of entries) {
    for (const l of e.lines || []) {
      if (!lineOk(l)) continue;
      if (!map.has(l.account)) map.set(l.account, { code: l.account, name: l.account, type: "unknown", debit: 0, credit: 0, pDebit: 0, pCredit: 0 });
      const m = map.get(l.account);
      m.debit += l.debit || 0;
      m.credit += l.credit || 0;
      if (e.date >= from) { m.pDebit += l.debit || 0; m.pCredit += l.credit || 0; }
    }
  }
  return [...map.values()];
}

const sumBy = (arr, fn) => round2(arr.reduce((s, a) => s + fn(a), 0));
const statementTable = (head, rows, foot) => `
  <div class="table-wrap"><table class="stack-mobile">
    ${head ? `<thead>${head}</thead>` : ""}
    <tbody>${rows}${foot || ""}</tbody>
  </table></div>`;
const amountRow = (a, amt) => `<tr class="drill" data-drill="${esc(a.code)}"><td data-label="Code" class="muted">${esc(a.code)}</td><td data-label="Account">${esc(a.name)}</td><td data-label="Amount" class="r">${money(amt)}</td></tr>`;
const totalRow = (label, amt, cls = "") => `<tr class="total ${cls}"><td colspan="2">${esc(label)}</td><td class="r">${money(amt)}</td></tr>`;

function section(title, list, amtFn) {
  const rows = list.filter((a) => amtFn(a) !== 0).map((a) => amountRow(a, amtFn(a))).join("");
  const total = sumBy(list, amtFn);
  return { html: `<tr class="section"><td colspan="3">${esc(title)}</td></tr>${rows}`, total };
}

function profitLoss(accts, from, to) {
  const rev = accts.filter((a) => a.type === "revenue");
  const exp = accts.filter((a) => a.type === "expense");
  const rAmt = (a) => a.pCredit - a.pDebit;
  const eAmt = (a) => a.pDebit - a.pCredit;
  const r = section("Revenue", rev, rAmt);
  const x = section("Expenses", exp, eAmt);
  const profit = round2(r.total - x.total);
  return `
    <h3>Profit & Loss · ${esc(from)} to ${esc(to)}</h3>
    ${statementTable(null, r.html + totalRow("Total revenue", r.total) + x.html + totalRow("Total expenses", x.total),
      `<tr class="grand-row ${profit >= 0 ? "ok-text" : "bad-text"}"><td colspan="2">Net profit</td><td class="r">${money(profit)}</td></tr>`)}`;
}

function balanceSheet(accts, to) {
  const dr = (a) => a.debit - a.credit;
  const cr = (a) => a.credit - a.debit;
  const assets = section("Assets", accts.filter((a) => a.type === "asset"), dr);
  const liab = section("Liabilities", accts.filter((a) => a.type === "liability"), cr);
  const eq = section("Equity", accts.filter((a) => a.type === "equity"), cr);
  const earnings = round2(sumBy(accts.filter((a) => a.type === "revenue"), cr) - sumBy(accts.filter((a) => a.type === "expense"), dr));
  const diff = round2(assets.total - liab.total - eq.total - earnings);
  const ok = Math.abs(diff) < 0.01;
  return `
    <h3>Balance Sheet · as of ${esc(to)}</h3>
    ${statementTable(null, assets.html + totalRow("Total assets", assets.total) + liab.html + totalRow("Total liabilities", liab.total)
      + eq.html + `<tr><td colspan="2">Current earnings</td><td class="r">${money(earnings)}</td></tr>`
      + totalRow("Liabilities + equity", liab.total + eq.total + earnings))}
    <p class="badge ${ok ? "ok" : "danger"}">${ok ? "Balances" : `Out of balance by ${money(diff)}`}</p>`;
}

function trialBalance(accts, to) {
  let dTot = 0, cTot = 0;
  const rows = accts.filter((a) => a.debit || a.credit).sort((a, b) => a.code.localeCompare(b.code)).map((a) => {
    const net = round2(a.debit - a.credit);
    const d = net > 0 ? net : 0;
    const c = net < 0 ? -net : 0;
    dTot += d; cTot += c;
    return `<tr class="drill" data-drill="${esc(a.code)}"><td data-label="Code" class="muted">${esc(a.code)}</td><td data-label="Account">${esc(a.name)}</td>
      <td data-label="Debit" class="r">${d ? money(d) : ""}</td><td data-label="Credit" class="r">${c ? money(c) : ""}</td></tr>`;
  }).join("");
  return `
    <h3>Trial Balance · as of ${esc(to)}</h3>
    <div class="table-wrap"><table class="stack-mobile">
      <thead><tr><th>Code</th><th>Account</th><th class="r">Debit</th><th class="r">Credit</th></tr></thead>
      <tbody>${rows}<tr class="grand-row"><td colspan="2">Totals</td><td class="r">${money(round2(dTot))}</td><td class="r">${money(round2(cTot))}</td></tr></tbody>
    </table></div>`;
}

// Shared loader for the two reports: every journal line up to the end date, with activity since the start date.
async function reportData(from, to, lineOk) {
  const [jSnap, accounts] = await Promise.all([
    getDocs(query(collection(db, "journal"), where("date", "<=", to))),
    loadAccounts(),
  ]);
  return accumulate(jSnap.docs.map((d) => d.data()), accounts, from, lineOk);
}

async function viewTrialBalance(body) {
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <h3>Trial balance</h3>
        <div class="grow"></div>
        <label class="inline">As of<input type="date" id="tb-to" value="${todayISO()}" /></label>
        <button class="btn primary" id="tb-run">${icon("reports")}<span>Show</span></button>
        <button class="btn ghost" id="tb-csv">${icon("download")}<span>Excel (CSV)</span></button>
        <button class="btn ghost" id="tb-print">${icon("print")}<span>Print</span></button>
      </div>
      <div id="tb-out" class="statement"></div>
    </section>`;
  const out = body.querySelector("#tb-out");
  let last = null;
  const run = async () => {
    const to = body.querySelector("#tb-to").value || todayISO();
    out.innerHTML = `<div class="skeleton"></div>`;
    const accts = await reportData("0000-01-01", to);
    const diff = round2(accts.reduce((s, a) => s + (a.debit - a.credit), 0));
    const ok = Math.abs(diff) < 0.01;
    last = { to, accts: accts.filter((a) => a.debit || a.credit).sort((a, b) => a.code.localeCompare(b.code)) };
    out.innerHTML = trialBalance(accts, to) + `<p class="badge ${ok ? "ok" : "danger"}">${ok ? "Debits equal credits" : `Out of balance by ${money(diff)}`}</p>`;
  };
  body.querySelector("#tb-run").addEventListener("click", run);
  body.querySelector("#tb-print").addEventListener("click", () => { if (out.innerHTML.trim()) printHtml("Trial balance", out.innerHTML); });
  body.querySelector("#tb-csv").addEventListener("click", () => {
    if (!last) return;
    const rows = [["Code", "Account", "Debit", "Credit"]];
    let d = 0, c = 0;
    for (const a of last.accts) {
      const net = round2(a.debit - a.credit);
      const dv = net > 0 ? net : 0, cv = net < 0 ? -net : 0;
      d += dv; c += cv;
      rows.push([a.code, a.name, dv || "", cv || ""]);
    }
    rows.push(["", "Totals", round2(d), round2(c)]);
    downloadCSV(`trial-balance-${last.to}.csv`, rows);
  });
  body.querySelector("#tb-to").addEventListener("change", run);
  run();
}

async function viewIncomeStatement(body) {
  const { t0, t1 } = await loadSegments();
  // A T0 option takes every line under that department; a T1 option takes only that sub-segment.
  const segOpts = t0.map((d) => `<option value="t0:${esc(d.code)}">T0 · ${esc(d.code)} ${esc(d.name)}</option>`
    + t1.filter((s) => s.parent === d.code).map((s) => `<option value="t1:${esc(d.code)}:${esc(s.code)}">&nbsp;&nbsp;T1 · ${esc(s.code)} ${esc(s.name)}</option>`).join("")).join("");
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <h3>Income statement</h3>
        <div class="grow"></div>
        <label class="inline">From<input type="date" id="is-from" value="${monthStartISO()}" /></label>
        <label class="inline">To<input type="date" id="is-to" value="${todayISO()}" /></label>
        <label class="inline">Segment<select id="is-seg"><option value="">All segments</option>${segOpts}</select></label>
        <button class="btn primary" id="is-run">${icon("reports")}<span>Show</span></button>
        <button class="btn ghost" id="is-print">${icon("print")}<span>Print</span></button>
      </div>
      <div id="is-out" class="statement"></div>
    </section>`;
  const out = body.querySelector("#is-out");
  const run = async () => {
    const from = body.querySelector("#is-from").value || "0000-01-01";
    const to = body.querySelector("#is-to").value || todayISO();
    out.innerHTML = `<div class="skeleton"></div>`;
    const segSel = body.querySelector("#is-seg").value;
    const [kind, a, b] = segSel.split(":");
    // Only lines carrying the chosen segment count; with no segment chosen, every line counts.
    const lineOk = (l) => !segSel || (kind === "t0" ? l.seg?.t0 === a : (l.seg?.t0 === a && l.seg?.t1 === b));
    const accts = await reportData(from, to, lineOk);
    const segNote = segSel ? `<p class="muted small">Segment: ${esc(body.querySelector("#is-seg").selectedOptions[0].textContent.trim())}</p>` : "";
    out.innerHTML = segNote + incomeStatement(accts, from, to);
  };
  body.querySelector("#is-run").addEventListener("click", run);
  body.querySelector("#is-seg").addEventListener("change", run);
  body.querySelector("#is-print").addEventListener("click", () => { if (out.innerHTML.trim()) printHtml("Income statement", out.innerHTML); });
  run();
}

// Revenue, cost of sales (accounts starting with 5), gross profit, operating expenses, net profit.
function incomeStatement(accts, from, to) {
  const rAmt = (a) => a.pCredit - a.pDebit;
  const eAmt = (a) => a.pDebit - a.pCredit;
  const revenue = section("Revenue", accts.filter((a) => a.type === "revenue"), rAmt);
  const expenses = accts.filter((a) => a.type === "expense");
  const cogs = section("Cost of sales", expenses.filter((a) => String(a.code).startsWith("5")), eAmt);
  const opex = section("Operating expenses", expenses.filter((a) => !String(a.code).startsWith("5")), eAmt);
  const gross = round2(revenue.total - cogs.total);
  const net = round2(gross - opex.total);
  const margin = revenue.total > 0 ? ((gross / revenue.total) * 100).toFixed(1) : "0.0";
  return `
    <h3>Income statement · ${esc(from)} to ${esc(to)}</h3>
    ${statementTable(null,
      revenue.html + totalRow("Total revenue", revenue.total)
      + cogs.html + totalRow("Total cost of sales", cogs.total)
      + `<tr class="total"><td colspan="2">Gross profit (margin ${margin}%)</td><td class="r">${money(gross)}</td></tr>`
      + opex.html + totalRow("Total operating expenses", opex.total),
      `<tr class="grand-row ${net >= 0 ? "ok-text" : "bad-text"}"><td colspan="2">Net profit</td><td class="r">${money(net)}</td></tr>`)}`;
}
