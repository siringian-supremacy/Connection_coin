// QR codes for connect links — vendored qrcode-generator by Kazuhiko Arase
// (MIT, see src/vendor/README.md). Encoding only; camera scanning uses the
// browser's built-in BarcodeDetector where available (see app.js), so no
// decoder needs vendoring. The QR encodes the same connect link that the
// share button sends, so scanning it is exactly like tapping the link.
import { qrcode } from './vendor/qrcode-generator/qrcode.js';
import { stringToBytes } from './vendor/qrcode-generator/qrcode_UTF8.js';

qrcode.stringToBytes = stringToBytes; // UTF-8 safe (names in links)

/** QR module matrix for `text`. Type number 0 = smallest that fits.
 *  Error correction 'M' (~15%) balances density against phone-camera
 *  robustness for our ~260-character connect links. */
export function qrMatrix(text, { errorCorrectionLevel = 'M' } = {}) {
  const qr = qrcode(0, errorCorrectionLevel);
  qr.addData(String(text));
  qr.make();
  const size = qr.getModuleCount();
  return { size, isDark: (x, y) => qr.isDark(y, x) };
}

/** Draw the QR onto a canvas with a quiet zone, crisp modules. */
export function drawQr(canvas, text, { scale = 8, quiet = 4 } = {}) {
  // 'L' on screen: fewer, bigger modules for phone cameras to lock onto.
  const { size, isDark } = qrMatrix(text, { errorCorrectionLevel: 'L' });
  const total = (size + quiet * 2) * scale;
  canvas.width = total;
  canvas.height = total;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, total, total);
  ctx.fillStyle = '#000000';
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      if (isDark(x, y))
        ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
  return { size };
}
