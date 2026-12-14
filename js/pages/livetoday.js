// Live today: sales and returns for today, updating as they happen, with the sync status of this screen.
// Listens only while this page is open; the listeners stop when the screen changes.
import { db, collection, query, where, onSnapshot, pendingWrites } from "../firebase.js";
import { esc, icon, money, todayISO } from "../core.js";

/** Totals for one day. Voided sales are left out. Pure so it can be checked without the database. */
export function summarizeToday(sales, returns) {
  const live = sales.filter((s) => s.status !== "voided");
  const byKey = {};
  let gross = 0;
  for (const s of live) {
    gross += Number(s.total) || 0;
    for (const p of s.payments || []) byKey[p.key] = (byKey[p.key] || 0) + (Number(p.amount) || 0);
  }
  const returned = returns.reduce((a, r) => a + (Number(r.total) || 0), 0);
  const r2 = (n) => Math.round(n * 100) / 100;
  return { count: live.length, gross: r2(gross), returned: r2(returned), net: r2(gross - returned), byKey: Object.fromEntries(Object.entries(byKey).map(([k, v]) => [k, r2(v)])) };
}

export function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("dashboard")} Live today</h3></header>
      <p class="muted small" id="lt-status"></p>
      <div id="lt-out"><div class="skeleton"></div></div>
    </section>`;
  const today = todayISO();
  let sales = [], returns = [];
  const stops = [];
  const alive = () => {
    if (el.isConnected) return true;
    stops.splice(0).forEach((f) => f());
    window.removeEventListener("online", paintStatus);
    window.removeEventListener("offline", paintStatus);
    window.removeEventListener("medipos:changed", paintStatus);
    return false;
  };
  const paintStatus = () => {
    const st = el.querySelector("#lt-status");
    if (!st) return;
    const pending = pendingWrites();
    st.textContent = `${navigator.onLine ? "Online" : "Offline — changes will sync when the connection returns"}${pending ? ` · ${pending} change${pending === 1 ? "" : "s"} saving` : " · all changes saved"} · updated ${new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Qatar" })}`;
  };
  const paint = () => {
    if (!alive()) return;
    const t = summarizeToday(sales, returns);
    const keys = Object.entries(t.byKey);
    el.querySelector("#lt-out").innerHTML = `
      <div class="kpi-grid">
        <div class="kpi"><span class="muted small">Sales</span><strong>${t.count}</strong></div>
        <div class="kpi"><span class="muted small">Gross</span><strong>${money(t.gross)}</strong></div>
        <div class="kpi"><span class="muted small">Returns and voids</span><strong>${money(t.returned)}</strong></div>
        <div class="kpi"><span class="muted small">Net today</span><strong>${money(t.net)}</strong></div>
      </div>
      <h4>By payment</h4>
      <div class="table-wrap"><table><tbody>${keys.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r">${money(v)}</td></tr>`).join("") || `<tr><td class="muted center">No sales yet today.</td></tr>`}</tbody></table></div>`;
    paintStatus();
  };
  stops.push(onSnapshot(query(collection(db, "sales"), where("date", "==", today)), (snap) => {
    sales = snap.docs.map((d) => d.data()); paint();
  }, (err) => { if (el.isConnected) el.querySelector("#lt-out").innerHTML = `<p class="muted">${esc(err.message)}</p>`; }));
  stops.push(onSnapshot(query(collection(db, "returns"), where("date", "==", today)), (snap) => {
    returns = snap.docs.map((d) => d.data()); paint();
  }, () => {}));
  window.addEventListener("online", paintStatus);
  window.addEventListener("offline", paintStatus);
  window.addEventListener("medipos:changed", paintStatus);
  paintStatus();
}
