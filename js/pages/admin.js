import { COUNTRIES, zoneOfCountry, validZone, shopZone } from "../timezones.js";
import { onSubmit, onAction, onDelegated, withBusy, reloadKeepingPage, fieldError } from "../core.js";
import { setBusy, fullAccess, roleLabel, SUPER_ROLE, adminDenied, hiddenFromViewer, hideSuperFrom, isSuperAction, staffQuery } from "../core.js";
import { PAPER_OPTIONS } from "../print.js";
import { VERSION } from "../version.js";
import { waitForLiveVersion } from "../updates.js";
import { viewWhatsAppGroup } from "../admin-whatsapp.js";
import { viewHardware } from "../admin-hardware.js";
import { viewApprovalPolicy } from "../admin-approvals.js";

import {
  auth, db, initializeApp, deleteApp, getAuth, createUserWithEmailAndPassword, signOut,
  sendPasswordResetEmail, collection, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, query, where, orderBy, limit, serverTimestamp, writeBatch, deleteField,
} from "../firebase.js";
import { firebaseConfig } from "../config.js";
import { shopLabel, branding } from "../branding.js";
import { nextExpenseCode, expenseCategories } from "../expense-categories.js";
import { showRouteLoader, hideRouteLoader, LOADING_STYLES } from "../splash.js";
import {
  session, adminTabAllowed, adminAccess, roles, DEFAULT_ROLES, WRITE_AREAS, settings, DEFAULT_SETTINGS, esc, icon, toast, openModal, confirmBox, alertBox,
  audit, ensureChartOfAccounts, fmtDateTime, money, ACTIONS, AREA_OF_PAGE, actionsFromLists, actOn, canAct, moduleOff, BUTTONS, BUTTON_LABEL,
} from "../core.js";

const WRITE_LABEL = {
  pos: "Sales & receipts", inventory: "Products & stock", purchasing: "Purchases",
  partners: "Customers & suppliers", accounting: "Journal, expenses & accounts",
};
import { pushToSheets } from "../sheets.js";
import { post } from "../api.js";
import { DEFAULT_TEMPLATES, EMAIL_PLACEHOLDERS, DEFAULT_BRAND_COLOR } from "../email-defaults.js";
import { DEFAULT_SERVICE_FEES, SERVICE_TYPES, floatKey } from "../services.js";
import { REPORTS } from "../report-tables.js";
import { SHOP_FIELDS as FIELDS } from "../shop-fields.js";
import { TAB_PAGE, TABS, GROUPS } from "../admin-tabs.js";
// The Control functions (screens & buttons, menu arrangement, locked settings, licence, activity, staff repair) live here for the super admin.
import { render as renderControl, pageActions } from "./superadmin.js";

const PAGE_NAMES = {
  dashboard: "Dashboard", pos: "Sell", nightclose: "Night close", shift: "Cash shift", prescriptions: "Prescriptions & doctors", whatsapp: "WhatsApp inbox and sending", phonebook: "Phonebook (saved numbers)", inventory: "Inventory", import: "Import products", purchasing: "Purchasing", partners: "Customers & suppliers",
  accounting: "Accounting", reports: "Business reports", returns: "Returns & voids", activity: "Staff activity", admin: "Administration",
  "admin-staff": "Admin · Staff and locked accounts", "admin-settings": "Admin · Shop & rules, app version, health and button style",
  "admin-lists": "Admin · Lists & payments", "admin-discounts": "Admin · Discounts", "admin-roles": "Admin · Role access",
  "admin-branding": "Admin · Branding", "admin-email": "Admin · Email settings and test", "admin-reports": "Admin · Scheduled reports",
  "admin-backup": "Admin · Daily backup", "admin-integrations": "Admin · Integrations", "admin-audit": "Admin · Activity log",
  "admin-reset": "Admin · Reset transactions",
  bills: "Bills", reorder: "Reorder", expiryactions: "Expiry actions", aging: "Customer aging", vat: "VAT summary", alerts: "Alerts",
  staffsessions: "Staff sessions", deliveries: "WhatsApp deliveries", approvals: "Approval queue", livetoday: "Live today", branches: "Branches",
  refill: "Refill reminders", cyclecount: "Cycle count", salesreports: "Till reports",
};

// Administration is grouped: each group is one main tab, and its screens are navigation tabs inside it.
const TAB_INFO = Object.fromEntries(TABS.map(([k, l, ic]) => [k, { label: l, icon: ic }]));
// A tab is listed only when its screen is on for this viewer: switched-off screens (Open switch) and switched-off Administration areas are hidden.
const tabShown = (k) => session.superAdmin || (adminAccess.tabs?.["tab:" + k] !== false && !moduleOff(TAB_PAGE[k]) && (session.role === "admin" ? adminTabAllowed(TAB_PAGE[k]) && adminTabAllowed(k) : canAct(TAB_PAGE[k], "view")));
const SHOWN_GROUPS = GROUPS.map((g) => ({ ...g, shown: g.tabs.filter(tabShown) })).filter((g) => g.shown.length);

// Save the whole access document (used by the Show to client ticks).
async function saveAdminAccess(access) {
  await setDoc(doc(db, "settings", "adminAccess"), { ...access, updatedAt: serverTimestamp(), updatedBy: session.name || "" });
  Object.assign(adminAccess, structuredClone(access));
}

// Show or hide one Administration function for the client. Saved at once. A page is closed in the database only when all its functions are hidden.
async function setClientShown(k, on) {
  const tabs = { ...(adminAccess.tabs || {}) };
  if (on) delete tabs["tab:" + k]; else tabs["tab:" + k] = false;
  const page = TAB_PAGE[k];
  if (page) {
    const keys = TABS.map(([t]) => t).filter((t) => TAB_PAGE[t] === page);
    const allHidden = keys.every((t) => tabs["tab:" + t] === false);
    if (allHidden && tabs[page] !== false) { tabs[page] = false; tabs["auto:" + page] = true; }
    else if (!allHidden && tabs["auto:" + page] === true) { delete tabs[page]; delete tabs["auto:" + page]; }
  }
  await saveAdminAccess({ tabs, denyActions: adminAccess.denyActions || {}, lockedSettings: adminAccess.lockedSettings || [], modulesOff: adminAccess.modulesOff || [] });
}

// Show or hide one action (add, edit, delete or a button) of a page for the client: a refused action is kept in denyActions.
async function setActionShown(page, act, shown) {
  const deny = { ...(adminAccess.denyActions || {}) };
  const list = new Set(deny[page] || []);
  if (shown) list.delete(act); else list.add(act);
  if (list.size) deny[page] = [...list]; else delete deny[page];
  await saveAdminAccess({ tabs: adminAccess.tabs || {}, denyActions: deny, lockedSettings: adminAccess.lockedSettings || [], modulesOff: adminAccess.modulesOff || [] });
}

// Show (unlock) or hide (lock) shop settings for the client. Locked settings are checked by the database rules too.
async function setLocked(keys, locked) {
  const cur = new Set(adminAccess.lockedSettings || []);
  keys.forEach((k) => (locked ? cur.add(k) : cur.delete(k)));
  const access = { tabs: adminAccess.tabs || {}, denyActions: adminAccess.denyActions || {}, lockedSettings: [...cur], modulesOff: adminAccess.modulesOff || [] };
  await setDoc(doc(db, "settings", "adminAccess"), { ...access, updatedAt: serverTimestamp(), updatedBy: session.name || "" });
  Object.assign(adminAccess, structuredClone(access));
}

export async function render(el) {
  el.innerHTML = `
    <div class="tabs" role="tablist" id="adm-groups">
      ${session.superAdmin ? `<button class="tab active" data-group="control" role="tab">${icon("shield")}<span>Control</span></button>` : ""}
      ${SHOWN_GROUPS.map((g, i) => `<button class="tab ${!session.superAdmin && i === 0 ? "active" : ""}" data-group="${g.key}" role="tab">${icon(g.icon)}<span>${esc(g.label)}</span></button>`).join("")}
    </div>
    <div class="adm-search"><input id="adm-find" type="search" placeholder="Find a screen, e.g. tax, email, backup, approvals" autocomplete="off" aria-label="Find an Administration screen" /></div>
    <div id="adm-hits" class="adm-hits"></div>
    <div id="adm-sub"></div>
    <div id="adm-tick"></div>
    <div id="adm-body"></div>`;
  const sub = el.querySelector("#adm-sub");
  const body = el.querySelector("#adm-body");
  // Super admin: each function has a "Show to client" tick at its top. Unticked functions are hidden from the client's Settings page.
  const tickBox = el.querySelector("#adm-tick");
  let tickKey = null;
  const renderTick = (k) => {
    tickKey = k;
    const known = TABS.some(([t]) => t === k);
    if (!session.superAdmin || !known) { tickBox.innerHTML = ""; return; }
    const shown = adminAccess.tabs?.["tab:" + k] !== false;
    const page = TAB_PAGE[k];
    const refused = (adminAccess.denyActions || {})[page] || [];
    const acts = page ? pageActions(page) : [];
    tickBox.innerHTML = `<section class="card adm-tick">
      <div><strong>Show to client</strong><small class="muted">${shown ? "Shown on the client's Settings page." : "Hidden from the client's Settings page."}</small></div>
      <label class="sa-switch"><input type="checkbox" data-client-tick="${esc(k)}" ${shown ? "checked" : ""}><span></span></label>
    </section>
    ${acts.length ? `<section class="card adm-tick-actions">
      <p class="muted small">What the client can press on this page. Untick to hide it from them.</p>
      ${acts.map((a) => `<label class="adm-field-tick"><span>${esc(a.label)}</span><span class="sa-switch"><input type="checkbox" data-client-action="${esc(page)}|${esc(a.key)}" ${refused.includes(a.key) ? "" : "checked"}><span></span></span></label>`).join("")}
    </section>` : ""}`;
  };
  tickBox.addEventListener("change", async (e) => {
    const a = e.target.closest?.("input[data-client-action]");
    if (a) {
      const [page, act] = a.dataset.clientAction.split("|");
      try {
        await setActionShown(page, act, a.checked);
        toast(a.checked ? "Shown to the client" : "Hidden from the client", "success");
      } catch (err) {
        a.checked = !a.checked;
        toast(err.message, "error");
      }
      renderTick(tickKey);
      return;
    }
    const i = e.target.closest?.("input[data-client-tick]");
    if (!i || !tickKey) return;
    try {
      await setClientShown(tickKey, i.checked);
      toast(i.checked ? "Shown to the client" : "Hidden from the client", "success");
    } catch (err) {
      i.checked = !i.checked;
      toast(err.message, "error");
    }
    renderTick(tickKey);
  });
  const views = { hardware: viewHardware, approvals: viewApprovalPolicy, users: viewUsers, locked: viewLocked, settings: viewSettings, versions: viewVersions, health: viewHealth, emailtest: viewEmailTest, lists: viewLists, discounts: viewDiscounts, roles: viewRoles, branding: viewBranding, reports: viewScheduledReports, backup: viewBackup, integrations: viewIntegrations, whatsapp: viewWhatsAppGroup, audit: viewAudit, buttons: viewButtonStyle, reset: viewReset };
  const go = async (tab) => {
    renderTick(tab);
    sub.querySelectorAll("[data-tab]").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
    body.innerHTML = `<div class="skeleton"></div>`;
    try {
      await views[tab](body);
    } catch (err) {
      console.error(err);
      // The database refused this screen for this sign-in: hide it (and its group if nothing else is left) instead of showing an error.
      if (!session.superAdmin && /permission|insufficient/i.test(err?.message || "")) {
        hideRefused(tab);
        return;
      }
      // Any other failure is shown on screen so a missing deployment or rule is visible, not a blank page.
      body.innerHTML = `<section class="card"><h3>This screen could not load</h3>
        <p class="muted">${esc(err?.message || "Unknown error")}</p></section>`;
    }
  };
  // Remove a screen the database refused, then open the next one that is allowed.
  const hideRefused = (tab) => {
    const g = SHOWN_GROUPS.find((x) => x.shown.includes(tab));
    if (!g) return;
    g.shown = g.shown.filter((k) => k !== tab);
    if (g.shown.length) return openGroup(g.key);
    SHOWN_GROUPS.splice(SHOWN_GROUPS.indexOf(g), 1);
    el.querySelector(`#adm-groups [data-group="${g.key}"]`)?.remove();
    if (SHOWN_GROUPS.length) return openGroup(SHOWN_GROUPS[0].key);
    sub.innerHTML = "";
    tickBox.innerHTML = "";
    body.innerHTML = `<section class="card"><p class="muted">Nothing on this page is open to your sign-in.</p></section>`;
  };
  const openGroup = (key) => {
    if (key === "control") {
      el.querySelectorAll("#adm-groups .tab").forEach((t) => t.classList.toggle("active", t.dataset.group === key));
      sub.innerHTML = "";
      tickBox.innerHTML = "";
      body.innerHTML = `<div id="adm-control"></div>`;
      renderControl(body.querySelector("#adm-control"), { embedded: true });
      return;
    }
    const g = SHOWN_GROUPS.find((x) => x.key === key);
    if (!g) return;
    el.querySelectorAll("#adm-groups .tab").forEach((t) => t.classList.toggle("active", t.dataset.group === key));
    sub.innerHTML = g.shown.length > 1
      ? `<div class="tabs tabs-sub" role="tablist">${g.shown.map((k) => `<button class="tab" data-tab="${k}" role="tab">${icon(TAB_INFO[k].icon)}<span>${esc(TAB_INFO[k].label)}</span></button>`).join("")}</div>`
      : "";
    sub.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => go(b.dataset.tab)));
    go(g.shown[0]);
  };
  el.querySelector("#adm-groups").addEventListener("click", (e) => {
    const b = e.target.closest(".tab");
    if (b) openGroup(b.dataset.group);
  });
  // Search: type part of a screen's name and jump straight to it.
  const find = el.querySelector("#adm-find");
  const hits = el.querySelector("#adm-hits");
  find.addEventListener("input", () => {
    const q = find.value.trim().toLowerCase();
    if (!q) { hits.innerHTML = ""; return; }
    const list = SHOWN_GROUPS.flatMap((g) => g.shown.map((k) => ({ k, g }))).filter(({ k, g }) => `${TAB_INFO[k].label} ${g.label}`.toLowerCase().includes(q));
    hits.innerHTML = list.length
      ? list.map(({ k, g }) => `<button class="adm-hit" type="button" data-hit="${k}" data-hit-group="${g.key}">${icon(TAB_INFO[k].icon)}<span><strong>${esc(TAB_INFO[k].label)}</strong><small class="muted">${esc(g.label)}</small></span></button>`).join("")
      : `<p class="muted small">No screen matches "${esc(find.value)}".</p>`;
    hits.querySelectorAll("[data-hit]").forEach((b) => b.addEventListener("click", () => {
      find.value = "";
      hits.innerHTML = "";
      openGroup(b.dataset.hitGroup);
      go(b.dataset.hit);
    }));
  });
  openGroup(session.superAdmin ? "control" : (SHOWN_GROUPS[0]?.key || ""));
}

/* ───────── Staff ───────── */

async function loadStaff() {
  const snap = await getDocs(staffQuery());
  return hideSuperFrom(snap.docs.map((d) => ({ id: d.id, ...d.data() })), (u) => u).sort((x, y) => (x.name || "").localeCompare(y.name || ""));
}

// One list of staff with Edit, Reset password and Delete on every person. Edit opens their access in a modal.
async function renderStaffCard(host, reload) {
  const users = await loadStaff();
  host.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <h3>Staff accounts</h3>
        <div class="grow"></div>
        <button class="btn primary" id="u-new">${icon("plus")}<span>Add staff</span></button>
      </div>
      <div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${users.map((u, i) => `<tr class="row-in" style="--i:${i}">
            <td data-label="Name"><button type="button" class="profile-link" data-profile="${esc(u.id)}" aria-label="Open profile of ${esc(u.name)}"><strong>${esc(u.name)}</strong></button></td>
            <td data-label="Email">${esc(u.email)}</td>
            <td data-label="Role"><span class="badge">${esc(roleLabel(u.role))}</span>${u.requireOtp ? ' <span class="badge warn">Email code</span>' : ""}</td>
            <td data-label="Status"><span class="badge ${u.active ? "ok" : "danger"}">${u.active ? "Active" : "Disabled"}</span></td>
            <td class="actions">
              <button class="icon-btn sm" data-edit="${esc(u.id)}" aria-label="Edit access for ${esc(u.name)}" title="Edit access">${icon("edit")}</button>
              ${u.id !== session.uid ? `<button class="icon-btn sm" data-reset="${esc(u.id)}" aria-label="Send password reset email" title="Send password reset email">${icon("sync")}</button>` : ""}
              ${u.id !== session.uid ? `<button class="icon-btn sm hover-danger" data-delete-user="${esc(u.id)}" aria-label="Delete ${esc(u.name)}" title="Delete staff account">${icon("trash")}</button>` : ""}
            </td></tr>`).join("") || `<tr><td colspan="5" class="muted center">No staff yet</td></tr>`}
        </tbody>
      </table></div>
    </section>`;

  host.querySelector("#u-new").addEventListener("click", () => openUserForm(null, reload));
  onDelegated(host, async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.profile) return openStaffAccess(b.dataset.profile, reload);
    if (b.dataset.edit) return openStaffAccess(b.dataset.edit, reload);
    if (b.dataset.deleteUser) {
      const u = users.find((x) => x.id === b.dataset.deleteUser);
      if (!(await confirmBox(`Delete ${u.name}? Their sign-in is removed and they can no longer use MediPOS. Past sales keep their name.`))) return;
      await post("/api/admin/users", { action: "delete", uid: u.id }, { secure: true });
      toast("Staff account deleted", "success");
      return reload();
    }
    if (b.dataset.reset) {
      const u = users.find((x) => x.id === b.dataset.reset);
      if (!(await confirmBox(`Reset ${u.name}'s password? A temporary password will be emailed to ${u.email}, and they must change it at sign-in.`))) return;
      await post("/api/admin/users", { action: "reset", uid: u.id }, { secure: true });
      toast("Temporary password emailed", "success");
      reload();
    }
  });
}

// Staff locked after 5 wrong passwords. An administrator unlocks them here.
async function viewLocked(body) {
  const snap = await getDocs(staffQuery());
  const locked = [];
  snap.forEach((d) => { const p = d.data(); if (p.lockedAt && (session.superAdmin || p.superAdmin !== true)) locked.push({ uid: d.id, ...p }); });
  const when = (ms) => (ms ? new Date(ms).toLocaleString([], { hourCycle: "h23" }) : "");
  body.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <div>
          <h3>Locked accounts</h3>
          <p class="muted small">A staff member is locked after 5 wrong passwords. They cannot sign in or read data until you unlock them here. Unlocking also clears the wrong-password count.</p>
        </div>
      </div>
      ${locked.length ? `
      <div class="table-wrap"><table class="mx-table">
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Locked at</th><th class="c" aria-label="Actions"></th></tr></thead>
        <tbody>${locked.map((u) => `
          <tr>
            <td><strong>${esc(u.name || "Staff")}</strong></td>
            <td class="small">${esc(u.email || "")}</td>
            <td class="small">${esc(roleLabel(u.role))}</td>
            <td class="small muted">${esc(when(u.lockedAt))}</td>
            <td class="c"><button class="btn primary sm" type="button" data-unlock="${esc(u.uid)}" data-name="${esc(u.name || u.email || "Staff")}">${icon("check")}<span>Unlock</span></button></td>
          </tr>`).join("")}</tbody>
      </table></div>` : `<p class="muted">No locked accounts.</p>`}
    </section>`;
  body.querySelectorAll("[data-unlock]").forEach((btn) => onAction(btn, async () => {
    await withBusy(btn, async () => {
      await updateDoc(doc(db, "users", btn.dataset.unlock), {
        active: true, failedLogins: 0, lockedAt: deleteField(), lockedReason: deleteField(),
      });
      await audit("user.unlock", { uid: btn.dataset.unlock, name: btn.dataset.name });
      toast(`${btn.dataset.name} is unlocked`, "success");
      await viewLocked(body);
    });
  }));
}

async function viewUsers(body) {
  const host = document.createElement("div");
  body.replaceChildren(host);
  const reload = () => viewUsers(body);
  await renderStaffCard(host, reload);
}

function roleOptions(selected) {
  const opts = Object.entries(roles).filter(([k]) => k !== SUPER_ROLE && (k !== "admin" || k === selected)).map(([k, r]) => `<option value="${k}" ${k === selected ? "selected" : ""}>${esc(r.label)}</option>`);
  // The super admin role is listed only for a person who already has it, so it is never picked by mistake.
  if (selected === SUPER_ROLE) opts.push(`<option value="${SUPER_ROLE}" selected>${esc(roleLabel(SUPER_ROLE))}</option>`);
  return opts.join("");
}

function openUserForm(u, reload) {
  const isNew = !u;
  openModal(isNew ? "Add staff member" : `Edit ${u.name}`, `
    <form id="uf" class="form-grid">
      <label class="span-2">Full name<input name="name" required value="${esc(u?.name || "")}" /></label>
      ${isNew ? `
        <label class="span-2">Email<input name="email" type="email" inputmode="email" required autocomplete="off" /></label>
        <p class="span-2 muted small">A temporary password is generated and emailed to the staff member. They must choose their own password at first sign-in.</p>` : ""}
      <label>Role<select name="role">${roleOptions(u?.role || "cashier")}</select></label>
      <label>WhatsApp number<input name="phone" type="tel" inputmode="tel" value="${esc(u?.phone || "")}" placeholder="For login codes on WhatsApp" /></label>
      <label class="check"><input type="checkbox" name="active" ${!u || u.active ? "checked" : ""} /> <span>Account active</span></label>
      <label class="check span-2"><input type="checkbox" name="requireOtp" ${u?.requireOtp ? "checked" : ""} /> <span>Ask for an email code at every sign-in</span></label>
      <div class="form-actions span-2">
        <button type="button" class="btn ghost" data-cancel>Cancel</button>
        <button class="btn primary" type="submit">${isNew ? "Create account" : "Save"}</button>
      </div>
    </form>`, (body, close) => {
    body.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(body.querySelector("#uf"), async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const name = String(f.get("name") || "").trim();
      const role = String(f.get("role"));
      const active = f.get("active") === "on";
      const requireOtp = f.get("requireOtp") === "on";
      const phone = String(f.get("phone") || "").trim();
      if (u && u.id === session.uid && (!active || (role !== "admin" && role !== SUPER_ROLE))) {
        return toast("You cannot remove your own admin access", "error");
      }
      try {
        if (isNew) {
          const email = String(f.get("email") || "").trim();
          const created = await post("/api/admin/users", { action: "create", name, email, role }, { secure: true });
          const extra = {};
          if (!active) extra.active = false;
          if (requireOtp) extra.requireOtp = true;
          if (phone) extra.phone = phone;
          if (Object.keys(extra).length) await updateDoc(doc(db, "users", created.uid), extra);
        } else {
          // A super admin's role is never changed from here, so saving the form cannot turn the owner back into a property admin.
          await updateDoc(doc(db, "users", u.id), { name, ...(u.superAdmin === true ? {} : { role }), active, requireOtp, phone, updatedAt: serverTimestamp() });
          await audit("user.update", { id: u.id, role, active, requireOtp });
        }
        toast("Saved", "success");
        close();
        reload();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });
}

// Creates the sign-in account on a separate Auth instance, so the admin stays signed in here.
async function createAuthUser(email, password) {
  const secondary = initializeApp(firebaseConfig, `staff-${Date.now()}`);
  try {
    const sAuth = getAuth(secondary);
    const cred = await createUserWithEmailAndPassword(sAuth, email, password);
    const uid = cred.user.uid;
    await signOut(sAuth);
    return uid;
  } finally {
    await deleteApp(secondary);
  }
}

/* ───────── Shop & rules ───────── */

/** Stored dates are yyyy-mm-dd; the settings screen shows and accepts dd/mm/yyyy. */
const isoToDmySlash = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(String(iso || "")) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "";
const dmySlashToIso = (txt) => {
  const v = String(txt || "").trim();
  if (!v) return "";
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  if (!m) throw new Error("The date must be dd/mm/yyyy, for example 01/12/2026.");
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  if (new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) throw new Error("That date does not exist. Use dd/mm/yyyy.");
  return iso;
};

// App version: its own tab. Lists recent releases; "Go back" asks first, then makes that release live.
async function viewVersions(body) {
  body.innerHTML = `
    <section class="card">
      <h3>App version</h3>
      <p class="muted small">You are running version ${esc(VERSION)}. If the app misbehaves after an update, go back to an earlier release. Going back changes the app code only. Your data and Firestore rules are not changed.</p>
      <div class="vs-list" id="vs-list"><p class="muted">Loading recent releases…</p></div>
    </section>`;
  const list = body.querySelector("#vs-list");
  let deployments = [];
  let next = null;
  const fetchPage = (before) => post("/api/admin/app", { action: "versions", before }, { secure: true });
  try {
    ({ deployments, next } = await fetchPage(null));
  } catch (err) {
    list.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    return;
  }
  const row = (d, i) => {
    const live = d.version === VERSION;
    return `
      <article class="vs-row ${live ? "is-live" : ""}">
        <div class="vs-info">
          <strong>${d.version ? `Version ${esc(d.version)}` : "Version not recorded"} ${live ? `<span class="badge ok">Running now</span>` : i === 0 ? `<span class="badge">Newest</span>` : ""}</strong>
          <small>${esc(fmtDateTime(d.created))}</small>
          <small>${esc(d.commit)}</small>
        </div>
        ${live ? "" : `<button type="button" class="btn ghost sm" data-go="${esc(d.id)}" data-version="${esc(d.version || "")}" data-ver="${esc(d.version ? "version " + d.version : "this release")}">${icon("sync")}<span>Go back</span></button>`}
      </article>`;
  };
  const draw = () => {
    list.innerHTML = deployments.length
      ? deployments.map(row).join("") + (next ? `<div class="vs-more"><button type="button" class="btn ghost" data-more>${icon("download")}<span>Load more</span></button></div>` : "")
      : `<p class="muted">No earlier releases found.</p>`;
  };
  const loadMore = async (btn) => {
    setBusy(btn, true);
    try {
      const page = await fetchPage(next);
      const seen = new Set(deployments.map((d) => d.version || d.id));
      deployments = deployments.concat(page.deployments.filter((d) => !seen.has(d.version || d.id)));
      next = page.next || null;
      draw();
    } catch (err) {
      toast(err.message, "error");
      setBusy(btn, false);
    }
  };
  draw();

  list.addEventListener("click", async (e) => {
    const more = e.target.closest("[data-more]");
    if (more) return loadMore(more);
    const b = e.target.closest("[data-go]");
    if (!b) return;
    const ok = await confirmBox(`Go back to ${b.dataset.ver}? Everyone gets it the next time they reload. Your data and Firestore rules stay as they are.`, { title: "Go back to an earlier version", tone: "warn", confirmText: "Go back" });
    if (!ok) return;
    try {
      await post("/api/admin/app", { action: "rollback", deploymentId: b.dataset.go }, { secure: true });
      toast("Switching to that version. This page will refresh by itself.", "success");
      await waitForLiveVersion(b.dataset.version);
      location.reload();
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

async function viewSettings(body) {
  const bSnap = await getDoc(doc(db, "branding", "public"));
  const logoNow = (bSnap.exists() && bSnap.data().logoUrl) || "";
  const GROUP_HELP = {
    "Shop profile": "Name, address, phone and the footer text on receipts and emails.",
    "Money & tax": "Currency, VAT rate, discount and credit rules.",
    "Numbering": "Prefixes for invoice and purchase numbers.",
    "Password reset": "How long a reset code stays valid.",
    "Security": "Automatic sign-out after a period of inactivity.",
    "Appearance": "The font used across the app. Applies after the next reload.",
  };
  // Every section opens in its own window with its own save. The logo is one of them.
  // Each row shows its current values, and says what is still missing.
  // A setting the super admin has locked is hidden from everyone except the super admin, and is never saved by them.
  const settingVisible = (k) => session.superAdmin || !adminAccess.lockedSettings.includes(k);
  // Summaries and "Missing" warnings only mention fields this person can see: a locked field must not show as a to-do or a value.
  const SUMMARY = {
    "Shop profile": () => [settingVisible("shopName") ? settings.shopName : "", settingVisible("shopPhone") ? settings.shopPhone : "", settingVisible("country") ? settings.country : ""].filter(Boolean).join(" · "),
    "Automatic night run": () => [
      settingVisible("nightRunEnabled") ? (settings.nightRunEnabled ? `On${settingVisible("nightRunTime") ? ` at ${settings.nightRunTime || "time not set"}` : ""}` : "Off") : "",
      settingVisible("operationStart") && settings.operationStart ? `starts ${isoToDmySlash(settings.operationStart)}` : "",
    ].filter(Boolean).join(" · "),
    "Money & tax": () => [
      settingVisible("currency") ? (settings.currency || "No currency") : "",
      settingVisible("defaultVatRate") ? `VAT ${settings.defaultVatRate ?? "not set"}%` : "",
    ].filter(Boolean).join(" · "),
  };
  // Keys that Restore defaults may put back: not the lists and payment methods, and not a locked setting.
  const RESET_KEYS = () => Object.keys(DEFAULT_SETTINGS).filter((k) => !["categories", "units", "paymentMethods", "writeOffReasons"].includes(k) && settingVisible(k));
  const MISSING = {
    "Shop profile": () => [["shopName", "shop name"], ["shopPhone", "phone"], ["shopAddress", "address"]].filter(([k]) => settingVisible(k) && !settings[k]).map(([, n]) => n),
    "Money & tax": () => (settingVisible("currency") && !settings.currency ? ["currency code"] : []),
    "Automatic night run": () => (settingVisible("nightRunEnabled") && settingVisible("nightRunTime") && settings.nightRunEnabled && !settings.nightRunTime ? ["night run time"] : []),
  };
  const GROUPS = [
    { key: "logo", title: "Shop logo", help: "Shown on the sign-in page, the sidebar, receipts, every email and as the app icon.", warn: "", keys: ["logo"] },
    // A group whose fields are all locked by the super admin is not listed at all.
    ...FIELDS.map(([title, fields], i) => ({ title, i, fields })).filter((g) => g.fields.some(([k]) => settingVisible(k))).map(({ title, i }) => {
      const missing = MISSING[title]?.() || [];
      return { key: `g${i}`, title, help: SUMMARY[title]?.() || GROUP_HELP[title] || "", warn: missing.length ? `Missing: ${missing.join(", ")}` : "", keys: FIELDS[i][1].map(([k]) => k) };
    }),
  ].filter((g) => g.key !== "logo" || settingVisible("logo"));
  // The super admin's tick per section: shown to the client when any of its fields is open.
  const sectionShown = (g) => g.keys.some((k) => !adminAccess.lockedSettings.includes(k));
  const needAttention = GROUPS.filter((g) => g.warn).length;

  body.innerHTML = `
    <section class="card">
      <h3>Shop settings</h3>
      <p class="muted small">Open a section to change it. Each section has its own window and its own save.
        ${needAttention ? `<span class="adm-warn">${needAttention} ${needAttention === 1 ? "section needs" : "sections need"} attention.</span>` : `<span class="adm-ok">Everything required is filled in.</span>`}</p>
      ${session.superAdmin ? `<p class="muted small adm-tickhelp">Tick a section to show it to the client. Untick it to hide it from them. Open a section to tick its individual settings.</p>` : ""}
      <div class="list-index">${GROUPS.map((g) => `
        <div class="list-row-wrap">
          <button type="button" class="list-row" data-group="${g.key}">
            <span class="list-row-main"><strong>${esc(g.title)}</strong><small class="muted">${esc(g.help)}</small>${g.warn ? `<small class="adm-warn">${esc(g.warn)}</small>` : ""}</span>
            ${icon("edit")}
          </button>
          ${session.superAdmin ? `<label class="sa-switch adm-row-tick" aria-label="Show ${esc(g.title)} to the client"><input type="checkbox" data-row-tick="${g.key}" ${sectionShown(g) ? "checked" : ""}><span></span></label>` : ""}
        </div>`).join("")}</div>
    </section>
    ${RESET_KEYS().length ? `<section class="card">
      <h3>Restore defaults</h3>
      <p class="muted small">Puts the shop settings back to the built-in defaults. Lists and payment methods are kept.</p>
      <div class="form-actions"><button type="button" class="btn ghost" id="s-reset">${icon("sync")}<span>Restore defaults</span></button></div>
    </section>` : ""}`;

  // Shop logo window: choose or remove, then save the logo only.
  const openLogo = () => {
    let logoUrl = logoNow;
    let changed = false;
    openModal("Shop logo", `
      <form id="lg" class="settings-form">
        <p class="muted small">PNG with a transparent background works best.</p>
        <div class="logo-editor">
          <div class="logo-preview" id="logo-preview">${logoUrl ? `<img src="${esc(logoUrl)}" alt="Current logo" />` : `<span class="muted small">No logo yet</span>`}</div>
          <div class="logo-actions">
            <label class="btn ghost sm file-btn">${icon("upload")}<span>Choose logo</span>
              <input type="file" id="logo-file" accept="image/*" hidden /></label>
            <button type="button" class="btn ghost sm" id="logo-remove">${icon("trash")}<span>Remove</span></button>
          </div>
        </div>
        <div class="form-actions"><button class="btn primary" type="submit">${icon("check")}<span>Save logo</span></button></div>
      </form>`, (host, close) => {
        const lg = host.querySelector("#lg");
        lg.querySelector("#logo-file").addEventListener("change", async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          try {
            logoUrl = await readLogo(file);
            changed = true;
            lg.querySelector("#logo-preview").innerHTML = `<img src="${esc(logoUrl)}" alt="New logo" />`;
          } catch (err) {
            toast(err.message, "error");
          }
          e.target.value = "";
        });
        lg.querySelector("#logo-remove").addEventListener("click", () => {
          logoUrl = "";
          changed = true;
          lg.querySelector("#logo-preview").innerHTML = `<span class="muted small">No logo (the default icon is used)</span>`;
        });
        onSubmit(lg, async (e) => {
          e.preventDefault();
          if (!changed) return close();
          // The phone's tab and home-screen icon must be a PNG, so a separate 180 px PNG is made from every new logo.
          const iconPng = await touchIconFrom(logoUrl, 180);
          const favicon32Png = await touchIconFrom(logoUrl, 32);
          await setDoc(doc(db, "branding", "public"), { logoUrl, iconPng, favicon32Png, updatedAt: serverTimestamp() }, { merge: true });
          await audit("branding.logo", { changed: true });
          toast("Logo saved", "success");
          close();
          viewSettings(body);
        });
      });
  };

  // One group of settings: its fields, saved on their own.
  const openGroup = (idx) => {
    const [title, allFields] = FIELDS[idx];
    // Locked fields are left out of the form entirely (the super admin still sees them).
    const fields = allFields.filter(([k]) => settingVisible(k));
    openModal(title, `
      <form id="gf" class="settings-form">
        ${session.superAdmin ? `<div class="adm-field-ticks">
          <p class="muted small">Tick a setting to show it to the client. Untick it to hide it and block their changes. Saved at once.</p>
          ${allFields.map(([k, label]) => `<label class="adm-field-tick"><span>${esc(label)}</span><span class="sa-switch"><input type="checkbox" data-field-tick="${esc(k)}" ${adminAccess.lockedSettings.includes(k) ? "" : "checked"}><span></span></span></label>`).join("")}
        </div>` : ""}
        <div class="form-grid">
          ${fields.map(([k, label, type]) => type === "bool"
            ? `<label class="check span-2"><input type="checkbox" name="${k}" ${settings[k] ? "checked" : ""} /> <span>${esc(label)}</span></label>`
            : type === "country"
              ? `<label class="span-2">${esc(label)}
                <select name="country"><option value="">Choose a country</option>${COUNTRIES.map(([c, n]) => `<option value="${c}" ${settings.country === c ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>`
            : type === "dmy"
              ? `<label class="span-2">${esc(label)}
                <span class="dmy-box"><input name="${k}" type="text" inputmode="numeric" placeholder="dd/mm/yyyy" maxlength="10" value="${esc(isoToDmySlash(settings[k]))}" />
                  <span class="dmy-ico" aria-hidden="true">${icon("calendar")}</span>
                  <input type="date" class="dmy-pick" data-cal-input="${k}" value="${esc(settings[k] || "")}" aria-label="Open calendar" /></span></label>`
            : type === "paper"
              ? `<label class="span-2">${esc(label)}
                <select name="${k}">${PAPER_OPTIONS.map(([key, l]) => `<option value="${key}" ${(settings[k] || "ask") === key ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`
            : `<label class="${k === "receiptFooter" || k === "shopAddress" ? "span-2" : ""}">${esc(label)}
                <input name="${k}" type="${type}" ${type === "number" ? 'inputmode="decimal" step="any"' : ""} value="${esc(settings[k] ?? "")}" /></label>`).join("")}
        </div>
        <div class="form-actions"><button class="btn primary" type="submit">${icon("check")}<span>Save ${esc(title)}</span></button></div>
      </form>`, (host, close) => {
        const gf = host.querySelector("#gf");
        gf.addEventListener("change", async (e) => {
          const i = e.target.closest?.("input[data-field-tick]");
          if (!i) return;
          try {
            await setLocked([i.dataset.fieldTick], !i.checked);
            toast(i.checked ? "Shown to the client" : "Hidden from the client", "success");
          } catch (err) {
            i.checked = !i.checked;
            toast(err.message, "error");
          }
        });
        gf.querySelectorAll("[data-cal-input]").forEach((inp) => inp.addEventListener("change", () => {
          gf.querySelector(`[name="${inp.dataset.calInput}"]`).value = isoToDmySlash(inp.value);
        }));
        gf.querySelector('[name="country"]')?.addEventListener("change", (e) => {
          const z = zoneOfCountry(e.target.value);
          if (z) gf.querySelector('[name="timezone"]').value = z;
        });
        onSubmit(gf, async (e) => {
          e.preventDefault();
          const f = new FormData(gf);
          const patch = {};
          for (const [k, , type] of fields) {
            // A locked field is not sent, so the super admin's value stays as it is.
            if (!settingVisible(k)) continue;
            if (type === "bool") patch[k] = f.get(k) === "on";
            else if (type === "dmy") patch[k] = dmySlashToIso(f.get(k));
            else if (type === "number") patch[k] = Number(f.get(k)) || 0;
            else patch[k] = String(f.get(k) || "").trim();
          }
          if ("country" in patch && !patch.timezone) patch.timezone = zoneOfCountry(patch.country);
          if (patch.timezone && !validZone(patch.timezone)) throw new Error(`"${patch.timezone}" is not a valid time zone, for example Asia/Qatar.`);
          if ("currency" in patch && !patch.currency) throw new Error("Currency code is required");
          // The code must be a 3-letter ISO code (BDT, QAR, USD). A symbol typed there (৳, $) moves to the symbol field.
          if ("currency" in patch && !/^[A-Za-z]{3}$/.test(patch.currency)) {
            if (!patch.currencySymbol) {
              patch.currencySymbol = patch.currency;
              patch.currency = settings.currency && /^[A-Za-z]{3}$/.test(settings.currency) ? settings.currency : "BDT";
            } else {
              throw new Error("Currency code must be 3 letters, such as BDT, QAR or USD. Type symbols like ৳ only in the Currency symbol field.");
            }
          }
          close();
          await saveGeneral(patch, `${title} saved. Reloading to apply it.`);
        });
      });
  };

  // Section ticks (super admin only): one save per tick, then the list is drawn again.
  body.onchange = async (e) => {
    const i = e.target.closest?.("input[data-row-tick]");
    if (!i) return;
    const g = GROUPS.find((x) => x.key === i.dataset.rowTick);
    if (!g) return;
    try {
      await setLocked(g.keys, !i.checked);
      toast(i.checked ? `${g.title} shown to the client` : `${g.title} hidden from the client`, "success");
    } catch (err) {
      i.checked = !i.checked;
      toast(err.message, "error");
    }
    await viewSettings(body);
  };
  body.querySelectorAll("[data-group]").forEach((b) => b.addEventListener("click", () => {
    const key = b.dataset.group;
    if (key === "logo") return openLogo();
    openGroup(Number(key.slice(1)));
  }));

  onAction(body.querySelector("#s-reset"), async () => {
    if (!(await confirmBox("Restore the default shop settings? Your lists and payment methods are kept."))) return;
    // Locked settings are left as they are: Restore defaults does not touch a shop function the super admin has locked.
    const patch = Object.fromEntries(RESET_KEYS().map((k) => [k, DEFAULT_SETTINGS[k]]));
    await saveGeneral(patch, "Defaults restored.");
  });
}

async function saveGeneral(patch, message) {
  // All writes of one save finish together, so the screen redraws once, not once per write.
  const writes = [setDoc(doc(db, "settings", "general"), { ...patch, updatedAt: serverTimestamp() }, { merge: true })];
  // The loading screen and sign-in page read branding/public before anyone is signed in.
  if (patch.shopName) writes.push(setDoc(doc(db, "branding", "public"), { shopName: patch.shopName, appName: patch.shopName }, { merge: true }));
  if ("shopNameBn" in patch) writes.push(setDoc(doc(db, "branding", "public"), { shopNameBn: String(patch.shopNameBn || "").trim() }, { merge: true }));
  await Promise.all([...writes, audit("settings.update", { keys: Object.keys(patch) })]);
  // Apply the saved values in place, so the open screen shows them without a reload.
  Object.assign(settings, patch);
  toast(message, "success");
  // The shop name is drawn in the sidebar and the header, which are read at start-up, so only those changes reload.
  if (patch.shopName || "shopNameBn" in patch) reloadKeepingPage(900);
}

/* ───────── Lists & payment methods ───────── */

/* ───────── Lists & payment methods ───────── */

const clean = (arr) => [...new Set(arr.map((v) => String(v).trim()).filter(Boolean))];

/**
 * Applies renames and removals from the lists to the records that use them:
 * products keep their category or unit name, and a wallet or operator keeps its float balance under the new name.
 */
async function applyListChanges({ orig, state, ids }) {
  const changed = (key) => state[key]
    .map((name, i) => ({ name, old: ids[key][i] === null ? null : orig[key][ids[key][i]] }))
    .filter((x) => x.old !== null && x.old !== x.name);
  const removed = (key) => {
    const kept = new Set(ids[key].filter((x) => x !== null));
    return orig[key].filter((_, i) => !kept.has(i));
  };
  const ops = [];

  for (const [key, field] of [["categories", "category"], ["units", "unit"]]) {
    for (const { old, name } of changed(key)) {
      const snap = await getDocs(query(collection(db, "products"), where(field, "==", old)));
      snap.docs.forEach((d) => ops.push(["update", d.ref, { [field]: name }]));
    }
  }

  for (const [key, keyOf] of [["walletProviders", (n) => floatKey("cashin", n)], ["rechargeOperators", (n) => floatKey("recharge", n)]]) {
    for (const { old, name } of changed(key)) {
      const from = keyOf(old), to = keyOf(name);
      if (from === to) continue;
      const snap = await getDoc(doc(db, "floats", from));
      if (snap.exists()) {
        ops.push(["set", doc(db, "floats", to), { ...snap.data(), updatedAt: serverTimestamp() }]);
        ops.push(["delete", doc(db, "floats", from)]);
      }
    }
    for (const old of removed(key)) {
      const ref = doc(db, "floats", keyOf(old));
      const snap = await getDoc(ref);
      if (snap.exists() && Number(snap.data().balance)) {
        throw new Error(`"${old}" still holds ${Number(snap.data().balance)} in its float. Cash it out before removing it.`);
      }
      if (snap.exists()) ops.push(["delete", ref]);
    }
  }

  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    for (const [op, ref, data] of ops.slice(i, i + 400)) {
      if (op === "update") batch.update(ref, data);
      else if (op === "set") batch.set(ref, data);
      else batch.delete(ref);
    }
    await batch.commit();
  }
  return ops.length;
}

/* ───────── Discounts the Sell screen offers ───────── */
async function viewDiscounts(body) {
  const snap = await getDocs(collection(db, "discounts")).catch(() => ({ docs: [] }));
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const valueText = (d) => (d.mode === "pct" ? `${d.value}%` : money(d.value));
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>Discounts</h3>
        <div class="row-actions"><button class="btn ghost sm" id="dc-many">Add several %</button><button class="btn primary sm" id="dc-new">New discount</button></div></header>
      <p class="muted small">Cashiers pick these on the Sell screen. A whole-bill discount applies to the bill; an item discount applies to one product line. A percentage or amount can be typed in on the screen too. Anything above the cashier limit in Shop &amp; rules still needs an administrator's approval.</p>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>Name</th><th>Applies to</th><th>Type</th><th class="r">Value</th><th>Status</th><th></th></tr></thead>
        <tbody>${list.length ? list.map((d) => `<tr>
          <td>${esc(d.name)}</td><td>${d.scope === "item" ? "One item" : "Whole bill"}</td><td>${d.mode === "pct" ? "Percentage" : "Amount"}</td>
          <td class="r">${esc(valueText(d))}</td><td>${d.active === false ? "Off" : "On"}</td>
          <td class="r"><button class="btn ghost sm" data-dc-edit="${esc(d.id)}">Edit</button></td></tr>`).join("")
          : `<tr><td colspan="6" class="muted">No discounts yet.</td></tr>`}</tbody>
      </table></div>
    </section>`;

  const edit = (d) => openModal(d ? "Edit discount" : "New discount", `
    <form id="dc-form" class="form-grid">
      <label class="span-2">Name<input name="name" required maxlength="40" value="${esc(d?.name || "")}" /></label>
      <label>Applies to<select name="scope">
        <option value="bill" ${d?.scope !== "item" ? "selected" : ""}>Whole bill</option>
        <option value="item" ${d?.scope === "item" ? "selected" : ""}>One item</option></select></label>
      <label>Type<select name="mode">
        <option value="pct" ${d?.mode !== "amt" ? "selected" : ""}>Percentage</option>
        <option value="amt" ${d?.mode === "amt" ? "selected" : ""}>Amount</option></select></label>
      <label>Value<input name="value" type="number" inputmode="decimal" min="0.01" step="0.01" required value="${d?.value ?? ""}" /></label>
      <label class="check"><input name="active" type="checkbox" ${d?.active !== false ? "checked" : ""} /> Active</label>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">Save</button></div>
    </form>`, (mb, close) => {
    mb.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(mb.querySelector("#dc-form"), async (e) => {
      const f = new FormData(e.target);
      const name = String(f.get("name") || "").trim();
      const mode = f.get("mode") === "amt" ? "amt" : "pct";
      const value = Math.round((Number(f.get("value")) || 0) * 100) / 100;
      if (!name) return fieldError(e.target, "name", "Name the discount");
      if (!(value > 0)) return fieldError(e.target, "value", "Enter a value above 0");
      if (mode === "pct" && value > 100) return toast("A percentage cannot be above 100", "error");
      const scope = f.get("scope") === "item" ? "item" : "bill";
      const data = { name, scope, mode, value, active: f.get("active") === "on", updatedAt: serverTimestamp() };
      if (d) await setDoc(doc(db, "discounts", d.id), data, { merge: true });
      else await addDoc(collection(db, "discounts"), { ...data, createdAt: serverTimestamp() });
      await audit(d ? "discount.update" : "discount.create", { name, value, mode, scope });
      close();
      toast("Discount saved", "success");
      await viewDiscounts(body);
    });
  });
  body.querySelector("#dc-new").addEventListener("click", () => edit(null));
  // Several percentages at once: each one becomes its own discount, named for its percentage (for example 10%).
  body.querySelector("#dc-many").addEventListener("click", () => openMany(body, list));
  body.querySelectorAll("[data-dc-edit]").forEach((b) => b.addEventListener("click", () => edit(list.find((x) => x.id === b.dataset.dcEdit))));
}

function openMany(body, existing) {
  openModal("Add several percentages", `
    <form id="dm-form" class="form-grid">
      <label class="span-2">Percentages, separated by commas<input name="pcts" required placeholder="5, 10, 15, 20" /></label>
      <label>Applies to<select name="scope"><option value="item">One item</option><option value="bill">Whole bill</option></select></label>
      <label class="check"><input name="active" type="checkbox" checked /> Active</label>
      <p class="muted small span-2">Each percentage is saved as its own discount, for example 10%. Any percentage already in the list for the same scope is skipped.</p>
      <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">Add</button></div>
    </form>`, (mb, close) => {
    mb.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(mb.querySelector("#dm-form"), async (e) => {
      const f = new FormData(e.target);
      const scope = f.get("scope") === "bill" ? "bill" : "item";
      const active = f.get("active") === "on";
      const nums = [...new Set(String(f.get("pcts") || "").split(/[,\s]+/).filter(Boolean).map(Number))];
      if (!nums.length || nums.some((n) => !(n > 0 && n <= 100))) return fieldError(e.target, "pcts", "Enter percentages between 0 and 100, separated by commas");
      const taken = new Set(existing.filter((d) => d.mode === "pct" && d.scope === scope).map((d) => Number(d.value)));
      const fresh = nums.filter((n) => !taken.has(n));
      if (!fresh.length) return toast("Those percentages already exist for this scope", "info");
      const batch = writeBatch(db);
      for (const n of fresh) {
        batch.set(doc(collection(db, "discounts")), { name: `${n}%`, scope, mode: "pct", value: n, active, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      }
      await batch.commit();
      await audit("discount.create", { count: fresh.length, percentages: fresh, scope });
      close();
      toast(`${fresh.length} discount${fresh.length === 1 ? "" : "s"} added`, "success");
      await viewDiscounts(body);
    });
  });
}

async function viewLists(body) {
  const [accSnap, prodSnap, floatSnap] = await Promise.all([
    getDocs(collection(db, "accounts")), getDocs(collection(db, "products")), getDocs(collection(db, "floats")),
  ]);
  const products = prodSnap.docs.map((d) => d.data());
  // Float balance by key (wallet_bKash, operator_Robi). A wallet or operator with money in it cannot be deleted.
  const floatBal = Object.fromEntries(floatSnap.docs.map((d) => [d.id, Number(d.data().balance) || 0]));
  // Ledger accounts a till payment can post to: every asset account, plus any already in use.
  const allAccounts = accSnap.docs.map((d) => ({ code: d.id, ...d.data() }));
  const expenseAccounts = allAccounts.filter((a) => a.type === "expense");
  // Expense categories: name plus the ledger account each one posts to. New ones have no account yet.
  const ecState = expenseCategories(expenseAccounts).map((c) => ({ name: c.name, account: c.account || null }));
  const accounts = allAccounts.filter((a) => a.type === "asset");
  const accountChoices = [...new Map([
    ...accounts.map((a) => [a.code, a.name]),
    ...settings.paymentMethods.map((m) => [m.account, m.account]),
  ]).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const accountName = (code) => accountChoices.find(([c]) => c === code)?.[1] || "";

  // orig: the saved lists. ids: for each entry, its position in orig (null when it was just added).
  const orig = {
    categories: [...settings.categories],
    units: [...settings.units],
    writeOffReasons: [...settings.writeOffReasons],
    walletProviders: [...(settings.walletProviders || [])],
    rechargeOperators: [...(settings.rechargeOperators || [])],
    expiryDayOptions: (settings.expiryDayOptions || [30, 60, 90, 180]).map(String),
  };
  const ids = Object.fromEntries(Object.keys(orig).map((k) => [k, orig[k].map((_, i) => i)]));
  const state = {
    categories: [...settings.categories],
    units: [...settings.units],
    writeOffReasons: [...settings.writeOffReasons],
    walletProviders: [...(settings.walletProviders || [])],
    serviceFees: JSON.parse(JSON.stringify({ ...DEFAULT_SERVICE_FEES, ...(settings.serviceFees || {}) })),
    rechargeOperators: [...(settings.rechargeOperators || [])],
    methods: settings.paymentMethods.map((m) => ({ ...m, active: m.active !== false })),
    expiryDayOptions: (settings.expiryDayOptions || [30, 60, 90, 180]).map(String),
  };
  const walletKey = (name) => floatKey("cashin", name);
  const operatorKey = (name) => floatKey("recharge", name);

  // What uses an entry: products for categories and units, float money for wallets and operators.
  const usageOf = (listKey, value) => {
    if (listKey === "categories") return products.filter((p) => p.category === value).length;
    if (listKey === "units") return products.filter((p) => p.unit === value).length;
    return null;
  };
  const floatOf = (listKey, value) => {
    if (listKey === "walletProviders") return floatBal[walletKey(value)] || 0;
    if (listKey === "rechargeOperators") return floatBal[operatorKey(value)] || 0;
    return null;
  };
  const noteOf = (key, v) => {
    const u = usageOf(key, v);
    if (u !== null) return `${u} product${u === 1 ? "" : "s"}`;
    const f = floatOf(key, v);
    return f !== null ? `float ${money(f)}` : "";
  };
  // Why an entry cannot be deleted right now. Empty text means it can.
  const blockReason = (key, v) => {
    const n = usageOf(key, v);
    if (n) return `${n} product${n === 1 ? " uses" : "s use"} "${v}". Change ${n === 1 ? "it" : "them"} to another ${key === "units" ? "unit" : "category"} first.`;
    const f = floatOf(key, v);
    if (f) return `"${v}" still holds ${money(f)} in its float. Cash it out or send it first.`;
    return "";
  };

  // Each list has its own window with Edit, Delete and Add. Nothing is saved until "Save lists".
  const SECTIONS = {
    methods: { title: "Payment methods", help: "What staff see at the till, and the ledger account each one posts to.", noun: "payment method" },
    expense: { title: "Expense categories", help: "Each one has its own ledger account.", noun: "expense category" },
    categories: { title: "Product categories", help: "Used when adding products.", noun: "category" },
    units: { title: "Units of measure", help: "e.g. Pack, Strip, Bottle.", noun: "unit" },
    writeOffReasons: { title: "Write-off reasons", help: "Used when recording stock lost, damaged or expired.", noun: "reason" },
    fees: { title: "Service fees", help: "How the till works out each service fee.", noun: "fee" },
    walletProviders: { title: "Mobile wallets", help: "e.g. bKash, Nagad, Rocket.", noun: "wallet" },
    rechargeOperators: { title: "Mobile operators", help: "e.g. Grameenphone, Robi.", noun: "operator" },
    expiryDayOptions: { title: "Expiry report options", help: "Day choices in the expiry report, e.g. 30, 60, 90.", noun: "day option" },
  };
  const countOf = (key) => {
    if (key === "methods") return state.methods.length;
    if (key === "expense") return ecState.length;
    if (key === "fees") return Object.keys(SERVICE_TYPES).length;
    return state[key].length;
  };

  const root = document.createElement("div");
  body.innerHTML = "";
  body.appendChild(root);
  root.innerHTML = `
    <form id="lf" class="settings-form">
      <section class="card">
        <header class="card-head"><h3>Lists & payments</h3></header>
        <p class="muted small">Open a list to add, edit or delete its entries. Nothing changes until you press Save lists.</p>
        <div class="list-index" id="lf-index"></div>
      </section>
      <div class="sticky-actions">
        <button class="btn primary" type="submit">${icon("check")}<span>Save lists</span></button>
      </div>
    </form>`;

  const paintIndex = () => {
    root.querySelector("#lf-index").innerHTML = Object.keys(SECTIONS).map((key) => `
      <button type="button" class="list-row" data-open="${key}">
        <span class="list-row-main"><strong>${esc(SECTIONS[key].title)}</strong><small class="muted">${esc(SECTIONS[key].help)}</small></span>
        <span class="badge">${countOf(key)}</span>
      </button>`).join("");
  };
  paintIndex();

  // One window per list. The window is a modal; its views are the list, a form, a delete confirmation, or the fee rules.
  function openSection(key) {
    const sec = SECTIONS[key];
    openModal(sec.title, `<div class="ls-win"></div>`, (host, close) => {
      const win = host.querySelector(".ls-win");

      const rowHtml = (name, note, i, extraActions = "") => `
        <div class="li-row">
          <div class="li-main"><strong>${esc(name)}</strong>${note ? `<small class="muted">${esc(note)}</small>` : ""}</div>
          <div class="li-actions">
            ${extraActions}
            <button type="button" class="btn ghost sm" data-edit="${i}">${icon("edit")}<span>Edit</span></button>
            <button type="button" class="icon-btn sm hover-danger" data-del="${i}" aria-label="Delete ${esc(name)}">${icon("trash")}</button>
          </div>
        </div>`;

      const listView = () => {
        if (key === "fees") return feesView();
        const items = key === "methods" ? state.methods : key === "expense" ? ecState : state[key];
        const rows = items.map((it, i) => {
          if (key === "methods") {
            const top = i > 0 ? `<button type="button" class="btn ghost sm" data-top="${i}">Make default</button>` : "";
            const flags = [i === 0 ? "Default" : "", it.credit ? "On account" : "", it.active ? "" : "Hidden at till"].filter(Boolean).join(" · ");
            return rowHtml(it.label || "(no name)", `${it.account} · ${accountName(it.account)}${flags ? ` · ${flags}` : ""}`, i, top);
          }
          if (key === "expense") return rowHtml(it.name, it.account ? `ledger ${it.account}` : "new ledger account", i);
          return rowHtml(it, noteOf(key, it), i);
        }).join("");
        win.innerHTML = `
          <div class="li-head"><span class="badge">${items.length}</span><button type="button" class="btn primary sm" data-add>${icon("plus")}<span>Add ${esc(sec.noun)}</span></button></div>
          <div class="li-list">${rows || `<p class="muted small">Nothing here yet. Press Add to create one.</p>`}</div>
          <div class="form-actions"><button type="button" class="btn ghost" data-done>Done</button></div>`;
      };

      const formView = (i) => {
        const adding = i < 0;
        let fields;
        if (key === "methods") {
          const m = adding ? { label: "", account: accountChoices[0]?.[0] || "1000", credit: false, active: true } : state.methods[i];
          fields = `
            <label>Name<input name="name" maxlength="30" value="${esc(m.label)}" placeholder="Name shown to staff" required /></label>
            <label>Posts to ledger account<select name="account">${accountChoices.map(([code, name]) => `<option value="${esc(code)}" ${code === m.account ? "selected" : ""}>${esc(code)} · ${esc(name)}</option>`).join("")}</select></label>
            <label class="switch"><input type="checkbox" name="credit" ${m.credit ? "checked" : ""} /><span>Sale on account (customer pays later)</span></label>
            <label class="switch"><input type="checkbox" name="active" ${m.active ? "checked" : ""} /><span>Shown at the till</span></label>`;
        } else {
          const current = adding ? "" : key === "expense" ? ecState[i].name : state[key][i];
          fields = `<label>Name<input name="name" maxlength="40" value="${esc(current)}" required /></label>`;
        }
        win.innerHTML = `
          <form class="ls-form settings-form" data-kind="item" data-i="${i}">
            <h4>${adding ? "Add" : "Edit"} ${esc(sec.noun)}</h4>
            <div class="form-grid">${fields}</div>
            <div class="form-actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">${icon("check")}<span>${adding ? "Add" : "Save"}</span></button></div>
          </form>`;
        win.querySelector('[name="name"]')?.focus();
      };

      // What the delete confirmation says. A blocked entry only shows why it cannot go.
      const deleteInfo = (i) => {
        if (key === "expense") return { msg: `Remove "${ecState[i].name}" from the list? Past expenses keep this category, and its ledger account is kept.` };
        if (key === "methods") {
          const m = state.methods[i];
          const others = state.methods.filter((x, j) => j !== i && x.active && !x.credit);
          if (!others.length && m.active && !m.credit) return { msg: "Keep at least one active cash-type payment method.", blocked: true };
          return { msg: `Delete "${m.label || "this payment method"}"? Past sales keep their payment record. It just stops being offered at the till.` };
        }
        const name = state[key][i];
        const why = blockReason(key, name);
        if (why) return { msg: why, blocked: true };
        return { msg: `Remove "${name}" from the list? Existing records keep their text.` };
      };
      const confirmView = (i) => {
        const { msg, blocked } = deleteInfo(i);
        win.innerHTML = `
          <div class="ls-confirm">
            <p>${esc(msg)}</p>
            <div class="form-actions">
              <button type="button" class="btn ghost" data-cancel>${blocked ? "Back" : "Cancel"}</button>
              ${blocked ? "" : `<button type="button" class="btn primary" data-yes="${i}">Delete</button>`}
            </div>
          </div>`;
      };

      const feesView = () => {
        win.innerHTML = `
          <form class="ls-form settings-form" data-kind="fees">
            <p class="muted small">The till works out the fee from these rules. Percent is a share of the amount. Min and max limit the fee; leave 0 for no limit.</p>
            <div class="fee-rules">
              ${Object.keys(SERVICE_TYPES).map((t) => { const r = state.serviceFees[t]; return `
                <div class="fee-row" data-fee="${t}">
                  <strong>${esc(SERVICE_TYPES[t].label)}</strong>
                  <select data-k="mode" aria-label="Fee type"><option value="percent" ${r.mode === "percent" ? "selected" : ""}>Percent of amount</option><option value="flat" ${r.mode === "flat" ? "selected" : ""}>Fixed amount</option></select>
                  <input data-k="value" type="number" step="0.01" min="0" value="${r.value}" aria-label="Fee value" />
                  <input data-k="min" type="number" step="0.01" min="0" value="${r.min}" aria-label="Minimum fee" placeholder="Min" />
                  <input data-k="max" type="number" step="0.01" min="0" value="${r.max}" aria-label="Maximum fee" placeholder="Max" />
                </div>`; }).join("")}
            </div>
            <div class="form-actions"><button type="button" class="btn ghost" data-done>Cancel</button><button class="btn primary" type="submit">${icon("check")}<span>Save fees</span></button></div>
          </form>`;
      };

      const go = (view, i) => {
        if (view === "form") return formView(i);
        if (view === "confirm") return confirmView(i);
        if (key === "fees") return feesView();
        return listView();
      };

      const performDelete = (i) => {
        if (key === "expense") ecState.splice(i, 1);
        else if (key === "methods") state.methods.splice(i, 1);
        else { state[key].splice(i, 1); ids[key].splice(i, 1); }
        paintIndex();
        go("list");
      };

      const saveItem = (f) => {
        const i = Number(f.dataset.i), adding = i < 0;
        const name = (f.querySelector('[name="name"]')?.value || "").trim();
        if (!name) return toast("Type a name first", "error");
        const taken = (list) => list.some((x, j) => j !== i && String(x).toLowerCase() === name.toLowerCase());
        if (key === "methods") {
          if (taken(state.methods.map((m) => m.label))) return toast("Another payment method has this name", "error");
          const data = {
            label: name,
            account: f.querySelector('[name="account"]').value,
            credit: f.querySelector('[name="credit"]').checked,
            active: f.querySelector('[name="active"]').checked,
          };
          if (adding) state.methods.push({ key: `m${Date.now().toString(36)}`, ...data });
          else state.methods[i] = { ...state.methods[i], ...data };
        } else if (key === "expense") {
          if (taken(ecState.map((c) => c.name))) return toast("That category already exists", "error");
          if (adding) ecState.push({ name, account: null });
          else ecState[i].name = name;
        } else {
          if (taken(state[key])) return toast("That is already in the list", "error");
          if (adding) { state[key].push(name); ids[key].push(null); }
          else state[key][i] = name;
        }
        paintIndex();
        go("list");
      };

      const saveFees = (f) => {
        f.querySelectorAll("[data-fee]").forEach((r) => {
          const t = r.dataset.fee, g = (k) => r.querySelector(`[data-k="${k}"]`);
          state.serviceFees[t] = { mode: g("mode").value, value: Number(g("value").value) || 0, min: Number(g("min").value) || 0, max: Number(g("max").value) || 0 };
        });
        paintIndex();
        close();
      };

      win.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        if (b.hasAttribute("data-done")) return close();
        if (b.hasAttribute("data-add")) return go("form", -1);
        if (b.hasAttribute("data-edit")) return go("form", Number(b.dataset.edit));
        if (b.hasAttribute("data-del")) {
          // Deletes use the app's standard confirmation and notice boxes, like the rest of Settings.
          const i = Number(b.dataset.del);
          const info = deleteInfo(i);
          if (info.blocked) return alertBox({ title: "Can't delete", tone: "warn", message: info.msg });
          return confirmBox(info.msg, { title: "Delete?", confirmText: "Delete" }).then((ok) => { if (ok) performDelete(i); });
        }
        if (b.hasAttribute("data-yes")) return performDelete(Number(b.dataset.yes));
        if (b.hasAttribute("data-cancel")) return go("list");
        if (b.hasAttribute("data-top")) {
          const i = Number(b.dataset.top);
          const [m] = state.methods.splice(i, 1);
          state.methods.unshift(m);
          paintIndex();
          go("list");
        }
      });
      win.addEventListener("submit", (e) => {
        e.preventDefault();
        const f = e.target;
        if (f.dataset.kind === "fees") return saveFees(f);
        saveItem(f);
      });

      go("list");
    });
  }

  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-open]");
    if (b) openSection(b.dataset.open);
  });

  onSubmit(root.querySelector("#lf"), async () => {
    for (const key of Object.keys(orig)) {
      if (state[key].some((v) => !v)) throw new Error("A list entry cannot be empty. Type a name or remove it.");
      const lower = state[key].map((v) => v.toLowerCase());
      if (new Set(lower).size !== lower.length) throw new Error("Two entries in one list have the same name.");
    }
    // Renames and removals reach the data they point to (products, wallet and operator floats) before the lists are saved.
    await applyListChanges({ orig, state, ids });
    const categories = clean(state.categories), units = clean(state.units), writeOffReasons = clean(state.writeOffReasons);
    const walletProviders = clean(state.walletProviders), rechargeOperators = clean(state.rechargeOperators);
    if (!categories.length || !units.length) throw new Error("Keep at least one category and one unit.");
    if (state.methods.some((m) => !m.label.trim())) throw new Error("Every payment method needs a name.");
    const names = state.methods.map((m) => m.label.trim().toLowerCase());
    if (new Set(names).size !== names.length) throw new Error("Two payment methods have the same name.");
    if (!state.methods.some((m) => m.active && !m.credit)) throw new Error("Keep at least one active payment method that is not on account.");
    const paymentMethods = state.methods.map((m) => ({
      key: m.key, label: m.label.trim(), account: m.account, credit: !!m.credit, active: !!m.active,
    }));
    const serviceFees = state.serviceFees;
    // Expense categories: a new one gets its own ledger account; a renamed one renames its account.
    if (ecState.some((c) => !c.name.trim())) throw new Error("An expense category cannot be empty.");
    const ecNames = ecState.map((c) => c.name.trim().toLowerCase());
    if (new Set(ecNames).size !== ecNames.length) throw new Error("Two expense categories have the same name.");
    const working = [...allAccounts];
    const expenseCategoriesOut = [];
    for (const c of ecState) {
      const name = c.name.trim();
      if (!c.account) {
        const code = nextExpenseCode(working);
        const account = { code, name, type: "expense", createdAt: serverTimestamp() };
        await setDoc(doc(db, "accounts", code), account);
        working.push(account);
        expenseCategoriesOut.push({ name, account: code });
      } else {
        const acc = working.find((a) => a.code === c.account);
        if (acc && acc.name !== name) await updateDoc(doc(db, "accounts", c.account), { name });
        if (acc) acc.name = name;
        expenseCategoriesOut.push({ name, account: c.account });
      }
    }
    const expiryDayOptions = clean(state.expiryDayOptions).map(Number);
    if (!expiryDayOptions.length || expiryDayOptions.some((d) => !Number.isInteger(d) || d < 1 || d > 3650)) {
      throw new Error("Expiry options must be whole numbers of days, from 1 to 3650.");
    }
    await saveGeneral({ categories, units, writeOffReasons, paymentMethods, walletProviders, rechargeOperators, serviceFees, expenseCategories: expenseCategoriesOut, expiryDayOptions }, "Lists saved. Reloading to apply them.");
  });
}

/* ───────── Button style: how the phone menu button looks ───────── */

const MENU_STYLES = [
  { key: "classic", label: "Classic", note: "Teal grid that turns a quarter when touched and opens into an X." },
  { key: "orbit", label: "Orbit", note: "A dashed ring turns slowly around the grid." },
  { key: "pulse", label: "Pulse", note: "A soft halo breathes out from the grid." },
  { key: "flip", label: "Flip", note: "Each square turns over, one after another, when opened." },
  { key: "neon", label: "Neon", note: "A teal glow lights up the grid when touched." },
  { key: "logo-tile", label: "Logo tile", note: "The shop logo sits on a white tile that tilts and lifts when touched." },
  { key: "logo-spin", label: "Logo spin", note: "The shop logo turns slowly, and spins faster when touched." },
  { key: "logo-bounce", label: "Logo bounce", note: "The shop logo bounces softly, and holds still when open." },
  { key: "logo-ring", label: "Logo ring", note: "The shop logo sits in a teal ring that pulses outward." },
];

// Sidebar logo styles: how the logo at the top of the sidebar moves.
const LOGO_STYLES = [
  { key: "glow", label: "Glow", note: "A soft teal halo breathes around the logo. The default." },
  { key: "spin", label: "Spin", note: "The logo turns slowly, and spins faster when touched." },
  { key: "shine", label: "Shine", note: "A bright light sweeps across the logo every few seconds." },
  { key: "float", label: "Float", note: "The logo gently rises and falls." },
];

async function viewButtonStyle(body) {
  const menuCurrent = MENU_STYLES.some((s) => s.key === settings.menuStyle) ? settings.menuStyle : "classic";
  const logoCurrent = LOGO_STYLES.some((s) => s.key === settings.logoStyle) ? settings.logoStyle : "glow";
  let menuChosen = menuCurrent;
  let logoChosen = logoCurrent;
  const logoInside = branding.logoUrl
    ? `<img class="brand-logo-sm" src="${esc(branding.logoUrl)}" alt="" />`
    : `<span class="brand-mark">${icon("pos")}</span>`;
  const menuInside = (s) => s.key.startsWith("logo-") && branding.logoUrl
    ? `<span class="menu-logo"><img src="${esc(branding.logoUrl)}" alt="" /></span>`
    : `<span class="menu-grid"><i></i><i></i><i></i><i></i></span>`;
  const menuCard = (s) => `
    <button type="button" class="style-card ${s.key === menuChosen ? "is-selected" : ""}" data-style="${s.key}">
      <span class="style-preview"><span class="menu-btn menu-style-${s.key}">${menuInside(s)}</span></span>
      <strong>${esc(s.label)}</strong>
      <small class="muted">${esc(s.note)}</small>
      ${s.key === menuCurrent ? `<span class="badge ok">In use</span>` : ""}
    </button>`;
  const logoCard = (s) => `
    <button type="button" class="style-card ${s.key === logoChosen ? "is-selected" : ""}" data-style="${s.key}">
      <span class="style-preview"><span class="brand-logo-wrap logo-style-${s.key}">${logoInside}</span></span>
      <strong>${esc(s.label)}</strong>
      <small class="muted">${esc(s.note)}</small>
      ${s.key === logoCurrent ? `<span class="badge ok">In use</span>` : ""}
    </button>`;
  body.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <div>
          <h3>Menu button style</h3>
          <p class="muted small">How the menu button looks on phones. Tap a style to see it open. Save to use it for everyone; the app reloads.</p>
        </div>
        <div class="grow"></div>
        <button class="btn primary" type="button" id="bs-save" ${menuChosen === menuCurrent ? "disabled" : ""}>${icon("check")}<span>Save style</span></button>
      </div>
      <div class="style-grid">${MENU_STYLES.map(menuCard).join("")}</div>
    </section>
    <section class="card">
      <div class="toolbar">
        <div>
          <h3>Sidebar logo style</h3>
          <p class="muted small">How the logo at the top of the sidebar moves. Tap a style to choose it, then save to use it for everyone; the app reloads.</p>
        </div>
        <div class="grow"></div>
        <button class="btn primary" type="button" id="ls-save" ${logoChosen === logoCurrent ? "disabled" : ""}>${icon("check")}<span>Save style</span></button>
      </div>
      <div class="style-grid">${LOGO_STYLES.map(logoCard).join("")}</div>
    </section>`;

  const [menuSec, logoSec] = body.querySelectorAll(":scope > section.card");
  menuSec.querySelectorAll(".style-card").forEach((c) => c.addEventListener("click", () => {
    menuChosen = c.dataset.style;
    menuSec.querySelectorAll(".style-card").forEach((x) => x.classList.toggle("is-selected", x === c));
    c.querySelector(".menu-btn").classList.toggle("is-open");
    menuSec.querySelector("#bs-save").disabled = menuChosen === menuCurrent;
  }));
  menuSec.querySelector("#bs-save").addEventListener("click", (e) => withBusy(e.currentTarget, () => saveGeneral({ menuStyle: menuChosen }, "Button style saved.")));
  logoSec.querySelectorAll(".style-card").forEach((c) => c.addEventListener("click", () => {
    logoChosen = c.dataset.style;
    logoSec.querySelectorAll(".style-card").forEach((x) => x.classList.toggle("is-selected", x === c));
    logoSec.querySelector("#ls-save").disabled = logoChosen === logoCurrent;
  }));
  logoSec.querySelector("#ls-save").addEventListener("click", (e) => withBusy(e.currentTarget, () => saveGeneral({ logoStyle: logoChosen }, "Logo style saved.")));
}

/* ───────── Role access ───────── */

const PAGE_KEYS = Object.keys(PAGE_NAMES);
// The matrix shows a screen only to someone who can use it. Rows they cannot see keep what they had.
const viewerSees = (p) => !hiddenFromViewer(p) && (fullAccess() || canAct(p, "view"));
// A screen the super admin has switched off (Locked settings or the Administration tabs) is not shown in any role's permissions, for any viewer.
const switchedOff = (p) => (adminAccess.modulesOff || []).includes(p) || (p.startsWith("admin-") && adminAccess.tabs?.[p] === false);
// The super admin sees every screen, including switched-off ones, so it can manage them. Anyone else does not see switched-off screens.
const VISIBLE_KEYS = () => PAGE_KEYS.filter((p) => viewerSees(p) && (session.superAdmin || !switchedOff(p)));
const ROLE_ACT_LABEL = { view: "View", add: "Add", edit: "Edit", delete: "Delete", print: "Print", close: "Close" };
const AREA_ACTS = ["add", "edit", "delete"];
const slugRole = (name) => String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);

// Screens grouped by work area for the role editor. A screen not listed here goes under "Other".
const MATRIX_SECTIONS = [
  ["Selling", ["dashboard", "pos", "shift", "nightclose", "returns", "bills", "prescriptions", "salesreports", "branches", "livetoday"]],
  ["Stock", ["inventory", "import", "purchasing", "reorder", "expiryactions", "cyclecount", "refill", "alerts"]],
  ["Customers & money", ["partners", "phonebook", "accounting", "aging", "vat", "reports"]],
  ["Messages", ["whatsapp", "deliveries"]],
  ["Staff & records", ["activity", "staffsessions", "approvals"]],
  ["Administration", ["admin", "admin-staff", "admin-settings", "admin-lists", "admin-discounts", "admin-roles", "admin-branding", "admin-email", "admin-reports", "admin-backup", "admin-integrations", "admin-audit", "admin-reset"]],
];
function matrixSections(keys) {
  const used = new Set();
  const out = MATRIX_SECTIONS
    .map(([title, list]) => [title, list.filter((p) => keys.includes(p))])
    .filter(([, list]) => list.length);
  for (const [, list] of out) list.forEach((p) => used.add(p));
  const rest = keys.filter((p) => !used.has(p));
  if (rest.length) out.push(["Other", rest]);
  return out;
}
// The actions a screen can take that the app checks: its screen actions that apply, then its buttons.
const screenActions = (p) => [...ACTIONS, ...(BUTTONS[p] || []).map((b) => b.key)].filter((a) => actOn(p, a) && !adminDenied(p, a));
const actionName = (p, a) => (BUTTONS[p] || []).find((b) => b.key === a)?.label || ROLE_ACT_LABEL[a] || a;

function screenBlock(p, acts, locked) {
  const all = screenActions(p);
  const mine = acts[p] || [];
  const box = (a) => `<label class="mx-check"><input type="checkbox" name="act__${p}__${a}" ${locked || mine.includes(a) ? "checked" : ""} ${locked ? "disabled" : ""} /><span>${esc(actionName(p, a))}</span></label>`;
  const screenPart = all.filter((a) => a === "view" || a === "print");
  const dataPart = all.filter((a) => ["add", "edit", "delete", "close"].includes(a));
  const buttonPart = all.filter((a) => !ACTIONS.includes(a));
  const group = (title, list) => list.length ? `<div class="mx-sub">${title}</div><div class="mx-grid">${list.map(box).join("")}</div>` : "";
  const on = all.filter((a) => mine.includes(a)).length;
  return `
    <details class="mx-screen" data-page="${p}" open>
      <summary>
        <span class="mx-name">${icon(ACCESS_ICON[p] || "dashboard")}<span>${esc(PAGE_NAMES[p])}${PAGE_DESC[p] ? `<small class="mx-desc">${esc(PAGE_DESC[p])}</small>` : ""}</span></span>
        <span class="mx-count">${on} of ${all.length}</span>
        ${locked ? "" : `<button type="button" class="btn ghost sm mx-one" data-mx-screen="${p}" data-on="1">Select all</button>`}
      </summary>
      <div class="mx-body">
        ${group("Screen", screenPart)}
        ${group("Data changes", dataPart)}
        ${group("Buttons", buttonPart)}
      </div>
    </details>`;
}

// The grouped permission grid used by the role editor. Checkboxes are named act__{screen}__{action}, as the form reads them.
function permissionGroups(acts, locked) {
  const all = `${locked ? "" : `<div class="mx-bulk mx-global">
      <button type="button" class="btn ghost sm" data-mx-all data-on="1">Select all screens and buttons</button>
      <button type="button" class="btn ghost sm" data-mx-all data-on="0">Clear all</button>
    </div>`}`;
  return all + matrixSections(VISIBLE_KEYS()).map(([title, pages]) => `
    <section class="mx-section">
      <header class="mx-section-head">
        <h4>${esc(title)}</h4>
        ${locked ? "" : `<div class="mx-bulk">
          <button type="button" class="btn ghost sm" data-mx-pages="${pages.join(",")}" data-on="1">Select all</button>
          <button type="button" class="btn ghost sm" data-mx-pages="${pages.join(",")}" data-on="0">Clear</button>
        </div>`}
      </header>
      ${pages.map((p) => screenBlock(p, acts, locked)).join("")}
    </section>`).join("");
}

// Keeps the grid consistent: View on for any ticked action on a screen, and everything off when View is off.
// Also handles the select-all buttons (one screen, one area, or all screens).
function wirePermissionBox(host) {
  const boxes = (p) => [...host.querySelectorAll(`input[name^="act__${p}__"]`)].filter((b) => !b.disabled);
  host.addEventListener("change", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || !t.name.startsWith("act__")) return;
    const p = t.name.split("__")[1];
    const view = host.querySelector(`input[name="act__${p}__view"]`);
    if (view && t === view && !view.checked) boxes(p).forEach((b) => { b.checked = false; });
    if (view && t !== view && t.checked) view.checked = true;
    recountPermissions(host);
  });
  host.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-mx-screen],[data-mx-pages],[data-mx-all]");
    if (!b || !host.contains(b) || b.disabled) return;
    e.preventDefault(); // keeps a screen header button from also opening or closing the screen
    const on = b.dataset.on === "1";
    const pages = b.dataset.mxScreen !== undefined ? [b.dataset.mxScreen]
      : b.dataset.mxPages !== undefined ? b.dataset.mxPages.split(",")
      : [...host.querySelectorAll(".mx-screen")].map((d) => d.dataset.page);
    for (const p of pages) boxes(p).forEach((x) => { x.checked = on; });
    recountPermissions(host);
  });
}

// Updates each screen's count and its select all / clear button.
function recountPermissions(host) {
  host.querySelectorAll(".mx-screen").forEach((d) => {
    const boxes = [...d.querySelectorAll('input[type="checkbox"]')];
    const on = boxes.filter((b) => b.checked).length;
    const count = d.querySelector(".mx-count");
    if (count) count.textContent = `${on} of ${boxes.length}`;
    const btn = d.querySelector("[data-mx-screen]");
    if (btn) {
      const full = boxes.length > 0 && on === boxes.length;
      btn.dataset.on = full ? "0" : "1";
      btn.textContent = full ? "Clear" : "Select all";
    }
  });
}

function viewRoles(body) {
  // Each role is one saved entry: a name and an exact grid of screens and actions. Administrator is always full.
  const working = structuredClone(roles);
  // A new or renamed role may not use a name another role already has (capitals and spaces ignored).
  const nameTaken = (name, exceptKey) => Object.entries(working).some(([k, r]) => k !== exceptKey && String(r.label || "").trim().toLowerCase() === String(name || "").trim().toLowerCase());
  const staffCount = {}; // role key -> number of staff who use it

  const roleHost = document.createElement("div");
  const staffHost = document.createElement("div");
  body.replaceChildren(roleHost, staffHost);
  renderStaffCard(staffHost, () => viewRoles(body)).catch((err) => toast(err.message, "error"));

  // Screens grouped by work area. Each screen lists only the actions that apply to it, with its buttons.
  // Select all works for one screen, one area, or the whole role.
  const actionGrid = (acts, locked) => permissionGroups(acts, locked);

  // How many screens allow each action, for the summary column.
  const actionTotals = (acts) => ACTIONS
    .map((a) => ({ a, n: VISIBLE_KEYS().filter((p) => (acts[p] || []).includes(a)).length }))
    .filter((t) => t.n > 0)
    .map((t) => `${ROLE_ACT_LABEL[t.a]} ${t.n}`)
    .join(" · ");

  const draw = () => {
    // The role list shows every role saved in the database, plus Super admin for the owner. The administrator key is kept for sign-in and the rules, but not listed.
    const rows = Object.keys(working).filter((k) => k !== "admin" && (k !== SUPER_ROLE || session.superAdmin)).map((k) => {
      const locked = k === "admin" || k === SUPER_ROLE;
      const r = working[k];
      const acts = locked ? actionsFromLists(PAGE_KEYS, WRITE_AREAS) : (r.actions || actionsFromLists(r.pages || [], r.write || []));
      // Super admin has every screen. Any other role can use only the screens the super admin has not switched off.
      const rowKeys = k === SUPER_ROLE ? PAGE_KEYS : PAGE_KEYS.filter((p) => !switchedOff(p));
      const staff = staffCount[k] || 0;
      return `
        <tr>
          <td><strong>${esc(r.label)}</strong></td>
          <td class="c">${staff}</td>
          <td class="c">${rowKeys.filter((p) => acts[p]).length} of ${rowKeys.length}</td>
          <td class="small muted">${esc(actionTotals(Object.fromEntries(Object.entries(acts).filter(([p]) => rowKeys.includes(p)))) || "None")}</td>
          <td class="c">
            <button class="btn ghost sm" type="button" data-edit-role="${esc(k)}">${icon("edit")}<span>${locked ? "View" : "Edit"}</span></button>
            ${locked ? "" : `<button class="icon-btn sm hover-danger" type="button" data-del-role="${esc(k)}" aria-label="Delete role ${esc(r.label)}" title="${staff ? "Move staff to another role first" : "Delete role"}">${icon("trash")}</button>`}
          </td>
        </tr>`;
    }).join("");

    roleHost.innerHTML = `
      <section class="card">
        <div class="toolbar">
          <div>
            <h3>Roles</h3>
            <p class="muted small">A role sets what its staff can open and do. Many staff can share one role. Changes apply at each person's next sign-in, and the database enforces them.</p>
          </div>
          <div class="grow"></div>
          <button class="btn primary" type="button" id="role-new">${icon("plus")}<span>New role</span></button>
        </div>
        <div class="table-wrap">
          <table class="mx-table role-table">
            <thead><tr><th>Role</th><th class="c">Staff</th><th class="c">Screens</th><th>Can</th><th class="c" aria-label="Actions"></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <p class="muted small">${esc(roleLabel("admin"))} always has every screen and every action, so it cannot be locked out. A role that still has staff cannot be deleted.</p>
      </section>`;
    bind();
  };

  function bind() {
    roleHost.querySelector("#role-new").addEventListener("click", () => openRoleForm(null));
    roleHost.querySelectorAll("[data-edit-role]").forEach((b) => b.addEventListener("click", () => openRoleForm(b.dataset.editRole)));
    roleHost.querySelectorAll("[data-del-role]").forEach((b) => b.addEventListener("click", () => deleteRole(b.dataset.delRole, b)));
  }

  // Creating: step 1 is the name, then the permissions matrix opens in the same dialog to tick.
  // Editing: the name and the matrix are shown together. key is null for a new role.
  function openRoleForm(key) {
    const isNew = key === null;
    const locked = key === "admin" || key === SUPER_ROLE;
    const r = isNew ? { label: "", actions: { dashboard: ["view", "print"] } } : working[key];
    const staff = isNew ? 0 : (staffCount[key] || 0);
    const title = locked ? `View ${r.label}` : isNew ? "New role" : `Edit ${r.label}`;

    const nameField = (value) => `<label class="field"><span class="field-label">Role name</span>
          <span class="input-wrap"><input name="label" maxlength="40" value="${esc(value)}" placeholder="e.g. Senior cashier" ${locked ? "disabled" : "required"} /></span></label>`;

    openModal(title, `<div id="re-body"></div>`, (m, close) => {
      const host = m.querySelector("#re-body");

      // Step 1 (new role only): the name, then Continue opens the matrix.
      const showName = () => {
        host.innerHTML = `
          <form id="rn" class="stack role-editor">
            ${nameField(r.label)}
            <p class="muted small">Next, tick the screens and actions this role gets.</p>
            <div class="form-actions">
              <button class="btn ghost" type="button" data-cancel>Cancel</button>
              <button class="btn primary" type="submit"><span>Continue</span></button>
            </div>
          </form>`;
        host.querySelector("[data-cancel]").addEventListener("click", close);
        onSubmit(host.querySelector("#rn"), async (e) => {
          const label = String(new FormData(e.target).get("label") || "").trim();
          if (!label) throw new Error("Enter a role name.");
          if (!slugRole(label)) throw new Error("Enter a name with letters or numbers.");
          if (nameTaken(label, key)) throw new Error("A role with this name already exists.");
          r.label = label;
          showMatrix();
        });
      };

      // Step 2: the permissions matrix. Locked for administrator.
      const showMatrix = () => {
        host.innerHTML = `
          <form id="re" class="stack role-editor">
            ${locked ? "" : nameField(r.label)}
            ${actionGrid(r.actions || {}, locked)}
            <p class="muted small">${locked
              ? `${esc(roleLabel(key))} always has every screen and every action.`
              : `Acting on a screen needs View. Everyone with this role gets exactly these actions. A person can still be given more or less on their own page.${!isNew && staff ? ` ${staff} staff use this role now.` : ""}`}</p>
            <div class="form-actions">
              <button class="btn ghost" type="button" data-cancel>${locked ? "Close" : isNew ? "Back" : "Cancel"}</button>
              ${locked ? "" : `<button class="btn primary" type="submit">${icon("check")}<span>${isNew ? "Create role" : "Save role"}</span></button>`}
            </div>
          </form>`;
        const grid = host.querySelector("#re") || host;
        if (!locked) wirePermissionBox(grid);
        recountPermissions(grid);
        const cancel = host.querySelector("[data-cancel]");
        if (isNew && !locked) cancel.addEventListener("click", showName);
        else cancel.addEventListener("click", close);
        if (locked) return;
        onSubmit(host.querySelector("#re"), async (e) => {
          const f = new FormData(e.target);
          const label = String(f.get("label") || "").trim();
          if (!label) throw new Error("Enter a role name.");

          const actions = {};
          const existing = (!isNew && roles[key]?.actions) || {};
          for (const p of PAGE_KEYS) {
            if (!VISIBLE_KEYS().includes(p)) { if (existing[p]) actions[p] = existing[p]; continue; }
            const acts = [...ACTIONS, ...(BUTTONS[p] || []).map((b) => b.key)].filter((a) => actOn(p, a) && f.get(`act__${p}__${a}`) === "on");
            // Buttons the super admin has refused to property admin are not in the form; keep whatever the role already has.
            for (const a of existing[p] || []) if (adminDenied(p, a) && !acts.includes(a)) acts.push(a);
            if (acts.length && !acts.includes("view")) acts.unshift("view");
            if (acts.includes("view")) actions[p] = acts;
          }
          if (!Object.keys(actions).length) throw new Error("Tick View on at least one screen.");
          if (Object.keys(actions).some((p) => p.startsWith("admin-")) && !actions.admin) actions.admin = ["view"];

          let roleKey = isNew ? slugRole(label) : key;
          // Built-in keys are reserved. A name that would match one gets a suffix in the key only; the name shown stays as typed.
          if (isNew && (roleKey === "admin" || roleKey === SUPER_ROLE)) roleKey += "_role";
          if (!roleKey) throw new Error("Enter a name with letters or numbers.");
          if (nameTaken(label, key) || roleKey === "admin" || (isNew && roleKey in working)) throw new Error("A role with this name already exists.");

          working[roleKey] = {
            label,
            pages: Object.keys(actions),
            write: [...new Set(Object.keys(AREA_OF_PAGE).filter((p) => (actions[p] || []).some((a) => AREA_ACTS.includes(a))).map((p) => AREA_OF_PAGE[p]))],
            actions,
          };
          close();
          await persistRoles();
        });
      };

      if (isNew) showName(); else showMatrix();
    }, { dialog: true });
  }

  // Saves every role in one write, then reloads so the new access applies.
  async function persistRoles() {
    const out = {};
    for (const k of Object.keys(working)) {
      const r = working[k];
      if (k === "admin") { out.admin = { label: r.label || k, pages: [...PAGE_KEYS], write: [...WRITE_AREAS], actions: actionsFromLists(PAGE_KEYS, WRITE_AREAS) }; continue; }
      out[k] = { label: r.label, pages: r.pages, write: r.write, actions: r.actions || actionsFromLists(r.pages, r.write) };
    }
    if (!out.admin) throw new Error("The administrator role is required.");
    await setDoc(doc(db, "settings", "roles"), out);
    await audit("roles.update", { roles: Object.keys(out) });
    toast("Saved. Applying the new access…", "success");
    reloadKeepingPage(900);
  }

  const deleteRole = async (key, btn) => {
    if (key === "admin" || key === SUPER_ROLE) return;
    await withBusy(btn, async () => {
      const snap = await getDocs(staffQuery(where("role", "==", key)));
      if (snap.size > 0) return alertBox({ title: "Role is in use", tone: "warn", message: `${snap.size} staff member${snap.size === 1 ? " uses" : "s use"} this role. Move them to another role first.` });
      if (!(await confirmBox(`Delete the role "${working[key].label}"? Its permissions are removed.`))) return;
      delete working[key];
      await persistRoles();
    });
  };

  // Count staff per role so the table shows how many people share each role.
  const loadStaffCounts = async () => {
    const snap = await getDocs(staffQuery());
    snap.forEach((d) => { const role = d.data().role; if (role && (session.superAdmin || d.data().superAdmin !== true)) staffCount[role] = (staffCount[role] || 0) + 1; });
  };

  draw();
  loadStaffCounts().then(draw).catch((err) => toast(err.message, "error"));
}

/* ───────── Google Sheets ───────── */

async function viewIntegrations(body) {
  const snap = await getDoc(doc(db, "settings", "integrations"));
  const cfg = snap.exists() ? snap.data() : {};
  // Each connection opens in its own window with its own save.
  const WINDOWS = [
    { key: "sheets", title: "Google Sheets reporting", help: "A reporting copy of your sales, in a Google Sheet." },
    { key: "email", title: "Email sending", help: "Provider, sender address and the keys used to send emails." },
    { key: "coa", title: "Chart of accounts", help: "Adds any missing default ledger accounts." },
  ];
  body.innerHTML = `
    <section class="card">
      <h3>Connections</h3>
      <p class="muted small">Open a connection to change it. Each one has its own window and its own save.</p>
      <div class="list-index">${WINDOWS.map((w) => `
        <button type="button" class="list-row" data-int="${w.key}">
          <span class="list-row-main"><strong>${esc(w.title)}</strong><small class="muted">${esc(w.help)}</small></span>
          ${icon("edit")}
        </button>`).join("")}</div>
    </section>`;

  const openSheets = () => openModal("Google Sheets reporting", `
    <p class="muted small">Sheets is a reporting copy, not the live database. Set up the Apps Script described in the README, then paste its web-app URL here. Sign-in is not needed: the shared secret protects the link.</p>
    <form id="if" class="form-grid">
      <label class="span-2">Apps Script web-app URL<input name="sheetsUrl" type="url" inputmode="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(cfg.sheetsUrl || "")}" /></label>
      <label class="span-2">Shared secret<input name="sheetsSecret" type="password" autocomplete="off" placeholder="${cfg.sheetsSecret ? "Saved. Type a new secret to replace it." : "Paste the secret from the script"}" /></label>
      <div class="form-actions span-2">
        <button type="button" class="btn ghost" id="if-test">${icon("sync")}<span>Test connection</span></button>
        <button class="btn primary" type="submit">${icon("check")}<span>Save</span></button>
      </div>
    </form>`, (host, close) => {
    const form = host.querySelector("#if");
    onSubmit(form, async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      await setDoc(doc(db, "settings", "integrations"), {
        sheetsUrl: String(f.get("sheetsUrl") || "").trim(),
        updatedAt: serverTimestamp(),
      }, { merge: true });
      // The secret is only written when a new one is typed, so saving the form never blanks it.
      if (String(f.get("sheetsSecret") || "")) {
        await setDoc(doc(db, "settings", "integrations"), { sheetsSecret: String(f.get("sheetsSecret")), updatedAt: serverTimestamp() }, { merge: true });
      }
      await audit("integrations.update", { sheets: true });
      toast("Google Sheets saved", "success");
      close();
    });
    onAction(host.querySelector("#if-test"), async () => {
      try {
        await pushToSheets("Connection test", ["Check", "Time"], [["Connected", new Date().toLocaleString([], { hourCycle: "h23" })]]);
        toast("Connected. Check the “Connection test” tab.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  const openEmail = () => openModal("Email sending", `
    <p class="muted small">Sends password reset codes, sign-in codes, new staff logins, admin resets and scheduled reports. Choose one provider and save. Secrets are stored for administrators only and are never shown again. Leave a secret field empty to keep the saved one.</p>
    <form id="ef" class="form-grid">
      <label class="span-2">Provider
        <select name="emailProvider">
          <option value="" ${!cfg.emailProvider ? "selected" : ""}>Automatic (saved key, else server settings)</option>
          <option value="resend" ${cfg.emailProvider === "resend" ? "selected" : ""}>Resend (API)</option>
          <option value="smtp" ${cfg.emailProvider === "smtp" ? "selected" : ""}>SMTP (Gmail or another mail server)</option>
        </select></label>
      <label class="span-2">Sender address (From)<input name="mailFrom" type="email" placeholder="noreply@yourdomain.com" value="${esc(cfg.mailFrom || "")}" /></label>
      <p class="span-2 muted small">Resend: the sender must be on a domain you verified in Resend. Gmail SMTP: use your Gmail address with an app password.</p>
      <fieldset class="span-2 packs-box">
        <legend>Resend</legend>
        <label class="span-2">API key<input name="resendApiKey" type="password" autocomplete="off" placeholder="${cfg.resendApiKey ? "Saved. Type a new key to replace it." : "re_…"}" /></label>
      </fieldset>
      <fieldset class="span-2 packs-box">
        <legend>SMTP</legend>
        <label>Host<input name="smtpHost" placeholder="smtp.gmail.com" value="${esc(cfg.smtpHost || "")}" /></label>
        <label>Port<input name="smtpPort" type="number" inputmode="numeric" placeholder="465" value="${esc(cfg.smtpPort || "")}" /></label>
        <label>Username<input name="smtpUser" autocomplete="off" value="${esc(cfg.smtpUser || "")}" /></label>
        <label>Password<input name="smtpPass" type="password" autocomplete="new-password" placeholder="${cfg.smtpPass ? "Saved. Type a new one to replace it." : ""}" /></label>
      </fieldset>
      <div class="form-actions span-2">
        <button type="button" class="btn ghost" id="ef-test">${icon("mail")}<span>Send test email to me</span></button>
        <button class="btn primary" type="submit">${icon("check")}<span>Save email settings</span></button>
      </div>
    </form>`, (host, close) => {
    const form = host.querySelector("#ef");
    onSubmit(form, async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const patch = {
        emailProvider: String(f.get("emailProvider") || ""),
        mailFrom: String(f.get("mailFrom") || "").trim(),
        smtpHost: String(f.get("smtpHost") || "").trim(),
        smtpPort: Number(f.get("smtpPort")) || 0,
        smtpUser: String(f.get("smtpUser") || "").trim(),
      };
      // Email secrets go to settings/secrets, which no browser can read back. Only typed values are written.
      const resendApiKey = String(f.get("resendApiKey") || "").trim();
      const smtpPass = String(f.get("smtpPass") || "");
      const secrets = {};
      if (resendApiKey) secrets.resendApiKey = resendApiKey;
      if (smtpPass) secrets.smtpPass = smtpPass;
      if (Object.keys(secrets).length) await setDoc(doc(db, "settings", "secrets"), { ...secrets, updatedAt: serverTimestamp() }, { merge: true });
      // Remove any secret that an older version stored in the readable integrations document.
      await setDoc(doc(db, "settings", "integrations"), { ...patch, resendApiKey: deleteField(), smtpPass: deleteField(), updatedAt: serverTimestamp() }, { merge: true });
      await audit("integrations.email", { provider: patch.emailProvider, from: patch.mailFrom });
      toast("Email settings saved", "success");
      close();
    });
    onAction(host.querySelector("#ef-test"), async () => {
      try {
        await post("/api/admin/mail", { action: "test" }, { secure: true });
        toast("Test email sent. Check your inbox and spam folder.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  const openCoa = () => openModal("Chart of accounts", `
    <p class="muted small">Adds any missing default accounts. Existing accounts are not changed.</p>
    <div class="form-actions"><button class="btn primary" id="coa">${icon("accounting")}<span>Add missing default accounts</span></button></div>`, (host, close) => {
    onAction(host.querySelector("#coa"), async () => {
      await ensureChartOfAccounts();
      toast("Chart of accounts is up to date", "success");
      close();
    });
  });

  const OPEN = { sheets: openSheets, email: openEmail, coa: openCoa };
  body.querySelectorAll("[data-int]").forEach((b) => b.addEventListener("click", () => OPEN[b.dataset.int]()));
}

/* ───────── Audit log ───────── */

/* ───────── Permissions: pick a person, see every role's access side by side ───────── */

/* ───────── Staff page: one person's profile, role and screens/areas they can use ───────── */

const ACCESS_ICON = {
  dashboard: "dashboard", pos: "cart", shift: "accounting", prescriptions: "reports", inventory: "inventory", import: "inventory", purchasing: "purchase",
  partners: "partners", accounting: "accounting", reports: "reports", activity: "partners", admin: "admin", whatsapp: "send", phonebook: "partners",
  "admin-staff": "partners", "admin-settings": "admin", "admin-lists": "accounting", "admin-discounts": "accounting", "admin-roles": "shield",
  "admin-branding": "admin", "admin-email": "send", "admin-reports": "reports", "admin-backup": "download", "admin-integrations": "send",
  "admin-audit": "activity", "admin-reset": "shield",
  bills: "receipt", reorder: "refresh", expiryactions: "alert", aging: "reports", vat: "reports", alerts: "alert",
  staffsessions: "users", deliveries: "send", approvals: "check", livetoday: "dashboard", branches: "partners", refill: "send", cyclecount: "sync",
  salesreports: "currency", returns: "refresh",
};
const AREA_ICON = { pos: "cart", inventory: "inventory", purchasing: "purchase", partners: "partners", accounting: "accounting" };
// What each screen lets someone do, shown under its name in the permission matrix.
const PAGE_DESC = {
  dashboard: "Sales, stock and profit overview",
  pos: "Sell, hold bills and take payment. Selling changes stock only, never prices",
  shift: "Open and close the cash shift with a counted cash figure",
  prescriptions: "Record prescriptions, controlled drugs, doctors and clinics",
  whatsapp: "WhatsApp inbox, replies and broadcasts. Add lets the person reply and send. Setup stays with Administration",
  phonebook: "Saved phone numbers of customers and suppliers, with call and WhatsApp buttons",
  inventory: "Products, prices, batches and stock adjustments",
  import: "Bulk product import from a CSV file",
  purchasing: "Supplier bills, stock in and supplier payments",
  partners: "Customer and supplier records",
  accounting: "Vouchers, ledger, statements, expenses, periods, approvals, ageing, tax, bank reconciliation, customer ledger, supplier returns and owner summary. Voucher counter reset needs Reset transactions",
  reports: "Sales, stock and accounting reports, including revenue comparison, daily POS sales and menu engineering",
  returns: "Returns and voids",
  activity: "Everything staff did, from the audit log, with a Sessions view",
  admin: "Opens Administration. Each area below is ticked on its own",
  "admin-staff": "Create, change and lock staff accounts",
  "admin-settings": "Shop details, rules, app version, health and button style",
  "admin-lists": "Payment methods, categories, units and other lists",
  "admin-discounts": "Create, change and remove discounts",
  "admin-roles": "Create and change roles and their screens",
  "admin-branding": "App name, shop name and logo",
  "admin-email": "Email templates and the email test",
  "admin-reports": "Scheduled report emails",
  "admin-backup": "Daily backup email settings",
  "admin-integrations": "Google Sheets and email keys",
  "admin-audit": "Read the activity log",
  "admin-reset": "Delete all transactions for testing",
  bills: "Open and held bills kept by the till until they are closed or voided",
  reorder: "Products at or below their reorder level, to order again",
  expiryactions: "Products near expiry, and the action to take on each (for example write off)",
  aging: "Customer balances by how long they have been owed",
  vat: "VAT summary for a chosen period",
  alerts: "Stock, expiry and other alerts",
  staffsessions: "Who signed in, when, and what they did in each session. Opens the Sessions view of Staff activity",
  deliveries: "WhatsApp delivery messages and their status",
  approvals: "Requests waiting for you, your own requests, and posting approved journal entries",
  livetoday: "Today's sales and activity, updating as they happen",
  branches: "Sales by branch for a chosen period. Branches are set on each staff profile",
  refill: "Reminders for refills that are due",
  cyclecount: "Stock counts that check the shelf against the system",
  salesreports: "Till reports for a chosen period, printed on the thermal rolls",
};
const AREA_DESC = {
  pos: "Sales, customer balances and wallet floats",
  inventory: "Product details, prices and stock",
  purchasing: "Purchase bills, stock in and supplier payments",
  partners: "Customer and supplier records",
  accounting: "Journal vouchers, expenses, accounts and the open period (Close)",
};

// Opens one person's page. Everything about them is changed here and saved together.
// Opens one person's access in a modal: profile, role, and every screen and data area they may use.
async function openStaffAccess(uid, reload) {
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return toast("This staff member no longer exists.", "error");
  const u = { id: uid, ...snap.data() };
  openModal(`Access · ${u.name || "staff"}`, `<div class="sa-modal" id="sa-root"></div>`, (mount, close) => {
    renderStaffAccess(mount.querySelector("#sa-root"), u, { close, reload });
  });
}

function renderStaffAccess(root, u, { close, reload }) {
  const uid = u.id;
  // The super admin role is never offered in the staff role list: only the owner's own record shows it.
  const roleKeys = Object.keys(roles).filter((k) => k === u.role || (k !== SUPER_ROLE && k !== "admin"));
  const isSelf = uid === session.uid;
  const ACT_LABEL = { view: "View", add: "Add", edit: "Edit", delete: "Delete", print: "Print", close: "Close" };
  const AREA_ACTS = ["add", "edit", "delete"];
  const roleActions = (role) => roles[role]?.actions ?? actionsFromLists(roles[role]?.pages || [], roles[role]?.write || []);
  const hasOwn = !!u.access;

  // Working copy: per screen, the list of actions this person may take. Nothing is saved until "Save changes".
  const st = {
    name: u.name || "",
    branch: u.branch || "",
    active: u.active !== false,
    requireOtp: !!u.requireOtp,
    role: u.role || roleKeys[0],
    custom: hasOwn,
    actions: hasOwn
      ? structuredClone(u.access.actions || actionsFromLists(u.access.pages || [], u.access.write || []))
      : roleActions(u.role || roleKeys[0]),
  };
  const isAdminRole = () => st.role === "admin" || st.role === SUPER_ROLE;
  const hasAct = (page, act) => isAdminRole() || (st.actions[page] || []).includes(act);
  const screensOn = () => Object.keys(st.actions).filter((p) => (st.actions[p] || []).includes("view")).length;
  const actionsOn = () => Object.values(st.actions).reduce((n, a) => n + a.length, 0);
  const sameAsRole = (p) => JSON.stringify([...(st.actions[p] || [])].sort()) === JSON.stringify([...(roleActions(st.role)[p] || [])].sort());

  const summaryHtml = () => {
    const screens = isAdminRole() ? VISIBLE_KEYS().length : screensOn();
    return `<div class="sa-stat"><strong>${screens}</strong><small>of ${VISIBLE_KEYS().length} screens</small></div>
            <div class="sa-stat"><strong>${isAdminRole() ? "All" : actionsOn()}</strong><small>actions allowed</small></div>`;
  };

  // Permission matrix: one row per screen. Columns: View, Add, Edit, Delete, Print. Add, Edit and Delete apply only to screens with a data area.
  const matrixHtml = () => {
    // Role = whatever the role gives; Allow and Deny override it for this person only.
    const cell = (p, act) => {
      if (adminDenied(p, act)) return `<td class="c"></td>`;
      if (!actOn(p, act)) return `<td class="c"><span class="mx-dot">—</span></td>`;
      const has = hasAct(p, act);
      const inRole = (roleActions(st.role)[p] || []).includes(act);
      const mode = isAdminRole() || has === inRole ? "role" : has ? "allow" : "deny";
      return `<td class="c mx-me"><select class="mx-state mx-${mode}" data-pact="${p}" data-act="${act}" aria-label="${esc(ACT_LABEL[act] || BUTTON_LABEL[act])} ${esc(PAGE_NAMES[p])} for this person" ${isAdminRole() ? "disabled" : ""}>
        <option value="role" ${mode === "role" ? "selected" : ""}>Role: ${inRole ? "yes" : "no"}</option>
        <option value="allow" ${mode === "allow" ? "selected" : ""}>Allow</option>
        <option value="deny" ${mode === "deny" ? "selected" : ""}>Deny</option>
      </select></td>`;
    };
    const rows = VISIBLE_KEYS().map((p) => {
      const desc = PAGE_DESC[p] || "";
      const status = isAdminRole() ? `<span class="mx-same">Always</span>` : sameAsRole(p) ? `<span class="mx-same">Same as role</span>` : `<span class="mx-add">Changed</span>`;
      return `
        <tr>
          <th scope="row"><span class="mx-name">${icon(ACCESS_ICON[p] || "dashboard")}<span>${esc(PAGE_NAMES[p])}${desc ? `<small class="mx-desc">${esc(desc)}</small>` : ""}</span></span></th>
          ${ACTIONS.map((act) => cell(p, act)).join("")}
          <td class="c">${status}</td>
        </tr>`;
    }).join("");
    const head = `<tr><th>Screen</th>${ACTIONS.map((a) => `<th class="c mx-me">${ACT_LABEL[a]}</th>`).join("")}<th class="c">Compared to role</th></tr>`;
    // Buttons with their own permission, one row each.
    const buttonRows = Object.entries(BUTTONS).flatMap(([p, list]) => list.filter((b) => viewerSees(p) && !adminDenied(p, b.key)).map((b) => {
      const inRole = (roleActions(st.role)[p] || []).includes(b.key);
      const status = isAdminRole() ? `<span class="mx-same">Always</span>` : (hasAct(p, b.key) === inRole ? `<span class="mx-same">Same as role</span>` : `<span class="mx-add">Changed</span>`);
      return `<tr><th scope="row"><span class="mx-name"><span>${esc(PAGE_NAMES[p])}<small class="mx-desc">${esc(b.label)}</small></span></span></th>
        ${cell(p, b.key)}<td class="c">${status}</td></tr>`;
    })).join("");
    const buttonsTable = buttonRows ? `
      <h4 class="mx-subhead">Buttons</h4>
      <div class="table-wrap"><table class="mx-table">
        <thead><tr><th>Button</th><th class="c mx-me">Allowed</th><th class="c">Compared to role</th></tr></thead>
        <tbody>${buttonRows}</tbody>
      </table></div>` : "";
    return `
      <div class="table-wrap"><table class="mx-table">
        <thead>${head}</thead>
        <tbody>${rows}</tbody>
      </table></div>${buttonsTable}`;
  };
  const matrixCard = () => `
    <section class="card">
      <header class="card-head"><h3>Permission matrix</h3><span class="muted small">Tick what this person may do on each screen. Acting on a screen needs View. Changes apply the next time they sign in.</span></header>
      <div id="sa-matrix">${matrixHtml()}</div>
    </section>`;

  const roleCardsHtml = () => `
    <div class="sa-roles">
      ${roleKeys.map((k) => `
        <label class="sa-role ${st.role === k ? "on" : ""}">
          <input type="radio" name="role" value="${esc(k)}" ${st.role === k ? "checked" : ""} />
          <strong>${esc(roleLabel(k))}</strong>
          <small>${k === "admin" || k === SUPER_ROLE ? "Everything, always" : `${(roles[k].pages || []).length} screens`}</small>
        </label>`).join("")}
    </div>`;

  const paint = () => {
    root.innerHTML = `
      <div class="sa-page">
        <div class="sa-top">
          <span class="muted small">Changes apply the next time this person signs in.</span>
        </div>

        <section class="card sa-hero">
          <div class="avatar-ring big"><div class="avatar">${esc((st.name || "?").trim().charAt(0).toUpperCase())}</div></div>
          <div class="sa-hero-text">
            <h2>${esc(st.name || "Unnamed")}</h2>
            <small class="muted">${esc(u.email || "")}</small>
            <div class="sa-chips">
              <span class="role-pill">${esc(roleLabel(st.role))}</span>
              <span class="badge ${st.active ? "ok" : "danger"}">${st.active ? "Active" : "Disabled"}</span>
              ${st.requireOtp ? `<span class="badge warn">Email code at sign-in</span>` : ""}
              ${st.custom && !isAdminRole() ? `<span class="badge">Custom access</span>` : ""}
            </div>
          </div>
          <div class="sa-stats" id="sa-stats">${summaryHtml()}</div>
        </section>

        <div class="sa-grid">
          <section class="card">
            <header class="card-head"><h3>Profile</h3></header>
            <label class="sa-field">Full name<input id="sa-name" value="${esc(st.name)}" maxlength="60" /></label>
            <label class="sa-field">Branch<input id="sa-branch" value="${esc(st.branch)}" maxlength="60" placeholder="Shop name if left empty" /></label>
            <p class="muted small">Sales this person makes are recorded under this branch on the Branches report.</p>
            <label class="sa-switch-row"><input type="checkbox" id="sa-active" ${st.active ? "checked" : ""} ${isSelf ? "disabled" : ""} />
              <span><strong>Account active</strong><small>${isSelf ? "You cannot disable your own account." : "A disabled person cannot sign in."}</small></span></label>
            <label class="sa-switch-row"><input type="checkbox" id="sa-otp" ${st.requireOtp ? "checked" : ""} />
              <span><strong>Email code at every sign-in</strong><small>They enter a 6-digit code sent to their email each time they sign in.</small></span></label>
          </section>

          <section class="card">
            <header class="card-head"><h3>Role</h3></header>
            <p class="muted small">A role is a starting point. Change the matrix below to give this person more or less.</p>
            <div id="sa-roles">${roleCardsHtml()}</div>
            <label class="sa-switch-row"><input type="checkbox" id="sa-standard" ${st.custom ? "" : "checked"} ${isAdminRole() ? "disabled" : ""} />
              <span><strong>Use the role's standard access</strong><small>Untick to choose what this person may do.</small></span></label>
            ${isSelf || isAdminRole() ? "" : `<div class="sa-remove-box">
              <button type="button" class="btn ghost sa-remove" id="sa-remove-all">${icon("x")}<span>Remove all access and turn off account</span></button>
              <small class="muted">Clears every screen and action and turns the account off. Save changes to apply. To restore access later, tick screens again and turn the account back on.</small>
            </div>`}
          </section>
        </div>

        ${matrixCard()}

        ${isAdminRole() ? `<p class="muted small center">${esc(roleLabel("admin"))} always has every screen and action. Change their role to limit them.</p>` : ""}

        <div class="form-actions sa-actions">
          <button class="btn ghost" data-back>Cancel</button>
          <button class="btn primary" id="sa-save">${icon("check")}<span>Save changes</span></button>
        </div>
      </div>`;
    bind();
  };

  const refreshTiles = () => {
    root.querySelector("#sa-stats").innerHTML = summaryHtml();
    root.querySelector("#sa-matrix").innerHTML = matrixHtml();
    root.querySelector("#sa-roles").innerHTML = roleCardsHtml();
    bind();
  };

  function bind() {
    root.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => close()));
    root.querySelector("#sa-name").addEventListener("input", (e) => { st.name = e.target.value; });
    root.querySelector("#sa-branch").addEventListener("input", (e) => { st.branch = e.target.value; });
    root.querySelector("#sa-active").addEventListener("change", (e) => { st.active = e.target.checked; });
    root.querySelector("#sa-otp").addEventListener("change", (e) => { st.requireOtp = e.target.checked; });
    root.querySelector("#sa-remove-all")?.addEventListener("click", () => {
      st.custom = true;
      st.actions = {};
      st.active = false;
      root.querySelector("#sa-active").checked = false;
      refreshTiles();
      toast("All access removed and the account is off. Save changes to apply.", "info");
    });
    root.querySelector("#sa-standard").addEventListener("change", (e) => {
      st.custom = !e.target.checked;
      if (!st.custom) st.actions = roleActions(st.role);
      refreshTiles();
    });
    root.querySelectorAll("[name=role]").forEach((r) => r.addEventListener("change", () => {
      st.role = r.value;
      if (!st.custom) st.actions = roleActions(st.role);
      refreshTiles();
    }));
    // One choice on one screen and one action. Allow or Deny needs View: denying View removes everything on that screen.
    root.querySelectorAll("[data-pact]").forEach((c) => c.addEventListener("change", (e) => {
      st.custom = true;
      const p = e.target.dataset.pact;
      const act = e.target.dataset.act;
      const mode = e.target.value;
      const roleHas = (roleActions(st.role)[p] || []).includes(act);
      const want = mode === "role" ? roleHas : mode === "allow";
      const cur = new Set(st.actions[p] || []);
      if (want) {
        cur.add(act);
        if (act !== "view") cur.add("view");
      } else if (act === "view") {
        cur.clear();
      } else {
        cur.delete(act);
      }
      // Keep button permissions and any the super admin has refused, which this list does not show.
      const list = [...cur].filter((x) => x === act || !adminDenied(p, x) || (st.actions[p] || []).includes(x));
      for (const x of st.actions[p] || []) if (adminDenied(p, x) && !list.includes(x)) list.push(x);
      if (list.length) st.actions[p] = list; else delete st.actions[p];
      refreshTiles();
    }));
    onAction(root.querySelector("#sa-save"), async () => {
      const name = st.name.trim();
      if (!name) throw new Error("Give them a name.");
      if (isSelf && st.role !== "admin" && st.role !== SUPER_ROLE) throw new Error("You cannot remove your own admin access.");
      if (isSelf && !st.active) throw new Error("You cannot disable your own account.");
      if (!isAdminRole() && st.custom && st.active && screensOn() === 0) throw new Error("Give them at least one screen, or turn the account off.");
      // The screen list and the area list are derived from the actions, so older checks keep working.
      // Any Administration area needs the Administration screen itself to open.
      if (Object.keys(st.actions).some((p) => p.startsWith("admin-") && (st.actions[p] || []).includes("view")) && !(st.actions.admin || []).includes("view")) st.actions.admin = ["view", ...(st.actions.admin || [])];
      const pages = Object.keys(st.actions).filter((p) => (st.actions[p] || []).includes("view"));
      const write = [...new Set(Object.keys(AREA_OF_PAGE)
        .filter((p) => (st.actions[p] || []).some((a) => AREA_ACTS.includes(a)))
        .map((p) => AREA_OF_PAGE[p]))];
      const roleLists = roleActions(st.role);
      const allPages = new Set([...Object.keys(st.actions), ...Object.keys(roleLists)]);
      const differs = [...allPages].some((p) => JSON.stringify([...(st.actions[p] || [])].sort()) !== JSON.stringify([...(roleLists[p] || [])].sort()));
      const access = st.custom && differs && !isAdminRole() ? { pages, write, actions: structuredClone(st.actions) } : null;
      await updateDoc(doc(db, "users", uid), {
        name, branch: st.branch.trim(), active: st.active, requireOtp: st.requireOtp, role: st.role, access, updatedAt: serverTimestamp(),
      });
      await audit("user.access", { id: uid, role: st.role, custom: !!access, requireOtp: st.requireOtp });
      toast("Saved. The change applies the next time they sign in.", "success");
      close();
      reload();
    });
  }

  paint();
}

/* ───────── Scheduled reports: send chosen reports by email at a set time each day ───────── */

const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const localTime = (tz) => {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
    const g = (t) => parts.find((p) => p.type === t).value;
    return { date: `${g("year")}-${g("month")}-${g("day")}`, minutes: Number(g("hour")) * 60 + Number(g("minute")) };
  } catch { return null; }
};

async function viewScheduledReports(body) {
  const ref = doc(db, "settings", "reportSchedules");
  const snap = await getDoc(ref);
  let items = (snap.data()?.items || []).map((s) => ({ ...s }));
  const browserTz = shopZone(settings, Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");

  const card = (s, i) => `
    <article class="sched-card" data-i="${i}">
      <header class="sched-head">
        <input class="sched-name" data-k="name" value="${esc(s.name || "")}" maxlength="50" aria-label="Schedule name" />
        <label class="switch"><input type="checkbox" data-k="enabled" ${s.enabled ? "checked" : ""} /><span>On</span></label>
        <button type="button" class="icon-btn sm hover-danger" data-remove aria-label="Remove schedule">${icon("trash")}</button>
      </header>
      <div class="sched-grid">
        <label>Send at<input type="time" data-k="time" value="${esc(s.time || "02:00")}" /></label>
        <label>Shop time zone<input data-k="timezone" value="${esc(s.timezone || browserTz)}" /></label>
        <fieldset class="sched-fmt"><legend>File type</legend>
          <label class="check"><input type="checkbox" data-fmt="pdf" ${(s.formats || ["pdf"]).includes("pdf") ? "checked" : ""} /> PDF</label>
          <label class="check"><input type="checkbox" data-fmt="xlsx" ${(s.formats || []).includes("xlsx") ? "checked" : ""} /> Excel</label>
        </fieldset>
        <fieldset class="span-2 sched-recip"><legend>Send to</legend>
          ${(s.recipients?.length ? s.recipients : [""]).map((r, j) => `
          <div class="recip-row" data-j="${j}">
            <input type="email" data-rec value="${esc(r)}" placeholder="name@shop.com" aria-label="Recipient email" />
            <button type="button" class="icon-btn sm hover-danger" data-rec-remove aria-label="Remove this email">${icon("trash")}</button>
          </div>`).join("")}
          <button type="button" class="btn ghost sm" data-rec-add>${icon("plus")}<span>Add email</span></button>
        </fieldset>
      </div>
      <fieldset class="sched-reports"><legend>Reports to include</legend>
        ${REPORTS.map(([k, l]) => `<label class="check"><input type="checkbox" data-rep="${k}" ${(s.reports || []).includes(k) ? "checked" : ""} /> ${esc(l)}</label>`).join("")}
      </fieldset>
      <footer class="sched-foot">
        <small class="muted">${s.lastRunStatus ? esc(s.lastRunStatus) : "Not sent yet"}</small>
        <button type="button" class="btn ghost sm" data-now>${icon("mail")}<span>Send yesterday now</span></button>
      </footer>
    </article>`;

  const paint = () => {
    body.innerHTML = `
      <section class="card sched-intro">
        <div class="toolbar wrap">
          <div>
            <h3>Scheduled reports by email</h3>
            <p class="muted small">Each schedule emails the reports you tick for <strong>yesterday</strong>, at the time you set, in the shop's time zone. Sent as PDF and/or Excel files.</p>
          </div>
          <div class="grow"></div>
          <button class="btn ghost" id="sc-add">${icon("plus")}<span>Add schedule</span></button>
          <button class="btn primary" id="sc-save">${icon("check")}<span>Save schedules</span></button>
        </div>
      </section>
      ${items.map(card).join("") || `<section class="card"><p class="muted center">No schedules yet. Add one to start sending reports by email.</p></section>`}`;
    bind();
  };

  // Reads everything typed on screen into items before any change.
  const read = () => {
    body.querySelectorAll(".sched-card").forEach((c) => {
      const i = Number(c.dataset.i);
      const s = items[i];
      if (!s) return;
      s.name = c.querySelector('[data-k="name"]').value.trim();
      s.enabled = c.querySelector('[data-k="enabled"]').checked;
      s.time = c.querySelector('[data-k="time"]').value;
      s.timezone = c.querySelector('[data-k="timezone"]').value.trim();
      s.formats = [...c.querySelectorAll("[data-fmt]")].filter((x) => x.checked).map((x) => x.dataset.fmt);
      s.reports = [...c.querySelectorAll("[data-rep]")].filter((x) => x.checked).map((x) => x.dataset.rep);
      s.recipients = [...c.querySelectorAll("[data-rec]")].map((x) => x.value.trim());
    });
  };

  const validate = () => {
    for (const s of items) {
      s.recipients = (s.recipients || []).map((v) => (v || "").trim()).filter(Boolean);
      if (!s.name) throw new Error("Give every schedule a name.");
      if (!/^\d{2}:\d{2}$/.test(s.time || "")) throw new Error(`Set the send time for "${s.name}".`);
      if (!localTime(s.timezone)) throw new Error(`"${s.timezone}" is not a valid time zone, for example Asia/Qatar.`);
      if (!s.recipients.length) throw new Error(`Add at least one email for "${s.name}".`);
      const bad = s.recipients.find((e) => !isEmail(e));
      if (bad) throw new Error(`"${bad}" is not a valid email address.`);
      if (!s.reports.length) throw new Error(`Tick at least one report for "${s.name}".`);
      if (!s.formats.length) throw new Error(`Choose PDF or Excel for "${s.name}".`);
    }
  };

  const save = async () => {
    read();
    validate();
    // A schedule whose time has already passed today starts from tomorrow, so saving does not send a report straight away.
    items.forEach((s) => {
      const now = localTime(s.timezone);
      const at = Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3, 5));
      if (s.enabled && now && now.minutes >= at && s.lastRunDate !== now.date) s.lastRunDate = now.date;
    });
    await setDoc(ref, { items, updatedAt: serverTimestamp() }, { merge: true });
    await audit("reports.schedule", { count: items.length });
  };

  function bind() {
    body.querySelector("#sc-add").addEventListener("click", () => {
      read();
      items.push({ id: `s${Date.now().toString(36)}`, name: "Daily reports", enabled: true, time: "02:00", timezone: browserTz, formats: ["pdf", "xlsx"], reports: ["sales", "daily", "pl", "expenses", "services"], recipients: [] });
      paint();
    });
    onAction(body.querySelector("#sc-save"), async () => {
      try { await save(); toast("Schedules saved", "success"); paint(); } catch (err) { toast(err.message, "error"); }
    });
    body.querySelectorAll("[data-rec-add]").forEach((b) => b.addEventListener("click", () => {
      read();
      const i = Number(b.closest(".sched-card").dataset.i);
      if (!items[i]) return;
      items[i].recipients = [...(items[i].recipients || []), ""];
      paint();
    }));
    body.querySelectorAll("[data-rec-remove]").forEach((b) => b.addEventListener("click", () => {
      read();
      const i = Number(b.closest(".sched-card").dataset.i);
      const j = Number(b.closest(".recip-row").dataset.j);
      if (!items[i]) return;
      items[i].recipients.splice(j, 1);
      paint();
    }));
    body.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", () => {
      read();
      const i = Number(b.closest(".sched-card").dataset.i);
      confirmBox(`Remove "${items[i].name}"? It will not send again.`).then((ok) => { if (ok) { items.splice(i, 1); paint(); } });
    }));
    body.querySelectorAll("[data-now]").forEach((b) => onAction(b, async () => {
      const i = Number(b.closest(".sched-card").dataset.i);
      try {
        // The button spins until the reports are sent, so a press is never silent.
        await withBusy(b, async () => {
          await save();
          const out = await post("/api/admin/mail", { action: "report", scheduleId: items[i].id }, { secure: true });
          toast(`Sent the reports for ${out.reportDate} to ${out.to.join ? out.to.join(", ") : out.to}`, "success");
        });
      } catch (err) {
        toast(err.message, "error");
      }
    }));
  }

  paint();
}

const AUDIT_LABELS = {
  "user.create": "Created a staff account",
  "user.unlock": "Unlocked a staff account",
  "user.update": "Changed a user's role or status",
  "user.access": "Changed a user's access",
  "settings.update": "Changed shop settings",
  "roles.update": "Changed role permissions",
  "integrations.update": "Updated Google Sheets reporting",
  "integrations.email": "Updated email sending",
  "reports.schedule": "Changed scheduled reports",
  "branding.logo": "Changed the shop logo",
  "branding.update": "Changed the app name or colour",
  "emails.update": "Edited an email template",
  "app.rollback": "Rolled back the app version",
  "backup.update": "Changed the daily backup",
  "whatsapp.status": "Turned WhatsApp on or off",
  "whatsapp.connection": "Changed the WhatsApp connection",
  "whatsapp.verifyToken": "Changed the WhatsApp verify token",
  "whatsapp.triggers": "Changed WhatsApp automations",
  "whatsapp.documents": "Changed WhatsApp documents",
  "data.reset": "Cleared shop data",
};
const AUDIT_AREAS = { data: "Data reset", backup: "Backup", whatsapp: "WhatsApp", user: "Users & access", settings: "Shop settings", roles: "Roles & access", integrations: "Integrations", reports: "Reports", branding: "Branding & email", emails: "Branding & email", app: "App version" };
const AUDIT_DETAIL = { role: "Role", active: "Active", requireOtp: "Sign-in code", keys: "Changed", roles: "Roles", count: "Items", provider: "Provider", from: "Sender", template: "Email", changed: "Logo changed", appName: "App name", brandColor: "Brand colour", sheets: "Google Sheets", custom: "Custom access" };
const humanize = (s) => {
  const t = String(s || "").replace(/[._]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return t ? t[0].toUpperCase() + t.slice(1).toLowerCase() : "Change";
};
// Turns one stored detail into readable text. Ids and nested objects are left out.
const detailText = (k, v) => {
  if (k === "id" || v === null || v === undefined || v === "") return "";
  if (typeof v === "object" && !Array.isArray(v)) return "";
  const label = AUDIT_DETAIL[k] || humanize(k);
  if (typeof v === "boolean") return `${label}: ${v ? "Yes" : "No"}`;
  if (Array.isArray(v)) return `${label}: ${v.length ? v.map((x) => humanize(x)).join(", ") : "None"}`;
  return `${label}: ${v}`;
};
const dayKey = (d) => d.toLocaleDateString("en-CA");
const dayName = (d) => {
  if (dayKey(d) === dayKey(new Date())) return "Today";
  if (dayKey(d) === dayKey(new Date(Date.now() - 864e5))) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
};

/* ───────── Daily backup ───────── */

const BK_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function viewBackup(body) {
  const ref = doc(db, "settings", "backupSchedule");
  const s = (await getDoc(ref)).data() || {};
  const browserTz = shopZone(settings, Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const recipRow = (v = "") => `
    <div class="recip-row">
      <input type="email" data-rec value="${esc(v)}" placeholder="name@shop.com" aria-label="Recipient email" />
      <button type="button" class="icon-btn sm hover-danger" data-rec-remove aria-label="Remove this email">${icon("trash")}</button>
    </div>`;
  body.innerHTML = `
    <section class="card">
      <h3>Daily backup</h3>
      <p class="muted small">Once a day, at the time you choose, the app emails a zip file of all shop data (sales, stock, customers, accounts, journal, users and settings) to the addresses below. Passwords and keys are never included. The backup holds customer and staff information, so only send it to trusted addresses.</p>
      <form id="bk-form" class="form-grid">
        <label class="check span-2"><input type="checkbox" name="enabled" ${s.enabled ? "checked" : ""} /> Send a backup every day</label>
        <label>Send at<input type="time" name="time" value="${esc(s.time || "03:00")}" /></label>
        <label>Shop time zone<input name="timezone" value="${esc(s.timezone || browserTz)}" /></label>
        <fieldset class="span-2 sched-recip"><legend>Send to</legend>
          <div id="bk-recip">${(s.recipients?.length ? s.recipients : [""]).map((r) => recipRow(r)).join("")}</div>
          <button type="button" class="btn ghost sm" id="bk-add">${icon("plus")}<span>Add email</span></button>
        </fieldset>
        <p class="span-2 muted small">Last run: ${esc(s.lastRunStatus || "Not run yet")}</p>
        <div class="form-actions span-2">
          <button type="button" class="btn ghost" id="bk-now">${icon("mail")}<span>Send backup now</span></button>
          <button class="btn primary" type="submit">${icon("check")}<span>Save backup settings</span></button>
        </div>
        <p class="span-2 muted small">"Send backup now" uses the saved settings, so save first.</p>
      </form>
    </section>`;

  const list = body.querySelector("#bk-recip");
  body.querySelector("#bk-add").addEventListener("click", () => list.insertAdjacentHTML("beforeend", recipRow()));
  list.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-rec-remove]");
    if (!btn) return;
    btn.closest(".recip-row").remove();
    if (!list.querySelector(".recip-row")) list.insertAdjacentHTML("beforeend", recipRow());
  });

  const form = body.querySelector("#bk-form");
  const emails = () => [...body.querySelectorAll("[data-rec]")].map((i) => i.value.trim().toLowerCase()).filter(Boolean);
  onSubmit(form, async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const addresses = [...new Set(emails())];
    const bad = addresses.filter((v) => !BK_EMAIL_RE.test(v));
    if (bad.length) { toast(`Check these addresses: ${bad.join(", ")}`, "error"); return; }
    await setDoc(ref, {
      enabled: f.get("enabled") === "on",
      time: String(f.get("time") || "03:00"),
      timezone: String(f.get("timezone") || "").trim() || browserTz,
      recipients: addresses,
      updatedAt: serverTimestamp(),
    }, { merge: true });
    await audit("backup.update", { enabled: f.get("enabled") === "on", recipients: addresses.length });
    toast("Backup settings saved", "success");
  });

  const now = body.querySelector("#bk-now");
  onAction(now, () => withBusy(now, async () => {
    const r = await post("/api/admin/mail", { action: "backup" }, { secure: true });
    toast(`Backup sent to ${r.to.join(", ")} (${r.sizeMb} MB)`, "success");
  }));
}

async function viewAudit(body) {
  const [snap, people] = await Promise.all([
    getDocs(query(collection(db, "audit"), orderBy("at", "desc"), limit(500))),
    getDocs(staffQuery()).catch(() => null),
  ]);
  // Older entries stored the signed-in user's ID, so names are looked up from the staff list.
  const nameOf = new Map((people?.docs || []).filter((d) => session.superAdmin || d.data().superAdmin !== true).map((d) => [d.id, d.data().name || d.data().email || ""]));
  // The super admin's ordinary actions show under the administrator's role name to everyone else.
  const superUids = new Set((people?.docs || []).filter((d) => d.data().superAdmin === true).map((d) => d.id));
  const looksLikeId = (s) => /^[A-Za-z0-9]{20,}$/.test(String(s || ""));
  const SESSION_LABELS = { "session.login": "Signed in", "session.resume": "Session resumed", "session.logout": "Signed out", "page.open": "Opened screen" };
  const entries = snap.docs.filter((d) => session.superAdmin || !isSuperAction(d.data())).map((d) => {
    const a = d.data();
    const when = a.at?.toDate ? a.at.toDate() : a.at ? new Date(a.at) : new Date();
    const action = String(a.action || "");
    const raw = a.details || {};
    const pageName = action === "page.open" && raw.page ? String(raw.page) : "";
    const device = (action === "session.login" || action === "session.resume") && raw.browser
      ? `${shortBrowser(raw.browser)} on ${raw.platform || "unknown device"}` : "";
    return {
      when,
      sid: String(a.sid || ""),
      action,
      raw,
      device,
      area: action.startsWith("session.") ? "Sessions" : action.startsWith("page.") ? "Screens" : (AUDIT_AREAS[action.split(".")[0]] || "Other"),
      label: pageName ? `Opened ${pageName}` : SESSION_LABELS[action] || AUDIT_LABELS[action] || humanize(action),
      who: !session.superAdmin && superUids.has(a.byUid) ? roleLabel("admin") : nameOf.get(a.byUid) || nameOf.get(a.by) || (a.by && !looksLikeId(a.by) ? a.by : "Unknown user"),
      details: device ? [device] : action.startsWith("session.") || action.startsWith("page.")
        ? [] : Object.entries(raw).map(([k, v]) => detailText(k, v)).filter(Boolean),
    };
  });
  const areas = [...new Set(entries.map((e) => e.area))].sort();
  const time = (d) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const stamp = (d) => `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${time(d)}`;
  const row = (e) => `
    <div class="al-row" data-area="${esc(e.area)}" data-text="${esc(`${e.label} ${e.who} ${e.details.join(" ")} ${e.area}`.toLowerCase())}">
      <div class="al-main">
        <strong>${esc(e.label)}</strong>
        <span class="muted small">${esc(e.who)} · ${esc(time(e.when))}</span>
        ${e.details.length ? `<span class="al-details">${e.details.map((t) => esc(t)).join(" · ")}</span>` : ""}
      </div>
      <span class="badge">${esc(e.area)}</span>
    </div>`;
  const dayHtml = () => {
    const groups = [];
    for (const e of entries) {
      const key = dayKey(e.when);
      let g = groups.find((x) => x.key === key);
      if (!g) groups.push((g = { key, name: dayName(e.when), rows: [] }));
      g.rows.push(e);
    }
    return groups.map((g) => `
      <div class="al-group">
        <h4 class="al-day">${esc(g.name)}</h4>
        ${g.rows.map(row).join("")}
      </div>`).join("");
  };
  const sessionHtml = () => {
    const bySid = new Map();
    for (const e of entries) {
      if (!bySid.has(e.sid)) bySid.set(e.sid, []);
      bySid.get(e.sid).push(e);
    }
    const sessions = [...bySid.entries()].map(([sid, list]) => {
      const chrono = [...list].sort((a, b) => a.when - b.when);
      return { sid, chrono, last: chrono[chrono.length - 1].when };
    }).sort((a, b) => b.last - a.last);
    return sessions.map((s, i) => {
      const login = s.chrono.find((e) => e.action === "session.login" || e.action === "session.resume");
      const logout = s.chrono.find((e) => e.action === "session.logout");
      const first = s.chrono[0];
      if (!s.sid) {
        return `<details class="al-group al-session"${i === 0 ? " open" : ""}><summary><strong>Earlier activity</strong> <span class="muted small">(before sessions were recorded, ${s.chrono.length} entries)</span></summary>${s.chrono.map(row).join("")}</details>`;
      }
      const start = (login || first).when;
      const span = logout ? `${stamp(start)} – ${stamp(logout.when)}` : `${stamp(start)} – ${stamp(s.last)} (no sign-out recorded)`;
      const mins = logout?.raw?.minutes != null ? ` · ${logout.raw.minutes} min` : "";
      const device = login?.device ? ` · ${login.device}` : "";
      return `<details class="al-group al-session"${i === 0 ? " open" : ""}>
        <summary><strong>${esc((login || first).who)}</strong> · ${esc(span)}${esc(mins)}${esc(device)} <span class="muted small">(${s.chrono.length} entries)</span></summary>
        ${s.chrono.map(row).join("")}
      </details>`;
    }).join("");
  };

  body.innerHTML = `
    <section class="card">
      <h3>Activity log</h3>
      <p class="muted small">Every sign-in and sign-out, every screen opened, and every change made, newest first. Showing the latest ${entries.length} entries.</p>
      <div class="tabs" role="tablist">
        <button class="tab active" type="button" data-mode="day"><span>By day</span></button>
        <button class="tab" type="button" data-mode="session"><span>By session</span></button>
      </div>
      <div class="al-tools">
        <input type="search" id="al-q" placeholder="Search by person, change or detail" aria-label="Search activity" />
        <select id="al-area" aria-label="Filter by area"><option value="">All areas</option>${areas.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join("")}</select>
      </div>
      <div id="al-list"></div>
      <p class="muted small center" id="al-empty" hidden>No activity matches your search.</p>
    </section>`;

  let mode = "day";
  const q = body.querySelector("#al-q"), area = body.querySelector("#al-area");
  const apply = () => {
    const term = q.value.trim().toLowerCase(), pick = area.value;
    let shown = 0;
    body.querySelectorAll(".al-group").forEach((g) => {
      let n = 0;
      g.querySelectorAll(".al-row").forEach((r) => {
        const ok = (!pick || r.dataset.area === pick) && (!term || r.dataset.text.includes(term));
        r.hidden = !ok;
        if (ok) n++;
      });
      g.hidden = n === 0;
      shown += n;
    });
    body.querySelector("#al-empty").hidden = shown > 0 || !entries.length;
  };
  const render = () => {
    body.querySelector("#al-list").innerHTML = (mode === "day" ? dayHtml() : sessionHtml()) || `<p class="muted center">No activity yet</p>`;
    apply();
  };
  q.addEventListener("input", apply);
  area.addEventListener("change", apply);
  body.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => {
    body.querySelectorAll("[data-mode]").forEach((x) => x.classList.toggle("active", x === b));
    mode = b.dataset.mode;
    render();
  }));
  render();
}

const shortBrowser = (ua = "") => (/Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser");

/* ───────── Branding & email ───────── */

const LOGO_MAX_CHARS = 350_000;

const LOGO_TYPES = /\.(png|jpe?g|webp|heic|heif|gif|bmp)$/i;

// Decodes the picked file (including iPhone HEIC and large camera photos), scales it down and returns a PNG data URL.
/** A 180 px PNG of the logo on white, for the phone's home screen and tab icon. Empty when there is no logo. */
async function touchIconFrom(logoDataUrl, size = 180) {
  if (!logoDataUrl) return "";
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("The phone icon could not be made from this logo."));
    i.src = logoDataUrl;
  });
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  const k = Math.min((size * 5 / 6) / img.width, (size * 5 / 6) / img.height);
  const w = img.width * k, h = img.height * k;
  ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
  return c.toDataURL("image/png");
}

async function readLogo(file) {
  const looksLikeImage = file.type?.startsWith("image/") || LOGO_TYPES.test(file.name || "");
  if (!looksLikeImage) throw new Error("Choose an image file (PNG, JPG, WebP or HEIC).");

  let source;
  try {
    // createImageBitmap handles EXIF rotation and large photos without loading the full image into the page.
    source = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    source = await loadImageElement(file);
  }
  const w = source.width || source.naturalWidth;
  const h = source.height || source.naturalHeight;
  if (!w || !h) throw new Error("This image could not be read. Try a PNG or JPG screenshot.");

  const scale = Math.min(1, 480 / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
  source.close?.();
  // PNG keeps transparency. Photos can be too big as PNG, so fall back to WebP, which is smaller and still transparent.
  let url = c.toDataURL("image/png");
  for (const q of [0.9, 0.7, 0.5]) {
    if (url.length <= LOGO_MAX_CHARS) break;
    url = c.toDataURL("image/webp", q);
  }
  if (url.length > LOGO_MAX_CHARS) throw new Error("That logo is still too large. Use a smaller image.");
  return url;
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const src = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(src); resolve(img); };
    img.onerror = () => {
      URL.revokeObjectURL(src);
      reject(new Error("This image format is not supported on this device. Choose a PNG or JPG, or take a screenshot of the logo."));
    };
    img.src = src;
  });
}

async function viewBranding(body) {
  const [bSnap, eSnap] = await Promise.all([getDoc(doc(db, "branding", "public")), getDoc(doc(db, "settings", "emails"))]);
  const brand = bSnap.exists() ? bSnap.data() : {};
  const stored = eSnap.exists() ? eSnap.data() : {};
  const tpl = (k) => ({ ...DEFAULT_TEMPLATES[k], ...(stored[k] || {}) });
  // Every text field a template uses (not its name or description) is editable here and saved.
  const tplFields = (k) => Object.keys(DEFAULT_TEMPLATES[k]).filter((x) => x !== "label" && x !== "help");
  const EMAIL_FIELD_LABELS = {
    subject: "Subject", eyebrow: "Small heading above the title", heading: "Title", greeting: "Greeting",
    intro: "Opening text", codeLabel: "Label above the code", body: "Message", expiryNote: "Expiry note",
    securityNote: "Security note", button: "Button text (leave empty for no button)",
  };
  const MULTI_LINE = ["body", "intro", "expiryNote", "securityNote"];

  body.innerHTML = `
    <form id="bf" class="settings-form">
      <section class="card">
        <h3>Loading screen</h3>
        <p class="muted small">Shown when the app opens and each time someone switches to another screen. Applies to everyone, including the sign-in page.</p>
        <div class="form-grid">
          <label class="span-2">Animation
            <div class="ls-pick">
              <select name="loadingStyle">${Object.entries(LOADING_STYLES).map(([k, v]) => `<option value="${k}" ${(brand.loadingStyle || "orbit") === k ? "selected" : ""}>${esc(v.name)}: ${esc(v.desc)}</option>`).join("")}</select>
              <button type="button" class="btn ghost sm" id="ls-preview">${icon("eye")}<span>Preview</span></button>
            </div>
          </label>
          <label>Message<input name="loadingMessage" maxlength="60" placeholder="Loading…" value="${esc(brand.loadingMessage || "")}" /></label>
        </div>
      </section>
      <section class="card">
        <h3>Brand colour</h3>
        <p class="muted small">Used for the header, code box and buttons in every email. The logo and shop name are set in Settings → Shop profile.</p>
        <div class="form-grid">
          <label>Brand colour<input type="color" name="brandColor" value="${esc(brand.brandColor || DEFAULT_BRAND_COLOR)}" /></label>
        </div>
      </section>
      <section class="card">
        <h3>Emails</h3>
        <p class="muted small">Open an email to change its wording. Each email has its own window, with its own save.</p>
        <div class="list-index">${Object.keys(DEFAULT_TEMPLATES).map((k) => `
          <button type="button" class="list-row" data-tpl="${k}">
            <span class="list-row-main"><strong>${esc(DEFAULT_TEMPLATES[k].label)}</strong><small class="muted">${esc(DEFAULT_TEMPLATES[k].help)}</small></span>
            ${icon("edit")}
          </button>`).join("")}</div>
      </section>
      <div class="sticky-actions">
        <button class="btn primary" type="submit">${icon("check")}<span>Save branding</span></button>
      </div>
    </form>`;

  body.querySelector("#ls-preview").addEventListener("click", () => {
    const msg = body.querySelector('[name="loadingMessage"]').value.trim() || "Loading…";
    const style = body.querySelector('[name="loadingStyle"]').value || "orbit";
    const loader = showRouteLoader(msg, style);
    setTimeout(() => hideRouteLoader(loader, 0), 2600);
  });

  const form = body.querySelector("#bf");
  form.noValidate = true;

  // One email at a time: its fields, Restore default text, and Save for that email only.
  const openTemplate = (k) => {
    const t = tpl(k);
    openModal(DEFAULT_TEMPLATES[k].label, `
      <form id="tf" class="settings-form">
        <p class="muted small">${esc(DEFAULT_TEMPLATES[k].help)} Placeholders: ${EMAIL_PLACEHOLDERS.map((p) => `<code>{{${p}}}</code>`).join(" ")}</p>
        <div class="form-grid">
          ${tplFields(k).map((fld) => {
            const val = esc(t[fld] ?? "");
            const label = EMAIL_FIELD_LABELS[fld] || fld;
            if (fld === "button") return `<label class="span-2">${esc(label)}<input name="${fld}" value="${val}" /></label>`;
            if (MULTI_LINE.includes(fld)) return `<label class="span-2">${esc(label)}<textarea name="${fld}" rows="${fld === "body" ? 7 : 3}">${val}</textarea></label>`;
            return `<label class="span-2">${esc(label)}<input name="${fld}" value="${val}" /></label>`;
          }).join("")}
        </div>
        <div class="form-actions"><button type="button" class="btn ghost" data-default>Restore default text</button><button class="btn primary" type="submit">${icon("check")}<span>Save this email</span></button></div>
      </form>`, (host, close) => {
      const tf = host.querySelector("#tf");
      tf.noValidate = true;
      tf.querySelector("[data-default]").addEventListener("click", () => {
        for (const fld of tplFields(k)) {
          const el = tf.querySelector(`[name="${fld}"]`);
          if (el) el.value = DEFAULT_TEMPLATES[k][fld] ?? "";
        }
        toast("Default text restored. Press Save this email to keep it.", "info");
      });
      onSubmit(tf, async (e) => {
        e.preventDefault();
        const fd = new FormData(tf);
        const vals = {};
        for (const fld of tplFields(k)) {
          const val = String(fd.get(fld) || "").trim();
          vals[fld] = fld === "button" ? val : (val || DEFAULT_TEMPLATES[k][fld]);
        }
        await setDoc(doc(db, "settings", "emails"), { [k]: vals, updatedAt: serverTimestamp() }, { merge: true });
        stored[k] = vals;
        await audit("emails.update", { template: k });
        toast(`${DEFAULT_TEMPLATES[k].label} saved`, "success");
        close();
      });
    });
  };
  body.querySelectorAll("[data-tpl]").forEach((b) => b.addEventListener("click", () => openTemplate(b.dataset.tpl)));

  onSubmit(form, async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const appName = shopLabel(settings);
    const brandColor = /^#[0-9a-f]{6}$/i.test(String(f.get("brandColor") || "")) ? String(f.get("brandColor")) : DEFAULT_BRAND_COLOR;
    try {
      await setDoc(doc(db, "branding", "public"), {
        appName, shopName: settings.shopName, shopNameBn: String(settings.shopNameBn || "").trim(), brandColor, updatedAt: serverTimestamp(),
        loadingMessage: String(f.get("loadingMessage") || "").trim().slice(0, 60),
        loadingStyle: LOADING_STYLES[f.get("loadingStyle")] ? String(f.get("loadingStyle")) : "orbit",
      }, { merge: true });
      await audit("branding.update", { appName, brandColor });
      toast("Branding saved", "success");
      await viewBranding(body); // show exactly what was saved
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

/* ───────── App health: one button runs every check and says what needs attention ───────── */

async function viewHealth(body) {
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("shield")} App health</h3>
        <button class="btn primary" id="hc-run" type="button">${icon("check")}<span>Run check</span></button></header>
      <p class="muted small">Checks the database, sign-in setup, stock, expiry, the books, the shift and the app version. Nothing is changed. The books check reads every voucher, so it can take a moment.</p>
      <div id="hc-out"></div>
    </section>`;
  const out = body.querySelector("#hc-out");
  const run = async () => {
    out.innerHTML = `<div class="skeleton"></div>`;
    const results = [];
    const today = new Date().toLocaleDateString("en-CA");
    const in30 = new Date(Date.now() + 30 * 864e5).toLocaleDateString("en-CA");
    const check = async (name, fn) => {
      try { results.push({ name, ...(await fn()) }); }
      catch (err) { results.push({ name, status: "fail", detail: err.message || "Could not run this check" }); }
    };

    await check("Database connection", async () => {
      const t = performance.now();
      await getDoc(doc(db, "settings", "general"));
      const ms = Math.round(performance.now() - t);
      return ms < 2000 ? { status: "ok", detail: `Responded in ${ms} ms` } : { status: "warn", detail: `Slow: ${ms} ms` };
    });
    await check("Sign-in roles", async () => {
      const snap = await getDoc(doc(db, "settings", "roles"));
      if (!snap.exists()) return { status: "warn", detail: "Roles are not saved yet. Built-in defaults are in use." };
      const adminPages = snap.data().admin?.pages || [];
      return adminPages.includes("admin")
        ? { status: "ok", detail: `${Object.keys(snap.data()).length} roles saved` }
        : { status: "fail", detail: "The admin role has lost Administration" };
    });
    await check(`${roleLabel("admin")} accounts`, async () => {
      const snap = await getDocs(staffQuery(where("role", "==", "admin"), where("active", "==", true)));
      const count = hideSuperFrom(snap.docs, (d) => d.data()).length;
      if (count === 0) return { status: "fail", detail: "No active administrator" };
      return count === 1
        ? { status: "warn", detail: "One active administrator. Add a second one as a backup." }
        : { status: "ok", detail: `${count} active administrators` };
    });
    await check("Shop settings", async () => {
      const snap = await getDoc(doc(db, "settings", "general"));
      return snap.exists() ? { status: "ok", detail: "Saved" } : { status: "warn", detail: "Shop settings have never been saved" };
    });
    await check("Google Sheets link", async () => {
      const snap = await getDoc(doc(db, "settings", "integrations"));
      return snap.exists()
        ? { status: "ok", detail: "Saved. The secret itself is never shown here." }
        : { status: "warn", detail: "Not set up" };
    });
    await check("App version", async () => {
      const res = await fetch(`/js/version.js?check=${Date.now()}`, { cache: "no-store" });
      const m = (await res.text()).match(/\d+\.\d+\.\d+/);
      if (!m) return { status: "warn", detail: "Could not read the live version" };
      return m[0] === VERSION
        ? { status: "ok", detail: `Version ${VERSION} is live` }
        : { status: "warn", detail: `This screen runs ${VERSION}; the server has ${m[0]}. Reload to update.` };
    });
    await check("Stock", async () => {
      const snap = await getDocs(collection(db, "products"));
      const active = snap.docs.map((d) => d.data()).filter((p) => p.active !== false && !p.stub);
      const stock = (p) => Number(p.stock) || 0;
      const out = active.filter((p) => stock(p) <= 0).length;
      const low = active.filter((p) => stock(p) > 0 && stock(p) <= (Number(p.reorderLevel) || 0)).length;
      return { status: out || low ? "warn" : "ok", detail: `${active.length} products · ${out} out of stock · ${low} low` };
    });
    await check("Expiry", async () => {
      const snap = await getDocs(collection(db, "batches"));
      const live = snap.docs.map((d) => d.data()).filter((b) => (Number(b.remaining) || 0) > 0);
      const expired = live.filter((b) => b.expiry < today).length;
      const soon = live.filter((b) => b.expiry >= today && b.expiry <= in30).length;
      return { status: expired ? "fail" : soon ? "warn" : "ok", detail: `${expired} expired batch${expired === 1 ? "" : "es"} · ${soon} expiring within 30 days` };
    });
    await check("Books balance", async () => {
      const snap = await getDocs(collection(db, "journal"));
      let debit = 0, credit = 0;
      snap.docs.forEach((x) => (x.data().lines || []).forEach((l) => { debit += Number(l.debit) || 0; credit += Number(l.credit) || 0; }));
      const diff = Math.round((debit - credit) * 100) / 100;
      return Math.abs(diff) < 0.01
        ? { status: "ok", detail: `${snap.size} vouchers · debits equal credits` }
        : { status: "fail", detail: `Debits and credits differ by ${money(Math.abs(diff))}` };
    });
    await check("Cash shift", async () => {
      const snap = await getDocs(query(collection(db, "shifts"), orderBy("openedAt", "desc"), limit(1)));
      const last = snap.docs[0]?.data();
      if (!last) return { status: "warn", detail: "No cash shift has been opened yet" };
      return last.status === "open"
        ? { status: "ok", detail: `Open, opened by ${last.openedBy || "staff"}` }
        : { status: "ok", detail: "No shift is open right now" };
    });

    const count = (st) => results.filter((r) => r.status === st).length;
    out.innerHTML = `
      <div class="hc-summary">
        <span class="badge ok">${count("ok")} ok</span>
        <span class="badge warn">${count("warn")} to check</span>
        <span class="badge danger">${count("fail")} failing</span>
        <span class="muted small">Checked ${esc(new Date().toLocaleTimeString([], { hourCycle: "h23" }))}</span>
      </div>
      <ul class="hc-list">
        ${results.map((r) => `<li class="hc-row ${esc(r.status)}"><span class="hc-dot" aria-hidden="true"></span><strong>${esc(r.name)}</strong><span class="muted small">${esc(r.detail)}</span></li>`).join("")}
      </ul>`;
  };
  onAction(body.querySelector("#hc-run"), run);
}

/* ───────── Email test (temporary): sends three dummy-code formats to you, to see how Gmail shows them ───────── */

async function viewEmailTest(body) {
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("send")} Email test</h3>
        <button class="btn primary" id="et-run" type="button">${icon("send")}<span>Send 3 test emails</span></button></header>
      <p class="muted small">Sends three emails with a dummy code (123456) to your own address: A plain text, B minimal HTML, C the current branded template. Check how Gmail shows each one, then tell us which shows the Copy code button.</p>
      <div id="et-out"></div>
    </section>`;
  const out = body.querySelector("#et-out");
  onAction(body.querySelector("#et-run"), async (e) => {
    const btn = e.currentTarget;
    setBusy(btn, true);
    out.innerHTML = `<div class="skeleton"></div>`;
    try {
      const { sentTo, results } = await post("/api/admin/mail", { action: "diagnostic" }, { secure: true });
      out.innerHTML = `
        <p class="muted small">Sent to ${esc(sentTo)}</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Format</th><th>Code in text</th><th>Code in HTML</th><th>Resend status</th><th>Resend email ID</th></tr></thead>
          <tbody>${results.map((r) => `<tr>
            <td data-label="Format"><strong>${esc(r.format)}</strong> ${esc(r.label)}</td>
            <td data-label="Code in text">${r.textHasCode ? "Yes" : "No"}</td>
            <td data-label="Code in HTML">${r.htmlHasCode === null ? "n/a" : r.htmlHasCode ? "Yes" : "No"}</td>
            <td data-label="Resend status">${esc(String(r.status))}${r.error ? ` · ${esc(r.error)}` : ""}</td>
            <td data-label="Resend email ID">${esc(r.resendId || "-")}</td>
          </tr>`).join("")}</tbody>
        </table></div>`;
    } catch (err) {
      out.innerHTML = `<p class="warn-text">${esc(err.message || "The test could not run")}</p>`;
    } finally {
      setBusy(btn, false);
    }
  });
}

/* ───────── Reset transactions (test data) ───────── */

// Each group is one tick on the Reset screen. Staff accounts (users) and API keys (settings/secrets) are never deleted.
// "collections" are deleted whole; "bills" are parent collections whose bills sub-collection is deleted first;
// "zero" fields are set to 0 on every document (kept when their collection is deleted anyway).
const WIPE_GROUPS = [
  { key: "sales", label: "Sales, returns, voids, cash shifts, open bills and prescriptions", collections: ["sales", "returns", "saleReturns", "voidedBills", "openBills", "shifts", "prescriptions"], counters: ["sale"], default: true },
  { key: "journal", label: "Journal vouchers, customer receipts, bank reconciliations, pending entries, voucher files and approvals", collections: ["journal", "customerReceipts", "bankRecs", "pendingEntries", "voucherFiles", "approvals"], counters: ["jv"], default: true },
  { key: "purchasing", label: "Purchases and expenses (with their bills), purchase orders and supplier returns", bills: ["purchases", "expenses"], collections: ["supplierReturns", "purchaseOrders"], counters: ["purchase", "po"], default: true },
  { key: "stock", label: "Stock batches (product stock is set to zero)", collections: ["batches"], zero: [["products", "stock"]], default: true },
  { key: "balances", label: "Customer and supplier balances (set to zero)", zero: [["customers", "balance"], ["suppliers", "balance"]], default: true },
  { key: "whatsapp", label: "WhatsApp chats and messages", collections: ["whatsappMessages", "whatsappChats"], default: true },
  { key: "log", label: "Activity log (cleared last; this reset is then the only entry)", collections: ["audit"], default: true },
  { key: "products", label: "Products (deletes all products and their batches)", collections: ["batches", "products"], default: false },
  { key: "customers", label: "Customers", collections: ["customers"], default: false },
  { key: "suppliers", label: "Suppliers", collections: ["suppliers"], default: false },
  { key: "setup", label: "Chart of accounts, budgets, entry templates, recurring entries, segments, periods, floats, discounts, doctors and notifications", collections: ["accounts", "budgets", "entryTemplates", "recurringEntries", "segments", "periods", "floats", "discounts", "doctors", "notifications"], default: false },
];

// Sets one numeric field to zero on every document in a collection where it is not already zero.
async function zeroField(name, field, label, counts) {
  const snap = await getDocs(collection(db, name));
  const todo = snap.docs.filter((d) => Number(d.data()[field]) !== 0);
  for (let i = 0; i < todo.length; i += 400) {
    const batch = writeBatch(db);
    todo.slice(i, i + 400).forEach((d) => batch.update(d.ref, { [field]: 0 }));
    await batch.commit();
  }
  if (todo.length) counts[label] = (counts[label] || 0) + todo.length;
}

// Deletes every document in a collection (or sub-collection), 400 at a time, and counts them.
async function deleteAllIn(segments, label, counts) {
  for (;;) {
    const snap = await getDocs(query(collection(db, ...segments), limit(400)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    counts[label] = (counts[label] || 0) + snap.size;
  }
}

// Runs the ticked groups in order. Zeroing is skipped where the collection itself is being deleted.
async function runWipe(keys, out) {
  const has = (k) => keys.includes(k);
  const counts = {};
  const say = (text) => { out.textContent = text; };
  for (const g of WIPE_GROUPS) {
    if (!has(g.key) || g.key === "log") continue;
    for (const parent of g.bills || []) {
      say(`Deleting ${parent} and their bills…`);
      const parents = await getDocs(collection(db, parent));
      for (const p of parents.docs) await deleteAllIn([parent, p.id, "bills"], `${parent} bills`, counts);
      await deleteAllIn([parent], parent, counts);
    }
    for (const name of g.collections || []) {
      say(`Deleting ${name}…`);
      await deleteAllIn([name], name, counts);
    }
    for (const [name, field] of g.zero || []) {
      if (name === "products" && has("products")) continue;
      if ((name === "customers" && has("customers")) || (name === "suppliers" && has("suppliers"))) continue;
      say(`Setting ${name} ${field} to zero…`);
      await zeroField(name, field, `${name} ${field}`, counts);
    }
  }
  // Numbers restart from 1 for the ticked counters.
  const counters = {};
  for (const g of WIPE_GROUPS) if (has(g.key)) for (const c of g.counters || []) counters[c] = 0;
  if (Object.keys(counters).length) {
    say("Restarting the numbers…");
    await setDoc(doc(db, "counters", "main"), counters, { merge: true });
  }
  if (has("log")) {
    say("Clearing the activity log…");
    await deleteAllIn(["audit"], "activity log", counts);
  }
  await audit("data.reset", { groups: keys, counts });
  return counts;
}

async function viewReset(body) {
  const checks = WIPE_GROUPS.map((g) => `
      <label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0">
        <input type="checkbox" name="wipe" value="${g.key}" ${g.default ? "checked" : ""} />
        <span>${esc(g.label)}</span>
      </label>`).join("");
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("shield")}<span>Reset data</span></h3></header>
      <p class="muted small">Tick what to delete. Only the ticked items are removed; everything else stays.</p>
      <p class="muted small"><b>Never deleted:</b> staff accounts and API keys / integration secrets.</p>
      <p class="muted small"><b>This cannot be undone.</b> Use it only for test data.</p>
      <form id="rs-reset" class="form-grid">
        <fieldset class="span-2"><legend>What to delete</legend>${checks}</fieldset>
        <div class="span-2"><button type="button" class="btn ghost" id="rs-none">Untick all</button>
          <button type="button" class="btn ghost" id="rs-std">Standard test set</button></div>
        <label class="span-2">Type RESET to confirm<input name="confirm" autocomplete="off" placeholder="RESET" /></label>
        <div class="form-actions span-2"><button class="btn danger" type="submit" id="rs-go" disabled>Delete selected data</button></div>
      </form>
      <div id="rs-result" class="muted small" aria-live="polite"></div>
    </section>`;
  const form = body.querySelector("#rs-reset");
  const input = form.querySelector('[name="confirm"]');
  const go = form.querySelector("#rs-go");
  const boxes = () => [...form.querySelectorAll('[name="wipe"]')];
  const picked = () => boxes().filter((b) => b.checked).map((b) => b.value);
  const refresh = () => { go.disabled = input.value.trim() !== "RESET" || picked().length === 0; };
  input.addEventListener("input", refresh);
  form.addEventListener("change", refresh);
  body.querySelector("#rs-none").addEventListener("click", () => { boxes().forEach((b) => { b.checked = false; }); refresh(); });
  body.querySelector("#rs-std").addEventListener("click", () => {
    boxes().forEach((b) => { b.checked = !!WIPE_GROUPS.find((g) => g.key === b.value)?.default; });
    refresh();
  });
  onSubmit(form, async () => {
    const keys = picked();
    if (!keys.length) throw new Error("Tick at least one item.");
    if (input.value.trim() !== "RESET") throw new Error("Type RESET to confirm.");
    if (!(await confirmBox("Delete the ticked items now? This cannot be undone.", { title: "Final check", confirmText: "Yes, delete", tone: "error" }))) return;
    const out = body.querySelector("#rs-result");
    const counts = await runWipe(keys, out);
    const lines = Object.entries(counts).map(([k, v]) => `${k}: ${v}`);
    out.textContent = lines.length ? `Deleted ${lines.join(", ")}.` : "Nothing to delete.";
    toast("Data deleted", "success");
  });
}
