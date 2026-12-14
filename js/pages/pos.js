import { takeResumeBill } from "../handoff.js";
import { reserveJv, writeVoucher, postWithVoucher } from "../journal.js";
import { autoSendReceipt } from "../whatsapp-auto.js";
import { db, collection, doc, getDoc, getDocs, addDoc, updateDoc, deleteDoc, query, where, orderBy, limit, runTransaction, serverTimestamp, increment, quietWrites } from "../firebase.js";
import { post } from "../api.js";
import { billTab } from "./bills.js";
import { onAction, onSubmit, isPostable, fieldError } from "../core.js";
import { printReceipt, choosePrint } from "../print.js";
import { afterSaleHardware } from "../hardware.js";
import {
  session, settings, paymentMethod, money, esc, icon, toast, openModal, alertBox, todayISO, calcTotals,
  buildJournal, allocateFEFO, audit, round2, ACCOUNTS, can,
} from "../core.js";
import { unitsOf, unitByKey, toPieces, unitOptions, baseName } from "../packs.js";
import { notifyOnce, rolesWith } from "../notifications.js";
import { SERVICE_TYPES, serviceProviders, serviceLine, serviceJournalLines, serviceBreakdown, floatKey, applyFloat, calcFee } from "../services.js";

// Icons for the payment tiles. bKash and Nagad use their own logo marks from img/.
const PAY_ICON = {
  cash: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9.5v.01M18 14.5v.01"/></svg>`,
  card: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6 15h4"/></svg>`,
  other: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>`,
};
const payIcon = (key) => key === "bkash" ? `<img class="pay-logo" src="img/pay-bkash.png" alt="" />`
  : key === "nagad" ? `<img class="pay-logo" src="img/pay-nagad.png" alt="" />`
  : PAY_ICON[key] || PAY_ICON.other;
// A saved method may carry its own key (for example "wallet_bKash"); match bKash and Nagad by name too.
const payBrand = (m) => {
  const t = `${m.key} ${m.label}`.toLowerCase();
  return t.includes("bkash") ? "bkash" : t.includes("nagad") ? "nagad" : t.includes("card") ? "card" : t.includes("cash") && !t.includes("cashin") ? "cash" : m.key;
};

export async function render(el) {
  const [prodSnap, custSnap, batchSnap, floatSnap, shiftSnap, discSnap] = await Promise.all([
    getDocs(collection(db, "products")),
    getDocs(collection(db, "customers")),
    getDocs(query(collection(db, "batches"), where("remaining", ">", 0))),
    getDocs(collection(db, "floats")).catch(() => ({ docs: [] })),
    getDocs(query(collection(db, "shifts"), orderBy("openedAt", "desc"), limit(1))).catch(() => ({ docs: [] })),
    getDocs(collection(db, "discounts")).catch(() => ({ docs: [] })),
  ]);
  // Discounts the administrator has created: whole-bill or per-item, as a percentage or an amount.
  let presets = [];
  // Reads the discounts the administrator has made. Called when the discount section or an item dialog opens, so new ones show up at once.
  async function loadPresets() {
    const snap = await getDocs(collection(db, "discounts")).catch(() => null);
    if (!snap) return;
    presets = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => d.active !== false)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }
  presets = discSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => d.active !== false)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  // The cash shift must be open before any sale is charged.
  const latestShift = shiftSnap.docs[0];
  const openShift = latestShift && latestShift.data().status === "open" ? { id: latestShift.id, ...latestShift.data() } : null;
  // Current float balance of each wallet and operator, kept up to date after every sale.
  const floats = Object.fromEntries(floatSnap.docs.map((d) => [d.id, Number(d.data().balance) || 0]));
  const products = prodSnap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((p) => p.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  const customers = custSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name));
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  const nearest = {};
  batchSnap.docs.forEach((d) => {
    const b = d.data();
    if (!nearest[b.productId] || b.expiry < nearest[b.productId]) nearest[b.productId] = b.expiry;
  });

  const methods = settings.paymentMethods.filter((m) => m.active !== false);
  const creditOk = settings.allowCreditSales;
  const allowChange = settings.allowPriceChange !== false;

  const st = {
    cat: "All", sub: "", tab: "1", q: "", sort: "name", view: "grid", moreOpen: false, billDisc: null, discMode: "bill", showDisc: false, showPay: false,
    pay: methods.find((m) => !m.credit)?.key || methods[0]?.key || "cash",
    customerId: "",
    checkSeq: null,
    splits: [],
    cart: new Map(), // product lines: "productId|unitKey"; service lines: "svc|n"
    openId: null, // the open bill this cart was loaded from, if any
    svcSeq: 0,
  };
  st.splits = [{ key: st.pay, amount: null }];

  el.innerHTML = `
    <div class="pos">
      <section class="card pos-catalog">
        <div class="search-row">
        <div class="search-bar">${icon("search")}<input id="p-search" type="search" inputmode="search" placeholder="Search name or SKU, or scan barcode" autocomplete="off" /><button type="button" class="btn ghost sm scan-btn" data-scan-into="#p-search" data-scan-enter aria-label="Scan barcode" title="Scan barcode"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M11 8v8M15 8v8"/></svg></button></div>
        <div class="bill-actions">
          <button class="btn ghost sm" id="p-openbills" title="Open bills: finish or void a kept bill">${icon("pause")}<span>Open bills</span></button>
          <button class="btn ghost sm" id="p-closedbills" title="Closed bills: charged sales and reprints">${icon("accounting")}<span>Closed bills</span></button>
          <button class="btn ghost sm" id="p-voidbills" title="Void: every voided bill, item or sale">${icon("x")}<span>Void</span></button>
          <a class="btn ghost sm report-entry" href="#/salesreports" title="Sales reports: daily sales, discounts, voids and items">${icon("reports")}<span>Reports</span></a>
        </div>
        </div>
        ${settings.posServiceButtons ? `<div class="service-bar" role="group" aria-label="Services">
          <button class="svc-btn" data-svc="recharge">${icon("plus")}<span>Mobile recharge</span></button>
          <button class="svc-btn" data-svc="cashin">${icon("plus")}<span>Wallet cash-in</span></button>
          <button class="svc-btn" data-svc="cashout">${icon("plus")}<span>Wallet cash-out</span></button>
        </div>` : ""}
        <div class="cat-bar">
          <div class="cat-chips-wrap" id="p-catwrap">
            <div class="chips cat-chips" id="p-cats" role="tablist"></div>
            <div class="chips sub-chips" id="p-subs" role="group" aria-label="Sub groups" hidden></div>
            <div class="more-menu" id="p-more" hidden></div>
          </div>
          <div class="cat-tools">
            <label class="sort-box">Sort by
              <select id="p-sort" aria-label="Sort products">
                <option value="name" selected>Name</option>
                <option value="priceAsc">Price: low to high</option>
                <option value="priceDesc">Price: high to low</option>
                <option value="stock">Stock: high to low</option>
              </select>
            </label>
            <div class="view-toggle" role="group" aria-label="View">
              <button type="button" class="vt-btn active" data-view="grid" aria-pressed="true" title="Grid view"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg></button>
              <button type="button" class="vt-btn" data-view="list" aria-pressed="false" title="List view"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="18" r="1.2"/></svg></button>
            </div>
          </div>
        </div>
        <div class="product-grid" id="p-grid"></div>
        <div class="pos-actionbar" role="toolbar" aria-label="Quick actions">
          <button type="button" class="act-tile" data-proxy=".scan-btn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M11 8v8M15 8v8"/></svg><span>Scan Barcode</span></button>
          <button type="button" class="act-tile" data-proxy="#p-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><span>Search</span><kbd>F2</kbd></button>
          <button type="button" class="act-tile" data-proxy="#p-hold"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg><span>Hold Bill</span><kbd>F8</kbd></button>
          <button type="button" class="act-tile" data-proxy="#p-held"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg><span>Retrieve Bill</span></button>
          <button type="button" class="act-tile" id="p-discbtn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg><span>Discount</span></button>
        </div>
      </section>

      <aside class="card pos-bill" id="p-bill">
        <header class="card-head"><h3>${icon("cart")} Current bill</h3><span class="check-chip" id="p-checkno" hidden></span><span class="badge" id="p-count">0 items</span></header>
        <p class="bill-meta muted small" id="p-meta"></p>
        <span hidden><button type="button" id="p-hold"></button><button type="button" id="p-held"></button></span>
        <div class="bill-controls"><button type="button" class="btn ghost sm" id="p-clear">Void check</button></div>
        <div class="bill-body">
        <label>Customer
          <select id="p-customer">
            <option value="">Walk-in customer</option>
            ${customers.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.phone ? " · " + esc(c.phone) : ""}</option>`).join("")}
          </select>
        </label>
        ${openShift ? "" : `<div class="shift-note" role="alert">No cash shift is open. <a href="#/shift">Open a shift</a> before you take payment.</div>`}
        <div class="bill-lines" id="p-lines"></div>
        <p class="muted small price-rule">${allowChange
          ? "You can raise a price. It can never go below the lowest price shown. Service fees can be changed."
          : "Prices are fixed by the shop. Ask an administrator to change them."}</p>
        </div>
        <div class="bill-foot">
        <div class="totals" id="p-totals"></div>
        <div class="pay-dock">
          <div class="split-box" id="p-splits" hidden></div>
          <div id="p-tiles" class="pay-tiles-slot"></div>
          <button class="btn primary block xl pay-now" id="p-charge"><span>Pay now</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button>
        </div>
        </div>
      </aside>
    </div>
    <div class="mobile-charge" id="p-mobile"><span id="p-mobile-total"></span><button class="btn primary" id="p-mobile-btn">Review & charge</button></div>`;

  const $ = (s) => el.querySelector(s);
  const isService = (l) => l.kind === "service";
  const piecesInCart = (id) => [...st.cart.values()].filter((l) => l.id === id)
    .reduce((s, l) => s + toPieces(unitByKey(byId[id], l.unitKey), l.qty), 0);

  // Full view of a cart line: product, unit and price rules. Service lines carry their own name and fee.
  function lineView(l) {
    if (isService(l)) {
      return { ...l, unit: "service", size: 1, listPrice: l.listPrice, minPrice: 0, vatRate: 0, pieces: 0 };
    }
    const p = byId[l.id];
    const u = unitByKey(p, l.unitKey);
    return {
      ...l, name: p.name, unit: u.name, size: u.size, listPrice: u.price, minPrice: u.minPrice,
      vatRate: Number(p.vatRate) || 0, pieces: toPieces(u, l.qty),
    };
  }
  const cartLines = () => [...st.cart.values()].map(lineView);

  // Totals: goods get the discount and VAT. Service fees are revenue. Transfers are cash that passes through,
  // so they are added to or taken from what the customer pays, but never counted as sales.
  function billTotals(lines) {
    const goods = calcTotals(lines.filter((l) => !isService(l)), 0, st.billDisc);
    const fees = round2(lines.filter(isService).reduce((s, l) => s + l.price * l.qty, 0));
    const transfersIn = round2(lines.filter((l) => isService(l) && (l.serviceType === "cashin" || l.serviceType === "recharge"))
      .reduce((s, l) => s + l.transfer, 0));
    const transfersOut = round2(lines.filter((l) => isService(l) && l.serviceType === "cashout").reduce((s, l) => s + l.transfer, 0));
    const saleTotal = round2(goods.total + fees);
    const collect = round2(saleTotal + transfersIn - transfersOut);
    return { goods, fees, transfersIn, transfersOut, saleTotal, collect };
  }

  // Two sale-screen buttons: only when both are on. Each one shows the products of its categories.
  const listOf = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);
  const tabsOn = () => !!settings.posTab1Active && !!settings.posTab2Active;
  const tabLabel = (n) => settings[`posTab${n}Label`] || `Button ${n}`;
  function inTab(p, n) {
    const cat = p.category || "General";
    const mine = listOf(settings[`posTab${n}Categories`]);
    const other = listOf(settings[`posTab${3 - n}Categories`]);
    return mine.length ? mine.includes(cat) : !other.includes(cat);
  }

  const SORTERS = {
    name: (a, b) => String(a.name || "").localeCompare(String(b.name || "")),
    priceAsc: (a, b) => (Number(a.salePrice) || 0) - (Number(b.salePrice) || 0),
    priceDesc: (a, b) => (Number(b.salePrice) || 0) - (Number(a.salePrice) || 0),
    stock: (a, b) => (Number(b.stock) || 0) - (Number(a.stock) || 0),
  };

  // Sub-groups of the category (or button) in view.
  function scopeSubs() {
    const inScope = products.filter((p) => tabsOn() ? inTab(p, Number(st.tab)) : (st.cat === "All" || (p.category || "General") === st.cat));
    const subs = [...new Set(inScope.map((p) => p.subGroup).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    if (st.sub && !subs.includes(st.sub)) st.sub = "";
    return subs;
  }

  // One row: the categories (from the Category field of each item), then the sub-groups of the category in view.
  function paintCats() {
    const items = tabsOn()
      ? [1, 2].map((n) => ({ kind: "tab", key: String(n), label: tabLabel(n), active: String(n) === st.tab }))
      : ["All", ...new Set(products.map((p) => p.category || "General"))].map((c) => ({ kind: "cat", key: c, label: c, active: c === st.cat }));
    // Sub groups get their own row. They appear when a category is chosen and follow it live.
    const subs = tabsOn() || st.cat === "All" ? [] : scopeSubs();
    const subRow = $("#p-subs");
    if (subRow) {
      subRow.hidden = !subs.length;
      subRow.innerHTML = subs.length ? ["", ...subs].map((s) => `<button type="button" class="chip sub${s === st.sub ? " active" : ""}" data-kind="sub" data-key="${esc(s)}">${esc(s || "All groups")}</button>`).join("") : "";
    }
    $("#p-cats").innerHTML = items.map((it) => it.kind === "sep"
      ? `<span class="chip-sep" aria-hidden="true"></span>`
      : `<button type="button" class="chip${it.kind === "sub" ? " sub" : ""}${it.active ? " active" : ""}" data-kind="${it.kind}" data-key="${esc(it.key)}">${esc(it.label)}</button>`).join("")
      + `<button type="button" class="chip more-chip" data-more hidden>More<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>`;
    fitCats();
  }

  // Keep as many chips on the line as fit; the rest move under More automatically.
  function fitCats() {
    const wrap = $("#p-cats");
    if (!wrap || !wrap.clientWidth) return; // screen not shown yet; the resize observer runs this again
    const more = wrap.querySelector("[data-more]");
    const menu = $("#p-more");
    const chips = [...wrap.querySelectorAll(":scope > .chip:not([data-more]), :scope > .chip-sep")];
    chips.forEach((c) => { c.hidden = false; });
    more.hidden = true;
    const right = (el) => el.offsetLeft + el.offsetWidth;
    if (chips.length && right(chips[chips.length - 1]) > wrap.clientWidth) {
      more.hidden = false;
      const room = more.offsetWidth + 8;
      let n = chips.length;
      while (n > 0 && right(chips[n - 1]) + room > wrap.clientWidth) { chips[n - 1].hidden = true; n -= 1; }
    }
    const hiddenItems = chips.filter((c) => c.hidden && c.tagName === "BUTTON");
    more.classList.toggle("has-active", hiddenItems.some((c) => c.classList.contains("active")));
    menu.innerHTML = hiddenItems.map((c) => `<button type="button" class="more-item${c.classList.contains("sub") ? " sub" : ""}${c.classList.contains("active") ? " active" : ""}" data-kind="${esc(c.dataset.kind)}" data-key="${esc(c.dataset.key)}">${esc(c.textContent)}</button>`).join("");
    menu.hidden = !(st.moreOpen && hiddenItems.length);
    more.classList.toggle("open", !menu.hidden);
    more.setAttribute("aria-expanded", String(!menu.hidden));
  }

  function paintGrid() {
    paintCats();
    const q = st.q.trim().toLowerCase();
    const list = products.filter((p) =>
      (tabsOn() ? inTab(p, Number(st.tab)) : (st.cat === "All" || (p.category || "General") === st.cat)) &&
      (!st.sub || p.subGroup === st.sub) &&
      (!q || [p.name, p.sku, p.barcode].some((v) => String(v || "").toLowerCase().includes(q))))
      .sort(SORTERS[st.sort] || SORTERS.name);
    $("#p-grid").classList.toggle("is-list", st.view === "list");
    $("#p-grid").innerHTML = list.map((p, i) => {
      const stock = Number(p.stock) || 0;
      const out = stock <= 0;
      const low = !out && stock <= (Number(p.reorderLevel) || 0);
      const inBill = piecesInCart(p.id);
      return `<div class="product-card ${out ? "is-out" : ""} ${inBill ? "in-bill" : ""}" data-add="${esc(p.id)}" style="--i:${Math.min(i, 20)}">
        ${inBill ? `<span class="pc-incart" aria-label="${inBill} in bill">${inBill}</span>` : ""}
        <span class="pc-media">${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="" loading="lazy" />` : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3.5 20.5 13.5a3.5 3.5 0 0 1-5 5L5.5 8.5a3.5 3.5 0 0 1 5-5z"/><path d="m8 8 8 8"/></svg>`}</span>
        <span class="pc-name">${esc(p.name)}</span>
        <span class="pc-sub">${esc([p.category || "General", p.subGroup].filter(Boolean).join(" › "))}</span>
        <span class="pc-foot"><strong>${money(p.salePrice)}</strong><span class="badge ${out ? "danger" : low ? "warn" : "ok"}">${out ? "Out of stock" : `SOH ${stock} ${esc(baseName(p))}`}</span></span>
        ${nearest[p.id] ? `<span class="pc-exp">Exp ${esc(nearest[p.id])}</span>` : ""}
        <button type="button" class="pc-add" data-add="${esc(p.id)}" ${out ? "disabled" : ""}>${icon("plus")}<span>Add to bill</span></button>
      </div>`;
    }).join("") || `<div class="empty-state small">${icon("search")}<p>No products match your search.</p>${can("inventory") ? `<a class="btn primary sm" href="#/inventory">${icon("plus")}<span>Add a new product</span></a>` : ""}</div>`;
  }

  const serviceBillLine = (l) => {
    const def = SERVICE_TYPES[l.serviceType];
    const b = serviceBreakdown(l.serviceType, l.transfer, l.price);
    const how = l.serviceType === "cashout"
      ? `Customer sends ${money(l.transfer)} to the wallet and gets ${money(l.transfer)} cash`
      : `Customer gives ${money(b.customerGives)}, ${money(l.transfer)} goes to the ${l.serviceType === "recharge" ? "operator" : "wallet"}`;
    return `
      <div class="bill-line svc-line">
        <div class="bl-info">
          <strong>${esc(def.label)} · ${esc(l.provider)}</strong>
          <small>${esc(how)}${l.phone ? ` · ${esc(l.phone)}` : ""}</small>
        </div>
        <div class="qty"><span class="muted">1</span></div>
        <label class="bl-price">Fee (auto)
          <input type="text" value="${money(l.price)}" readonly aria-label="Service fee, calculated" />
        </label>
        <strong class="bl-total">${money(l.price)}</strong>
        <button class="icon-btn sm hover-danger" data-rm="${esc(l.key)}" aria-label="Remove service">${icon("x")}</button>
      </div>`;
  };

  const billLine = (l) => {
    if (isService(l)) return serviceBillLine(l);
    const p = byId[l.id];
    const extra = round2(l.price - l.listPrice);
    return `
      <div class="bill-line goods">
        <span class="bl-thumb">${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="" />` : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3.5 20.5 13.5a3.5 3.5 0 0 1-5 5L5.5 8.5a3.5 3.5 0 0 1 5-5z"/><path d="m8 8 8 8"/></svg>`}</span>
        <div class="bl-info">
          <button type="button" class="bl-name" data-open="${esc(l.key)}" aria-label="Adjust ${esc(l.name)}">${esc(l.name)}</button>
          <small>${money(l.price)} per ${esc(l.unit || "piece")}${l.disc ? ` · <b class="extra">${esc(l.disc.name || "Discount")} ${esc(discountText(l.disc))}</b>` : ""}${l.disc?.reference ? ` · <b class="extra">Ref: ${esc(l.disc.reference)}</b>` : ""}${extra > 0 ? ` · <b class="extra">+${money(extra)} extra</b>` : ""}</small>
        </div>
        <div class="qty">
          <button type="button" class="icon-btn sm" data-dec="${esc(l.key)}" aria-label="Less">−</button>
          <span>${l.qty}</span>
          <button type="button" class="icon-btn sm" data-inc="${esc(l.key)}" aria-label="More">+</button>
        </div>
        <strong class="bl-total">${money(l.price * l.qty)}</strong>
        <button type="button" class="icon-btn sm hover-danger" data-rm="${esc(l.key)}" aria-label="Remove ${esc(l.name)}">${icon("x")}</button>
      </div>`;
  };

  function paintBill() {
    const lines = cartLines();
    if (lines.length) ensureCheckNo();
    paintMeta();
    const count = lines.reduce((s, l) => s + (isService(l) ? 1 : l.qty), 0);
    $("#p-count").textContent = `${count} item${count === 1 ? "" : "s"}`;
    $("#p-lines").innerHTML = lines.length ? lines.map(billLine).join("")
      : `<div class="empty-state small">${icon("cart")}<p>Tap a product, or a service above, to add it to the bill.</p></div>`;
    const t = billTotals(lines);
    const extra = round2(lines.filter((l) => !isService(l)).reduce((s, l) => s + Math.max(0, l.price - l.listPrice) * l.qty, 0));
    $("#p-totals").innerHTML = `
      <div><span>Subtotal</span><span>${money(t.goods.subtotal)}</span></div>
      <div><span>Discount${st.billDisc ? ` <button type="button" class="btn ghost sm danger-text disc-del" data-clear-bill title="Delete discount">${icon("trash")}<span>Delete</span></button>` : ""}${st.billDisc?.reference ? `<small class="disc-ref">Ref: ${esc(st.billDisc.reference)}</small>` : ""}</span><span>− ${money(t.goods.discount)}</span></div>
      ${extra > 0 ? `<div class="extra-row"><span>Price increase</span><span>+ ${money(extra)}</span></div>` : ""}
      <div><span>VAT</span><span>${money(t.goods.vat)}</span></div>
      ${t.fees > 0 ? `<div><span>Service fees</span><span>+ ${money(t.fees)}</span></div>` : ""}
      <div class="grand"><span>Total sale</span><span class="count-up">${money(t.saleTotal)}</span></div>
      ${t.transfersIn ? `<div><span>Sent to wallets / operators</span><span>+ ${money(t.transfersIn)}</span></div>` : ""}
      ${t.transfersOut ? `<div><span>Cash-out paid to customer</span><span>− ${money(t.transfersOut)}</span></div>` : ""}
      ${t.transfersIn || t.transfersOut ? `<div class="grand"><span>${t.collect >= 0 ? "To collect" : "To pay customer"}</span><span>${money(Math.abs(t.collect))}</span></div>` : ""}`;
    // Discount, payment, Charge and Clear appear only once the bill has something in it.
    const hasItems = lines.length > 0;
    $("#p-charge").hidden = !hasItems;
    $("#p-clear").disabled = !hasItems;
    $("#p-hold").disabled = !hasItems;
    $("#p-mobile-total").textContent = `${count} · ${money(Math.abs(t.collect))}${t.collect < 0 ? " to customer" : ""}`;
    const chargeLabel = $("#p-charge span");
    if (chargeLabel && !$("#p-charge").classList.contains("loading")) {
      chargeLabel.textContent = t.collect < 0 ? `Pay customer ${money(Math.abs(t.collect))}` : `Pay now · ${money(t.saleTotal)}`;
    }
    paintPayUI(t);
  }

  // Cash: ask how much the customer gave. Anything over the total shows as change on the check.
  function openCashModal() {
    const due = round2(billTotals(cartLines()).collect);
    if (!(due > 0)) return;
    const notes = [20, 50, 100, 200, 500, 1000, 2000].filter((n) => n > due).slice(0, 3);
    openModal("Cash received", `
      <form id="cash-form" class="cash-form">
        <div class="cf-due"><span>Total to collect</span><strong>${money(due)}</strong></div>
        <label class="cf-field"><span>Amount given by customer</span>
          <input id="cash-amt" type="number" inputmode="decimal" min="0" step="0.01" value="${due}" required />
        </label>
        <div class="cf-quick">
          <button type="button" class="quick-btn exact" data-amt="${due}">Exact ${money(due)}</button>
          ${notes.map((n) => `<button type="button" class="quick-btn" data-amt="${n}">${money(n)}</button>`).join("")}
        </div>
        <p id="cash-msg" class="cf-change" aria-live="polite"></p>
        <div class="form-actions">
          <button type="button" class="btn ghost" data-cancel>Cancel</button>
          <button type="submit" class="btn primary">Confirm</button>
        </div>
      </form>`, (body, close) => {
        const input = body.querySelector("#cash-amt");
        const msg = body.querySelector("#cash-msg");
        const refresh = () => {
          const v = Number(input.value);
          if (!(v >= 0)) { msg.textContent = ""; return; }
          const diff = round2(v - due);
          msg.textContent = diff >= 0 ? `Change to return: ${money(diff)}` : `Still to collect: ${money(-diff)}`;
        };
        body.querySelectorAll("[data-amt]").forEach((b) => b.addEventListener("click", () => { input.value = b.dataset.amt; refresh(); input.focus(); }));
        input.addEventListener("input", refresh);
        refresh();
        body.querySelector("[data-cancel]").addEventListener("click", close);
        body.querySelector("#cash-form").addEventListener("submit", (e) => {
          e.preventDefault();
          const v = Number(input.value);
          if (!(v > 0)) return toast("Enter the amount received", "error");
          if (st.splits[0]) st.splits[0].amount = round2(v);
          close();
          paintBill();
        });
        setTimeout(() => input.focus(), 30);
      }, { dialog: true });
  }

  function flash(id) {
    const c = el.querySelector(`[data-add="${CSS.escape(id)}"]`);
    if (!c) return;
    c.classList.remove("flash");
    void c.offsetWidth;
    c.classList.add("flash");
  }

  // Discounts: the administrator's presets plus open % and open amount typed by the cashier.
  const discountText = (d) => !d ? "" : d.mode === "pct" ? `${d.value}%` : money(d.value);
  // Every discount asks for its reason or reference in a small pop-up before it is applied. It is kept with the discount and shown on the check.
  function askDiscountReason(disc, onDone, onCancel) {
    openModal("Discount reason", `
      <form id="dr-form" class="item-adjust">
        <p class="muted small"><strong>${esc(disc.name || "Discount")}</strong> · ${esc(discountText(disc))}. Write why it is given, so it is shown on the check and in the reports.</p>
        <label>Reason or reference
          <input id="dr-ref" type="text" maxlength="80" required placeholder="e.g. staff card, doctor's slip, approval no." />
        </label>
        <div class="form-actions">
          <button type="button" class="btn ghost" data-dr-cancel>Cancel</button>
          <button type="submit" class="btn primary">Apply discount</button>
        </div>
      </form>`, (body, close) => {
        const input = body.querySelector("#dr-ref");
        body.querySelector("[data-dr-cancel]").addEventListener("click", () => { close(); if (onCancel) onCancel(); });
        body.querySelector("#dr-form").addEventListener("submit", (e) => {
          e.preventDefault();
          const reference = input.value.trim();
          if (reference.length < 3) return toast("Write the reason or reference (at least 3 characters).", "error");
          close();
          onDone({ ...disc, reference });
        });
        setTimeout(() => input.focus(), 30);
      }, { dialog: true, stack: true });
  }
  function discountControls(scope, current) {
    const list = presets.filter((d) => d.scope === scope);
    const applied = current
      ? `<span class="disc-now"><b>${esc(current.name || "Discount")}</b> · ${esc(discountText(current))}</span>`
      : `<span class="disc-now muted">No discount applied</span>`;
    return `
      <div class="disc-box">
        <div class="disc-section">
          <span class="field-label">Saved discounts</span>
          <div class="disc-presets">${list.length ? list.map((d) => `<button type="button" class="chip ${current?.presetId === d.id ? "active" : ""}" data-preset="${esc(d.id)}">${esc(d.name)} · ${esc(discountText(d))}</button>`).join("")
            : `<span class="muted small">No ${scope === "item" ? "item" : "bill"} discounts yet. The administrator creates them.</span>`}</div>
        </div>
        <div class="disc-section">
          <span class="field-label">Custom</span>
          <div class="disc-open">
            <button type="button" class="btn ghost" data-open-kind="pct">Open %</button>
            <button type="button" class="btn ghost" data-open-kind="amt">Open amount</button>
          </div>
        </div>
        <div class="disc-actions">
          ${applied}
          <button type="button" class="btn ghost sm" data-disc-clear ${current ? "" : "disabled"}>Clear</button>
        </div>
      </div>`;
  }
  // Open % and open amount ask for the value in a small dialog, and only when the button is pressed.
  function openCustomDiscount(kind, onSet, afterwards) {
    const isPct = kind === "pct";
    openModal(isPct ? "Open % discount" : "Open amount discount", `
      <form id="od-form" class="item-adjust">
        <label>${isPct ? "Percentage off" : "Amount off"}
          <input id="od-val" type="number" inputmode="decimal" min="0" ${isPct ? 'max="100" step="0.5"' : 'step="0.01"'} placeholder="${isPct ? "e.g. 10" : "e.g. 50"}" required />
        </label>
        <p class="muted small">${isPct ? "Taken off the price as a percentage, from 0 to 100." : "Taken off the price as a fixed amount."}</p>
        <div class="form-actions">
          <button type="button" class="btn ghost" data-od-cancel>Cancel</button>
          <button type="submit" class="btn primary">Apply discount</button>
        </div>
      </form>`, (body, close) => {
        const input = body.querySelector("#od-val");
        const done = () => { close(); if (afterwards) afterwards(); };
        body.querySelector("[data-od-cancel]").addEventListener("click", done);
        body.querySelector("#od-form").addEventListener("submit", (e) => {
          e.preventDefault();
          const v = Number(input.value);
          if (isPct && !(v > 0 && v <= 100)) return toast("Enter a percentage between 0 and 100", "error");
          if (!isPct && !(v > 0)) return toast("Enter an amount above 0", "error");
          const disc = { name: isPct ? "Open %" : "Open amount", mode: isPct ? "pct" : "amt", value: isPct ? v : round2(v) };
          close();
          askDiscountReason(disc, (final) => { onSet(final); if (afterwards) afterwards(); }, () => { if (afterwards) afterwards(); });
        });
        setTimeout(() => input.focus(), 30);
      }, { dialog: true });
  }
  function bindDiscountControls(root, onSet, afterwards) {
    root.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => {
      const d = presets.find((x) => x.id === b.dataset.preset);
      if (d) askDiscountReason({ presetId: d.id, name: d.name, mode: d.mode, value: Number(d.value) }, (final) => onSet(final));
    }));
    root.querySelector("[data-disc-clear]").addEventListener("click", () => onSet(null));
    root.querySelectorAll("[data-open-kind]").forEach((b) => b.addEventListener("click", () => openCustomDiscount(b.dataset.openKind, onSet, afterwards)));
  }
  // Item discounts: one row per product on the bill; each opens its own discount dialog.
  function paintItemDiscounts() {
    const list = $("#p-itemdisc");
    const rows = cartLines().filter((l) => !isService(l));
    list.innerHTML = rows.length ? rows.map((l) => `
      <div class="itemdisc-row">
        <div><strong>${esc(l.name)}</strong><small>${l.disc ? `${esc(l.disc.name || "Discount")} · ${esc(discountText(l.disc))}` : "No discount"}</small></div>
        <button type="button" class="btn ghost sm" data-idisc="${esc(l.key)}">Discount</button>
      </div>`).join("")
      : `<p class="muted small">Add an item first, then give it a discount here.</p>`;
  }
  // The whole-bill discount box, drawn again only when the discount changes so typing is not lost.
  function paintDiscountBox() {
    const box = $("#p-discbox");
    if (!box) return;
    const isBill = st.discMode !== "item";
    box.hidden = !isBill;
    $("#p-itemdisc").hidden = isBill;
    el.querySelectorAll("[data-dmode]").forEach((b) => b.classList.toggle("active", b.dataset.dmode === st.discMode));
    if (!isBill) return paintItemDiscounts();
    const key = JSON.stringify(st.billDisc);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.innerHTML = discountControls("bill", st.billDisc);
    bindDiscountControls(box, (d) => { st.billDisc = d; paintBill(); });
  }

  // Small dialog to change one product line: unit, quantity, price, or remove it.
  async function openItem(key) {
    await loadPresets();
    if (!st.cart.has(key)) return;
    openModal("Adjust item", "", (body, close) => {
      let cur = key;
      const draw = () => {
        const line = st.cart.get(cur);
        if (!line) return close();
        const v = lineView(line);
        const p = byId[line.id];
        body.innerHTML = `
          <div class="item-adjust">
            <strong class="item-name">${esc(v.name)}</strong>
            <label>Unit<select id="ia-unit">${unitOptions(p, line.unitKey)}</select></label>
            <div class="qty-row"><span>Quantity</span>
              <div class="qty"><button type="button" class="icon-btn sm" id="ia-dec" aria-label="Decrease quantity">−</button><span>${line.qty}</span><button type="button" class="icon-btn sm" id="ia-inc" aria-label="Increase quantity">+</button></div>
            </div>
            <label>Price per unit<input id="ia-price" type="number" inputmode="decimal" step="0.01" min="${v.minPrice}" value="${v.price}" ${allowChange ? "" : "readonly"} /></label>
            <p class="muted small">List ${money(v.listPrice)} · lowest ${money(v.minPrice)}</p>
            <h4 class="sec-title">Item discount</h4>
            ${discountControls("item", line.disc)}
            <div class="form-actions">
              <button type="button" class="btn ghost" id="ia-remove">Remove</button>
              <button type="button" class="btn primary" id="ia-done">Done</button>
            </div>
          </div>`;
        body.querySelector("#ia-unit").addEventListener("change", (e) => {
          const before = cur;
          setUnit(before, e.target.value);
          cur = `${line.id}|${e.target.value}`;
          if (!st.cart.has(cur)) cur = before;
          paintBill(); draw();
        });
        body.querySelector("#ia-dec").addEventListener("click", () => { change(cur, -1); paintBill(); draw(); });
        body.querySelector("#ia-inc").addEventListener("click", () => { change(cur, 1); paintBill(); draw(); });
        body.querySelector("#ia-price").addEventListener("change", (e) => { setPrice(cur, e.target.value); paintBill(); draw(); });
        bindDiscountControls(body.querySelector(".disc-box"), (d) => { const l = st.cart.get(cur); if (l) l.disc = d; paintBill(); }, () => openItem(cur));
        body.querySelector("#ia-remove").addEventListener("click", () => { removeLine(cur); close(); });
        body.querySelector("#ia-done").addEventListener("click", close);
      };
      draw();
    });
  }

  function add(id, unitKey = "piece") {
    const p = byId[id];
    if (!p) return;
    const u = unitByKey(p, unitKey);
    if (piecesInCart(id) + u.size > (Number(p.stock) || 0)) {
      return toast(`Only ${p.stock || 0} ${baseName(p)} of ${p.name} in stock`, "error");
    }
    const key = `${id}|${u.key}`;
    const have = st.cart.get(key);
    if (have) have.qty += 1;
    else st.cart.set(key, { key, id, unitKey: u.key, qty: 1, price: u.price });
    paintBill();
    flash(id);
  }

  function addService(line) {
    st.svcSeq += 1;
    const key = `svc|${st.svcSeq}`;
    st.cart.set(key, { ...line, key });
    paintBill();
  }

  function change(key, delta) {
    const l = st.cart.get(key);
    if (!l || isService(l)) return;
    const next = l.qty + delta;
    if (next <= 0) return removeLine(key);
    const p = byId[l.id];
    const u = unitByKey(p, l.unitKey);
    if (delta > 0 && piecesInCart(l.id) + u.size > (Number(p.stock) || 0)) {
      return toast(`Not enough ${baseName(p)} of ${p.name} in stock`, "error");
    }
    l.qty = next;
    paintBill();
  }

  function removeLine(key) {
    const l = st.cart.get(key);
    st.cart.delete(key);
    if (l) logItemVoid(l);
    paintBill();
  }

  // Switching unit keeps the same number of pieces, at that unit's list price.
  function setUnit(key, newKey) {
    const l = st.cart.get(key);
    if (!l || isService(l)) return;
    const p = byId[l.id];
    const from = unitByKey(p, l.unitKey);
    const to = unitByKey(p, newKey);
    if (to.key === from.key) return;
    const qty = Math.max(1, Math.round((l.qty * from.size) / to.size));
    st.cart.delete(key);
    const nk = `${l.id}|${to.key}`;
    const existing = st.cart.get(nk);
    if (existing) existing.qty += qty;
    else st.cart.set(nk, { key: nk, id: l.id, unitKey: to.key, qty, price: to.price });
    paintBill();
  }

  // The cashier may raise a price. A price below the lowest allowed is refused and reset.
  function setPrice(key, value) {
    const l = st.cart.get(key);
    if (!l || isService(l)) return;
    const p = byId[l.id];
    const u = unitByKey(p, l.unitKey);
    if (!allowChange) return paintBill();
    let n = round2(Number(value) || 0);
    if (n < u.minPrice) {
      alertBox({
        title: "Price is too low", tone: "warn",
        message: `${p.name} can not be sold below ${money(u.minPrice)} per ${u.name}. The price has been set to that lowest price.`,
      });
      n = u.minPrice;
    }
    l.price = n;
    paintBill();
  }

  // Open bills are saved in the database: they stay open after a reload and can be finished on any till.
  const billRecord = () => ({
    checkSeq: st.checkSeq || null,
    lines: [...st.cart.values()].map((l) => ({ ...l })),
    billDisc: st.billDisc || null,
    customerId: st.customerId || "",
    customerName: customers.find((c) => c.id === st.customerId)?.name || "Walk-in",
    pay: st.pay,
    splits: st.splits.map((x) => ({ ...x })),
  });
  async function saveOpenBill() {
    const data = { ...billRecord(), status: "open", byName: session.name, byUid: session.uid, updatedAt: serverTimestamp() };
    if (st.openId) await quietWrites.updateDoc(doc(db, "openBills", st.openId), data);
    else {
      const ref = await addDoc(collection(db, "openBills"), { ...data, createdAt: serverTimestamp() });
      st.openId = ref.id;
    }
  }
  const lineSummary = (lines) => lines.map((l) => ({
    name: isService(l) ? l.name : byId[l.id]?.name || "item",
    qty: l.qty,
    unit: isService(l) ? "service" : unitByKey(byId[l.id], l.unitKey).name,
    price: l.price,
    total: round2(l.price * l.qty),
  }));
  async function hold() {
    if (!st.cart.size) return toast("Add products before opening a bill", "error");
    try { await saveOpenBill(); } catch (err) { return toast(err.message, "error"); }
    st.openId = null;
    clearBill();
    toast("Bill kept open. Find it under Bills, Open.", "success");
  }

  // The check number: reserved as soon as a check has items, shown on the check, kept with an open bill, and used when the sale is charged.
  const checkLabel = (seq) => `${settings.invoicePrefix || "INV"}-${String(seq).padStart(6, "0")}`;
  async function nextCheckSeq() {
    const snap = await getDoc(doc(db, "counters", "main")).catch(() => null);
    const last = (snap?.exists() && snap.data().sale) || 0;
    return Math.max(last + 1, Math.max(1, Math.floor(Number(settings.invoiceStart)) || 1));
  }
  function paintMeta() {
    $("#p-checkno").hidden = !st.checkSeq;
    $("#p-checkno").textContent = st.checkSeq ? `Check ${checkLabel(st.checkSeq)}` : "";
    $("#p-meta").textContent = `${session.name || ""} · ${todayISO()}`;
  }
  async function ensureCheckNo() {
    if (st.checkSeq || st.checkBusy || !st.cart.size) return;
    st.checkBusy = true;
    try {
      const seq = await nextCheckSeq();
      if (st.cart.size && !st.checkSeq) st.checkSeq = seq;
    } finally { st.checkBusy = false; }
    paintMeta();
  }

  function clearBill() {
    st.checkSeq = null;
    st.cart.clear(); st.billDisc = null; st.customerId = ""; $("#p-customer").value = ""; resetSplits(defaultPayKey());
    paintBill();
  }

  // Voiding asks for a reason. Every void is kept under Bills, Void.
  function askReason(title, onOk) {
    openModal(title, `
      <form id="rs-form" class="form-grid">
        <label class="span-2">Reason<textarea name="reason" required rows="3" minlength="3" placeholder="Why is this being voided?"></textarea></label>
        <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Back</button><button class="btn primary" type="submit">Void</button></div>
      </form>`, (mb, close) => {
      mb.querySelector("[data-cancel]").addEventListener("click", close);
      onSubmit(mb.querySelector("#rs-form"), async (e) => {
        const reason = String(new FormData(e.target).get("reason") || "").trim();
        if (reason.length < 3) return fieldError(e.target, "reason", "Write the reason (at least 3 letters).");
        await onOk(reason);
        close();
      });
    });
  }
  function voidBill() {
    if (!st.cart.size) return;
    askReason("Void this bill", async (reason) => {
      const lines = cartLines();
      const total = billTotals(lines).saleTotal;
      const source = st.openId ? "open bill" : "bill";
      await addDoc(collection(db, "voidedBills"), {
        source, ref: st.openId || "", reason, lines: lineSummary([...st.cart.values()]), total,
        byName: session.name, byUid: session.uid, createdAt: serverTimestamp(),
      });
      if (st.openId) await quietWrites.deleteDoc(doc(db, "openBills", st.openId)).catch(() => {});
      await audit("bill.void", { source, total, reason });
      st.openId = null;
      clearBill();
      toast("Bill voided", "info");
    });
  }
  // Removing a line is kept as a void too, so every item taken off a bill can be seen.
  function logItemVoid(l) {
    const summary = lineSummary([l]);
    addDoc(collection(db, "voidedBills"), {
      source: "item", ref: st.openId || "", reason: "Item removed from the bill", lines: summary, total: summary[0]?.total || 0,
      byName: session.name, byUid: session.uid, createdAt: serverTimestamp(),
    }).catch(() => {});
  }

  // Open bills, from the Bills page: the bill is loaded here, and the bill on the screen is kept open first.
  async function resumeBill(id) {
    try {
      const snap = await getDoc(doc(db, "openBills", id));
      if (!snap.exists()) return toast("That open bill is no longer there", "error");
      if (st.cart.size) await saveOpenBill();
      const b = snap.data();
      st.cart = new Map((b.lines || []).map((l) => [l.key, { ...l }]));
      st.billDisc = b.billDisc || null;
      st.customerId = b.customerId || "";
      st.splits = Array.isArray(b.splits) && b.splits.length ? b.splits.map((x) => ({ ...x })) : [{ key: b.pay || st.pay, amount: null }];
      st.pay = st.splits[0].key;
      st.openId = id;
      st.checkSeq = b.checkSeq || null;
      $("#p-customer").value = st.customerId;
      paintBill();
      paintGrid();
      toast("Open bill loaded", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  // Recharge, cash-in and cash-out. The operator or wallet comes from the admin's lists.
  function openServiceForm(type) {
    const def = SERVICE_TYPES[type];
    const providers = serviceProviders(type);
    if (!providers.length) {
      return alertBox({
        title: `No ${def.providerLabel.toLowerCase()}s yet`, tone: "warn",
        message: `Add ${def.providerLabel.toLowerCase()}s under Administration → Lists & payments, then come back here.`,
      });
    }
    const floatOf = (p) => money(floats[floatKey(type, p)] || 0);
    openModal(def.label, `
      <form id="svc-form" class="form-grid">
        <label class="span-2">${def.providerLabel}
          <select name="provider" required>${providers.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("")}</select>
        </label>
        <p class="muted small span-2" id="svc-float">${def.providerLabel} float: ${floatOf(providers[0])}</p>
        <label class="span-2">${esc(def.amountLabel)}<input name="amount" type="number" inputmode="decimal" min="1" step="0.01" required /></label>
        <label class="span-2">${def.phoneRequired ? "Mobile number to recharge" : "Customer wallet number (optional)"}
          <input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="01XXXXXXXXX" ${def.phoneRequired ? "required" : ""} />
        </label>
        <div class="svc-calc span-2" id="svc-calc" aria-live="polite"></div>
        <div class="form-actions span-2"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">${icon("plus")}<span>Add to bill</span></button></div>
      </form>`, (body, close) => {
      const form = body.querySelector("#svc-form");
      const calc = () => {
        const f = new FormData(form);
        const provider = String(f.get("provider"));
        body.querySelector("#svc-float").textContent = `${def.providerLabel} float: ${floatOf(provider)}`;
        const T = Number(f.get("amount")) || 0;
        if (!(T > 0)) { body.querySelector("#svc-calc").innerHTML = `<p class="muted small">Enter the amount to see the fee and the cash to take or give.</p>`; return; }
        const fee = calcFeePreview(type, T);
        const b = serviceBreakdown(type, T, fee);
        const rows = type === "cashout"
          ? [["Customer sends to wallet", money(T)], ["Shop gives customer cash", money(T)], ["Customer pays fee in cash", money(fee)], ["Cash drawer change", money(b.cashChange)]]
          : [["Customer gives cash", money(b.customerGives)], ["Sent from float", money(T)], ["Shop fee (income)", money(fee)]];
        body.querySelector("#svc-calc").innerHTML = `<div class="svc-rows">${rows.map(([l, v]) => `<div><span>${esc(l)}</span><strong>${esc(v)}</strong></div>`).join("")}</div>`;
      };
      form.addEventListener("input", calc);
      form.addEventListener("change", calc);
      body.querySelector("[data-cancel]").addEventListener("click", close);
      calc();
      onSubmit(form, async (e) => {
        e.preventDefault();
        const f = new FormData(e.target);
        const provider = String(f.get("provider"));
        try {
          addService(serviceLine({
            type, provider, amount: f.get("amount"), phone: String(f.get("phone") || ""),
            balance: floats[floatKey(type, provider)] || 0,
          }));
          close();
          toast(`${def.label} added to the bill`, "success");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  }

  const calcFeePreview = (type, T) => calcFee(type, T);

  $("#p-catwrap").addEventListener("click", (e) => {
    if (e.target.closest("[data-more]")) {
      st.moreOpen = !st.moreOpen;
      fitCats();
      return;
    }
    const b = e.target.closest("[data-kind]");
    if (!b) return;
    const { kind, key } = b.dataset;
    if (kind === "tab") { st.tab = key; st.sub = ""; }
    else if (kind === "cat") { st.cat = key; st.sub = ""; }
    else st.sub = key;
    st.moreOpen = false;
    paintGrid();
  });
  if (window.ResizeObserver) new ResizeObserver(() => fitCats()).observe($("#p-catwrap"));
  el.querySelectorAll("[data-svc]").forEach((b) => b.addEventListener("click", () => openServiceForm(b.dataset.svc)));
  $("#p-sort").addEventListener("change", (e) => {
    st.sort = e.target.value;
    paintGrid();
  });
  el.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => {
    st.view = b.dataset.view;
    el.querySelectorAll("[data-view]").forEach((x) => {
      const on = x.dataset.view === st.view;
      x.classList.toggle("active", on);
      x.setAttribute("aria-pressed", String(on));
    });
    paintGrid();
  }));
  // Quick actions at the bottom of the item list press the matching control in the bill panel.
  el.querySelectorAll("[data-proxy]").forEach((b) => b.addEventListener("click", () => {
    const target = el.querySelector(b.dataset.proxy);
    if (!target) return;
    if (target.tagName === "INPUT") target.focus();
    else target.click();
  }));
  $("#p-grid").addEventListener("click", (e) => {
    const b = e.target.closest("[data-add]");
    if (b && !b.classList.contains("is-out") && !b.closest(".is-out")) add(b.dataset.add);
  });
  $("#p-lines").addEventListener("click", (e) => {
    const o = e.target.closest("[data-open]");
    if (o) return openItem(o.dataset.open);
    const t = e.target.closest("[data-inc],[data-dec],[data-rm]");
    if (!t) return;
    if (t.dataset.inc) change(t.dataset.inc, 1);
    else if (t.dataset.dec) change(t.dataset.dec, -1);
    else removeLine(t.dataset.rm);
  });
  $("#p-lines").addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.unit) setUnit(t.dataset.unit, t.value);
    else if (t.dataset.price) setPrice(t.dataset.price, t.value);
  });
  $("#p-search").addEventListener("input", (e) => { st.q = e.target.value; paintGrid(); });
  $("#p-search").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const code = e.target.value.trim();
    if (!code) return;
    const hit = products.find((p) => p.barcode === code || p.sku === code);
    if (hit) {
      add(hit.id);
      st.q = "";
      e.target.value = "";
      paintGrid();
    } else {
      toast(`No product has the code ${code}`, "error");
    }
  });
  $("#p-customer").addEventListener("change", (e) => { st.customerId = e.target.value; });
  $("#p-disc")?.addEventListener("input", (e) => {
    st.disc = Math.min(100, Math.max(0, Number(e.target.value) || 0));
    paintBill();
  });
  // Discount: one dialog. Pick Check or Item, then the saved discounts and custom ones apply straight to the check.
  const DISC_ICON = {
    bill: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/></svg>',
    item: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>',
    pct: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 5 5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>',
    amt: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6M12 2v20"/></svg>',
  };
  function drawDiscountChooser(body, close) {
    body.innerHTML = `
      <div class="disc-choice">
        <button type="button" class="dc-opt" data-dc="bill"><span class="dc-ico">${DISC_ICON.bill}</span><span><strong>Check discount</strong><small>Applies to the whole check</small></span></button>
        <button type="button" class="dc-opt" data-dc="item"><span class="dc-ico">${DISC_ICON.item}</span><span><strong>Item discount</strong><small>Applies to one product you choose</small></span></button>
        <button type="button" class="dc-opt" data-dc="pct"><span class="dc-ico">${DISC_ICON.pct}</span><span><strong>Open % discount</strong><small>Type a percentage off the check</small></span></button>
        <button type="button" class="dc-opt" data-dc="amt"><span class="dc-ico">${DISC_ICON.amt}</span><span><strong>Open amount discount</strong><small>Type an amount off the check</small></span></button>
        ${st.billDisc ? `<button type="button" class="dc-opt" data-dc="clear"><span class="dc-ico">${DISC_ICON.amt}</span><span><strong>Remove check discount</strong><small>${esc(st.billDisc.name || "Discount")} · ${esc(discountText(st.billDisc))}</small></span></button>` : ""}
      </div>`;
    body.querySelector('[data-dc="clear"]')?.addEventListener("click", () => { st.billDisc = null; close(); paintBill(); paintGrid(); });
    const openCheck = (kind) => { close(); openCustomDiscount(kind, (d) => { st.billDisc = d; paintBill(); paintGrid(); }); };
    body.querySelector('[data-dc="pct"]').addEventListener("click", () => openCheck("pct"));
    body.querySelector('[data-dc="amt"]').addEventListener("click", () => openCheck("amt"));
    body.querySelector('[data-dc="bill"]').addEventListener("click", () => drawDiscountList(body, close, "bill"));
    body.querySelector('[data-dc="item"]').addEventListener("click", () => drawItemPicker(body, close));
  }
  function drawItemPicker(body, close) {
    const lines = cartLines().filter((l) => !isService(l));
    body.innerHTML = `
      <p class="muted small">Choose the product to discount.</p>
      <div class="disc-choice">${lines.length
        ? lines.map((l) => `<button type="button" class="dc-opt" data-line="${esc(l.key)}"><span class="dc-qty">${l.qty}</span><span><strong>${esc(l.name)}</strong><small>${esc(l.unit || "")} · ${money(l.price)} each</small></span></button>`).join("")
        : `<p class="muted small">Add a product first.</p>`}</div>
      <div class="form-actions"><button type="button" class="btn ghost" data-back>Back</button></div>`;
    body.querySelector("[data-back]").addEventListener("click", () => drawDiscountChooser(body, close));
    body.querySelectorAll("[data-line]").forEach((b) => b.addEventListener("click", () => drawDiscountList(body, close, "item", b.dataset.line)));
  }
  function drawDiscountList(body, close, scope, key) {
    const line = scope === "item" ? st.cart.get(key) : null;
    if (scope === "item" && !line) return drawItemPicker(body, close);
    const current = scope === "item" ? line.disc : st.billDisc;
    const list = presets.filter((d) => d.scope === scope);
    const setDisc = (disc) => {
      if (scope === "bill") st.billDisc = disc;
      else line.disc = disc;
      paintBill();
      paintGrid();
    };
    // Clearing asks nothing; applying a discount asks for its reason first.
    const apply = (disc) => {
      close();
      if (!disc) return setDisc(null);
      askDiscountReason(disc, (final) => setDisc(final));
    };
    body.innerHTML = `
      <div class="dl-wrap">
        ${scope === "item" ? `<div class="dl-item"><span class="bl-thumb">${byId[line.id]?.imageUrl ? `<img src="${esc(byId[line.id].imageUrl)}" alt="" />` : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 3.5 20.5 13.5a3.5 3.5 0 0 1-5 5L5.5 8.5a3.5 3.5 0 0 1 5-5z"/><path d="m8 8 8 8"/></svg>`}</span><div><strong>${esc(line.name)}</strong><small>${line.qty} × ${money(line.price)} = ${money(line.price * line.qty)}${line.disc ? ` · now ${esc(line.disc.name || "Discount")} ${esc(discountText(line.disc))}` : ""}</small></div></div>` : `<p class="muted small">Applies to the whole check.</p>`}
        <div class="disc-list">${list.length
          ? list.map((d) => `<button type="button" class="disc-row ${current?.presetId === d.id ? "active" : ""}" data-preset="${esc(d.id)}"><strong>${esc(d.name)}</strong><span>${esc(discountText(d))}</span></button>`).join("")
          : `<p class="muted small">No ${scope === "item" ? "item" : "check"} discounts yet. The administrator creates them.</p>`}</div>
        <h4 class="sec-title">Custom</h4>
        <form id="dl-open" class="disc-open-form">
          <select id="dl-kind" aria-label="Discount type"><option value="pct">Open %</option><option value="amt">Open amount</option></select>
          <input id="dl-val" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Value" required />
          <button type="submit" class="btn primary">Apply</button>
        </form>
        <div class="form-actions">
          <button type="button" class="btn ghost" data-back>Back</button>
          <button type="button" class="btn ghost" data-clear ${current ? "" : "disabled"}>Clear discount</button>
        </div>
      </div>`;
    body.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => {
      const d = list.find((x) => x.id === b.dataset.preset);
      if (d) apply({ presetId: d.id, name: d.name, mode: d.mode, value: Number(d.value) });
    }));
    body.querySelector("#dl-open").addEventListener("submit", (e) => {
      e.preventDefault();
      const isPct = body.querySelector("#dl-kind").value === "pct";
      const v = Number(body.querySelector("#dl-val").value);
      if (isPct && !(v > 0 && v <= 100)) return toast("Enter a percentage between 0 and 100", "error");
      if (!isPct && !(v > 0)) return toast("Enter an amount above 0", "error");
      apply({ name: isPct ? "Open %" : "Open amount", mode: isPct ? "pct" : "amt", value: isPct ? v : round2(v) });
    });
    body.querySelector("[data-clear]").addEventListener("click", () => apply(null));
    body.querySelector("[data-back]").addEventListener("click", () => scope === "item" ? drawItemPicker(body, close) : drawDiscountChooser(body, close));
  }
  function openDiscountChooser() {
    if (!st.cart.size) return toast("Add a product first", "error");
    openModal("Discount", "", (body, close) => drawDiscountChooser(body, close), { dialog: true });
  }
  $("#p-discbtn").addEventListener("click", async () => {
    await loadPresets();
    openDiscountChooser();
  });
  $("#p-hold").addEventListener("click", hold);
  // Retrieve Bill: the open bills, as a dialog on this screen.
  $("#p-held").addEventListener("click", () => openBillsModal("open"));
  $("#p-openbills").addEventListener("click", () => openBillsModal("open"));
  $("#p-closedbills").addEventListener("click", () => openBillsModal("closed"));
  $("#p-voidbills").addEventListener("click", () => openBillsModal("void"));
  function openBillsModal(key) {
    const titles = { open: "Open bills", closed: "Closed bills", void: "Void" };
    openModal(titles[key], `<div class="bills-modal"></div>`, (mb, close) => {
      billTab(key)(mb.querySelector(".bills-modal"), {
        close,
        resume: async (id) => { close(); await resumeBill(id); },
      });
    }, { dialog: true });
  }
  $("#p-clear").addEventListener("click", voidBill);
  onAction($("#p-charge"), charge);
  $("#p-totals").addEventListener("click", (e) => {
    if (!e.target.closest("[data-clear-bill]")) return;
    st.billDisc = null;
    paintBill();
    paintGrid();
  });
  $("#p-mobile-btn").addEventListener("click", () => {
    $("#p-bill").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // Keyboard: F2 search, F4 charge, F8 hold. Ignored while a dialog is open or this page is gone.
  const onKey = (e) => {
    if (!el.isConnected) return document.removeEventListener("keydown", onKey);
    if (document.getElementById("modal-root")?.children.length) return;
    if (e.key === "F2") { e.preventDefault(); $("#p-search").focus(); }
    else if (e.key === "F4") { e.preventDefault(); charge(); }
    else if (e.key === "F8") { e.preventDefault(); hold(); }
  };
  document.addEventListener("keydown", onKey);

  // Payments: each row is a method and an amount. A new bill pays the full amount by one method; the amount can be changed,
  // and another method can be added for the rest. Cash can give more than is due: the extra is change.
  const defaultPayKey = () => methods.find((m) => !m.credit)?.key || methods[0]?.key || "cash";
  const payableMethods = () => methods.filter((m) => !m.credit || creditOk);
  function resetSplits(key) {
    st.splits = [{ key, amount: null }];
    st.pay = key;
  }
  function planPayments(t) {
    const due = round2(t.collect);
    if (!(due > 0)) {
      const one = { method: paymentMethod(st.splits[0].key), given: null, applied: due, change: 0 };
      return { items: [one], rows: [one], remaining: 0, cashGiven: 0, change: 0, error: null };
    }
    let remaining = due, cashGiven = 0, change = 0, error = null;
    const items = st.splits.map((row) => {
      const m = paymentMethod(row.key);
      const given = row.amount == null ? remaining : round2(Math.max(0, Number(row.amount) || 0));
      let applied, rowChange = 0;
      if (m.key === "cash") {
        applied = round2(Math.min(given, remaining));
        rowChange = round2(Math.max(0, given - applied));
        cashGiven = round2(cashGiven + given);
        change = round2(change + rowChange);
      } else {
        if (given > remaining + 0.005 && !error) error = `${m.label} is more than the ${money(remaining)} still to collect`;
        applied = round2(Math.min(given, remaining));
      }
      remaining = round2(remaining - applied);
      return { method: m, given, applied, change: rowChange };
    });
    if (!error && remaining > 0.005) error = `Still to collect ${money(remaining)}. Add another payment method.`;
    const rows = items.filter((it) => it.given > 0);
    if (!rows.length) rows.push(items[0]);
    return { items, rows, remaining, cashGiven, change, error };
  }
  function paintSplitSum(t, plan) {
    const el = $("#p-split-sum");
    if (!el) return;
    if (plan.error) { el.className = "split-sum warn"; el.textContent = plan.error; return; }
    el.className = "split-sum ok";
    el.textContent = plan.change > 0 ? `Change to return ${money(plan.change)}` : `Total ${money(round2(t.collect))} · fully paid`;
  }
  // Draws the payment tiles and, when there is something to collect, the payment rows.
  function paintPayUI(t) {
    const payable = payableMethods();
    const active = st.splits[0]?.key;
    const single = st.splits.length === 1;
    $("#p-tiles").innerHTML = payable.map((m) => `<button type="button" class="pay-tile pt-${esc(payBrand(m))} ${single && m.key === active ? "active" : ""}" data-pay="${esc(m.key)}" aria-pressed="${single && m.key === active}">${payIcon(payBrand(m))}<span>${esc(m.label)}</span></button>`).join("");
    const box = $("#p-splits");
    if (!(t.collect > 0)) { box.hidden = true; box.innerHTML = ""; return; }
    const plan = planPayments(t);
    box.hidden = false;
    const canAdd = st.splits.length < payable.length;
    box.innerHTML = `
      <div class="split-list">
        ${st.splits.map((row, i) => {
          const shown = row.amount == null ? (plan.items[i]?.given ?? 0) : row.amount;
          return `<div class="split-row">
            <select data-row-method="${i}" aria-label="Payment method">${payable.map((x) => `<option value="${esc(x.key)}" ${x.key === row.key ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select>
            <input type="number" inputmode="decimal" min="0" step="0.01" data-row-amount="${i}" value="${esc(round2(shown))}" aria-label="Amount" />
            ${i > 0 ? `<button type="button" class="icon-btn sm" data-row-remove="${i}" aria-label="Remove payment" title="Remove">${icon("x")}</button>` : `<span class="split-spacer"></span>`}
          </div>`;
        }).join("")}
      </div>
      <div class="split-foot">
        <span id="p-split-sum"></span>
        ${canAdd ? `<button type="button" class="btn ghost sm" data-add-pay>${icon("plus")}<span>Add payment method</span></button>` : ""}
      </div>`;
    paintSplitSum(t, plan);
  }
  $("#p-tiles").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pay]");
    if (!b) return;
    resetSplits(b.dataset.pay);
    paintBill();
    if (b.dataset.pay === "cash") openCashModal();
  });
  $("#p-splits").addEventListener("click", (e) => {
    if (e.target.closest("[data-add-pay]")) {
      // Rows keep the amounts they show, and the new row takes what is still to collect.
      const plan = planPayments(billTotals(cartLines()));
      st.splits = st.splits.map((x, i) => ({ ...x, amount: plan.items[i]?.given ?? x.amount }));
      const used = new Set(st.splits.map((x) => x.key));
      const next = (payableMethods().find((m) => !used.has(m.key)) || payableMethods()[0]).key;
      st.splits.push({ key: next, amount: null });
      return paintBill();
    }
    const rm = e.target.closest("[data-row-remove]");
    if (rm) {
      st.splits.splice(Number(rm.dataset.rowRemove), 1);
      if (!st.splits.length) resetSplits(defaultPayKey());
      st.pay = st.splits[0].key;
      paintBill();
    }
  });
  $("#p-splits").addEventListener("change", (e) => {
    const sel = e.target.closest("[data-row-method]");
    if (sel) { st.splits[Number(sel.dataset.rowMethod)].key = sel.value; st.pay = st.splits[0].key; return paintBill(); }
    const amt = e.target.closest("[data-row-amount]");
    if (amt) { st.splits[Number(amt.dataset.rowAmount)].amount = amt.value === "" ? null : Number(amt.value); paintBill(); }
  });
  // While an amount is typed, only the summary is updated, so the field keeps its focus.
  $("#p-splits").addEventListener("input", (e) => {
    const amt = e.target.closest("[data-row-amount]");
    if (!amt) return;
    st.splits[Number(amt.dataset.rowAmount)].amount = amt.value === "" ? null : Number(amt.value);
    const t = billTotals(cartLines());
    paintSplitSum(t, planPayments(t));
  });

  async function charge() {
    if (!openShift) return toast("Open a cash shift before you take payment.", "error");
    if (!st.cart.size) return toast("The bill is empty. Add a product first.", "error");
    const lines = cartLines();
    const hasServices = lines.some(isService);
    const low = lines.find((l) => !isService(l) && l.price < l.minPrice - 0.005);
    if (low) return toast(`${low.name} can not be sold below ${money(low.minPrice)} per ${low.unit}`, "error");
    const t = billTotals(lines);
    const plan = planPayments(t);
    if (plan.error) return toast(plan.error, "error");
    const payRows = plan.rows;
    const method = payRows[0].method;
    if (payRows.some((r) => r.method.credit)) {
      if (payRows.length > 1) return toast("An on-account payment must be the only payment", "error");
      if (!st.customerId) return toast("Choose a customer for an on-account sale", "error");
      if (hasServices) return toast("Recharge and wallet services must be paid now, not on account", "error");
    }
    if (hasServices && payRows.length > 1) return toast("A bill with services takes one payment method", "error");
    const tendered = plan.cashGiven > 0 ? plan.cashGiven : null;
    const changeDue = plan.change;
    // The server checks every line's price against the price list in the database before anything is saved.
    // This needs a connection, so a sale cannot be saved offline until the prices can be checked.
    try {
      await post("/api/till", {
        action: "quote",
        lines: lines.map((l) => ({ kind: l.kind, id: l.id, name: l.name, unit: l.unit, unitKey: l.unitKey, qty: l.qty, listPrice: l.listPrice, price: l.price })),
      }, { secure: true });
    } catch (err) {
      return toast(navigator.onLine ? err.message : "You are offline. Connect to the internet to check prices before saving a sale.", "error");
    }
    // A discount above the cashier limit needs an administrator to approve it first.
    let approvalId = null;
    const storedPct = Math.ceil((t.goods.effectivePct || 0) * 100) / 100;
    if (storedPct > settings.maxDiscountPct) {
      try { approvalId = await askDiscountApproval(storedPct); } catch (err) { return toast(err.message, "error"); }
    }
    const btn = $("#p-charge");
    btn.disabled = true;
    btn.classList.add("loading");
    try {
      const customer = customers.find((c) => c.id === st.customerId) || null;
      const sale = await postWithVoucher(() => completeSale({ lines, billDisc: st.billDisc, payments: payRows, customer, tendered, changeDue, approvalId, checkSeq: st.checkSeq }), (r) => r.jvNo);
      await audit("sale", { invoiceNo: sale.invoiceNo, total: sale.total, payment: method.key, services: sale.serviceCount });
      // Cash drawer and USB receipt printer, if set up. Runs in the background and never blocks the sale.
      const cashApplied = payRows.filter((r) => r.method?.key === "cash").reduce((s, r) => s + (Number(r.applied) || 0), 0);
      afterSaleHardware({ ...sale, tendered, change: changeDue }, cashApplied).catch(() => {});
      for (const l of lines) if (!isService(l)) byId[l.id].stock = (Number(byId[l.id].stock) || 0) - l.pieces;
      Object.assign(floats, sale.floatBalances || {});
      if (st.openId) { await quietWrites.deleteDoc(doc(db, "openBills", st.openId)).catch(() => {}); st.openId = null; }
      // Automatic WhatsApp receipt (only when WhatsApp is active and the receipt is set to Automatic). Never blocks the sale.
      autoSendReceipt({
        invoiceNo: sale.invoiceNo, date: todayISO(), total: sale.total, items: sale.lines,
        customerId: customer?.id || null, paymentLabel: payRows.map((p) => p.method?.label).filter(Boolean).join(" + "),
      });
      afterSale(lines, sale);
      clearBill();
      paintGrid();
      if (sale.priceExtra > 0) {
        toast(`Sale saved. Price increases added ${money(sale.priceExtra)}.`, "success");
      }
      showReceipt(sale);
    } catch (err) {
      console.error(err);
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.classList.remove("loading");
    }
  }

  // Alerts after a sale: out of stock, low stock, and a wallet float that has run low. Once per item per day.
  function afterSale(lines, sale) {
    const today = todayISO();
    const inv = rolesWith("inventory");
    for (const l of lines) {
      if (isService(l)) continue;
      const p = byId[l.id];
      const stock = Number(p.stock) || 0;
      if (stock <= 0) notifyOnce(`out-${l.id}-${today}`, { roleKeys: inv, kind: "stock", title: `Out of stock: ${p.name}`, body: "Reorder now.", link: "inventory" });
      else if ((Number(p.reorderLevel) || 0) > 0 && stock <= Number(p.reorderLevel)) {
        notifyOnce(`low-${l.id}-${today}`, { roleKeys: inv, kind: "stock", title: `Low stock: ${p.name}`, body: `${stock} left, reorder level ${p.reorderLevel}.`, link: "inventory" });
      }
    }
    const warn = Number(settings.floatWarnAmount ?? 1000);
    for (const [k, b] of Object.entries(sale.floatBalances || {})) {
      if (b < warn) {
        notifyOnce(`float-${k}-${today}`, {
          roleKeys: rolesWith("accounting"), kind: "float", title: `Float running low: ${k.replace(/_/g, " ")}`,
          body: `Balance ${money(b)}. Top it up in Accounting.`, link: "accounting",
        });
      }
    }
  }

  function showReceipt(sale) {
    const rows = sale.lines.map((l) => `
      <tr><td>${esc(l.name)}<small>${l.service ? esc(l.service) : `${l.qty} ${esc(l.unit || "")} × ${money(l.price)}${l.price > l.listPrice ? ` (list ${money(l.listPrice)})` : ""}`}</small></td><td class="r">${money(l.lineTotal)}</td></tr>`).join("");
    openModal(`Invoice ${sale.invoiceNo}`, `
      <div class="receipt print-area">
        <div class="r-head">
          <div class="r-check">${icon("check")}</div>
          <strong>${esc(settings.shopName)}</strong>
          <small>${esc(settings.shopAddress || "")}</small>
          ${settings.taxNumber ? `<small>Tax no. ${esc(settings.taxNumber)}</small>` : ""}
          <small>${new Date().toLocaleString([], { hourCycle: "h23" })}</small>
        </div>
        <table class="r-table"><tbody>${rows}</tbody></table>
        <div class="r-totals">
          <div><span>Subtotal</span><span>${money(sale.subtotal)}</span></div>
          <div><span>Discount</span><span>− ${money(sale.discount)}</span></div>
          ${sale.priceExtra > 0 ? `<div><span>Price increases</span><span>+ ${money(sale.priceExtra)}</span></div>` : ""}
          <div><span>VAT</span><span>${money(sale.vat)}</span></div>
          ${sale.fees > 0 ? `<div><span>Service fees</span><span>${money(sale.fees)}</span></div>` : ""}
          <div class="grand"><span>Total</span><span>${money(sale.total)}</span></div>
          ${sale.transfersIn ? `<div><span>Sent to wallets / operators</span><span>${money(sale.transfersIn)}</span></div>` : ""}
          ${sale.transfersOut ? `<div><span>Cash-out paid to customer</span><span>${money(sale.transfersOut)}</span></div>` : ""}
          <div class="grand"><span>${sale.collect >= 0 ? "Collected" : "Paid to customer"}</span><span>${money(Math.abs(sale.collect))}</span></div>
          <div><span>Paid by</span><span>${esc(sale.paymentLabel)}</span></div>
          ${sale.tendered != null ? `<div><span>Cash received</span><span>${money(sale.tendered)}</span></div><div><span>Change</span><span>${money(Math.max(0, sale.change))}</span></div>` : ""}
        </div>
        <p class="r-foot">${esc(settings.receiptFooter || "")}</p>
      </div>
      <div class="form-actions">
        <button class="btn ghost" type="button" data-print-choose>${icon("print")}<span>Print…</span></button>
        <button class="btn primary" type="button" data-done>${icon("check")}<span>New sale</span></button>
      </div>`, (body, close) => {
      body.querySelector("[data-print-choose]").addEventListener("click", () => choosePrint(sale));
      body.querySelector("[data-done]").addEventListener("click", close);
    });
  }

  paintCats();
  paintGrid();
  paintBill();
  const resumeId = takeResumeBill();
  if (resumeId) resumeBill(resumeId);
}

// Asks an administrator to approve a discount. The server checks their password and returns a short-lived approval.
function askDiscountApproval(pct) {
  return new Promise((resolve, reject) => {
    openModal("Manager approval needed", `
      <p class="muted small">This discount (${pct}%) is above the limit for cashiers (${settings.maxDiscountPct}%). An administrator must approve it with their own email and password.</p>
      <form id="da-form" class="form-grid">
        <label class="span-2">Administrator email<input name="email" type="email" autocomplete="off" required /></label>
        <label class="span-2">Administrator password<input name="password" type="password" autocomplete="off" required /></label>
        <div class="form-actions span-2">
          <button class="btn ghost" type="button" id="da-cancel">Cancel</button>
          <button class="btn primary" type="submit">Approve</button>
        </div>
      </form>`, (host, close) => {
      const form = host.querySelector("#da-form");
      host.querySelector("#da-cancel").addEventListener("click", () => { close(); reject(new Error("Discount cancelled.")); });
      onSubmit(form, async (e) => {
        e.preventDefault();
        const f = new FormData(form);
        try {
          const r = await post("/api/till", { action: "discount-approval", discountPct: pct, approverEmail: f.get("email"), approverPassword: f.get("password") }, { secure: true });
          close();
          toast(`Discount approved by ${r.approvedBy}`, "success");
          resolve(r.approvalId);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    });
  });
}

/* Runs the whole sale atomically: stock in pieces (FEFO batches), lowest-price check, service fees and transfers,
   invoice number, one balanced journal, customer balance. */
async function completeSale({ lines, billDisc = null, payments, customer, tendered = null, changeDue = 0, approvalId = null, checkSeq = null }) {
  const method = payments[0].method;
  const today = todayISO();
  const productLines = lines.filter((l) => l.kind !== "service");
  const serviceLines = lines.filter((l) => l.kind === "service");
  const candidateIds = {};
  for (const l of productLines) {
    const snap = await getDocs(query(collection(db, "batches"), where("productId", "==", l.id)));
    candidateIds[l.id] = snap.docs.map((d) => d.id);
  }

  const saleRef = doc(collection(db, "sales"));
  const journalRef = doc(collection(db, "journal"));
  const counterRef = doc(db, "counters", "main");

  return runTransaction(db, async (tx) => {
    const counter = await tx.get(counterRef);
    // A manager approval covers one sale only. It is read here, before any write, and marked used in this same transaction.
    const approvalRef = approvalId ? doc(db, "approvals", approvalId) : null;
    const approvalSnap = approvalRef ? await tx.get(approvalRef) : null;
    if (approvalRef && (!approvalSnap.exists() || approvalSnap.data().usedAt)) {
      throw new Error("This discount approval was already used or is no longer valid. Ask for a new approval.");
    }
    for (const p of payments) {
      const payAcc = await tx.get(doc(db, "accounts", p.method.account));
      if (payAcc.exists() && !isPostable(payAcc.data())) throw new Error(`The payment account for ${p.method.label} is ${payAcc.data().status}. Make it active in Chart of accounts first.`);
    }
    // The next check number: after the last one used, or the starting number the administrator set, whichever is higher.
    // The number shown on the check is kept when it is still free; if another sale has taken it, the next free number is used.
    const seq = Math.max(((counter.exists() && counter.data().sale) || 0) + 1, Math.max(1, Math.floor(Number(settings.invoiceStart)) || 1), checkSeq || 0);

    const priced = [];
    // A product or batch can appear on more than one line (the same item in two units). Every line works on the
    // stock left by the lines before it, and the final figures are written once, so no change is lost.
    const liveProducts = {};
    const liveBatches = {};
    let cogs = 0;
    const productWrites = [];
    const batchWrites = [];

    for (const l of productLines) {
      const pRef = doc(db, "products", l.id);
      if (!liveProducts[l.id]) {
        const pSnap = await tx.get(pRef);
        if (!pSnap.exists()) throw new Error(`"${l.name}" no longer exists`);
        liveProducts[l.id] = { ref: pRef, data: pSnap.data(), stock: Number(pSnap.data().stock) || 0 };
      }
      const p = liveProducts[l.id].data;
      const u = unitByKey(p, l.unitKey);
      const pieces = toPieces(u, l.qty);
      const available = liveProducts[l.id].stock;
      if (available < pieces) throw new Error(`Only ${available} ${baseName(p)} of ${p.name} left in stock`);
      liveProducts[l.id].stock -= pieces;
      if (l.price < u.minPrice - 0.005) throw new Error(`${p.name} can not be sold below ${money(u.minPrice)} per ${u.name}`);

      const batches = [];
      for (const bid of candidateIds[l.id]) {
        if (!liveBatches[bid]) {
          const bs = await tx.get(doc(db, "batches", bid));
          if (!bs.exists()) continue;
          liveBatches[bid] = { ref: doc(db, "batches", bid), data: bs.data(), remaining: Number(bs.data().remaining) || 0, changed: false };
        }
        batches.push({ id: bid, ...liveBatches[bid].data, remaining: liveBatches[bid].remaining });
      }
      const plan = allocateFEFO(batches, pieces);
      let lineCogs = 0;
      for (const step of plan) {
        const b = batches.find((x) => x.id === step.id);
        liveBatches[step.id].remaining -= step.take;
        liveBatches[step.id].changed = true;
        lineCogs += step.take * (Number(b.cost) || 0);
      }
      lineCogs = round2(lineCogs);
      cogs += lineCogs;
      priced.push({
        ...l, name: p.name, unit: u.name, size: u.size, pieces,
        listPrice: u.price, price: l.price, vatRate: Number(p.vatRate) || 0, minPrice: u.minPrice,
        disc: l.disc || null, costPrice: Number(p.costPrice) || 0, cogs: lineCogs, kind: "product",
        batches: plan.map((step) => ({ id: step.id, pieces: step.take, cost: Number(batches.find((x) => x.id === step.id)?.cost) || 0 })),
      });
    }

    for (const st of Object.values(liveProducts)) productWrites.push({ ref: st.ref, stock: st.stock });
    for (const st of Object.values(liveBatches)) if (st.changed) batchWrites.push({ ref: st.ref, remaining: st.remaining });

    // Services: fee is revenue, transfer moves through the wallet or operator float.
    const services = serviceLines.map((l) => {
      const fee = round2(l.price * l.qty);
      return {
        kind: "service", serviceType: l.serviceType, provider: l.provider, phone: l.phone || "",
        transfer: round2(l.transfer), name: l.name, unit: "service", size: 1, pieces: 0, qty: 1,
        listPrice: fee, price: fee, vatRate: 0, costPrice: 0, cogs: 0, fee,
      };
    });
    // Float balances are read and checked here, before any write, so a sale can never send more than the float holds.
    const floatBalances = {};
    for (const v of services) {
      const k = floatKey(v.serviceType, v.provider);
      if (!(k in floatBalances)) {
        const fs = await tx.get(doc(db, "floats", k));
        floatBalances[k] = fs.exists() ? Number(fs.data().balance) || 0 : 0;
      }
      floatBalances[k] = applyFloat(v.serviceType, floatBalances[k], v.transfer, v.provider);
      v.floatAfter = floatBalances[k];
      v.floatKey = k;
    }

    // An on-account sale is read against the customer's credit limit (0 means no limit) before any write.
    let creditCustomer = null;
    if (method.credit && customer) {
      const cs = await tx.get(doc(db, "customers", customer.id));
      creditCustomer = cs.exists() ? cs.data() : null;
    }
    const goods = calcTotals(priced, 0, billDisc);
    // Each line's price after its own and the shared bill discount must still reach the lowest price.
    for (const gl of goods.lines) {
      if (gl.kind === "service") continue;
      if (gl.lineNet < gl.minPrice * gl.qty - 0.01) throw new Error(`${gl.name} can not be sold below ${money(gl.minPrice)} per ${gl.unit} after the discount`);
    }
    const storedPct = Math.ceil((goods.effectivePct || 0) * 100) / 100;
    const feesTotal = round2(services.reduce((s, v) => s + v.fee, 0));
    const transfersIn = round2(services.filter((v) => v.serviceType === "cashin" || v.serviceType === "recharge").reduce((s, v) => s + v.transfer, 0));
    const transfersOut = round2(services.filter((v) => v.serviceType === "cashout").reduce((s, v) => s + v.transfer, 0));
    const saleTotal = round2(goods.total + feesTotal);
    const saleNet = round2(goods.net + feesTotal);
    if (creditCustomer) {
      const limit = Number(creditCustomer.creditLimit) || 0;
      const owed = round2((Number(creditCustomer.balance) || 0) + saleTotal);
      if (limit > 0 && owed > limit + 0.005) throw new Error(`${customer.name} would go over the credit limit of ${money(limit)} (owed ${money(owed)} with this sale). Take a payment first, or raise the limit.`);
    }
    const collect = round2(saleTotal + transfersIn - transfersOut);
    const cogsTotal = round2(cogs);
    const priceExtra = round2(priced.reduce((s, l) => s + Math.max(0, l.price - l.listPrice) * l.qty, 0));
    const invoiceNo = `${settings.invoicePrefix || "INV"}-${String(seq).padStart(6, "0")}`;
    const paid = collect >= 0 ? tendered : null;

    // The payments already add up to what the customer pays (goods, fees and the cash-in / cash-out amounts).
    // Each payment's account is debited with its own amount, so the service lines post only their non-cash side.
    const paidTotal = round2(payments.reduce((s, p) => s + p.applied, 0));
    if (Math.abs(paidTotal - collect) > 0.005) throw new Error(`The payments (${money(paidTotal)}) do not match the amount due (${money(collect)}). Check the payments and try again.`);
    const journalLines = [
      ...payments.map((p) => ({ account: p.method.account, debit: p.applied })),
      { account: ACCOUNTS.SALES, credit: goods.net },
      { account: ACCOUNTS.VAT_PAYABLE, credit: goods.vat },
      { account: ACCOUNTS.COGS, debit: cogsTotal },
      { account: ACCOUNTS.INVENTORY, credit: cogsTotal },
      ...services.flatMap((v) => serviceJournalLines(v.serviceType, v.transfer, v.fee, method.account).filter((l) => l.account !== method.account)),
    ];
    const journal = buildJournal({
      date: today,
      memo: `Sale ${invoiceNo} (${payments.map((p) => p.method.label).join(" + ")})${services.length ? ` + ${services.length} service${services.length === 1 ? "" : "s"}` : ""}`,
      ref: invoiceNo,
      lines: journalLines,
    });

    const jvNo = await reserveJv(tx);
    tx.set(counterRef, { sale: seq }, { merge: true });
    Object.entries(floatBalances).forEach(([k, b]) => tx.set(doc(db, "floats", k), { balance: b, updatedAt: serverTimestamp() }, { merge: true }));
    productWrites.forEach((w) => tx.update(w.ref, { stock: w.stock, updatedAt: serverTimestamp() }));
    batchWrites.forEach((w) => tx.update(w.ref, { remaining: w.remaining }));
    if (method.credit) tx.update(doc(db, "customers", customer.id), { balance: increment(saleTotal) });
    writeVoucher(tx, journalRef, journal, jvNo, "sale");
    if (approvalRef) tx.update(approvalRef, { usedAt: serverTimestamp(), usedBySale: saleRef.id });

    const items = [
      ...goods.lines.map((l) => ({
        productId: l.id, name: l.name, unit: l.unit, unitSize: l.size, qty: l.qty, pieces: l.pieces,
        price: l.price, listPrice: l.listPrice, priceExtra: round2(Math.max(0, l.price - l.listPrice) * l.qty),
        vatRate: l.vatRate, costPrice: l.costPrice, cogs: l.cogs, batches: l.batches || [],
        lineNet: l.lineNet, lineVat: l.lineVat, lineTotal: l.lineTotal, kind: "product",
        gross: l.gross, itemDiscount: l.disc || null, itemDiscountAmount: l.itemDiscount || 0, billDiscountAmount: l.billDiscount || 0, lineDiscount: l.lineDisc || 0,
      })),
      ...services.map((v) => ({
        kind: "service", serviceType: v.serviceType, provider: v.provider, phone: v.phone, transfer: v.transfer,
        name: v.name, unit: "service", qty: 1, pieces: 0, price: v.fee, listPrice: v.fee, priceExtra: 0,
        vatRate: 0, costPrice: 0, cogs: 0, lineNet: v.fee, lineVat: 0, lineTotal: v.fee, productId: null,
        floatKey: v.floatKey, floatAfter: v.floatAfter,
      })),
    ];
    tx.set(saleRef, {
      invoiceNo, date: today,
      customerId: customer?.id || null,
      customerName: customer?.name || "Walk-in",
      branch: session.branch || settings.shopName || "",
      items,
      subtotal: goods.subtotal, discount: goods.discount, discountPct: storedPct,
      billDiscount: billDisc ? { name: billDisc.name || "", mode: billDisc.mode, value: Number(billDisc.value) || 0, reference: billDisc.reference || "" } : null,
      net: saleNet, vat: goods.vat, total: saleTotal, cogs: cogsTotal, priceExtra,
      serviceFees: feesTotal, serviceCount: services.length, transfersIn, transfersOut, collect,
      payment: method.key, paymentLabel: payments.map((p) => p.method.label).join(" + "),
      payments: payments.map((p) => ({ key: p.method.key, label: p.method.label, amount: p.applied, given: p.given, account: p.method.account })),
      tendered: paid, change: paid === null ? null : changeDue,
      cashier: session.name, cashierUid: session.uid, journalId: journalRef.id,
      paymentAccount: method.account, approvalId: approvalId || null,
      createdAt: serverTimestamp(),
    });

    return {
      id: saleRef.id, invoiceNo, jvNo,
      subtotal: goods.subtotal, discount: goods.discount, net: saleNet, vat: goods.vat, total: saleTotal,
      fees: feesTotal, transfersIn, transfersOut, collect, serviceCount: services.length,
      lines: [
        ...goods.lines.map((l) => ({ ...l, service: "" })),
        ...services.map((v) => ({
          name: v.name, qty: 1, unit: "service", price: v.fee, listPrice: v.fee, lineTotal: v.fee,
          service: v.transfer ? `${v.serviceType === "cashout" ? "Cash-out" : v.serviceType === "cashin" ? "Cash-in" : "Recharge"} amount ${v.transfer}${v.phone ? ` · ${v.phone}` : ""}` : "",
        })),
      ],
      paymentLabel: method.label, customerName: customer?.name || "Walk-in", floatBalances,
      tendered: paid, change: paid === null ? null : changeDue, priceExtra,
    };
  });
}
