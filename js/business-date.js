// The business date, shared by the app and the server. It follows the end of day records, so the day being
// worked on is always the day that is still open:
// - a reopened day, if there is one, is the business date (the oldest reopened day);
// - otherwise it is the day after the latest closed day.
// With no records in the window the caller falls back to the clock.
import { shiftISO } from "./timezones.js";

export const RECORD_WINDOW_DAYS = 90;

/**
 * statusByDate: Map of "YYYY-MM-DD" to "closed" or "reopened". Returns null when there is nothing to go by.
 * Days before the operation start are not business days, so an old reopened day from before the start is ignored.
 */
export function businessDateFrom(statusByDate, start = "") {
  let reopened = null;
  let lastClosed = null;
  for (const [date, status] of statusByDate) {
    if (isDay(start) && date < start) continue;
    if (status === "reopened" && (!reopened || date < reopened)) reopened = date;
    if (status === "closed" && (!lastClosed || date > lastClosed)) lastClosed = date;
  }
  if (reopened) return reopened;
  return lastClosed ? shiftISO(lastClosed, 1) : null;
}

/** True for a yyyy-mm-dd date. */
export const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

/** The operation start date: days before it are not business days. Empty or invalid means no start date. */
export function clampToStart(date, start) {
  return isDay(start) && date < start ? start : date;
}

// A night run at or after this many minutes (12:00) is an evening run: it ends the day in progress.
// Earlier run times (for example 02:00) end the day before, as the calendar moves on.
export const EVENING_RUN_MINUTES = 720;

/**
 * The business date when there are no end of day records and no start date: the calendar date,
 * but before an after-midnight run time it is still the previous day. An evening run keeps the calendar date all day.
 */
export function clockBusinessDate(calendar, minutes, runMinutes, enabled) {
  if (!enabled || runMinutes >= EVENING_RUN_MINUTES) return calendar;
  return minutes >= runMinutes ? calendar : shiftISO(calendar, -1);
}

/**
 * Is the automatic night run due to close the business day?
 * - business: the open business day; calendar: today in the shop's zone.
 * - openedAtMs: when that day opened (the moment the day before was closed; 0 when unknown).
 * - runMomentMs: today's run moment (the run time on today's date), in milliseconds.
 * A day before today is always due. Today's day is due only for an evening run, and only if it opened before this run.
 * A day after today is never due.
 */
export function nightRunDue({ business, calendar, runMinutes, openedAtMs = 0, runMomentMs = 0 }) {
  if (!isDay(business) || !isDay(calendar) || business > calendar) return false;
  if (business < calendar) return true;
  return runMinutes >= EVENING_RUN_MINUTES && openedAtMs < runMomentMs;
}
