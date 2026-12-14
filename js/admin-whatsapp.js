// Administration > WhatsApp: switches (menu on/off, sending active/inactive), the Meta connection,
// and which documents go to customers, suppliers and staff, and which are sent automatically.
import { db, doc, getDoc, setDoc, serverTimestamp } from "./firebase.js";
import { esc, toast, icon, audit, reloadKeepingPage, whatsapp, onSubmit, onAction } from "./core.js";
import { post } from "./api.js";
import { WA_DOCUMENTS, docSettings } from "./whatsapp-docs.js";

const randomHex = (bytes = 16) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function viewWaSetup(body) {
  const snap = await getDoc(doc(db, "settings", "whatsapp"));
  const cfg = snap.exists() ? snap.data() : {};
  const hookUrl = `${location.origin}/api/till?whatsapp=hook`;
  const on = (v) => (v ? '<span class="badge ok">On</span>' : '<span class="badge">Off</span>');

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

  onSubmit(body.querySelector("#wa-state"), async (e) => {
    const f = e.target;
    const enabled = f.enabled.checked, active = f.active.checked;
    try {
      await setDoc(doc(db, "settings", "whatsapp"), { enabled, active, updatedAt: serverTimestamp() }, { merge: true });
      await audit("whatsapp.status", { enabled, active });
      toast("Status saved", "success");
      if (enabled !== whatsapp.enabled) setTimeout(() => reloadKeepingPage(), 800); // the menu is built at start-up
    } catch (err) { toast(err.message, "error"); }
  });

  onSubmit(body.querySelector("#wa-conn"), async (e) => {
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

  onAction(body.querySelector("#wa-regen"), async () => {
    const t = randomHex();
    try {
      await setDoc(doc(db, "settings", "whatsapp"), { verifyToken: t, updatedAt: serverTimestamp() }, { merge: true });
      await audit("whatsapp.verifyToken", {});
      body.querySelector("#wa-verify").value = t;
      toast("New verify token saved. Update it in Meta too.", "success");
    } catch (err) { toast(err.message, "error"); }
  });

  onAction(body.querySelector("#wa-test"), async () => {
    try {
      const r = await post("/api/till", { action: "test" }, { secure: true });
      const out = body.querySelector("#wa-check");
      out.innerHTML = `<p><strong>${r.ok ? "All checks passed" : "Some checks failed"}</strong>${r.name ? ` · ${esc(r.name)}` : ""}${r.phone ? ` (${esc(r.phone)})` : ""}</p>`
        + `<ul class="wa-checks">${r.checks.map((c) => `<li class="${c.ok ? "ok" : "bad"}"><span>${c.ok ? "✓" : "✗"}</span><strong>${esc(c.label)}</strong>${c.detail ? `<small>${esc(c.detail)}</small>` : ""}</li>`).join("")}</ul>`;
      toast(r.ok ? "Connection check passed" : "Connection check found problems", r.ok ? "success" : "error");
    } catch (err) { toast(err.message, "error"); }
  });

}


/* ───────── WhatsApp triggers: what WhatsApp does on its own ───────── */

const TRIGGERS = [
  { key: "receiptImage", label: "Sale completed: send the receipt as a thermal picture", note: "Sent as a picture instead of text. Needs Sales receipt set to Automatic in Documents." },
  { key: "dailySummary", label: "Shift closed: send the daily summary to the staff numbers", note: "Bills, sales, cash and the till variance." },
  { key: "lpo", label: "Purchase order saved: send the LPO to the supplier", note: "Needs the supplier's phone number." },
  { key: "return", label: "Return saved: send the return / credit note to the customer", note: "Needs the customer's phone number." },
  { key: "stockAlert", label: "Every day: low stock and expiry alert to the staff numbers", note: "Items at or below reorder level, and batches expiring within 60 days." },
  { key: "refillReminders", label: "Every day: refill reminders to customers who have not bought for 60 days", note: "Up to 50 customers a day, once every 60 days each. Needs the customer's phone number." },
  { key: "birthdays", label: "Every day: birthday greetings to customers whose birthday is today", note: "Needs the birthday and phone number on the customer's record." },
  { key: "voidAlerts", label: "Any sale voided: send the details to the shop owner", note: "Every full or partial void of a completed sale, with the items, refund, reason and who approved it. Goes to the owner numbers below." },
  { key: "creditSale", label: "Sale on account: send the customer a balance notice", note: "Sent after a sale on account. Needs the customer's phone number." },
  { key: "reminders", label: "Every day: payment reminders to customers with an overdue balance", note: "Up to 50 customers a day. Needs a Payment reminder template approved by Meta." },
];

export async function viewWhatsAppTriggers(body) {
  const cfg = (await getDoc(doc(db, "settings", "whatsapp"))).data() || {};
  const t = cfg.triggers || {};
  const otp = cfg.otp || {};
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("send")}<span>WhatsApp triggers</span></h3></header>
      <p class="muted small">Choose what WhatsApp does on its own. Nothing is sent unless WhatsApp is switched on and the trigger is ticked. Each message also follows the recipient rules in Documents.</p>
      <form id="wa-triggers" class="form-grid">
        <fieldset class="span-2"><legend>Automatic messages</legend>
          ${TRIGGERS.map((x) => `<label class="check span-2"><input type="checkbox" name="${x.key}" ${t[x.key] ? "checked" : ""} /> <span><b>${esc(x.label)}</b><br><small class="muted">${esc(x.note)}</small></span></label>`).join("")}
        </fieldset>
        <fieldset class="span-2"><legend>Login codes on WhatsApp</legend>
          <p class="muted small">Codes always go to email. A ticked code also goes to the staff member's WhatsApp number (set on their profile). It needs an authentication template approved by Meta.</p>
          <label class="check"><input type="checkbox" name="otpLogin" ${otp.login ? "checked" : ""} /> <span>Sign-in codes</span></label>
          <label class="check"><input type="checkbox" name="otpReset" ${otp.reset ? "checked" : ""} /> <span>Password reset codes</span></label>
          <label class="span-2">Authentication template name (from Meta)<input name="otpTemplate" value="${esc(cfg.otpTemplate || "")}" autocomplete="off" /></label>
        </fieldset>
        <label class="span-2">Shop owner WhatsApp numbers (for void alerts, one per line or separated by commas)<textarea name="ownerPhones" rows="2">${esc(cfg.ownerPhones || "")}</textarea></label>
        <label class="span-2">Staff WhatsApp numbers for summaries and alerts (one per line or separated by commas)<textarea name="staffPhones" rows="3">${esc(cfg.staffPhones || "")}</textarea></label>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("check")}<span>Save triggers</span></button></div>
      </form>
    </section>`;
  onSubmit(body.querySelector("#wa-triggers"), async (e) => {
    const f = new FormData(e.target);
    const triggers = Object.fromEntries(TRIGGERS.map((x) => [x.key, f.get(x.key) === "on"]));
    await setDoc(doc(db, "settings", "whatsapp"), {
      triggers,
      otp: { login: f.get("otpLogin") === "on", reset: f.get("otpReset") === "on" },
      otpTemplate: String(f.get("otpTemplate") || "").trim(),
      staffPhones: String(f.get("staffPhones") || "").trim(),
      ownerPhones: String(f.get("ownerPhones") || "").trim(),
      updatedAt: serverTimestamp(),
    }, { merge: true });
    await audit("whatsapp.triggers", { triggers });
    toast("Triggers saved. The page reloads to apply them.", "success");
    setTimeout(() => reloadKeepingPage(), 800);
  });
}

/* ───────── WhatsApp settings group: one tab with navigation tabs inside ───────── */

function docRowsHtml(cfg) {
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
  return docRows;
}

async function viewWaDocuments(body) {
  const cfg = (await getDoc(doc(db, "settings", "whatsapp"))).data() || {};
  const docRows = docRowsHtml(cfg);
  body.innerHTML = `<section class="card">
      <h4>Documents: who receives them</h4>
      <p class="muted small">A document is sent only to the groups ticked here. Automatic documents are sent by the system, for example a receipt after a sale. Templates are needed for messages sent more than 24 hours after a customer last wrote to the shop; create them in Meta Business Manager and enter the name here. A receipt template must take three values in order: shop name, invoice number and total.</p>
      <div class="table-wrap"><table class="stack-mobile" id="wa-docs">
        <thead><tr><th>Document</th><th>Customers</th><th>Suppliers</th><th>Staff</th><th>Automatic</th><th>Template</th></tr></thead>
        <tbody>${docRows}</tbody>
      </table></div>
      <div class="form-actions"><button class="btn primary" type="button" id="wa-docs-save">${icon("check")}<span>Save documents</span></button></div>

  </section>`;
  onAction(body.querySelector("#wa-docs-save"), async () => {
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

export async function viewWhatsAppGroup(body) {
  const tabs = [["setup", "Setup and connection", "send"], ["documents", "Documents", "reports"], ["triggers", "Triggers", "menu"]];
  body.innerHTML = `
    <div class="tabs" role="tablist">
      ${tabs.map(([k, l, ic], i) => `<button class="tab ${i === 0 ? "active" : ""}" data-wt="${k}" role="tab">${icon(ic)}<span>${l}</span></button>`).join("")}
    </div>
    <div id="wa-sub"></div>`;
  const sub = body.querySelector("#wa-sub");
  const views = { setup: viewWaSetup, documents: viewWaDocuments, triggers: viewWhatsAppTriggers };
  const go = async (k) => {
    body.querySelectorAll("[data-wt]").forEach((t) => t.classList.toggle("active", t.dataset.wt === k));
    sub.innerHTML = `<div class="skeleton"></div>`;
    try {
      await views[k](sub);
    } catch (err) {
      sub.innerHTML = `<p class="warn-text">${esc(err.message || "The page could not load")}</p>`;
    }
  };
  body.querySelectorAll("[data-wt]").forEach((t) => t.addEventListener("click", () => go(t.dataset.wt)));
  await go("setup");
}
