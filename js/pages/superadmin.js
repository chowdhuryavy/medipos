// Super admin (the app owner only): the licence, and which Administration areas property admin may open.
import { esc, icon, toast, session, license, licenseState, adminAccess, onSubmit, audit, dmy } from "../core.js";
import { db, doc, setDoc, serverTimestamp } from "../firebase.js";

// Screens that stay open to view after the licence expires (the rules use the same list).
const KEEP = [
  ["reports", "Reports"], ["salesreports", "Sales reports"], ["dashboard", "Dashboard"],
  ["accounting", "Accounting"], ["aging", "Aging"], ["vat", "VAT"],
];
// Administration areas property admin can be given or refused. Keys match the rules (can('admin-…')).
const AREAS = [
  ["admin-staff", "Staff & locked accounts"],
  ["admin-settings", "Shop, rules, approvals, app version, health and buttons"],
  ["admin-email", "Email test & templates"],
  ["admin-lists", "Lists & payments"],
  ["admin-discounts", "Discounts"],
  ["admin-roles", "Role access"],
  ["admin-branding", "Branding & loading screen"],
  ["admin-reports", "Scheduled reports"],
  ["admin-backup", "Daily backup"],
  ["admin-reset", "Reset transactions"],
  ["admin-integrations", "Integrations & WhatsApp"],
  ["admin-audit", "Audit log"],
];

export async function render(el) {
  if (!session.superAdmin) {
    el.innerHTML = `<div class="empty-state card">${icon("alert")}<h3>Access denied</h3><p class="muted">Only the super admin opens this page.</p></div>`;
    return;
  }
  const paint = () => {
    const st = licenseState();
    const status = !st.set ? "No licence date is set, so nothing expires."
      : st.expired ? `Expired on ${dmy(st.expiresOn)}. Only the kept screens are open to staff.`
      : `Valid until ${dmy(st.expiresOn)} (${st.daysLeft} day${st.daysLeft === 1 ? "" : "s"} left).`;
    el.innerHTML = `
      <div class="page-head"><h2>${icon("shield")} Super admin</h2></div>
      <p class="muted small">Only the app owner sees this page. Changes show on the loading screen at the next start on each device.</p>

      <section class="card stack">
        <h3>Licence</h3>
        <p class="${st.expired ? "adm-warn" : st.set ? "adm-ok" : ""}">${esc(status)}</p>
        <form id="sa-lic" class="stack" novalidate>
          <label>Licence valid until (leave empty for no expiry)
            <input type="date" name="until" value="${esc(license.expiresOn)}">
          </label>
          <p class="small muted">After expiry, staff can still open these screens (view only):</p>
          <div class="sa-grid">
            ${KEEP.map(([k, l]) => `<label class="check"><input type="checkbox" name="keep" value="${k}" ${license.keepPages.includes(k) ? "checked" : ""}> ${esc(l)}</label>`).join("")}
          </div>
          <div class="form-actions"><button class="btn primary" type="submit">Save licence</button></div>
        </form>
      </section>

      <section class="card stack">
        <h3>Property admin access</h3>
        <p class="small muted">Untick an Administration area to hide it from property admin. Super admin always has all of them.</p>
        <form id="sa-acc" class="stack" novalidate>
          ${AREAS.map(([k, l]) => `<label class="check"><input type="checkbox" name="area" value="${k}" ${adminAccess.tabs?.[k] !== false ? "checked" : ""}> ${esc(l)}</label>`).join("")}
          <div class="form-actions"><button class="btn primary" type="submit">Save access</button></div>
        </form>
      </section>`;

    onSubmit(el.querySelector("#sa-lic"), async (e) => {
      const until = String(new FormData(e.target).get("until") || "");
      if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error("Pick a valid date, or leave it empty.");
      const keepPages = new FormData(e.target).getAll("keep").map(String);
      // Saved as the end of the chosen day on this device's clock. With no date the field is left out, so nothing expires.
      const expiresAtMs = until ? new Date(`${until}T23:59:59`).getTime() : 0;
      const body = { keepPages, updatedAt: serverTimestamp(), updatedBy: session.name };
      if (until) Object.assign(body, { expiresAtMs, expiresOn: until });
      await setDoc(doc(db, "settings", "license"), body);
      Object.assign(license, { expiresAtMs, expiresOn: until, keepPages });
      await audit("license.update", { expiresOn: until || "none", keepPages });
      toast("Licence saved.");
      paint();
    });

    onSubmit(el.querySelector("#sa-acc"), async (e) => {
      const checked = new Set(new FormData(e.target).getAll("area").map(String));
      const tabs = Object.fromEntries(AREAS.map(([k]) => [k, checked.has(k)]));
      await setDoc(doc(db, "settings", "adminAccess"), { tabs, updatedAt: serverTimestamp(), updatedBy: session.name });
      adminAccess.tabs = tabs;
      await audit("adminAccess.update", { off: AREAS.filter(([k]) => !checked.has(k)).map(([k]) => k) });
      toast("Property admin access saved.");
      paint();
    });
  };
  paint();
}
