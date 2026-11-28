// Accounting periods. A period is one calendar month, stored as periods/YYYY-MM.
// A month with no record is open. A closed month takes no reversals and no manual entries dated in it.
import { db, doc, getDoc, getDocs, collection, setDoc, writeBatch, serverTimestamp } from "./firebase.js";
import { audit, session, todayISO } from "./core.js";

export const periodOf = (date) => String(date || "").slice(0, 7);
export const periodRef = (key) => doc(db, "periods", key);

/** Set of closed period keys, e.g. "2026-10". Used to decide what the screen may offer. */
export async function closedPeriodSet() {
  try {
    const snap = await getDocs(collection(db, "periods"));
    return new Set(snap.docs.filter((d) => d.data().status === "closed").map((d) => d.id));
  } catch {
    return new Set();
  }
}

/**
 * Throws when any of the given dates falls in a closed period.
 * Pass tx.get inside a transaction, so the check and the write belong to the same commit.
 * Call it before any write in that transaction.
 */
export async function assertPeriodsOpen(dates, read = (ref) => getDoc(ref)) {
  const keys = [...new Set(dates.filter(Boolean).map(periodOf))];
  for (const key of keys) {
    const snap = await read(periodRef(key));
    if (snap.exists() && snap.data().status === "closed") {
      throw new Error(`The period ${key} is closed. Reopen it in Accounting → Periods to post here.`);
    }
  }
}

export async function setPeriodStatus(key, status) {
  await setDoc(periodRef(key), {
    status,
    [status === "closed" ? "closedAt" : "reopenedAt"]: serverTimestamp(),
    [status === "closed" ? "closedBy" : "reopenedBy"]: session.name || session.uid || "",
  }, { merge: true });
  await audit(status === "closed" ? "period.close" : "period.reopen", { period: key });
}

/** Sets many periods in one batch. changes = [{ key, status }]. Only the administrator may do this (the rules check it). */
export async function setPeriodStatuses(changes, rangeLabel) {
  const batch = writeBatch(db);
  for (const { key, status } of changes) {
    batch.set(periodRef(key), {
      status,
      [status === "closed" ? "closedAt" : "reopenedAt"]: serverTimestamp(),
      [status === "closed" ? "closedBy" : "reopenedBy"]: session.name || session.uid || "",
    }, { merge: true });
  }
  await batch.commit();
  await audit("period.range", {
    range: rangeLabel,
    opened: changes.filter((c) => c.status === "open").length,
    closed: changes.filter((c) => c.status === "closed").length,
  });
}

/** Every period record as a Map of key to data. Empty when the records cannot be read. */
export async function periodRecords() {
  const snap = await getDocs(collection(db, "periods"));
  return new Map(snap.docs.map((d) => [d.id, d.data()]));
}

const monthIndex = (k) => Number(k.slice(0, 4)) * 12 + Number(k.slice(5, 7)) - 1;
const monthKeyOf = (i) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;

/** The open months from a year back to a year ahead, as text such as "2026-11 to 2026-12". A month with no record is open. */
export function openPeriodText(records, today = todayISO()) {
  const cur = monthIndex(today.slice(0, 7));
  const runs = [];
  let start = null, last = null;
  for (let i = cur - 12; i <= cur + 12; i++) {
    if (records.get(monthKeyOf(i))?.status !== "closed") {
      if (start === null) start = i;
      last = i;
    } else if (start !== null) {
      runs.push([start, last]);
      start = null;
    }
  }
  if (start !== null) runs.push([start, last]);
  return runs.map(([a, b]) => (a === b ? monthKeyOf(a) : `${monthKeyOf(a)} to ${monthKeyOf(b)}`)).join(", ") || "none";
}
