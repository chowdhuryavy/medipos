// Search tab: one box that finds accounts, recent vouchers and segment codes. Read-only.
import { esc, money, icon, todayISO } from "../core.js";
import { showVoucher } from "../journal.js";
import { loadAccounts, loadSegmentList, journalBetween } from "./shared.js";

export async function viewSearch(body, go) {
  const [accounts, segments] = await Promise.all([loadAccounts(), loadSegmentList()]);
  const yearFrom = `${todayISO().slice(0, 4)}-01-01`;
  const vouchers = await journalBetween(yearFrom, todayISO(), 2000).catch(() => []);
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Search accounting</h3></div>
      <div class="search-box">${icon("search")}<input type="search" id="sr-q" placeholder="Account, code, JV number, narration, reference or segment" aria-label="Search accounting" autofocus /></div>
      <p class="muted small" id="sr-info">Vouchers from this year are searched.</p>
      <div id="sr-out"></div>
    </section>`;

  const draw = () => {
    const q = body.querySelector("#sr-q").value.trim().toLowerCase();
    const out = body.querySelector("#sr-out");
    if (!q) { out.innerHTML = ""; body.querySelector("#sr-info").textContent = "Vouchers from this year are searched."; return; }
    const accs = accounts.filter((a) => `${a.code} ${a.name}`.toLowerCase().includes(q)).slice(0, 15);
    const segs = segments.filter((s) => `${s.id} ${s.name || ""}`.toLowerCase().includes(q)).slice(0, 15);
    const jvs = vouchers.filter((v) => [v.jvNo, v.memo, v.ref, ...(v.lines || []).map((l) => l.account)]
      .some((x) => String(x || "").toLowerCase().includes(q))).slice(0, 25);
    body.querySelector("#sr-info").textContent = `${accs.length} account(s), ${jvs.length} voucher(s), ${segs.length} segment(s).`;
    out.innerHTML = `
      ${accs.length ? `<h4>Accounts</h4><ul class="sr-list">${accs.map((a) => `<li><span><strong>${esc(a.code)}</strong> ${esc(a.name)}</span><button class="btn ghost sm" data-ledger="${esc(a.code)}" type="button">Go to ledger</button></li>`).join("")}</ul>` : ""}
      ${jvs.length ? `<h4>Vouchers</h4><ul class="sr-list">${jvs.map((v) => `<li><span><strong>${esc(v.jvNo || "—")}</strong> ${esc(v.date)} · ${esc(v.memo || "")} · ${money(v.debit)}</span><button class="btn ghost sm" data-jv="${esc(v.jvNo || "")}" type="button">Open</button></li>`).join("")}</ul>` : ""}
      ${segs.length ? `<h4>Segments</h4><ul class="sr-list">${segs.map((s) => `<li><span><strong>${esc(s.id)}</strong> ${esc(s.name || "")} <span class="muted small">${Number(s.level) === 0 ? "T0 department" : "T1 sub-segment"}</span></span><button class="btn ghost sm" data-go="segments" type="button">Open</button></li>`).join("")}</ul>` : ""}
      ${!accs.length && !jvs.length && !segs.length ? `<p class="muted">Nothing matches "${esc(q)}".</p>` : ""}`;
  };

  body.querySelector("#sr-q").addEventListener("input", draw);
  body.querySelector("#sr-out").addEventListener("click", (e) => {
    const jv = e.target.closest("[data-jv]");
    if (jv && jv.dataset.jv) return showVoucher(jv.dataset.jv);
    const seg = e.target.closest("[data-go]");
    if (seg) return go(seg.dataset.go);
    const acc = e.target.closest("[data-ledger]");
    if (acc) return go("ledger");
  });
}
