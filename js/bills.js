// Supplier invoices, expense bills and voucher attachments. The file is sent to the server, which keeps it in the
// shop's private Google Drive folder and logs it in the Bills tab of the Google Sheet. Firestore keeps only the link,
// the name and the size, so a bill is opened, downloaded or printed from the purchase, expense or voucher it belongs to.
import { collection, getDoc, getDocs } from "./firebase.js";
import { esc, openModal, toast } from "./core.js";
import { post } from "./api.js";

export const BILL_ACCEPT = "image/*,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.ods,.odt,.txt,.heic,.heif";
export const BILL_MAX_FILES = 8;
const MAX_FILE_BYTES = 2.5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 2.8 * 1024 * 1024;
const SHRINK_ABOVE = 2 * 1024 * 1024;

/** The file inputs shown on a posting form: several files at once, or a photo taken with the camera. */
export const billInputHtml = () => `
  <fieldset class="span-2 bill-field">
    <legend>Supplier invoice or bill (optional)</legend>
    <label>Choose files (photo, PDF, Excel, Word or any other format)<input name="bill" type="file" multiple accept="${BILL_ACCEPT}" /></label>
    <label>Take a photo with the camera<input name="billCamera" type="file" accept="image/*" capture="environment" /></label>
    <small class="muted">Several pages can be attached at once. Each file is kept as received; only very large photos are made smaller.</small>
  </fieldset>`;

const cleanName = (name) => String(name || "bill").replace(/[\\/:*?"<>|]/g, "-").slice(0, 120) || "bill";

const TYPES = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel", csv: "text/csv", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", doc: "application/msword" };
const typeOf = (file) => file.type || TYPES[String(file.name || "").split(".").pop().toLowerCase()] || "application/octet-stream";

function readAsDataUrl(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error("The file could not be read."));
    r.readAsDataURL(blob);
  });
}

// Makes a very large photo smaller so it fits the upload. Smaller photos are kept exactly as taken.
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error(`${file.name} is a picture this browser cannot read. Take it again or choose a JPG or PDF.`));
      i.src = url;
    });
    const scale = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    if (!blob) throw new Error(`${file.name} could not be made smaller. Save a smaller copy.`);
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function readOne(file) {
  if (!file.size) throw new Error(`${file.name} is empty.`);
  const isPhoto = typeOf(file).startsWith("image/");
  let blob = file;
  if (isPhoto && file.size > SHRINK_ABOVE) blob = await shrinkPhoto(file);
  const type = isPhoto && blob !== file ? "image/jpeg" : typeOf(file);
  if (blob.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 2.5 MB. Save a smaller copy, or photograph it again.`);
  const data = await readAsDataUrl(new Blob([blob], { type }));
  return { name: cleanName(file.name), type, size: blob.size, data };
}

/** Reads every bill file chosen on a form (files and camera). Returns [] when none was chosen. Throws a readable message. */
export async function readBillsFrom(form) {
  const files = [...form.querySelectorAll('input[type="file"][name="bill"], input[type="file"][name="billCamera"]')].flatMap((i) => [...(i.files || [])]);
  if (!files.length) return [];
  if (files.length > BILL_MAX_FILES) throw new Error(`Attach up to ${BILL_MAX_FILES} files at a time.`);
  const out = [];
  let total = 0;
  for (const f of files) {
    const bill = await readOne(f);
    total += bill.size;
    if (total > MAX_TOTAL_BYTES) throw new Error("These files are too large together. Attach fewer pages at a time.");
    out.push(bill);
  }
  return out;
}

/** Sends bills to the server, which keeps them in Drive and links them to the purchase, expense or voucher. */
export async function uploadBills(refKind, refId, bills) {
  if (!bills.length) return [];
  const res = await post("/api/till", { action: "bill", refKind, refId, bills }, { secure: true });
  return res.links || [];
}

/** Gets a stored bill from the server and returns it as a blob URL. */
async function storedBillUrl(fileId) {
  const res = await post("/api/till", { action: "bill-open", fileId }, { secure: true });
  const [head, b64] = String(res.data).split(",");
  const bin = atob(b64 || "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: res.type || "application/octet-stream" }));
}

/**
 * Opens a stored bill in a new tab. The tab opens at once, so pop-up blockers allow it, then shows the file.
 * With print, the print dialog opens as soon as the file is shown.
 */
export async function openStoredBill(fileId, { print = false } = {}) {
  const win = window.open("", "_blank");
  try {
    const url = await storedBillUrl(fileId);
    if (!win) return toast("Allow pop-ups for MediPOS to open bills.", "error");
    if (print) win.onload = () => win.print();
    win.location.href = url;
  } catch (err) {
    win?.close();
    toast(err.message, "error");
  }
}

/** Shows the bills of one purchase, expense or voucher, with open, download and print for each. */
export async function viewBills(parentRef, title) {
  let links = [];
  let legacy = [];
  try {
    const snap = await getDoc(parentRef);
    links = snap.data()?.billLinks || [];
    // Bills saved before this change were stored in the database; they are still shown here.
    const old = await getDocs(collection(parentRef, "bills"));
    legacy = old.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch {
    return toast("You do not have access to these bills.", "error");
  }
  const rows = [
    ...links.map((b) => `<li><span>${esc(b.name)}</span><small class="muted">${esc(b.uploadedBy || "")}</small>
        <span class="actions"><button class="btn ghost sm" type="button" data-open="${esc(b.fileId)}">Open</button><button class="btn ghost sm" type="button" data-print="${esc(b.fileId)}">Print</button></span></li>`),
    ...legacy.map((b) => `<li><span>${esc(b.name)}</span><small class="muted">${esc(b.uploadedBy || "")}</small>
        <span class="actions"><button class="btn ghost sm" type="button" data-legacy="${esc(b.id)}">Open</button></span></li>`),
  ];
  const list = rows.length ? `<ul class="bill-list">${rows.join("")}</ul>` : `<p class="muted">No bill attached.</p>`;
  openModal(`Bills · ${title}`, list, (body) => {
    body.addEventListener("click", (e) => {
      const open = e.target.closest("[data-open]");
      const print = e.target.closest("[data-print]");
      const old = e.target.closest("[data-legacy]");
      if (open) openStoredBill(open.dataset.open);
      if (print) openStoredBill(print.dataset.print, { print: true });
      if (old) {
        const b = legacy.find((x) => x.id === old.dataset.legacy);
        if (b) window.open(URL.createObjectURL(new Blob([Uint8Array.from(atob(String(b.data).split(",")[1] || ""), (c) => c.charCodeAt(0))], { type: String(b.data).match(/^data:([^;,]+)/)?.[1] || "application/octet-stream" })), "_blank");
      }
    });
  });
}
