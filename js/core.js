import { shopZone, dateIn, minutesIn, shiftISO, stampIn } from "./timezones.js";
import { DEFAULT_EMAIL_FOOTER, DEFAULT_OTP_MINUTES } from "./email-defaults.js";
import { db, doc, getDoc, getDocs, setDoc, addDoc, collection, query, where, serverTimestamp, sessionId } from "./firebase.js";
import { RECORD_WINDOW_DAYS } from "./business-date.js";
import { businessDateFrom, clampToStart, isDay, clockBusinessDate } from "./business-date.js";

/* ───────────────────────── admin-editable settings ─────────────────────────
   Defaults live here. The admin overrides them in Firestore
   (settings/general and settings/roles) from Administration → Settings.   */

export const DEFAULT_SETTINGS = {
  // Automatic night run: when on, the business date changes at this time and the previous day is closed then.
  nightRunEnabled: false,
  nightRunTime: "02:00",
  // Operation start date (yyyy-mm-dd): the business starts on this day. Empty means no start date.
  operationStart: "",
  shopName: "My Pharmacy",
  shopAddress: "",
  shopPhone: "",
  taxNumber: "",
  currency: "QAR",
  defaultVatRate: 0,
  invoicePrefix: "INV",
  purchasePrefix: "PUR",
  receiptFooter: "Thank you for your visit. Get well soon!",
  emailFooter: DEFAULT_EMAIL_FOOTER,
  otpExpiryMinutes: DEFAULT_OTP_MINUTES,
  expiryWarnDays: 60,
  expiryDayOptions: [30, 60, 90, 180],
  defaultReorderLevel: 10,
  maxDiscountPct: 100,
  allowCreditSales: true,
  allowPriceChange: true,
  menuStyle: "classic",
  // Sidebar logo style: glow, spin, shine or float.
  logoStyle: "glow",
  // Mobile recharge and wallet cash-in/out buttons on the sale screen. Off unless a shop turns them on.
  posServiceButtons: false,
  // Two sale-screen buttons. They show only when both are on; each shows the products of its categories.
  posTab1Active: false, posTab1Label: "Medicine", posTab1Categories: "",
  posTab2Active: false, posTab2Label: "Others", posTab2Categories: "",
  floatWarnAmount: 1000,
  // Sign out after this many minutes with no activity. 0 = never.
  sessionTimeoutMinutes: 0,
  walletProviders: ["bKash", "Nagad", "Rocket"],
  // Service fee rules. mode "percent" = % of the amount, "flat" = fixed amount. min/max 0 = no limit.
  serviceFees: {
    recharge: { mode: "percent", value: 0, min: 0, max: 0 },
    cashin: { mode: "flat", value: 0, min: 0, max: 0 },
    cashout: { mode: "percent", value: 0, min: 0, max: 0 },
  },
  rechargeOperators: ["Grameenphone", "Robi", "Banglalink", "Airtel", "Teletalk"],
  categories: ["Medicines", "OTC", "Cosmetics", "Baby care", "Medical devices", "General"],
  units: ["Pack", "Strip", "Bottle", "Box", "Piece"],
  paymentMethods: [
    { key: "cash", label: "Cash", account: "1000", credit: false },
    { key: "card", label: "Card", account: "1010", credit: false },
    { key: "credit", label: "On account", account: "1100", credit: true },
  ],
  writeOffReasons: ["Expired", "Damaged", "Lost / theft", "Counting error", "Other"],
};

export const settings = structuredClone(DEFAULT_SETTINGS);
// WhatsApp state read from settings/whatsapp at start-up: the menu shows the page only when enabled.
export const whatsapp = { enabled: false, active: false, cfg: {} };

// A reload keeps the page the person is on: the address is remembered and the app returns to it after signing in again.
const RETURN_KEY = "medipos.returnTo";
export function reloadKeepingPage(delay = 0) {
  try { sessionStorage.setItem(RETURN_KEY, location.hash); } catch { /* storage unavailable: the reload goes to the dashboard */ }
  setTimeout(() => location.reload(), delay);
}
/** Returns the page to go back to after a reload, and forgets it. */
export function takeReturnPage() {
  try {
    const h = sessionStorage.getItem(RETURN_KEY) || "";
    sessionStorage.removeItem(RETURN_KEY);
    return h;
  } catch {
    return "";
  }
}

/** The whole app uses Times New Roman. Bangla screens keep their Bangla font (see i18n.js). */
export function applyAppFont() {
  if (document.documentElement.dataset.lang === "bn") return;
  document.documentElement.style.setProperty("--app-font", '"Times New Roman", Times, serif');
}

// Areas a role can change data in. The database (firestore.rules) enforces these;
// the screens only mirror them so people are not shown buttons that would fail.
export const WRITE_AREAS = ["pos", "inventory", "purchasing", "partners", "accounting"];

// Administration is split into one screen per area, so each can be ticked in the matrix.
export const ADMIN_PAGES = ["admin-staff", "admin-settings", "admin-lists", "admin-discounts", "admin-roles", "admin-branding", "admin-email", "admin-reports", "admin-backup", "admin-integrations", "admin-audit", "admin-reset"];
export const DEFAULT_ROLES = {
  admin:       { label: "Property admin", pages: ["dashboard", "pos", "bills", "shift", "returns", "inventory", "purchasing", "partners", "accounting", "reports", "whatsapp", "phonebook", "reorder", "expiryactions", "aging", "vat", "alerts", "staffsessions", "deliveries", "approvals", "livetoday", "branches", "refill", "cyclecount", "admin", ...ADMIN_PAGES], write: [...WRITE_AREAS] },
  pharmacist:  { label: "Pharmacist",    pages: ["dashboard", "pos", "bills", "shift", "returns", "inventory", "reorder", "expiryactions", "purchasing", "partners", "reports", "whatsapp", "deliveries", "livetoday", "refill", "cyclecount", "phonebook"], write: ["pos", "inventory", "purchasing", "partners"] },
  cashier:     { label: "Cashier",       pages: ["dashboard", "pos", "bills", "shift", "returns", "partners", "phonebook"], write: ["pos", "partners"] },
  storekeeper: { label: "Storekeeper",   pages: ["inventory", "cyclecount", "purchasing", "partners", "phonebook"], write: ["inventory", "purchasing"] },
  accountant:  { label: "Accountant",    pages: ["dashboard", "accounting", "reports", "aging", "vat", "purchasing", "partners", "phonebook", "approvals"], write: ["accounting"] },
};

// Every screen the Administrator gets, always: the built-in list, the screens that were added later, and all of Administration.
// Nothing saved for the admin (a role matrix or a personal access list) can take these away.
export const ADMIN_SCREENS = [...new Set([...DEFAULT_ROLES.admin.pages, "import", "activity", "prescriptions", "salesreports", "nightclose", ...ADMIN_PAGES])];

// Filled by loadSettings() from settings/roles in Firestore; edited by the admin.
export const roles = {};

export const session = { uid: null, name: "", email: "", role: null, access: null, branch: "", superAdmin: false };
// Licence (settings/license, readable before sign-in, so the loading screens can show it) and the Administration areas the
// super admin has switched off for property admin (settings/adminAccess). Super admin is never restricted.
export const license = { expiresAtMs: 0, expiresOn: "", keepPages: ["reports", "salesreports"], loaded: false };
// tabs: Administration areas switched off for property admin (false). denyActions: buttons refused to property admin,
// by screen. lockedSettings: settings fields property admin may not change. modulesOff: modules switched off for the shop.
export const adminAccess = { tabs: {}, denyActions: {}, lockedSettings: [], modulesOff: [] };
// The phone bottom bar (bottom: screen keys in order, null = the default) and the sidebar groups (groups: { label, keys }[], null = the default).
// Set by the super admin in Navigation (settings/navigation). Everyone sees the same arrangement.
export const navLayout = { bottom: null, groups: null };
// Staff profiles for the screens. Everyone except the super admin asks only for profiles marked superAdmin == false,
// so the super admin's profile is not returned to them at all (the rules check the same condition).
export const staffQuery = (...constraints) => (session.superAdmin
  ? query(collection(db, "users"), ...constraints)
  : query(collection(db, "users"), where("superAdmin", "==", false), ...constraints));
export const licenseState = (now = Date.now()) => {
  const ms = license.expiresAtMs || 0;
  if (!ms) return { set: false, expired: false, daysLeft: null, expiresOn: "" };
  return { set: true, expired: now > ms, daysLeft: Math.ceil((ms - now) / 86400000), expiresOn: license.expiresOn };
};
// True when this person may not open the page because the licence has expired (super admin and kept screens excepted).
export const licenseBlocks = (page) => licenseState().expired && !session.superAdmin && !license.keepPages.includes(page);
// Property admin may open an Administration area unless the super admin switched it off.
export const adminTabAllowed = (page) => session.superAdmin || adminAccess.tabs?.[page] !== false;
export async function loadLicense() {
  const snap = await getDoc(doc(db, "settings", "license")).catch(() => null);
  const d = snap?.exists() ? snap.data() : {};
  license.expiresAtMs = Number(d.expiresAtMs) || 0;
  license.expiresOn = typeof d.expiresOn === "string" ? d.expiresOn : "";
  license.keepPages = Array.isArray(d.keepPages) ? d.keepPages : ["reports", "salesreports"];
  license.loaded = true;
  return license;
}
// A person's own screens and areas (set by an administrator) replace the role's lists; null means the role's lists apply.
// The super admin role name ("superadmin") is a label. Its power comes only from the superAdmin flag, set in the console.
export const SUPER_ROLE = "superadmin";
// The super admin's label, saved in settings/roles under superadmin. Empty until saved there.
export let superLabel = "";
// Full access: the admin role, or the super admin flag whatever the role name says.
export const fullAccess = () => session.role === "admin" || session.superAdmin === true;
// The name shown for a role: from the saved roles, else the super admin label.
// Names come only from the database (settings/roles). Until a name is saved, the key itself is shown.
export const roleLabel = (k) => (k === SUPER_ROLE ? superLabel || SUPER_ROLE : roles[k]?.label || k || "");
export const effectivePages = () => fullAccess() ? ADMIN_SCREENS : (session.access?.pages ?? roles[session.role]?.pages ?? []);
export const effectiveWrite = () => fullAccess() ? [...WRITE_AREAS] : (session.access?.write ?? roles[session.role]?.write ?? []);

export const can = (page) => fullAccess() || (!!session.role && effectivePages().includes(page));
export const canWrite = (area) => fullAccess() || (!!session.role && effectiveWrite().includes(area));

/* Per-screen actions: view, add, edit, delete, print. Matches the rules: add/edit/delete follow the screen's data area. */
export const ACTIONS = ["view", "add", "edit", "delete", "print", "close"];
export const AREA_OF_PAGE = { pos: "pos", inventory: "inventory", purchasing: "purchasing", partners: "partners", accounting: "accounting" };
// Actions a screen without a data area can still take. Returns can be deleted by whoever is given Delete on Returns.
export const EXTRA_ACTS = {
  returns: ["delete"], prescriptions: ["delete"], whatsapp: ["add"],
  "admin-staff": ["add", "edit", "delete"], "admin-settings": ["edit"], "admin-lists": ["edit"], "admin-discounts": ["add", "edit", "delete"],
  "admin-roles": ["edit"], "admin-branding": ["edit"], "admin-email": ["edit"], "admin-reports": ["edit"], "admin-backup": ["edit"],
  "admin-integrations": ["edit"], "admin-reset": ["delete"],
};
// Buttons that have their own permission. Each is checked in the database on the write it makes, and the screen shows the button only when allowed.
export const BUTTONS = {
  nightclose: [
    { key: "closeDay", label: "Close a day" },
    { key: "reopenDay", label: "Reopen a closed day" },
  ],
  pos: [
    { key: "discount", label: "Apply discount" },
    { key: "walletCashIn", label: "Wallet cash-in" },
    { key: "walletCashOut", label: "Wallet cash-out" },
    { key: "recharge", label: "Mobile recharge" },
    { key: "void", label: "Void bill" },
    { key: "openShift", label: "Open cash shift" },
    { key: "closeShift", label: "Close cash shift" },
    { key: "openDrawer", label: "Open cash drawer" },
    { key: "deleteShift", label: "Delete shift record" },
    { key: "deleteSale", label: "Delete sale record" },
    { key: "reopenSale", label: "Reopen sale" },
  ],
  returns: [
    { key: "returnItems", label: "Return items" },
    { key: "voidItems", label: "Void selected items" },
    { key: "voidSale", label: "Void whole sale" },
  ],
  inventory: [
    { key: "newProduct", label: "New product" },
    { key: "editProduct", label: "Edit product" },
    { key: "stockMove", label: "Stock in / out" },
    { key: "deactivate", label: "Deactivate or reactivate product" },
    { key: "purgeProduct", label: "Delete product permanently" },
    { key: "importProducts", label: "Import products" },
    { key: "editOrder", label: "Change order list" },
  ],
  purchasing: [
    { key: "newPurchase", label: "Post purchase" },
    { key: "payBill", label: "Pay supplier bill" },
  ],
  partners: [
    { key: "newPartner", label: "Add customer or supplier" },
    { key: "editPartner", label: "Edit customer or supplier" },
    { key: "deletePartner", label: "Delete customer or supplier" },
    { key: "settleBalance", label: "Receive or pay balance" },
  ],
  cyclecount: [{ key: "postCount", label: "Post count differences" }],
  expiryactions: [{ key: "writeOffExpired", label: "Write off expired stock" }],
  reorder: [{ key: "addToOrder", label: "Add to order list" }],
  refill: [{ key: "sendReminders", label: "Send refill reminders" }],
  whatsapp: [
    { key: "sendMessage", label: "Send message" },
    { key: "broadcast", label: "Send broadcast" },
  ],
  phonebook: [
    { key: "addNumber", label: "Add number" },
    { key: "editNumber", label: "Edit number" },
    { key: "deleteNumber", label: "Delete number" },
  ],
};
export const BUTTON_LABEL = Object.fromEntries(Object.values(BUTTONS).flat().map((b) => [b.key, b.label]));
const buttonKeysOf = (page) => (BUTTONS[page] || []).map((b) => b.key);
// True when the matrix shows a tick box for this screen and action.
export const actOn = (page, act) => act === "view" || act === "print" || !!AREA_OF_PAGE[page] || (EXTRA_ACTS[page] || []).includes(act) || buttonKeysOf(page).includes(act);
// Turns older screen and area lists into actions. Viewing and printing follow the screen; add, edit and delete follow its data area.
export function actionsFromLists(pages = [], write = []) {
  const out = {};
  for (const p of pages) {
    const acts = ["view", "print"];
    if (AREA_OF_PAGE[p] && write.includes(AREA_OF_PAGE[p])) acts.push("add", "edit", "delete");
    // Older roles saved without button permissions keep what they had: whoever could sell gets the sell buttons.
    if (buttonKeysOf(p).length && (!AREA_OF_PAGE[p] || write.includes(AREA_OF_PAGE[p]))) acts.push(...buttonKeysOf(p));
    out[p] = acts;
  }
  return out;
}
// A person's own actions win; otherwise the role's actions; otherwise the older lists.
export const effectiveActions = () => fullAccess()
  ? actionsFromLists(ADMIN_SCREENS, WRITE_AREAS)
  : session.access
  ? (session.access.actions ?? actionsFromLists(session.access.pages || [], session.access.write || []))
  : (roles[session.role]?.actions ?? actionsFromLists(effectivePages(), effectiveWrite()));
/** Hides every button marked data-needs="screen:action" that this person may not use. Run after a page is drawn. */
export function gateButtons(root) {
  root.querySelectorAll("[data-needs]").forEach((el) => {
    const [page, act] = el.dataset.needs.split(":");
    if (!canAct(page, act)) el.hidden = true;
  });
}

// A module switched off for the shop: nothing is added, edited or deleted in it (its data stays readable). The super admin is not limited.
export const moduleOff = (page) => !session.superAdmin && (adminAccess.modulesOff || []).includes(page);
export const moduleBlocks = (page, act) => moduleOff(page) && act !== "view";
// A button refused to property admin by the super admin. Cashiers and other roles are not affected by this list.
export const adminDenied = (page, act) => session.role === "admin" && !session.superAdmin && (adminAccess.denyActions?.[page] || []).includes(act);
// Property admin (the admin role without the super admin flag) is restricted by the super admin's switches.
export const restrictedFor = () => session.role === "admin" && !session.superAdmin;
// A screen the super admin has switched off, or an Administration area switched off, that property admin must not see at all.
export const hiddenFromViewer = (page) => restrictedFor() && (moduleOff(page) || (page.startsWith("admin-") && !adminTabAllowed(page)));
export const canAct = (page, act) => !moduleBlocks(page, act) && !adminDenied(page, act)
  && (fullAccess() || (!!session.role && (effectiveActions()[page] || []).includes(act)));

// A saved role: its per-screen actions when the admin set them, otherwise the older screen and area lists.
const DATA_ACTS = ["add", "edit", "delete"];
function roleFromSaved(s, key) {
  const label = s.label || key;
  if (s.actions && typeof s.actions === "object") {
    const actions = {};
    for (const p of Object.keys(s.actions)) {
      if (Array.isArray(s.actions[p]) && s.actions[p].includes("view")) actions[p] = s.actions[p].filter((a) => ACTIONS.includes(a) || buttonKeysOf(p).includes(a));
    }
    const pages = Object.keys(actions);
    const write = [...new Set(Object.keys(AREA_OF_PAGE).filter((p) => (actions[p] || []).some((a) => DATA_ACTS.includes(a))).map((p) => AREA_OF_PAGE[p]))];
    return { label, pages, write, actions };
  }
  const pages = Array.isArray(s.pages) ? s.pages : [];
  const write = Array.isArray(s.write) ? s.write : [];
  return { label, pages, write, actions: actionsFromLists(pages, write) };
}

/** Waits for a network call, but gives up after `ms`, so a weak or offline connection cannot leave a screen stuck. */
export function withTimeout(promise, ms = 15000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("The connection is slow or offline. Check your internet and try again."), { timeout: true })), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Loads shop settings and role permissions from Firestore, merged over the defaults. */
export async function loadSettings() {
  // The three settings documents are read together, so start-up waits for one round trip, not three.
  const [g, w, r, a, nv] = await Promise.all([
    getDoc(doc(db, "settings", "general")),
    getDoc(doc(db, "settings", "whatsapp")).catch(() => null),
    getDoc(doc(db, "settings", "roles")),
    getDoc(doc(db, "settings", "adminAccess")).catch(() => null),
    getDoc(doc(db, "settings", "navigation")).catch(() => null),
  ]);
  // Helpers come first: they are used below, and a const used before its line throws and stops start-up.
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? { ...v } : {});
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  const nav = nv?.exists() ? nv.data() : {};
  const groupsIn = Array.isArray(nav.groups) ? nav.groups.filter((x) => x && typeof x.label === "string" && Array.isArray(x.keys)).map((x) => ({ label: x.label, keys: list(x.keys) })) : null;
  Object.assign(navLayout, { bottom: Array.isArray(nav.bottom) ? list(nav.bottom) : null, groups: groupsIn?.length ? groupsIn : null });
  const ad = a?.exists() ? a.data() : {};
  Object.assign(adminAccess, { tabs: obj(ad.tabs), denyActions: obj(ad.denyActions), lockedSettings: list(ad.lockedSettings), modulesOff: list(ad.modulesOff) });
  Object.assign(settings, structuredClone(DEFAULT_SETTINGS), g.exists() ? g.data() : {});
  applyAppFont();
  const wd = w?.exists() ? w.data() : {};
  whatsapp.enabled = wd.enabled === true;
  whatsapp.active = wd.active === true;
  whatsapp.cfg = wd;
  const saved = r.exists() ? r.data() : {};
  // Every role in the database is loaded, including roles the admin created.
  // Once roles are saved, the database is the only list: a role the admin deleted stays deleted.
  // Only what is saved in the database is listed. The admin key is always loaded, because sign-in and the rules need it.
  superLabel = typeof saved[SUPER_ROLE]?.label === "string" ? saved[SUPER_ROLE].label : "";
  const keys = new Set(["admin", ...Object.keys(saved).filter((k) => k !== SUPER_ROLE)]);
  for (const key of Object.keys(roles)) if (!keys.has(key)) delete roles[key];
  for (const key of keys) {
    // Mirror the database exactly; the rules deny anything not listed there.
    // Admins always keep everything (the rules do the same).
    const s = saved[key] || {};
    roles[key] = key === "admin"
      ? { label: s.label || key, pages: [...DEFAULT_ROLES.admin.pages], write: [...WRITE_AREAS], actions: actionsFromLists(DEFAULT_ROLES.admin.pages, WRITE_AREAS) }
      : roleFromSaved(s, key);
  }
  // The cash shift page goes with the sale screen, so anyone who can sell can open and close the shift.
  // The same goes for the new screens: the import page follows stock access; prescriptions follow the sale screen.
  for (const key of Object.keys(roles)) {
    const pages = roles[key].pages || [];
    const add = [];
    if (pages.includes("pos") && !pages.includes("shift")) add.push("shift");
    if (pages.includes("pos") && !pages.includes("prescriptions")) add.push("prescriptions");
    if (pages.includes("pos") && !pages.includes("bills")) add.push("bills");
    if (pages.includes("inventory") && !pages.includes("import")) add.push("import");
    // Administration: a role that had the whole screen gets each area; a role with an area gets the Administration screen.
    if (pages.includes("admin") && !pages.some((p) => p.startsWith("admin-"))) add.push(...ADMIN_PAGES);
    if (pages.some((p) => p.startsWith("admin-")) && !pages.includes("admin")) add.push("admin");
    if (add.length) roles[key].pages = [...pages, ...add];
    if (roles[key].actions) for (const p of add) if (p.startsWith("admin-") && roles[key].actions.admin) roles[key].actions[p] = [...roles[key].actions.admin];
    // A saved role with its own per-screen actions gets Bills with the same actions as the sale screen.
    if (roles[key].actions && !roles[key].actions.bills && roles[key].actions.pos) roles[key].actions.bills = [...roles[key].actions.pos];
  }
  fmtCache = null;
  return r.exists();
}

/* ───────────────────────── accounting constants ───────────────────────── */

export const ACCOUNTS = {
  CASH: "1000", BANK: "1010", AR: "1100", INVENTORY: "1200", VAT_INPUT: "1300",
  AP: "2000", VAT_PAYABLE: "2100", EQUITY: "3000", SALES: "4000", COGS: "5000",
  OTHER_EXPENSE: "6900", WALLET_FLOAT: "1020", SERVICE_COMMISSION: "4100",
};

export const DEFAULT_ACCOUNTS = [
  { code: "1000", name: "Cash on Hand", type: "asset" },
  { code: "1010", name: "Bank Account", type: "asset" },
  { code: "1020", name: "Mobile wallet float (bKash, Nagad…)", type: "asset" },
  { code: "1100", name: "Accounts Receivable (Customers)", type: "asset" },
  { code: "1200", name: "Inventory (Medicines & Goods)", type: "asset" },
  { code: "1300", name: "VAT Input (Recoverable)", type: "asset" },
  { code: "2000", name: "Accounts Payable (Suppliers)", type: "liability" },
  { code: "2100", name: "VAT Payable", type: "liability" },
  { code: "3000", name: "Owner's Equity", type: "equity" },
  { code: "4000", name: "Sales Revenue", type: "revenue" },
  { code: "4100", name: "Service commission income", type: "revenue" },
  { code: "5000", name: "Cost of Goods Sold", type: "expense" },
  { code: "6100", name: "Salaries & Wages", type: "expense" },
  { code: "6200", name: "Rent", type: "expense" },
  { code: "6300", name: "Utilities", type: "expense" },
  { code: "6400", name: "Maintenance", type: "expense" },
  { code: "6900", name: "Other Expenses / Stock Write-off", type: "expense" },
];

export const PURCHASE_PAYMENT_ACCOUNT = { cash: ACCOUNTS.CASH, bank: ACCOUNTS.BANK, credit: ACCOUNTS.AP };

// Active accounts take new postings. Inactive and closed accounts keep their history, but cannot be picked or posted to.
export const ACCOUNT_STATUSES = [["active", "Active"], ["inactive", "Inactive"], ["closed", "Closed"]];
export const isPostable = (a) => !a.status || a.status === "active";
export const statusLabel = (a) => (isPostable(a) ? "" : ACCOUNT_STATUSES.find(([v]) => v === a.status)?.[1] || "Inactive");

/* ───────────────────────── formatting & dates ───────────────────────── */

let fmtCache = null;
// The symbol set in Settings wins. Otherwise the currency code is used (e.g. "BDT 1,250.00").
export function money(n) {
  const value = Number(n) || 0;
  const symbol = String(settings.currencySymbol || "").trim();
  if (symbol) {
    const num = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(value));
    return `${value < 0 ? "-" : ""}${symbol} ${num}`;
  }
  if (!fmtCache) {
    try {
      fmtCache = new Intl.NumberFormat(undefined, { style: "currency", currency: settings.currency, minimumFractionDigits: 2 });
    } catch {
      fmtCache = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2 });
    }
  }
  return fmtCache.format(value);
}
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
/** The colour tone of a KPI tile, worked out from its label so tiles with the same meaning match on every page. */
export function kpiTone(label = "") {
  const t = String(label).toLowerCase();
  if (/overdue|owe suppliers/.test(t)) return "alert";
  if (/low-stock|low stock|expir/.test(t)) return "stock";
  if (/expense/.test(t)) return "expense";
  if (/on order/.test(t)) return "brand";
  if (/sold|sales|bills? today|average bill|stock value|today.s revenue/.test(t)) return "sales";
  if (/cash|bank|wallet|revenue|profit|customers owe|owe you|money|gross/.test(t)) return "money";
  return "brand";
}

/** A short card that says what a page shows and why it may be empty, so a blank page does not look broken. */
export const emptyNote = (title, text) => `<div class="empty-note"><strong>${esc(title)}</strong><p class="muted small">${esc(text)}</p></div>`;

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** The shop's time zone (from its country), with the device zone only as a last resort. */
export const shopZoneNow = (cfg = settings) => shopZone(cfg, Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
// The business date: the calendar date in the shop's time zone, but until the night run time it is still the previous day.
/** End of day records (date to status) from the live watch. Null when they are not loaded or cannot be read. */
let dayStatus = null;
export function setDayRecords(map) { dayStatus = map && map.size ? map : null; }

const runMinutesFor = (cfg) => {
  const m = /^(\d{2}):(\d{2})$/.exec(String(cfg?.nightRunTime || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : 120;
};

/** The business date: the day still open for sales. Follows the end of day records; the clock is the fallback. */
export function businessDate(now = new Date(), cfg = settings) {
  const zone = shopZoneNow(cfg);
  const fromRecords = dayStatus ? businessDateFrom(dayStatus, cfg?.operationStart) : null;
  if (fromRecords) return clampToStart(fromRecords, cfg?.operationStart);
  // No day closed since the operation start date: the start date is still the business date.
  if (isDay(cfg?.operationStart)) return cfg.operationStart;
  const calendar = dateIn(now, zone);
  return clampToStart(clockBusinessDate(calendar, minutesIn(now, zone), runMinutesFor(cfg), !!cfg?.nightRunEnabled), cfg?.operationStart);
}
/** The actual date on this device (the system or computer date). */
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
export const calendarToday = () => dateIn(new Date(), deviceZone());
/** Reads the end of day records once, before the first screen is drawn, so the business date is right from the start. */
export async function loadDayRecords() {
  const snap = await getDocs(query(collection(db, "nightCloses"), where("date", ">=", shiftISO(calendarToday(), -RECORD_WINDOW_DAYS)))).catch(() => null);
  if (!snap) return false;
  const map = new Map();
  snap.forEach((d) => map.set(d.id, d.data().status));
  setDayRecords(map);
  return true;
}
/** Set when the calendar is ahead of the business date and the night run time has passed (or the night run is off). */
export function endOfDayPending(now = new Date(), cfg = settings) {
  const zone = shopZoneNow(cfg);
  const calendar = dateIn(now, deviceZone());
  const business = businessDate(now, cfg);
  if (business >= calendar) return null;
  if (cfg?.nightRunEnabled && minutesIn(now, zone) < runMinutesFor(cfg)) return null;
  return { business, calendar };
}
export const todayISO = () => businessDate(new Date());
/** "2026-01-01" shown as "01.01.26". */
export const dmy = (iso) => { const [y, m, d] = String(iso || "").split("-"); return y ? `${d}.${m}.${y.slice(2)}` : ""; };
/** A Firestore timestamp's date in the shop's own clock, as "2026-12-14". */
export const localDateOf = (ts) => dateIn(ts?.toDate ? ts.toDate() : new Date(ts), shopZoneNow());
/** Now, in the shop's own clock, as "2026-12-14 04:20". (toISOString would show UTC, three hours behind Qatar.) */
export const nowStamp = () => `${todayISO()} ${stampIn(new Date(), shopZoneNow()).slice(11)}`;
export const daysAgoISO = (n) => shiftISO(dateIn(new Date(), shopZoneNow()), -n);
export const daysFromNowISO = (n) => daysAgoISO(-n);
export const monthStartISO = () => todayISO().slice(0, 8) + "01";
export const fmtDateTime = (ts) => {
  const d = ts?.toDate ? ts.toDate() : ts ? new Date(ts) : null;
  return d ? d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", hourCycle: "h23" }) : "—";
};

/* ───────────────────────── icons ───────────────────────── */

const ICONS = {
  bell: '<path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 01-3.4 0"/>',
  dashboard: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>',
  pos: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  cart: '<circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 002 1.6h9.7a2 2 0 002-1.6L23 6H6"/>',
  inventory: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/>',
  purchase: '<path d="M3 3h2l2.4 12.4a2 2 0 002 1.6h7.7a2 2 0 002-1.5L21 7H6"/><circle cx="9" cy="20" r="1"/><circle cx="18" cy="20" r="1"/>',
  partners: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0114 0M16 4a4 4 0 010 8M22 21a7 7 0 00-5-6.7"/>',
  accounting: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h8M8 15h5"/>',
  reports: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  admin: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  logout: '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>',
  alert: '<path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  print: '<path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><path d="M6 14h12v8H6z"/>',
  sync: '<path d="M21 12a9 9 0 01-15.5 6.2L3 16M3 12a9 9 0 0115.5-6.2L21 8M21 3v5h-5M3 21v-5h5"/>',
  download: '<path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  moon: '<path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 6l-10 7L2 6"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M10.9 12.1L21 2M18 5l3 3M15 8l3 3"/>',
  eye: '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
  eyeOff: '<path d="M17.9 17.9A10.7 10.7 0 0112 19c-7 0-11-7-11-7a19.8 19.8 0 014.2-5.1M9.9 5.1A10.4 10.4 0 0112 5c7 0 11 7 11 7a19.5 19.5 0 01-2.2 3.2M1 1l22 22"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  upload: '<path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
  whatsapp: '<path fill="currentColor" stroke="none" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/>',
  userPlus: '<path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  cash: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9.5v.01M18 14.5v.01"/>',
  currency: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9.5v.01M18 14.5v.01"/>',
  tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  label: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  receipt: '<path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6M9 15h4"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.4 3.2-5.5 6.5-5.5s5.9 2.1 6.5 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.6c2.6.2 4.4 2 5 4.4"/>',
  wallet: '<path d="M3 7h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 7V6a2 2 0 0 1 2-2h11"/><circle cx="16.5" cy="13" r="1.2"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="16" rx="2"/><path d="M3 9.5h18M8 3v3M16 3v3"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  refresh: '<path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.5 9a9 9 0 0114.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0020.5 15"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>',
  arrowLeft: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  building: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 9h1M9 13h1M9 17h1M14 9h1M14 13h1M14 17h1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  pill: '<path d="M10.5 3.5a5 5 0 017 7l-7 7a5 5 0 01-7-7z"/><path d="M8 8l8 8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  history: '<path d="M3 12a9 9 0 109-9 9.7 9.7 0 00-6.7 2.7L3 8"/><path d="M3 3v5h5M12 7v5l3 3"/>',
  truck: '<path d="M1 3h15v13H1zM16 8h4l3 3v5h-7z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
  phone: '<path d="M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1 1 .4 1.9.7 2.8a2 2 0 01-.5 2.1L8 9.9a16 16 0 006 6l1.3-1.3a2 2 0 012.1-.4c.9.3 1.8.6 2.8.7a2 2 0 011.7 2z"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
};

export const icon = (name, cls = "") =>
  `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

/* ───────────────────────── UI helpers ───────────────────────── */

export function toast(message, type = "info") {
  const host = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(type === "error" ? "alert" : "check")}<span>${esc(message)}</span>`;
  host.appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 300); }, 3200);
}

/** Shows a message under the named field of a form, focuses the field and clears the message when the field changes. */
export function fieldError(form, name, message) {
  const input = form.querySelector(`[name="${name}"]`);
  if (!input) return toast(message, "error");
  const label = input.closest("label") || input.parentElement;
  label.querySelectorAll(".field-err").forEach((n) => n.remove());
  const p = document.createElement("p");
  p.className = "field-err";
  p.setAttribute("role", "alert");
  p.innerHTML = `${icon("alert")}<span>${esc(message)}</span>`;
  label.appendChild(p);
  input.setAttribute("aria-invalid", "true");
  input.focus();
  const clear = () => {
    p.remove();
    input.removeAttribute("aria-invalid");
    input.removeEventListener("input", clear);
    input.removeEventListener("change", clear);
  };
  input.addEventListener("input", clear);
  input.addEventListener("change", clear);
}

/** The icon shown in a modal's header, from its title. */
export function modalIcon(title = "") {
  const t = String(title).toLowerCase();
  const rules = [
    [/cash|pay|tender|float|receive|expense|recharge|wallet|cash-in|cash-out/, "cash"],
    [/discount|percent|%/, "tag"],
    [/bill|void|invoice|receipt|check|sale/, "receipt"],
    [/voucher|journal|reverse|entry|ledger|account|chart|coa/, "accounting"],
    [/product|stock|item|inventory|scan|barcode|sku|adjust/, "box"],
    [/customer|supplier|partner|staff|access|user|password|member/, "users"],
    [/order list|purchase|order/, "cart"],
    [/date|period|report/, "calendar"],
    [/sheet|email|setting|admin|logo|template|categor|expense categ|numbering/, "settings"],
  ];
  const hit = rules.find(([re]) => re.test(t));
  return hit ? hit[1] : "file";
}

export function openModal(title, html, onMount, opts = {}) {
  const host = document.getElementById("modal-root");
  const layer = document.createElement("div");
  layer.innerHTML = `
    <div class="modal-backdrop${opts.center ? " modal-center" : ""}${opts.dialog ? " modal-dialog" : ""}">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <header><h3>${icon(opts.icon || modalIcon(title), "mh-ico")}<span>${esc(title)}</span></h3>
          <button class="icon-btn sm" type="button" data-close aria-label="Close">${icon("x")}</button>
        </header>
        <div class="modal-body">${html}</div>
      </div>
    </div>`;
  const backdrop = layer.firstElementChild;
  // A dialog opened from another dialog (stack: true) sits on top of it; otherwise it replaces what is open.
  if (opts.stack) host.appendChild(backdrop);
  else host.replaceChildren(backdrop);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.classList.add("closing");
    setTimeout(() => backdrop.remove(), 180);
  };
  // Anchored popover (desktop): the panel opens beside the control that called it, not in the middle of the screen.
  if (opts.anchor && opts.anchor.isConnected) {
    const r = opts.anchor.getBoundingClientRect();
    const m = backdrop.querySelector(".modal");
    backdrop.classList.add("modal-anchored");
    if (opts.anchor.closest(".sidebar")) {
      m.style.left = `${r.right + 10}px`;
      m.style.bottom = `${window.innerHeight - r.bottom}px`;
    } else {
      m.style.right = `${Math.max(12, window.innerWidth - r.right)}px`;
      m.style.top = `${r.bottom + 10}px`;
    }
  }
  backdrop.querySelector("[data-close]").addEventListener("click", close);
  // Close only when the press also started on the backdrop: a text selection dragged out of the form must not close it.
  let pressedOnBackdrop = false;
  backdrop.addEventListener("pointerdown", (e) => { pressedOnBackdrop = e.target === backdrop; });
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop && pressedOnBackdrop) close(); });
  onMount?.(backdrop.querySelector(".modal-body"), close);
  return close;
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { const closers = document.querySelectorAll("#modal-root [data-close]"); closers[closers.length - 1]?.click(); }
});

const TONE_ICON = { success: "check", error: "alert", warn: "alert", info: "reports" };

/** App-styled message box. Resolves when the user presses OK. */
export function alertBox({ title = "Notice", message = "", tone = "info", button = "OK" } = {}) {
  return new Promise((resolve) => {
    openModal(title, `
      <div class="app-alert tone-${tone}">
        <div class="aa-ico">${icon(TONE_ICON[tone] || "reports")}</div>
        <h3 class="aa-title">${esc(title)}</h3>
        <p class="aa-msg">${esc(message)}</p>
        <div class="form-actions"><button class="btn primary" type="button" data-ok>${esc(button)}</button></div>
      </div>`, (body, close) => {
      body.querySelector("[data-ok]").addEventListener("click", () => { close(); resolve(true); });
    }, { center: true, stack: true });
  });
}

/** App-styled yes/no box. Resolves true only when the user confirms. */
export function confirmBox(message, { title = "Please confirm", confirmText = "Confirm", tone = "warn" } = {}) {
  return new Promise((resolve) => {
    openModal(title, `
      <div class="app-alert tone-${tone}">
        <div class="aa-ico">${icon(TONE_ICON[tone] || "alert")}</div>
        <h3 class="aa-title">${esc(title)}</h3>
        <p class="aa-msg">${esc(message)}</p>
        <div class="form-actions">
          <button class="btn ghost" type="button" data-no>Cancel</button>
          <button class="btn ${tone === "error" ? "danger" : "primary"}" type="button" data-yes>${esc(confirmText)}</button>
        </div>
      </div>`, (body, close) => {
      body.querySelector("[data-no]").addEventListener("click", () => { close(); resolve(false); });
      body.querySelector("[data-yes]").addEventListener("click", () => { close(); resolve(true); });
    }, { center: true, stack: true });
  });
}

export function animateCount(el, to, fmt = (v) => Math.round(v).toLocaleString()) {
  const start = performance.now();
  const dur = 900;
  const tick = (now) => {
    const p = Math.min(1, (now - start) / dur);
    el.textContent = fmt(to * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(tick);
    else el.textContent = fmt(to);
  };
  requestAnimationFrame(tick);
}

export function downloadCSV(filename, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ───────────────────────── business helpers ───────────────────────── */

// Bill totals. Prices are VAT-exclusive; the bill-level discount % is spread across lines.
/**
 * Totals for a bill. Each line may carry its own discount ({ mode: "pct" | "amt", value }), taken first.
 * billDisc ({ mode, value }) is then taken off the whole bill and shared across the lines in proportion.
 * A plain number as the second argument is still a whole-bill percentage, as before.
 */
export function calcTotals(lines, discountPct = 0, billDisc = null) {
  const bill = billDisc || (Number(discountPct) > 0 ? { mode: "pct", value: Number(discountPct) } : null);
  const lineDiscOf = (gross, d) => {
    if (!d || !(Number(d.value) > 0)) return 0;
    const v = Number(d.value);
    return round2(d.mode === "amt" ? Math.min(v, gross) : gross * Math.min(100, v) / 100);
  };
  const base = lines.map((l) => {
    const gross = round2(l.price * l.qty);
    const itemDisc = Math.min(gross, lineDiscOf(gross, l.disc));
    return { l, gross, itemDisc, afterItem: round2(gross - itemDisc) };
  });
  const afterItemSum = round2(base.reduce((s, b) => s + b.afterItem, 0));
  const billAmt = bill ? Math.min(afterItemSum, lineDiscOf(afterItemSum, bill)) : 0;
  let shared = 0;
  let subtotal = 0, net = 0, vat = 0;
  const out = base.map((b, i) => {
    const isLast = i === base.length - 1;
    // The last line takes the rounding difference, so the shares add up exactly to the bill discount.
    const billShare = billAmt <= 0 || afterItemSum <= 0 ? 0
      : isLast ? round2(billAmt - shared) : round2(billAmt * b.afterItem / afterItemSum);
    shared = round2(shared + billShare);
    const lineDisc = round2(b.itemDisc + billShare);
    const lineNet = round2(b.gross - lineDisc);
    const lineVat = round2(lineNet * (b.l.vatRate || 0) / 100);
    subtotal += b.gross; net += lineNet; vat += lineVat;
    return { ...b.l, gross: b.gross, itemDiscount: b.itemDisc, billDiscount: billShare, lineDisc, lineNet, lineVat, lineTotal: round2(lineNet + lineVat) };
  });
  subtotal = round2(subtotal); net = round2(net); vat = round2(vat);
  const discount = round2(subtotal - net);
  // Effective discount as a percentage of the subtotal: what the cashier limit is checked against.
  const effectivePct = subtotal > 0 ? round2(discount / subtotal * 100) : 0;
  return { lines: out, subtotal, discount, effectivePct, net, vat, total: round2(net + vat) };
}

// First-expired-first-out allocation. Expired batches are skipped unless includeExpired is set.
export function allocateFEFO(batches, qty, { includeExpired = false } = {}) {
  const today = todayISO();
  const usable = batches
    .filter((b) => (b.remaining || 0) > 0 && (includeExpired || b.expiry >= today))
    .sort((a, b) => (a.expiry || "").localeCompare(b.expiry || ""));
  const plan = [];
  let need = qty;
  for (const b of usable) {
    if (need <= 0) break;
    const take = Math.min(b.remaining, need);
    plan.push({ id: b.id, take, cost: b.cost || 0 });
    need -= take;
  }
  if (need > 0) throw new Error(`Not enough usable stock in batches (short by ${need})`);
  return plan;
}

// Double-entry guard: every journal must balance before it is written.
export function buildJournal({ date = todayISO(), memo, ref = "", lines }) {
  // Every line is checked: no negative amounts, one side per line, nothing dropped silently.
  const norm = [];
  for (const l of lines) {
    const d = round2(Number(l.debit) || 0), c = round2(Number(l.credit) || 0);
    if (d < 0 || c < 0) throw new Error(`Journal amounts cannot be negative (account ${l.account}).`);
    if (d > 0 && c > 0) throw new Error(`Account ${l.account} has a debit and a credit on one line. Use two lines.`);
    if (d === 0 && c === 0) continue;
    // A segment (T0 department, optional T1 sub-segment) is kept on the line when one is chosen.
    norm.push({ account: String(l.account), debit: d, credit: c, ...(l.seg ? { seg: l.seg } : {}) });
  }
  if (!norm.length) throw new Error("Journal has no amounts");
  const debit = round2(norm.reduce((s, l) => s + l.debit, 0));
  const credit = round2(norm.reduce((s, l) => s + l.credit, 0));
  if (Math.abs(debit - credit) > 0.005) throw new Error(`Journal not balanced: debit ${debit} vs credit ${credit}`);
  return { date, memo, ref, lines: norm, debit, credit, by: session.name, byUid: session.uid, createdAt: serverTimestamp() };
}

// Actions only the super admin takes. They go to superAdminLog (not the shared audit trail), and the shared Activity page hides them.
export const SUPER_ACTIONS = ["license.update", "client.startDate", "adminAccess.update", "navigation.update"];
// Super admin profiles and actions are hidden from everyone except the super admin.
export const hideSuperFrom = (rows, getProfile = (r) => r) => (session.superAdmin ? rows : rows.filter((r) => getProfile(r)?.superAdmin !== true));
export const isSuperAction = (a) => SUPER_ACTIONS.includes(a?.action);
/** Log of the super admin's own changes. Only the super admin can read it. */
export async function superLog(action, details = {}) {
  try {
    await addDoc(collection(db, "superAdminLog"), { action, details, sid: sessionId(), by: session.name, byUid: session.uid, at: serverTimestamp() });
  } catch (err) {
    console.warn("Super admin log write failed", err);
  }
}

export async function audit(action, details = {}) {
  try {
    await addDoc(collection(db, "audit"), { action, details, sid: sessionId(), by: session.name, byUid: session.uid, at: serverTimestamp() });
  } catch (err) {
    console.warn("Audit write failed", err);
  }
}

export async function ensureChartOfAccounts() {
  for (const a of DEFAULT_ACCOUNTS) {
    const ref = doc(db, "accounts", a.code);
    if (!(await getDoc(ref)).exists()) await setDoc(ref, a);
  }
}

/** Looks up a configured payment method by key (cash, card, credit, or any admin-added key). */
export const paymentMethod = (key) => settings.paymentMethods.find((m) => m.key === key) || settings.paymentMethods[0];

/* ───────────────────────── busy buttons ─────────────────────────
   Every save, submit and action button shows a spinner and cannot be pressed twice while it runs. */

/** Turns the spinner on or off on a button and disables it while on. Use it for any button that works for a while. */
export function setBusy(el, on) {
  if (!el) return;
  el.disabled = !!on;
  el.classList.toggle("loading", !!on);
}

export async function withBusy(el, fn) {
  if (!el) return fn();
  const wasDisabled = el.disabled;
  el.disabled = true;
  el.classList.add("loading");
  try {
    return await fn();
  } finally {
    if (el.isConnected) {
      el.disabled = wasDisabled;
      el.classList.remove("loading");
    }
  }
}

/** Runs an async form handler with the form's submit button busy. Errors become toasts. */
export function onSubmit(form, handler) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = e.submitter || form.querySelector('button[type="submit"], button:not([type])');
    withBusy(btn, () => handler(e)).catch((err) => toast(err?.message || "Something went wrong.", "error"));
  });
}

/** Runs an async click handler with the clicked button busy. Errors become toasts. */
export function onAction(el, handler) {
  if (!el) return;
  el.addEventListener("click", (e) => {
    withBusy(el, () => handler(e)).catch((err) => toast(err?.message || "Something went wrong.", "error"));
  });
}

/** For tables and lists: the clicked button gets the spinner, not the whole table. */
export function onDelegated(el, handler) {
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    withBusy(b, () => handler(e, b)).catch((err) => toast(err?.message || "Something went wrong.", "error"));
  });
}
