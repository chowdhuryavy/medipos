// Accounting periods. One range decides what can be posted: the months from one month to another are open,
// and every other month is closed. The range is stored in periods/range. Until a range is set, every month is open.
import { db, doc, getDoc, setDoc, serverTimestamp } from "./firebase.js";
import { audit, session, todayISO } from "./core.js";

export const periodOf = (date) => String(date || "").slice(0, 7);
const rangeRef = () => doc(db, "periods", "range");

/** The open range {from, to} as YYYY-MM keys, or null when no range is set (every month is open). */
export async function openRange(read = (ref) => getDoc(ref)) {
  const snap = await read(rangeRef());
  const d = snap.exists() ? snap.data() : null;
  return d && d.from && d.to ? { from: d.from, to: d.to } : null;
}

/** True when a month key falls inside the open range (or no range is set). */
export function isOpenMonth(key, range) {
  return !range || (key >= range.from && key <= range.to);
}

/** Predicate for the screens: is this date's month closed? Reads the range once. */
export async function closedDateCheck() {
  const range = await openRange().catch(() => null);
  return (date) => !isOpenMonth(periodOf(date), range);
}

/**
 * Throws when any of the given dates is in a closed month.
 * Pass tx.get inside a transaction, so the check and the write belong to the same commit.
 * Call it before any write in that transaction.
 */
export async function assertPeriodsOpen(dates, read = (ref) => getDoc(ref)) {
  const range = await openRange(read);
  for (const date of dates.filter(Boolean)) {
    const key = periodOf(date);
    if (!isOpenMonth(key, range)) {
      throw new Error(`The period ${key} is closed. Only ${range.from} to ${range.to} is open. Change the range in Accounting → Periods to post here.`);
    }
  }
}

/** Sets the open range. Everything outside it is closed. Only the administrator may do this (the rules check it). */
export async function setOpenRange(from, to) {
  await setDoc(rangeRef(), {
    from, to,
    setAt: serverTimestamp(),
    setBy: session.name || session.uid || "",
  });
  await audit("period.range", { from, to });
}

/** Text for the open range, for the screens. */
export function openRangeText(range) {
  if (!range) return "every month is open (no range set)";
  return range.from === range.to ? range.from : `${range.from} to ${range.to}`;
}
