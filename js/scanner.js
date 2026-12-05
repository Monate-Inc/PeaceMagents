/**
 * Barcode reading for the admin page.
 *
 * Uses the browser's built-in BarcodeDetector where it exists
 * (Android Chrome, Safari/Chrome on macOS) and otherwise loads the
 * vendored ZXing decoder. Both read from the live camera and from a
 * photo of a barcode.
 */

const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];

let enginePromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error("The barcode reader could not be loaded."));
    document.head.appendChild(script);
  });
}

async function nativeEngine() {
  if (!("BarcodeDetector" in window)) return null;

  try {
    const supported = await window.BarcodeDetector.getSupportedFormats();
    const formats = FORMATS.filter((format) => supported.includes(format));
    if (!formats.length) return null;

    const detector = new window.BarcodeDetector({ formats });

    return {
      name: "native",
      async detect(source) {
        const found = await detector.detect(source);
        return found[0]?.rawValue || null;
      },
    };
  } catch {
    return null;
  }
}

async function zxingEngine() {
  if (!window.ZXing) await loadScript("js/vendor/zxing.min.js");

  const Z = window.ZXing;
  const hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [
    Z.BarcodeFormat.EAN_13,
    Z.BarcodeFormat.EAN_8,
    Z.BarcodeFormat.UPC_A,
    Z.BarcodeFormat.UPC_E,
    Z.BarcodeFormat.CODE_128,
    Z.BarcodeFormat.CODE_39,
    Z.BarcodeFormat.ITF,
    Z.BarcodeFormat.QR_CODE,
  ]);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);

  const reader = new Z.MultiFormatReader();
  reader.setHints(hints);

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });

  return {
    name: "zxing",
    async detect(source) {
      const width = source.videoWidth || source.naturalWidth || source.width;
      const height = source.videoHeight || source.naturalHeight || source.height;
      if (!width || !height) return null;

      // Large photos decode no better and far slower: cap the long edge.
      const scale = Math.min(1, 1600 / Math.max(width, height));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);

      try {
        const bitmap = new Z.BinaryBitmap(
          new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas))
        );
        return reader.decode(bitmap).getText();
      } catch {
        return null; // nothing readable in this frame
      } finally {
        reader.reset();
      }
    },
  };
}

function engine() {
  if (!enginePromise) {
    enginePromise = nativeEngine().then((native) => native || zxingEngine());
    enginePromise.catch(() => (enginePromise = null));
  }
  return enginePromise;
}

/** Reads a barcode from a photo (File). Resolves to its text, or null. */
export async function readFromPhoto(file) {
  const reader = await engine();
  const bitmap = await createImageBitmap(file);

  try {
    return await reader.detect(bitmap);
  } finally {
    bitmap.close?.();
  }
}

/**
 * Starts the rear camera in `video` and calls onCode(text) each time a
 * barcode is read. Returns { stop, pause, resume }.
 */
export async function startCamera(video, onCode) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("This browser can't open the camera. Take a photo of the barcode or type the number instead.");
  }

  const reader = await engine();
  let stream;

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (error) {
    throw new Error(
      error?.name === "NotAllowedError"
        ? "Camera access was blocked. Allow the camera for this site in your browser settings, or take a photo of the barcode instead."
        : "No camera was found. Take a photo of the barcode or type the number instead."
    );
  }

  video.srcObject = stream;
  video.setAttribute("playsinline", "");
  await video.play();

  let running = true;
  let paused = false;
  let lastCode = "";
  let lastAt = 0;

  const loop = async () => {
    if (!running) return;

    if (!paused && video.readyState >= 2) {
      try {
        const code = await reader.detect(video);
        const now = Date.now();

        // The same label stays in view for a while: report it once.
        if (code && (code !== lastCode || now - lastAt > 3000)) {
          lastCode = code;
          lastAt = now;
          onCode(code);
        }
      } catch {
        /* a failed frame is not an error */
      }
    }

    window.setTimeout(loop, reader.name === "native" ? 180 : 320);
  };

  loop();

  return {
    stop() {
      running = false;
      stream.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      lastAt = 0;
      lastCode = "";
    },
  };
}
