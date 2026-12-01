// Phonebook: every saved phone number (customers and suppliers) in one list. Each number can be called,
// and, when WhatsApp is on, opens its chat in the WhatsApp CRM page.
import { db, collection, getDocs, query, limit } from "../firebase.js";
import { esc, icon, whatsapp, canAct } from "../core.js";
import { normalizePhone } from "../whatsapp-docs.js";

let kind = "all";

export async function render(el) {
  el.innerHTML = `
    <div class="tabs" role="tablist">
      <button class="tab active" data-pb="all" role="tab"><span>All</span></button>
      <button class="tab" data-pb="customers" role="tab"><span>Customers</span></button>
      <button class="tab" data-pb="suppliers" role="tab"><span>Suppliers</span></button>
    </div>
    <section class="card">
      <div class="search-bar">${icon("search")}<input id="pb-q" type="search" placeholder="Search by name or number" autocomplete="off" /></div>
      <p class="muted small" id="pb-count">Loading…</p>
      <div id="pb-list"><div class="skeleton"></div></div>
    </section>`;
  const [customers, suppliers] = await Promise.all([
    getDocs(query(collection(db, "customers"), limit(2000))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data(), kind: "customers" }))).catch(() => []),
    getDocs(query(collection(db, "suppliers"), limit(2000))).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data(), kind: "suppliers" }))).catch(() => []),
  ]);
  const everyone = [...customers, ...suppliers]
    .filter((p) => String(p.phone || "").replace(/\D/g, "").length >= 6)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));

  const cc = whatsapp.cfg?.defaultCountryCode || "880";
  const canChat = whatsapp.enabled && canAct("whatsapp", "view");
  const draw = () => {
    const q = el.querySelector("#pb-q").value.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    const list = everyone.filter((p) => (kind === "all" || p.kind === kind)
      && (!q || String(p.name || "").toLowerCase().includes(q) || (digits && String(p.phone || "").replace(/\D/g, "").includes(digits))));
    el.querySelector("#pb-count").textContent = `${list.length} number${list.length === 1 ? "" : "s"}`;
    el.querySelector("#pb-list").innerHTML = list.length ? list.map((p) => {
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
  el.querySelector("#pb-q").addEventListener("input", draw);
  el.querySelectorAll("[data-pb]").forEach((b) => b.addEventListener("click", () => {
    kind = b.dataset.pb;
    el.querySelectorAll("[data-pb]").forEach((x) => x.classList.toggle("active", x === b));
    draw();
  }));
  draw();
}
