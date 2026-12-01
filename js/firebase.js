import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut as signOutAuth,
  createUserWithEmailAndPassword, sendPasswordResetEmail, updatePassword,
  reauthenticateWithCredential, EmailAuthProvider, setPersistence, browserLocalPersistence, browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc as fsSetDoc, addDoc as fsAddDoc, updateDoc as fsUpdateDoc, deleteDoc as fsDeleteDoc,
  query, where, orderBy, limit, runTransaction as fsRunTransaction, serverTimestamp, increment,
  onSnapshot, writeBatch, arrayUnion, deleteField,
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  waitForPendingWrites, terminate, clearIndexedDbPersistence,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import { firebaseConfig } from "./config.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
// Keep a copy of the data on this device, so screens that were opened before load at once and reloads take less time.
// Falls back to the normal connection if the browser cannot store data (for example in private mode).
export const db = (() => {
  try {
    return initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  } catch (err) {
    console.warn("Offline data cache unavailable:", err.message);
    return getFirestore(app);
  }
})();

/**
 * Signs out. On the main sign-in, it also removes this device's copy of the data, so the next person on a shared
 * computer cannot see it. If some changes have not reached the server yet, it asks first, because removing the copy
 * would lose them. Other sign-outs (for example the secondary admin account) are passed straight through.
 */
export async function signOut(instance = auth, reason = "manual") {
  if (instance !== auth) return signOutAuth(instance);
  // Logged first; the pending-writes wait below lets this entry reach the server before local data is removed.
  if (sessionId()) {
    const started = Number(sessionStorage.getItem(SESSION_START_KEY)) || Date.now();
    logActivity("session.logout", { reason, minutes: Math.round((Date.now() - started) / 60000) });
    try { sessionStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_START_KEY); } catch { /* storage unavailable */ }
  }
  // The sign-out log entry above is itself a pending write, so give a slow connection time to confirm it.
  let synced = false;
  showSaving();
  try {
    await Promise.race([
      waitForPendingWrites(db),
      new Promise((_, reject) => setTimeout(() => reject(new Error("pending")), 12000)),
    ]);
    synced = true;
  } catch {
    synced = false;
  } finally {
    savePill?.classList.remove("show");
  }
  // Only a person's own sign-out asks, and only that path removes the local copy. An automatic sign-out (the browser was closed, or the idle timer) never asks,
  // so the unsent changes stay on the device and are sent the next time they can be.
  const automatic = reason !== "manual";
  if (!synced && !automatic && !window.confirm("Some changes on this device have not reached the server yet. Signing out now will delete them. Sign out anyway?")) {
    return;
  }
  await signOutAuth(auth);
  if (!synced && automatic) {
    location.reload();
    return;
  }
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch {
    /* the copy could not be cleared: the sign-in still ends */
  }
  // A fresh page after sign-out, so nothing from the last person stays in memory.
  location.reload();
}

// Sign-in is kept by the browser, so a new tab opens signed in. session-tabs.js signs out when the browser is closed.
setPersistence(auth, browserLocalPersistence).catch((err) => console.warn("Session persistence unavailable:", err.message));

// Re-export the SDK helpers so feature modules import from one place.
export {
  initializeApp, deleteApp, getAuth,
  onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendPasswordResetEmail, updatePassword,
  reauthenticateWithCredential, EmailAuthProvider, setPersistence, browserLocalPersistence, browserSessionPersistence,
  collection, doc, getDoc, getDocs,
  query, where, orderBy, limit, serverTimestamp, increment,
  onSnapshot, writeBatch, arrayUnion, deleteField,
};

/* ───────── Saving feedback: every explicit write shows "Saving…", then the screen refreshes ───────── */
let writesPending = 0;
let savePill = null;
function showSaving() {
  if (!savePill) {
    savePill = document.createElement("div");
    savePill.id = "save-pill";
    savePill.setAttribute("role", "status");
    savePill.innerHTML = '<span class="save-spin" aria-hidden="true"></span><span>Saving…</span>';
    document.body.appendChild(savePill);
  }
  savePill.classList.add("show");
}
function writeDone() {
  writesPending = Math.max(0, writesPending - 1);
  if (writesPending === 0) {
    savePill?.classList.remove("show");
    window.dispatchEvent(new Event("medipos:changed"));
  }
}
function tracked(promise) {
  writesPending++;
  showSaving();
  return promise.then((r) => { writeDone(); return r; }, (e) => { writeDone(); throw e; });
}
export const setDoc = (...args) => tracked(fsSetDoc(...args));
export const addDoc = (...args) => tracked(fsAddDoc(...args));
export const updateDoc = (...args) => tracked(fsUpdateDoc(...args));
export const deleteDoc = (...args) => tracked(fsDeleteDoc(...args));
export const runTransaction = (...args) => tracked(fsRunTransaction(...args));
// Writes that happen on every keystroke or cart change (the Sell draft). They do not show the pill or refresh the screen.
export const quietWrites = { setDoc: fsSetDoc, addDoc: fsAddDoc, updateDoc: fsUpdateDoc, deleteDoc: fsDeleteDoc };

/* ───────── Activity: every session from sign-in to sign-out ───────── */

const SESSION_KEY = "mediposSession";
const SESSION_START_KEY = "mediposSessionStart";

/** The id of this tab's session. A new tab starts a new session; a reload keeps it. */
export function sessionId() {
  try { return sessionStorage.getItem(SESSION_KEY) || ""; } catch { return ""; }
}

/** Device details written at sign-in, so the activity log shows where a session was used. */
export function deviceInfo() {
  return {
    browser: navigator.userAgent || "",
    platform: navigator.platform || "",
    language: navigator.language || "",
    screen: `${screen.width}x${screen.height}`,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
  };
}

/** Writes one entry to the activity log for the signed-in person, tagged with the session. Never throws. */
export async function logActivity(action, details = {}) {
  try {
    const u = auth.currentUser;
    if (!u) return;
    await fsAddDoc(collection(db, "audit"), {
      action, details, sid: sessionId(), page: location.hash.replace(/^#\/?/, "").split("?")[0] || "",
      by: u.displayName || u.email || "", byUid: u.uid, at: serverTimestamp(),
    });
  } catch (err) {
    console.warn("Activity not recorded", err);
  }
}

/** Starts this tab's session: "login" after a sign-in, "resume" when the tab opens while still signed in. */
export function startSessionLog(how = "login") {
  if (sessionId() || !auth.currentUser) return;
  try {
    sessionStorage.setItem(SESSION_KEY, crypto.randomUUID());
    sessionStorage.setItem(SESSION_START_KEY, String(Date.now()));
  } catch {
    return;
  }
  logActivity(how === "login" ? "session.login" : "session.resume", deviceInfo());
}
