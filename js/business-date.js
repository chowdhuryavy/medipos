// The business date, shared by the app and the server. It follows the end of day records, so the day being
// worked on is always the day that is still open:
// - a reopened day, if there is one, is the business date (the oldest reopened day);
// - otherwise it is the day after the latest closed day.
// With no records in the window the caller falls back to the clock.
import { shiftISO } from "./timezones.js";

export const RECORD_WINDOW_DAYS = 90;

/** statusByDate: Map of "YYYY-MM-DD" to "closed" or "reopened". Returns null when there is nothing to go by. */
export function businessDateFrom(statusByDate) {
  let reopened = null;
  let lastClosed = null;
  for (const [date, status] of statusByDate) {
    if (status === "reopened" && (!reopened || date < reopened)) reopened = date;
    if (status === "closed" && (!lastClosed || date > lastClosed)) lastClosed = date;
  }
  if (reopened) return reopened;
  return lastClosed ? shiftISO(lastClosed, 1) : null;
}
