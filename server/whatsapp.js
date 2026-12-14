import { dateIn, shopZone } from "../js/timezones.js";
// WhatsApp (Meta Cloud API): sending, receiving webhooks and delivery status. Runs on the server only, because the
// access token and app secret must never reach the browser. Every send is recorded in whatsappMessages.
import { createHmac, timingSafeEqual } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin.js";
import { httpError } from "./errors.js";
import { buildDocText, docSettings, normalizePhone, waDocument } from "../js/whatsapp-docs.js";

const GRAPH = "https://graph.facebook.com/v21.0";

/** Settings the server needs: the public config and the two secrets. */
export async function loadWaConfig() {
  const [cfgSnap, secSnap, shopSnap] = await Promise.all([
    adminDb().doc("settings/whatsapp").get(),
    adminDb().doc("settings/secrets").get(),
    adminDb().doc("settings/general").get(),
  ]);
  const cfg = cfgSnap.data() || {};
  const sec = secSnap.data() || {};
  return { cfg, token: sec.whatsappToken || "", appSecret: sec.whatsappAppSecret || "", shop: shopSnap.data()?.shopName || "Pharmacy" };
}

async function graph(cfg, token, path, init = {}) {
  if (!cfg.phoneNumberId || !token) throw httpError(409, "WhatsApp is not set up yet. Ask an administrator to add the phone number ID and access token.");
  const res = await fetch(`${GRAPH}/${encodeURIComponent(cfg.phoneNumberId)}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout?.(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError(502, `WhatsApp refused the request: ${data?.error?.message || res.status}`);
  return data;
}

/**
 * Connection check, run by the Test button. It checks the saved settings, the token and phone number,
 * whether the app is subscribed to messages, and the webhook handshake (the same request Meta makes).
 */
export async function handshake(origin) {
  const { cfg, token, appSecret } = await loadWaConfig();
  const checks = [];
  const add = (label, ok, detail = "") => checks.push({ label, ok: !!ok, detail });
  add("Verify token saved", cfg.verifyToken, cfg.verifyToken ? "" : "Press New verify token in Connection");
  add("App secret saved", appSecret, appSecret ? "" : "Needed to check Meta’s signature on incoming messages");

  let info = null;
  try {
    info = await graph(cfg, token, "?fields=display_phone_number,verified_name", { method: "GET" });
    add("Token and phone number", true, [info.verified_name, info.display_phone_number].filter(Boolean).join(" · "));
  } catch (err) {
    add("Token and phone number", false, err.message);
  }

  if (!cfg.businessAccountId || !token) {
    add("App subscribed to messages", false, "Enter the WhatsApp Business account ID to check this");
  } else {
    try {
      const res = await fetch(`${GRAPH}/${encodeURIComponent(cfg.businessAccountId)}/subscribed_apps`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout?.(20000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) add("App subscribed to messages", false, data?.error?.message || `Meta answered ${res.status}`);
      else add("App subscribed to messages", (data.data || []).length > 0, (data.data || []).length ? "" : "Subscribe the app to messages in Meta");
    } catch (err) {
      add("App subscribed to messages", false, err.message);
    }
  }

  if (origin && cfg.verifyToken) {
    const challenge = Math.random().toString(36).slice(2, 12);
    try {
      const res = await fetch(`${origin}/api/till?whatsapp=hook&hub.mode=subscribe&hub.verify_token=${encodeURIComponent(cfg.verifyToken)}&hub.challenge=${challenge}`, { signal: AbortSignal.timeout?.(20000) });
      const text = await res.text();
      const ok = res.ok && text === challenge;
      add("Webhook handshake", ok, ok ? "Meta can verify the webhook address" : `The server answered ${res.status}. Check the verify token.`);
    } catch (err) {
      add("Webhook handshake", false, err.message);
    }
  }
  return { ok: checks.every((c) => c.ok), checks, phone: info?.display_phone_number || "", name: info?.verified_name || "" };
}

/**
 * Sends one message. Pass docKey to send a document (its text is built on the server and its audience is checked),
 * or text for a free message. A template is used when the document has one saved; that is needed outside the 24-hour window.
 */
export async function sendMessage({ to, text = "", docKey = "", data = {}, recipient = "customers", kind = "chat", by = "", name = "" }) {
  const { cfg, token, shop } = await loadWaConfig();
  if (!cfg.enabled || !cfg.active) throw httpError(409, "WhatsApp is switched off. An administrator can turn it on in Settings.");
  const phone = normalizePhone(to, cfg.defaultCountryCode || "880");
  if (!phone || phone.length < 8) throw httpError(400, "Enter a valid phone number.");

  let body = text;
  let template = "";
  if (docKey) {
    const doc = waDocument(docKey);
    if (!doc) throw httpError(400, "Unknown document.");
    const rules = docSettings(cfg, docKey);
    if (!rules[recipient]) throw httpError(403, `${doc.label} is not set to go to ${recipient} in WhatsApp settings.`);
    body = buildDocText(docKey, data, shop);
    template = rules.template;
  }
  if (!body && !template) throw httpError(400, "Write a message first.");

  const payload = template
    ? { to: phone, type: "template", template: { name: template, language: { code: cfg.languageCode || "en" }, components: [{ type: "body", parameters: (data.params || []).map((p) => ({ type: "text", text: String(p) })) }] } }
    : { to: phone, type: "text", text: { body, preview_url: false } };
  const data2 = await graph(cfg, token, "/messages", { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", ...payload }) });
  const waId = data2.messages?.[0]?.id || "";

  const db = adminDb();
  await db.collection("whatsappMessages").add({
    phone, direction: "out", body: body || `[template ${template}]`, waId, status: "sent", docKey, kind, by, name,
    at: FieldValue.serverTimestamp(),
  });
  await db.doc(`whatsappChats/${phone}`).set({ name: name || "", lastMessage: body || `[template ${template}]`, lastAt: FieldValue.serverTimestamp(), lastDirection: "out" }, { merge: true });
  return { ok: true, phone, waId };
}

/** Sends one message to each recipient in turn, so one failure does not stop the rest. */
export async function broadcast({ recipients = [], docKey = "", text = "", data = {}, by = "" }) {
  const list = recipients.slice(0, 50);
  let sent = 0;
  const failed = [];
  for (const r of list) {
    try {
      await sendMessage({ to: r.phone, text, docKey, data: { ...data, ...(r.data || {}), name: r.name }, recipient: r.recipient || "customers", kind: "broadcast", by, name: r.name || "" });
      sent++;
    } catch (err) {
      failed.push({ phone: r.phone, error: err.message });
    }
  }
  return { ok: true, sent, failed, skipped: Math.max(0, recipients.length - 50) };
}

/** Marks a chat as read by the staff member. */
export async function markRead(phone) {
  await adminDb().doc(`whatsappChats/${normalizePhone(phone)}`).set({ unread: 0 }, { merge: true });
  return { ok: true };
}

/** Meta's signature check: HMAC-SHA256 of the exact raw body with the app secret. */
export function signatureOk(rawBody, header, appSecret) {
  if (!appSecret || !header) return false;
  const want = Buffer.from(`sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`);
  const got = Buffer.from(String(header));
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Stores incoming messages and delivery updates from the webhook. */
export async function handleWebhook(payload) {
  const db = adminDb();
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const contactName = value.contacts?.[0]?.profile?.name || "";
      for (const msg of value.messages || []) {
        const phone = normalizePhone(msg.from);
        const text = msg.text?.body || `[${msg.type || "message"}]`;
        await db.collection("whatsappMessages").add({
          phone, direction: "in", body: text, waId: msg.id || "", status: "received", kind: "chat", name: contactName,
          at: new Date(Number(msg.timestamp || Date.now() / 1000) * 1000),
        });
        await db.doc(`whatsappChats/${phone}`).set({
          name: contactName, lastMessage: text, lastAt: FieldValue.serverTimestamp(), lastDirection: "in", unread: FieldValue.increment(1),
        }, { merge: true });
      }
      for (const st of value.statuses || []) {
        const found = await db.collection("whatsappMessages").where("waId", "==", st.id).limit(1).get();
        if (!found.empty) await found.docs[0].ref.update({ status: st.status || "sent" });
      }
    }
  }
}


/* ───────── Login codes, daily reminders and alerts, pictures ───────── */

const dayOf = (d, zone = "UTC") => dateIn(d, zone); // the calendar day in the shop's time zone
const millisOf = (v) => (v?.toMillis ? v.toMillis() : v?.toDate ? v.toDate().getTime() : Date.parse(v));

/**
 * Login and reset codes also go to WhatsApp, when WhatsApp is on and set up and the code type is ticked in Triggers.
 * The code is sent with the approved authentication template and is never stored in the inbox.
 * A failure is only logged, so the email still counts.
 */
export async function sendCodeOnWhatsApp(purpose, profile, code) {
  try {
    const { cfg, token } = await loadWaConfig();
    if (!cfg.enabled || !cfg.active || !cfg.otp?.[purpose] || !cfg.otpTemplate) return false;
    const phone = normalizePhone(profile?.phone, cfg.defaultCountryCode || "880");
    if (phone.length < 8) return false;
    await graph(cfg, token, "/messages", {
      method: "POST",
      body: JSON.stringify({
        messaging_product: "whatsapp", to: phone, type: "template",
        template: { name: cfg.otpTemplate, language: { code: cfg.languageCode || "en" }, components: [{ type: "body", parameters: [{ type: "text", text: String(code) }] }] },
      }),
    });
    return true;
  } catch (err) {
    console.error("WhatsApp code not sent:", err.message);
    return false;
  }
}

/**
 * Once a day (Vercel cron): due payment reminders to customers with an overdue balance, and the low stock and
 * expiry alert to the staff numbers. Runs at most once per shop day.
 */
export async function runDailyWhatsApp(now = new Date()) {
  const zone = shopZone((await adminDb().doc("settings/general").get()).data() || {});
  const { cfg } = await loadWaConfig();
  if (!cfg.enabled || !cfg.active) return { skipped: "WhatsApp is off" };
  const t = cfg.triggers || {};
  if (!t.reminders && !t.stockAlert && !t.refillReminders && !t.birthdays) return { skipped: "no daily triggers are on" };
  const day = dayOf(now, zone);
  const state = adminDb().doc("settings/waDaily");
  if ((await state.get()).data()?.lastDay === day) return { skipped: "already ran today", day };
  await state.set({ lastDay: day, lastRunAt: FieldValue.serverTimestamp() }, { merge: true });

  const cc = cfg.defaultCountryCode || "880";
  const out = { day, reminders: 0, stockAlerts: 0, refills: 0, birthdays: 0, failed: 0 };
  const customerDocs = async () => (await adminDb().collection("customers").get()).docs.map((d) => ({ id: d.id, ...d.data() }));

  // Refill reminders: customers who bought before, but not in the last 60 days, and were not reminded in that time.
  if (t.refillReminders) {
    const cutoff = (days) => dayOf(new Date(now.getTime() - days * 86400000), zone);
    const recent = await adminDb().collection("sales").where("date", ">=", cutoff(365)).get();
    const lastSale = new Map();
    for (const s of recent.docs) {
      const d = s.data();
      if (d.customerId && (!lastSale.get(d.customerId) || d.date > lastSale.get(d.customerId))) lastSale.set(d.customerId, d.date);
    }
    const limit60 = cutoff(60);
    const lapsed = (await customerDocs())
      .filter((c) => c.phone && normalizePhone(c.phone, cc).length >= 8)
      .filter((c) => lastSale.has(c.id) && lastSale.get(c.id) < limit60)
      .filter((c) => !c.waRefillSentOn || c.waRefillSentOn < limit60)
      .slice(0, 50);
    for (const c of lapsed) {
      try {
        await sendMessage({ to: c.phone, docKey: "refill", data: { name: c.name || "" }, recipient: "customers", kind: "auto", name: c.name || "" });
        await adminDb().doc(`customers/${c.id}`).set({ waRefillSentOn: day }, { merge: true });
        out.refills++;
      } catch {
        out.failed++;
      }
    }
  }

  // Birthdays: customers whose birthday (MM-DD or YYYY-MM-DD) is today in the shop's time zone.
  if (t.birthdays) {
    const mmdd = day.slice(5);
    const today = (await customerDocs()).filter((c) => String(c.birthday || "").slice(-5) === mmdd && c.phone && normalizePhone(c.phone, cc).length >= 8).slice(0, 50);
    for (const c of today) {
      try {
        await sendMessage({ to: c.phone, docKey: "birthday", data: { name: c.name || "" }, recipient: "customers", kind: "auto", name: c.name || "" });
        out.birthdays++;
      } catch {
        out.failed++;
      }
    }
  }

  if (t.reminders) {
    const snap = await adminDb().collection("customers").get();
    const due = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((c) => Number(c.balance) > 0 && normalizePhone(c.phone, cc).length >= 8)
      .slice(0, 50);
    for (const c of due) {
      try {
        await sendMessage({ to: c.phone, docKey: "reminder", data: { name: c.name || "", balance: Number(c.balance) }, recipient: "customers", kind: "auto", name: c.name || "" });
        out.reminders++;
      } catch {
        out.failed++;
      }
    }
  }

  if (t.stockAlert) {
    const phones = String(cfg.staffPhones || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    const [prods, batches] = await Promise.all([adminDb().collection("products").get(), adminDb().collection("batches").get()]);
    const low = prods.docs.map((d) => d.data())
      .filter((p) => Number(p.reorderLevel) > 0 && Number(p.stock) <= Number(p.reorderLevel))
      .map((p) => `${p.name}: ${Number(p.stock) || 0} left (reorder at ${p.reorderLevel})`);
    const horizon = now.getTime() + 60 * 86400000;
    const soon = batches.docs.map((d) => d.data())
      .filter((b) => Number(b.remaining) > 0 && b.expiry && millisOf(b.expiry) <= horizon)
      .map((b) => `${b.productName || "Item"}: batch ${b.batchNo || "-"} expires ${typeof b.expiry === "string" ? b.expiry : dayOf(new Date(millisOf(b.expiry)), zone)}`);
    const lines = [...low, ...soon].slice(0, 40);
    if (lines.length) {
      for (const to of phones) {
        try {
          await sendMessage({ to, docKey: "stockAlert", data: { lines }, recipient: "staff", kind: "auto" });
          out.stockAlerts++;
        } catch {
          out.failed++;
        }
      }
    }
  }
  return out;
}

/**
 * Sends the void details to the shop owner's numbers when the voidAlerts trigger is on. Best effort: a failure
 * never stops the void itself, which has already been saved when this runs.
 */
export async function notifyVoid(info) {
  try {
    const { cfg } = await loadWaConfig();
    if (!cfg.enabled || !cfg.active || !cfg.triggers?.voidAlerts) return;
    const owners = String(cfg.ownerPhones || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    for (const to of owners) {
      try {
        await sendMessage({ to, docKey: "voidAlert", data: info, recipient: "staff", kind: "auto" });
      } catch (err) {
        console.error("Void alert not sent:", err.message);
      }
    }
  } catch (err) {
    console.error("Void alert not sent:", err.message);
  }
}

/** Sends a picture (the thermal receipt) as a WhatsApp image. dataUrl is a PNG or JPEG of at most 1 MB. */
export async function sendImage({ to, dataUrl, caption = "", kind = "auto", by = "", name = "" }) {
  const { cfg, token } = await loadWaConfig();
  if (!cfg.enabled || !cfg.active) throw httpError(409, "WhatsApp is switched off. An administrator can turn it on in Settings.");
  const phone = normalizePhone(to, cfg.defaultCountryCode || "880");
  if (!phone || phone.length < 8) throw httpError(400, "Enter a valid phone number.");
  const m = /^data:(image\/png|image\/jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!m) throw httpError(400, "The picture could not be read.");
  const bytes = Buffer.from(m[2], "base64");
  if (bytes.length > 1024 * 1024) throw httpError(400, "The picture is too large.");
  if (!cfg.phoneNumberId || !token) throw httpError(409, "WhatsApp is not set up yet.");

  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", m[1]);
  form.append("file", new Blob([bytes], { type: m[1] }), "receipt.png");
  const up = await fetch(`${GRAPH}/${encodeURIComponent(cfg.phoneNumberId)}/media`, {
    method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout?.(30000),
  });
  const upData = await up.json().catch(() => ({}));
  if (!up.ok || !upData.id) throw httpError(502, `WhatsApp refused the picture: ${upData?.error?.message || up.status}`);

  const sent = await graph(cfg, token, "/messages", {
    method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", to: phone, type: "image", image: { id: upData.id, caption } }),
  });
  const waId = sent.messages?.[0]?.id || "";
  const db = adminDb();
  await db.collection("whatsappMessages").add({ phone, direction: "out", body: caption || "[picture]", waId, status: "sent", docKey: "receipt", kind, by, name, at: FieldValue.serverTimestamp() });
  await db.doc(`whatsappChats/${phone}`).set({ name, lastMessage: caption || "[picture]", lastAt: FieldValue.serverTimestamp(), lastDirection: "out" }, { merge: true });
  return { ok: true, phone, waId };
}
