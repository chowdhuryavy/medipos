// Revenue comparison: a chosen year against the year before, month by month.
// Revenue is net of VAT and after returns and voids, the same way the other sales reports count it.
import { db, collection, query, where, getDocs } from "../firebase.js";
import { money, esc, icon, todayISO, downloadCSV, round2 } from "../core.js";

const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleString("en", { month: "short" }));
const changeOf = (cur, prev) => (prev ? round2(((cur - prev) / Math.abs(prev)) * 100) : null);
const fmtChange = (v) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const fmtDiff = (v) => `${v > 0 ? "+" : ""}${money(v)}`;

export async function render(el) {
  const thisYear = Number(todayISO().slice(0, 4));
  const years = Array.from({ length: 6 }, (_, i) => thisYear - i);
  el.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <h3>Revenue comparison</h3>
        <div class="grow"></div>
        <label class="inline">Year<select id="rc-year">${years.map((y) => `<option value="${y}">${y}</option>`).join("")}</select></label>
        <label class="inline">Period<select id="rc-mode"><option value="full">Full year</option><option value="ytd">Up to date</option></select></label>
        <label class="inline">Up to<input type="date" id="rc-asof" value="${todayISO()}" /></label>
        <button class="btn ghost" id="rc-csv">${icon("download")}<span>CSV</span></button>
      </div>
      <p class="muted small">Revenue is net of VAT and after returns and voids. "Up to date" compares both years to the same day of the year.</p>
    </section>
    <div id="rc-out"></div>`;

  const out = el.querySelector("#rc-out");
  let last = null;

  async function load() {
    const year = Number(el.querySelector("#rc-year").value) || thisYear;
    const mode = el.querySelector("#rc-mode").value;
    const cut = (el.querySelector("#rc-asof").value || todayISO()).slice(5);
    out.innerHTML = `<div class="skeleton"></div><div class="skeleton"></div>`;

    const [salesSnap, retSnap] = await Promise.all([
      getDocs(query(collection(db, "sales"), where("date", ">=", `${year - 1}-01-01`), where("date", "<=", `${year}-12-31`))),
      getDocs(query(collection(db, "returns"), where("date", ">=", `${year - 1}-01-01`), where("date", "<=", `${year}-12-31`))),
    ]);

    // One row per month, with this year and last year side by side.
    const months = MONTHS.map(() => ({ cur: { rev: 0, bills: 0 }, prev: { rev: 0, bills: 0 } }));
    const add = (date, amount, isBill) => {
      const d = String(date || "");
      const m = Number(d.slice(5, 7)) - 1;
      if (m < 0 || m > 11) return;
      if (mode === "ytd" && d.slice(5) > cut) return;
      const side = d.slice(0, 4) === String(year) ? months[m].cur : d.slice(0, 4) === String(year - 1) ? months[m].prev : null;
      if (!side) return;
      side.rev += amount;
      if (isBill) side.bills += 1;
    };
    salesSnap.forEach((s) => { const x = s.data(); add(x.date, Number(x.net) || 0, true); });
    // A return or void is a negative amount on the day it happened, as in the other sales reports.
    retSnap.forEach((r) => { const x = r.data(); add(x.date, -(Number(x.net) || 0), false); });

    const sum = (side, k) => months.reduce((t, m) => t + m[side][k], 0);
    const curRev = round2(sum("cur", "rev")), prevRev = round2(sum("prev", "rev"));
    const curBills = sum("cur", "bills"), prevBills = sum("prev", "bills");
    const curAvg = curBills ? round2(curRev / curBills) : 0, prevAvg = prevBills ? round2(prevRev / prevBills) : 0;
    const diff = round2(curRev - prevRev);
    const top = Math.max(1, ...months.flatMap((m) => [m.cur.rev, m.prev.rev]));
    const bar = (v, color) => `<span style="display:block;height:8px;width:${Math.max(0, (v / top) * 100).toFixed(1)}%;background:${color};border-radius:4px;margin:3px 0"></span>`;

    const rowsCsv = [["Month", year, year - 1, "Change", "Change %", `Bills ${year}`, `Bills ${year - 1}`]];
    const rowsHtml = months.map((m, i) => {
      const c = round2(m.cur.rev), p = round2(m.prev.rev);
      rowsCsv.push([MONTHS[i], c, p, round2(c - p), changeOf(c, p) ?? "", m.cur.bills, m.prev.bills]);
      return `<tr>
        <td data-label="Month"><strong>${MONTHS[i]}</strong></td>
        <td data-label="${year}" class="r">${money(c)}</td>
        <td data-label="${year - 1}" class="r">${money(p)}</td>
        <td data-label="Change" class="r">${fmtDiff(round2(c - p))}</td>
        <td data-label="Change %" class="r">${fmtChange(changeOf(c, p))}</td>
        <td data-label="Bills ${year}" class="r">${m.cur.bills}</td>
        <td data-label="Bills ${year - 1}" class="r">${m.prev.bills}</td>
        <td data-label="Comparison" style="min-width:160px">${bar(m.cur.rev, "var(--brand, #0f766e)")}${bar(m.prev.rev, "var(--muted, #94a3b8)")}</td>
      </tr>`;
    }).join("");
    rowsCsv.push(["Total", curRev, prevRev, diff, changeOf(curRev, prevRev) ?? "", curBills, prevBills]);
    last = { rows: rowsCsv, name: `revenue-${year}-vs-${year - 1}.csv` };

    const kpi = (label, value, sub = "") => `<div class="card kpi"><div><small>${esc(label)}</small><strong>${value}</strong>${sub ? `<small>${sub}</small>` : ""}</div></div>`;
    out.innerHTML = `
      <div class="kpi-grid">
        ${kpi(`Revenue ${year}`, money(curRev), mode === "ytd" ? `Up to ${esc(cut.replace("-", "/"))} · ` : "")}
        ${kpi(`Revenue ${year - 1}`, money(prevRev))}
        ${kpi("Change", fmtDiff(diff), `${fmtChange(changeOf(curRev, prevRev))} vs ${year - 1}`)}
        ${kpi(`Bills ${year}`, curBills, `${prevBills} in ${year - 1}`)}
        ${kpi(`Average bill ${year}`, money(curAvg), `${money(prevAvg)} in ${year - 1}`)}
      </div>
      <section class="card">
        <div class="table-wrap"><table class="stack-mobile">
          <thead><tr><th>Month</th><th class="r">${year}</th><th class="r">${year - 1}</th><th class="r">Change</th><th class="r">Change %</th><th class="r">Bills ${year}</th><th class="r">Bills ${year - 1}</th><th>Comparison</th></tr></thead>
          <tbody>
            ${rowsHtml}
            <tr><td><strong>Total</strong></td><td class="r"><strong>${money(curRev)}</strong></td><td class="r"><strong>${money(prevRev)}</strong></td><td class="r"><strong>${fmtDiff(diff)}</strong></td><td class="r"><strong>${fmtChange(changeOf(curRev, prevRev))}</strong></td><td class="r"><strong>${curBills}</strong></td><td class="r"><strong>${prevBills}</strong></td><td></td></tr>
          </tbody>
        </table></div>
        <p class="muted small">Bars: teal is ${year}, grey is ${year - 1}. Each bar is scaled to the largest month.</p>
      </section>`;
  }

  el.querySelector("#rc-year").addEventListener("change", load);
  el.querySelector("#rc-mode").addEventListener("change", load);
  el.querySelector("#rc-asof").addEventListener("change", load);
  el.querySelector("#rc-csv").addEventListener("click", () => {
    if (last) downloadCSV(last.name, last.rows);
  });
  await load();
}
