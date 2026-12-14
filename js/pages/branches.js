// Branches: sales for a period, split by branch. Each sale records the branch of the cashier who made it.
// Branch is set on each staff profile below. Sales made before this was set are shown under the shop name.
import { db, collection, getDocs, query, where, updateDoc, doc } from "../firebase.js";
import { esc, icon, money, toast, settings, canWrite } from "../core.js";
import { daysAgoISO } from "../sales-rate.js";

/** Sales and cash per branch. Voided sales are left out. Pure so it can be checked without the database. */
export function groupByBranch(sales, fallback) {
  const map = new Map();
  for (const s of sales) {
    if (s.status === "voided") continue;
    const b = s.branch || fallback || "Main";
    if (!map.has(b)) map.set(b, { branch: b, count: 0, total: 0, credit: 0 });
    const g = map.get(b);
    g.count++;
    g.total += Number(s.total) || 0;
    g.credit += (s.payments || []).filter((p) => p.key === "credit").reduce((a, p) => a + (Number(p.amount) || 0), 0);
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  return [...map.values()].map((g) => ({ ...g, total: r2(g.total), credit: r2(g.credit) })).sort((a, b) => b.total - a.total);
}

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("partners")} Branches</h3></header>
      <div class="form-grid"><label>From<input id="br-from" type="date" value="${daysAgoISO(30)}" /></label></div>
      <div id="br-out"><div class="skeleton"></div></div>
      <h4>Staff and their branch</h4>
      <p class="muted small">Type the branch name for each person. Their future sales are recorded under it.</p>
      <div id="br-staff"><div class="skeleton"></div></div>
    </section>`;
  const usersSnap = await getDocs(collection(db, "users"));
  const staff = usersSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const shop = settings.shopName || "Main";

  const paintSales = async () => {
    const from = el.querySelector("#br-from").value || daysAgoISO(30);
    el.querySelector("#br-out").innerHTML = `<div class="skeleton"></div>`;
    const snap = await getDocs(query(collection(db, "sales"), where("date", ">=", from)));
    const rows = groupByBranch(snap.docs.map((d) => d.data()), shop);
    el.querySelector("#br-out").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Branch</th><th class="r">Sales</th><th class="r">Total</th><th class="r">On account</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td data-label="Branch"><strong>${esc(r.branch)}</strong></td><td data-label="Sales" class="r">${r.count}</td><td data-label="Total" class="r">${money(r.total)}</td><td data-label="On account" class="r">${money(r.credit)}</td></tr>`).join("") || `<tr><td colspan="4" class="muted center">No sales in this period.</td></tr>`}</tbody>
      </table></div>`;
  };

  const canEdit = canWrite("admin-staff");
  el.querySelector("#br-staff").innerHTML = `
    <div class="table-wrap"><table class="stack-mobile">
      <thead><tr><th>Name</th><th>Role</th><th>Branch</th><th></th></tr></thead>
      <tbody>${staff.map((u) => `
        <tr>
          <td data-label="Name">${esc(u.name || u.email || "")}</td>
          <td data-label="Role">${esc(u.role || "")}</td>
          <td data-label="Branch"><input data-branch="${esc(u.id)}" value="${esc(u.branch || "")}" placeholder="${esc(shop)}" ${canEdit ? "" : "disabled"} maxlength="60" /></td>
          <td class="actions">${canEdit ? `<button class="btn ghost sm" data-save="${esc(u.id)}" type="button">Save</button>` : ""}</td>
        </tr>`).join("")}</tbody>
    </table></div>`;

  el.querySelector("#br-staff").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-save]");
    if (!b) return;
    const id = b.dataset.save;
    const value = el.querySelector(`[data-branch="${id}"]`).value.trim();
    b.disabled = true;
    try {
      await updateDoc(doc(db, "users", id), { branch: value });
      toast("Branch saved", "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      b.disabled = false;
    }
  });
  el.querySelector("#br-from").addEventListener("change", paintSales);
  await paintSales();
}
