// WhatsApp CRM: Inbox (live conversations and replies), Sent (every outgoing message and its status),
// Broadcast (reminders to many customers or suppliers) and Contacts. Messages are sent by the server.
import { db, collection, getDocs, query, where, orderBy, limit, onSnapshot } from "../firebase.js";
import { esc, toast, icon, canAct, confirmBox, whatsapp, settings } from "../core.js";
import { post } from "../api.js";
import { WA_DOCUMENTS, docSettings, normalizePhone, waDocument } from "../whatsapp-docs.js";

let stops = [];
const stopAll = () => { stops.forEach((f) => f?.()); stops = []; };
const alive = () => document.getElementById("wa-body");
const DAY = 24 * 60 * 60 * 1000;
const toDate = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);
const when = (v) => { const d = toDate(v); return d ? d.toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : ""; };
const TICK = { sent: "✓", delivered: "✓✓", read: "✓✓", failed: "⚠" };

let current = { tab: "inbox", phone: "", name: "" };

export async function render(el) {
  stopAll();
  // Opened from the phonebook: #/whatsapp?chat=<phone>&name=<name> goes straight to that conversation.
  const params = new URLSearchParams((location.hash.split("?")[1]) || "");
  if (params.get("chat")) {
    current = { tab: "inbox", phone: params.get("chat").replace(/\D/g, ""), name: params.get("name") || "" };
  }
  el.innerHTML = `
    <div class="tabs" role="tablist">
      <button class="tab active" data-wtab="inbox" role="tab">${icon("send")}<span>Inbox</span></button>
      <button class="tab" data-wtab="sent" role="tab">${icon("check")}<span>Sent</span></button>
      <button class="tab" data-wtab="broadcast" role="tab">${icon("reports")}<span>Broadcast</span></button>
      <button class="tab" data-wtab="contacts" role="tab">${icon("partners")}<span>Contacts</span></button>
    </div>
    <p class="muted small">${whatsapp.active ? '<span class="badge ok">Active</span> Messages are sent now.' : '<span class="badge">Inactive</span> Sending is switched off. Ask an administrator to turn it on in Administration &gt; WhatsApp.'}</p>
    <div id="wa-body"></div>`;
  el.querySelectorAll("[data-wtab]").forEach((b) => b.addEventListener("click", () => show(b.dataset.wtab)));
  show(current.tab);
}

function show(tab) {
  stopAll();
  current.tab = tab;
  document.querySelectorAll("[data-wtab]").forEach((b) => b.classList.toggle("active", b.dataset.wtab === tab));
  if (tab === "inbox") return inbox();
  if (tab === "sent") return sent();
  if (tab === "broadcast") return broadcast();
  return contacts();
}

/* ───────── Inbox ───────── */

function inbox() {
  const body = alive();
  body.innerHTML = `<div class="wa-layout">
      <aside class="wa-list" id="wa-list"><div class="skeleton"></div></aside>
      <section class="wa-thread" id="wa-thread"><p class="muted">Choose a conversation, or start one from Contacts.</p></section>
    </div>`;
  stops.push(onSnapshot(query(collection(db, "whatsappChats"), orderBy("lastAt", "desc"), limit(100)), (snap) => {
    const list = document.getElementById("wa-list");
    if (!list) return;
    if (!snap.size) { list.innerHTML = `<p class="muted small">No conversations yet. Customers who write to the shop appear here.</p>`; return; }
    list.innerHTML = snap.docs.map((d) => {
      const c = d.data();
      return `<button class="wa-item ${d.id === current.phone ? "active" : ""}" data-phone="${esc(d.id)}" data-name="${esc(c.name || "")}">
        <div class="wa-item-top"><strong>${esc(c.name || `+${d.id}`)}</strong><small>${esc(when(c.lastAt))}</small></div>
        <div class="wa-item-bot"><span>${esc(String(c.lastMessage || "").slice(0, 60))}</span>${c.unread ? `<b class="wa-unread">${c.unread}</b>` : ""}</div>
      </button>`;
    }).join("");
    list.querySelectorAll("[data-phone]").forEach((b) => b.addEventListener("click", () => openChat(b.dataset.phone, b.dataset.name)));
  }, () => { const list = document.getElementById("wa-list"); if (list) list.innerHTML = `<p class="muted small">Conversations could not be loaded.</p>`; }));
  if (current.phone) openChat(current.phone, current.name);
}

function openChat(phone, name) {
  current.phone = phone;
  current.name = name || "";
  document.querySelectorAll("[data-phone]").forEach((b) => b.classList.toggle("active", b.dataset.phone === phone));
  const thread = document.getElementById("wa-thread");
  if (!thread) return;
  const canReply = canAct("whatsapp", "add");
  thread.innerHTML = `
    <header class="wa-head"><strong>${esc(name || `+${phone}`)}</strong><small>+${esc(phone)}</small></header>
    <div class="wa-msgs" id="wa-msgs"><div class="skeleton"></div></div>
    <form class="wa-reply" id="wa-reply">
      <p class="muted small" id="wa-window"></p>
      <div class="wa-reply-row">
        <textarea name="text" rows="2" placeholder="Type a reply" ${canReply ? "" : "disabled"}></textarea>
        <button class="btn primary" type="submit" ${canReply ? "" : "disabled"}>${icon("send")}<span>Send</span></button>
      </div>
    </form>`;
  // Live messages for this customer, sorted here so no extra index is needed.
  stops.push(onSnapshot(query(collection(db, "whatsappMessages"), where("phone", "==", phone), limit(300)), (snap) => {
    const box = document.getElementById("wa-msgs");
    if (!box) return;
    const msgs = snap.docs.map((d) => d.data()).sort((a, b) => (toDate(a.at)?.getTime() || 0) - (toDate(b.at)?.getTime() || 0));
    box.innerHTML = msgs.map((m) => `<div class="wa-bubble ${m.direction === "out" ? "out" : "in"}">
        <div>${esc(m.body)}</div>
        <small>${esc(when(m.at))}${m.direction === "out" ? ` · ${esc(m.kind === "auto" ? "automatic" : m.kind === "broadcast" ? "broadcast" : m.by || "")} ${TICK[m.status] || ""}` : ""}</small>
      </div>`).join("") || `<p class="muted small">No messages yet.</p>`;
    box.scrollTop = box.scrollHeight;
    // The customer's last message decides whether a free reply is allowed (24-hour window).
    const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
    const open = lastIn && toDate(lastIn.at) && Date.now() - toDate(lastIn.at).getTime() < DAY;
    const note = document.getElementById("wa-window");
    const ta = thread.querySelector("textarea");
    if (note) note.textContent = open ? "Free reply allowed: the customer wrote in the last 24 hours." : "More than 24 hours since the customer last wrote. Only an approved template can be sent, from Broadcast.";
    if (ta) ta.disabled = !open || !canReply;
    thread.querySelector("#wa-reply button").disabled = !open || !canReply;
    if (open) post("/api/whatsapp", { action: "read", phone }, { secure: true }).catch(() => {});
  }));
  thread.querySelector("#wa-reply")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = e.target.text.value.trim();
    if (!text) return;
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    try {
      await post("/api/whatsapp", { action: "send", to: phone, text, name }, { secure: true });
      e.target.text.value = "";
    } catch (err) { toast(err.message, "error"); }
    finally { btn.disabled = false; }
  });
}

/* ───────── Sent ───────── */

async function sent() {
  const body = alive();
  body.innerHTML = `<section class="card"><div class="toolbar wrap"><h3>Sent messages</h3><div class="grow"></div><button class="btn ghost sm" id="wa-sent-refresh" type="button">${icon("refresh")}<span>Refresh</span></button></div><div id="wa-sent"><div class="skeleton"></div></div></section>`;
  const load = async () => {
    const out = document.getElementById("wa-sent");
    if (!out) return;
    try {
      const snap = await getDocs(query(collection(db, "whatsappMessages"), orderBy("at", "desc"), limit(200)));
      const rows = snap.docs.map((d) => d.data()).filter((m) => m.direction === "out");
      out.innerHTML = `<div class="table-wrap"><table class="stack-mobile">
        <thead><tr><th>When</th><th>To</th><th>Document</th><th>Sent by</th><th>Status</th></tr></thead>
        <tbody>${rows.map((m) => `<tr>
          <td data-label="When">${esc(when(m.at))}</td>
          <td data-label="To">${esc(m.name || "")}<div class="muted small">+${esc(m.phone)}</div></td>
          <td data-label="Document">${esc(waDocument(m.docKey)?.label || "Message")}<div class="muted small">${esc(String(m.body || "").slice(0, 80))}</div></td>
          <td data-label="Sent by">${esc(m.kind === "auto" ? "Automatic" : m.kind === "broadcast" ? "Broadcast" : m.by || "")}</td>
          <td data-label="Status">${esc(m.status || "")} ${TICK[m.status] || ""}</td></tr>`).join("") || `<tr><td colspan="5" class="muted center">Nothing sent yet.</td></tr>`}
        </tbody></table></div>`;
    } catch (err) {
      out.innerHTML = `<p class="muted">Sent messages could not be loaded. ${esc(err.message)}</p>`;
    }
  };
  document.getElementById("wa-sent-refresh").addEventListener("click", load);
  load();
}

/* ───────── Broadcast ───────── */

function broadcast() {
  const body = alive();
  const allowedDocs = WA_DOCUMENTS.filter((d) => d.key === "reminder");
  body.innerHTML = `<section class="card">
      <div class="toolbar wrap"><h3>Broadcast</h3></div>
      <p class="muted small">Send a payment reminder or a custom message to many customers or suppliers at once. Up to 50 per press. Messages are sent only to people who have a phone number saved.</p>
      <form id="wa-bc" class="form-grid">
        <label>Who<select name="audience">
          <option value="overdue">Customers who owe money</option>
          <option value="customers">All customers with a phone</option>
          <option value="suppliers">Suppliers we owe</option>
        </select></label>
        <label>Message<select name="doc">
          ${allowedDocs.map((d) => `<option value="${esc(d.key)}">${esc(d.label)}</option>`).join("")}
          <option value="">Custom text</option>
        </select></label>
        <label class="span-2" id="wa-bc-text-wrap" hidden>Text<textarea name="text" rows="3" placeholder="Write the message"></textarea></label>
        <div class="span-2 muted small" id="wa-bc-count">Counting recipients…</div>
        <div class="form-actions span-2"><button class="btn ghost" type="button" id="wa-bc-preview">${icon("search")}<span>Show recipients</span></button>
          <button class="btn primary" type="submit">${icon("send")}<span>Send</span></button></div>
      </form>
      <div id="wa-bc-list"></div>
      <div id="wa-bc-result"></div>
    </section>`;
  const form = document.getElementById("wa-bc");
  let recipients = [];

  const collect = async () => {
    const audience = form.audience.value;
    const recipient = audience === "suppliers" ? "suppliers" : "customers";
    const coll = audience === "suppliers" ? "suppliers" : "customers";
    const snap = await getDocs(query(collection(db, coll), limit(1000)));
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const cc = settings.whatsappCountryCode || whatsapp.cfg.defaultCountryCode || "880";
    return rows
      .filter((r) => normalizePhone(r.phone, cc).length >= 8)
      .filter((r) => audience !== "overdue" || Number(r.balance) > 0)
      .map((r) => ({ phone: normalizePhone(r.phone, cc), name: r.name || "", recipient, data: { name: r.name || "", balance: Number(r.balance) || 0 } }));
  };
  const refresh = async () => {
    const count = document.getElementById("wa-bc-count");
    try {
      recipients = await collect();
      count.textContent = `${recipients.length} recipient(s) with a phone number.`;
      document.getElementById("wa-bc-list").innerHTML = recipients.slice(0, 20).map((r) => `<p class="muted small">${esc(r.name || "—")} · +${esc(r.phone)}${r.data.balance ? ` · owes ${esc(String(r.data.balance))}` : ""}</p>`).join("")
        + (recipients.length > 20 ? `<p class="muted small">…and ${recipients.length - 20} more</p>` : "");
    } catch (err) { count.textContent = err.message; }
  };
  form.audience.addEventListener("change", refresh);
  form.doc.addEventListener("change", () => { document.getElementById("wa-bc-text-wrap").hidden = !!form.doc.value; });
  document.getElementById("wa-bc-preview").addEventListener("click", refresh);
  refresh();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const docKey = form.doc.value;
    const text = form.text.value.trim();
    if (!docKey && !text) return toast("Write the message first.", "error");
    const batch = recipients.slice(0, 50);
    if (!batch.length) return toast("No recipients with a phone number.", "error");
    const ok = await confirmBox(`Send to ${batch.length} recipient(s)${recipients.length > 50 ? ` (the first 50 of ${recipients.length})` : ""}?`, { title: "Send broadcast", confirmText: "Send" });
    if (!ok) return;
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    document.getElementById("wa-bc-result").innerHTML = `<p class="muted small">Sending…</p>`;
    try {
      const r = await post("/api/whatsapp", { action: "broadcast", recipients: batch, docKey, text }, { secure: true });
      document.getElementById("wa-bc-result").innerHTML = `<p><strong>${r.sent}</strong> sent${r.failed.length ? `, <strong>${r.failed.length}</strong> failed` : ""}.</p>`
        + (r.failed.length ? `<ul class="muted small">${r.failed.slice(0, 10).map((f) => `<li>+${esc(f.phone)}: ${esc(f.error)}</li>`).join("")}</ul>` : "")
        + (r.skipped ? `<p class="muted small">${r.skipped} more were not sent. Press Send again for the next 50.</p>` : "");
      toast(`${r.sent} sent`, "success");
    } catch (err) { toast(err.message, "error"); }
    finally { btn.disabled = false; }
  });
  void docSettings;
}

/* ───────── Contacts ───────── */

async function contacts() {
  const body = alive();
  body.innerHTML = `<section class="card"><div class="toolbar wrap"><h3>Contacts</h3></div><div class="search-bar"><input id="wa-q" type="search" placeholder="Search by name or phone" /></div><div id="wa-contacts"><div class="skeleton"></div></div></section>`;
  const snap = await getDocs(query(collection(db, "customers"), limit(1000)));
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  const cc = whatsapp.cfg.defaultCountryCode || "880";
  const draw = () => {
    const q = (document.getElementById("wa-q")?.value || "").toLowerCase();
    const list = rows.filter((r) => !q || [r.name, r.phone].some((v) => String(v || "").toLowerCase().includes(q)));
    document.getElementById("wa-contacts").innerHTML = `<div class="table-wrap"><table class="stack-mobile">
      <thead><tr><th>Name</th><th>Phone</th><th class="r">Balance</th><th></th></tr></thead>
      <tbody>${list.map((r) => {
        const phone = normalizePhone(r.phone, cc);
        return `<tr><td data-label="Name">${esc(r.name || "—")}</td><td data-label="Phone">${esc(r.phone || "—")}</td>
          <td data-label="Balance" class="r">${Number(r.balance) ? esc(String(Number(r.balance).toFixed(2))) : "—"}</td>
          <td>${phone ? `<button class="btn ghost sm" type="button" data-chat="${esc(phone)}" data-name="${esc(r.name || "")}">${icon("send")}<span>Chat</span></button>` : ""}</td></tr>`;
      }).join("") || `<tr><td colspan="4" class="muted center">No customers found.</td></tr>`}</tbody></table></div>`;
    document.querySelectorAll("[data-chat]").forEach((b) => b.addEventListener("click", () => {
      current.name = b.dataset.name;
      current.phone = b.dataset.chat;
      document.querySelector('[data-wtab="inbox"]')?.click();
    }));
  };
  document.getElementById("wa-q").addEventListener("input", draw);
  draw();
}
