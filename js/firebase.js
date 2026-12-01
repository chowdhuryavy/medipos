import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut as signOutAuth,
  createUserWithEmailAndPassword, sendPasswordResetEmail, updatePassword,
  reauthenticateWithCredential, EmailAuthProvider, setPersistence, browserLocalPersistence, browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, runTransaction, serverTimestamp, increment,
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
  let synced = false;
  try {
    await Promise.race([
      waitForPendingWrites(db),
      new Promise((_, reject) => setTimeout(() => reject(new Error("pending")), 4000)),
    ]);
    synced = true;
  } catch {
    synced = false;
  }
  if (!synced && !window.confirm("Some changes on this device have not reached the server yet. Signing out now will delete them. Sign out anyway?")) {
    return;
  }
  await signOutAuth(auth);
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
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, runTransaction, serverTimestamp, increment,
  onSnapshot, writeBatch, arrayUnion, deleteField,
};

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
    await addDoc(collection(db, "audit"), {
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
