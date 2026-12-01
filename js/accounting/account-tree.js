// Chart of accounts as a tree: grouped by account type, with how often each account was used in the last 12 months.
import { esc, money, isPostable } from "../core.js";
import { loadAccounts, journalBetween, monthsBack, monthRange } from "./shared.js";

const ORDER = [["asset", "Assets"], ["liability", "Liabilities"], ["equity", "Equity"], ["revenue", "Income"], ["expense", "Expenses"]];

export async function viewAccountTree(body) {
  body.innerHTML = `<section class="card"><div class="toolbar wrap"><h3>Account tree</h3></div><div class="skeleton"></div></section>`;
  const [accounts, vouchers] = await Promise.all([
    loadAccounts(),
    (async () => { const [from] = monthRange(monthsBack(12)[0]); return journalBetween(from, new Date().toISOString().slice(0, 10)); })(),
  ]);
  const uses = new Map();
  const amounts = new Map();
  for (const v of vouchers) for (const l of v.lines || []) {
    uses.set(l.account, (uses.get(l.account) || 0) + 1);
    amounts.set(l.account, (amounts.get(l.account) || 0) + (Number(l.debit) || 0) + (Number(l.credit) || 0));
  }
  const groups = ORDER.map(([type, label]) => {
    const list = accounts.filter((a) => a.type === type).sort((a, b) => a.code.localeCompare(b.code));
    const used = list.filter((a) => uses.get(a.code)).length;
    return `<details class="tree-group" open>
      <summary><strong>${esc(label)}</strong> <span class="muted small">${list.length} account(s) · ${used} used in 12 months</span></summary>
      <ul class="tree-list">${list.map((a) => `<li class="${isPostable(a) ? "" : "muted"}">
          <span><span class="tree-code">${esc(a.code)}</span> ${esc(a.name)}${isPostable(a) ? "" : ` <span class="badge">inactive</span>`}</span>
          <span class="muted small">${uses.get(a.code) ? `${uses.get(a.code)} lines · ${money(amounts.get(a.code))}` : "not used"}</span></li>`).join("") || `<li class="muted">No accounts of this type.</li>`}</ul>
    </details>`;
  }).join("");
  body.innerHTML = `<section class="card"><div class="toolbar wrap"><h3>Account tree</h3></div>
    <p class="muted small">Accounts by type. Unused accounts can be made inactive in the Chart of accounts tab.</p>${groups}</section>`;

}
