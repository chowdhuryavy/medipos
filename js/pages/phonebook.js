// Phonebook: every saved number (customers and suppliers) in one list, with Call and WhatsApp buttons.
// The Add number tab saves a new customer or supplier with its name, phone, email and address.
import { db, collection, doc, getDocs, addDoc, updateDoc, deleteDoc, query, limit, serverTimestamp } from "../firebase.js";
import { esc, icon, whatsapp, canAct, onSubmit, onDelegated, fieldError, openModal, confirmBox, withBusy, toast, audit } from "../core.js";
import { normalizePhone } from "../whatsapp-docs.js";

async function loadNumbers() {
  const [customers, suppliers] = await Promise.all([
    getDocs(query(collection(db, "customers"), limit(2000))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data(), kind: "customers" }))).catch(() => []),
    getDocs(query(collection(db, "suppliers"), limit(2000))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data(), kind: "suppliers" }))).catch(() => []),
  ]);
  return [...customers, ...suppliers]
    .filter((p) => String(p.phone || "").replace(/\D/g, "").length >= 6)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
}

export async function render(el) {
  const canAdd = canAct("partners", "add") || canAct("purchasing", "add");
  el.innerHTML = `
    <div class="tabs" role="tablist">
      <button class="tab active" data-pb="all" role="tab"><span>All</span></button>
      <button class="tab" data-pb="customers" role="tab"><span>Customers</span></button>
      <button class="tab" data-pb="suppliers" role="tab"><span>Suppliers</span></button>
      ${canAdd ? `<button class="tab" data-needs="phonebook:addNumber" data-pb="add" role="tab">${icon("userPlus")}<span>Add number</span></button>` : ""}
    </div>
    <div id="pb-body"><div class="skeleton"></div></div>`;
  const body = el.querySelector("#pb-body");
  const state = { kind: "all", everyone: [] };
  const reload = async () => { state.everyone = await loadNumbers(); };
  // Reloads the numbers and redraws the list, so an edit or delete shows at once.
  const refreshAll = async () => { await reload(); showList(body, state, refreshAll); };

  el.querySelectorAll("[data-pb]").forEach((b) => b.addEventListener("click", () => {
    el.querySelectorAll("[data-pb]").forEach((x) => x.classList.toggle("active", x === b));
    if (b.dataset.pb === "add") return showForm(body, reload);
    state.kind = b.dataset.pb;
    showList(body, state, refreshAll);
  }));

  await reload();
  showList(body, state, refreshAll);
}

function showList(body, state, refresh) {
  const cc = whatsapp.cfg?.defaultCountryCode || "880";
  const canChat = whatsapp.enabled && canAct("whatsapp", "view");
  body.innerHTML = `
    <section class="card">
      <div class="search-bar">${icon("search")}<input id="pb-q" type="search" placeholder="Search by name or number" autocomplete="off" /></div>
      <p class="muted small" id="pb-count"></p>
      <div id="pb-list"></div>
    </section>`;
  const section = body.querySelector("section");
  const draw = () => {
    const q = body.querySelector("#pb-q").value.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    const list = state.everyone.filter((p) => (state.kind === "all" || p.kind === state.kind)
      && (!q || String(p.name || "").toLowerCase().includes(q) || (digits && String(p.phone || "").replace(/\D/g, "").includes(digits))));
    body.querySelector("#pb-count").textContent = `${list.length} number${list.length === 1 ? "" : "s"}`;
    body.querySelector("#pb-list").innerHTML = list.length ? list.map((p) => {
      const phone = normalizePhone(p.phone, cc);
      const tel = String(p.phone || "").replace(/[^\d+]/g, "");
      return `<div class="pb-row">
        <div class="pb-who">
          <strong>${esc(p.name || "—")}</strong>
          <small>${p.kind === "suppliers" ? "Supplier" : "Customer"}${Number(p.balance) ? ` · balance ${esc(String(Number(p.balance).toFixed(2)))}` : ""}</small>
          <span class="pb-num">${esc(p.phone)}</span>
        </div>
        <div class="pb-actions">
          <a class="icon-btn sm" href="tel:${esc(tel)}" aria-label="Call" title="Call">${icon("phone")}</a>
          ${canChat && phone ? `<a class="wa-logo-btn" href="#/whatsapp?chat=${esc(phone)}&name=${encodeURIComponent(p.name || "")}" aria-label="Open WhatsApp chat" title="WhatsApp">${icon("whatsapp")}</a>` : ""}
          ${canEditKind(p.kind) ? `<button class="icon-btn sm" data-edit="${esc(p.id)}" data-kind="${esc(p.kind)}" aria-label="Edit">${icon("edit")}</button>` : ""}
          ${canDeleteKind() ? `<button class="icon-btn sm hover-danger" data-del="${esc(p.id)}" data-kind="${esc(p.kind)}" aria-label="Delete">${icon("trash")}</button>` : ""}
        </div>
      </div>`;
    }).join("") : `<p class="muted center">No saved numbers match.</p>`;
  };
  body.querySelector("#pb-q").addEventListener("input", draw);
  draw();

  onDelegated(section, async (e) => {
    const b = e.target.closest("button[data-kind]");
    if (!b) return;
    const p = state.everyone.find((x) => x.id === b.dataset.edit || x.id === b.dataset.del);
    if (!p) return;
    if (b.dataset.edit) return openEdit(p, refresh);
    if (!(await confirmBox(`Delete "${p.name || "this number"}"? Past records remain in the books.`))) return;
    try {
      await withBusy(b, async () => {
        await deleteDoc(doc(db, p.kind, p.id));
        await audit("phonebook.delete", { type: p.kind, name: p.name || "" });
      });
      toast(`Deleted ${p.name || "the number"}`, "success");
      await refresh();
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

// Editing follows the Customers and Suppliers rules: partners edit for customers; purchasing or partners edit for suppliers.
const canEditKind = (kind) => kind === "suppliers" ? (canAct("purchasing", "edit") || canAct("partners", "edit")) : canAct("partners", "edit");
const canDeleteKind = () => canAct("partners", "delete");

function openEdit(p, refresh) {
  openModal(`Edit ${p.name || "number"}`, `
    <form id="pbe-form" class="form-grid">
      <label class="span-2">Name<input name="name" required value="${esc(p.name || "")}" /></label>
      <label>Phone<input name="phone" type="tel" inputmode="tel" required value="${esc(p.phone || "")}" /></label>
      <label>Email<input name="email" type="email" inputmode="email" value="${esc(p.email || "")}" /></label>
      <label class="span-2">Address<input name="address" value="${esc(p.address || "")}" /></label>
      <div class="form-actions span-2">
        <button type="button" class="btn ghost" data-cancel>Cancel</button>
        <button class="btn primary" type="submit">${icon("check")}<span>Save</span></button>
      </div>
    </form>`, (body, close) => {
    body.querySelector("[data-cancel]").addEventListener("click", close);
    onSubmit(body.querySelector("#pbe-form"), async (e) => {
      e.preventDefault();
      const d = new FormData(e.target);
      const name = String(d.get("name") || "").trim();
      const phone = String(d.get("phone") || "").trim();
      if (!name) return fieldError(e.target, "name", "Name is required");
      if (phone.replace(/\D/g, "").length < 6) return fieldError(e.target, "phone", "Enter a phone number with at least 6 digits");
      await updateDoc(doc(db, p.kind, p.id), {
        name, phone,
        email: String(d.get("email") || "").trim(),
        address: String(d.get("address") || "").trim(),
        updatedAt: serverTimestamp(),
      });
      await audit("phonebook.edit", { type: p.kind, id: p.id, name });
      toast(`Saved ${name}`, "success");
      close();
      await refresh();
    });
  });
}

function showForm(body, reload) {
  const canCustomer = canAct("partners", "add");
  const canSupplier = canAct("partners", "add") || canAct("purchasing", "add");
  body.innerHTML = `
    <section class="card">
      <header class="card-head"><h3>${icon("userPlus")}<span>Add a number</span></h3></header>
      <form id="pb-form" class="form-grid">
        <label>Type<select name="kind">
          ${canCustomer ? '<option value="customers">Customer</option>' : ""}
          ${canSupplier ? '<option value="suppliers">Supplier</option>' : ""}
        </select></label>
        <label class="span-2">Name<input name="name" required autocomplete="off" /></label>
        <label>Phone<input name="phone" type="tel" inputmode="tel" required autocomplete="off" /></label>
        <label>Email<input name="email" type="email" inputmode="email" autocomplete="off" /></label>
        <label class="span-2">Address<input name="address" autocomplete="off" /></label>
        <div class="form-actions span-2"><button class="btn primary" type="submit">${icon("check")}<span>Save number</span></button></div>
      </form>
    </section>`;
  const form = body.querySelector("#pb-form");
  onSubmit(form, async () => {
    const d = new FormData(form);
    const type = String(d.get("kind") || "");
    const name = String(d.get("name") || "").trim();
    const phone = String(d.get("phone") || "").trim();
    if (!["customers", "suppliers"].includes(type)) throw new Error("You cannot add this type of number.");
    if (!name) throw new Error("Enter a name.");
    if (phone.replace(/\D/g, "").length < 6) throw new Error("Enter a phone number with at least 6 digits.");
    const ref = await addDoc(collection(db, type), {
      name, phone,
      email: String(d.get("email") || "").trim(),
      address: String(d.get("address") || "").trim(),
      balance: 0,
      createdAt: serverTimestamp(),
    });
    await audit("phonebook.add", { type, id: ref.id, name });
    form.reset();
    toast("Number saved", "success");
    await reload();
  });
}
