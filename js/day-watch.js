// Keeps the business date in step with the end of day records, and asks when the calendar has moved past it.
import { db, collection, query, where, onSnapshot } from "./firebase.js";
import { setDayRecords, endOfDayPending, calendarToday, openModal, dmy, esc } from "./core.js";
import { RECORD_WINDOW_DAYS } from "./business-date.js";
import { shiftISO } from "./timezones.js";

let stopWatch = null;
let asked = false;
// A listener stops for good after an error, so it is started again. Until it has failed a few times, the last known records are kept.
let retryTimer = null;
let failures = 0;
let haveRecords = false;
// Held while a day is being closed, so the prompt does not appear in the middle of that screen (the page reloads after it).
let held = false;
export function holdEodPrompt(on) {
  held = !!on;
  if (!on) askEndOfDay();
}
const MAX_FAILURES_BEFORE_CLOCK = 3;

// Only asked once the closed-day list has been read. Before that, the start date or the clock is only a guess.
function askEndOfDay() {
  if (!haveRecords || held) return;
  const p = endOfDayPending();
  if (!p || asked) return;
  asked = true;
  openModal("Business date is behind", `
    <div class="app-alert tone-warn">
      <h3 class="aa-title">Today is ${esc(dmy(p.calendar))}</h3>
      <p class="aa-msg">The business date is still ${esc(dmy(p.business))}, and that day has not been closed. Run end of day for ${esc(dmy(p.business))} now, or keep working on ${esc(dmy(p.business))}?</p>
      <div class="form-actions">
        <button class="btn ghost" type="button" data-keep>Keep working on ${esc(dmy(p.business))}</button>
        <button class="btn primary" type="button" data-eod>Run end of day</button>
      </div>
    </div>`, (body, close) => {
    body.querySelector("[data-keep]").addEventListener("click", () => close());
    body.querySelector("[data-eod]").addEventListener("click", () => { close(); location.hash = "#/nightclose"; });
  }, { center: true, stack: true });
}

/** Shown beside the business date in the header while the calendar is ahead of it. */
export function behindNote() {
  const p = endOfDayPending();
  return p ? ` · today ${dmy(p.calendar)}` : "";
}

export function startDayWatch() {
  if (stopWatch) stopWatch();
  const start = shiftISO(calendarToday(), -RECORD_WINDOW_DAYS);
  stopWatch = onSnapshot(query(collection(db, "nightCloses"), where("date", ">=", start)), (snap) => {
    failures = 0;
    haveRecords = true;
    clearTimeout(retryTimer);
    const map = new Map();
    snap.forEach((d) => map.set(d.id, d.data().status));
    setDayRecords(map);
    askEndOfDay();
  }, () => {
    failures++;
    console.warn("Day records listener failed", failures);
    // Try again shortly: a sign-in still finishing or a dropped connection must not leave the business date stuck.
    clearTimeout(retryTimer);
    retryTimer = setTimeout(startDayWatch, Math.min(failures, 6) * 5000);
    // The last known records are kept. Only when none were ever read, and reading keeps failing, does the business date
    // fall back to the start date or the clock.
    if (failures >= MAX_FAILURES_BEFORE_CLOCK && !haveRecords) setDayRecords(null);
    askEndOfDay();
  });
}
