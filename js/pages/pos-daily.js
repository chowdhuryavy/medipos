// Daily POS sales: gross sales, discounts, net revenue, VAT, cost and gross profit for each day.
// Gross is the price before any discount. Item and bill discounts are shown apart. Net is after discounts and before VAT.
// Returns and voids are taken off on the day they happened, and service fees are shown in their own column.
import { db, collection, query, where, getDocs } from "../firebase.js";
import { money, esc, icon, todayISO, monthStartISO, downloadCSV, round2 } from "../core.js";

const n = (v) => Number(v) || 0;
const pct = (part, whole) => (whole ? round2((part / whole) * 100) : 0);

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <h3>Daily POS sales</h3>
        <div class="grow"></div>
        <label class="inline">From<input type="date" id="pd-from" value="${monthStartISO()}" /></label>
        <label class="inline">To<input type="date" id="pd-to" value="${todayISO()}" /></label>
        <button class="btn ghost" id="pd-csv">${icon("download")}<span>CSV</span></button>
      </div>
      <p class="muted small">Gross is the price before any discount. Item and bill discounts are shown apart. Net is after discounts and before VAT. Returns and voids are taken off on the day they happened. Service fees are kept out of sales and shown in their own column.</p>
    </section>
    <div id="pd-out"></div>`;

  const out = el.querySelector("#pd-out");
  let last = null;

  async function load() {
    const from = el.querySelector("#pd-from").value, to = el.querySelector("#pd-to").value;
    out.innerHTML = `<div class="skeleton"></div><div class="skeleton"></div>`;
    const [salesSnap, retSnap] = await Promise.all([
      getDocs(query(collection(db, "sales"), where("date", ">=", from), where("date", "<=", to))),
      getDocs(query(collection(db, "returns"), where("date", ">=", from), where("date", "<=", to))),
    ]);

    const days = new Map();
    const day = (d) => {
      if (!days.has(d)) days.set(d, { bills: 0, gross: 0, itemDisc: 0, billDisc: 0, net: 0, vat: 0, fees: 0, retNet: 0, cogs: 0, retCogs: 0 });
      return days.get(d);
    };

    salesSnap.forEach((s) => {
      const x = s.data();
      const a = day(x.date);
      a.bills += 1;
      for (const i of x.items || []) {
        if (i.kind === "service") { a.fees += n(i.lineNet); continue; }
        const gross = n(i.gross) || n(i.price) * n(i.qty);
        const net = n(i.lineNet);
        const itemDisc = n(i.itemDiscountAmount);
        // Older sales do not store the split, so the rest of the discount counts as a bill discount.
        const totalDisc = Math.max(0, round2(gross - net));
        a.gross += gross;
        a.itemDisc += itemDisc;
        a.billDisc += Math.max(0, round2(totalDisc - itemDisc));
        a.net += net;
        a.vat += n(i.lineVat);
        a.cogs += n(i.cogs);
      }
    });

    retSnap.forEach((r) => {
      const x = r.data();
      const a = day(x.date);
      a.retNet += n(x.net);
      a.retCogs += n(x.cogs);
    });

    const rows = [...days.entries()].sort((p, q) => p[0].localeCompare(q[0])).map(([date, a]) => {
      const disc = round2(a.itemDisc + a.billDisc);
      const netAfter = round2(a.net - a.retNet);
      const cogs = round2(a.cogs - a.retCogs);
      return {
        date, bills: a.bills, gross: round2(a.gross), itemDisc: round2(a.itemDisc), billDisc: round2(a.billDisc), disc,
        net: round2(a.net), vat: round2(a.vat), fees: round2(a.fees), ret: round2(a.retNet), netAfter, cogs,
        profit: round2(netAfter - cogs),
      };
    });
    const t = rows.reduce((acc, r) => {
      for (const k of Object.keys(acc)) if (k !== "date") acc[k] = round2(acc[k] + (k === "bills" ? r.bills : r[k]));
      return acc;
    }, { date: "Total", bills: 0, gross: 0, itemDisc: 0, billDisc: 0, disc: 0, net: 0, vat: 0, fees: 0, ret: 0, netAfter: 0, cogs: 0, profit: 0 });

    const head = ["Date", "Bills", "Gross sales", "Item discounts", "Bill discounts", "Total discounts", "Net sales", "VAT", "Service fees", "Returns & voids", "Net revenue", "Cost of goods", "Gross profit"];
    const keys = ["date", "bills", "gross", "itemDisc", "billDisc", "disc", "net", "vat", "fees", "ret", "netAfter", "cogs", "profit"];
    const cell = (k, v) => (k === "date" ? esc(v) : k === "bills" ? v : money(v));
    last = {
      name: `pos-daily-${from}-to-${to}.csv`,
      rows: [head, ...[...rows, t].map((r) => keys.map((k) => r[k]))],
    };

    const kpi = (label, value, sub = "") => `<div class="card kpi"><div><small>${esc(label)}</small><strong>${value}</strong>${sub ? `<small>${sub}</small>` : ""}</div></div>`;
    out.innerHTML = `
      <div class="kpi-grid">
        ${kpi("Gross sales", money(t.gross), `${t.bills} bill${t.bills === 1 ? "" : "s"}`)}
        ${kpi("Discounts", money(t.disc), `${pct(t.disc, t.gross)}% of gross`)}
        ${kpi("Net revenue", money(t.netAfter), `after ${money(t.ret)} returns and voids`)}
        ${kpi("Gross profit", money(t.profit), `cost ${money(t.cogs)}`)}
      </div>
      <section class="card">
        <div class="table-wrap"><table class="stack-mobile">
          <thead><tr>${head.map((h, i) => `<th${i ? ' class="r"' : ""}>${esc(h)}</th>`).join("")}</tr></thead>
          <tbody>
            ${rows.map((r) => `<tr>${keys.map((k, i) => `<td data-label="${esc(head[i])}"${i ? ' class="r"' : ""}>${cell(k, r[k])}</td>`).join("")}</tr>`).join("")
              || `<tr><td colspan="${head.length}" class="muted center">No sales in this range.</td></tr>`}
            ${rows.length ? `<tr>${keys.map((k, i) => `<td${i ? ' class="r"' : ""}><strong>${cell(k, t[k])}</strong></td>`).join("")}</tr>` : ""}
          </tbody>
        </table></div>
      </section>`;
  }

  el.querySelector("#pd-from").addEventListener("change", load);
  el.querySelector("#pd-to").addEventListener("change", load);
  el.querySelector("#pd-csv").addEventListener("click", () => { if (last) downloadCSV(last.name, last.rows); });
  await load();
}
