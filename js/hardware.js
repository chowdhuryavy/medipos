import { shopZone } from "./timezones.js";
// Receipt printer and cash drawer, connected to the till computer by USB (Chrome or Edge on a computer).
// The drawer opens when the receipt printer receives the ESC p command. The browser keeps the printer pairing;
// the app stores nothing in the browser. Settings are shared by all tills and live in Firestore (settings/hardware).
import { db, doc, getDoc, setDoc, serverTimestamp } from "./firebase.js";
import { audit, toast, money, settings } from "./core.js";

export const HARDWARE_DEFAULTS = { drawerEnabled: false, drawerPin: 0, printerMode: "browser", paperWidth: 32, cutAfterPrint: true };
export const PAPER_WIDTHS = [32, 42, 48];

let cache = null;
/** The shared hardware settings. Read from Firestore; cached only for the current screen. */
export async function hardwareSettings(fresh = false) {
  if (!cache || fresh) {
    const snap = await getDoc(doc(db, "settings", "hardware")).catch(() => null);
    cache = { ...HARDWARE_DEFAULTS, ...(snap?.exists() ? snap.data() : {}) };
  }
  return cache;
}

export async function saveHardwareSettings(patch) {
  await setDoc(doc(db, "settings", "hardware"), { ...patch, updatedAt: serverTimestamp() }, { merge: true });
  cache = null;
  await audit("hardware.update", patch);
}

export const usbAvailable = () => typeof navigator !== "undefined" && "usb" in navigator;

// ESC/POS commands. ESC p m t1 t2: m selects the drawer pin (0 or 1); t1 and t2 set the pulse on and off time (2 ms units).
export const CMD = {
  init: [0x1b, 0x40],
  drawerPulse: (pin) => [0x1b, 0x70, pin ? 1 : 0, 25, 250],
  cut: [0x1d, 0x56, 0x42, 0x00],
};

/** Plain ASCII text, wrapped to the paper width. Characters the printer cannot show become "?". */
export function wrapLines(lines, width) {
  const out = [];
  for (const raw of lines) {
    const text = String(raw ?? "").replace(/[^\x20-\x7e]/g, "?");
    if (text.length <= width) { out.push(text); continue; }
    for (let i = 0; i < text.length; i += width) out.push(text.slice(i, i + width));
  }
  return out;
}

/** Bytes for a text receipt: init, the lines, an optional drawer pulse, and a cut. Pure, so it can be checked. */
export function receiptBytes(lines, { width = 32, cut = true, drawerPin = null } = {}) {
  const bytes = [...CMD.init];
  if (drawerPin !== null) bytes.push(...CMD.drawerPulse(drawerPin));
  for (const line of wrapLines(lines, width)) {
    for (const ch of line) bytes.push(ch.charCodeAt(0));
    bytes.push(0x0a);
  }
  if (lines.length) bytes.push(0x0a, 0x0a, 0x0a);
  if (cut && lines.length) bytes.push(...CMD.cut);
  return bytes;
}

/** Receipt text lines for a saved sale. Pure. */
export function saleReceiptLines(sale, { width = 32 } = {}) {
  const line = (l, r = "") => {
    const left = String(l), right = String(r);
    const gap = Math.max(1, width - left.length - right.length);
    return left + " ".repeat(gap) + right;
  };
  const out = [];
  out.push(String(settings.shopName || "").toUpperCase());
  if (settings.shopAddress) out.push(String(settings.shopAddress));
  out.push(`Invoice ${sale.invoiceNo || ""}`);
  out.push(new Date().toLocaleString("en-GB", { timeZone: shopZone(settings) }));
  out.push("-".repeat(width));
  for (const l of sale.lines || []) {
    const qty = `${l.qty} x ${money(l.price)}`;
    out.push(String(l.name || "Item"));
    out.push(line(`  ${qty}`, money(l.lineTotal ?? (Number(l.price) || 0) * (Number(l.qty) || 0))));
  }
  out.push("-".repeat(width));
  if (sale.discount) out.push(line("Discount", money(-sale.discount)));
  if (sale.vat) out.push(line("VAT", money(sale.vat)));
  out.push(line("TOTAL", money(sale.total)));
  if (sale.tendered != null) out.push(line("Cash given", money(sale.tendered)));
  if (sale.change) out.push(line("Change", money(sale.change)));
  out.push("-".repeat(width));
  out.push("Thank you for your visit");
  return out;
}

/** Paired printers this browser may use. The first one with an output channel is used. */
async function pairedDevice() {
  if (!usbAvailable()) throw new Error("This browser cannot reach a USB printer. Use Chrome or Edge on the till computer.");
  const devices = await navigator.usb.getDevices();
  if (!devices.length) throw new Error("No printer is paired on this computer. Pair it in Settings → Hardware.");
  return devices[0];
}

function outputOf(device) {
  for (const iface of device.configuration?.interfaces || []) {
    for (const alt of iface.alternates || []) {
      const ep = alt.endpoints.find((e) => e.direction === "out");
      if (ep) return { iface, alt, ep };
    }
  }
  return null;
}

/** Sends bytes to the paired printer. Throws a readable error when the printer cannot be used. */
export async function sendToPrinter(bytes) {
  const device = await pairedDevice();
  if (!device.opened) await device.open();
  if (!device.configuration) await device.selectConfiguration(1);
  const out = outputOf(device);
  if (!out) throw new Error("This printer has no channel the app can use. Check the printer driver in Settings → Hardware.");
  await device.claimInterface(out.iface.interfaceNumber);
  try {
    if (out.alt.alternateSetting) await device.selectAlternateInterface(out.iface.interfaceNumber, out.alt.alternateSetting);
    const res = await device.transferOut(out.ep.endpointNumber, new Uint8Array(bytes));
    if (res.status !== "ok") throw new Error("The printer did not accept the data. Check that it is on and has paper.");
  } finally {
    await device.releaseInterface(out.iface.interfaceNumber).catch(() => {});
  }
}

/** Pairs a printer with this browser. Must run from a click, because the browser asks the user to choose. */
export async function pairPrinter() {
  if (!usbAvailable()) throw new Error("This browser cannot reach a USB printer. Use Chrome or Edge on the till computer.");
  const device = await navigator.usb.requestDevice({ filters: [] });
  return device.productName || "USB printer";
}

/** Opens the cash drawer through the receipt printer. Does nothing when the drawer is switched off. */
export async function openCashDrawer(reason = "Cash drawer") {
  const cfg = await hardwareSettings();
  if (!cfg.drawerEnabled) return { skipped: true };
  await sendToPrinter(receiptBytes([], { cut: false, drawerPin: Number(cfg.drawerPin) || 0 }));
  await audit("drawer.open", { reason });
  return { opened: true };
}

/** After a saved sale: opens the drawer for a cash payment, and prints the receipt when the printer is set to USB.
 *  Never blocks the sale: a problem is shown as a message. */
export async function afterSaleHardware(sale, cashGiven) {
  const cfg = await hardwareSettings().catch(() => HARDWARE_DEFAULTS);
  const tasks = [];
  if (cfg.drawerEnabled && Number(cashGiven) > 0) {
    tasks.push(openCashDrawer(`Sale ${sale.invoiceNo}`).catch((err) => toast(`Cash drawer did not open: ${err.message}`, "error")));
  }
  if (cfg.printerMode === "usb") {
    const bytes = receiptBytes(saleReceiptLines(sale, { width: Number(cfg.paperWidth) || 32 }), {
      width: Number(cfg.paperWidth) || 32, cut: cfg.cutAfterPrint !== false,
    });
    tasks.push(sendToPrinter(bytes).catch((err) => toast(`Receipt did not print: ${err.message}`, "error")));
  }
  await Promise.all(tasks);
}
