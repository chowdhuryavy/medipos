// Barcode scanning with the phone, tablet or laptop camera.
// Uses the browser's built-in barcode reader where it exists (Chrome on Android and desktop). Everywhere else,
// including iPhone, the camera picture is read by our own reader (js/barcode-reader.js).
// A USB or Bluetooth scanner also works on any device: it types the code and presses Enter.
import { openModal, toast } from "./core.js";
import { readBarcode } from "./barcode-reader.js";

const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"];

export const cameraScanSupported = () =>
  typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export function scanCode(onCode) {
  if (!cameraScanSupported()) {
    toast("Camera scanning is not available in this browser. Use a barcode scanner or type the code.", "error");
    return;
  }
  openModal("Scan barcode", `
    <div class="scan-box">
      <div class="scan-view" id="scan-view">
        <div class="scan-frame" aria-hidden="true"><span class="scan-line"></span></div>
      </div>
      <p class="muted small center">Hold the barcode or QR code inside the frame. It is read automatically.</p>
    </div>
    <div class="form-actions"><button type="button" class="btn ghost" data-stop>Close</button></div>`, (body, close) => {
    let done = false;
    let timer = null;
    let stream = null;
    const stop = () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    const found = (code) => {
      if (done) return;
      stop();
      close();
      onCode(code);
    };
    body.querySelector("[data-stop]").addEventListener("click", () => { stop(); close(); });

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        const video = document.createElement("video");
        video.setAttribute("playsinline", "");
        video.muted = true;
        video.srcObject = stream;
        // The picture goes under the frame and scan line, which sit on top of it.
        const view = document.getElementById("scan-view");
        view.insertBefore(video, view.firstChild);
        await video.play();

        // Built-in reader where it exists; otherwise our reader reads each frame.
        const native = "BarcodeDetector" in window ? new BarcodeDetector({ formats: FORMATS }) : null;
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        let busy = false;
        timer = setInterval(async () => {
          // Stop when the dialog has been closed another way (backdrop or Escape).
          if (done || !document.body.contains(video)) return stop();
          if (busy || video.readyState < 2 || !video.videoWidth) return;
          busy = true;
          try {
            if (native) {
              const hits = await native.detect(video);
              if (hits.length) return found(hits[0].rawValue);
            }
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const code = readBarcode(ctx.getImageData(0, 0, canvas.width, canvas.height));
            if (code) found(code);
          } catch { /* a frame that cannot be read is skipped */ }
          finally { busy = false; }
        }, 200);
      } catch (err) {
        stop();
        close();
        toast(`Camera is not available: ${err.message}`, "error");
      }
    })();
  }, { stack: true });
}

// Any button with data-scan-into="selector" fills that field with the scanned code.
// data-scan-enter presses Enter afterwards (used by the sale screen to add the product).
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-scan-into]");
  if (!b) return;
  const scope = b.closest("form") || document;
  const input = scope.querySelector(b.dataset.scanInto) || document.querySelector(b.dataset.scanInto);
  scanCode((code) => {
    if (!input) return;
    input.value = code;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (b.hasAttribute("data-scan-enter")) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }
  });
});
