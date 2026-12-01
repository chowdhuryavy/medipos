// Administration > WhatsApp: switches (menu on/off, sending active/inactive), the Meta connection,
// and which documents go to customers, suppliers and staff, and which are sent automatically.
import { db, doc, getDoc, setDoc, serverTimestamp } from "./firebase.js";
import { esc, toast, icon, audit, reloadKeepingPage, whatsapp } from "./core.js";
import { post } from "./api.js";
import { WA_DOCUMENTS, docSettings } from "./whatsapp-docs.js";

const randomHex = (bytes = 16) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function viewWhatsAppSetup(body) {
  const snap = await getDoc(doc(db, "settings", "whatsapp"));
  const cfg = snap.exists() ? snap.data() : {};
  const hookUrl = `${location.origin}/api/whatsapp?hook=1`;
  const on = (v) => (v ? '<span class="badge ok">On</span>' : '<span class="badge">Off</span>');
  const docRows = WA_DOCUMENTS.map((d) => {
    const s = docSettings(cfg, d.key);
    return `<tr data-doc="${esc(d.key)}">
      <td data-label="Document"><strong>${esc(d.label)}</strong><div class="muted small">${esc(d.hint)}</div></td>
      <td data-label="Customers"><input type="checkbox" data-f="customers" ${s.customers ? "checked" : ""} ${d.to.customers ? "" : "disabled"} /></td>
      <td data-label="Suppliers"><input type="checkbox" data-f="suppliers" ${s.suppliers ? "checked" : ""} ${d.to.suppliers ? "" : "disabled"} /></td>
      <td data-label="Staff"><input type="checkbox" data-f="staff" ${s.staff ? "checked" : ""} ${d.to.staff ? "" : "disabled"} /></td>
      <td data-label="Automatic"><input type="checkbox" data-f="auto" ${s.auto ? "checked" : ""} ${d.auto ? "" : "disabled"} /></td>
      <td data-label="Template"><input data-f="template" value="${esc(s.template)}" placeholder="Approved template name" autocomplete="off" /></td>
    </tr>`;
  }).join("");

  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>WhatsApp</h3><div class="grow"></div>${on(cfg.enabled)} <span class="muted small">menu</span> ${cfg.active ? '<span class="badge ok">Active</span>' : '<span class="badge">Inactive</span>'} <span class="muted small">sending</span></div>
      <p class="muted small">Messages go through Meta's WhatsApp Cloud API. The token and app secret are kept on the server and cannot be read back here.</p>

      <h4>Status</h4>
      <form id="wa-state" class="form-grid">
        <label class="check"><input type="checkbox" name="enabled" ${cfg.enabled ? "checked" : ""} /> <span><strong>On</strong>: show WhatsApp in the menu for people who may open it</span></label>
        <label class="check"><input type="checkbox" name="active" ${cfg.active ? "checked" : ""} /> <span><strong>Active</strong>: send messages and run automatic documents</span></label>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("check")}<span>Save status</span></button></div>
      </form>

      <h4>Connection</h4>
      <form id="wa-conn" class="form-grid">
        <label>Phone number ID<input name="phoneNumberId" value="${esc(cfg.phoneNumberId || "")}" autocomplete="off" /></label>
        <label>WhatsApp Business account ID<input name="businessAccountId" value="${esc(cfg.businessAccountId || "")}" autocomplete="off" /></label>
        <label>Default country code<input name="defaultCountryCode" value="${esc(cfg.defaultCountryCode || "880")}" inputmode="numeric" /></label>
        <label>Template language<input name="languageCode" value="${esc(cfg.languageCode || "en")}" /></label>
        <label>Access token <span class="muted small">(${cfg.hasToken ? "saved; type to replace" : "not saved"})</span><input name="token" type="password" autocomplete="new-password" placeholder="Leave blank to keep" /></label>
        <label>App secret <span class="muted small">(${cfg.hasAppSecret ? "saved; type to replace" : "not saved"})</span><input name="appSecret" type="password" autocomplete="new-password" placeholder="Leave blank to keep" /></label>
        <label class="span-2">Webhook address (paste into Meta)<input value="${esc(hookUrl)}" readonly /></label>
        <label class="span-2">Verify token (paste into Meta)<input id="wa-verify" value="${esc(cfg.verifyToken || "")}" readonly /></label>
        <div class="form-actions span-2">
          <button class="btn ghost" type="button" id="wa-regen">${icon("refresh")}<span>New verify token</span></button>
          <button class="btn ghost" type="button" id="wa-test">${icon("send")}<span>Test connection</span></button>
          <button class="btn primary" type="submit">${icon("check")}<span>Save connection</span></button>
        </div>
      </form>

      <div id="wa-check" class="wa-check"></div>

      <h4>Documents: who receives them</h4>
      <p class="muted small">A document is sent only to the groups ticked here. Automatic documents are sent by the system, for example a receipt after a sale. Templates are needed for messages sent more than 24 hours after a customer last wrote to the shop; create them in Meta Business Manager and enter the name here. A receipt template must take three values in order: shop name, invoice number and total.</p>
      <div class="table-wrap"><table class="stack-mobile" id="wa-docs">
        <thead><tr><th>Document</th><th>Customers</th><th>Suppliers</th><th>Staff</th><th>Automatic</th><th>Template</th></tr></thead>
        <tbody>${docRows}</tbody>
      </table></div>
      <div class="form-actions"><button class="btn primary" type="button" id="wa-docs-save">${icon("check")}<span>Save documents</span></button></div>

      <h4>Setup steps</h4>
      <ol class="muted small">
        <li>Create a Meta app with the WhatsApp product and add the shop's number.</li>
        <li>Copy the phone number ID and the business account ID into Connection.</li>
        <li>Create a permanent system-user access token with WhatsApp messaging rights, and paste it as the access token.</li>
        <li>Copy the app secret from the app settings and paste it.</li>
        <li>In WhatsApp &gt; Configuration, set the webhook address and the verify token above, then subscribe to <em>messages</em>.</li>
        <li>Press Test connection, then save and set Status to Active.</li>
      </ol>
    </section>`;

  body.querySelector("#wa-state").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const enabled = f.enabled.checked, active = f.active.checked;
    try {
      await setDoc(doc(db, "settings", "whatsapp"), { enabled, active, updatedAt: serverTimestamp() }, { merge: true });
      await audit("whatsapp.status", { enabled, active });
      toast("Status saved", "success");
      if (enabled !== whatsapp.enabled) setTimeout(() => reloadKeepingPage(), 800); // the menu is built at start-up
    } catch (err) { toast(err.message, "error"); }
  });

  body.querySelector("#wa-conn").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const patch = {
      phoneNumberId: f.phoneNumberId.value.trim(), businessAccountId: f.businessAccountId.value.trim(),
      defaultCountryCode: f.defaultCountryCode.value.trim() || "880", languageCode: f.languageCode.value.trim() || "en",
      updatedAt: serverTimestamp(),
    };
    if (!cfg.verifyToken) patch.verifyToken = randomHex();
    const token = f.token.value.trim(), appSecret = f.appSecret.value.trim();
    if (token) patch.hasToken = true;
    if (appSecret) patch.hasAppSecret = true;
    try {
      await setDoc(doc(db, "settings", "whatsapp"), patch, { merge: true });
      // Secrets are written but never read back: the browser cannot see them after saving.
      const secrets = {};
      if (token) secrets.whatsappToken = token;
      if (appSecret) secrets.whatsappAppSecret = appSecret;
      if (Object.keys(secrets).length) await setDoc(doc(db, "settings", "secrets"), { ...secrets, updatedAt: serverTimestamp() }, { merge: true });
      await audit("whatsapp.connection", { phoneNumberId: patch.phoneNumberId, tokenChanged: !!token, appSecretChanged: !!appSecret });
      toast("Connection saved", "success");
      setTimeout(() => reloadKeepingPage(), 600);
    } catch (err) { toast(err.message, "error"); }
  });

  body.querySelector("#wa-regen").addEventListener("click", async () => {
    const t = randomHex();
    try {
      await setDoc(doc(db, "settings", "whatsapp"), { verifyToken: t, updatedAt: serverTimestamp() }, { merge: true });
      await audit("whatsapp.verifyToken", {});
      body.querySelector("#wa-verify").value = t;
      toast("New verify token saved. Update it in Meta too.", "success");
    } catch (err) { toast(err.message, "error"); }
  });

  body.querySelector("#wa-test").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const r = await post("/api/whatsapp", { action: "test" }, { secure: true });
      const out = body.querySelector("#wa-check");
      out.innerHTML = `<p><strong>${r.ok ? "All checks passed" : "Some checks failed"}</strong>${r.name ? ` · ${esc(r.name)}` : ""}${r.phone ? ` (${esc(r.phone)})` : ""}</p>`
        + `<ul class="wa-checks">${r.checks.map((c) => `<li class="${c.ok ? "ok" : "bad"}"><span>${c.ok ? "✓" : "✗"}</span><strong>${esc(c.label)}</strong>${c.detail ? `<small>${esc(c.detail)}</small>` : ""}</li>`).join("")}</ul>`;
      toast(r.ok ? "Connection check passed" : "Connection check found problems", r.ok ? "success" : "error");
    } catch (err) { toast(err.message, "error"); }
    finally { b.disabled = false; }
  });

  body.querySelector("#wa-docs-save").addEventListener("click", async () => {
    const documents = {};
    body.querySelectorAll("#wa-docs tbody tr").forEach((tr) => {
      const key = tr.dataset.doc;
      const get = (f) => tr.querySelector(`[data-f="${f}"]`);
      documents[key] = {
        customers: get("customers").checked, suppliers: get("suppliers").checked, staff: get("staff").checked,
        auto: get("auto").checked, template: get("template").value.trim(),
      };
    });
    try {
      await setDoc(doc(db, "settings", "whatsapp"), { documents, updatedAt: serverTimestamp() }, { merge: true });
      await audit("whatsapp.documents", {});
      toast("Documents saved", "success");
    } catch (err) { toast(err.message, "error"); }
  });
}
