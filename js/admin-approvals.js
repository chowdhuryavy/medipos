// Admin → Approvals & limits. One panel per kind of action, opened from a row of tabs: POS discounts, voiding a sale,
// refunds, reopening a sale, and manual journal entries. Each panel sets whether approval is needed, how many approvals
// (1 to 5, in order) and who gives each one, and who is exempt. Saved to settings/approvals; the database rules and the
// server read the same document.
import { db, collection, doc, getDoc, getDocs, setDoc, serverTimestamp } from "./firebase.js";
import { esc, onSubmit, toast, audit, session, settings, hideSuperFrom, staffQuery, SUPER_ROLE, roles } from "./core.js";
import { KINDS, MAX_APPROVALS, normalisePolicy } from "./approval-core.js";

const INFO = {
  discount: { tab: "Discounts", title: "Discounts at the sale screen (POS)", what: "a discount above the limit", note: "A discount at or below the limit never needs approval." },
  void: { tab: "Voiding", title: "Voiding a closed sale (POS)", what: "voiding a closed sale", note: "Turn this off to let the till void sales directly." },
  return: { tab: "Refunds", title: "Refunds and returns (POS and Returns)", what: "a refund above the limit", note: "Turn this off to let the till refund directly." },
  reopen: { tab: "Reopening", title: "Reopening a closed sale (Bills)", what: "reopening a closed sale into open bills", note: "Turn this off to let the till reopen sales directly." },
  journal: { tab: "Journal", title: "Manual journal entries (Accounting)", what: "a manual entry above the threshold", note: "Entries wait in the Approval queue. When nobody is set here, people with Accounting edit rights approve." },
};
const TOGGLE = ["void", "return", "reopen"];

const unique = (xs) => [...new Set(xs)];

// The same roles the Roles page shows (the app loads them at sign-in). The super admin role is not a role people are given.
async function loadRoles() {
  return Object.entries(roles).filter(([key]) => key !== SUPER_ROLE).map(([key, r]) => ({ key, label: r?.label || key }));
}

async function loadPeople() {
  const snap = await getDocs(staffQuery()).catch(() => null);
  if (!snap) return [];
  return hideSuperFrom(snap.docs, (d) => d.data())
    .map((d) => ({ uid: d.id, name: d.data().name || d.data().email || d.id, role: d.data().role || "", active: d.data().active === true }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Tick boxes shown as chips. Ticked chips keep their saved state.
const chips = (name, items, chosen) => items.length
  ? items.map((it) => `<label class="apol-chip"><input type="checkbox" name="${name}" value="${esc(it.value)}" ${chosen.includes(it.value) ? "checked" : ""} /><span>${esc(it.label)}</span></label>`).join("")
  : `<span class="muted small">None yet.</span>`;

// Limits for particular roles or people. A blank box means "use the default above".
function limitsBlock(kind, s, roleItems, people, unit) {
  const lim = s.limits || { roles: {}, users: {} };
  const field = (name, label, value) => `<label class="apol-limit">${esc(label)}<span class="apol-limit-input"><input name="${name}" type="number" min="0" ${unit === "pct" ? `max="100"` : ""} step="0.01" inputmode="decimal" value="${value ?? ""}" placeholder="default" /><small class="muted">${unit === "pct" ? "%" : "amount"}</small></span></label>`;
  const roleFields = roleItems.map((r) => field(`${kind}-lim-role-${r.value}`, r.label, lim.roles[r.value])).join("");
  const personFields = people.map((u) => field(`${kind}-lim-user-${u.value}`, u.label, lim.users[u.value])).join("");
  return `<details class="apol-more"><summary>Limits for particular roles and people</summary>
    <p class="muted small">Leave a box blank to use the default above. A person's own limit overrides their role's limit.</p>
    <strong class="small">By role</strong><div class="apol-limits">${roleFields}</div>
    <strong class="small">By person</strong><div class="apol-limits">${personFields || `<span class="muted small">No staff yet.</span>`}</div>
  </details>`;
}
// Reads the limit boxes back. Only boxes with a number are kept.
function collectLimits(f, kind, roleItems, people) {
  const out = { roles: {}, users: {} };
  for (const r of roleItems) { const v = f.get(`${kind}-lim-role-${r.value}`); if (v !== null && v !== "") out.roles[r.value] = Number(v); }
  for (const u of people) { const v = f.get(`${kind}-lim-user-${u.value}`); if (v !== null && v !== "") out.users[u.value] = Number(v); }
  return out;
}

function panel(kind, s, roleItems, people, selected) {
  const info = INFO[kind];
  const steps = Array.from({ length: MAX_APPROVALS }, (_, i) => s.steps[i] || { roles: [], uids: [] });

  const limit = kind === "discount"
    ? `<label>Discount limit (%)<input name="discount-limit" type="number" min="0" max="100" step="0.01" inputmode="decimal" value="${s.limitPct}" required /><small class="muted">A discount above this needs approval. 100 means never.</small></label>
       <label>Approved discount stays usable for (minutes, 1 to 60)<input name="discount-valid" type="number" min="1" max="60" step="1" inputmode="numeric" value="${s.validMinutes}" required /></label>`
    : kind === "return"
      ? `<label>Refund limit (amount)<input name="return-limit" type="number" min="0" step="0.01" inputmode="decimal" value="${s.limitAmount}" required /><small class="muted">A refund above this needs approval. 0 means every refund needs approval.</small></label>`
      : kind === "journal"
        ? `<label>Entries above this amount need approval<input name="journal-limit" type="number" min="0" step="0.01" inputmode="decimal" value="${s.threshold || ""}" placeholder="0 = no approval" /></label>`
        : "";

  const toggle = TOGGLE.includes(kind)
    ? `<label class="apol-switch"><input type="checkbox" name="${kind}-enabled" ${s.enabled ? "checked" : ""} /><span>Ask for approval for ${esc(info.what)}</span></label>`
    : "";

  const count = `<label>Approvals needed<select name="${kind}-count">
      ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${s.requiredApprovals === n ? "selected" : ""}>${n === 1 ? "One approval" : `${n} approvals, in order`}</option>`).join("")}</select></label>`;

  const stepBlocks = steps.map((st, i) => `
    <div class="apol-step" data-step="${i}" ${i + 1 > s.requiredApprovals ? "hidden" : ""}>
      <div class="apol-step-head"><span class="apol-num">${i + 1}</span><strong>Approval ${i + 1}</strong><small class="muted">${i === 0 ? "First" : `After approval ${i}`}</small></div>
      <div class="apol-chip-row"><span class="apol-chip-title">Roles</span>${chips(`${kind}-s${i + 1}-roles`, roleItems, st.roles)}</div>
      <div class="apol-chip-row"><span class="apol-chip-title">People</span>${chips(`${kind}-s${i + 1}-uids`, people, st.uids)}</div>
    </div>`).join("");

  const exempt = `
    <div class="apol-step apol-exempt">
      <div class="apol-step-head"><strong>Exempt from approval</strong><small class="muted">These skip approval entirely.</small></div>
      <div class="apol-chip-row"><span class="apol-chip-title">Roles</span>${chips(`${kind}-exempt-roles`, roleItems, s.exemptRoles)}</div>
      <div class="apol-chip-row"><span class="apol-chip-title">People</span>${chips(`${kind}-exempt-uids`, people, s.exemptUids)}</div>
    </div>`;

  const limits = kind === "discount" ? limitsBlock(kind, s, roleItems, people, "pct") : kind === "return" ? limitsBlock(kind, s, roleItems, people, "amount") : "";

  return `<section class="apol-panel" data-kind="${kind}" ${selected ? "" : "hidden"}>
    <header class="apol-panel-head">
      <div><h4>${esc(info.title)}</h4><p class="muted small">${esc(info.note)}</p></div>
      ${toggle}
    </header>
    <p class="apol-rule" aria-live="polite"></p>
    <div class="apol-fields">${limit}${count}</div>
    <div class="apol-steps">${stepBlocks}</div>
    ${exempt}
    ${limits}
  </section>`;
}

export async function viewApprovalPolicy(body) {
  const snap = await getDoc(doc(db, "settings", "approvals")).catch(() => null);
  const p = normalisePolicy(snap?.exists() ? snap.data() : {}, 100);
  const roles = await loadRoles();
  const roleName = (k) => roles.find((r) => r.key === k)?.label || k;
  const people = (await loadPeople()).map((u) => ({
    value: u.uid,
    label: `${u.name}${u.role ? ` · ${roleName(u.role)}` : ""}${u.active ? "" : " (inactive)"}`,
  }));
  const roleItems = roles.map((r) => ({ value: r.key, label: r.label }));

  body.innerHTML = `
    <section class="card apol">
      <h3>Approvals & limits</h3>
      <p class="muted small">Choose an action, then set its rule. An administrator can always approve and is never locked out.
        Changes apply the next time each screen loads.</p>
      <div class="apol-tabs" role="tablist">
        ${KINDS.map((k, i) => `<button class="apol-tab${i === 0 ? " active" : ""}" type="button" role="tab" data-apol-tab="${k}" aria-selected="${i === 0}"><span>${esc(INFO[k].tab)}</span><small class="apol-state">On</small></button>`).join("")}
      </div>
      <form id="apol-form">
        ${KINDS.map((k, i) => panel(k, p[k], roleItems, people, i === 0)).join("")}
        <div class="apol-foot">
          <span class="apol-dirty" id="apol-dirty" hidden>Unsaved changes</span>
          <button class="btn primary" type="submit">Save approval rules</button>
        </div>
      </form>
    </section>`;

  const form = body.querySelector("#apol-form");
  const dirtyBar = body.querySelector("#apol-dirty");
  let dirty = false;
  const ticked = (scope) => [...scope.querySelectorAll("input[type=checkbox]:checked")].map((c) => c.closest("label").textContent.trim());

  const paint = () => {
    dirtyBar.hidden = !dirty;
    for (const k of KINDS) {
      const el = form.querySelector(`[data-kind="${k}"]`);
      const tab = body.querySelector(`[data-apol-tab="${k}"]`);
      const count = Math.min(MAX_APPROVALS, Math.max(1, Number(el.querySelector(`[name="${k}-count"]`).value) || 1));
      el.querySelectorAll("[data-step]").forEach((s) => { s.hidden = Number(s.dataset.step) >= count; });
      const toggle = el.querySelector(`[name="${k}-enabled"]`);
      const off = !!toggle && !toggle.checked;
      el.classList.toggle("is-off", off);
      tab.classList.toggle("is-off", off);
      tab.querySelector(".apol-state").textContent = off ? "Off" : "On";

      const chain = [];
      for (let i = 0; i < count; i++) {
        const who = ticked(el.querySelector(`[data-step="${i}"]`));
        chain.push(who.length ? who.join(", ") : (i === 0 ? "nobody chosen" : "same as approval 1"));
      }
      const exempt = el.querySelectorAll(`input[name^="${k}-exempt-"]:checked`).length;
      const rule = k === "discount" ? `Discount above ${el.querySelector('[name="discount-limit"]').value || "0"}%`
        : k === "return" ? `Refund above ${el.querySelector('[name="return-limit"]').value || "0"}`
        : k === "journal" ? (Number(el.querySelector('[name="journal-limit"]').value) > 0 ? `Entry above ${el.querySelector('[name="journal-limit"]').value}` : "Every entry goes ahead")
        : "Any use";
      el.querySelector(".apol-rule").textContent = off
        ? "Off: the till does this directly, with no approval."
        : `${rule} needs ${count === 1 ? "one approval" : `${count} approvals, in order`}: ${chain.join(" → ")}. ${exempt ? `${exempt} exempt.` : "No one is exempt."}`;
    }
  };

  body.querySelectorAll("[data-apol-tab]").forEach((tab) => tab.addEventListener("click", () => {
    const k = tab.dataset.apolTab;
    body.querySelectorAll("[data-apol-tab]").forEach((t) => { const on = t === tab; t.classList.toggle("active", on); t.setAttribute("aria-selected", String(on)); });
    form.querySelectorAll("[data-kind]").forEach((el) => { el.hidden = el.dataset.kind !== k; });
  }));
  form.addEventListener("input", () => { dirty = true; paint(); });
  form.addEventListener("change", () => { dirty = true; paint(); });
  paint();

  onSubmit(form, async (e) => {
    const f = new FormData(e.target);
    const pick = (n) => f.getAll(n).map(String);
    const limitPct = Number(f.get("discount-limit"));
    const validMinutes = Math.round(Number(f.get("discount-valid")));
    if (!(validMinutes >= 1 && validMinutes <= 60)) throw new Error("The approved discount validity must be between 1 and 60 minutes.");
    const limitAmount = Number(f.get("return-limit") || 0);
    const threshold = Number(f.get("journal-limit") || 0);
    if (!(limitPct >= 0 && limitPct <= 100)) throw new Error("The discount limit must be between 0 and 100.");
    if (!(limitAmount >= 0)) throw new Error("The refund limit cannot be negative.");
    if (!(threshold >= 0)) throw new Error("The journal threshold cannot be negative.");

    const policy = { updatedBy: session.name || "", updatedAt: serverTimestamp() };
    for (const kind of KINDS) {
      const n = Math.min(MAX_APPROVALS, Math.max(1, Math.floor(Number(f.get(`${kind}-count`))) || 1));
      const steps = Array.from({ length: n }, (_, i) => ({ roles: pick(`${kind}-s${i + 1}-roles`), uids: pick(`${kind}-s${i + 1}-uids`) }));
      policy[kind] = {
        enabled: TOGGLE.includes(kind) ? f.get(`${kind}-enabled`) === "on" : true,
        exemptRoles: pick(`${kind}-exempt-roles`),
        exemptUids: pick(`${kind}-exempt-uids`),
        requiredApprovals: n,
        steps,
        // The combined lists are what the database rules read.
        approverRoles: unique(steps.flatMap((x) => x.roles)),
        approverUids: unique(steps.flatMap((x) => x.uids)),
      };
    }
    policy.discount.limitPct = limitPct;
    policy.discount.limits = collectLimits(f, "discount", roleItems, people);
    policy.return.limits = collectLimits(f, "return", roleItems, people);
    policy.discount.validMinutes = validMinutes;
    policy.return.limitAmount = limitAmount;
    policy.journal.threshold = threshold;

    // One save, one redraw: the rules and the discount limit are written together.
    await Promise.all([
      setDoc(doc(db, "settings", "approvals"), policy),
      // The discount limit is also kept in Shop setup's general settings, which the server's daily price audit reads.
      setDoc(doc(db, "settings", "general"), { maxDiscountPct: limitPct }, { merge: true }),
      audit("approvals.policy", { discountLimit: limitPct, refundLimit: limitAmount, journalThreshold: threshold }),
    ]);
    settings.maxDiscountPct = limitPct;
    dirty = false;
    paint();
    toast("Approval rules saved", "success");
  });
}
