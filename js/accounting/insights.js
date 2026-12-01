// Insights tab: twelve months of sales, cost and expenses, drawn as bars, with the headline figures.
import { todayISO } from "../core.js";
import { loadAccounts, journalBetween, naturalAmount, monthsBack, monthLabel, monthRange, moneyCell, money, esc } from "./shared.js";

const CASH_CODES = ["1000", "1010", "1020"];
const COST_OF_SALES = "5000";

function barChart(months, series) {
  const w = 720, h = 260, pad = 36;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const slot = (w - pad) / months.length;
  const bw = Math.max(4, slot / (series.length + 1));
  const bars = months.map((m, i) => series.map((s, j) => {
    const v = s.values[i];
    const bh = Math.max(0, (v / max) * (h - pad - 14));
    const x = pad + i * slot + j * bw + bw / 2;
    return `<rect x="${x.toFixed(1)}" y="${(h - pad - bh).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="3" style="fill:${s.color}"><title>${esc(s.label)} · ${esc(monthLabel(m))}: ${esc(money(v))}</title></rect>`;
  }).join("")).join("");
  const labels = months.map((m, i) => `<text x="${(pad + i * slot + slot / 2).toFixed(1)}" y="${h - 10}" text-anchor="middle" class="chart-axis">${esc(monthLabel(m))}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Sales and expenses by month">
    <line x1="${pad}" y1="${h - pad}" x2="${w}" y2="${h - pad}" class="chart-grid" />${bars}${labels}</svg>`;
}

export async function viewInsights(body) {
  const accounts = await loadAccounts();
  const typeOf = new Map(accounts.map((a) => [a.code, a.type]));
  const name = new Map(accounts.map((a) => [a.code, a.name]));
  const months = monthsBack(12);
  const [from] = monthRange(months[0]);
  const to = todayISO();
  body.innerHTML = `<section class="card"><div class="toolbar wrap"><h3>Insights</h3><div class="grow"></div><span class="muted small">Last 12 months to ${esc(monthLabel(months[months.length - 1]))}</span></div><div class="skeleton"></div></section>`;

  const vouchers = await journalBetween(from, to);
  const sales = new Map(months.map((m) => [m, 0]));
  const expenses = new Map(months.map((m) => [m, 0]));
  const cost = new Map(months.map((m) => [m, 0]));
  const cashMove = new Map(months.map((m) => [m, 0]));
  const byExpense = new Map();
  for (const v of vouchers) {
    const key = String(v.date || "").slice(0, 7);
    if (!sales.has(key)) continue;
    for (const l of v.lines || []) {
      const type = typeOf.get(l.account);
      const debit = Number(l.debit) || 0, credit = Number(l.credit) || 0;
      if (type === "revenue") sales.set(key, sales.get(key) + naturalAmount(type, debit, credit));
      else if (l.account === COST_OF_SALES) cost.set(key, cost.get(key) + debit - credit);
      else if (type === "expense") {
        expenses.set(key, expenses.get(key) + naturalAmount(type, debit, credit));
        byExpense.set(l.account, (byExpense.get(l.account) || 0) + naturalAmount(type, debit, credit));
      }
      if (CASH_CODES.includes(l.account)) cashMove.set(key, cashMove.get(key) + debit - credit);
    }
  }

  const sum = (map) => [...map.values()].reduce((s, n) => s + n, 0);
  const totalSales = sum(sales), totalCost = sum(cost), totalExp = sum(expenses);
  const profit = totalSales - totalCost - totalExp;
  const margin = totalSales ? ((totalSales - totalCost) / totalSales) * 100 : 0;
  const netCash = sum(cashMove);
  const top = [...byExpense.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const maxTop = Math.max(1, ...top.map(([, v]) => v));
  const thisMonth = months[months.length - 1];
  const thisSales = sales.get(thisMonth) || 0;
  const lastSales = sales.get(months[months.length - 2]) || 0;
  const change = lastSales ? ((thisSales - lastSales) / lastSales) * 100 : null;

  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Insights</h3><div class="grow"></div><span class="muted small">Last 12 months to ${esc(monthLabel(thisMonth))}</span></div>
      <div class="kpi-grid journal-kpis">
        <div class="kpi"><div><small>Sales (12 months)</small><strong>${money(totalSales)}</strong></div></div>
        <div class="kpi"><div><small>Gross margin</small><strong>${margin.toFixed(1)}%</strong></div></div>
        <div class="kpi"><div><small>Expenses (12 months)</small><strong>${money(totalExp)}</strong></div></div>
        <div class="kpi"><div><small>Net profit (before tax)</small><strong class="${profit < 0 ? "danger-text" : ""}">${money(profit)}</strong></div></div>
        <div class="kpi"><div><small>Net cash &amp; bank movement</small><strong class="${netCash < 0 ? "danger-text" : ""}">${money(netCash)}</strong></div></div>
        <div class="kpi"><div><small>Sales this month</small><strong>${money(thisSales)}</strong><small>${change === null ? "No sales last month" : `${change >= 0 ? "▲" : "▼"} ${Math.abs(change).toFixed(1)}% vs last month`}</small></div></div>
      </div>
      <h4>Sales and expenses by month</h4>
      <div class="chart-legend"><span><i style="background:var(--brand)"></i>Sales</span><span><i style="background:var(--danger)"></i>Expenses</span></div>
      ${barChart(months, [
        { label: "Sales", color: "var(--brand)", values: months.map((m) => sales.get(m)) },
        { label: "Expenses", color: "var(--danger)", values: months.map((m) => expenses.get(m)) },
      ])}
    </section>
    <section class="card">
      <h4>Top expense accounts (12 months)</h4>
      ${top.length ? top.map(([code, v]) => `
        <div class="bar-row"><div class="bar-label"><span>${esc(code)} · ${esc(name.get(code) || "")}</span>${moneyCell(v)}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${((v / maxTop) * 100).toFixed(1)}%"></div></div></div>`).join("")
        : `<p class="muted">No expense vouchers in these months yet.</p>`}
    </section>`;
}
