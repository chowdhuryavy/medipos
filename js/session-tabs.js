// Keeps the sign-in across tabs, but signs the person out once the browser has been closed.
// Sign-in is stored for the browser (so a new tab opens already signed in). Every open MediPOS page writes the
// current time to localStorage every few seconds. When a page opens and that time is long past, no page was
// running, so the browser was closed. (A count of open pages is not used: it stays up after a crash or force-quit.)
import { auth, onAuthStateChanged, signOut } from "./firebase.js";

const BEAT_KEY = "medipos.lastAlive";
const BEAT_EVERY_MS = 5000;
// Longer than a background tab's throttled timer, so another open tab is not mistaken for a closed browser.
const CLOSED_AFTER_MS = 90000;

// A phone that puts the browser to sleep, or discards a background tab and reloads it, also stops the heartbeat.
// Session storage belongs to the tab itself: it survives such a reload, and a closed browser clears it. So a page that
// finds the tab marker already set is a reload of an open tab, never a closed browser.
const TAB_KEY = "medipos.tabOpen";
const tabWasOpen = (() => { try { return sessionStorage.getItem(TAB_KEY) === "1"; } catch { return false; } })();
try { sessionStorage.setItem(TAB_KEY, "1"); } catch { /* storage unavailable */ }

const lastBeat = Number(localStorage.getItem(BEAT_KEY) || 0);
const browserWasClosed = !tabWasOpen && (!lastBeat || Date.now() - lastBeat > CLOSED_AFTER_MS);

const beat = () => localStorage.setItem(BEAT_KEY, String(Date.now()));
beat();
setInterval(beat, BEAT_EVERY_MS);

// Only a session that was already saved when the page opened is checked. A person signing in now is not.
let restoringSession = true;
onAuthStateChanged(auth, (user) => {
  if (!restoringSession) return;
  restoringSession = false;
  if (user && browserWasClosed) signOut(auth, "closed");
});
