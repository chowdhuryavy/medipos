// Cash variance log: every closed till shift with its expected cash, counted cash and difference.
// The figures are the ones the shift close already records (cash shift tab). This tab only reads and summarises them.
import { db, collection, getDocs, query, orderBy, limit } from "../firebase.js";
import { esc, money, round2, localDateOf } from "../core.js";

const when = (ts) => (ts?.toDate ? ts.toDate().toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const monthOf = (ts) => (ts?.toDate ? localDateOf(ts).slice(0, 7) : "");

export async function viewVarianceLog(body) {
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Cash variance log</h3><div class="grow"></div>
        <label class="inline">Month<select id="vl-month"><option value="">All months</option></select></label></div>
      <p class="muted small">Closed shifts, newest first. Over means more cash than expected; short means less. A difference needs a note at closing.</p>
      <div id="vl-out"><div class="skeleton"></div></div>
    </section>`;

  const snap = await getDocs(query(collection(db, "shifts"), orderBy("openedAt", "desc"), limit(400)));
  const shifts = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((s) => s.status === "closed");
  const months = [...new Set(shifts.map((s) => monthOf(s.closedAt)).filter(Boolean))].sort().reverse();
  body.querySelector("#vl-month").insertAdjacentHTML("beforeend", months.map((m) => `<option value="${m}">${m}</option>`).join(""));

  const draw = () => {
    const month = body.querySelector("#vl-month").value;
    const list = shifts.filter((s) => !month || monthOf(s.closedAt) === month);
    const over = round2(list.reduce((t, s) => t + Math.max(0, Number(s.difference) || 0), 0));
    const short = round2(list.reduce((t, s) => t + Math.min(0, Number(s.difference) || 0), 0));
    const withDiff = list.filter((s) => Number(s.difference) !== 0).length;
    body.querySelector("#vl-out").innerHTML = `
      <div class="kpi-grid journal-kpis">
        <div class="kpi"><div><small>Shifts closed</small><strong>${list.length}</strong></div></div>
        <div class="kpi"><div><small>Shifts with a difference</small><strong>${withDiff}</strong></div></div>
        <div class="kpi"><div><small>Total over</small><strong>${money(over)}</strong></div></div>
        <div class="kpi"><div><small>Total short</small><strong class="${short < 0 ? "danger-text" : ""}">${money(short)}</strong></div></div>
      </div>
      <table class="stack-mobile">
        <thead><tr><th>Closed</th><th>Till</th><th>Closed by</th><th class="r">Expected</th><th class="r">Counted</th><th class="r">Difference</th><th>Note</th></tr></thead>
        <tbody>${list.slice(0, 300).map((s) => {
          const d = Number(s.difference) || 0;
          return `<tr>
            <td data-label="Closed">${esc(when(s.closedAt))}</td>
            <td data-label="Till">${esc(s.till || s.tillName || "Main")}</td>
            <td data-label="Closed by">${esc(s.closedBy || "")}</td>
            <td data-label="Expected" class="r">${money(s.expectedCash)}</td>
            <td data-label="Counted" class="r">${money(s.countedCash)}</td>
            <td data-label="Difference" class="r"><span class="badge ${d === 0 ? "ok" : d > 0 ? "warn" : "danger"}">${d === 0 ? "Matches" : d > 0 ? `Over ${money(d)}` : `Short ${money(-d)}`}</span></td>
            <td data-label="Note">${esc(s.note || "")}</td></tr>`;
        }).join("") || `<tr><td colspan="7" class="muted center">No closed shifts for this period.</td></tr>`}
        </tbody>
      </table>`;
  };
  body.querySelector("#vl-month").addEventListener("change", draw);
  draw();
}
