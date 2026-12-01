// Close checklist tab: checks a month before it is closed in the Periods tab. Nothing here changes data.
import { db, collection, getDocs, query, where, limit } from "../firebase.js";
import { round2, icon } from "../core.js";
import { openRange, isOpenMonth } from "../periods.js";
import { journalBetween, monthsBack, monthLabel, monthRange, esc } from "./shared.js";

function check(label, ok, detail, hint = "") {
  return { label, status: ok === null ? "info" : ok ? "ok" : "warn", detail, hint };
}

export async function viewPeriodClose(body, go) {
  const months = monthsBack(13).reverse();
  const lastMonth = months[1];
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Close checklist</h3><div class="grow"></div>
        <label class="inline">Month<select id="pc-month">${months.map((m) => `<option value="${m}" ${m === lastMonth ? "selected" : ""}>${esc(monthLabel(m))}</option>`).join("")}</select></label>
      </div>
      <p class="muted small">Checks the month before you close it. It changes nothing: close the month in the Periods tab when every item is green.</p>
      <div id="pc-out"><div class="skeleton"></div></div>
    </section>`;

  const run = async () => {
    const key = body.querySelector("#pc-month").value;
    const [from, to] = monthRange(key);
    body.querySelector("#pc-out").innerHTML = `<div class="skeleton"></div>`;
    const [vouchers, salesSnap, range] = await Promise.all([
      journalBetween(from, to),
      getDocs(query(collection(db, "sales"), where("date", ">=", from), where("date", "<=", to), limit(2000))).catch(() => null),
      openRange().catch(() => null),
    ]);

    const unnumbered = vouchers.filter((v) => !v.jvNo).length;
    const unbalanced = vouchers.filter((v) => round2((v.lines || []).reduce((s, l) => s + (Number(l.debit) || 0) - (Number(l.credit) || 0), 0)) !== 0);
    const reversals = vouchers.filter((v) => v.reverses).length;
    const saleRefs = new Set(vouchers.filter((v) => v.type === "sale").map((v) => v.ref).filter(Boolean));
    const sales = salesSnap ? salesSnap.docs.map((d) => d.data()) : null;
    const missing = sales ? sales.filter((s) => s.invoiceNo && !saleRefs.has(s.invoiceNo)).map((s) => s.invoiceNo) : null;
    const open = isOpenMonth(key, range);

    const items = [
      check("Every voucher has a JV number", unnumbered === 0, unnumbered ? `${unnumbered} voucher(s) without a number` : "All numbered", "Use Number existing entries in the Vouchers tab."),
      check("Every voucher balances", unbalanced.length === 0, unbalanced.length ? `${unbalanced.length} voucher(s) out of balance: ${unbalanced.slice(0, 5).map((v) => v.jvNo || v.id).join(", ")}` : "Debits equal credits on every voucher", "Reverse and repost the unbalanced voucher."),
      sales === null
        ? check("Every sale has a voucher", null, "Sales could not be read for this month", "Check your access to sales.")
        : check("Every sale has a voucher", missing.length === 0, missing.length ? `${missing.length} sale(s) without a voucher: ${missing.slice(0, 5).join(", ")}` : `${sales.length} sale(s), all posted`, "Open the sale and post it again."),
      check("Reversals in the month", null, reversals ? `${reversals} reversal voucher(s)` : "No reversals this month"),
      check("Month is open for posting", !open ? true : null, open ? "Still open: nothing stops late postings" : "Already closed", "Close it in the Periods tab when the checks are green."),
    ];
    const warnings = items.filter((i) => i.status === "warn").length;
    const ready = warnings === 0 && sales !== null;

    body.querySelector("#pc-out").innerHTML = `
      <div class="pc-summary ${ready ? "ok" : "warn"}">
        ${icon(ready ? "check" : "alert")}
        <div><strong>${ready ? "Ready to close" : `${warnings} item(s) to fix`}</strong><small>${esc(monthLabel(key))} · ${vouchers.length} voucher(s)</small></div>
      </div>
      <ul class="pc-list">
        ${items.map((i) => `<li class="pc-item ${i.status}">
            <span class="pc-dot"></span>
            <div><strong>${esc(i.label)}</strong><small>${esc(i.detail)}</small>${i.status === "warn" && i.hint ? `<small class="pc-hint">${esc(i.hint)}</small>` : ""}</div>
          </li>`).join("")}
      </ul>
      <div class="form-actions"><button class="btn primary" id="pc-periods" type="button">Go to Periods</button></div>`;
    body.querySelector("#pc-periods").addEventListener("click", () => go("periods"));
  };

  body.querySelector("#pc-month").addEventListener("change", run);
  run();
}
