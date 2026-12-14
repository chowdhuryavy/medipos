// Staff sessions: who signed in, when, and what they did, grouped by sign-in session. Read-only, from the activity log.
import { db, collection, getDocs, query, where } from "../firebase.js";
import { esc, icon } from "../core.js";
import { daysAgoISO } from "../sales-rate.js";

export function groupSessions(entries) {
  const map = new Map();
  for (const e of entries) {
    const key = e.sid || `${e.byUid}-unknown`;
    if (!map.has(key)) map.set(key, { sid: e.sid || "", by: e.by || "", byUid: e.byUid, first: null, last: null, count: 0, actions: {} });
    const s = map.get(key);
    const t = e.at?.toMillis ? e.at.toMillis() : (e.at instanceof Date ? e.at.getTime() : 0);
    if (!s.first || t < s.first) s.first = t;
    if (!s.last || t > s.last) s.last = t;
    s.count++;
    s.actions[e.action] = (s.actions[e.action] || 0) + 1;
  }
  return [...map.values()].sort((a, b) => (b.last || 0) - (a.last || 0));
}

const fmt = (t) => (t ? new Date(t).toLocaleString("en-GB", { timeZone: "Asia/Qatar", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

export async function render(el) {
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("users")} Staff sessions</h3></header>
      <p class="muted small">Each sign-in session, with how many things were done in it. Use the activity log in Audit for full detail.</p>
      <div class="form-grid"><label>Show sessions from<input id="ss-from" type="date" value="${daysAgoISO(7)}" /></label></div>
      <div id="ss-out"><div class="skeleton"></div></div>
    </section>`;

  const run = async () => {
    const from = new Date(`${el.querySelector("#ss-from").value || daysAgoISO(7)}T00:00:00`);
    el.querySelector("#ss-out").innerHTML = `<div class="skeleton"></div>`;
    const snap = await getDocs(query(collection(db, "audit"), where("at", ">=", from)));
    const sessions = groupSessions(snap.docs.map((d) => d.data()));
    el.querySelector("#ss-out").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Staff</th><th>First action</th><th>Last action</th><th class="r">Actions</th><th>Most common</th></tr></thead>
        <tbody>${sessions.map((s) => {
          const top = Object.entries(s.actions).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a, n]) => `${esc(a)} (${n})`).join(", ");
          return `<tr><td data-label="Staff"><strong>${esc(s.by || "Unknown")}</strong></td><td data-label="First action">${fmt(s.first)}</td><td data-label="Last action">${fmt(s.last)}</td><td data-label="Actions" class="r">${s.count}</td><td data-label="Most common">${top}</td></tr>`;
        }).join("") || `<tr><td colspan="5" class="muted center">No activity in this period.</td></tr>`}</tbody>
      </table></div>`;
  };
  el.querySelector("#ss-from").addEventListener("change", run);
  await run();
}
