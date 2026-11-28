// The one "Designed by" line and version badge. The sign-in page, the splash screens and the sidebar all use this.
// Style lives in css/styles.css under ".app-credit" only.
import { APP_VERSION } from "./config.js";
import { esc } from "./core.js";

// rights: true on the sign-in page, which adds the copyright line with the version beside it.
export function designCredit({ rights = false } = {}) {
  const ver = `<span class="ac-ver">Version ${esc(APP_VERSION)}</span>`;
  if (!rights) return `<div class="app-credit"><span class="ac-by">Designed by Avy</span>${ver}</div>`;
  return `<div class="login-foot"><div class="app-credit"><span class="ac-by">Designed by Avy</span></div>
        <div class="login-rights-row"><p class="login-rights">© ${new Date().getFullYear()} Perfection. All rights reserved.</p>${ver}</div></div>`;
}
