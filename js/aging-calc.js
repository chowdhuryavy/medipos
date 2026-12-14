// Customer aging. Receipts are applied to the oldest open credit sale first (FIFO), then the balance left in each
// sale is placed in an age bucket. Pure functions, so they can be checked without the database.

const r2 = (n) => Math.round(n * 100) / 100;

/** Credit part of a sale: the amount paid "on account". Voided sales carry no credit. */
export function creditOf(sale) {
  if (sale.status === "voided") return 0;
  return r2((sale.payments || []).filter((p) => p.key === "credit").reduce((s, p) => s + (Number(p.amount) || 0), 0));
}

/** Whole days between a yyyy-mm-dd date and an as-of date. */
export function ageDays(date, asOf) {
  return Math.round((new Date(`${asOf}T00:00:00`) - new Date(`${date}T00:00:00`)) / 86400000);
}

export const BUCKETS = ["0–30", "31–60", "61–90", "90+"];
export function bucketOf(days) {
  if (days <= 30) return 0;
  if (days <= 60) return 1;
  if (days <= 90) return 2;
  return 3;
}

/**
 * @param {Array<{id, invoiceNo, date, status, payments}>} sales  sales on account, any order
 * @param {number} receiptsTotal  money the customer has paid in the same window
 * @param {string} asOf  yyyy-mm-dd
 * @returns {{open: Array, buckets: number[], openTotal: number, unallocated: number}}
 */
export function allocate(sales, receiptsTotal, asOf) {
  const credit = sales
    .map((s) => ({ id: s.id, invoiceNo: s.invoiceNo, date: s.date, amount: creditOf(s) }))
    .filter((s) => s.amount > 0.005 && s.date)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let left = r2(Number(receiptsTotal) || 0);
  const open = [];
  for (const s of credit) {
    const applied = Math.min(s.amount, left);
    left = r2(left - applied);
    const due = r2(s.amount - applied);
    if (due > 0.005) open.push({ ...s, applied, due, days: ageDays(s.date, asOf), bucket: bucketOf(ageDays(s.date, asOf)) });
  }
  const buckets = [0, 0, 0, 0];
  open.forEach((o) => { buckets[o.bucket] = r2(buckets[o.bucket] + o.due); });
  return { open, buckets, openTotal: r2(buckets.reduce((a, b) => a + b, 0)), unallocated: left };
}
