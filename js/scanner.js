// Barcode scanning with the phone or laptop camera. Uses the browser's built-in reader where it exists (Chrome on Android and desktop).
// Everywhere else (iPhone Safari and Chrome, Firefox, older phones) the bundled html5-qrcode library reads the camera.
// A USB or Bluetooth scanner also works on any device: it types the code and presses Enter.
import { openModal, toast } from "./core.js";

const LIB_URL = "js/vendor/html5-qrcode.min.js";
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"];

export const cameraScanSupported = () =>
  typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

let libPromise = null;
function loadLibrary() {
  if (window.Html5Qrcode) return Promise.resolve(window.Html5Qrcode);
  if (!libPromise) {
    libPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = LIB_URL;
      s.onload = () => (window.Html5Qrcode ? resolve(window.Html5Qrcode) : reject(new Error("Scanner library did not load")));
      s.onerror = () => { libPromise = null; reject(new Error("Scanner library could not be loaded")); };
      document.head.appendChild(s);
    });
  }
  return libPromise;
}

export function scanCode(onCode) {
  if (!cameraScanSupported()) {
    toast("Camera scanning is not available in this browser. Use a barcode scanner or type the code.", "error");
    return;
  }
  openModal("Scan barcode", `
    <div class="scan-box">
      <div class="scan-view" id="scan-view"></div>
      <p class="muted small center">Hold the barcode inside the frame. It is read automatically.</p>
    </div>
    <div class="form-actions"><button type="button" class="btn ghost" data-stop>Close</button></div>`, (body, close) => {
    let done = false;
    let reader = null;       // html5-qrcode instance
    let detectTimer = null;  // built-in BarcodeDetector loop
    let stream = null;
    const stop = async () => {
      if (done) return;
      done = true;
      clearInterval(detectTimer);
      stream?.getTracks().forEach((t) => t.stop());
      if (reader) {
        try { if (reader.isScanning) await reader.stop(); reader.clear(); } catch { /* already stopped */ }
      }
    };
    const found = (code) => {
      if (done) return;
      stop();
      close();
      onCode(code);
    };
    body.querySelector("[data-stop]").addEventListener("click", () => { stop(); close(); });

    const startLibrary = async () => {
      // iPhone, Firefox and other browsers, and any phone where the built-in reader fails: the bundled library reads the camera.
      const Html5Qrcode = await loadLibrary();
      if (done || !document.body.contains(document.getElementById("scan-view"))) return;
      reader = new Html5Qrcode("scan-view", { verbose: false });
      const F = window.Html5QrcodeSupportedFormats;
      // Only the barcode types a pharmacy uses: fewer formats to try per frame means a faster, more accurate read.
      const formats = F ? [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.QR_CODE].filter((f) => f !== undefined) : undefined;
      await reader.start(
        { facingMode: "environment" },
        {
          fps: 10,
          formatsToSupport: formats,
          // Scan the centre band of the picture, where the barcode is held, at full resolution.
          qrbox: (vw, vh) => ({ width: Math.floor(vw * 0.85), height: Math.floor(vh * 0.5) }),
          disableFlip: true,
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          // Higher resolution so small barcodes on the box are sharp enough to read. Focus is left to the phone:
          // iPhone Safari rejects the "continuous focus" constraint and the camera then fails to start.
          videoConstraints: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
        },
        (text) => found(text),
        () => {}
      );
    };

    (async () => {
      try {
        let nativeOk = false;
        if ("BarcodeDetector" in window) {
          // Built-in reader: fastest where it works. If it cannot start, the library takes over below.
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } } });
            const video = document.createElement("video");
            video.setAttribute("playsinline", "");
            video.muted = true;
            video.srcObject = stream;
            document.getElementById("scan-view").appendChild(video);
            await video.play();
            const detector = new BarcodeDetector({ formats: FORMATS });
            detectTimer = setInterval(async () => {
              // Stop when the dialog has been closed another way (backdrop or Escape).
              if (done || !document.body.contains(video)) return stop();
              try {
                const hits = await detector.detect(video);
                if (hits.length) found(hits[0].rawValue);
              } catch { /* a frame that cannot be read is skipped */ }
            }, 250);
            nativeOk = true;
          } catch {
            stream?.getTracks().forEach((t) => t.stop());
            stream = null;
            clearInterval(detectTimer);
            document.getElementById("scan-view")?.replaceChildren();
          }
        }
        if (!nativeOk) await startLibrary();
      } catch (err) {
        stop();
        close();
        toast(`Camera is not available: ${err.message}`, "error");
      }
    })();
  });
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
