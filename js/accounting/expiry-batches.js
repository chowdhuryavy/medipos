// Batch expiry tab: stock by batch, soonest expiry first, grouped into alert buckets.
// Point of sale already sells the earliest-expiry batch first (first expiry, first out), so this tab only shows and alerts.
import { db, collection, getDocs, query, where, limit } from "../firebase.js";
import { esc, money, todayISO, downloadCSV } from "../core.js";
import { dayDiff } from "./shared.js";

const BUCKETS = [["Expired", -Infinity, -1], ["Within 30 days", 0, 30], ["31 to 60 days", 31, 60], ["61 to 90 days", 61, 90]];

export function bucketFor(days) {
  const hit = BUCKETS.find(([, from, to]) => days >= from && days <= to);
  return hit ? hit[0] : "Later";
}

export async function viewExpiryBatches(body) {
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Batch expiry</h3><div class="grow"></div>
        <button class="btn ghost sm" id="eb-csv" type="button">Download CSV</button></div>
      <p class="muted small">Stock still on hand, by batch, soonest expiry first. Sales already take the earliest expiry first, so the oldest stock goes out before newer batches.</p>
      <div id="eb-out"><div class="skeleton"></div></div>
    </section>`;

  const snap = await getDocs(query(collection(db, "batches"), where("remaining", ">", 0), limit(3000)));
  const today = todayISO();
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((b) => b.expiry)
    .map((b) => ({ ...b, days: dayDiff(b.expiry, today), bucket: bucketFor(dayDiff(b.expiry, today)) }))
    .sort((a, b) => String(a.expiry).localeCompare(String(b.expiry)));
  const count = (name) => rows.filter((r) => r.bucket === name).length;
  const value = (name) => rows.filter((r) => r.bucket === name).reduce((s, r) => s + (Number(r.remaining) || 0) * (Number(r.cost) || 0), 0);
  const badge = { Expired: "danger", "Within 30 days": "warn", "31 to 60 days": "", "61 to 90 days": "", Later: "ok" };

  body.querySelector("#eb-out").innerHTML = `
    <div class="kpi-grid journal-kpis">
      ${[...BUCKETS.map(([n]) => n), "Later"].map((n) => `<div class="kpi"><div><small>${esc(n)}</small><strong>${count(n)} batch(es)</strong><small>${money(value(n))} at cost</small></div></div>`).join("")}
    </div>
    <table class="stack-mobile">
      <thead><tr><th>Expiry</th><th>Product</th><th>Batch</th><th class="r">Left</th><th class="r">Cost value</th><th>Status</th></tr></thead>
      <tbody>${rows.slice(0, 500).map((r) => `<tr>
          <td data-label="Expiry">${esc(r.expiry)}</td>
          <td data-label="Product">${esc(r.productName || "")}</td>
          <td data-label="Batch">${esc(r.batchNo || "")}</td>
          <td data-label="Left" class="r">${Number(r.remaining) || 0}</td>
          <td data-label="Cost value" class="r">${money((Number(r.remaining) || 0) * (Number(r.cost) || 0))}</td>
          <td data-label="Status"><span class="badge ${badge[r.bucket] || ""}">${esc(r.bucket)}</span></td></tr>`).join("") || `<tr><td colspan="6" class="muted center">No batches with stock on hand.</td></tr>`}
      </tbody>
    </table>`;

  body.querySelector("#eb-csv").addEventListener("click", () => {
    const out = [["Expiry", "Product", "Batch", "Left", "Cost per piece", "Status"]];
    rows.forEach((r) => out.push([r.expiry, r.productName || "", r.batchNo || "", r.remaining || 0, r.cost || 0, r.bucket]));
    downloadCSV(`batch-expiry-${today}.csv`, out);
  });

}
