// Super admin (the app owner only). Controls what the shop's property admin may open, change and press,
// which modules are switched on, which settings are locked, and the licence.
import { esc, icon, toast, session, settings, license, licenseState, adminAccess, onSubmit, superLog, dmy, confirmBox, BUTTONS, AREA_OF_PAGE, EXTRA_ACTS } from "../core.js";
import { db, doc, setDoc, getDocs, collection, query, orderBy, limit, serverTimestamp } from "../firebase.js";
import { isDay } from "../business-date.js";

// Administration areas (rule keys admin-…). On = property admin may open the area.
const AREAS = [
  ["admin-staff", "Staff & locked accounts", "Add, edit and remove staff, unlock accounts"],
  ["admin-settings", "Shop, rules & approvals", "Shop setup, night run, approval limits, app version, health, buttons"],
  ["admin-email", "Email", "Email test and templates"],
  ["admin-lists", "Lists & payments", "Payment methods and lists"],
  ["admin-discounts", "Discounts", "Discount offers for the sale screen"],
  ["admin-roles", "Role access", "What each role may see and press"],
  ["admin-branding", "Branding & loading screen", "Logo, colours, loading style"],
  ["admin-reports", "Scheduled reports", "Report emails"],
  ["admin-backup", "Daily backup", "Backup emails"],
  ["admin-reset", "Reset transactions", "Clears transaction data (dangerous)"],
  ["admin-integrations", "Integrations & WhatsApp", "Google Sheets, WhatsApp connection"],
  ["admin-audit", "Audit log", "Who changed what"],
];
// Modules the shop can switch off. Off = nothing new can be added, edited or deleted there, and the screen is hidden.
const MODULES = [
  ["accounting", "Accounting", "Journal, ledgers, periods and accounting reports"],
  ["aging", "Aging", "Customer and supplier aging"],
  ["vat", "VAT", "VAT return screen"],
  ["whatsapp", "WhatsApp", "Chats, messages and broadcasts"],
  ["deliveries", "Deliveries", "Delivery orders"],
  ["refill", "Refill reminders", "Customer refill reminders"],
  ["prescriptions", "Prescriptions", "Prescription register"],
  ["branches", "Branches", "Branch comparison"],
  ["cyclecount", "Cycle count", "Stock count sessions"],
  ["expiryactions", "Expiry actions", "Expiring stock actions"],
  ["reorder", "Reorder", "Reorder list"],
  ["livetoday", "Live today", "Live sales view"],
  ["alerts", "Alerts", "Alerts screen"],
  ["phonebook", "Phone book", "Phone book"],
];
// Settings fields the super admin can lock, so property admin cannot change them.
const SETTINGS = [
  ["maxDiscountPct", "Cashier discount limit (%)"],
  ["nightRunEnabled", "Automatic night run on or off"],
  ["nightRunTime", "Night run time"],
  ["operationStart", "Operation start date"],
  ["allowCreditSales", "Sales on account allowed"],
  ["allowPriceChange", "Cashiers may change prices"],
  ["defaultVatRate", "Default VAT rate"],
  ["currency", "Currency"],
  ["invoicePrefix", "Invoice number prefix"],
  ["purchasePrefix", "Purchase number prefix"],
  ["expiryWarnDays", "Expiry warning days"],
  ["defaultReorderLevel", "Default reorder level"],
];
const SCREEN_NAME = {
  nightclose: "Night close", pos: "Sell", returns: "Returns", inventory: "Inventory", purchasing: "Purchasing", partners: "Customers & suppliers",
  cyclecount: "Cycle count", expiryactions: "Expiry actions", reorder: "Reorder", refill: "Refill reminders", whatsapp: "WhatsApp",
  phonebook: "Phone book", accounting: "Accounting", prescriptions: "Prescriptions", shift: "Cash shift", bills: "Bills",
  "admin-staff": "Administration · Staff", "admin-settings": "Administration · Shop & rules", "admin-lists": "Administration · Lists",
  "admin-discounts": "Administration · Discounts", "admin-roles": "Administration · Role access", "admin-branding": "Administration · Branding",
  "admin-email": "Administration · Email", "admin-reports": "Administration · Scheduled reports", "admin-backup": "Administration · Backup",
  "admin-integrations": "Administration · Integrations", "admin-audit": "Administration · Audit", "admin-reset": "Administration · Reset",
};
const ACT_NAME = { add: "Add new", edit: "Edit", delete: "Delete", close: "Close" };

/** Every screen with buttons or data actions, and the actions property admin can be refused (view stays with the screen). */
function catalogue() {
  const pages = new Set([...Object.keys(BUTTONS), ...Object.keys(AREA_OF_PAGE), ...Object.keys(EXTRA_ACTS)]);
  return [...pages].map((page) => {
    const acts = [];
    const seen = new Set();
    const add = (key, label) => { if (!seen.has(key) && key !== "view" && key !== "print") { seen.add(key); acts.push({ key, label }); } };
    if (AREA_OF_PAGE[page]) ["add", "edit", "delete"].forEach((a) => add(a, ACT_NAME[a]));
    (EXTRA_ACTS[page] || []).forEach((a) => add(a, ACT_NAME[a] || a));
    (BUTTONS[page] || []).forEach((b) => add(b.key, b.label));
    return { page, name: SCREEN_NAME[page] || page, acts };
  }).filter((s) => s.acts.length).sort((a, b) => a.name.localeCompare(b.name));
}

const snapshotOf = (a) => ({
  tabs: { ...a.tabs }, denyActions: structuredClone(a.denyActions), lockedSettings: [...a.lockedSettings], modulesOff: [...a.modulesOff],
});

export async function render(el) {
  if (!session.superAdmin) {
    el.innerHTML = `<div class="empty-state card">${icon("alert")}<h3>Access denied</h3><p class="muted">Only the super admin opens this page.</p></div>`;
    return;
  }
  let saved = snapshotOf(adminAccess);
  let draft = structuredClone(saved);
  let view = "overview";
  const cat = catalogue();
  const areasOff = () => AREAS.filter(([k]) => draft.tabs[k] === false).length;
  const refusedCount = () => Object.values(draft.denyActions).reduce((n, list) => n + list.length, 0);
  const isDirty = () => JSON.stringify(draft) !== JSON.stringify(saved);

  el.innerHTML = `
    <div class="sa-wrap">
      <section class="sa-hero">
        <div>
          <p class="sa-kicker">${icon("shield")} Super admin</p>
          <h2>Control the whole app</h2>
          <p class="sa-sub">Decide what property admin can open, press and change, which modules run, and which settings are locked.</p>
        </div>
        <div class="sa-hero-meta"><span>Signed in as</span><strong>${esc(session.name || "Super admin")}</strong></div>
      </section>
      <nav class="sa-nav" role="tablist" id="sa-nav">
        ${[["overview", "Overview", "dashboard"], ["licence", "Licence & client", "shield"], ["modules", "Modules", "dashboard"], ["areas", "Admin areas", "admin"], ["buttons", "Buttons", "check"], ["locks", "Locked settings", "lock"], ["activity", "Activity", "history"]]
          .map(([k, l, i]) => `<button type="button" class="sa-navbtn" role="tab" data-go="${k}">${icon(i)}<span>${l}</span></button>`).join("")}
      </nav>
      <div id="sa-body"></div>
      <div class="sa-bar" id="sa-bar" hidden>
        <span><strong>Unsaved changes</strong> · save to apply on every device at the next start</span>
        <span class="sa-bar-actions">
          <button type="button" class="btn ghost sm" id="sa-discard">Discard</button>
          <button type="button" class="btn primary sm" id="sa-save">Save changes</button>
        </span>
      </div>
    </div>`;

  const body = el.querySelector("#sa-body");
  const bar = el.querySelector("#sa-bar");

  const paintNav = () => el.querySelectorAll(".sa-navbtn").forEach((b) => b.classList.toggle("active", b.dataset.go === view));
  const paintBar = () => { bar.hidden = !isDirty(); };

  function paintOverview() {
    const st = licenseState();
    const licText = !st.set ? "No expiry" : st.expired ? "Expired" : `${st.daysLeft} days left`;
    const modulesOn = MODULES.filter(([k]) => !draft.modulesOff.includes(k)).length;
    return `
      <div class="sa-stats">
        <div class="sa-stat ${st.expired ? "bad" : ""}"><small>Licence</small><b>${esc(licText)}</b><span>${st.set ? `until ${esc(dmy(st.expiresOn))}` : "set a date in Licence"}</span></div>
        <div class="sa-stat"><small>Modules on</small><b>${modulesOn} / ${MODULES.length}</b><span>${MODULES.length - modulesOn} switched off</span></div>
        <div class="sa-stat"><small>Admin areas open</small><b>${AREAS.length - areasOff()} / ${AREAS.length}</b><span>${areasOff()} hidden from property admin</span></div>
        <div class="sa-stat"><small>Buttons refused</small><b>${refusedCount()}</b><span>for property admin</span></div>
        <div class="sa-stat"><small>Settings locked</small><b>${draft.lockedSettings.length}</b><span>cannot be changed by property admin</span></div>
      </div>
      <div class="sa-quick">
        <button type="button" class="sa-tile" data-go="licence">${icon("shield")}<strong>Licence</strong><span>Expiry date and what stays open</span></button>
        <button type="button" class="sa-tile" data-go="modules">${icon("dashboard")}<strong>Modules</strong><span>Switch whole features on or off</span></button>
        <button type="button" class="sa-tile" data-go="areas">${icon("admin")}<strong>Admin areas</strong><span>Which Administration pages property admin sees</span></button>
        <button type="button" class="sa-tile" data-go="buttons">${icon("check")}<strong>Buttons</strong><span>Refuse single buttons, such as discounts or reopening a day</span></button>
        <button type="button" class="sa-tile" data-go="locks">${icon("lock")}<strong>Locked settings</strong><span>Stop property admin from changing key settings</span></button>
        <button type="button" class="sa-tile" data-go="activity">${icon("history")}<strong>Activity</strong><span>Recent changes made from this page</span></button>
      </div>`;
  }

  function paintLicence() {
    const st = licenseState();
    const status = !st.set ? "No expiry date is set, so the licence never runs out."
      : st.expired ? `Expired on ${dmy(st.expiresOn)}. Only the screens below stay open to staff.`
      : `Valid until ${dmy(st.expiresOn)}, ${st.daysLeft} day${st.daysLeft === 1 ? "" : "s"} left.`;
    const screens = [["reports", "Reports"], ["salesreports", "Sales reports"], ["dashboard", "Dashboard"], ["accounting", "Accounting"], ["aging", "Aging"], ["vat", "VAT"]];
    return `
      <section class="sa-panel">
        <p class="sa-status ${st.expired ? "bad" : st.set ? "good" : ""}">${esc(status)}</p>
        <form id="sa-lic" class="sa-form" novalidate>
          <label class="sa-field">Licence valid until <small>leave empty for no expiry</small>
            <input type="date" name="until" value="${esc(license.expiresOn)}"></label>
          <p class="sa-label">After expiry, staff can still open these screens (view only)</p>
          <div class="sa-chips">${screens.map(([k, l]) => `<label class="sa-chip"><input type="checkbox" name="keep" value="${k}" ${license.keepPages.includes(k) ? "checked" : ""}><span>${esc(l)}</span></label>`).join("")}</div>
          <div class="form-actions"><button class="btn primary" type="submit">Save licence</button></div>
        </form>
      </section>
      <section class="sa-panel">
        <p class="sa-label">Client start date. This is the day the client starts the business. The business date starts from this day, and days before it are not processed.</p>
        <form id="sa-start" class="sa-form" novalidate>
          <label class="sa-field">Operation start date <small>leave empty to start from the first record</small>
            <input type="date" name="start" value="${esc(settings.operationStart || "")}"></label>
          <div class="form-actions"><button class="btn primary" type="submit">Save start date</button></div>
        </form>
      </section>`;
  }

  function paintModules() {
    return `<section class="sa-panel"><p class="sa-label">Switch a module off to hide it and stop new entries. Its data is kept.</p>
      ${MODULES.map(([k, l, d]) => `
        <div class="sa-row">
          <div><strong>${esc(l)}</strong><small>${esc(d)}</small></div>
          <label class="sa-switch"><input type="checkbox" data-mod="${k}" ${draft.modulesOff.includes(k) ? "" : "checked"}><span></span></label>
        </div>`).join("")}</section>`;
  }

  function paintAreas() {
    return `<section class="sa-panel"><p class="sa-label">Switch off an Administration area to hide it from property admin. Super admin always has all areas.</p>
      ${AREAS.map(([k, l, d]) => `
        <div class="sa-row">
          <div><strong>${esc(l)}</strong><small>${esc(d)}</small></div>
          <label class="sa-switch"><input type="checkbox" data-area="${k}" ${draft.tabs[k] === false ? "" : "checked"}><span></span></label>
        </div>`).join("")}</section>`;
  }

  function paintButtons() {
    return `<section class="sa-panel">
      <div class="sa-toolbar"><input type="search" id="sa-search" placeholder="Search a screen or button" autocomplete="off"></div>
      <p class="sa-label">Untick a button to refuse it to property admin. Cashiers and other roles keep their own settings in Role access.</p>
      ${cat.map((s) => {
        const denied = draft.denyActions[s.page] || [];
        const allowedN = s.acts.filter((a) => !denied.includes(a.key)).length;
        return `
        <details class="sa-screen" data-screen="${s.page}">
          <summary><span>${esc(s.name)}</span><span class="sa-count">${allowedN} of ${s.acts.length} allowed</span></summary>
          <div class="sa-screen-tools">
            <button type="button" class="btn ghost sm" data-bulk="${s.page}" data-on="1">Allow all</button>
            <button type="button" class="btn ghost sm" data-bulk="${s.page}" data-on="0">Refuse all</button>
          </div>
          ${s.acts.map((a) => `
            <div class="sa-row sa-btnrow" data-text="${esc((s.name + " " + a.label).toLowerCase())}">
              <div><strong>${esc(a.label)}</strong></div>
              <label class="sa-switch"><input type="checkbox" data-dpage="${s.page}" data-dact="${a.key}" ${denied.includes(a.key) ? "" : "checked"}><span></span></label>
            </div>`).join("")}
        </details>`;
      }).join("")}</section>`;
  }

  function paintLocks() {
    return `<section class="sa-panel"><p class="sa-label">Locked settings cannot be changed by property admin. Super admin can still change them.</p>
      ${SETTINGS.map(([k, l]) => `
        <div class="sa-row">
          <div><strong>${esc(l)}</strong>${draft.lockedSettings.includes(k) ? ` <span class="sa-pill">locked</span>` : ""}</div>
          <label class="sa-switch"><input type="checkbox" data-lock="${k}" ${draft.lockedSettings.includes(k) ? "checked" : ""}><span></span></label>
        </div>`).join("")}</section>`;
  }

  async function paintActivity() {
    body.innerHTML = `<section class="sa-panel"><p class="sa-label">Loading recent changes…</p></section>`;
    const snap = await getDocs(query(collection(db, "superAdminLog"), orderBy("at", "desc"), limit(100))).catch(() => null);
    if (view !== "activity") return;
    const rows = (snap?.docs || []).map((d) => d.data()).slice(0, 100);
    body.innerHTML = `<section class="sa-panel">
      <p class="sa-label">Everything the super admin has changed. Only you can see this log; property admin and other staff never see it.</p>
      ${rows.length ? rows.map((x) => `
        <div class="sa-row"><div><strong>${esc(x.action)}</strong><small>${esc(x.by || "")} · ${esc(x.at?.toDate ? x.at.toDate().toLocaleString() : "")}${x.details && Object.keys(x.details).length ? ` · ${esc(JSON.stringify(x.details).slice(0, 160))}` : ""}</small></div></div>`).join("")
        : `<p class="muted small">No changes recorded yet.</p>`}</section>`;
  }

  function paintBody() {
    paintNav();
    if (view === "activity") return paintActivity();
    const html = { overview: paintOverview, licence: paintLicence, modules: paintModules, areas: paintAreas, buttons: paintButtons, locks: paintLocks }[view]();
    body.innerHTML = html;
    if (view === "licence") {
      onSubmit(body.querySelector("#sa-lic"), async (e) => {
        const fd = new FormData(e.target);
        const until = String(fd.get("until") || "");
        if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error("Pick a valid date, or leave it empty.");
        const keepPages = fd.getAll("keep").map(String);
        const expiresAtMs = until ? new Date(`${until}T23:59:59`).getTime() : 0;
        const payload = { keepPages, updatedAt: serverTimestamp(), updatedBy: session.name };
        if (until) Object.assign(payload, { expiresAtMs, expiresOn: until });
        await setDoc(doc(db, "settings", "license"), payload);
        Object.assign(license, { expiresAtMs, expiresOn: until, keepPages });
        await superLog("license.update", { expiresOn: until || "none", keepPages });
        toast("Licence saved.");
        paintBody();
      });
      onSubmit(body.querySelector("#sa-start"), async (e) => {
        const start = String(new FormData(e.target).get("start") || "");
        if (start && !isDay(start)) throw new Error("Pick a valid date, or leave it empty.");
        if (start === (settings.operationStart || "")) return toast("The start date is already set to this.");
        const ok = await confirmBox(`Set the operation start date to ${start ? dmy(start) : "empty"}? The business date follows this date from now on. Days already closed are not changed.`, { title: "Change start date", confirmText: "Save start date" });
        if (!ok) return;
        await setDoc(doc(db, "settings", "general"), { operationStart: start, updatedAt: serverTimestamp(), updatedBy: session.name }, { merge: true });
        settings.operationStart = start;
        await superLog("client.startDate", { operationStart: start || "none" });
        toast("Start date saved.");
        paintBody();
      });
    }
  }

  // Live updates: a switch changes the draft and the save bar, and the overview counts, without redrawing the page.
  el.addEventListener("change", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.dataset.mod) draft.modulesOff = t.checked ? draft.modulesOff.filter((x) => x !== t.dataset.mod) : [...new Set([...draft.modulesOff, t.dataset.mod])];
    else if (t.dataset.area) draft.tabs[t.dataset.area] = t.checked;
    else if (t.dataset.lock) draft.lockedSettings = t.checked ? [...new Set([...draft.lockedSettings, t.dataset.lock])] : draft.lockedSettings.filter((x) => x !== t.dataset.lock);
    else if (t.dataset.dpage) setRefused(t.dataset.dpage, t.dataset.dact, !t.checked);
    else return;
    if (t.dataset.dpage) refreshScreenCount(t.closest("details"));
    if (view === "overview") body.innerHTML = paintOverview();
    paintBar();
  });

  function setRefused(page, act, refused) {
    const list = new Set(draft.denyActions[page] || []);
    if (refused) list.add(act); else list.delete(act);
    if (list.size) draft.denyActions[page] = [...list]; else delete draft.denyActions[page];
  }
  function refreshScreenCount(det) {
    if (!det) return;
    const s = cat.find((x) => x.page === det.dataset.screen);
    const denied = draft.denyActions[det.dataset.screen] || [];
    det.querySelector(".sa-count").textContent = `${s.acts.filter((a) => !denied.includes(a.key)).length} of ${s.acts.length} allowed`;
  }

  el.addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { view = go.dataset.go; paintBody(); return; }
    const bulk = e.target.closest("[data-bulk]");
    if (bulk) {
      const s = cat.find((x) => x.page === bulk.dataset.bulk);
      s.acts.forEach((a) => setRefused(s.page, a.key, bulk.dataset.on !== "1"));
      el.querySelectorAll(`input[data-dpage="${s.page}"]`).forEach((i) => { i.checked = bulk.dataset.on === "1"; });
      refreshScreenCount(el.querySelector(`details[data-screen="${s.page}"]`));
      paintBar();
      return;
    }
    if (e.target.closest("#sa-discard")) { draft = structuredClone(saved); paintBody(); paintBar(); return; }
    if (e.target.closest("#sa-save")) saveAll();
  });

  el.addEventListener("input", (e) => {
    if (e.target.id !== "sa-search") return;
    const q = e.target.value.trim().toLowerCase();
    el.querySelectorAll(".sa-btnrow").forEach((r) => { r.hidden = !!q && !r.dataset.text.includes(q); });
    el.querySelectorAll("details.sa-screen").forEach((d) => { d.open = !!q; });
  });

  async function saveAll() {
    const denyActions = Object.fromEntries(Object.entries(draft.denyActions).filter(([, v]) => v.length));
    const payload = {
      tabs: { ...draft.tabs }, denyActions, lockedSettings: [...draft.lockedSettings], modulesOff: [...draft.modulesOff],
      updatedAt: serverTimestamp(), updatedBy: session.name,
    };
    const btn = el.querySelector("#sa-save");
    btn.disabled = true;
    try {
      await setDoc(doc(db, "settings", "adminAccess"), payload);
      Object.assign(adminAccess, structuredClone({ tabs: payload.tabs, denyActions, lockedSettings: payload.lockedSettings, modulesOff: payload.modulesOff }));
      await superLog("adminAccess.update", { modulesOff: payload.modulesOff, lockedSettings: payload.lockedSettings, refused: Object.fromEntries(Object.entries(denyActions).map(([k, v]) => [k, v.length])), areasOff: AREAS.filter(([k]) => payload.tabs[k] === false).map(([k]) => k) });
      saved = snapshotOf(adminAccess);
      draft = structuredClone(saved);
      toast("Saved. Changes apply on each device at its next start.");
      paintBody();
      paintBar();
    } finally {
      btn.disabled = false;
    }
  }

  paintBody();
  paintBar();
}
