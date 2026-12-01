// Phonebook: every saved number (customers and suppliers) in one list, with Call and WhatsApp buttons.
// The Add number tab saves a new customer or supplier with its name, phone, email and address.
import { db, collection, getDocs, addDoc, query, limit, serverTimestamp } from "../firebase.js";
import { esc, icon, whatsapp, canAct, onSubmit, toast, audit } from "../core.js";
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
      ${canAdd ? `<button class="tab" data-pb="add" role="tab">${icon("userPlus")}<span>Add number</span></button>` : ""}
    </div>
    <div id="pb-body"><div class="skeleton"></div></div>`;
  const body = el.querySelector("#pb-body");
  const state = { kind: "all", everyone: [] };
  const reload = async () => { state.everyone = await loadNumbers(); };

  el.querySelectorAll("[data-pb]").forEach((b) => b.addEventListener("click", () => {
    el.querySelectorAll("[data-pb]").forEach((x) => x.classList.toggle("active", x === b));
    if (b.dataset.pb === "add") return showForm(body, reload);
    state.kind = b.dataset.pb;
    showList(body, state);
  }));

  await reload();
  showList(body, state);
}

function showList(body, state) {
  const cc = whatsapp.cfg?.defaultCountryCode || "880";
  const canChat = whatsapp.enabled && canAct("whatsapp", "view");
  body.innerHTML = `
    <section class="card">
      <div class="search-bar">${icon("search")}<input id="pb-q" type="search" placeholder="Search by name or number" autocomplete="off" /></div>
      <p class="muted small" id="pb-count"></p>
      <div id="pb-list"></div>
    </section>`;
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
          <a class="btn ghost sm" href="tel:${esc(tel)}"><span>Call</span></a>
          ${canChat && phone ? `<a class="btn wa-btn sm" href="#/whatsapp?chat=${esc(phone)}&name=${encodeURIComponent(p.name || "")}">
            <span class="wa-dot" aria-hidden="true">${icon("send")}</span><span>WhatsApp</span></a>` : ""}
        </div>
      </div>`;
    }).join("") : `<p class="muted center">No saved numbers match.</p>`;
  };
  body.querySelector("#pb-q").addEventListener("input", draw);
  draw();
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
