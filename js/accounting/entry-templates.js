// Entry templates tab: a saved set of lines (accounts, amounts and segments) that posts as a normal voucher on a chosen date.
// Posting checks the segment rules set per account in the Chart of accounts, so a template cannot skip a mandatory segment.
import { db, collection, getDocs, query, orderBy, addDoc, deleteDoc, doc, serverTimestamp } from "../firebase.js";
import { esc, money, toast, icon, canAct, session, todayISO, round2, confirmBox, isPostable } from "../core.js";
import { loadAccounts, loadSegmentList } from "./shared.js";
import { postOrRequest } from "./post-entry.js";

export async function viewEntryTemplates(body) {
  const [accounts, segments] = await Promise.all([loadAccounts(), loadSegmentList()]);
  const accountOf = new Map(accounts.map((a) => [a.code, a]));
  const t0 = segments.filter((s) => Number(s.level) === 0);
  const t1 = segments.filter((s) => Number(s.level) === 1);
  const canEdit = canAct("accounting", "edit");
  const canDelete = canAct("accounting", "delete");
  const accOpts = accounts.filter(isPostable).map((a) => `<option value="${esc(a.code)}">${esc(a.code)} · ${esc(a.name)}</option>`).join("");
  const t0Opts = `<option value="">—</option>${t0.map((s) => `<option value="${esc(s.id)}">${esc(s.id)} ${esc(s.name || "")}</option>`).join("")}`;
  const t1Opts = `<option value="">—</option>${t1.map((s) => `<option value="${esc(s.id)}">${esc(s.id)} ${esc(s.name || "")}</option>`).join("")}`;

  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Entry templates</h3></div>
      <p class="muted small">A template is a fixed set of lines. Posting it creates one normal numbered voucher on the date you choose.</p>
      ${canEdit ? `<form id="et-form" class="form-grid">
        <label>Template name<input name="name" required autocomplete="off" placeholder="e.g. Daily petty cash" /></label>
        <label>Narration<input name="memo" required autocomplete="off" /></label>
        <div class="span-2" id="et-lines"></div>
        <div class="form-actions span-2"><button class="btn ghost" type="button" id="et-addline">${icon("plus")}<span>Add line</span></button></div>
        <div class="span-2 muted small" id="et-balance"></div>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("check")}<span>Save template</span></button></div>
      </form>` : ""}
      <h4>Saved templates</h4>
      <div class="table-wrap" id="et-list"><div class="skeleton"></div></div>
    </section>`;

  const linesBox = body.querySelector("#et-lines");
  const lineRow = () => `<div class="et-line">
      <select name="account" aria-label="Account">${accOpts}</select>
      <input name="debit" type="number" min="0" step="0.01" inputmode="decimal" placeholder="Debit" aria-label="Debit" />
      <input name="credit" type="number" min="0" step="0.01" inputmode="decimal" placeholder="Credit" aria-label="Credit" />
      <select name="t0" aria-label="Segment T0">${t0Opts}</select>
      <select name="t1" aria-label="Segment T1">${t1Opts}</select>
      <button class="icon-btn sm" type="button" data-rm aria-label="Remove line">${icon("x")}</button></div>`;
  const recalc = () => {
    const rows = [...linesBox.querySelectorAll(".et-line")];
    const dr = round2(rows.reduce((s, r) => s + (Number(r.querySelector('[name="debit"]').value) || 0), 0));
    const cr = round2(rows.reduce((s, r) => s + (Number(r.querySelector('[name="credit"]').value) || 0), 0));
    body.querySelector("#et-balance").textContent = `Debits ${money(dr)} · Credits ${money(cr)} · ${dr === cr ? "Balanced" : `Out by ${money(Math.abs(dr - cr))}`}`;
  };
  const addLine = () => { linesBox.insertAdjacentHTML("beforeend", lineRow()); recalc(); };
  if (canEdit) {
    addLine(); addLine();
    body.querySelector("#et-addline").addEventListener("click", addLine);
    linesBox.addEventListener("click", (e) => { if (e.target.closest("[data-rm]") && linesBox.querySelectorAll(".et-line").length > 2) { e.target.closest(".et-line").remove(); recalc(); } });
    linesBox.addEventListener("input", recalc);
  }

  const readLines = () => [...linesBox.querySelectorAll(".et-line")].map((r) => {
    const seg = {};
    const t0v = r.querySelector('[name="t0"]').value, t1v = r.querySelector('[name="t1"]').value;
    if (t0v) seg.t0 = t0v;
    if (t1v) seg.t1 = t1v;
    return {
      account: r.querySelector('[name="account"]').value,
      debit: round2(Number(r.querySelector('[name="debit"]').value) || 0),
      credit: round2(Number(r.querySelector('[name="credit"]').value) || 0),
      ...(Object.keys(seg).length ? { seg } : {}),
    };
  }).filter((l) => l.debit || l.credit);

  // Lines to an account that needs a segment must carry it, the same rule the manual entry tab applies.
  const segmentProblem = (lines) => {
    for (const l of lines) {
      const acc = accountOf.get(l.account);
      if (acc?.segT0Required && !l.seg?.t0) return `Line ${l.account} · ${acc.name} needs a T0 segment.`;
      if (acc?.segT1Required && !l.seg?.t1) return `Line ${l.account} · ${acc.name} needs a T1 segment.`;
    }
    return null;
  };

  let templates = [];
  const load = async () => {
    const snap = await getDocs(query(collection(db, "entryTemplates"), orderBy("name", "asc"))).catch(() => null);
    if (!snap) { body.querySelector("#et-list").innerHTML = `<p class="muted">Templates could not be loaded. Publish the latest firestore.rules.</p>`; return; }
    templates = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    body.querySelector("#et-list").innerHTML = `
      <table class="stack-mobile">
        <thead><tr><th>Name</th><th>Narration</th><th class="r">Lines</th><th class="r">Total</th><th>Post</th><th></th></tr></thead>
        <tbody>${templates.map((t) => `<tr>
            <td data-label="Name"><strong>${esc(t.name)}</strong></td>
            <td data-label="Narration">${esc(t.memo || "")}</td>
            <td data-label="Lines" class="r">${(t.lines || []).length}</td>
            <td data-label="Total" class="r">${money((t.lines || []).reduce((s, l) => s + (Number(l.debit) || 0), 0))}</td>
            <td data-label="Post"><div class="filter-row"><input type="date" value="${todayISO()}" data-date="${esc(t.id)}" aria-label="Posting date" />
              <button class="btn primary sm" data-post="${esc(t.id)}" type="button">Post</button></div></td>
            <td class="actions">${canDelete ? `<button class="btn ghost sm danger-text" data-del="${esc(t.id)}" type="button">Delete</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="6" class="muted center">No templates yet.</td></tr>`}
        </tbody>
      </table>`;
  };

  body.querySelector("#et-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const lines = readLines();
    try {
      if (lines.length < 2) throw new Error("A template needs at least two lines.");
      if (lines.some((l) => l.debit && l.credit)) throw new Error("A line has a debit and a credit. Use one per line.");
      const dr = round2(lines.reduce((s, l) => s + l.debit, 0)), cr = round2(lines.reduce((s, l) => s + l.credit, 0));
      if (dr !== cr) throw new Error(`Not balanced: debits ${money(dr)}, credits ${money(cr)}.`);
      await addDoc(collection(db, "entryTemplates"), { name: String(f.name).trim(), memo: String(f.memo).trim(), lines, createdBy: session.name || "", createdAt: serverTimestamp() });
      toast("Template saved", "success");
      e.target.reset();
      linesBox.innerHTML = ""; addLine(); addLine();
      load();
    } catch (err) {
      toast(err?.code === "permission-denied" ? "You do not have permission to save templates." : err.message, "error");
    }
  });

  body.querySelector("#et-list").addEventListener("click", async (e) => {
    const post = e.target.closest("[data-post]");
    const del = e.target.closest("[data-del]");
    if (post) {
      const t = templates.find((x) => x.id === post.dataset.post);
      const date = body.querySelector(`[data-date="${t.id}"]`).value || todayISO();
      const problem = segmentProblem(t.lines || []);
      if (problem) return toast(problem, "error");
      if (!(await confirmBox(`Post "${t.name}" dated ${date}?`, { title: "Post template", confirmText: "Post" }))) return;
      try {
        const r = await postOrRequest({ date, memo: t.memo, lines: t.lines || [] }, "journal.template");
        if (r.requested) toast("Sent for approval. An approver will post it.", "info");
        else toast(`Posted ${r.jvNo}`, "success");
      } catch (err) {
        toast(err.message, "error");
      }
    }
    if (del) {
      const t = templates.find((x) => x.id === del.dataset.del);
      if (!(await confirmBox(`Delete the template "${t?.name}"? Vouchers already posted are kept.`, { title: "Delete template", confirmText: "Delete", tone: "error" }))) return;
      await deleteDoc(doc(db, "entryTemplates", del.dataset.del));
      load();
    }
  });

  load();
}
