// Admin → Hardware: the receipt printer and cash drawer for this till computer. Settings are shared; pairing is per computer.
import { esc, onSubmit, toast, confirmBox } from "./core.js";
import { hardwareSettings, saveHardwareSettings, usbAvailable, pairPrinter, openCashDrawer, sendToPrinter, receiptBytes, PAPER_WIDTHS } from "./hardware.js";

export async function viewHardware(body) {
  const cfg = await hardwareSettings(true);
  const supported = usbAvailable();
  const paired = supported ? (await navigator.usb.getDevices()).map((d) => d.productName || "USB printer") : [];
  body.innerHTML = `
    <section class="card">
      <h3>Receipt printer and cash drawer</h3>
      <p class="muted small">Connect the receipt printer to the till computer with USB, then pair it here once on that computer. Use Chrome or Edge.
        If you have no printer yet, leave the printer on Browser: receipts print through the normal print window and the drawer stays off.</p>
      <p class="badge ${supported ? "ok" : "warn"}">${supported ? "This browser can reach USB printers" : "This browser cannot reach USB printers"}</p>
      <p class="muted small">Paired on this computer: ${paired.length ? esc(paired.join(", ")) : "none yet"}</p>
      <form id="hw-form" class="form-grid">
        <label class="span-2"><input type="checkbox" name="drawerEnabled" ${cfg.drawerEnabled ? "checked" : ""} /> Open the cash drawer after every cash sale</label>
        <label>Drawer connector<select name="drawerPin">
          <option value="0" ${Number(cfg.drawerPin) === 0 ? "selected" : ""}>Pin 2 (most drawers)</option>
          <option value="1" ${Number(cfg.drawerPin) === 1 ? "selected" : ""}>Pin 5</option></select></label>
        <label>Receipts<select name="printerMode">
          <option value="browser" ${cfg.printerMode !== "usb" ? "selected" : ""}>Browser print window (any printer)</option>
          <option value="usb" ${cfg.printerMode === "usb" ? "selected" : ""}>Print straight to the USB receipt printer</option></select></label>
        <label>Paper width (characters)<select name="paperWidth">
          ${PAPER_WIDTHS.map((w) => `<option value="${w}" ${Number(cfg.paperWidth) === w ? "selected" : ""}>${w}${w === 32 ? " (58 mm)" : w === 48 ? " (80 mm)" : ""}</option>`).join("")}</select></label>
        <label class="span-2"><input type="checkbox" name="cutAfterPrint" ${cfg.cutAfterPrint !== false ? "checked" : ""} /> Cut the paper after each receipt</label>
        <div class="form-actions span-2"><button class="btn primary" type="submit">Save hardware settings</button></div>
      </form>
      <h4>On this computer</h4>
      <div class="form-actions">
        <button class="btn ghost" type="button" id="hw-pair" ${supported ? "" : "disabled"}>Pair a USB printer</button>
        <button class="btn ghost" type="button" id="hw-drawer" ${supported ? "" : "disabled"}>Test the cash drawer</button>
        <button class="btn ghost" type="button" id="hw-print" ${supported ? "" : "disabled"}>Print a test receipt</button>
      </div>
      <p class="muted small">Test the drawer only when the till is empty. The drawer opens when you press the test button.</p>
    </section>`;

  onSubmit(body.querySelector("#hw-form"), async (e) => {
    const f = new FormData(e.target);
    await saveHardwareSettings({
      drawerEnabled: f.get("drawerEnabled") === "on",
      drawerPin: Number(f.get("drawerPin")) === 1 ? 1 : 0,
      printerMode: f.get("printerMode") === "usb" ? "usb" : "browser",
      paperWidth: PAPER_WIDTHS.includes(Number(f.get("paperWidth"))) ? Number(f.get("paperWidth")) : 32,
      cutAfterPrint: f.get("cutAfterPrint") === "on",
    });
    toast("Hardware settings saved", "success");
  });
  body.querySelector("#hw-pair").addEventListener("click", async () => {
    try { toast(`Paired: ${await pairPrinter()}`, "success"); await viewHardware(body); }
    catch (err) { toast(err.message, "error"); }
  });
  body.querySelector("#hw-drawer").addEventListener("click", async () => {
    if (!(await confirmBox("Open the cash drawer now?", { title: "Test drawer", confirmText: "Open" }))) return;
    try {
      const r = await openCashDrawer("Test from Hardware settings");
      toast(r.skipped ? "The drawer is switched off. Tick the option and save first." : "Drawer opened", r.skipped ? "info" : "success");
    } catch (err) { toast(err.message, "error"); }
  });
  body.querySelector("#hw-print").addEventListener("click", async () => {
    try {
      const width = Number(cfg.paperWidth) || 32;
      await sendToPrinter(receiptBytes(["TEST RECEIPT", "Printer is working", "-".repeat(width)], { width, cut: cfg.cutAfterPrint !== false }));
      toast("Test receipt sent", "success");
    } catch (err) { toast(err.message, "error"); }
  });
}
