// Budget tab: a monthly budget per income and expense account, compared with the actual posted amounts.
import { db, collection, doc, getDocs, query, where, writeBatch } from "../firebase.js";
import { money, esc, toast, canWrite, session, icon } from "../core.js";
import { loadAccounts, journalBetween, naturalAmount, monthsBack, monthLabel, monthRange } from "./shared.js";

// One document per month and account: budgets/{YYYY-MM}_{code}.
const budgetId = (month, code) => `${month}_${code}`;

export async function viewBudget(body) {
  const accounts = await loadAccounts();
  const planned = accounts.filter((a) => a.type === "revenue" || a.type === "expense");
  const plannedByCode = new Map(planned.map((a) => [a.code, a]));
  const months = monthsBack(13).reverse();
  const canEdit = canWrite("accounting");
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Budget</h3><div class="grow"></div>
        <label class="inline">Month<select id="bg-month">${months.map((m) => `<option value="${m}" ${m === months[0] ? "selected" : ""}>${esc(monthLabel(m))}</option>`).join("")}</select></label>
        ${canEdit ? `<button class="btn primary" id="bg-save" type="button">${icon("check")}<span>Save budget</span></button>` : ""}
      </div>
      <p class="muted small">Income accounts show actual minus budget (above budget is good). Expense accounts show budget minus actual (below budget is good).</p>
      <div class="kpi-grid journal-kpis" id="bg-kpi"></div>
      <div class="table-wrap" id="bg-table"><div class="skeleton"></div></div>
    </section>`;

  const load = async () => {
    const month = body.querySelector("#bg-month").value;
    const [from, to] = monthRange(month);
    body.querySelector("#bg-table").innerHTML = `<div class="skeleton"></div>`;
    const [vouchers, budgetSnap] = await Promise.all([
      journalBetween(from, to),
      getDocs(query(collection(db, "budgets"), where("month", "==", month))),
    ]);
    const budgets = new Map(budgetSnap.docs.map((d) => [d.data().account, d.data().amount]));
    const actual = new Map();
    for (const v of vouchers) for (const l of v.lines || []) {
      const acc = plannedByCode.get(l.account);
      if (acc) actual.set(acc.code, (actual.get(acc.code) || 0) + naturalAmount(acc.type, l.debit, l.credit));
    }
    const rows = planned.map((a) => {
      const budget = Number(budgets.get(a.code)) || 0;
      const act = actual.get(a.code) || 0;
      const favourable = a.type === "revenue" ? act - budget : budget - act;
      return { a, budget, act, favourable, used: budget ? (act / budget) * 100 : null };
    });
    const sum = (k) => rows.filter((r) => r.a.type === k).reduce((s, r) => s + r.act, 0);
    const budgetSum = (k) => rows.filter((r) => r.a.type === k).reduce((s, r) => s + r.budget, 0);
    body.querySelector("#bg-kpi").innerHTML = `
      <div class="kpi"><div><small>Income budget</small><strong>${money(budgetSum("revenue"))}</strong><small>Actual ${money(sum("revenue"))}</small></div></div>
      <div class="kpi"><div><small>Expense budget</small><strong>${money(budgetSum("expense"))}</strong><small>Actual ${money(sum("expense"))}</small></div></div>`;
    body.querySelector("#bg-table").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>Account</th><th class="r">Budget</th><th class="r">Actual</th><th class="r">Variance</th><th class="r">Used</th></tr></thead>
        <tbody>${rows.map((r) => `<tr data-code="${esc(r.a.code)}">
            <td data-label="Account">${esc(r.a.code)} · ${esc(r.a.name)}</td>
            <td data-label="Budget" class="r">${canEdit ? `<input type="number" min="0" step="0.01" inputmode="decimal" class="bg-input" value="${r.budget || ""}" aria-label="Budget for ${esc(r.a.name)}" data-orig="${r.budget || ""}" />` : money(r.budget)}</td>
            <td data-label="Actual" class="r">${money(r.act)}</td>
            <td data-label="Variance" class="r ${r.budget && r.favourable < 0 ? "danger-text" : ""}">${r.budget ? money(r.favourable) : "—"}</td>
            <td data-label="Used" class="r">${r.used === null ? "—" : `${r.used.toFixed(0)}%`}</td></tr>`).join("")}
        </tbody>
      </table>`;
  };

  body.querySelector("#bg-month").addEventListener("change", load);
  body.querySelector("#bg-save")?.addEventListener("click", async () => {
    const month = body.querySelector("#bg-month").value;
    const changed = [...body.querySelectorAll(".bg-input")].filter((i) => i.value !== i.dataset.orig);
    if (!changed.length) return toast("Nothing changed", "info");
    try {
      const batch = writeBatch(db);
      for (const input of changed) {
        const code = input.closest("tr").dataset.code;
        const amount = Number(input.value) || 0;
        batch.set(doc(db, "budgets", budgetId(month, code)), { month, account: code, amount, by: session.name || "", updatedAt: new Date().toISOString() });
      }
      await batch.commit();
      toast(`Budget saved for ${changed.length} account(s)`, "success");
      load();
    } catch (err) {
      toast(err?.code === "permission-denied" ? "You do not have permission to save budgets." : err.message, "error");
    }
  });
  load();
}
