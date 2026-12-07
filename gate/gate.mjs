#!/usr/bin/env node
// Per-core gate, Node side. Local tooling.
//   node core/libretro/gate/gate.mjs --core mgba [--cart gbgate | --rom roms/dist/homebrew-gb/x.gb] [--frames 3600] [--no-fixups]
// Prints a JSON result and writes core/libretro/results/<core>-<cart>-node.json.
// Size (raw/gzip/brotli of the wasm) is measured here; the browser runner (browser.mjs) reuses
// the same gate-core in Chromium and Firefox.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runGate } from './gate-core.mjs';
import { CORES, adhocCart } from './cores.mjs';
import { libretroAdapter } from './adapters.mjs';
import { png } from './png.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..'); // the product root
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
    return acc;
  }, []),
);
const coreName = args.core ?? 'sameboy';
const core = CORES[coreName];
if (!core) throw new Error(`unknown core ${coreName}`);
// --rom <path relative to the product root>: an ad-hoc cart (catalogue candidates), named after the file.
const romArg = typeof args.rom === 'string' ? args.rom : null;
const cartName = romArg ? path.basename(romArg).replace(/\.[^.]+$/, '') : args.cart ?? Object.keys(core.carts)[0];
const cart = romArg ? adhocCart(core, romArg, new Uint8Array(fs.readFileSync(path.join(root, romArg)))) : core.carts[cartName];
if (!cart) throw new Error(`unknown cart ${cartName}`);
const frames = +(args.frames ?? cart.frames ?? 3600); // cart.frames: a cart whose screen is blank at 3600 (dabg-4p)
const fixups = !args['no-fixups'];

export function sizes(file) {
  const raw = fs.readFileSync(file);
  return {
    raw: raw.length,
    gzip: zlib.gzipSync(raw, { level: 9 }).length,
    brotli: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
  };
}

const wasmBytes = fs.readFileSync(path.join(root, core.wasm));
const moduleUrl = pathToFileURL(path.join(root, core.module)).href;
const adapter = await libretroAdapter({ moduleUrl, wasmBytes, options: cart.options, fixups, pad16: !!core.pad16 });

const realNow = Date.now;
const skewClock = (ms) => {
  Date.now = ms ? () => realNow() + ms : realNow;
};

const res = await runGate({
  make: adapter.make,
  rom: new Uint8Array(fs.readFileSync(path.join(root, cart.rom))),
  romName: cart.name,
  frames,
  costFrames: +(args['cost-frames'] ?? 600),
  skewClock,
  log: (s) => process.stderr.write(`[${coreName}/${cartName}/node] ${s}\n`),
  requireStateHash: core.kind === 'libretro',
    pad16: !!core.pad16,
  four: !!cart.four,
});
res.core = coreName;
res.cart = cartName;
res.runtime = `node ${process.version}`;
res.fixups = fixups;
res.licence = core.licence;
res.size = sizes(path.join(root, core.wasm));
if (core.kind === 'libretro') {
  // The JS glue ships too.
  res.size.glue = sizes(path.join(root, core.module));
}
const out = path.join(here, '..', 'results');
fs.mkdirSync(out, { recursive: true });
if (res.lastFrame?.length && res.env.frameSize) {
  const [w, h] = res.env.frameSize;
  fs.writeFileSync(path.join(out, `${coreName}-${cartName}-last.png`), png(res.lastFrame, w, h));
}
delete res.lastFrame;
const file = path.join(out, `${coreName}-${cartName}-node${fixups ? '' : '-nofixups'}.json`);
fs.writeFileSync(file, JSON.stringify(res, null, 2));
console.log(JSON.stringify(res, null, 2));
process.exit(res.pass ? 0 : 1);
