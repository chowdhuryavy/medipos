// Approval rules shared by the browser and the server (no imports, so both can use it).
// Settings live in settings/approvals, one section per kind of action:
//   discount  POS: a discount above the limit needs approval
//   void      POS: voiding a closed sale
//   return    POS and Returns: refunds above a limit (0 = every refund) need approval
//   reopen    Bills: reopening a closed sale into open bills
//   journal   Accounting: manual entries above a threshold
// Every section has: enabled, exempt roles and people, a number of approvals (1 to 5, in order), one list per step,
// and the combined approver roles and people that the database rules read.
export const KINDS = ["discount", "void", "return", "reopen", "journal"];
export const MAX_APPROVALS = 5;
export const DISCOUNT_APPROVAL_SECONDS = 300;

const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x !== "") : []);
const num = (v, fallback = 0) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? fallback : Number(v));

/** Each step's list. Older documents with approver and approver2 fields are read as steps 1 and 2. */
function readSteps(s) {
  if (Array.isArray(s.steps)) return s.steps.map((st) => ({ roles: list(st?.roles), uids: list(st?.uids) }));
  const legacy = [{ roles: list(s.approverRoles), uids: list(s.approverUids) }];
  if (list(s.approver2Roles).length || list(s.approver2Uids).length) legacy.push({ roles: list(s.approver2Roles), uids: list(s.approver2Uids) });
  return legacy;
}

/** Complete, safe version of one section. `fallback` says who approves when nobody is set: admins only, or Accounting edit. */
export function normaliseSection(raw = {}, fallback = "admin") {
  const s = raw || {};
  const steps = readSteps(s);
  const wanted = Math.min(MAX_APPROVALS, Math.max(1, Math.floor(num(s.requiredApprovals, steps.length || 1))));
  const trimmed = steps.slice(0, wanted);
  while (trimmed.length < wanted) trimmed.push({ roles: [], uids: [] });
  return {
    enabled: s.enabled !== false,
    exemptRoles: list(s.exemptRoles),
    exemptUids: list(s.exemptUids),
    requiredApprovals: wanted,
    steps: trimmed,
    approverRoles: [...new Set(trimmed.flatMap((x) => x.roles))],
    approverUids: [...new Set(trimmed.flatMap((x) => x.uids))],
    fallback,
  };
}

/** The whole policy. `fallbackLimit` is the older Shop setup discount limit, used when no discount limit is saved. */
// Limits per role and per person. A person's own limit wins, then their role's, then the default.
// Keys: { roles: { <role>: n }, users: { <uid>: n } }. Blank or missing entries are left out.
function cleanLimits(x, max) {
  const clean = (m) => {
    const out = {};
    if (m && typeof m === "object") {
      for (const [k, v] of Object.entries(m)) {
        const n = Number(v);
        if (v !== "" && v !== null && Number.isFinite(n) && n >= 0) out[k] = Math.min(max, n);
      }
    }
    return out;
  };
  return { roles: clean(x?.roles), users: clean(x?.users) };
}

/** The limit that applies to this person: their own, else their role's, else the default. */
export function effectiveLimit(base, limits, me) {
  if (limits?.users && Object.prototype.hasOwnProperty.call(limits.users, me.uid)) return limits.users[me.uid];
  if (limits?.roles && Object.prototype.hasOwnProperty.call(limits.roles, me.role)) return limits.roles[me.role];
  return base;
}

export function normalisePolicy(raw = {}, fallbackLimit = 100) {
  const d = raw.discount || {};
  const r = raw.return || {};
  const j = raw.journal || {};
  const limitPct = d.limitPct === undefined || d.limitPct === null || Number.isNaN(Number(d.limitPct)) ? fallbackLimit : Math.min(100, Math.max(0, Number(d.limitPct)));
  const threshold = num(j.threshold, 0);
  const limitAmount = Math.max(0, num(r.limitAmount, 0));
  return {
    // How long a completed discount approval can be used, in minutes (1 to 60). Default 5.
    discount: { ...normaliseSection(d, "admin"), limitPct, limits: cleanLimits(d.limits, 100), validMinutes: Math.min(60, Math.max(1, Math.round(num(d.validMinutes, DISCOUNT_APPROVAL_SECONDS / 60)))) },
    void: normaliseSection(raw.void, "admin"),
    return: { ...normaliseSection(r, "admin"), limitAmount, limits: cleanLimits(r.limits, Number.MAX_SAFE_INTEGER) },
    reopen: normaliseSection(raw.reopen, "admin"),
    journal: { ...normaliseSection(j, "accounting"), threshold: threshold > 0 ? threshold : 0 },
  };
}

/** Is this person on the exemption list for the section? */
export function isExempt(sec, me) {
  return sec.exemptRoles.includes(me.role) || sec.exemptUids.includes(me.uid);
}

/** Can this person approve anything in this section? (Used to decide what the queue shows.) */
export function canApproveAny(sec, me) {
  if (me.role === "admin" || me.superAdmin === true) return true;
  if (!sec.approverRoles.length && !sec.approverUids.length) return sec.fallback === "accounting" && me.accountingEdit === true;
  return sec.approverRoles.includes(me.role) || sec.approverUids.includes(me.uid);
}

/**
 * Does this action need an approval? `value` is the discount percent (discount), the refund amount (return),
 * the entry's debit total (journal), or ignored (void, reopen).
 */
export function needsApprovalFor(kind, value, policy, me) {
  const sec = policy[kind];
  if (!sec || !sec.enabled || isExempt(sec, me)) return false;
  if (kind === "discount") return Number(value) > effectiveLimit(policy.discount.limitPct, policy.discount.limits, me);
  if (kind === "return") {
    const limit = effectiveLimit(policy.return.limitAmount, policy.return.limits, me);
    return limit === 0 || Number(value) > limit;
  }
  if (kind === "journal") {
    if (!(policy.journal.threshold > 0 && Number(value) > policy.journal.threshold)) return false;
    // With one approval required, an approver may post their own large entry directly.
    return policy.journal.requiredApprovals > 1 || !canApproveAny(policy.journal, me);
  }
  return true; // void and reopen always need approval when enabled
}

/** The approver list for one step. A step with nobody set uses step 1's list. */
export function stepLists(sec, step) {
  const own = sec.steps[step - 1];
  if (own && (own.roles.length || own.uids.length)) return own;
  return sec.steps[0];
}

/**
 * May this person give approval number `step`? The requester never can, and nobody can approve twice, so the
 * required number of different people is always needed. Admins may give any step.
 */
export function canApproveStep(sec, step, me, requesterUid, approvedUids = []) {
  if (!me.uid || me.uid === requesterUid || approvedUids.includes(me.uid)) return false;
  if (me.role === "admin" || me.superAdmin === true) return true;
  if (!sec.approverRoles.length && !sec.approverUids.length) return sec.fallback === "accounting" && me.accountingEdit === true;
  const { roles, uids } = stepLists(sec, step);
  if (!roles.length && !uids.length) return false;
  return roles.includes(me.role) || uids.includes(me.uid);
}

/** How many approvals an entry still needs. */
export function approvalsStillNeeded(sec, approvedUids = []) {
  return Math.max(0, sec.requiredApprovals - approvedUids.length);
}
