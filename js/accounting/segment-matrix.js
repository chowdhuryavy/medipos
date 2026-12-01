// Segment matrix tab: income and expenses by account, with one column per T0 department. Read-only.
import { todayISO, money, esc, downloadCSV } from "../core.js";
import { loadAccounts, loadSegmentList, journalBetween, naturalAmount } from "./shared.js";

export async function viewSegmentMatrix(body) {
  const [accounts, segments] = await Promise.all([loadAccounts(), loadSegmentList()]);
  const typeOf = new Map(accounts.map((a) => [a.code, a]));
  const t0 = segments.filter((s) => Number(s.level) === 0).map((s) => s.id);
  const yearStart = `${todayISO().slice(0, 4)}-01-01`;
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Segment matrix</h3><div class="grow"></div>
        <button class="btn ghost sm" id="sm-csv" type="button">Download CSV</button></div>
      <p class="muted small">Income and expenses by account. Each column is a T0 department; lines with no segment are shown on the right.</p>
      <div class="filter-row">
        <label class="inline">From<input type="date" id="sm-from" value="${yearStart}" /></label>
        <label class="inline">To<input type="date" id="sm-to" value="${todayISO()}" /></label>
        <button class="btn primary sm" id="sm-show" type="button">Show</button>
      </div>
      <div class="table-wrap" id="sm-out"><div class="skeleton"></div></div>
    </section>`;

  let grid = null;
  const load = async () => {
    const from = body.querySelector("#sm-from").value || yearStart;
    const to = body.querySelector("#sm-to").value || todayISO();
    body.querySelector("#sm-out").innerHTML = `<div class="skeleton"></div>`;
    const vouchers = await journalBetween(from, to);
    const cols = [...t0, "none"];
    const cells = new Map(); // account -> column -> amount
    for (const v of vouchers) for (const l of v.lines || []) {
      const acc = typeOf.get(l.account);
      if (!acc || (acc.type !== "revenue" && acc.type !== "expense")) continue;
      const col = l.seg?.t0 && t0.includes(l.seg.t0) ? l.seg.t0 : "none";
      if (!cells.has(l.account)) cells.set(l.account, new Map());
      const row = cells.get(l.account);
      row.set(col, (row.get(col) || 0) + naturalAmount(acc.type, l.debit, l.credit));
    }
    const codes = [...cells.keys()].sort();
    const sign = (code) => (typeOf.get(code).type === "revenue" ? 1 : -1);
    const net = (c) => codes.reduce((s, code) => s + sign(code) * (cells.get(code).get(c) || 0), 0);
    grid = { cols, codes, cells };
    const colLabel = (c) => (c === "none" ? "No segment" : `${esc(c)} ${esc(segments.find((s) => s.id === c)?.name || "")}`.trim());
    body.querySelector("#sm-out").innerHTML = codes.length ? `
      <table>
        <thead><tr><th>Account</th>${cols.map((c) => `<th class="r">${colLabel(c)}</th>`).join("")}<th class="r">Total</th></tr></thead>
        <tbody>${codes.map((code) => `<tr>
            <td>${esc(code)} · ${esc(typeOf.get(code).name)}</td>
            ${cols.map((c) => `<td class="r">${cells.get(code).get(c) ? money(cells.get(code).get(c)) : "—"}</td>`).join("")}
            <td class="r"><strong>${money(cols.reduce((s, c) => s + (cells.get(code).get(c) || 0), 0))}</strong></td></tr>`).join("")}
        </tbody>
        <tfoot><tr><th>Net (income − expenses)</th>${cols.map((c) => `<th class="r ${net(c) < 0 ? "danger-text" : ""}">${money(net(c))}</th>`).join("")}<th class="r">${money(cols.reduce((s, c) => s + net(c), 0))}</th></tr></tfoot>
      </table>` : `<p class="muted">No income or expense vouchers between these dates.</p>`;
  };

  body.querySelector("#sm-show").addEventListener("click", load);
  body.querySelector("#sm-csv").addEventListener("click", () => {
    if (!grid) return;
    const rows = [["Account", "Name", ...grid.cols, "Total"]];
    grid.codes.forEach((code) => rows.push([code, typeOf.get(code).name, ...grid.cols.map((c) => grid.cells.get(code).get(c) || 0), grid.cols.reduce((s, c) => s + (grid.cells.get(code).get(c) || 0), 0)]));
    downloadCSV(`segment-matrix-${todayISO()}.csv`, rows);
  });
  load();
}
