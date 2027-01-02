/**
 * Turbo mask-scoring regression test. Run: node tests/qr_fastmask.test.js
 *
 * vendor/qrcode.js defaults to exact ISO mask-penalty evaluation
 * (bit-identical matrices, see tests/qr_golden.js). sender.html opts into
 * "turbo" mask scoring (prefix scan) for speed. Every ISO mask is a valid
 * encoding of the same payload, so turbo must still produce codes that a
 * real decoder (the bundled zbar.wasm, loaded the same way receiver.html
 * workers load it) reads back byte-for-byte — including under pixel noise.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor');
global.self = global;
global.window = global;
global.__dirname = VENDOR;
new Function(
  'self', 'window',
  fs.readFileSync(path.join(VENDOR, 'zbar-index.js'), 'utf8') +
    '\nglobalThis.zbarWasm = zbarWasm;'
)(global, global);
const z = globalThis.zbarWasm;
z.setModuleArgs({ wasmBinary: fs.readFileSync(path.join(VENDOR, 'zbar.wasm')) });

const qrcode = require(path.join(VENDOR, 'qrcode.js'));
const Q = require(path.join(ROOT, 'codec.js'));

function rnd(n, seed) {
  let s = seed >>> 0;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) { s = (s * 1664525 + 1013904223) >>> 0; out[i] = s >>> 24; }
  return out;
}

// Render a module matrix to a grayscale image (4-module quiet zone), then
// add deterministic per-pixel noise of the given amplitude (gray levels).
function renderGray(mods, n, scale, amp, seed) {
  const quiet = 4;
  const w = (n + 2 * quiet) * scale;
  const out = new Uint8Array(w * w);
  out.fill(255);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!mods[r * n + c]) continue;
      const y0 = (r + quiet) * scale, x0 = (c + quiet) * scale;
      for (let dy = 0; dy < scale; dy++) {
        const row = (y0 + dy) * w;
        for (let dx = 0; dx < scale; dx++) out[row + x0 + dx] = 0;
      }
    }
  }
  if (amp > 0) {
    let s = seed >>> 0;
    for (let i = 0; i < out.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const d = Math.round((((s >>> 24) / 255) - 0.5) * 2 * amp);
      const v = out[i] + d;
      out[i] = v < 0 ? 0 : (v > 255 ? 255 : v);
    }
  }
  return { gray: out, w };
}

let passed = 0;
function ok(name, cond) {
  if (cond) { passed++; console.log('  ok   ' + name); }
  else { console.error('  FAIL ' + name); process.exitCode = 1; }
}

(async () => {
  const scanner = await z.ZBarScanner.create();
  scanner.setConfig(z.ZBarSymbolType.ZBAR_NONE, z.ZBarConfigType.ZBAR_CFG_ENABLE, 0);
  scanner.setConfig(z.ZBarSymbolType.ZBAR_QRCODE, z.ZBarConfigType.ZBAR_CFG_ENABLE, 1);
  scanner.setConfig(z.ZBarSymbolType.ZBAR_QRCODE, z.ZBarConfigType.ZBAR_CFG_BINARY, 1);
  // Warm-up scan (mirrors receiver.html worker init).
  await z.scanGrayBuffer(new Uint8Array(32 * 32), 32, 32, scanner);

  const configs = [
    { label: 'v18-L 650B scale3 amp=40', bs: 650, ecc: 'L', scale: 3, amp: 40, n: 25 },
    { label: 'v18-L 650B scale3 amp=70', bs: 650, ecc: 'L', scale: 3, amp: 70, n: 15 },
    { label: 'v18-L 650B scale2 amp=50', bs: 650, ecc: 'L', scale: 2, amp: 50, n: 10 },
    { label: 'v30-L 1660B scale3 amp=60', bs: 1660, ecc: 'L', scale: 3, amp: 60, n: 10 },
    { label: 'v40-L 2844B scale3 amp=45', bs: 2844, ecc: 'L', scale: 3, amp: 45, n: 6 },
  ];

  for (const cfg of configs) {
    for (const turbo of [false, true]) {
      qrcode.setFastMask(turbo);
      let decoded = 0;
      for (let i = 0; i < cfg.n; i++) {
        const text = Q.base45Encode(Q.encodeBlock(0x12345678, 0, 100, i, rnd(cfg.bs, 1000 + i)));
        const qr = qrcode(0, cfg.ecc);
        qr.addData(text, 'Alphanumeric');
        qr.make();
        const mods = qr.getModules();
        const n = qr.getModuleCount();
        if (mods.length !== n * n) throw new Error('module buffer length mismatch');
        const { gray, w } = renderGray(mods, n, cfg.scale, cfg.amp, 777 + i);
        const syms = await z.scanGrayBuffer(gray, w, w, scanner);
        if (syms.some((s) => { try { return s.decode() === text; } catch (e) { return false; } })) decoded++;
      }
      ok(cfg.label + ' ' + (turbo ? 'turbo' : 'exact') + ' ' + decoded + '/' + cfg.n + ' decoded byte-exact',
        decoded === cfg.n);
    }
  }
  qrcode.setFastMask(false);
  console.log(passed + ' fastmask checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
