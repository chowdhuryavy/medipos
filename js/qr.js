// Makes a QR code as an SVG picture (a string), so it prints crisply on paper at any size.
import QRCode from "./vendor/qrcode.js";

const LEVEL_M = 0; // medium error correction: survives a smudged or folded receipt

/** The QR code for the text, as an <svg> string. Black on white, with a quiet margin around it. */
export function qrSvg(text, { margin = 2 } = {}) {
  const qr = new QRCode(-1, LEVEL_M); // the smallest size that fits the text
  qr.addData(String(text));
  qr.make();
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  let d = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) d += `M${c + margin},${r + margin}h1v1h-1z`;
    }
  }
  return `<svg class="qr-svg" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges" role="img" aria-label="QR code ${esc(text)}"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}
