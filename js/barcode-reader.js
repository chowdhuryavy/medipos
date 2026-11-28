// Reads EAN-13, UPC-A and EAN-8 barcodes from a picture (a camera frame or a photo).
// Pure JavaScript, no library: it scans rows of pixels, turns each row into dark and light runs,
// and decodes the EAN patterns with their check digit. Used by scanner.js.

// Digit patterns: 0 = light (space), 1 = dark (bar). Left side uses L (odd) and G (even), right side uses R.
const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
// For EAN-13, the first digit is coded by which left digits use G (even) rather than L (odd).
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

// Each digit pattern as four run widths in modules, starting with the first run of its own pattern.
const widths = (bits) => {
  const out = [];
  let k = 0;
  while (k < bits.length) {
    let j = k;
    while (j < bits.length && bits[j] === bits[k]) j++;
    out.push(j - k);
    k = j;
  }
  return out;
};
const L_W = L.map(widths), G_W = G.map(widths), R_W = R.map(widths);

// Best match for one digit: four measured runs (in pixels) against the patterns of a table.
// Small errors from blur and rounding are allowed; the check digit catches the rest.
function bestDigit(runs, start, table) {
  const part = runs.slice(start, start + 4);
  const total = part.reduce((a, b) => a + b, 0);
  const unit = total / 7;
  let best = -1, bestErr = Infinity;
  table.forEach((w, digit) => {
    let err = 0;
    for (let k = 0; k < 4; k++) {
      const d = part[k] / unit - w[k];
      err += d * d;
    }
    if (err < bestErr) { bestErr = err; best = digit; }
  });
  return bestErr < 0.9 ? { digit: best, err: bestErr } : null;
}

// A guard or a middle pattern: each run is about one module wide.
function isGuard(runs, start, count, unit) {
  for (let k = 0; k < count; k++) {
    const r = runs[start + k];
    if (r === undefined || Math.abs(r - unit) > unit * 0.6) return false;
  }
  return true;
}

function checkDigitOk(digits) {
  const last = digits[digits.length - 1];
  let sum = 0;
  for (let i = 0; i < digits.length - 1; i++) {
    // EAN-13 and UPC-A weight the digits 1,3,1,3...; EAN-8 weights them 3,1,3,1...
    const weightOne = digits.length === 13 ? i % 2 === 0 : i % 2 === 1;
    sum += digits[i] * (weightOne ? 1 : 3);
  }
  return (10 - (sum % 10)) % 10 === last;
}

// Tries to read one barcode from a list of run lengths (alternating dark, light, dark, ...).
function decodeRuns(runs) {
  for (let i = 2; i + 3 <= runs.length; i += 2) {
    const unit = (runs[i] + runs[i + 1] + runs[i + 2]) / 3;
    // A real barcode has a clear light border before its start guard. Noise rarely does.
    if (runs[i - 1] < unit * 5) continue;
    if (!isGuard(runs, i, 3, unit)) continue;
    // EAN-13 / UPC-A: 3 + 24 + 5 + 24 + 3 runs.
    if (i + 59 <= runs.length && isGuard(runs, i + 27, 5, unit) && isGuard(runs, i + 56, 3, unit)) {
      const code = decodeEan13(runs, i + 3, i + 32);
      if (code) return code;
    }
    // EAN-8: 3 + 16 + 5 + 16 + 3 runs.
    if (i + 43 <= runs.length && isGuard(runs, i + 19, 5, unit) && isGuard(runs, i + 40, 3, unit)) {
      const code = decodeEan8(runs, i + 3, i + 24);
      if (code) return code;
    }
  }
  return null;
}

function decodeEan13(runs, leftStart, rightStart) {
  const left = [];
  let parity = "";
  for (let d = 0; d < 6; d++) {
    const asL = bestDigit(runs, leftStart + d * 4, L_W);
    const asG = bestDigit(runs, leftStart + d * 4, G_W);
    if (!asL && !asG) return null;
    if (asG && (!asL || asG.err < asL.err)) { left.push(asG.digit); parity += "G"; }
    else { left.push(asL.digit); parity += "L"; }
  }
  const first = PARITY.indexOf(parity);
  if (first < 0) return null;
  const right = [];
  for (let d = 0; d < 6; d++) {
    const hit = bestDigit(runs, rightStart + d * 4, R_W);
    if (!hit) return null;
    right.push(hit.digit);
  }
  const digits = [first, ...left, ...right];
  if (!checkDigitOk(digits)) return null;
  // UPC-A is an EAN-13 whose first digit is 0. Scanners send it as 12 digits, so do we.
  return first === 0 ? digits.slice(1).join("") : digits.join("");
}

function decodeEan8(runs, leftStart, rightStart) {
  const digits = [];
  for (let d = 0; d < 4; d++) {
    const hit = bestDigit(runs, leftStart + d * 4, L_W);
    if (!hit) return null;
    digits.push(hit.digit);
  }
  for (let d = 0; d < 4; d++) {
    const hit = bestDigit(runs, rightStart + d * 4, R_W);
    if (!hit) return null;
    digits.push(hit.digit);
  }
  return checkDigitOk(digits) ? digits.join("") : null;
}

// Turns one row of grey values into runs, dark first. The threshold is halfway between the dark and light ends of the row.
function rowRuns(grey, width) {
  const sorted = Float32Array.from(grey).sort();
  const lo = sorted[Math.floor(width * 0.05)], hi = sorted[Math.floor(width * 0.95)];
  if (hi - lo < 40) return null; // too little contrast in this row
  const thr = (lo + hi) / 2;
  const runs = [];
  let dark = grey[0] < thr, count = 0;
  if (!dark) runs.push(0); // a row that starts light begins with an empty dark run
  for (let x = 0; x < width; x++) {
    const isDark = grey[x] < thr;
    if (isDark === dark) count++;
    else { runs.push(count); count = 1; dark = isDark; }
  }
  runs.push(count);
  return runs;
}

// Scan lines: straight across, and tilted up to about 25 degrees either way, so a barcode held at an angle is still crossed.
const SLOPES = [0, -0.2, 0.2, -0.35, 0.35, -0.5, 0.5];

/** Reads a barcode from ImageData (from a canvas). Returns the digits as a string, or null. */
export function readBarcode(imageData) {
  const { data, width, height } = imageData;
  const lines = 36;
  // A code is accepted only when two separate scan lines read the same digits. Noise almost never does.
  const seen = new Map();
  for (const slope of SLOPES) {
    for (let k = 0; k < lines; k++) {
      // Lines start across the middle 70% of the picture and run at the slope.
      const y0 = height * (0.15 + 0.7 * (k + 0.5) / lines);
      const grey = [];
      for (let x = 0; x < width; x++) {
        const y = Math.round(y0 + slope * (x - width / 2));
        if (y < 0 || y >= height) continue;
        const p = (y * width + x) * 4;
        grey.push(0.3 * data[p] + 0.59 * data[p + 1] + 0.11 * data[p + 2]);
      }
      if (grey.length < 60) continue;
      const runs = rowRuns(Float32Array.from(grey), grey.length);
      if (!runs) continue;
      const code = decodeRuns(runs) || decodeRuns(runs.slice().reverse());
      if (code) {
        const n = (seen.get(code) || 0) + 1;
        if (n >= 2) return code;
        seen.set(code, n);
      }
    }
  }
  return null;
}
