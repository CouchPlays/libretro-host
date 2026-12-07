// Browser side of the gate. Opened by browser.mjs; posts its result back to /result.
import { runGate } from './gate-core.mjs';
import { CORES, adhocCart } from './cores.mjs';
import { libretroAdapter } from './adapters.mjs';
const q = new URLSearchParams(location.search);
const logEl = document.getElementById('log');
const log = (s) => { logEl.textContent += '\n' + s; };
const root = '/';
try {
  const core = CORES[q.get('core')];
  const romQ = q.get('rom');
  const romBytes = romQ ? new Uint8Array(await (await fetch(root + romQ)).arrayBuffer()) : null;
  const cart = romQ ? adhocCart(core, romQ, romBytes) : core.carts[q.get('cart') || Object.keys(core.carts)[0]];
  const wasmBytes = new Uint8Array(await (await fetch(root + core.wasm)).arrayBuffer());
  const moduleUrl = new URL(root + core.module, location.href).href;
  const adapter = await libretroAdapter({ moduleUrl, wasmBytes, options: cart.options, pad16: !!core.pad16 });
  const realNow = Date.now;
  const res = await runGate({
    make: adapter.make,
    rom: romBytes ?? new Uint8Array(await (await fetch(root + cart.rom)).arrayBuffer()),
    romName: cart.name,
    frames: +(q.get('frames') || cart.frames || 3600),
    costFrames: +(q.get('costFrames') || 600),
    skewClock: (ms) => { Date.now = ms ? () => realNow() + ms : realNow; },
    log,
    requireStateHash: core.kind === 'libretro',
    pad16: !!core.pad16,
    four: !!cart.four, // 1.24: as page.html
  });
  delete res.lastFrame;
  res.runtime = navigator.userAgent;
  await fetch('/result', { method: 'POST', body: JSON.stringify(res) });
  log('done');
} catch (e) {
  await fetch('/result', { method: 'POST', body: JSON.stringify({ error: String(e && e.stack || e) }) });
  log('error ' + e);
}
