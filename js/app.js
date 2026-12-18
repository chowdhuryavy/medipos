import { shopZone } from "./timezones.js";
import { effectivePages, onSubmit, onAction, withBusy, reloadKeepingPage, takeReturnPage } from "./core.js";
import { setBusy } from "./core.js";
import { initLang, getLang, setLang } from "./i18n.js";
import { auth, db, onAuthStateChanged, signInWithEmailAndPassword, signOut, updatePassword, startSessionLog, logActivity, reauthenticateWithCredential, EmailAuthProvider, doc, getDoc, setDoc, updateDoc, serverTimestamp } from "./firebase.js";
import { loadBranding, branding, logoHtml, shopLabel } from "./branding.js";
import { startDayWatch, behindNote } from "./day-watch.js";
import { passwordFields } from "./password-ui.js";
import { post } from "./api.js";
import { showSplash, showRouteLoader, hideRouteLoader } from "./splash.js";
import { startUpdateWatch, reloadFresh } from "./updates.js";
import { firebaseConfig, APP_NAME, APP_VERSION } from "./config.js";
import { designCredit } from "./credit.js";
import { startIdleLogout, stopIdleLogout } from "./idle.js";
import { session, roles, settings, whatsapp, icon, esc, can, fullAccess, SUPER_ROLE, SUPER_ROLE_LABEL, roleLabel, loadSettings, DEFAULT_ROLES, openModal, toast, confirmBox, alertBox, withTimeout, gateButtons, todayISO, dmy, loadLicense, licenseBlocks, moduleOff, loadDayRecords } from "./core.js";
import { startNotifications, toggleNotifications, runStockChecks } from "./notifications.js";
import "./scanner.js";

// Email + password only. No third-party (Google) sign-in is offered anywhere.

const PAGES = {
  dashboard: "Dashboard",
  pos: "Sell",
  bills: "Bills",
  shift: "Cash shift",
  nightclose: "Night close",
  import: "Import products",
  activity: "Staff activity",
  prescriptions: "Prescriptions",
  reorder: "Reorder",
  expiryactions: "Expiry actions",
  aging: "Customer aging",
  vat: "VAT summary",
  alerts: "Alerts",
  staffsessions: "Staff sessions",
  deliveries: "WhatsApp deliveries",
  approvals: "Approval queue",
  livetoday: "Live today",
  branches: "Branches",
  refill: "Refill reminders",
  cyclecount: "Cycle count",
  whatsapp: "WhatsApp",
  phonebook: "Phonebook",
  inventory: "Inventory",
  purchasing: "Purchasing",
  partners: "Customers",
  accounting: "Accounting",
  reports: "Business reports",
  salesreports: "Till reports",
  returns: "Returns",
  admin: "Admin",
  superadmin: "Super admin",
};
const PAGE_TITLE = { ...PAGES, pos: "Point of Sale", partners: "Customers & Suppliers", admin: "Administration" };
const PAGE_ICON = {
  dashboard: "dashboard", pos: "cart", nightclose: "calendar", bills: "receipt", shift: "clock", import: "upload", activity: "history",
  reorder: "refresh", expiryactions: "calendar", aging: "wallet", vat: "file", alerts: "alert", staffsessions: "users", deliveries: "whatsapp", approvals: "check", livetoday: "sun", branches: "building", refill: "whatsapp", cyclecount: "sync",
  prescriptions: "pill", whatsapp: "whatsapp", phonebook: "phone", inventory: "inventory", purchasing: "truck",
  partners: "partners", accounting: "accounting", reports: "chart", salesreports: "currency", returns: "arrowLeft", admin: "admin", superadmin: "shield",
};
// Each sidebar page has its own colour: a coloured tile behind its white icon.
const PAGE_COLOR = {
  dashboard: "#0ea5e9", pos: "#22c55e", nightclose: "#0f766e", bills: "#f97316", shift: "#6366f1", import: "#a855f7", activity: "#64748b",
  reorder: "#0d9488", expiryactions: "#b45309", aging: "#db2777", vat: "#0369a1", alerts: "#dc2626", staffsessions: "#475569", deliveries: "#128C7E", approvals: "#16a34a", livetoday: "#38bdf8", branches: "#0f766e", refill: "#075E54", cyclecount: "#a16207",
  prescriptions: "#ec4899", whatsapp: "#25D366", phonebook: "#14b8a6", inventory: "#ca8a04", purchasing: "#65a30d",
  partners: "#2563eb", accounting: "#7c3aed", reports: "#78716c", salesreports: "#c026d3", returns: "#be123c", admin: "#1e3a8a", superadmin: "#0f766e",
};
const MOBILE_MAX_TABS = 4;

const root = document.getElementById("app");
initLang(root);
let pendingMessage = "";
// A start-up sign-out can reload the page, which would lose the reason. The note is kept for the sign-in page.
const SIGNIN_NOTE_KEY = "medipos.signinNote";
function endStartup() {
  try { if (pendingMessage) sessionStorage.setItem(SIGNIN_NOTE_KEY, pendingMessage); } catch { /* storage unavailable */ }
  return signOut(auth, "startup");
}
function takeSignInNote() {
  try {
    const note = sessionStorage.getItem(SIGNIN_NOTE_KEY) || "";
    sessionStorage.removeItem(SIGNIN_NOTE_KEY);
    return note;
  } catch { return ""; }
}
let routeToken = 0;
let lastLoggedPage = "";
let clockTimer = null;

const isConfigured = () => !String(firebaseConfig.apiKey).startsWith("YOUR_");
const setState = (s) => { document.body.dataset.state = s; };

/* ───────── theme ───────── */

function restoreTheme() {
  let theme = "light";
  try {
    theme = localStorage.getItem("medipos-theme")
      || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  } catch { /* storage blocked: keep default */ }
  document.documentElement.dataset.theme = theme;
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("medipos-theme", next); } catch { /* ignore */ }
  const btn = document.getElementById("theme-btn");
  if (btn) btn.innerHTML = icon(next === "dark" ? "sun" : "moon");
}

/* ───────── screens ───────── */

function showSetup() {
  setState("setup");
  root.innerHTML = `
    <section class="login-screen">
      <div class="login-card">
        <div class="brand-mark">${icon("admin")}</div>
        <h1>Setup required</h1>
        <p class="muted">Open <code>js/config.js</code>, paste your Firebase web-app config, then reload. README.md lists every step.</p>
      </div>
    </section>`;
}

// Counts a wrong password on the server. After 5, the account is locked until an administrator unlocks it.
async function countWrongPassword(email) {
  try {
    const out = await post("/api/auth/login-lock", { action: "failed", email });
    if (out.locked) return "This account is locked after too many wrong passwords. Ask an administrator to unlock it.";
  } catch { /* offline: show the normal message */ }
  return "Wrong email or password.";
}

function friendlyError(err) {
  const map = {
    "auth/invalid-credential": "Wrong email or password.",
    "auth/user-not-found": "Wrong email or password.",
    "auth/wrong-password": "Wrong email or password.",
    "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
    "auth/network-request-failed": "No connection. Check your internet and try again.",
    "auth/user-disabled": "This account has been disabled. Contact the administrator.",
  };
  return map[err?.code] || err?.message || "Sign-in failed.";
}

// Desktop side picture on the sign-in screen. Inline SVG, so no image file and no change to the Content-Security-Policy.
/* The left panel of the desktop sign-in: a medicine shop with the shop's name and logo on its sign, and a customer walking in. */
// Two customers walking in front of the shop. Each has shaded clothes, a face, hair, hands and shoes.
const WALKER_LOOK = {
  a: {
    id: "wa", skin: "#e9b88c", skinLight: "#f6d2b2", skinShade: "#c98f66", hair: "#1f2937", hairStyle: "short",
    shirt: "#2563eb", shirtLight: "#60a5fa", shirtDark: "#1e40af", trousers: "#1e293b", trousersLight: "#334155", shoes: "#0f172a",
  },
  b: {
    id: "wb", skin: "#a86b45", skinLight: "#c58a62", skinShade: "#7c4a2d", hair: "#2b1d14", hairStyle: "long",
    shirt: "#e11d48", shirtLight: "#fb7185", shirtDark: "#9f1239", trousers: "#334155", trousersLight: "#475569", shoes: "#e2e8f0",
    bag: "#f59e0b", bagDark: "#b45309",
  },
};
// Shop interior: shelves of medicine boxes and bottles along the back wall. Skip ranges leave room for the poster and clock.
function shelfBoxes(plankY, h, skip, seed) {
  const colors = ["#5eead4", "#f59e0b", "#ffffff", "#0f766e", "#fca5a5", "#14b8a6", "#fbbf24", "#bfdbfe"];
  let out = "";
  let i = seed;
  for (let x = 48; x < 430; i++) {
    const w = 12 + ((i * 7) % 9);
    const bh = h - ((i * 5) % 6);
    const c = colors[i % colors.length];
    const hit = skip.some(([a, b]) => x < b && x + w > a);
    if (!hit) {
      if (i % 4 === 0) {
        out += `<rect x="${x + 2}" y="${plankY - bh - 4}" width="${w - 4}" height="${bh + 4}" rx="3" fill="${c}"/><rect x="${x + 4}" y="${plankY - bh - 7}" width="${w - 8}" height="4" rx="1" fill="#0b4f4a"/>`;
      } else {
        out += `<rect x="${x}" y="${plankY - bh}" width="${w}" height="${bh}" rx="1.5" fill="${c}"/><rect x="${x + 2}" y="${plankY - bh * 0.55}" width="${w - 4}" height="3" fill="#ffffff" opacity=".8"/>`;
      }
    }
    x += w + 3;
  }
  return out;
}

// The pharmacist stands behind the counter (origin: the floor). Her arms are animated in styles.css: one greets, one reaches for a box.
function pharmacistFigure(x, y, k) {
  return `
      <g transform="translate(${x} ${y}) scale(${k})">
        <path d="M-17 -56 L-17 -84 Q-16 -95 0 -95 Q16 -95 17 -84 L17 -56 Z" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.2"/>
        <path d="M0 -92 V-60" stroke="#5eead4" stroke-width="2.4"/>
        <path d="M-7 -90 L0 -82 L7 -90" fill="none" stroke="#cbd5e1" stroke-width="1.2"/>
        <circle cx="-9" cy="-72" r="3.4" fill="#0f766e"/>
        <rect x="-3.5" y="-103" width="7" height="8" fill="#c98f66"/>
        <ellipse cx="0" cy="-112" rx="11" ry="12" fill="#e9b88c"/>
        <path d="M-11.5 -113 Q-11 -125 0 -125 Q11 -125 11.5 -113 Q6 -119 0 -119 Q-6 -119 -11.5 -113 Z" fill="#1f2937"/>
        <circle cx="-4" cy="-111" r="1.4" fill="#1f2937"/><circle cx="4" cy="-111" r="1.4" fill="#1f2937"/>
        <path d="M-3 -104 Q0 -101.5 3 -104" fill="none" stroke="#9a3412" stroke-width="1.3" stroke-linecap="round"/>
        <g transform="translate(-16 -84)"><g class="sc-ph-pick">
          <rect x="-4" y="0" width="8" height="28" rx="4" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>
          <circle cx="0" cy="31" r="4.5" fill="#e9b88c"/>
          <rect class="sc-box" x="-6" y="25" width="12" height="9" rx="1.5" fill="#38bdf8"/>
        </g></g>
        <g transform="translate(16 -84)"><g class="sc-ph-greet">
          <rect x="-4" y="0" width="8" height="28" rx="4" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>
          <circle cx="0" cy="31" r="4.5" fill="#e9b88c"/>
        </g></g>
      </g>`;
}

// One customer: walks in, points at a medicine, takes a bag and walks out. Legs and arms swing only while walking.
function customerFigure(look) {
  const id = "sc-cust";
  const gradients = `
        <linearGradient id="${id}-skin" x1="0" x2="1"><stop offset="0" stop-color="${look.skinLight}"/><stop offset="1" stop-color="${look.skin}"/></linearGradient>
        <linearGradient id="${id}-shirt" x1="0" x2="1"><stop offset="0" stop-color="${look.shirtLight}"/><stop offset=".55" stop-color="${look.shirt}"/><stop offset="1" stop-color="${look.shirtDark}"/></linearGradient>
        <linearGradient id="${id}-pants" x1="0" x2="1"><stop offset="0" stop-color="${look.trousersLight}"/><stop offset="1" stop-color="${look.trousers}"/></linearGradient>`;
  const hairBack = look.hairStyle === "long"
    ? `<path d="M-15 -106 Q-17 -124 0 -124 Q17 -124 15 -106 L17 -80 Q0 -76 -17 -80 Z" fill="${look.hair}"/>`
    : "";
  const hairFront = look.hairStyle === "long"
    ? `<path d="M-12 -108 Q-12 -122 2 -122 Q12 -120 12 -108 Q6 -116 -2 -116 Q-8 -114 -12 -108 Z" fill="${look.hair}"/>`
    : "";
  const arm = (skinFill) => `
          <rect x="-4" y="0" width="8" height="22" rx="4" fill="url(#${id}-shirt)"/>
          <rect x="-3.5" y="20" width="7.5" height="19" rx="3.5" fill="url(#${id}-shirt)"/>
          <ellipse cx="0" cy="42" rx="4" ry="5" fill="${skinFill}"/>`;
  return `
      <g class="sc-cust"><g>
        <defs>${gradients}
        </defs>
        ${hairBack}
        <rect x="-4.5" y="-97" width="9" height="11" fill="${look.skinShade}"/>
        <g class="sc-leg-a"><path d="M-12 -54 L-1 -54 L-2 -7 L-11 -7 Z" fill="url(#${id}-pants)"/><path d="M-13 -7 L-1 -7 L1 -1 Q-6 2 -15 -1 Z" fill="${look.shoes}"/></g>
        <g class="sc-leg-b"><path d="M1 -54 L12 -54 L11 -7 L2 -7 Z" fill="url(#${id}-pants)"/><path d="M-1 -7 L11 -7 L15 -1 Q8 2 -1 -1 Z" fill="${look.shoes}"/></g>
        <path d="M-14 -58 Q0 -52 14 -58 L13 -48 Q0 -44 -13 -48 Z" fill="${look.trousers}"/>
        <path d="M-15 -89 Q0 -95 15 -89 Q18 -70 14 -52 Q0 -47 -14 -52 Q-18 -70 -15 -89 Z" fill="url(#${id}-shirt)"/>
        <path d="M-5 -92 L0 -84 L5 -92" fill="none" stroke="${look.shirtLight}" stroke-width="1.6" stroke-linejoin="round"/>
        <g transform="translate(-13 -86)"><g class="sc-arm-back">${arm(look.skin)}
          <g class="sc-bag" transform="translate(-6 38)"><path d="M3 4 Q6 -6 9 4" fill="none" stroke="${look.bagDark}" stroke-width="2"/><rect x="0" y="4" width="16" height="18" rx="2.5" fill="${look.bag}"/><rect x="0" y="4" width="16" height="4" fill="${look.bagDark}" opacity=".35"/></g>
        </g></g>
        <g transform="translate(13 -86)"><g class="sc-arm-front"><g class="sc-point">${arm(look.skin)}
        </g></g></g>
        <path d="M-2 -97 L-2 -90 L2 -90 L2 -97 Z" fill="${look.skinShade}"/>
        <ellipse cx="-11.5" cy="-106" rx="2.2" ry="3.2" fill="${look.skin}"/>
        <ellipse cx="11.5" cy="-106" rx="2.2" ry="3.2" fill="${look.skin}"/>
        <ellipse cx="0" cy="-108" rx="11.5" ry="13" fill="url(#${id}-skin)"/>
        ${hairFront}
        <ellipse cx="-4.5" cy="-108" rx="2.1" ry="2.7" fill="#1f2937"/>
        <ellipse cx="4.5" cy="-108" rx="2.1" ry="2.7" fill="#1f2937"/>
        <path d="M-7.5 -113 Q-4.5 -115 -1.5 -113 M1.5 -113 Q4.5 -115 7.5 -113" fill="none" stroke="${look.hair}" stroke-width="1.9" stroke-linecap="round"/>
        <path d="M-3.2 -97 Q0 -95 3.2 -97" fill="none" stroke="#9a3412" stroke-width="1.7" stroke-linecap="round"/>
      </g></g>`;
}

function loginSide() {
  const shop = branding.shopName || branding.appName || "Health Dose Pharmacy";
  const label = shop.length > 26 ? `${shop.slice(0, 25)}…` : shop;
  const nameSize = label.length > 20 ? 20 : 24;
  // The Bangla name, when set in Settings, sits on a second line of the sign.
  const bn = String(branding.shopNameBn || "").trim();
  const signH = bn ? 80 : 58;
  const mark = branding.logoUrl
    ? `<clipPath id="lsLogoClip"><circle cx="506" cy="40" r="23"/></clipPath><image href="${esc(branding.logoUrl)}" x="483" y="17" width="46" height="46" preserveAspectRatio="xMidYMid meet" clip-path="url(#lsLogoClip)"/>`
    : `<path d="M-12 -28 H12 V-12 H28 V12 H12 V28 H-12 V12 H-28 V-12 H-12 Z" transform="translate(506 40) scale(.4)" fill="#0f766e"/>`;
  return `
  <aside class="login-side" aria-hidden="true">
    <div class="shop3d">
      <video class="scene-video" src="img/pharmacy-loop.mp4" autoplay muted loop playsinline preload="none" aria-hidden="true"></video>
      <div class="shop3d-sign">
        <svg viewBox="0 0 1482 833" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <rect x="470" y="12" width="540" height="${signH}" rx="14" fill="#0b4f4a" fill-opacity=".92"/>
          <rect x="478" y="18" width="524" height="${signH - 12}" rx="10" fill="none" stroke="#5eead4" stroke-opacity=".35"/>
          <circle cx="506" cy="${bn ? 42 : 40}" r="26" fill="#ffffff"/>
          ${mark}
          <text x="546" y="${bn ? 44 : 48}" fill="#ffffff" font-size="${nameSize}" font-weight="700" font-family="inherit">${esc(label)}</text>
          ${bn ? `<text x="546" y="76" fill="#ccfbf1" font-size="20" font-weight="600" font-family="'Kohinoor Bangla', 'Nirmala UI', 'Noto Sans Bengali', system-ui, sans-serif">${esc(bn)}</text>` : ""}
        </svg>
      </div>
    </div>
    <p class="login-eyebrow">Point of sale</p>
    <h2>Sell, stock and accounts in one place.</h2>
    <p>Fast sales, clear stock and books you can trust.</p>
    <ul class="login-chips"><li>Sales</li><li>Stock</li><li>Accounts</li><li>Reports</li></ul>
    <div class="login-status"><span class="status-dot"></span>Secure staff sign-in</div>
  </aside>`;
}

// What the sign-in page was last drawn with. Used so a late branding load does not redraw the page for no change.
let loginDrawnWith = "";
const brandingKey = () => JSON.stringify([branding.appName || "", branding.shopNameBn || "", branding.logoUrl || ""]);

function showLogin(message = "", tone = "error", prefillEmail = "") {
  setState("login");
  loginDrawnWith = brandingKey();
  // On phones the brand panel (and its 3 MB video) is not built at all: the sign-in form is all that is needed.
  const wide = window.matchMedia("(min-width: 901px)").matches;
  root.innerHTML = `
    <section class="login-screen${wide ? " has-side" : ""}">
      <div class="login-art" aria-hidden="true"><span class="orb o1"></span><span class="orb o2"></span><span class="orb o3"></span></div>
      ${wide ? loginSide() : ""}
      <div class="login-card">
        ${logoHtml(icon("pos"))}
        <h1>${esc(branding.appName || "Health Dose Pharmacy")}${branding.shopNameBn ? `<span class="login-bn">${esc(String(branding.shopNameBn).trim())}</span>` : ""}</h1>
        <p class="muted">Staff sign-in</p>
        ${message ? `<div class="alert ${tone === "ok" ? "ok" : ""}" role="alert">${esc(message)}</div>` : ""}
        <form id="login-form" novalidate class="login-form">
          <label class="field"><span class="field-label">Email</span>
            <span class="input-wrap">${icon("mail")}<input type="email" name="email" inputmode="email" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(prefillEmail)}" placeholder="Email" required /></span></label>
          <label class="field"><span class="field-label">Password</span>
            <span class="input-wrap">${icon("lock")}<input type="password" name="password" autocomplete="current-password" placeholder="Password" required />
              <button type="button" class="eye" id="eye-login" aria-label="Show password">${icon("eye")}</button></span></label>
          <button class="btn primary block xl" type="submit" id="login-btn">${icon("key")}<span>Sign in</span></button>
        </form>
        <button class="link-btn" type="button" id="forgot-btn">Forgot password?</button>
        ${designCredit({ rights: true })}
      </div>
    </section>`;

  const form = document.getElementById("login-form");
  document.getElementById("eye-login").addEventListener("click", (e) => {
    const input = form.password;
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    e.currentTarget.innerHTML = icon(show ? "eyeOff" : "eye");
    e.currentTarget.setAttribute("aria-label", show ? "Hide password" : "Show password");
  });
  document.getElementById("forgot-btn").addEventListener("click", () => openForgotPassword(form.email.value.trim()));

  onSubmit(form, async (e) => {
    e.preventDefault();
    const email = String(form.email.value || "").trim();
    const password = String(form.password.value || "");
    if (!email || !password) return showLogin("Enter your email and password.");
    const btn = document.getElementById("login-btn");
    setBusy(btn, true);
    btn.classList.add("loading");
    btn.querySelector("span").textContent = "Signing in…";
    // On a slow mobile connection, say so instead of leaving the button spinning with no explanation.
    const slow = setTimeout(() => toast("Still signing in. This can take a moment on a slow connection.", "info"), 12000);
    try {
      await signInWithEmailAndPassword(auth, email, password);
      clearTimeout(slow);
      startSessionLog("login");
    } catch (err) {
      clearTimeout(slow);
      const wrong = ["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found"].includes(err?.code);
      // Show the message at once and keep what was typed; the lock check runs in the background.
      showLogin(wrong ? "Wrong email or password." : friendlyError(err), "error", email);
      if (wrong) {
        countWrongPassword(email).then((msg) => {
          const alert = document.querySelector(".login-card .alert");
          if (alert && msg !== "Wrong email or password.") alert.textContent = msg;
        }).catch(() => {});
      }
    }
  });
}

/* ───────── forgot password: email → 6-digit code → new password ───────── */

function openForgotPassword(prefillEmail = "") {
  openModal("Reset password", `
    <div class="reset">
      <div class="reset-head">
        <div class="reset-icon" aria-hidden="true">${branding.logoUrl ? `<img class="reset-logo" src="${esc(branding.logoUrl)}" alt="" />` : icon("shield")}</div>
        <p class="muted small" id="fp-help">Enter your staff email. If an account exists, we'll send a 6-digit code.</p>
      </div>
      <form id="fp-form" class="stack" novalidate>
        <div id="fp-step1">
          <label class="field"><span class="field-label">Email</span>
            <span class="input-wrap">${icon("mail")}<input type="email" name="email" inputmode="email" autocomplete="username" value="${esc(prefillEmail)}" placeholder="Email" required /></span></label>
        </div>
        <div id="fp-step2" hidden class="stack">
          <label class="field"><span class="field-label">6-digit code</span>
            <span class="input-wrap">${icon("key")}<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" placeholder="6-digit code" required /></span></label>
        </div>
        <div id="fp-step3" hidden class="stack">
          <div id="fp-pw"></div>
        </div>
        <button class="btn primary block xl" type="submit" id="fp-submit"><span>Send code</span></button>
        <button class="link-btn" type="button" id="fp-resend" hidden>Resend code</button>
      </form>
    </div>`, (body, close) => {
    const form = body.querySelector("#fp-form");
    const step1 = body.querySelector("#fp-step1");
    const step2 = body.querySelector("#fp-step2");
    const submit = body.querySelector("#fp-submit");
    const help = body.querySelector("#fp-help");
    const resend = body.querySelector("#fp-resend");
    const step3 = body.querySelector("#fp-step3");
    let pw = null;
    let stage = 1;
    let cooldownTimer = null;

    const busy = (on, text) => {
      submit.disabled = on;
      submit.classList.toggle("loading", on);
      if (text) submit.querySelector("span").textContent = text;
    };
    const setStep = (n) => body.querySelectorAll(".step").forEach((el) => el.classList.toggle("on", Number(el.dataset.step) <= n));

    const startCooldown = () => {
      let left = 60;
      resend.hidden = false;
      resend.disabled = true;
      resend.textContent = `Resend code in ${left}s`;
      clearInterval(cooldownTimer);
      cooldownTimer = setInterval(() => {
        left -= 1;
        resend.textContent = left > 0 ? `Resend code in ${left}s` : "Resend code";
        if (left <= 0) { resend.disabled = false; clearInterval(cooldownTimer); }
      }, 1000);
    };

    // Three screens in order: email, then the code, then the new password with its confirmation.
    // The code is checked by the server when the password is reset (the OTP logic itself is unchanged).
    onSubmit(form, async (e) => {
      e.preventDefault();
      try {
        if (stage === 1) {
          const email = form.email.value.trim();
          if (!email) throw new Error("Enter your email.");
          busy(true, "Sending…");
          await post("/api/otp/request", { email });
          stage = 2;
          setStep(2);
          help.textContent = "Enter the 6-digit code we emailed you.";
          step1.hidden = true;
          step2.hidden = false;
          busy(false, "Continue");
          startCooldown();
          form.code.focus();
        } else if (stage === 2) {
          if (!/^\d{6}$/.test(form.code.value.trim())) throw new Error("Enter the 6-digit code.");
          stage = 3;
          setStep(3);
          help.textContent = "Choose a new password and confirm it.";
          step2.hidden = true;
          step3.hidden = false;
          resend.hidden = true;
          clearInterval(cooldownTimer);
          if (!pw) pw = passwordFields(body.querySelector("#fp-pw"));
          busy(false, "Reset password");
        } else {
          if (!/^\d{6}$/.test(form.code.value.trim())) throw new Error("Enter the 6-digit code.");
          if (!pw.valid()) throw new Error(pw.problem());
          busy(true, "Updating…");
          await post("/api/otp/reset", { email: form.email.value.trim(), code: form.code.value.trim(), password: pw.value() });
          close();
          showLogin("Password updated. Sign in with your new password.", "ok");
        }
      } catch (err) {
        toast(err.message, "error");
        busy(false, stage === 1 ? "Send code" : stage === 2 ? "Continue" : "Reset password");
      }
    });

    onAction(resend, async () => {
      resend.disabled = true;
      try {
        await post("/api/otp/request", { email: form.email.value.trim() });
        toast("New code sent", "success");
        startCooldown();
      } catch (err) {
        toast(err.message, "error");
        resend.disabled = false;
      }
    });
  }, { dialog: true });
}

/* ───────── forced password change (new users and administrator resets) ───────── */

function showForcePasswordChange(user) {
  setState("login");
  root.innerHTML = `
    <section class="login-screen">
      <div class="login-art" aria-hidden="true"><span class="orb o1"></span><span class="orb o2"></span><span class="orb o3"></span></div>
      <div class="login-card">
        ${logoHtml(icon("key"))}
        <h1>Choose a new password</h1>
        <p class="muted">Your administrator gave you a temporary password. Set your own password to continue.</p>
        <form id="fc-form" class="stack" novalidate>
          <div id="fc-pw"></div>
          <button class="btn primary block xl" type="submit" id="fc-btn">${icon("check")}<span>Update password</span></button>
        </form>
        <button class="link-btn" type="button" id="fc-out">Sign out</button>
      </div>
    </section>`;
  const fields = passwordFields(document.getElementById("fc-pw"));
  const btn = document.getElementById("fc-btn");
  document.getElementById("fc-out").addEventListener("click", () => signOut(auth));
  onSubmit(document.getElementById("fc-form"), async (e) => {
    e.preventDefault();
    if (!fields.valid()) return toast(fields.problem(), "error");
    setBusy(btn, true);
    try {
      await updatePassword(user, fields.value());
      await updateDoc(doc(db, "users", user.uid), { mustChangePassword: false, passwordChangedAt: serverTimestamp() });
      reloadKeepingPage(0);
    } catch (err) {
      setBusy(btn, false);
      if (err.code === "auth/requires-recent-login") {
        pendingMessage = "For security, sign in again and then change your password.";
        return signOut(auth, "reauth");
      }
      toast(err.message || "Could not update the password.", "error");
    }
  });
}

/* The loading and sign-in screens read the public branding record, so keep its shop name in step with Settings. */
async function syncPublicBranding() {
  if (!settings.shopName || branding.shopName === settings.shopName) return;
  try {
    await setDoc(doc(db, "branding", "public"), { shopName: settings.shopName, appName: settings.shopName }, { merge: true });
    Object.assign(branding, { shopName: settings.shopName, appName: settings.shopName });
  } catch (err) {
    console.warn("Could not sync the shop name:", err.message);
  }
}

/* ───────── account menu (tap the avatar) ───────── */

function openAccountMenu(anchor) {
  const email = auth.currentUser?.email || "";
  // On desktop the panel opens beside the sidebar or under the top-bar avatar; on phones it stays a bottom sheet.
  const desktopAnchor = anchor && window.matchMedia("(min-width: 901px)").matches ? anchor : null;
  openModal("Your account", `
    <div class="account-menu">
      <div class="account-who">
        <div class="avatar lg">${esc((session.name || "?").charAt(0).toUpperCase())}</div>
        <div><strong>${esc(session.name || "")}</strong><small class="muted">${esc(email)}${email ? " · " : ""}${esc(roles[session.role]?.label || "")}</small></div>
      </div>
      <div class="account-actions">
        <button class="account-action" type="button" data-act="lang">
          ${icon("sync")}<span><strong>${getLang() === "bn" ? "ভাষা: বাংলা" : "Language: English"}</strong><small>${getLang() === "bn" ? "English-এ পরিবর্তন করুন" : "বাংলায় পরিবর্তন করুন"}</small></span>
        </button>
        <button class="account-action" type="button" data-act="password">
          ${icon("key")}<span><strong>Change password</strong><small>Confirm your current password, then choose a new one</small></span>
        </button>
        <button class="account-action" type="button" data-act="refresh">
          ${icon("sync")}<span><strong>Clear cache and reload</strong><small>Reloads the app on this device and picks up any change to your access. Your data is not affected.</small></span>
        </button>
        <button class="account-action danger" type="button" data-act="signout">
          ${icon("logout")}<span><strong>Sign out</strong><small>Leave ${esc(shopLabel(settings))} on this device</small></span>
        </button>
      </div>
    </div>`, (body, close) => {
    body.querySelector('[data-act="password"]').addEventListener("click", () => { close(); openChangePassword(); });
    body.querySelector('[data-act="lang"]').addEventListener("click", () => {
      setLang(getLang() === "bn" ? "en" : "bn");
      close();
      openAccountMenu();
    });
    body.querySelector('[data-act="refresh"]').addEventListener("click", async () => {
      // Clears the saved app files on this device and loads everything again. Access is read again at start-up.
      if (!(await confirmBox("Clear the app cache on this device and reload? Your data stays as it is.", { title: "Clear cache and reload", confirmText: "Clear and reload" }))) return;
      close();
      await reloadFresh();
    });
    body.querySelector('[data-act="signout"]').addEventListener("click", async () => {
      if (!(await confirmBox(`Sign out of ${shopLabel(settings)} on this device?`))) return;
      close();
      await signOut(auth);
    });
  }, desktopAnchor ? { anchor: desktopAnchor } : {});
}

function openChangePassword() {
  openModal("Change password", `
    <form id="cp-form" class="stack" novalidate>
      <label class="field"><span class="field-label">Current password</span>
        <span class="input-wrap">${icon("lock")}<input type="password" name="current" autocomplete="current-password" required /></span>
      </label>
      <div id="cp-pw"></div>
      <div class="form-actions">
        <button class="btn ghost" type="button" data-cancel>Cancel</button>
        <button class="btn primary" type="submit">${icon("check")}<span>Update password</span></button>
      </div>
    </form>`, (body, close) => {
    const fields = passwordFields(body.querySelector("#cp-pw"));
    body.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(body.querySelector("#cp-form"), async (e) => {
      const current = String(new FormData(e.target).get("current") || "");
      if (!current) throw new Error("Enter your current password.");
      if (!fields.valid()) throw new Error(fields.problem());
      const user = auth.currentUser;
      if (!user?.email) throw new Error("Please sign in again to change your password.");
      try {
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
      } catch {
        throw new Error("Your current password is not correct.");
      }
      await updatePassword(user, fields.value());
      await updateDoc(doc(db, "users", user.uid), { passwordChangedAt: serverTimestamp() });
      close();
      alertBox({ title: "Password changed", message: "Your new password is saved. Use it the next time you sign in.", tone: "success" });
    });
  });
}

/* ───────── shell (responsive: sidebar on desktop, bottom bar on phones) ───────── */

// The phone menu button styles an admin can choose (Administration > Button style).
const MENU_STYLE_KEYS = ["classic", "orbit", "pulse", "flip", "neon", "logo-tile", "logo-spin", "logo-bounce", "logo-ring"];
const LOGO_STYLE_KEYS = ["glow", "spin", "shine", "float"];

// The admin-* keys are sub-permissions for Administration tabs. They are not screens, so they never appear in the menu or as a landing page.
// The WhatsApp page appears only when an administrator has switched it on in Administration > WhatsApp.
// The super admin page is for the app owner only. After the licence expires, only the kept screens stay open (the rules enforce this too).
const screenPages = () => [...effectivePages(), ...(session.superAdmin ? ["superadmin"] : [])]
  .filter((p) => !p.startsWith("admin-") && (p !== "whatsapp" || whatsapp.enabled) && !licenseBlocks(p) && !moduleOff(p));

function navItems() {
  // Staff sessions is a view inside Staff activity, so it has no sidebar entry of its own.
  const pages = screenPages().filter((p) => p !== "staffsessions");
  // Someone who may see sessions but not the log still reaches Staff activity (its Sessions view).
  if (can("staffsessions") && !pages.includes("activity")) pages.push("activity");
  return pages.map((p) => ({ key: p, label: PAGES[p], icon: PAGE_ICON[p] }));
}

// Sidebar sections: pages are grouped by what people do with them. Pages not listed here go under "More".
const NAV_GROUPS = [
  ["Today", ["dashboard", "livetoday", "alerts"]],
  ["Sell", ["pos", "bills", "shift", "returns", "prescriptions"]],
  ["Night close", ["nightclose"]],
  ["Stock", ["inventory", "import", "cyclecount", "reorder", "expiryactions", "purchasing"]],
  ["Customers & suppliers", ["partners", "phonebook"]],
  ["WhatsApp", ["whatsapp", "deliveries", "refill"]],
  ["Accounting & reports", ["accounting", "aging", "vat", "reports", "salesreports", "branches"]],
  ["Team & admin", ["approvals", "activity", "admin", "superadmin"]],
];
// Every screen has one group above. "More" only catches a screen that is in none of them.
// Groups kept at the bottom of the sidebar, under the other pages.
const PINNED_GROUPS = [];
function navLinks(groups, withHeader = true) {
  return groups.map((g) => `
    ${withHeader ? `<p class="nav-group">${esc(g.label)}</p>` : ""}
    ${g.items.map((p) => `
      <a class="nav-link" href="#/${p.key}" data-page="${p.key}">
        <span class="nav-ico" style="--ico:${PAGE_COLOR[p.key] || "#64748b"}">${icon(p.icon)}</span><span class="nav-text">${esc(PAGE_TITLE[p.key])}</span>
      </a>`).join("")}`).join("");
}
function navGroups(items) {
  const left = new Map(items.map((p) => [p.key, p]));
  const groups = NAV_GROUPS.map(([label, keys]) => ({ label, items: keys.filter((k) => left.has(k)).map((k) => left.get(k)) }));
  groups.forEach((g) => g.items.forEach((p) => left.delete(p.key)));
  if (left.size) groups.push({ label: "More", items: [...left.values()] });
  return groups.filter((g) => g.items.length);
}

// Printed in the browser console for staff only. Administrators and the sign-in page print nothing.
let staffWarned = false;
function warnStaffConsole() {
  if (staffWarned || !session || fullAccess()) return;
  staffWarned = true;
  console.log(
    "%c SECURITY WARNING %c This system is private. Unauthorised access, copying or changing of data is prohibited. Do not paste or run anything here that someone else gave you.",
    "background:#b91c1c;color:#fff;font-weight:800;padding:4px 8px;border-radius:4px",
    "color:#b91c1c;font-weight:600"
  );
}

function buildShell() {
  warnStaffConsole();
  setState("app");
  const menuStyle = MENU_STYLE_KEYS.includes(settings.menuStyle) ? settings.menuStyle : "classic";
  const logoStyle = LOGO_STYLE_KEYS.includes(settings.logoStyle) ? settings.logoStyle : "glow";
  // Logo button styles show the shop logo inside the menu button; the others show the four-square grid.
  const menuInside = menuStyle.startsWith("logo-") && branding.logoUrl
    ? `<span class="menu-logo"><img src="${esc(branding.logoUrl)}" alt="" /></span>`
    : `<span class="menu-grid" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`;
  const items = navItems();
  const tabs = items.length > MOBILE_MAX_TABS + 1 ? items.slice(0, MOBILE_MAX_TABS) : items;
  const more = items.length > MOBILE_MAX_TABS + 1;

  root.innerHTML = `
    <div class="shell">
      <div class="scrim" id="scrim"></div>
      <aside class="sidebar" id="sidebar">
        <div class="brand-card">
          <div class="brand-logo-wrap logo-style-${logoStyle}">${branding.logoUrl ? `<img class="brand-logo-sm" src="${esc(branding.logoUrl)}" alt="" />` : `<div class="brand-mark">${icon("pos")}</div>`}</div>
          <div class="brand-text"><strong>${esc(settings.shopName)}</strong><small>POS &amp; Accounts</small></div>
        </div>
        <nav class="nav">
          ${navLinks(navGroups(items).filter((g) => !PINNED_GROUPS.includes(g.label)))}
        </nav>
        ${navGroups(items).some((g) => PINNED_GROUPS.includes(g.label)) ? `<nav class="nav nav-pinned" aria-label="Administration">
          ${navLinks(navGroups(items).filter((g) => PINNED_GROUPS.includes(g.label)), false)}
        </nav>` : ""}
        <div class="sidebar-foot avatar-trigger" id="avatar-side" role="button" tabindex="0" aria-label="Your account">
          <div class="avatar-ring"><div class="avatar">${esc((session.name || "?").charAt(0).toUpperCase())}</div></div>
          <div class="who"><strong>${esc(session.name)}</strong><span class="role-pill">${esc(session.superAdmin ? SUPER_ROLE_LABEL : roleLabel(session.role))}</span></div>
          <span class="foot-chev" aria-hidden="true">›</span>
        </div>
        ${designCredit()}
      </aside>
      <div class="main">
        <header class="topbar">
          <button class="menu-btn menu-style-${menuStyle}" id="menu-btn" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="sidebar">
            ${menuInside}
          </button>
          <div class="topbar-title"><strong class="topbar-shop">${esc(shopLabel(settings))}</strong><small id="page-title"></small><small class="biz-date" id="biz-date" title="Business date: sales and shifts are recorded on this date until the night run"></small></div>
          <div class="grow"></div>
          <span class="clock" id="clock"></span>
          <button class="icon-btn bell-btn" id="bell-btn" type="button" aria-label="Notifications" title="Notifications">${icon("bell")}<span class="bell-count" id="bell-count" hidden></span></button>
          <button class="icon-btn" id="theme-btn" aria-label="Toggle dark mode">${icon(document.documentElement.dataset.theme === "dark" ? "sun" : "moon")}</button>
          <button class="avatar-top" id="avatar-top" type="button" aria-label="Your account" title="${esc(session.name || "Account")}">${esc((session.name || "?").charAt(0).toUpperCase())}</button>
        </header>
        <main id="view" class="view"></main>
      </div>
      <nav class="tabbar" aria-label="Main">
        ${tabs.map((p) => `<a class="tab-link" href="#/${p.key}" data-page="${p.key}"><span class="tab-ico" style="--ico:${PAGE_COLOR[p.key] || "#64748b"}">${icon(p.icon)}</span><span>${esc(PAGE_TITLE[p.key])}</span></a>`).join("")}
        ${more ? `<button class="tab-link more-link" id="more-btn" type="button" aria-label="More pages" aria-controls="sidebar" aria-expanded="false"><span class="more-ico menu-btn menu-style-${menuStyle}" aria-hidden="true">${menuInside}</span><span>More</span></button>` : ""}
      </nav>
    </div>`;

  const sidebar = document.getElementById("sidebar");
  const scrim = document.getElementById("scrim");
  const menuBtn = document.getElementById("menu-btn");
  // The bottom bar's More button is linked to the sidebar: it opens and closes it the same way, and its icon turns in step.
  const moreBtn = document.getElementById("more-btn");
  const setDrawer = (open) => {
    sidebar.classList.toggle("open", open);
    scrim.classList.toggle("show", open);
    menuBtn.classList.toggle("is-open", open);
    menuBtn.setAttribute("aria-expanded", String(open));
    if (moreBtn) {
      moreBtn.querySelector(".more-ico")?.classList.toggle("is-open", open);
      moreBtn.setAttribute("aria-expanded", String(open));
      moreBtn.classList.toggle("active", open);
    }
  };
  document.getElementById("menu-btn").addEventListener("click", () => setDrawer(!sidebar.classList.contains("open")));
  moreBtn?.addEventListener("click", () => setDrawer(!sidebar.classList.contains("open")));
  scrim.addEventListener("click", () => setDrawer(false));
  sidebar.querySelectorAll(".nav-link").forEach((a) => a.addEventListener("click", () => setDrawer(false)));
  document.getElementById("theme-btn").addEventListener("click", toggleTheme);
  document.getElementById("bell-btn").addEventListener("click", toggleNotifications);
  const avatarTop = document.getElementById("avatar-top");
  avatarTop.addEventListener("click", () => openAccountMenu(avatarTop));
  const side = document.getElementById("avatar-side");
  side.addEventListener("click", () => openAccountMenu(side));
  side.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openAccountMenu(side); } });

  // The clock follows the shop's time zone (Admin → Shop & rules). Without one, it uses the device's time zone.
  const clockZone = (() => {
    const z = shopZone(settings, "");
    try { if (z) new Intl.DateTimeFormat([], { timeZone: z }); return z || undefined; } catch { return undefined; }
  })();
  const clockFmt = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: clockZone });
  const tick = () => {
    const text = clockFmt.format(new Date());
    const title = clockZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    const bizEl = document.getElementById("biz-date");
    if (bizEl) bizEl.textContent = `Business date ${dmy(todayISO())}${behindNote()}`;
    const top = document.getElementById("clock");
    if (top) { top.textContent = text; top.title = title; }
  };
  clearInterval(clockTimer);
  tick();
  // Once a second, so the time is always live.
  clockTimer = setInterval(tick, 1000);
  startNotifications();
  startDayWatch();
  runStockChecks();
}

/* ───────── router ───────── */

let firstRoute = true;
// Dashboard quick links such as "#/accounting?do=expense" open that form straight away.
const QUICK_ACTIONS = {
  "accounting:expense": '[data-qa="expense"]',
  "purchasing:new": "#pur-add",
  "inventory:stock": "#i-stock",
  "inventory:order": '[data-itab="order"]',
  "partners:customer": "#pt-new",
};

async function route(opts = {}) {
  const allowed = screenPages();
  const [hashKey, hashQuery = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const key = hashKey || allowed[0];
  const page = PAGES[key] ? key : allowed[0];
  const quickAction = new URLSearchParams(hashQuery).get("do") || "";
  const el = document.getElementById("view");
  if (!el) return;
  const token = ++routeToken;
  startSessionLog("resume");
  if (page !== lastLoggedPage) {
    lastLoggedPage = page;
    logActivity("page.open", { page: PAGE_TITLE[page] });
  }

  document.querySelectorAll("[data-page]").forEach((a) => a.classList.toggle("active", a.dataset.page === page));
  document.getElementById("page-title").textContent = PAGE_TITLE[page];
  document.title = `${PAGE_TITLE[page]} · ${settings.shopName}`;

  // Sales reports open from the Sell and Bills screens, so anyone who can use either of them can read it.
  const canOpen = page === "superadmin" ? session.superAdmin : (licenseBlocks(page) || moduleOff(page)) ? false : page === "salesreports" ? (can("pos") || can("bills")) : page === "whatsapp" ? (whatsapp.enabled && can("whatsapp")) : page === "activity" ? (can("activity") || can("staffsessions")) : can(page);
  if (!canOpen) {
    el.innerHTML = `
      <div class="empty-state card">${icon("alert")}<h3>${licenseBlocks(page) ? "Licence expired" : moduleOff(page) ? "Module switched off" : "Access denied"}</h3>
      <p class="muted">${licenseBlocks(page) ? "The licence has expired, so only reports stay open. Ask the software provider to renew it." : moduleOff(page) ? "The super admin has switched this module off for the shop." : `Your role (${esc(roles[session.role]?.label || "")}) cannot open this page. Ask an administrator if you need it.`}</p></div>`;
    return;
  }

  // The first page after sign-in is already covered by the start-up loader, so it does not get a second one.
  const loader = firstRoute || opts.quiet ? null : showRouteLoader(`Opening ${PAGE_TITLE[page]}…`);
  firstRoute = false;
  el.innerHTML = `<div class="skeleton-grid"><div class="skeleton"></div><div class="skeleton"></div></div>`;
  try {
    const mod = await import(`./pages/${page}.js`);
    if (token !== routeToken) return;
    el.innerHTML = "";
    await withTimeout(mod.render(el), 25000);
    gateButtons(el);
    // Opened from a night close check: a link back to that day's end of day process.
    const back = new URLSearchParams(location.hash.split("?")[1] || "").get("back");
    if (back && back.includes("|")) {
      const [target, day] = back.split("|");
      const bar = document.createElement("div");
      bar.className = "back-banner";
      bar.innerHTML = `<a class="btn ghost sm" href="#/${esc(target)}?date=${encodeURIComponent(day)}&review=1">${icon("arrowLeft")}<span>Back to end of day process for ${esc(day)}</span></a>`;
      el.prepend(bar);
    }
    // After a save or delete, the same tab that was open is shown again.
    if (restoreTabs && restoreTabs.page === page) {
      const keep = restoreTabs.selectors;
      restoreTabs = null;
      keep.forEach((sel) => el.querySelector(sel)?.click());
    }
    if (quickAction) history.replaceState(null, "", `#/${page}`);
    el.querySelector(QUICK_ACTIONS[`${page}:${quickAction}`] || "__none__")?.click();
    el.classList.remove("enter");
    void el.offsetWidth; // restart the enter animation
    el.classList.add("enter");
  } catch (err) {
    console.error(err);
    if (token === routeToken) {
      const denied = /permission|insufficient/i.test(err.message || "");
      el.innerHTML = `
        <div class="empty-state card">${icon("alert")}<h3>${err.timeout ? "Connection is slow" : denied ? "Not allowed by the database" : "Something went wrong"}</h3>
        <p class="muted">${esc(err.message)}</p>
        <button class="btn primary sm" type="button" id="route-retry">${icon("sync")}<span>Try again</span></button></div>`;
      el.querySelector("#route-retry")?.addEventListener("click", () => route());
    }
  } finally {
    await hideRouteLoader(loader);
  }
}

// Set just before a refresh: which tab buttons were open, so they can be shown again.
let restoreTabs = null;
let refreshTimer = null;
// Sell and WhatsApp are left alone: a redraw would wipe the open cart or chat (both update live anyway).
const NO_LIVE_REFRESH = new Set(["pos", "whatsapp"]);
const TAB_ATTRS = ["data-group", "data-tab", "data-pb", "data-wtab", "data-mode"];
function refreshCurrentScreen() {
  const key = location.hash.replace(/^#\/?/, "").split("?")[0] || screenPages()[0];
  const page = PAGES[key] ? key : screenPages()[0];
  const view = document.getElementById("view");
  if (!view || NO_LIVE_REFRESH.has(page)) return;
  const selectors = [...view.querySelectorAll(".tab.active")].map((b) => {
    const attr = TAB_ATTRS.find((a) => b.hasAttribute(a));
    return attr ? `[${attr}="${CSS.escape(b.getAttribute(attr))}"]` : "";
  }).filter(Boolean);
  restoreTabs = { page, selectors };
  route({ quiet: true });
}
window.addEventListener("medipos:changed", () => {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshCurrentScreen, 300);
});
window.addEventListener("hashchange", route);
startUpdateWatch();

/* ───────── boot & auth state ───────── */

restoreTheme();
// Icon-only buttons (edit, delete, refresh and the like) show their name when the mouse rests on them.
// The name comes from aria-label, so every icon button gets a tooltip without changing each screen.
document.addEventListener("pointerover", (e) => {
  const b = e.target.closest?.(".icon-btn[aria-label]:not([title])");
  if (b) b.title = b.getAttribute("aria-label");
});
// Never leave the page blank: draw the loader straight away. On a first visit or after clearing browser data
// there is no saved style yet, so the default loader shows until the shop's own style arrives.
showSplash(root, "Loading…");
// Branding must never hold up the sign-in page: wait at most 4 seconds for it.
const brandingFetch = loadBranding();
const licenseFetch = loadLicense();
const brandingReady = Promise.race([
  Promise.all([brandingFetch, licenseFetch]),
  new Promise((resolve) => setTimeout(resolve, 4000)),
]);

// Shows a startup error on the loading screen so it can be reported.
function showStartupError(err) {
  console.error(err);
  setState("boot");
  root.innerHTML = `
    <section class="splash" role="alert">
      <div class="splash-bg" aria-hidden="true"></div>
      <div class="splash-core">
        <h1 class="splash-name">${esc(shopLabel(settings))} could not start</h1>
        <p class="splash-msg">${esc(err?.message || String(err))}</p>
        <button class="btn primary" type="button" id="retry-btn">Try again</button>
      </div>
      ${designCredit()}
    </section>`;
  document.getElementById("retry-btn")?.addEventListener("click", () => location.reload());
}

onAuthStateChanged(auth, async (user) => {
  try {
    await handleAuthChange(user);
  } catch (err) {
    showStartupError(err);
  }
});

/* ───────── sign-in code: for staff whose account asks for one at every sign-in ───────── */

const OTP_KEY = "medipos.otp";

// True when this tab already confirmed the code for this same sign-in (a page reload does not ask again).
async function codePassed(user) {
  const claims = (await user.getIdTokenResult()).claims;
  return claims.otp === true && sessionStorage.getItem(OTP_KEY) === user.uid;
}

function showSignInCode(user) {
  setState("login");
  root.innerHTML = `
    <section class="login-screen">
      <div class="login-art" aria-hidden="true"><span class="orb o1"></span><span class="orb o2"></span><span class="orb o3"></span></div>
      <div class="login-card code-card">
        ${logoHtml(icon("shield"))}
        <div class="code-badge" aria-hidden="true">${icon("shield")}</div>
        <h1>Confirm it is you</h1>
        <p class="muted small code-help" id="code-help">Sending a 6-digit code to your email…</p>
        <form id="code-form" autocomplete="one-time-code">
          <input id="code-input" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••" aria-label="6-digit code" required />
          <button class="btn primary block xl" type="submit" id="code-btn">${icon("check")}<span>Continue</span></button>
        </form>
        <p class="error-text" id="code-msg" role="status"></p>
        <div class="code-row">
          <button class="link-btn" type="button" id="code-resend">Send a new code</button>
          <button class="link-btn" type="button" id="code-out">Back to sign in</button>
        </div>
      </div>
    </section>`;
  const help = root.querySelector("#code-help");
  const msg = root.querySelector("#code-msg");
  const resendBtn = root.querySelector("#code-resend");
  let resendTimer = null;
  // Counts down before a new code can be asked for, so an older code is not replaced by accident.
  const startResendTimer = (seconds) => {
    clearInterval(resendTimer);
    let left = seconds;
    const paint = () => {
      if (!resendBtn.isConnected) return clearInterval(resendTimer);
      resendBtn.disabled = left > 0;
      resendBtn.textContent = left > 0 ? `Send a new code in ${left}s` : "Send a new code";
      if (left <= 0) clearInterval(resendTimer);
    };
    paint();
    resendTimer = setInterval(() => { left -= 1; paint(); }, 1000);
  };
  const send = async () => {
    msg.textContent = "";
    resendBtn.disabled = true;
    try {
      const out = await post("/api/auth/login-otp-request", {}, { secure: true });
      help.textContent = `We sent a 6-digit code to ${out.sentTo}. Only the newest code works.`;
      startResendTimer(60);
    } catch (err) {
      help.textContent = "Check your email for the code.";
      msg.textContent = err.message;
      startResendTimer(0);
    }
  };
  root.querySelector("#code-resend").addEventListener("click", send);
  root.querySelector("#code-out").addEventListener("click", () => signOut(auth));
  root.querySelector("#code-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    msg.textContent = "";
    try {
      // The button spins while the code is checked, so a press is never silent.
      await withBusy(root.querySelector("#code-btn"), async () => {
        await post("/api/auth/login-otp-verify", { code: root.querySelector("#code-input").value.trim() }, { secure: true });
        // Refresh the token so the database rules see the confirmed state at once.
        await user.getIdToken(true);
        sessionStorage.setItem(OTP_KEY, user.uid);
        await handleAuthChange(user);
      });
    } catch (err) {
      msg.textContent = err.message;
    }
  });
  send();
}

async function handleAuthChange(user) {
  if (!isConfigured()) return showSetup();
  if (!user) {
    stopIdleLogout();
    sessionStorage.removeItem(OTP_KEY);
    // Logging out clears the page address, so the next sign-in starts at the dashboard.
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  }
  // Wait for the saved loading style and shop name before the first loader is drawn, so only the one chosen in Branding is ever shown.
  // The sign-in page waits at most 1.5 seconds for the shop's name and style, so a slow connection does not hold it back.
  await (user ? brandingReady : Promise.race([brandingReady, new Promise((resolve) => setTimeout(resolve, 1500))]));
  showSplash(root, "Checking your session…");
  if (!user) {
    showLogin(pendingMessage || takeSignInNote());
    pendingMessage = "";
    // The shop name and logo come from the database; on a cold start they can arrive after the sign-in page.
    // Redraw the page once they arrive, unless the person has already started typing.
    // Redraw only when the name or logo really changed, so the page does not blink on a normal start.
    brandingFetch.then(() => {
      if (brandingKey() === loginDrawnWith) return;
      const typed = [...root.querySelectorAll(".login-screen input")].some((input) => input.value);
      if (!user && root.querySelector(".login-screen") && !typed) showLogin(pendingMessage);
    });
    return;
  }
  try {
    // Read the staff profile first: settings are only readable by active staff.
    const snap = await withTimeout(getDoc(doc(db, "users", user.uid)));
    const p = snap.exists() ? snap.data() : null;
    if (!p) {
      pendingMessage = `No staff profile found for this login. Create users/${user.uid} in Firestore (see README).`;
      await endStartup();
      return;
    }
    if (p.lockedAt) {
      pendingMessage = "This account is locked after too many wrong passwords. Ask an administrator to unlock it.";
      await endStartup();
      return;
    }
    // Load the saved role list first, so roles the admin created (not only the built-in ones) are recognised.
    await withTimeout(loadSettings()).catch((err) => {
      if (err.timeout) throw err; // a slow connection is not a permissions problem
      /* an inactive profile cannot read settings; the check below still applies */
    });
    // The super admin role name is accepted only with the super admin flag, which only the console can set.
    if (p.active !== true || !(roles[p.role] || (p.role === SUPER_ROLE && p.superAdmin === true))) {
      pendingMessage = `Profile is inactive or has an unknown role ("${p.role ?? "none"}"). Check active = true and role = admin in Firestore.`;
      await endStartup();
      return;
    }
    // A correct sign-in clears any wrong-password count from earlier attempts.
    if ((p.failedLogins || 0) > 0) post("/api/auth/login-lock", { action: "ok" }, { secure: true }).catch(() => { /* try again next sign-in */ });
    // Temporary password: nothing else is available until the user sets their own.
    if (p.mustChangePassword === true) {
      showForcePasswordChange(user);
      return;
    }
    if (p.requireOtp === true && !(await withTimeout(codePassed(user)))) return showSignInCode(user);
    const splashShownAt = Date.now();
    showSplash(root, "Loading your workspace…");
    const rolesExist = await withTimeout(loadSettings());
    // The closed-day records set the business date, so they are read before anything is drawn.
    await withTimeout(loadDayRecords()).catch(() => null);
    if (fullAccess()) await syncPublicBranding();
    // First sign-in after setup: create the role matrix from the defaults so it can be edited.
    if (!rolesExist && p.role === "admin") {
      await setDoc(doc(db, "settings", "roles"), structuredClone(DEFAULT_ROLES));
      await loadSettings();
    }
    Object.assign(session, { uid: user.uid, name: p.name || user.email, email: user.email, role: p.role, access: p.access || null, branch: p.branch || "", superAdmin: p.superAdmin === true });
    // Keep the loading scene on screen long enough to be seen, even on a fast connection.
    await new Promise((r) => setTimeout(r, Math.max(0, 1200 - (Date.now() - splashShownAt))));
    buildShell();
    startIdleLogout((message) => { pendingMessage = message; });
    // A reload returns to the same page. Any other sign-in opens the dashboard.
    // A new tab or a link to a page opens that page, if this person may see it.
    const back = (takeReturnPage() || location.hash).replace(/^#\/?/, "");
    const home = back && screenPages().includes(back) ? back : (can("dashboard") ? "dashboard" : screenPages()[0]);
    if (location.hash !== `#/${home}`) location.hash = `#/${home}`;
    else route();
  } catch (err) {
    console.error(err);
    // A slow connection shows a retry screen and keeps the session, so the person is not signed out by mistake.
    if (err.timeout) return showStartupError(err);
    pendingMessage = `Could not load your profile: ${err.message}`;
    await endStartup();
  }
}
