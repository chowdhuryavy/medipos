// Draws a receipt as a PNG picture for WhatsApp, 576 px wide like an 80 mm thermal printout.
// Runs in the browser (canvas), so no picture library is needed on the server.
const W = 576;
const PAD = 24;
const LINE = 36;
const money = (n) => `৳ ${(Number(n) || 0).toFixed(2)}`;

export function renderReceiptPng(shop, data) {
  const lines = [
    { t: shop || "Pharmacy", b: true, big: true, c: true },
    { t: `Receipt ${data.ref || ""}`.trim() },
    data.date ? { t: `Date: ${data.date}` } : null,
    { t: "-".repeat(36) },
    ...(data.items || []).flatMap((i) => [
      { t: String(i.name || "") },
      { t: `${i.qty} x   ${money(i.total)}`, r: true },
    ]),
    { t: "-".repeat(36) },
    { t: `Total: ${money(data.total)}`, b: true, big: true, r: true },
    data.paidBy ? { t: `Paid by: ${data.paidBy}` } : null,
    { t: "Thank you for shopping with us.", c: true },
  ].filter(Boolean);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = PAD * 2 + lines.length * LINE + 16;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";
  let y = PAD;
  for (const l of lines) {
    ctx.font = `${l.b ? "bold " : ""}${l.big ? 30 : 24}px monospace`;
    const w = ctx.measureText(l.t).width;
    const x = l.c ? (W - w) / 2 : l.r ? W - PAD - w : PAD;
    ctx.fillText(l.t, x, y);
    y += LINE;
  }
  return canvas.toDataURL("image/png");
}
