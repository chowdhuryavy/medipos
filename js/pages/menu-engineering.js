// Menu engineering: each item is placed by how often it sells and how much it earns per unit.
// Popular: sold at least 70% of the average item's share of units. Profitable: contribution per unit at or above the average.
// Star: popular and profitable. Plowhorse: popular, thin margin. Puzzle: profitable, sells little. Dog: neither.
// Returns and voids are subtracted from the item they were for. Service fees are not items and are left out.
import { db, collection, query, where, getDocs } from "../firebase.js";
import { money, esc, icon, todayISO, monthStartISO, downloadCSV, round2 } from "../core.js";

const n = (v) => Number(v) || 0;
const POPULAR_SHARE = 0.7;
const ADVICE = {
  Star: "Keep it visible and well stocked. Protect its price and quality.",
  Plowhorse: "Sells well but earns little. Try a small price rise, or a cheaper supplier or recipe.",
  Puzzle: "Earns well but sells little. Show it more: place it higher on the menu, or recommend it.",
  Dog: "Sells little and earns little. Review it, reprice it, or remove it.",
};
const CLASS_TONE = { Star: "ok", Plowhorse: "warn", Puzzle: "", Dog: "danger" };

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <div class="toolbar wrap">
        <h3>Menu engineering</h3>
        <div class="grow"></div>
        <label class="inline">From<input type="date" id="me-from" value="${monthStartISO()}" /></label>
        <label class="inline">To<input type="date" id="me-to" value="${todayISO()}" /></label>
        <button class="btn ghost" id="me-csv">${icon("download")}<span>CSV</span></button>
      </div>
      <p class="muted small">Contribution is net revenue minus cost, after discounts and returns. Popular means units sold at least ${Math.round(POPULAR_SHARE * 100)}% of the average item. Profitable means contribution per unit at or above the average for all items.</p>
    </section>
    <div id="me-out"></div>`;

  const out = el.querySelector("#me-out");
  let last = null;

  async function load() {
    const from = el.querySelector("#me-from").value, to = el.querySelector("#me-to").value;
    out.innerHTML = `<div class="skeleton"></div><div class="skeleton"></div>`;
    const [salesSnap, retSnap, prodSnap] = await Promise.all([
      getDocs(query(collection(db, "sales"), where("date", ">=", from), where("date", "<=", to))),
      getDocs(query(collection(db, "returns"), where("date", ">=", from), where("date", "<=", to))),
      getDocs(collection(db, "products")),
    ]);
    const categoryOf = new Map(prodSnap.docs.map((d) => [d.id, d.data().category || ""]));

    const items = new Map();
    const take = (key, name, productId, units, net, cost) => {
      const it = items.get(key) || { name, productId, units: 0, revenue: 0, cost: 0 };
      it.units += units; it.revenue += net; it.cost += cost;
      items.set(key, it);
    };
    const keyOf = (l) => l.productId || `name:${l.name || "?"}`;

    salesSnap.forEach((s) => {
      for (const i of s.data().items || []) {
        if (i.kind === "service" || !i.name) continue;
        take(keyOf(i), i.name, i.productId, n(i.pieces) || n(i.qty), n(i.lineNet), n(i.cogs));
      }
    });
    // A return takes the units and the money back off the item it was for.
    retSnap.forEach((r) => {
      for (const l of r.data().lines || []) {
        if (!l.name) continue;
        take(keyOf(l), l.name, l.productId, -(n(l.pieces) || n(l.qty)), -n(l.net), -n(l.cogs));
      }
    });

    const list = [...items.values()].filter((it) => it.units !== 0 || it.revenue !== 0);
    const totalUnits = list.reduce((t, it) => t + Math.max(0, it.units), 0);
    const avgUnits = list.length ? totalUnits / list.length : 0;
    const popularLine = avgUnits * POPULAR_SHARE;
    const totalContribution = list.reduce((t, it) => t + (it.revenue - it.cost), 0);
    const avgPerUnit = totalUnits ? totalContribution / totalUnits : 0;

    const rows = list.map((it) => {
      const contribution = round2(it.revenue - it.cost);
      const perUnit = it.units ? round2(contribution / it.units) : 0;
      const popular = it.units >= popularLine;
      const profitable = perUnit >= avgPerUnit;
      const klass = popular && profitable ? "Star" : popular ? "Plowhorse" : profitable ? "Puzzle" : "Dog";
      return {
        name: it.name, category: categoryOf.get(it.productId) || "", units: it.units,
        revenue: round2(it.revenue), cost: round2(it.cost), contribution, perUnit,
        share: totalUnits ? round2((Math.max(0, it.units) / totalUnits) * 100) : 0, klass,
      };
    }).sort((a, b) => b.contribution - a.contribution);

    const counts = Object.fromEntries(Object.keys(ADVICE).map((k) => [k, rows.filter((r) => r.klass === k).length]));
    const head = ["Item", "Category", "Units sold", "Net revenue", "Cost", "Contribution", "Per unit", "Share of units", "Class"];
    const keys = ["name", "category", "units", "revenue", "cost", "contribution", "perUnit", "share", "klass"];
    last = {
      name: `menu-engineering-${from}-to-${to}.csv`,
      rows: [head, ...rows.map((r) => keys.map((k) => (k === "share" ? `${r.share}%` : r[k])))],
    };

    const kpi = (label, value, sub = "") => `<div class="card kpi"><div><small>${esc(label)}</small><strong>${value}</strong>${sub ? `<small>${sub}</small>` : ""}</div></div>`;
    out.innerHTML = `
      <div class="kpi-grid">
        ${kpi("Items", rows.length, `${totalUnits} units sold`)}
        ${kpi("Contribution", money(round2(totalContribution)), `${money(round2(avgPerUnit))} per unit on average`)}
        ${kpi("Stars", counts.Star, `${counts.Plowhorse} plowhorse · ${counts.Puzzle} puzzle · ${counts.Dog} dog`)}
      </div>
      <section class="card">
        <div class="table-wrap"><table class="stack-mobile">
          <thead><tr>${head.map((h, i) => `<th${i >= 2 && i <= 7 ? ' class="r"' : ""}>${esc(h)}</th>`).join("")}</tr></thead>
          <tbody>
            ${rows.map((r) => `<tr>
              <td data-label="Item"><strong>${esc(r.name)}</strong></td>
              <td data-label="Category">${esc(r.category)}</td>
              <td data-label="Units sold" class="r">${r.units}</td>
              <td data-label="Net revenue" class="r">${money(r.revenue)}</td>
              <td data-label="Cost" class="r">${money(r.cost)}</td>
              <td data-label="Contribution" class="r">${money(r.contribution)}</td>
              <td data-label="Per unit" class="r">${money(r.perUnit)}</td>
              <td data-label="Share of units" class="r">${r.share}%</td>
              <td data-label="Class"><span class="badge ${CLASS_TONE[r.klass]}" title="${esc(ADVICE[r.klass])}">${r.klass}</span></td>
            </tr>`).join("") || `<tr><td colspan="${head.length}" class="muted center">No items sold in this range.</td></tr>`}
          </tbody>
        </table></div>
      </section>
      <section class="card">
        <h3>What to do with each class</h3>
        <ul class="muted small">${Object.entries(ADVICE).map(([k, v]) => `<li><span class="badge ${CLASS_TONE[k]}">${k}</span> ${esc(v)}</li>`).join("")}</ul>
      </section>`;
  }

  el.querySelector("#me-from").addEventListener("change", load);
  el.querySelector("#me-to").addEventListener("change", load);
  el.querySelector("#me-csv").addEventListener("click", () => { if (last) downloadCSV(last.name, last.rows); });
  await load();
}
