// Super admin (the app owner only). One page, one Save button. It controls which screens and buttons every other
// role can use, where each screen sits in the menu, which settings are locked, the licence and the activity log.
import { esc, icon, toast, session, settings, license, licenseState, adminAccess, ADMIN_PAGES, onSubmit, superLog, dmy, confirmBox, BUTTONS, AREA_OF_PAGE, EXTRA_ACTS, navLayout } from "../core.js";
import { db, doc, setDoc, getDocs, collection, query, orderBy, limit, serverTimestamp, writeBatch } from "../firebase.js";
import { isDay } from "../business-date.js";
import { SHOP_FIELDS } from "../shop-fields.js";
import { PAGES, PAGE_TITLE, MOBILE_MAX_TABS, DEFAULT_NAV_GROUPS } from "../nav-layout.js";
import { GROUPS, TAB_PAGE, TABS } from "../admin-tabs.js";

// Sidebar screens the super admin can switch off (the Administration hub and this page are not in the list).
const SCREEN_KEYS = Object.keys(PAGES).filter((k) => k !== "admin" && k !== "superadmin");
// Every Settings field, from the Settings page's own list.
const SETTINGS = SHOP_FIELDS.flatMap(([section, fields]) => fields.map(([key, label]) => ({ key, label, section })));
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

// Every screen with buttons or data actions, and the actions that can be refused. View is never refused here.
function catalogue() {
  const pages = new Set([...Object.keys(BUTTONS), ...Object.keys(AREA_OF_PAGE), ...Object.keys(EXTRA_ACTS)]);
  return [...pages].map((page) => {
    const acts = [];
    const seen = new Set();
    const add = (key, label) => { if (!seen.has(key) && key !== "view" && key !== "print") { seen.add(key); acts.push({ key, label }); } };
    if (AREA_OF_PAGE[page]) ["add", "edit", "delete"].forEach((a) => add(a, ACT_NAME[a]));
    (EXTRA_ACTS[page] || []).forEach((a) => add(a, ACT_NAME[a] || a));
    (BUTTONS[page] || []).forEach((b) => add(b.key, b.label));
    return { page, name: SCREEN_NAME[page] || PAGE_TITLE[page] || page, acts };
  }).filter((s) => s.acts.length);
}

const cleanDeny = (deny) => Object.fromEntries(Object.entries(deny || {}).filter(([, v]) => Array.isArray(v) && v.length));
// The built-in navigation, used while no layout is saved.
function defaultNav() {
  return {
    bottom: DEFAULT_NAV_GROUPS.flatMap(([, keys]) => keys).filter((k) => k in PAGES).slice(0, MOBILE_MAX_TABS),
    groups: DEFAULT_NAV_GROUPS.map(([label, keys]) => ({ label, keys: [...keys] })),
  };
}
// What is saved now. The draft is compared with this to decide whether Save is needed.
function savedState() {
  const d = defaultNav();
  return {
    access: {
      tabs: { ...(adminAccess.tabs || {}) },
      denyActions: cleanDeny(structuredClone(adminAccess.denyActions || {})),
      lockedSettings: [...(adminAccess.lockedSettings || [])],
      modulesOff: [...(adminAccess.modulesOff || [])],
    },
    nav: {
      bottom: navLayout.bottom ? [...navLayout.bottom] : d.bottom,
      groups: navLayout.groups ? navLayout.groups.map((g) => ({ label: g.label, keys: [...g.keys] })) : d.groups,
    },
    navDefault: !navLayout.bottom && !navLayout.groups,
  };
}

export async function render(el) {
  if (!session.superAdmin) {
    el.innerHTML = `<div class="empty-state card">${icon("alert")}<h3>Access denied</h3><p class="muted">Only the super admin opens this page.</p></div>`;
    return;
  }
  // Opening the page again replaces its listeners, so nothing runs twice.
  el._saAbort?.abort();
  const ac = new AbortController();
  el._saAbort = ac;
  const listen = (type, fn) => el.addEventListener(type, fn, { signal: ac.signal });

  const cat = catalogue();
  let saved = savedState();
  let draft = structuredClone(saved);
  let view = "overview";
  let screensSub = "screens";
  let navTab = "bottom";
  let lockSearch = "";
  let searchText = "";

  const isDirty = () => JSON.stringify(draft) !== JSON.stringify(saved);
  const isOpen = (page) => !draft.access.modulesOff.includes(page);
  const pageOpen = (page) => draft.access.tabs[page] !== false;
  const denied = (page) => draft.access.denyActions[page] || [];
  const refusedCount = () => Object.values(draft.access.denyActions).reduce((n, l) => n + l.length, 0);
  const countText = (acts, refused) => `${acts.filter((a) => !refused.includes(a.key)).length} of ${acts.length} buttons allowed`;
  const navTitle = (k) => PAGE_TITLE[k] || PAGES[k] || SCREEN_NAME[k] || k;
  const markNav = () => { draft.navDefault = false; };

  el.innerHTML = `
    <div class="sa-wrap">
      <section class="sa-hero">
        <div>
          <p class="sa-kicker">${icon("shield")} Control centre</p>
          <h2>Control the whole app</h2>
          <p class="sa-sub">Choose what each role can open and press, where screens sit in the menu, and which settings are locked. Other staff only see what you leave open.</p>
        </div>
        <div class="sa-hero-meta"><span>Signed in as</span><strong>${esc(session.name || "Super admin")}</strong></div>
      </section>
      <nav class="sa-nav" role="tablist">
        ${[["overview", "Overview", "dashboard"], ["screens", "Screens & functions", "check"], ["locks", "Locked settings", "lock"], ["licence", "Licence & client", "shield"], ["activity", "Activity", "history"]]
          .map(([k, l, i]) => `<button type="button" class="sa-navbtn" role="tab" data-go="${k}">${icon(i)}<span>${l}</span></button>`).join("")}
      </nav>
      <div id="sa-body"></div>
      <div class="sa-bar" id="sa-bar" hidden>
        <span><strong>Unsaved changes</strong></span>
        <span class="sa-bar-actions">
          <button type="button" class="btn ghost sm" id="sa-discard">Discard</button>
          <button type="button" class="btn primary sm" id="sa-save">Save changes</button>
        </span>
      </div>
    </div>`;

  const body = el.querySelector("#sa-body");
  const bar = el.querySelector("#sa-bar");

  // Repaints the current view, keeping the cards that were open.
  function paint() {
    const open = new Set([...body.querySelectorAll("details[open][data-key]")].map((d) => d.dataset.key));
    el.querySelectorAll(".sa-navbtn[data-go]").forEach((b) => b.classList.toggle("active", b.dataset.go === view));
    bar.hidden = !isDirty();
    if (view === "activity") return paintActivity();
    body.innerHTML = { overview: overviewHtml, screens: screensHtml, locks: locksHtml, licence: licenceHtml }[view]();
    body.querySelectorAll("details[data-key]").forEach((d) => { if (open.has(d.dataset.key)) d.open = true; });
    const s = body.querySelector("#sa-search");
    if (s) s.value = searchText;
    applySearch();
    if (view === "licence") wireLicence();
  }

  // ───── Overview ─────
  function overviewHtml() {
    const st = licenseState();
    const licText = !st.set ? "No expiry" : st.expired ? "Expired" : `${st.daysLeft} days left`;
    const screensOpen = SCREEN_KEYS.filter(isOpen).length;
    const pagesOpen = ADMIN_PAGES.filter(pageOpen).length;
    return `
      <div class="sa-stats">
        <div class="sa-stat ${st.expired ? "bad" : ""}"><small>Licence</small><b>${esc(licText)}</b><span>${st.set ? `until ${esc(dmy(st.expiresOn))}` : "set a date in Licence"}</span></div>
        <div class="sa-stat"><small>Screens open</small><b>${screensOpen} / ${SCREEN_KEYS.length}</b><span>${SCREEN_KEYS.length - screensOpen} switched off</span></div>
        <div class="sa-stat"><small>Administration pages open</small><b>${pagesOpen} / ${ADMIN_PAGES.length}</b><span>${ADMIN_PAGES.length - pagesOpen} hidden</span></div>
        <div class="sa-stat"><small>Buttons refused</small><b>${refusedCount()}</b><span>for every role except you</span></div>
        <div class="sa-stat"><small>Settings locked</small><b>${draft.access.lockedSettings.length}</b><span>locked for everyone except you</span></div>
      </div>
      <div class="sa-quick">
        <button type="button" class="sa-tile" data-go="screens">${icon("check")}<strong>Screens &amp; functions</strong><span>Open or close screens, arrange the menu, refuse buttons</span></button>
        <button type="button" class="sa-tile" data-go="locks">${icon("lock")}<strong>Locked settings</strong><span>Lock shop settings for everyone except you</span></button>
        <button type="button" class="sa-tile" data-go="licence">${icon("shield")}<strong>Licence &amp; client</strong><span>Expiry date, screens that stay open, start date</span></button>
        <button type="button" class="sa-tile" data-go="activity">${icon("history")}<strong>Activity</strong><span>Recent changes made from this page</span></button>
        <button type="button" class="sa-tile" data-repair="1">${icon("userPlus")}<strong>Staff profile flags</strong><span>Add the super admin flag to staff profiles that lack it</span></button>
      </div>`;
  }

  // ───── Screens & functions ─────
  const subTabs = () => `<div class="sa-nav sa-navtabs" role="tablist">
    ${[["screens", "Screens & buttons"], ["navigation", "Menu arrangement"], ["settings", "Settings page"]].map(([k, l]) => `<button type="button" class="sa-navbtn ${screensSub === k ? "active" : ""}" data-subtab="${k}" role="tab">${l}</button>`).join("")}
  </div>`;

  // One card: a switch for the page itself, then its refused buttons. Used for screens and Administration pages alike.
  function card({ key, name, sub, open, switchAttr, acts, extra = "" }) {
    const refused = denied(key);
    const text = `${name} ${acts.map((a) => a.label).join(" ")}`.toLowerCase();
    return `
      <details class="sa-screen" data-key="${esc(key)}" data-text="${esc(text)}">
        <summary>
          <span class="sa-screen-name"><strong>${esc(name)}</strong><small>${esc(sub)}</small></span>
          <span class="sa-screen-meta"><span class="sa-pill ${open ? "on" : "off"}">${open ? "Open" : "Off"}</span>${acts.length ? `<span class="sa-count">${countText(acts, refused)}</span>` : ""}</span>
        </summary>
        <div class="sa-screen-body">
          <div class="sa-row">
            <div><strong>Open</strong><small>${open ? "Shown in the menu and readable by staff." : "Hidden from everyone except you. Its data cannot be read by other staff."}</small></div>
            <label class="sa-switch"><input type="checkbox" ${switchAttr} ${open ? "checked" : ""}><span></span></label>
          </div>
          ${extra}
          ${acts.length ? `
            <div class="sa-screen-tools">
              <button type="button" class="btn ghost sm" data-bulk="${esc(key)}" data-on="1">Allow all buttons</button>
              <button type="button" class="btn ghost sm" data-bulk="${esc(key)}" data-on="0">Refuse all buttons</button>
            </div>
            ${acts.map((a) => `
              <div class="sa-row sa-btnrow">
                <div><strong>${esc(a.label)}</strong><small>${refused.includes(a.key) ? "Refused for every role except you" : "Allowed"}</small></div>
                <label class="sa-switch"><input type="checkbox" data-dpage="${esc(key)}" data-dact="${esc(a.key)}" ${refused.includes(a.key) ? "" : "checked"}><span></span></label>
              </div>`).join("")}` : ""}
        </div>
      </details>`;
  }
  const placeRow = (k) => `
    <div class="sa-row">
      <div><strong>Shown in</strong><small>Where this screen sits in the menu</small></div>
      <select class="sa-select" data-navplace="${esc(k)}" aria-label="Shown in">${placeOptions(k)}</select>
    </div>`;
  const screenCard = (k) => card({
    key: k, name: PAGE_TITLE[k] || PAGES[k] || k, sub: "Screen", open: isOpen(k),
    switchAttr: `data-mod="${esc(k)}"`, acts: cat.find((x) => x.page === k)?.acts || [], extra: placeRow(k),
  });
  const adminCard = (page) => card({
    key: page, name: SCREEN_NAME[page] || page, sub: "Administration", open: pageOpen(page),
    switchAttr: `data-area="${esc(page)}"`, acts: cat.find((x) => x.page === page)?.acts || [],
  });

  // Settings page for the client: one tick per Administration function. Unticked functions are hidden from the client.
  // A function is closed in the database only when every function on its page is unticked (shared pages stay open otherwise).
  const tabOn = (k) => draft.access.tabs["tab:" + k] !== false;
  function clientSettingsHtml() {
    const label = Object.fromEntries(TABS.map(([k, l, ic]) => [k, { l, ic }]));
    return `<section class="sa-panel sa-cs">
      <p class="sa-label">Tick the functions the client's Settings page shows. Unticked functions are hidden from every role except you. Changes apply after Save changes.</p>
      ${GROUPS.map((g) => `
        <div class="sa-cs-group">
          <h4>${esc(g.label)}</h4>
          <div class="sa-cs-grid">
            ${g.tabs.map((k) => `
              <label class="sa-cs-tile ${tabOn(k) ? "on" : "off"}">
                <span class="sa-cs-name">${esc(label[k]?.l || k)}</span>
                <span class="sa-cs-state">${tabOn(k) ? "Shown" : "Hidden"}</span>
                <span class="sa-switch"><input type="checkbox" data-tabtick="${esc(k)}" ${tabOn(k) ? "checked" : ""}><span></span></span>
              </label>`).join("")}
          </div>
        </div>`).join("")}
    </section>`;
  }

  function screensHtml() {
    if (screensSub === "navigation") return subTabs() + navigationHtml();
    if (screensSub === "settings") return subTabs() + clientSettingsHtml();
    const placed = new Set(draft.nav.groups.flatMap((g) => g.keys));
    const sections = [
      ...draft.nav.groups.map((g) => ({ label: g.label, keys: g.keys.filter((k) => SCREEN_KEYS.includes(k)) })),
      { label: "Under More", keys: SCREEN_KEYS.filter((k) => !placed.has(k)) },
    ].filter((s) => s.keys.length);
    // Administration pages, grouped the same way as the Administration page. A page in no group goes last.
    const adminGroups = GROUPS.map((g) => ({ label: g.label, pages: [...new Set(g.tabs.map((t) => TAB_PAGE[t]).filter(Boolean))] })).filter((g) => g.pages.length);
    const grouped = new Set(adminGroups.flatMap((g) => g.pages));
    const loose = ADMIN_PAGES.filter((p) => !grouped.has(p));
    if (loose.length) adminGroups.push({ label: "Other", pages: loose });
    return `${subTabs()}
      <section class="sa-panel">
        <div class="sa-toolbar"><input type="search" id="sa-search" class="sa-search" placeholder="Search a screen or button" autocomplete="off"></div>
        <p class="sa-label">Switch a screen off and it disappears for everyone except you, and other staff cannot read its data. Open a screen to refuse single buttons; refusals apply to every role except you.</p>
        ${sections.map((sec) => `
          <div class="sa-group">
            <h4 class="sa-subhead">${esc(sec.label)} <span class="sa-count">${sec.keys.length} screens</span></h4>
            ${sec.keys.map(screenCard).join("")}
          </div>`).join("")}
      </section>
      <section class="sa-panel">
        <h4 class="sa-subhead">Administration</h4>
        <p class="sa-label">Switch an Administration page off to hide it from everyone except you. Its refused buttons are set on its card.</p>
        ${adminGroups.map((g) => `
          <div class="sa-group">
            <h5 class="sa-group-title">${esc(g.label)}</h5>
            ${g.pages.map(adminCard).join("")}
          </div>`).join("")}
      </section>`;
  }

  // Where a screen is placed: the bottom bar, a menu group (by index), or under More.
  function placeOf(k) {
    if (draft.nav.bottom.includes(k)) return "bottom";
    const gi = draft.nav.groups.findIndex((g) => g.keys.includes(k));
    return gi >= 0 ? String(gi) : "more";
  }
  function placeOptions(k) {
    const cur = placeOf(k);
    const bottomFull = draft.nav.bottom.length >= MOBILE_MAX_TABS && cur !== "bottom";
    const opts = [];
    if (!bottomFull) opts.push(["bottom", "Phone bottom bar"]);
    draft.nav.groups.forEach((g, gi) => opts.push([String(gi), g.label || `Group ${gi + 1}`]));
    opts.push(["more", "Under More"]);
    return opts.map(([v, l]) => `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(l)}</option>`).join("");
  }
  function moveScreen(k, to) {
    if (to === "bottom" && draft.nav.bottom.filter((x) => x !== k).length >= MOBILE_MAX_TABS) {
      toast(`The bottom bar holds ${MOBILE_MAX_TABS} screens. Remove one first.`, "error");
      return paint();
    }
    draft.nav.bottom = draft.nav.bottom.filter((x) => x !== k);
    for (const g of draft.nav.groups) g.keys = g.keys.filter((x) => x !== k);
    if (to === "bottom") draft.nav.bottom.push(k);
    else if (to !== "more") draft.nav.groups[Number(to)]?.keys.push(k);
    markNav();
    paint();
  }

  // ───── Menu arrangement (part of Screens & functions; saved by the same Save button) ─────
  function navigationHtml() {
    const tabs = [["bottom", "Phone bottom bar"], ...draft.nav.groups.map((g, gi) => [`g${gi}`, g.label || `Group ${gi + 1}`]), ["more", "Under More"]];
    if (!tabs.some(([k]) => k === navTab)) navTab = "bottom";
    const upDown = (act, i, n, extra = "") => `
      <button type="button" class="btn ghost sm" data-nav="${act}-up" data-i="${i}" ${extra} ${i === 0 ? "disabled" : ""} aria-label="Move up">▲</button>
      <button type="button" class="btn ghost sm" data-nav="${act}-down" data-i="${i}" ${extra} ${i >= n - 1 ? "disabled" : ""} aria-label="Move down">▼</button>`;
    const moveTo = (k, from) => `
      <select class="sa-select" data-nav-move="${esc(k)}" data-from="${from}" aria-label="Move to">
        <option value="">Move…</option>
        ${draft.nav.groups.map((o, oi) => oi === from ? "" : `<option value="${oi}">${esc(o.label)}</option>`).join("")}
        ${from >= 0 ? `<option value="more">Under More</option>` : ""}
      </select>`;
    const placed = new Set(draft.nav.groups.flatMap((g) => g.keys));
    const under = SCREEN_KEYS.filter((k) => !placed.has(k));
    const onBar = new Set(draft.nav.bottom);
    const addable = SCREEN_KEYS.filter((k) => !onBar.has(k));
    const bottomPanel = `
      <p class="sa-label">Up to ${MOBILE_MAX_TABS} screens sit on the bottom bar, in this order. Every other screen opens from More.</p>
      ${draft.nav.bottom.length ? draft.nav.bottom.map((k, i) => `
        <div class="sa-row"><div><strong>${i + 1}. ${esc(navTitle(k))}</strong><small>${esc(k)}</small></div>
          <div class="sa-bulk">${upDown("bottom", i, draft.nav.bottom.length)}
            <button type="button" class="btn ghost sm" data-nav="bottom-remove" data-i="${i}">Remove</button></div></div>`).join("")
        : `<p class="muted small">Nothing chosen: the first ${MOBILE_MAX_TABS} screens of the menu are used.</p>`}
      ${draft.nav.bottom.length < MOBILE_MAX_TABS && addable.length ? `
        <div class="sa-row"><select id="nav-bottom-add" class="sa-select">${addable.map((k) => `<option value="${esc(k)}">${esc(navTitle(k))}</option>`).join("")}</select>
          <button type="button" class="btn ghost sm" data-nav="bottom-add">Add to bottom bar</button></div>` : ""}`;
    const groupPanel = (gi) => {
      const g = draft.nav.groups[gi];
      if (!g) return "";
      return `
        <div class="sa-section">
          <div class="sa-row sa-section-head">
            <div style="flex:1"><input class="sa-search" data-navlabel="${gi}" value="${esc(g.label)}" aria-label="Group name" /></div>
            <div class="sa-bulk">${upDown("group", gi, draft.nav.groups.length)}
              <button type="button" class="btn ghost sm" data-nav="group-del" data-i="${gi}">Delete group</button></div>
          </div>
          ${g.keys.length ? g.keys.map((k, ki) => `
            <div class="sa-row"><div><strong>${esc(navTitle(k))}</strong><small>${esc(k)}</small></div>
              <div class="sa-bulk">${upDown("item", ki, g.keys.length, `data-g="${gi}"`)}${moveTo(k, gi)}</div></div>`).join("")
            : `<p class="muted small">No screens in this group yet. Move a screen here from another tab.</p>`}
        </div>`;
    };
    const morePanel = `
      <p class="sa-label">Screens in no group. Move one into a group to show it in the menu.</p>
      ${under.length ? under.map((k) => `
        <div class="sa-row"><div><strong>${esc(navTitle(k))}</strong><small>${esc(k)}</small></div>${moveTo(k, -1)}</div>`).join("") : `<p class="muted small">Every screen is in a group.</p>`}`;
    const panel = navTab === "bottom" ? bottomPanel : navTab === "more" ? morePanel : groupPanel(Number(navTab.slice(1)));
    return `
      <section class="sa-panel">
        <div class="sa-nav sa-navtabs" role="tablist">
          ${tabs.map(([k, l]) => `<button type="button" class="sa-navbtn ${k === navTab ? "active" : ""}" data-navtab="${k}" role="tab">${esc(l)}</button>`).join("")}
          <button type="button" class="sa-navbtn" data-nav="group-add">+ Add group</button>
        </div>
        ${panel}
        <div class="sa-row">
          <div><strong>Built-in menu</strong><small>Puts back the default menu for every staff member when you Save</small></div>
          <button type="button" class="btn ghost sm" data-nav="reset">Use built-in menu</button>
        </div>
      </section>`;
  }
  function handleNav(act, btn) {
    const i = Number(btn.dataset.i);
    const g = Number(btn.dataset.g);
    const swap = (arr, a, b) => { if (b < 0 || b >= arr.length) return; [arr[a], arr[b]] = [arr[b], arr[a]]; };
    markNav();
    if (act === "bottom-up") swap(draft.nav.bottom, i, i - 1);
    else if (act === "bottom-down") swap(draft.nav.bottom, i, i + 1);
    else if (act === "bottom-remove") draft.nav.bottom.splice(i, 1);
    else if (act === "bottom-add") {
      const k = body.querySelector("#nav-bottom-add")?.value;
      if (k && draft.nav.bottom.length < MOBILE_MAX_TABS && !draft.nav.bottom.includes(k)) draft.nav.bottom.push(k);
    }
    else if (act === "group-up") swap(draft.nav.groups, i, i - 1);
    else if (act === "group-down") swap(draft.nav.groups, i, i + 1);
    else if (act === "group-del") { draft.nav.groups.splice(i, 1); navTab = "bottom"; }
    else if (act === "group-add") { draft.nav.groups.push({ label: `Group ${draft.nav.groups.length + 1}`, keys: [] }); navTab = `g${draft.nav.groups.length - 1}`; }
    else if (act === "item-up") swap(draft.nav.groups[g].keys, i, i - 1);
    else if (act === "item-down") swap(draft.nav.groups[g].keys, i, i + 1);
    else if (act === "reset") { draft.nav = defaultNav(); draft.navDefault = true; }
    paint();
  }
  function moveItem(select) {
    const k = select.dataset.navMove;
    const from = Number(select.dataset.from);
    const target = select.value;
    if (!target) return;
    if (from >= 0) draft.nav.groups[from].keys = draft.nav.groups[from].keys.filter((x) => x !== k);
    if (target !== "more") {
      const to = Number(target);
      if (!draft.nav.groups[to].keys.includes(k)) draft.nav.groups[to].keys.push(k);
    }
    markNav();
    paint();
  }

  // ───── Locked settings ─────
  function lockRows() {
    const q = lockSearch.trim().toLowerCase();
    const sections = SHOP_FIELDS.map(([title, fields]) => ({
      title,
      rows: fields.filter(([k, l]) => !q || `${l} ${k} ${title}`.toLowerCase().includes(q)),
    })).filter((s) => s.rows.length);
    if (!sections.length) return `<p class="muted small">No setting matches "${esc(lockSearch)}".</p>`;
    return sections.map(({ title, rows }, si) => {
      const keys = rows.map(([k]) => k);
      const locked = keys.filter((k) => draft.access.lockedSettings.includes(k)).length;
      return `
        <details class="sa-fold" data-key="lock-${esc(title)}" ${q || si === 0 ? "open" : ""}>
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
              <label class="sa-switch"><input type="checkbox" data-lock="${esc(k)}" ${draft.access.lockedSettings.includes(k) ? "checked" : ""}><span></span></label>
            </div>`).join("")}
        </details>`;
    }).join("");
  }
  function locksHtml() {
    return `<section class="sa-panel">
      <p class="sa-label">A locked setting cannot be changed by anyone except you, and its field is hidden from them. Lock or unlock a whole section at once.</p>
      <input type="search" class="sa-search" data-lock-search placeholder="Search settings" value="${esc(lockSearch)}" />
      <div id="sa-lock-list">${lockRows()}</div></section>`;
  }

  // ───── Licence & client (these two forms save on their own button) ─────
  function licenceHtml() {
    const st = licenseState();
    const status = !st.set ? "No expiry date is set, so the licence never runs out."
      : st.expired ? `Expired on ${dmy(st.expiresOn)}. Only the screens below stay open to staff.`
      : `Valid until ${dmy(st.expiresOn)}, ${st.daysLeft} day${st.daysLeft === 1 ? "" : "s"} left.`;
    const keepable = [["reports", "Reports"], ["salesreports", "Sales reports"], ["dashboard", "Dashboard"], ["accounting", "Accounting"], ["aging", "Aging"], ["vat", "VAT"]];
    return `
      <section class="sa-panel">
        <p class="sa-status ${st.expired ? "bad" : st.set ? "good" : ""}">${esc(status)}</p>
        <form id="sa-lic" class="sa-form" novalidate>
          <label class="sa-field">Licence valid until <small>leave empty for no expiry</small>
            <input type="date" name="until" value="${esc(license.expiresOn || "")}"></label>
          <p class="sa-label">After expiry, staff can still open these screens (view only)</p>
          <div class="sa-chips">${keepable.map(([k, l]) => `<label class="sa-chip"><input type="checkbox" name="keep" value="${k}" ${license.keepPages.includes(k) ? "checked" : ""}><span>${esc(l)}</span></label>`).join("")}</div>
          <div class="form-actions"><button class="btn primary" type="submit">Save licence</button></div>
        </form>
      </section>
      <section class="sa-panel">
        <p class="sa-label">Client start date. The business date starts from this day, and days before it are not processed.</p>
        <form id="sa-start" class="sa-form" novalidate>
          <label class="sa-field">Operation start date <small>leave empty to start from the first record</small>
            <input type="date" name="start" value="${esc(settings.operationStart || "")}"></label>
          <div class="form-actions"><button class="btn primary" type="submit">Save start date</button></div>
        </form>
      </section>`;
  }
  function wireLicence() {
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
      paint();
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
      paint();
    });
  }

  // ───── Activity ─────
  async function paintActivity() {
    body.innerHTML = `<section class="sa-panel"><p class="sa-label">Loading recent changes…</p></section>`;
    const snap = await getDocs(query(collection(db, "superAdminLog"), orderBy("at", "desc"), limit(100))).catch(() => null);
    if (view !== "activity") return;
    const rows = (snap?.docs || []).map((d) => d.data()).slice(0, 100);
    body.innerHTML = `<section class="sa-panel">
      <p class="sa-label">Everything the super admin has changed. Only you can see this log.</p>
      ${rows.length ? rows.map((x) => `
        <div class="sa-row"><div><strong>${esc(x.action)}</strong><small>${esc(x.by || "")} · ${esc(x.at?.toDate ? x.at.toDate().toLocaleString() : "")}${x.details && Object.keys(x.details).length ? ` · ${esc(JSON.stringify(x.details).slice(0, 160))}` : ""}</small></div></div>`).join("")
        : `<p class="muted small">No changes recorded yet.</p>`}</section>`;
  }

  // ───── Staff profile flags (one-time repair) ─────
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

  // ───── Search (filters cards on the screen; the search box keeps its text) ─────
  function applySearch() {
    const q = searchText.trim().toLowerCase();
    body.querySelectorAll("details.sa-screen[data-text]").forEach((d) => {
      const match = !q || d.dataset.text.includes(q);
      d.hidden = !match;
      if (q && match) d.open = true;
    });
  }

  // ───── Saving ─────
  async function saveAll() {
    const btn = el.querySelector("#sa-save");
    const a = draft.access;
    const tabsOut = { ...a.tabs };
    // Function ticks: a page is closed in the database only when all its functions are unticked. "auto:" marks a page we closed ourselves.
    const pageTabs = {};
    for (const [k] of TABS) if (TAB_PAGE[k]) (pageTabs[TAB_PAGE[k]] ||= []).push(k);
    for (const [page, keys] of Object.entries(pageTabs)) {
      const allHidden = keys.every((k) => a.tabs["tab:" + k] === false);
      if (allHidden && a.tabs[page] !== false) { tabsOut[page] = false; tabsOut["auto:" + page] = true; }
      else if (!allHidden && a.tabs["auto:" + page] === true) { delete tabsOut[page]; delete tabsOut["auto:" + page]; }
    }
    const access = { tabs: tabsOut, denyActions: cleanDeny(a.denyActions), lockedSettings: [...a.lockedSettings], modulesOff: [...a.modulesOff] };
    const accessChanged = JSON.stringify(access) !== JSON.stringify(saved.access);
    const navChanged = JSON.stringify(draft.nav) !== JSON.stringify(saved.nav) || draft.navDefault !== saved.navDefault;
    if (!accessChanged && !navChanged) return;
    if (!(await confirmBox("Save these changes? They apply to every other staff member at their next start.", { title: "Save changes", confirmText: "Save" }))) return;
    btn.disabled = true;
    try {
      if (accessChanged) {
        await setDoc(doc(db, "settings", "adminAccess"), { ...access, updatedAt: serverTimestamp(), updatedBy: session.name || "" });
        Object.assign(adminAccess, structuredClone(access));
      }
      if (navChanged) {
        const bottom = draft.navDefault ? null : draft.nav.bottom.slice(0, MOBILE_MAX_TABS);
        const groups = draft.navDefault ? null : draft.nav.groups.filter((g) => g.label.trim()).map((g) => ({ label: g.label.trim(), keys: g.keys }));
        await setDoc(doc(db, "settings", "navigation"), { bottom, groups, updatedAt: serverTimestamp(), updatedBy: session.name || "" });
        Object.assign(navLayout, { bottom: bottom?.length ? bottom : null, groups: groups?.length ? groups : null });
      }
      await superLog("superadmin.save", {
        access: accessChanged, navigation: navChanged,
        modulesOff: access.modulesOff, lockedSettings: access.lockedSettings.length,
        refused: Object.fromEntries(Object.entries(access.denyActions).map(([k, v]) => [k, v.length])),
      });
      saved = savedState();
      draft = structuredClone(saved);
      if (navChanged) {
        toast("Saved. Reloading to apply the menu.", "success");
        setTimeout(() => location.reload(), 1200);
      } else {
        toast("Saved. Changes apply at each person's next start.", "success");
        paint();
      }
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  }

  // ───── Events (each listens once per open of the page) ─────
  listen("click", (e) => {
    const t = (sel) => e.target.closest?.(sel);
    if (t("[data-go]")) { view = t("[data-go]").dataset.go; return paint(); }
    if (t("[data-subtab]")) { screensSub = t("[data-subtab]").dataset.subtab; return paint(); }
    if (t("[data-navtab]")) { navTab = t("[data-navtab]").dataset.navtab; return paint(); }
    if (t("[data-nav]")) return handleNav(t("[data-nav]").dataset.nav, t("[data-nav]"));
    if (t("[data-lock-section]")) {
      const btn = t("[data-lock-section]");
      const keys = SETTINGS.filter((x) => x.section === btn.dataset.lockSection).map((x) => x.key);
      const on = btn.dataset.on === "1";
      draft.access.lockedSettings = on ? [...new Set([...draft.access.lockedSettings, ...keys])] : draft.access.lockedSettings.filter((x) => !keys.includes(x));
      return paint();
    }
    if (t("[data-bulk]")) {
      const btn = t("[data-bulk]");
      const s = cat.find((x) => x.page === btn.dataset.bulk);
      if (s) {
        const refuse = btn.dataset.on !== "1";
        const list = new Set(denied(s.page));
        s.acts.forEach((a) => (refuse ? list.add(a.key) : list.delete(a.key)));
        setDenied(s.page, [...list]);
      }
      return paint();
    }
    if (t("[data-repair]")) return repairStaffFlags();
    if (t("#sa-save")) return saveAll();
    if (t("#sa-discard")) { draft = structuredClone(saved); return paint(); }
  });
  listen("change", (e) => {
    const x = e.target;
    if (x.matches?.("input[data-mod]")) {
      const k = x.dataset.mod;
      draft.access.modulesOff = x.checked ? draft.access.modulesOff.filter((p) => p !== k) : [...new Set([...draft.access.modulesOff, k])];
      return paint();
    }
    if (x.matches?.("input[data-area]")) { draft.access.tabs[x.dataset.area] = x.checked; return paint(); }
    if (x.matches?.("input[data-tabtick]")) {
      const key = "tab:" + x.dataset.tabtick;
      if (x.checked) delete draft.access.tabs[key]; else draft.access.tabs[key] = false;
      return paint();
    }
    if (x.matches?.("input[data-dpage]")) {
      const list = new Set(denied(x.dataset.dpage));
      if (x.checked) list.delete(x.dataset.dact); else list.add(x.dataset.dact);
      setDenied(x.dataset.dpage, [...list]);
      return paint();
    }
    if (x.matches?.("input[data-lock]")) {
      const k = x.dataset.lock;
      draft.access.lockedSettings = x.checked ? [...new Set([...draft.access.lockedSettings, k])] : draft.access.lockedSettings.filter((y) => y !== k);
      return paint();
    }
    if (x.matches?.("select[data-navplace]")) return moveScreen(x.dataset.navplace, x.value);
    if (x.matches?.("select[data-nav-move]")) return moveItem(x);
  });
  listen("input", (e) => {
    const x = e.target;
    if (x.matches?.("input[data-navlabel]")) {
      draft.nav.groups[Number(x.dataset.navlabel)].label = x.value;
      markNav();
      bar.hidden = !isDirty();
      return;
    }
    if (x.id === "sa-search") { searchText = x.value; return applySearch(); }
    if (x.matches?.("input[data-lock-search]")) {
      lockSearch = x.value;
      const list = body.querySelector("#sa-lock-list");
      if (list) list.innerHTML = lockRows();
    }
  });

  function setDenied(page, list) {
    if (list.length) draft.access.denyActions[page] = list;
    else delete draft.access.denyActions[page];
  }

  paint();
}
