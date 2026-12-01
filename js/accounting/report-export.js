// Export tab: the trial balance and the journal register for a date range, as an Excel workbook or a PDF pack.
import { todayISO, monthStartISO, money, settings, toast, round2 } from "../core.js";
import { toXlsx, toPdf } from "../export-files.js";
import { shopNameFull, branding } from "../branding.js";
import { journalBetween, loadAccounts, downloadBytes } from "./shared.js";

export async function viewExport(body) {
  body.innerHTML = `
    <section class="card">
      <div class="toolbar wrap"><h3>Export pack</h3></div>
      <p class="muted small">Builds the trial balance and the journal register for the range as one Excel workbook, or as a PDF with the shop name and brand colour.</p>
      <div class="filter-row">
        <label class="inline">From<input type="date" id="ex-from" value="${monthStartISO()}" /></label>
        <label class="inline">To<input type="date" id="ex-to" value="${todayISO()}" /></label>
        <button class="btn ghost sm" id="ex-xlsx" type="button">Excel (.xlsx)</button>
        <button class="btn primary sm" id="ex-pdf" type="button">PDF</button>
      </div>
      <div id="ex-status" class="muted small"></div>
    </section>`;

  const build = async () => {
    const from = body.querySelector("#ex-from").value || "0000-01-01";
    const to = body.querySelector("#ex-to").value || todayISO();
    body.querySelector("#ex-status").textContent = "Building…";
    const [accounts, vouchers] = await Promise.all([loadAccounts(), journalBetween(from, to)]);
    const name = new Map(accounts.map((a) => [a.code, a.name]));
    const tbTotals = new Map();
    const register = [];
    let dr = 0, cr = 0;
    for (const v of vouchers) for (const l of v.lines || []) {
      const debit = Number(l.debit) || 0, credit = Number(l.credit) || 0;
      const t = tbTotals.get(l.account) || { debit: 0, credit: 0 };
      t.debit += debit; t.credit += credit; tbTotals.set(l.account, t);
      dr += debit; cr += credit;
      register.push([v.jvNo || "", v.date, v.memo || "", v.ref || "", l.account, name.get(l.account) || "", debit || "", credit || ""]);
    }
    const tb = [...tbTotals.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([code, t]) => {
      const net = round2(t.debit - t.credit);
      return [code, name.get(code) || "", net > 0 ? net : "", net < 0 ? -net : ""];
    });
    const sections = [
      { title: "Trial balance", headers: ["Code", "Account", "Debit", "Credit"], rows: tb, numeric: [2, 3] },
      { title: "Journal register", headers: ["JV no.", "Date", "Narration", "Ref", "Account", "Account name", "Debit", "Credit"], rows: register, numeric: [6, 7], sheetName: "Journal" },
    ];
    return { from, to, sections, dr, cr };
  };

  const brand = () => ({ shop: shopNameFull(settings), color: branding.brandColor || "#0f766e", logo: branding.logoUrl || "" });
  const fileBase = (from, to) => `journal-pack_${from}_to_${to}`;

  body.querySelector("#ex-xlsx").addEventListener("click", async () => {
    try {
      const { from, to, sections } = await build();
      downloadBytes(`${fileBase(from, to)}.xlsx`, toXlsx(sections, brand()), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      body.querySelector("#ex-status").textContent = "Excel file ready.";
    } catch (err) {
      toast(err.message, "error");
    }
  });
  body.querySelector("#ex-pdf").addEventListener("click", async () => {
    try {
      const { from, to, sections, dr, cr } = await build();
      const balanced = round2(dr - cr) === 0;
      const bytes = toPdf({
        title: "Journal pack", subtitle: `${from} to ${to}`,
        footer: `Debits ${money(dr)} · Credits ${money(cr)} · ${balanced ? "Balanced" : "Out of balance"}`,
        sections, brand: brand(),
      });
      downloadBytes(`${fileBase(from, to)}.pdf`, bytes, "application/pdf");
      body.querySelector("#ex-status").textContent = "PDF ready.";
    } catch (err) {
      toast(err.message, "error");
    }
  });

}
