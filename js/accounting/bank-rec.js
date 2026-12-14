// Bank reconciliation tab: match a pasted bank or wallet statement to the journal for one account.
// A statement line matches a book line with the same amount and a date within three days (nearest first).
import { db, collection, addDoc, serverTimestamp } from "../firebase.js";
import { esc, money, toast, canAct, session, icon, round2 } from "../core.js";
import { loadAccounts, journalBetween, addDaysISO, dayDiff, monthRange, monthsBack } from "./shared.js";

const DATE_TOLERANCE_DAYS = 3;

// Accepts YYYY-MM-DD or DD/MM/YYYY. Each line: date, description, amount (negative = money out).
export function parseStatement(text) {
  const out = [], errors = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const parts = line.includes("\t") ? line.split("\t") : line.split(",");
    const date = String(parts[0] || "").trim();
    const amountText = String(parts[parts.length - 1] || "").replace(/[,\s]/g, "");
    const description = parts.slice(1, -1).join(",").trim();
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(date)
      ? `${date.split("/")[2]}-${date.split("/")[1].padStart(2, "0")}-${date.split("/")[0].padStart(2, "0")}` : null;
    const amount = Number(amountText);
    if (!iso || !Number.isFinite(amount) || amount === 0) errors.push(`Line ${i + 1} could not be read: ${line.slice(0, 60)}`);
    else out.push({ date: iso, description, amount: round2(amount) });
  });
  return { lines: out.sort((a, b) => a.date.localeCompare(b.date)), errors };
}

// Greedy matching: each statement line takes the nearest unmatched book line with the same amount.
export function matchLines(statement, book) {
  const used = new Set();
  const matches = [];
  const unmatchedStatement = [];
  for (const s of statement) {
    let best = null;
    book.forEach((b, idx) => {
      if (used.has(idx) || Math.abs(b.amount - s.amount) >= 0.005) return;
      const gap = Math.abs(dayDiff(b.date, s.date));
      if (gap <= DATE_TOLERANCE_DAYS && (!best || gap < best.gap)) best = { idx, gap };
    });
    if (best) { used.add(best.idx); matches.push({ s, b: book[best.idx] }); }
    else unmatchedStatement.push(s);
  }
  const unmatchedBook = book.filter((_, idx) => !used.has(idx));
  return { matches, unmatchedStatement, unmatchedBook };
}

export async function viewBankRec(body) {
  const accounts = await loadAccounts();
  const cashAccounts = accounts.filter((a) => ["1000", "1010", "1020"].includes(a.code) || /bank|bkash|nagad|wallet|rocket/i.test(a.name));
  const canSave = canAct("accounting", "edit");
  const [firstMonth] = monthsBack(1);
  const [from, to] = monthRange(firstMonth);
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Bank reconciliation</h3></div>
      <p class="muted small">Paste the statement, one line per transaction: <code>date, description, amount</code>. Dates as 2026-12-01 or 01/12/2026. Money out is negative.</p>
      <div class="form-grid">
        <label>Account<select id="br-acc">${cashAccounts.map((a) => `<option value="${esc(a.code)}">${esc(a.code)} · ${esc(a.name)}</option>`).join("")}</select></label>
        <label>Statement from<input type="date" id="br-from" value="${from}" /></label>
        <label>Statement to<input type="date" id="br-to" value="${to}" /></label>
        <label class="span-2">Statement lines<textarea id="br-text" rows="6" placeholder="2026-12-01, Deposit from till, 1500&#10;2026-12-02, Supplier payment, -420"></textarea></label>
        <div class="form-actions span-2"><button class="btn primary" id="br-run" type="button">${icon("search")}<span>Match</span></button></div>
      </div>
      <div id="br-out"></div>
    </section>`;

  body.querySelector("#br-run").addEventListener("click", async () => {
    const acc = body.querySelector("#br-acc").value;
    const from = body.querySelector("#br-from").value;
    const to = body.querySelector("#br-to").value;
    const { lines, errors } = parseStatement(body.querySelector("#br-text").value);
    if (!from || !to || from > to) return toast("Choose a valid statement period", "error");
    if (!lines.length) return toast("Paste at least one statement line", "error");
    const out = body.querySelector("#br-out");
    out.innerHTML = `<div class="skeleton"></div>`;
    const vouchers = await journalBetween(addDaysISO(from, -DATE_TOLERANCE_DAYS - 1), addDaysISO(to, DATE_TOLERANCE_DAYS + 1));
    const book = [];
    for (const v of vouchers) for (const l of v.lines || []) {
      if (l.account !== acc) continue;
      book.push({ date: v.date, jvNo: v.jvNo || "", memo: v.memo || "", amount: round2((Number(l.debit) || 0) - (Number(l.credit) || 0)) });
    }
    const statement = lines.filter((s) => s.date >= from && s.date <= to);
    const { matches, unmatchedStatement, unmatchedBook } = matchLines(statement, book);
    const bookInside = unmatchedBook.filter((b) => b.date >= from && b.date <= to);
    const stmtTotal = round2(statement.reduce((s, x) => s + x.amount, 0));
    const bookTotal = round2(book.filter((b) => b.date >= from && b.date <= to).reduce((s, x) => s + x.amount, 0));
    const diff = round2(stmtTotal - bookTotal);
    // Reconciled only when every line matches AND the statement and book totals agree to the cent.
    const clean = unmatchedStatement.length === 0 && bookInside.length === 0 && Math.abs(diff) < 0.005;
    const table = (title, rows, cols) => rows.length ? `<h4>${esc(title)}</h4><table class="stack-mobile"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>` : "";
    out.innerHTML = `
      ${errors.length ? `<p class="badge warn">${errors.length} line(s) skipped: ${esc(errors[0])}</p>` : ""}
      <div class="kpi-grid journal-kpis">
        <div class="kpi"><div><small>Matched</small><strong>${matches.length}</strong></div></div>
        <div class="kpi"><div><small>Statement only</small><strong>${unmatchedStatement.length}</strong></div></div>
        <div class="kpi"><div><small>Book only</small><strong>${bookInside.length}</strong></div></div>
        <div class="kpi"><div><small>Statement − book</small><strong class="${diff ? "danger-text" : ""}">${money(diff)}</strong></div></div>
      </div>
      <p class="badge ${clean ? "ok" : "warn"}">${clean ? "Reconciled: every line matches" : "Not reconciled yet: check the lines below"}</p>
      ${table("Statement lines not in the books", unmatchedStatement.map((s) => `<tr><td data-label="Date">${esc(s.date)}</td><td data-label="Description">${esc(s.description)}</td><td data-label="Amount" class="r">${money(s.amount)}</td></tr>`), ["Date", "Description", "Amount"])}
      ${table("Book lines not on the statement", bookInside.map((b) => `<tr><td data-label="Date">${esc(b.date)}</td><td data-label="JV">${esc(b.jvNo)} ${esc(b.memo)}</td><td data-label="Amount" class="r">${money(b.amount)}</td></tr>`), ["Date", "Voucher", "Amount"])}
      ${table("Matched", matches.map((m) => `<tr><td data-label="Statement">${esc(m.s.date)} ${esc(m.s.description)}</td><td data-label="Book">${esc(m.b.date)} ${esc(m.b.jvNo)}</td><td data-label="Amount" class="r">${money(m.s.amount)}</td></tr>`), ["Statement", "Book", "Amount"])}
      ${canSave ? `<div class="form-actions"><button class="btn primary" id="br-save" type="button">${icon("check")}<span>Save reconciliation</span></button></div>` : ""}`;

    out.querySelector("#br-save")?.addEventListener("click", async () => {
      try {
        await addDoc(collection(db, "bankRecs"), {
          account: acc, from, to, statementLines: statement.length, matched: matches.length,
          unmatchedStatement: unmatchedStatement.length, unmatchedBook: bookInside.length,
          statementTotal: stmtTotal, bookTotal, difference: diff, reconciled: clean,
          by: session.name || "", byUid: session.uid || "", savedAt: serverTimestamp(),
        });
        toast("Reconciliation saved", "success");
      } catch (err) {
        toast(err?.code === "permission-denied" ? "You do not have permission to save reconciliations." : err.message, "error");
      }
    });
  });

}
