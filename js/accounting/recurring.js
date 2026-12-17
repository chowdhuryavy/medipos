// Recurring entries tab: a template (for example monthly rent) that posts a balanced voucher on its due dates.
// Posting is a button press, not a background job, so each post is visible and checked against the open periods.
import { db, collection, doc, getDocs, query, orderBy, addDoc, updateDoc, deleteDoc, serverTimestamp } from "../firebase.js";
import { onAction, esc, money, toast, icon, canAct, todayISO, round2, confirmBox, isPostable, session } from "../core.js";
import { loadAccounts } from "./shared.js";
import { postOrRequest } from "./post-entry.js";

const EVERY = { monthly: 1, quarterly: 3, yearly: 12 };
const LABEL = { monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly" };

export async function viewRecurring(body) {
  const accounts = await loadAccounts();
  const postable = accounts.filter(isPostable);
  const accOpts = postable.map((a) => `<option value="${esc(a.code)}">${esc(a.code)} · ${esc(a.name)}</option>`).join("");
  const canEdit = canAct("accounting", "edit");
  const canDelete = canAct("accounting", "delete");
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Recurring entries</h3><div class="grow"></div>
        ${canEdit ? `<button class="btn ghost" id="rc-post" type="button">${icon("check")}<span>Post due entries</span></button>` : ""}
      </div>
      <p class="muted small">Each template posts one debit and one credit. Press Post due entries on or after the due date. Each posting is a normal numbered voucher.</p>
      ${canEdit ? `<form id="rc-form" class="form-grid">
        <label>Name<input name="name" required autocomplete="off" placeholder="e.g. Shop rent" /></label>
        <label>Narration<input name="memo" required autocomplete="off" placeholder="e.g. Rent for the shop" /></label>
        <label>Debit account<select name="debit" required>${accOpts}</select></label>
        <label>Credit account<select name="credit" required>${accOpts}</select></label>
        <label>Amount<input name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" required /></label>
        <label>Frequency<select name="every">${Object.entries(LABEL).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
        <label>First due date<input name="start" type="date" required value="${todayISO()}" /></label>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("plus")}<span>Add template</span></button></div>
      </form>` : ""}
      <div class="table-wrap" id="rc-list"><div class="skeleton"></div></div>
    </section>`;

  const accName = (code) => accounts.find((a) => a.code === code)?.name || code;
  let templates = [];
  const load = async () => {
    const snap = await getDocs(query(collection(db, "recurringEntries"), orderBy("nextDate", "asc")));
    templates = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    body.querySelector("#rc-list").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>Name</th><th>Debit → Credit</th><th class="r">Amount</th><th>Frequency</th><th>Next due</th><th>Status</th><th></th></tr></thead>
        <tbody>${templates.map((t) => `<tr>
            <td data-label="Name">${esc(t.name)}<div class="muted small">${esc(t.memo || "")}</div></td>
            <td data-label="Debit → Credit">${esc(t.debit)} ${esc(accName(t.debit))}<div class="muted small">→ ${esc(t.credit)} ${esc(accName(t.credit))}</div></td>
            <td data-label="Amount" class="r">${money(t.amount)}</td>
            <td data-label="Frequency">${esc(LABEL[t.every] || t.every)}</td>
            <td data-label="Next due">${esc(t.nextDate)}${t.active !== false && t.nextDate <= todayISO() ? ` <span class="badge warn">due</span>` : ""}</td>
            <td data-label="Status"><span class="badge ${t.active === false ? "" : "ok"}">${t.active === false ? "Paused" : "Active"}</span></td>
            <td class="actions">
              ${canEdit ? `<button class="btn ghost sm" data-toggle="${esc(t.id)}" type="button">${t.active === false ? "Resume" : "Pause"}</button>` : ""}
              ${canDelete ? `<button class="btn ghost sm danger-text" data-del="${esc(t.id)}" type="button">Delete</button>` : ""}
            </td></tr>`).join("") || `<tr><td colspan="7" class="muted center">No recurring entries yet.</td></tr>`}
        </tbody>
      </table>`;
  };

  body.querySelector("#rc-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const amount = round2(Number(f.amount));
    try {
      if (f.debit === f.credit) throw new Error("The debit and credit accounts must be different.");
      if (!(amount > 0)) throw new Error("Enter an amount above zero.");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(f.start || ""))) throw new Error("Choose the first date.");
      await addDoc(collection(db, "recurringEntries"), {
        name: String(f.name).trim(), memo: String(f.memo).trim(), debit: f.debit, credit: f.credit, amount,
        every: f.every, nextDate: f.start, anchorDay: Number(String(f.start).slice(8, 10)), active: true, createdBy: session.name || "", createdAt: serverTimestamp(),
      });
      toast("Template added", "success");
      e.target.reset();
      load();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  onAction(body.querySelector("#rc-post"), async () => {
    const due = templates.filter((t) => t.active !== false && t.nextDate <= todayISO());
    if (!due.length) return toast("Nothing is due", "info");
    const ok = await confirmBox(`Post ${due.length} due entr${due.length === 1 ? "y" : "ies"} now?`, { title: "Post due entries", confirmText: "Post" });
    if (!ok) return;
    let posted = 0;
    let sent = 0;
    for (const t of due) {
      // A template stops at the first failure (for example a closed month), so no date is skipped silently.
      let date = t.nextDate;
      try {
        while (date <= todayISO()) {
          const r = await postOrRequest({
            date, memo: `${t.memo} (${t.name})`,
            lines: [{ account: t.debit, debit: t.amount }, { account: t.credit, credit: t.amount }],
          }, "journal.recurring");
          if (r.requested) sent++; else posted++;
          date = nextRunDate(date, EVERY[t.every] || 1, t.anchorDay);
        }
        await updateDoc(doc(db, "recurringEntries", t.id), { nextDate: date });
      } catch (err) {
        await updateDoc(doc(db, "recurringEntries", t.id), { nextDate: date }).catch(() => {});
        toast(`${t.name} stopped: ${err.message}`, "error");
        break;
      }
    }
    toast(`${posted} entr${posted === 1 ? "y" : "ies"} posted${sent ? `, ${sent} sent for approval` : ""}`, posted || sent ? "success" : "info");
    load();
  });

  body.querySelector("#rc-list").addEventListener("click", async (e) => {
    const tg = e.target.closest("[data-toggle]");
    const del = e.target.closest("[data-del]");
    if (tg) {
      const t = templates.find((x) => x.id === tg.dataset.toggle);
      await updateDoc(doc(db, "recurringEntries", tg.dataset.toggle), { active: t?.active === false });
      load();
    }
    if (del) {
      const t = templates.find((x) => x.id === del.dataset.del);
      if (!(await confirmBox(`Delete the template "${t?.name}"? Vouchers already posted are kept.`, { title: "Delete template", confirmText: "Delete", tone: "error" }))) return;
      await deleteDoc(doc(db, "recurringEntries", del.dataset.del));
      load();
    }
  });
  load();
}

/** The next run date. A monthly entry keeps the day it started on (31 goes to the last day of a short month, then back to 31). */
export function nextRunDate(date, months, anchorDay) {
  const day = Number(anchorDay) || Number(String(date).slice(8, 10));
  const [y, m] = date.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}
