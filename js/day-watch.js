// Keeps the business date in step with the end of day records, and asks when the calendar has moved past it.
import { db, collection, query, where, onSnapshot } from "./firebase.js";
import { setDayRecords, endOfDayPending, calendarToday, openModal, dmy, esc } from "./core.js";
import { RECORD_WINDOW_DAYS } from "./business-date.js";
import { shiftISO } from "./timezones.js";

let stopWatch = null;
let asked = false;

function askEndOfDay() {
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
    const map = new Map();
    snap.forEach((d) => map.set(d.id, d.data().status));
    setDayRecords(map);
    askEndOfDay();
  }, () => {
    // No permission to read the records: the business date follows the clock.
    setDayRecords(null);
    askEndOfDay();
  });
}
