// Small helpers shared by the accounting tabs in js/accounting/. Each tab lives in its own file.
import { db, collection, getDocs, query, where, orderBy, limit } from "../firebase.js";
import { esc, money } from "../core.js";

export async function loadAccounts() {
  const snap = await getDocs(collection(db, "accounts"));
  return snap.docs.map((d) => ({ code: d.id, ...d.data() })).sort((a, b) => a.code.localeCompare(b.code));
}

export async function loadSegmentList() {
  const snap = await getDocs(collection(db, "segments"));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id));
}

// Journal vouchers between two ISO dates (inclusive), oldest first.
export async function journalBetween(from, to, max = 5000) {
  const snap = await getDocs(query(collection(db, "journal"), where("date", ">=", from), where("date", "<=", to), orderBy("date", "asc"), limit(max)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// Natural balance of an account: revenue and liabilities are credit-natured, the rest debit-natured.
export const naturalAmount = (type, debit, credit) =>
  type === "revenue" || type === "liability" || type === "equity" ? (Number(credit) || 0) - (Number(debit) || 0) : (Number(debit) || 0) - (Number(credit) || 0);

export const monthKey = (date) => String(date || "").slice(0, 7);

// The last n months as YYYY-MM keys, oldest first, ending with the given month (default: this month).
export function monthsBack(n, endKey) {
  const now = new Date();
  const [ey, em] = (endKey || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`).split("-").map(Number);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(ey, em - 1 - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

export const monthLabel = (key) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en", { month: "short", year: "2-digit" });
};

export const monthRange = (key) => {
  const [y, m] = key.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return [`${key}-01`, `${key}-${String(last).padStart(2, "0")}`];
};

export const moneyCell = (n) => `<span class="${n < 0 ? "danger-text" : ""}">${money(n)}</span>`;
export { esc, money };

// Drill-down: a row in a report (trial balance, income statement) names an account; the ledger opens on it.
let drillCode = null;
export const setDrill = (code) => { drillCode = code; };
export const takeDrill = () => { const code = drillCode; drillCode = null; return code; };

// Day arithmetic on ISO dates without time zone surprises. A day past the end of a month moves to the last day.
export function addMonthsISO(dateISO, months) {
  const [y, m, d] = dateISO.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d, last);
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addDaysISO(dateISO, days) {
  const [y, m, d] = dateISO.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);

// Opens a blob in a new tab or downloads a file. Used for attachments and exported packs.
export function downloadBytes(name, bytes, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
