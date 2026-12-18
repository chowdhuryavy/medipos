// Super admin (the app owner only). Controls what the shop's property admin may open, change and press,
// which modules are switched on, which settings are locked, and the licence.
import { esc, icon, toast, session, settings, license, licenseState, adminAccess, onSubmit, superLog, dmy, confirmBox, BUTTONS, AREA_OF_PAGE, EXTRA_ACTS, navLayout } from "../core.js";
import { db, doc, setDoc, getDocs, collection, query, orderBy, limit, serverTimestamp, writeBatch } from "../firebase.js";
import { isDay } from "../business-date.js";
import { SHOP_FIELDS } from "../shop-fields.js";
import { PAGES, PAGE_TITLE, MOBILE_MAX_TABS, DEFAULT_NAV_GROUPS } from "../nav-layout.js";
import { TABS, GROUPS } from "../admin-tabs.js";

// Every screen the super admin can switch off: the sidebar screens. The Administration hub is switched off through its tabs.
const SCREEN_KEYS = Object.keys(PAGES).filter((k) => k !== "admin" && k !== "superadmin");
// Administration tabs, straight from the Administration page's own list.
const ADMIN_TABS = TABS;
// Every Settings field, by section, straight from the Settings page's own list, so new fields appear here by themselves.
const SETTINGS = SHOP_FIELDS.flatMap(([section, fields]) => fields.map(([key, label]) => ({ key, label, section })));
let lockSearch = "";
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
  let screensSub = "screens"; // inside Screens & functions: "screens" or "navigation"
  const cat = catalogue();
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
        ${[["overview", "Overview", "dashboard"], ["licence", "Licence & client", "shield"], ["screens", "Screens & functions", "check"], ["locks", "Locked settings", "lock"], ["activity", "Activity", "history"]]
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
    const screensOpen = SCREEN_KEYS.filter((k) => !draft.modulesOff.includes(k)).length;
    const adminOpen = ADMIN_TABS.filter(([k]) => draft.tabs[k] !== false).length;
    return `
      <div class="sa-stats">
        <div class="sa-stat ${st.expired ? "bad" : ""}"><small>Licence</small><b>${esc(licText)}</b><span>${st.set ? `until ${esc(dmy(st.expiresOn))}` : "set a date in Licence"}</span></div>
        <div class="sa-stat"><small>Screens open</small><b>${screensOpen} / ${SCREEN_KEYS.length}</b><span>${SCREEN_KEYS.length - screensOpen} switched off</span></div>
        <div class="sa-stat"><small>Admin tabs open</small><b>${adminOpen} / ${ADMIN_TABS.length}</b><span>${ADMIN_TABS.length - adminOpen} hidden from property admin</span></div>
        <div class="sa-stat"><small>Buttons refused</small><b>${refusedCount()}</b><span>for property admin</span></div>
        <div class="sa-stat"><small>Settings locked</small><b>${draft.lockedSettings.length}</b><span>cannot be changed by property admin</span></div>
      </div>
      <div class="sa-quick">
        <button type="button" class="sa-tile" data-go="licence">${icon("shield")}<strong>Licence</strong><span>Expiry date and what stays open</span></button>
        <button type="button" class="sa-tile" data-go="screens">${icon("check")}<strong>Screens &amp; functions</strong><span>Switch screens and Administration tabs off, and refuse single buttons</span></button>
        <button type="button" class="sa-tile" data-go="locks">${icon("lock")}<strong>Locked settings</strong><span>Stop property admin from changing key settings</span></button>
        <button type="button" class="sa-tile" data-repair="1">${icon("userPlus")}<strong>Staff profile flags</strong><span>Mark each staff profile as not super admin, so the super admin's own profile is hidden from others</span></button>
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

  // Count text for a screen or a set of buttons, e.g. "3 of 5 buttons allowed".
  function countText(acts, denied) {
    return acts.length ? `${acts.filter((a) => !denied.includes(a.key)).length} of ${acts.length} buttons allowed` : "no buttons";
  }
  const buttonRows = (page, acts, denied) => acts.map((a) => `
      <div class="sa-row sa-btnrow" data-text="${esc(`${SCREEN_NAME[page] || page} ${a.label}`.toLowerCase())}">
        <div><strong>${esc(a.label)}</strong></div>
        <label class="sa-switch"><input type="checkbox" data-dpage="${page}" data-dact="${a.key}" ${denied.includes(a.key) ? "" : "checked"}><span></span></label>
      </div>`).join("");
  const bulkTools = (page) => `<div class="sa-screen-tools">
      <button type="button" class="btn ghost sm" data-bulk="${page}" data-on="1">Allow all buttons</button>
      <button type="button" class="btn ghost sm" data-bulk="${page}" data-on="0">Refuse all buttons</button></div>`;
  // One screen: its switch (on = open in the sidebar and on the bottom bar) and its buttons, if it has any.
  const screenCard = (k) => {
    const acts = cat.find((x) => x.page === k)?.acts || [];
    const denied = draft.denyActions[k] || [];
    const on = !draft.modulesOff.includes(k);
    return `
      <details class="sa-screen" data-screen="${k}">
        <summary><span>${esc(PAGE_TITLE[k] || PAGES[k] || k)}</span><span class="sa-count">${countText(acts, denied)}</span></summary>
        <div class="sa-row">
          <div><strong>Screen</strong><small>${on ? "Open in the sidebar and on the bottom bar" : "Hidden for everyone except the super admin"}</small></div>
          <label class="sa-switch"><input type="checkbox" data-mod="${k}" ${on ? "checked" : ""}><span></span></label>
        </div>
        <div class="sa-row">
          <div><strong>Shown in</strong><small>Where this screen sits in the navigation</small></div>
          <select class="sa-select" data-navplace="${k}" aria-label="Shown in">${placeOptions(k)}</select>
        </div>
        ${acts.length ? bulkTools(k) + buttonRows(k, acts, denied) : ""}
      </details>`;
  };
  // Screens grouped the same way as the sidebar (from Navigation); screens in no group are listed under More.
  function paintScreens() {
    const groupsNow = navLayout.groups || DEFAULT_NAV_GROUPS.map(([label, keys]) => ({ label, keys }));
    const placed = new Set(groupsNow.flatMap((g) => g.keys));
    const sections = [
      ...groupsNow.map((g) => ({ label: g.label, keys: g.keys.filter((k) => SCREEN_KEYS.includes(k)) })),
      { label: "Under More", keys: SCREEN_KEYS.filter((k) => !placed.has(k)) },
    ].filter((sec) => sec.keys.length);
    const tabCard = ([k, l]) => `
      <div class="sa-row"><div><strong>${esc(l)}</strong><small>${draft.tabs[k] === false ? "Hidden from property admin" : "Open for property admin"}</small></div>
        <label class="sa-switch"><input type="checkbox" data-area="${k}" ${draft.tabs[k] === false ? "" : "checked"}><span></span></label></div>`;
    const adminButtons = cat.filter((x) => x.page.startsWith("admin-"));
    const subTabs = `<div class="sa-nav sa-navtabs" role="tablist"><button type="button" class="sa-navbtn ${screensSub === "screens" ? "active" : ""}" data-subtab="screens" role="tab">Screens</button><button type="button" class="sa-navbtn ${screensSub === "navigation" ? "active" : ""}" data-subtab="navigation" role="tab">Navigation</button></div>`;
    if (screensSub === "navigation") return subTabs + paintNavigation();
    return subTabs + `<section class="sa-panel">
      <div class="sa-toolbar"><input type="search" id="sa-search" placeholder="Search a screen or button" autocomplete="off"></div>
      <p class="sa-label">A screen switched off is hidden everywhere for property admin and staff, and its data is kept. Open a screen to refuse single buttons. The super admin always sees everything.</p>
      ${sections.map((sec) => `<h4 class="sa-subhead">${esc(sec.label)} <span class="sa-count">${sec.keys.length} screens</span></h4>${sec.keys.map(screenCard).join("")}`).join("")}
      <h4 class="sa-subhead">Administration tabs</h4>
      <p class="sa-label">Hide a tab from property admin. Its buttons are controlled below.</p>
      ${GROUPS.map((g) => `<div class="sa-section"><div class="sa-row sa-section-head"><div><strong>${esc(g.label)}</strong></div></div>${TABS.filter(([k]) => g.tabs.includes(k)).map(tabCard).join("")}</div>`).join("")}
      <h4 class="sa-subhead">Administration buttons</h4>
      ${adminButtons.map((x) => `
        <details class="sa-screen" data-screen="${x.page}">
          <summary><span>${esc(x.name)}</span><span class="sa-count">${countText(x.acts, draft.denyActions[x.page] || [])}</span></summary>
          ${bulkTools(x.page)}${buttonRows(x.page, x.acts, draft.denyActions[x.page] || [])}
        </details>`).join("")}
    </section>`;
  }

  // Locked settings, by section. Each field has its own switch; a section can be locked or unlocked as a whole.
  function lockRows() {
    const q = lockSearch.trim().toLowerCase();
    const sections = SHOP_FIELDS.map(([title, fields]) => ({
      title,
      rows: fields.filter(([k, l]) => !q || `${l} ${k} ${title}`.toLowerCase().includes(q)),
    })).filter((s) => s.rows.length);
    if (!sections.length) return `<p class="muted small">No setting matches "${esc(lockSearch)}".</p>`;
    return sections.map(({ title, rows }, si) => {
      const keys = rows.map(([k]) => k);
      const locked = keys.filter((k) => draft.lockedSettings.includes(k)).length;
      return `
        <details class="sa-fold" ${q || si === 0 ? "open" : ""}>
          <summary class="sa-fold-head">
            <strong>${esc(title)}</strong>
            <span class="sa-count ${locked ? "on" : ""}">${locked} of ${keys.length} locked</span>
          </summary>
          <div class="sa-fold-tools">
            <button type="button" class="btn ghost sm" data-lock-section="${esc(title)}" data-on="1">Lock all</button>
            <button type="button" class="btn ghost sm" data-lock-section="${esc(title)}" data-on="0">Unlock all</button>
          </div>
          ${rows.map(([k, l]) => `
            <div class="sa-lock-row">
              <span class="sa-lock-name">${esc(l)}</span>
              <label class="sa-switch"><input type="checkbox" data-lock="${k}" ${draft.lockedSettings.includes(k) ? "checked" : ""}><span></span></label>
            </div>`).join("")}
        </details>`;
    }).join("");
  }
  function paintLocks() {
    return `<section class="sa-panel"><p class="sa-label">Locked settings cannot be changed by property admin, and the fields are hidden from them. Super admin can still change them.</p>
      <input type="search" class="sa-search" data-lock-search placeholder="Search settings" value="${esc(lockSearch)}" />
      <div id="sa-lock-list">${lockRows()}</div></section>`;
  }


  // Adds superAdmin: false to every staff profile that has no flag yet. Profiles that already have one are not changed.
  async function repairStaffFlags() {
    try {
      const snap = await getDocs(collection(db, "users"));
      const todo = snap.docs.filter((d) => typeof d.data().superAdmin !== "boolean");
      if (!todo.length) return toast("Every staff profile already has the flag", "success");
      if (!(await confirmBox(`Add the flag to ${todo.length} staff ${todo.length === 1 ? "profile" : "profiles"}? Only the flag is added; nothing else changes.`, { title: "Staff profile flags", confirmText: "Add flag" }))) return;
      for (let i = 0; i < todo.length; i += 400) {
        const batch = writeBatch(db);
        todo.slice(i, i + 400).forEach((d) => batch.update(d.ref, { superAdmin: false }));
        await batch.commit();
      }
      await superLog("staff.repair", { count: todo.length });
      toast(`Flag added to ${todo.length} ${todo.length === 1 ? "profile" : "profiles"}`, "success");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  // ───── Navigation: the phone bottom bar and the sidebar groups, for everyone ─────
  // navDraft is the arrangement being edited. It starts from the saved one (or the defaults) and is only saved by the Save button.
  let navDraft = null;
  const navPages = () => Object.keys(PAGES).filter((k) => k !== "staffsessions");
  const navTitle = (k) => PAGE_TITLE[k] || PAGES[k] || k;
  function initNavDraft() {
    if (navDraft) return;
    navDraft = {
      bottom: navLayout.bottom ? [...navLayout.bottom] : DEFAULT_NAV_GROUPS.flatMap(([, keys]) => keys).filter((k) => k in PAGES).slice(0, MOBILE_MAX_TABS),
      groups: (navLayout.groups || DEFAULT_NAV_GROUPS.map(([label, keys]) => ({ label, keys }))).map((g) => ({ label: g.label, keys: [...g.keys] })),
    };
  }
  // Navigation is split into its own tabs: the phone bottom bar, one tab per sidebar group, and Under More.
  // Each tab shows only its own screens, so nothing needs a long scroll. One Save and one Reset sit at the bottom.
  let navTab = "bottom";
  const navTabs = () => [["bottom", "Phone bottom bar"], ...navDraft.groups.map((g, gi) => [`g${gi}`, g.label || `Group ${gi + 1}`]), ["more", "Under More"]];
  function paintNavigation() {
    initNavDraft();
    const placed = new Set(navDraft.groups.flatMap((g) => g.keys));
    const under = navPages().filter((k) => !placed.has(k));
    const onBar = new Set(navDraft.bottom);
    const addable = navPages().filter((k) => !onBar.has(k));
    const tabs = navTabs();
    if (!tabs.some(([k]) => k === navTab)) navTab = "bottom";
    const upDown = (act, i, n, extra = "") => `
      <button type="button" class="btn ghost sm" data-nav="${act}-up" data-i="${i}" ${extra} ${i === 0 ? "disabled" : ""} aria-label="Move up">▲</button>
      <button type="button" class="btn ghost sm" data-nav="${act}-down" data-i="${i}" ${extra} ${i >= n - 1 ? "disabled" : ""} aria-label="Move down">▼</button>`;
    const moveTo = (k, from) => `
      <select class="sa-select" data-nav-move="${k}" data-from="${from}" aria-label="Move to">
        <option value="">Move…</option>
        ${navDraft.groups.map((o, oi) => oi === from ? "" : `<option value="${oi}">${esc(o.label)}</option>`).join("")}
        ${from >= 0 ? `<option value="more">Under More</option>` : ""}
      </select>`;
    const bottomPanel = `
      <h4 class="sa-subhead">Phone bottom bar</h4>
      <p class="sa-label">Up to ${MOBILE_MAX_TABS} screens sit on the bottom bar, in this order. Every other screen opens from More.</p>
      ${navDraft.bottom.length ? navDraft.bottom.map((k, i) => `
        <div class="sa-row"><div><strong>${esc(i + 1)}. ${esc(navTitle(k))}</strong><small>${esc(k)}</small></div>
          <div class="sa-bulk">${upDown("bottom", i, navDraft.bottom.length)}
            <button type="button" class="btn ghost sm" data-nav="bottom-remove" data-i="${i}">Remove</button></div></div>`).join("")
        : `<p class="muted small">Nothing chosen: the first ${MOBILE_MAX_TABS} screens of the sidebar are used.</p>`}
      ${navDraft.bottom.length < MOBILE_MAX_TABS && addable.length ? `
        <div class="sa-row"><select id="nav-bottom-add" class="sa-select">${addable.map((k) => `<option value="${k}">${esc(navTitle(k))}</option>`).join("")}</select>
          <button type="button" class="btn ghost sm" data-nav="bottom-add">Add to bottom bar</button></div>` : ""}`;
    const groupPanel = (gi) => {
      const g = navDraft.groups[gi];
      if (!g) return "";
      return `
        <div class="sa-section">
          <div class="sa-row sa-section-head">
            <div style="flex:1"><input class="sa-search" data-nav-label="${gi}" value="${esc(g.label)}" aria-label="Group name" /></div>
            <div class="sa-bulk">${upDown("group", gi, navDraft.groups.length)}
              <button type="button" class="btn ghost sm" data-nav="group-del" data-i="${gi}">Delete group</button></div>
          </div>
          ${g.keys.length ? g.keys.map((k, ki) => `
            <div class="sa-row"><div><strong>${esc(navTitle(k))}</strong><small>${esc(k)}</small></div>
              <div class="sa-bulk">${upDown("item", ki, g.keys.length, `data-g="${gi}"`)}${moveTo(k, gi)}</div></div>`).join("")
            : `<p class="muted small">No screens in this group yet. Move a screen here from another tab.</p>`}
        </div>`;
    };
    const morePanel = `
      <h4 class="sa-subhead">Under More</h4>
      <p class="sa-label">Screens in no group. Move one into a group to show it in the sidebar.</p>
      ${under.length ? under.map((k) => `
        <div class="sa-row"><div><strong>${esc(navTitle(k))}</strong><small>${esc(k)}</small></div>${moveTo(k, -1)}</div>`).join("") : `<p class="muted small">Every screen is in a group.</p>`}`;
    const panel = navTab === "bottom" ? bottomPanel : navTab === "more" ? morePanel : groupPanel(Number(navTab.slice(1)));
    return `
      <section class="sa-panel">
        <p class="sa-label">Changes apply to every staff member once saved. Reset puts back the built-in layout.</p>
        <div class="sa-nav sa-navtabs" role="tablist">
          ${tabs.map(([k, l]) => `<button type="button" class="sa-navbtn ${k === navTab ? "active" : ""}" data-navtab="${k}" role="tab">${esc(l)}</button>`).join("")}
          <button type="button" class="sa-navbtn" data-nav="group-add">+ Add group</button>
        </div>
        ${panel}
        <div class="form-actions sa-bottom-actions">
          <button type="button" class="btn ghost" data-nav="reset">Reset to built-in layout</button>
          <button type="button" class="btn primary" data-nav="save">Save navigation</button>
        </div>
      </section>`;
  }
  const redrawNav = () => paintBody();
  // Where a screen is placed: the bottom bar, a group (by index), or under More.
  function placeOf(k) {
    initNavDraft();
    if (navDraft.bottom.includes(k)) return "bottom";
    const gi = navDraft.groups.findIndex((g) => g.keys.includes(k));
    return gi >= 0 ? String(gi) : "more";
  }
  function placeOptions(k) {
    initNavDraft();
    const cur = placeOf(k);
    const bottomFull = navDraft.bottom.length >= MOBILE_MAX_TABS && cur !== "bottom";
    const opts = [];
    if (!bottomFull) opts.push(["bottom", "Phone bottom bar"]);
    navDraft.groups.forEach((g, gi) => opts.push([String(gi), g.label || `Group ${gi + 1}`]));
    opts.push(["more", "Under More"]);
    return opts.map(([v, l]) => `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(l)}</option>`).join("");
  }
  // Moves one screen and saves at once, so every staff member's sidebar and bottom bar follow.
  function moveScreenTo(k, to) {
    initNavDraft();
    if (to === "bottom" && navDraft.bottom.filter((x) => x !== k).length >= MOBILE_MAX_TABS) {
      toast(`The bottom bar holds ${MOBILE_MAX_TABS} screens. Remove one first.`, "error");
      return paintBody();
    }
    navDraft.bottom = navDraft.bottom.filter((x) => x !== k);
    for (const g of navDraft.groups) g.keys = g.keys.filter((x) => x !== k);
    if (to === "bottom") navDraft.bottom.push(k);
    else if (to !== "more") navDraft.groups[Number(to)]?.keys.push(k);
    saveNavigation(false);
  }
  el.addEventListener("change", (e) => {
    const sel = e.target.closest?.("[data-navplace]");
    if (sel) moveScreenTo(sel.dataset.navplace, sel.value);
  });
  function handleNav(btn) {
    const act = btn.dataset.nav;
    const i = Number(btn.dataset.i);
    const g = Number(btn.dataset.g);
    const swap = (arr, a, b) => { if (b < 0 || b >= arr.length) return; [arr[a], arr[b]] = [arr[b], arr[a]]; };
    if (act === "bottom-up") swap(navDraft.bottom, i, i - 1);
    else if (act === "bottom-down") swap(navDraft.bottom, i, i + 1);
    else if (act === "bottom-remove") navDraft.bottom.splice(i, 1);
    else if (act === "bottom-add") {
      const k = body.querySelector("#nav-bottom-add")?.value;
      if (k && navDraft.bottom.length < MOBILE_MAX_TABS && !navDraft.bottom.includes(k)) navDraft.bottom.push(k);
    }
    else if (act === "group-up") swap(navDraft.groups, i, i - 1);
    else if (act === "group-down") swap(navDraft.groups, i, i + 1);
    else if (act === "group-del") navDraft.groups.splice(i, 1);
    else if (act === "group-add") { navDraft.groups.push({ label: `Group ${navDraft.groups.length + 1}`, keys: [] }); navTab = `g${navDraft.groups.length - 1}`; }
    else if (act === "item-up") swap(navDraft.groups[g].keys, i, i - 1);
    else if (act === "item-down") swap(navDraft.groups[g].keys, i, i + 1);
    else if (act === "reset") { navDraft = null; initNavDraft(); saveNavigation(true); return; }
    else if (act === "save") { saveNavigation(false); return; }
    redrawNav();
  }
  async function saveNavigation(toDefault) {
    try {
      const bottom = toDefault ? null : navDraft.bottom.slice(0, MOBILE_MAX_TABS);
      const groups = toDefault ? null : navDraft.groups.filter((g) => g.label.trim()).map((g) => ({ label: g.label.trim(), keys: g.keys }));
      if (!toDefault && !(await confirmBox("Publish this navigation for every staff member?", { title: "Save navigation", confirmText: "Save" }))) return;
      await setDoc(doc(db, "settings", "navigation"), { bottom, groups, updatedAt: serverTimestamp(), updatedBy: session.name || "" });
      Object.assign(navLayout, { bottom: bottom?.length ? bottom : null, groups: groups?.length ? groups : null });
      await superLog("navigation.update", { reset: !!toDefault, bottom: bottom ? bottom.length : 0, groups: groups ? groups.length : 0 });
      toast(toDefault ? "Navigation reset. Reloading to apply it." : "Navigation saved. Reloading to apply it.", "success");
      // The sidebar and bottom bar are built once at start, so reload to show the new layout here as well as on every device.
      setTimeout(() => location.reload(), 1200);
    } catch (err) {
      toast(err.message, "error");
    }
  }
  function moveNavItem(select) {
    const k = select.dataset.navMove;
    const from = Number(select.dataset.from);
    const target = select.value;
    if (!target) return;
    if (from >= 0) navDraft.groups[from].keys = navDraft.groups[from].keys.filter((x) => x !== k);
    if (target !== "more") {
      const to = Number(target);
      if (!navDraft.groups[to].keys.includes(k)) navDraft.groups[to].keys.push(k);
    }
    redrawNav();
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
    const html = { overview: paintOverview, licence: paintLicence, screens: paintScreens, locks: paintLocks, navigation: paintNavigation }[view]();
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
    det.querySelector(".sa-count").textContent = countText(s.acts, denied);
  }

  // Navigation: group names and moves between groups.
  el.addEventListener("input", (e) => {
    if (e.target instanceof HTMLInputElement && "navLabel" in e.target.dataset && navDraft) {
      navDraft.groups[Number(e.target.dataset.navLabel)].label = e.target.value;
      return;
    }
  });
  el.addEventListener("change", (e) => {
    if (e.target instanceof HTMLSelectElement && "navMove" in e.target.dataset && navDraft) moveNavItem(e.target);
  });

  // Searching the locked settings only redraws the list, so the search box keeps its focus.
  el.addEventListener("input", (e) => {
    if (!(e.target instanceof HTMLInputElement) || !("lockSearch" in e.target.dataset)) return;
    lockSearch = e.target.value;
    const list = body.querySelector("#sa-lock-list");
    if (list) list.innerHTML = lockRows();
  });

  el.addEventListener("click", (e) => {
    const navTabBtn = e.target.closest("[data-navtab]");
    const subBtn = e.target.closest?.("[data-subtab]");
    if (subBtn && view === "screens") { screensSub = subBtn.dataset.subtab; paintBody(); return; }
    if (navTabBtn && view === "screens" && screensSub === "navigation") { navTab = navTabBtn.dataset.navtab; redrawNav(); return; }
    const navBtn = e.target.closest("[data-nav]");
    if (navBtn && navDraft !== undefined && view === "screens" && screensSub === "navigation") { handleNav(navBtn); return; }
    const lockBulk = e.target.closest("[data-lock-section]");
    if (lockBulk) {
      const title = lockBulk.dataset.lockSection;
      const keys = SETTINGS.filter((x) => x.section === title).map((x) => x.key);
      const on = lockBulk.dataset.on === "1";
      draft.lockedSettings = on ? [...new Set([...draft.lockedSettings, ...keys])] : draft.lockedSettings.filter((x) => !keys.includes(x));
      body.innerHTML = paintLocks();
      paintBar();
      return;
    }
    if (e.target.closest("[data-repair]")) { repairStaffFlags(); return; }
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
      await superLog("adminAccess.update", { modulesOff: payload.modulesOff, lockedSettings: payload.lockedSettings, refused: Object.fromEntries(Object.entries(denyActions).map(([k, v]) => [k, v.length])), areasOff: ADMIN_TABS.filter(([k]) => payload.tabs[k] === false).map(([k]) => k) });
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
