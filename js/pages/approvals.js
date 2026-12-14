// Approval queue: every discount approval given to a cashier, and whether it was used, has expired, or is still open.
// Read-only. Approvals are created on the server when an administrator approves a discount.
import { db, collection, getDocs, query, orderBy, limit } from "../firebase.js";
import { esc, icon, toast } from "../core.js";

/** used, expired or open. Pure so it can be checked without the database. */
export function approvalStatus(a, nowMs = Date.now()) {
  if (a.usedAt) return "used";
  const exp = a.expiresAt?.toMillis ? a.expiresAt.toMillis() : 0;
  if (exp && exp < nowMs) return "expired";
  return "open";
}

const LABEL = { used: ["Used", "ok"], expired: ["Expired", ""], open: ["Open, not yet used", "warn"] };
const when = (t) => (t?.toDate ? t.toDate().toLocaleString("en-GB", { timeZone: "Asia/Qatar", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("check")} Approval queue</h3></header>
      <p class="muted small">Discounts approved by an administrator. An approval works once, and only for the cashier it was given to.</p>
      <div class="form-grid"><label>Show<select id="ap-filter">
        <option value="all">All</option><option value="open">Open, not yet used</option><option value="used">Used</option><option value="expired">Expired</option></select></label></div>
      <div id="ap-out"><div class="skeleton"></div></div>
    </section>`;
  let rows = [];
  try {
    const snap = await getDocs(query(collection(db, "approvals"), orderBy("createdAt", "desc"), limit(200)));
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    el.querySelector("#ap-out").innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    return toast(err.message, "error");
  }
  const now = Date.now();
  const paint = () => {
    const f = el.querySelector("#ap-filter").value;
    const withStatus = rows.map((r) => ({ ...r, status: approvalStatus(r, now) }));
    const shown = withStatus.filter((r) => f === "all" || r.status === f);
    el.querySelector("#ap-out").innerHTML = `
      <div class="stat-row">
        <span class="badge warn">${withStatus.filter((r) => r.status === "open").length} open</span>
        <span class="badge ok">${withStatus.filter((r) => r.status === "used").length} used</span>
        <span class="badge">${withStatus.filter((r) => r.status === "expired").length} expired</span>
      </div>
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Asked</th><th>Cashier</th><th>Approved by</th><th class="r">Discount</th><th>Status</th><th>Used or expires</th></tr></thead>
        <tbody>${shown.map((r) => `
          <tr>
            <td data-label="Asked">${when(r.createdAt)}</td>
            <td data-label="Cashier">${esc(r.requestedByName || "")}</td>
            <td data-label="Approved by">${esc(r.approverName || "")}</td>
            <td data-label="Discount" class="r">${esc(r.pct)}%</td>
            <td data-label="Status"><span class="badge ${LABEL[r.status][1]}">${LABEL[r.status][0]}</span></td>
            <td data-label="Used or expires">${r.status === "used" ? when(r.usedAt) : when(r.expiresAt)}</td>
          </tr>`).join("") || `<tr><td colspan="6" class="muted center">No approvals to show.</td></tr>`}</tbody>
      </table></div>`;
  };
  el.querySelector("#ap-filter").addEventListener("change", paint);
  paint();
}
