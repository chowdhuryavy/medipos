// Accounting periods. A period is one calendar month, stored as periods/YYYY-MM.
// A month with no record is open. A closed month takes no reversals and no manual entries dated in it.
import { db, doc, getDoc, getDocs, collection, setDoc, writeBatch, serverTimestamp } from "./firebase.js";
import { audit, session } from "./core.js";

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
