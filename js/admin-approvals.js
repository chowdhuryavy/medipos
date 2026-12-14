// Admin → Approvals & limits. One block per kind of action: POS discounts, voiding a sale, refunds, reopening a sale,
// and manual journal entries. Each block sets whether approval is needed, who is exempt, how many approvals are needed
// (1 to 5, in order), and who gives each one. Saved to settings/approvals; the database rules and the server read the same document.
import { db, collection, doc, getDoc, getDocs, setDoc, serverTimestamp } from "./firebase.js";
import { esc, onSubmit, toast, audit, session, DEFAULT_ROLES } from "./core.js";
import { KINDS, MAX_APPROVALS, normalisePolicy } from "./approval-core.js";

const INFO = {
  discount: { title: "Discounts at the sale screen (POS)", what: "a discount above the limit", note: "A discount at or below the limit never needs approval." },
  void: { title: "Voiding a closed sale (POS)", what: "voiding a closed sale", note: "Turn this off to let the till void sales directly." },
  return: { title: "Refunds and returns (POS and Returns)", what: "a refund above the limit", note: "Turn this off to let the till refund directly." },
  reopen: { title: "Reopening a closed sale (Bills)", what: "reopening a closed sale into open bills", note: "Turn this off to let the till reopen sales directly." },
  journal: { title: "Manual journal entries (Accounting)", what: "a manual entry above the threshold", note: "Entries wait in the Approval queue. When nobody is set here, people with Accounting edit rights approve." },
};
const TOGGLE = ["void", "return", "reopen"];

const unique = (xs) => [...new Set(xs)];

async function loadRoles() {
  const snap = await getDoc(doc(db, "settings", "roles")).catch(() => null);
  const data = snap?.exists() ? snap.data() : DEFAULT_ROLES;
  return Object.entries(data).map(([key, r]) => ({ key, label: r?.label || key }));
}

async function loadPeople() {
  const snap = await getDocs(collection(db, "users")).catch(() => null);
  if (!snap) return [];
  return snap.docs
    .map((d) => ({ uid: d.id, name: d.data().name || d.data().email || d.id, role: d.data().role || "", active: d.data().active === true }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// One checkbox per role or person. Ticked boxes keep their saved state.
const tickBoxes = (name, items, chosen) => items.length
  ? items.map((it) => `<label class="span-2"><input type="checkbox" name="${name}" value="${esc(it.value)}" ${chosen.includes(it.value) ? "checked" : ""} /> ${esc(it.label)}</label>`).join("")
  : `<p class="muted small span-2">None to choose from yet.</p>`;

function section(title, hint, fields) {
  return `<fieldset class="span-2"><legend>${esc(title)}</legend><p class="muted small">${esc(hint)}</p><div class="form-grid">${fields}</div></fieldset>`;
}

// Limits for particular roles or people. A blank box means "use the default above".
function limitsBlock(kind, s, roleItems, people, unit) {
  const lim = s.limits || { roles: {}, users: {} };
  const field = (name, label, value) => `<label class="limit-field">${esc(label)}<span class="limit-input"><input name="${name}" type="number" min="0" ${unit === "pct" ? `max="100"` : ""} step="0.01" inputmode="decimal" value="${value ?? ""}" placeholder="default" /><small class="muted">${unit === "pct" ? "%" : "amount"}</small></span></label>`;
  const roleFields = roleItems.map((r) => field(`${kind}-lim-role-${r.value}`, r.label, lim.roles[r.value])).join("");
  const personFields = people.map((u) => field(`${kind}-lim-user-${u.value}`, u.label, lim.users[u.value])).join("");
  return `<fieldset class="span-2"><legend>Limits for particular roles and people</legend>
    <p class="muted small">Leave a box blank to use the default above. A person's own limit overrides their role's limit.</p>
    <div class="form-grid">
      <div class="span-2"><strong class="small">By role</strong><div class="limit-grid">${roleFields}</div></div>
      <div class="span-2"><strong class="small">By person</strong><div class="limit-grid">${personFields || `<p class="muted small">No staff yet.</p>`}</div></div>
    </div></fieldset>`;
}
// Reads the limit boxes back. Only boxes with a number are kept.
function collectLimits(f, kind, roleItems, people) {
  const out = { roles: {}, users: {} };
  for (const r of roleItems) { const v = f.get(`${kind}-lim-role-${r.value}`); if (v !== null && v !== "") out.roles[r.value] = Number(v); }
  for (const u of people) { const v = f.get(`${kind}-lim-user-${u.value}`); if (v !== null && v !== "") out.users[u.value] = Number(v); }
  return out;
}

function kindBlock(kind, s, roleItems, people) {
  const info = INFO[kind];
  const steps = Array.from({ length: MAX_APPROVALS }, (_, i) => s.steps[i] || { roles: [], uids: [] });

  const limit = kind === "discount"
    ? `<label>Discount limit (%)<input name="discount-limit" type="number" min="0" max="100" step="0.01" inputmode="decimal" value="${s.limitPct}" required /></label>
       <p class="muted small span-2">A discount above this needs approval. Set 100 so that no discount ever needs one.</p>
       <label>Approved discount stays usable for (minutes, 1 to 60)<input name="discount-valid" type="number" min="1" max="60" step="1" inputmode="numeric" value="${s.validMinutes}" required /></label>`
    : kind === "return"
      ? `<label>Refund limit (amount)<input name="return-limit" type="number" min="0" step="0.01" inputmode="decimal" value="${s.limitAmount}" required /></label>
         <p class="muted small span-2">A refund above this needs approval. 0 means every refund needs approval.</p>`
      : kind === "journal"
        ? `<label>Entries above this amount need approval<input name="journal-limit" type="number" min="0" step="0.01" inputmode="decimal" value="${s.threshold || ""}" placeholder="0 = no approval" /></label>`
        : "";

  const toggle = TOGGLE.includes(kind)
    ? `<label class="span-2"><input type="checkbox" name="${kind}-enabled" ${s.enabled ? "checked" : ""} /> Require approval for ${esc(info.what)}</label>`
    : "";

  const count = `<label>Approvals needed before it goes ahead (1 to ${MAX_APPROVALS})<select name="${kind}-count">
      ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${s.requiredApprovals === n ? "selected" : ""}>${n === 1 ? "One approval" : `${n} approvals, in order`}</option>`).join("")}</select></label>`;

  const stepBlocks = steps.map((st, i) => `
    <fieldset class="span-2"><legend>Approval ${i + 1}${i + 1 > s.requiredApprovals ? " (not used with the number above)" : ""}</legend>
      <div class="form-grid">
        ${section("Roles for this approval", "People in these roles give this approval.", tickBoxes(`${kind}-s${i + 1}-roles`, roleItems, st.roles))}
        ${section("People for this approval", "These named people give this approval.", tickBoxes(`${kind}-s${i + 1}-uids`, people, st.uids))}
      </div>
    </fieldset>`).join("");

  const exempt = section("Exempt roles", "People in these roles skip this approval.", tickBoxes(`${kind}-exempt-roles`, roleItems, s.exemptRoles))
    + section("Exempt people", "These named people skip this approval.", tickBoxes(`${kind}-exempt-uids`, people, s.exemptUids));

  return `<details class="span-2"><summary><strong>${esc(info.title)}</strong></summary>
    <div class="form-grid">
      ${toggle}${limit}${kind === "discount" ? limitsBlock(kind, s, roleItems, people, "pct") : kind === "return" ? limitsBlock(kind, s, roleItems, people, "amount") : ""}${count}
      <p class="muted small span-2">${esc(info.note)} Approvals come in order, and each one needs a different person. Nobody can approve their own request.
        A step with nobody ticked uses approval 1's list.</p>
      ${stepBlocks}
      ${exempt}
    </div>
  </details>`;
}

export async function viewApprovalPolicy(body) {
  const snap = await getDoc(doc(db, "settings", "approvals")).catch(() => null);
  const p = normalisePolicy(snap?.exists() ? snap.data() : {}, 100);
  const roles = await loadRoles();
  const people = (await loadPeople()).map((u) => ({
    value: u.uid,
    label: `${u.name}${u.role ? ` · ${u.role}` : ""}${u.active ? "" : " (inactive)"}`,
  }));
  const roleItems = roles.map((r) => ({ value: r.key, label: r.label }));

  body.innerHTML = `
    <section class="card">
      <h3>Approvals & limits</h3>
      <p class="muted small">Set the approval rules for each kind of action separately. An administrator can always approve and is never locked out.
        Changes apply the next time each screen loads. Everyone else's rights stay as set in Role access.</p>
      <form id="apol-form" class="form-grid">
        ${KINDS.map((k) => kindBlock(k, p[k], roleItems, people)).join("")}
        <div class="form-actions span-2"><button class="btn primary" type="submit">Save approval rules</button></div>
      </form>
    </section>`;

  onSubmit(body.querySelector("#apol-form"), async (e) => {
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

    await setDoc(doc(db, "settings", "approvals"), policy);
    // The discount limit is also kept in Shop setup's general settings, which the server's daily price audit reads.
    await setDoc(doc(db, "settings", "general"), { maxDiscountPct: limitPct }, { merge: true });
    await audit("approvals.policy", { discountLimit: limitPct, refundLimit: limitAmount, journalThreshold: threshold });
    toast("Approval rules saved", "success");
  });
}
