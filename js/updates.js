// Tells people when a newer release is live, so they can reload at a time that suits them.
import { VERSION } from "./version.js";
import { esc } from "./core.js";

async function liveVersion() {
  const res = await fetch(`/js/version.js?check=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) return "";
  return (((await res.text()).match(/VERSION = "([^"]+)"/)) || [])[1] || "";
}

/** True when version a is a higher release than b (compares 1.3.45 against 1.3.11 by number, not text). */
function isNewer(a, b) {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** Waits until the server serves the given version (after an admin goes back to an earlier release). */
export async function waitForLiveVersion(target, timeoutMs = 90000) {
  if (!target) { await new Promise((r) => setTimeout(r, 15000)); return false; }
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 3000));
    const live = await liveVersion().catch(() => "");
    if (live === target) return true;
  }
  return false;
}

function showBanner(latest) {
  let bar = document.getElementById("update-banner");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "update-banner";
    bar.className = "update-banner";
    bar.setAttribute("role", "status");
    document.body.appendChild(bar);
  }
  bar.innerHTML = `
    <div class="ub-text">${isNewer(latest, VERSION)
      ? `<strong>New version ${esc(latest)} is ready</strong><small>You are on ${esc(VERSION)}. Save your work, then reload.</small>`
      : `<strong>Version ${esc(latest)} is now live</strong><small>You are on ${esc(VERSION)}. Save your work, then reload to switch.</small>`}</div>
    <button type="button" class="btn primary sm" id="ub-reload">Reload</button>`;
  bar.querySelector("#ub-reload").addEventListener("click", reloadFresh);
}

/**
 * Reloads with the new release. The saved app shell can still hold the old scripts, and the page would then
 * see the newer version again. So the shell is removed first; the reload fetches every file from the server,
 * and the app registers its shell again on the way back.
 */
export async function reloadFresh() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.unregister();
    if (window.caches) for (const key of await caches.keys()) await caches.delete(key);
  } catch { /* offline or blocked: a plain reload still runs */ }
  location.reload();
}

/** Checks every 2 minutes, and whenever the person comes back to the app. */
export function checkForUpdate() {
  return liveVersion().then((latest) => {
    if (latest && latest !== VERSION) showBanner(latest);
  }).catch(() => { /* offline: the next check will try again */ });
}

export function startUpdateWatch() {
  checkForUpdate();
  // No timer: the check runs when the app opens and whenever the page comes back into view. Phones pause timers while the browser is in the background, so also check whenever the page comes back.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });
  window.addEventListener("focus", checkForUpdate);
  window.addEventListener("pageshow", checkForUpdate);
}
