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
export async function signOut(instance = auth) {
  if (instance !== auth) return signOutAuth(instance);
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
