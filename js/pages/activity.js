// Staff activity: everything staff did, read from the audit log. Two views:
//   Activity log: every entry, newest first, with search.
//   Sessions: entries grouped by sign-in session, with the most common actions in each.
// Staff sessions (its own menu item) opens this page on the Sessions view.
import { db, collection, getDocs, query, where, orderBy, limit } from "../firebase.js";
import { esc, icon, emptyNote, can, settings, isSuperAction } from "../core.js";
import { shopZone } from "../timezones.js";
import { daysAgoISO } from "../sales-rate.js";

function when(ts) {
  return ts?.toDate ? ts.toDate().toLocaleString([], { dateStyle: "medium", timeStyle: "short", hourCycle: "h23" }) : "";
}
function detailsText(d) {
  if (!d || typeof d !== "object") return "";
  return Object.entries(d).map(([k, v]) => `${k}: ${v}`).join(" · ");
}

/** Groups audit entries by sign-in session. Pure so it can be checked without the database. */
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

const fmt = (t) => (t ? new Date(t).toLocaleString("en-GB", { timeZone: shopZone(settings), day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

async function showLog(body) {
  const snap = await getDocs(query(collection(db, "audit"), orderBy("at", "desc"), limit(300)));
  // Super admin changes are kept in their own log, so they are hidden here.
  const all = snap.docs.map((d) => d.data()).filter((a) => !isSuperAction(a));
  body.innerHTML = `
    <p class="muted small">The newest 300 entries. Search by name, action or detail.</p>
    <label>Search<input id="act-q" type="search" placeholder="Name, action or detail" /></label>
    <div id="act-list" class="table-wrap"></div>`;
  const list = body.querySelector("#act-list");
  const paint = (q) => {
    const s = q.trim().toLowerCase();
    const rows = all.filter((a) => !s || [a.by, a.action, detailsText(a.details)].join(" ").toLowerCase().includes(s));
    list.innerHTML = !rows.length ? emptyNote(all.length ? "No entries match your search" : "No activity recorded yet", all.length ? "Try a different name, action or word." : "Changes made in the app are logged here as people use it.") : `<table>
      <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr></thead>
      <tbody>${rows.map((a) => `<tr>
        <td data-label="When">${esc(when(a.at))}</td>
        <td data-label="Who">${esc(a.by || "")}</td>
        <td data-label="Action">${esc(a.action || "")}</td>
        <td data-label="Details">${esc(detailsText(a.details))}</td>
      </tr>`).join("")}</tbody></table>`;
  };
  body.querySelector("#act-q").addEventListener("input", (e) => paint(e.target.value));
  paint("");
}

async function showSessions(body) {
  body.innerHTML = `
    <p class="muted small">Each sign-in session, with how many things were done in it. Times are in the shop's time zone.</p>
    <div class="form-grid"><label>Show sessions from<input id="ss-from" type="date" value="${daysAgoISO(7)}" /></label></div>
    <div id="ss-out"><div class="skeleton"></div></div>`;

  const run = async () => {
    const from = new Date(`${body.querySelector("#ss-from").value || daysAgoISO(7)}T00:00:00`);
    body.querySelector("#ss-out").innerHTML = `<div class="skeleton"></div>`;
    const snap = await getDocs(query(collection(db, "audit"), where("at", ">=", from)));
    const sessions = groupSessions(snap.docs.map((d) => d.data()));
    body.querySelector("#ss-out").innerHTML = `
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Staff</th><th>First action</th><th>Last action</th><th class="r">Actions</th><th>Most common</th></tr></thead>
        <tbody>${sessions.map((s) => {
          const top = Object.entries(s.actions).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a, n]) => `${esc(a)} (${n})`).join(", ");
          return `<tr>
            <td data-label="Staff"><strong>${esc(s.by || "Unknown")}</strong></td>
            <td data-label="First action">${fmt(s.first)}</td>
            <td data-label="Last action">${fmt(s.last)}</td>
            <td data-label="Actions" class="r">${s.count}</td>
            <td data-label="Most common">${top}</td>
          </tr>`;
        }).join("") || `<tr><td colspan="5" class="muted center">No activity in this period.</td></tr>`}</tbody>
      </table></div>`;
  };
  body.querySelector("#ss-from").addEventListener("change", run);
  await run();
}

export async function render(el, view = "log") {
  // Each view needs its own permission: the Activity log (activity) and the Sessions view (staffsessions).
  const canLog = can("activity");
  const canSessions = can("staffsessions");
  if (!canLog && canSessions) view = "sessions";
  if (canLog && !canSessions) view = "log";
  el.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("partners")} Staff activity</h3></header>
      ${canLog && canSessions ? `<div class="segmented" role="tablist" aria-label="Staff activity views">
        <button type="button" role="tab" data-view="log" aria-selected="${view === "log"}" class="${view === "log" ? "on" : ""}">Activity log</button>
        <button type="button" role="tab" data-view="sessions" aria-selected="${view === "sessions"}" class="${view === "sessions" ? "on" : ""}">Sessions</button>
      </div>` : ""}
      <div id="act-body"><div class="skeleton"></div></div>
    </section>`;
  const body = el.querySelector("#act-body");
  const show = (v) => {
    el.querySelectorAll("[data-view]").forEach((b) => {
      const on = b.dataset.view === v;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    body.innerHTML = `<div class="skeleton"></div>`;
    return v === "sessions" ? showSessions(body) : showLog(body);
  };
  el.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => show(b.dataset.view)));
  await show(view);
}
