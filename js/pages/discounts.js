// Discount list: opened from the Sell screen's Discount button (Item or Check). Picking a discount sends it back to the sale.
import { db, collection, getDocs } from "../firebase.js";
import { esc, money, icon, toast } from "../core.js";

const takeJSON = (key) => {
  const raw = sessionStorage.getItem(key);
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
};
const discountText = (d) => d.mode === "pct" ? `${d.value}%` : money(Number(d.value) || 0);

export async function render(el) {
  const pick = takeJSON("medipos.discountPick");
  if (!pick) {
    el.innerHTML = `
      <div class="empty-state card">${icon("cart")}<h3>No discount to choose</h3>
      <p class="muted">Open Sell, press Discount, then choose Check discount or Item discount.</p>
      <a class="btn primary" href="#/pos">Back to sale</a></div>`;
    return;
  }
  const isItem = pick.scope === "item";
  const snap = await getDocs(collection(db, "discounts")).catch(() => ({ docs: [] }));
  const presets = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((d) => d.active !== false && d.scope === pick.scope)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));

  el.innerHTML = `
    <section class="card disc-page">
      <header class="card-head"><h3>${isItem ? "Item discounts" : "Check discounts"}</h3>
        <a class="btn ghost sm" href="#/pos">${icon("x")}<span>Back to sale</span></a></header>
      <p class="muted small">${isItem ? "Pick one. It goes on the item you chose." : "Pick one. It goes on the whole check."}</p>
      <div class="disc-list">${presets.length
        ? presets.map((d) => `<button type="button" class="disc-row" data-preset="${esc(d.id)}"><strong>${esc(d.name)}</strong><span>${esc(discountText(d))}</span></button>`).join("")
        : `<p class="muted small">No ${isItem ? "item" : "check"} discounts yet. The administrator creates them.</p>`}</div>
      <h4 class="sec-title">Custom</h4>
      <form id="dp-open" class="disc-open-form">
        <select id="dp-kind" aria-label="Discount type"><option value="pct">Open %</option><option value="amt">Open amount</option></select>
        <input id="dp-val" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Value" required />
        <button type="submit" class="btn primary">Apply</button>
      </form>
    </section>`;

  const choose = (disc) => {
    sessionStorage.setItem("medipos.discountResult", JSON.stringify({ ...pick, disc }));
    sessionStorage.removeItem("medipos.discountPick");
    location.hash = "#/pos";
  };

  el.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => {
    const d = presets.find((x) => x.id === b.dataset.preset);
    if (d) choose({ presetId: d.id, name: d.name, mode: d.mode, value: Number(d.value) });
  }));

  el.querySelector("#dp-open").addEventListener("submit", (e) => {
    e.preventDefault();
    const isPct = el.querySelector("#dp-kind").value === "pct";
    const v = Number(el.querySelector("#dp-val").value);
    if (isPct && !(v > 0 && v <= 100)) return toast("Enter a percentage between 0 and 100", "error");
    if (!isPct && !(v > 0)) return toast("Enter an amount above 0", "error");
    choose({ name: isPct ? "Open %" : "Open amount", mode: isPct ? "pct" : "amt", value: isPct ? v : Math.round(v * 100) / 100 });
  });
}
