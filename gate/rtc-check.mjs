#!/usr/bin/env node
// Cartridge clock check (1.24): the room clock modes on the mGBA GB and GBA modules, with peers in different
// time zones (each peer is a child process with its own TZ, which Node and Emscripten's libc follow).
//   node core/libretro/gate/rtc-check.mjs [--core mgba-gba --cart gbagate-rtc | --core mgba --cart gbrtc | --rom <path>]
// Real time (a Chicago room, real time fixed at 2026-12-04T20:00:00Z = 14:00 in Chicago):
//   R1 the host (TZ Chicago) sets the clock at power-on; a guest in Tokyo loads the host's frame-0 state and runs the
//      same 1800 frames: equal checksums; the clock reads 14:00:00 at power-on plus emulated time.
//   R2 resume: the state saved at frame 900 is loaded 3 h later by a host in UTC, which moves the clock to now
//      (17:00:00 Chicago); a guest in Kiritimati loads that state: equal checksums for 600 frames.
// Game time:
//   G1 nobody sets the clock: 2000-01-01T00:00:00 at power-on, peers in Chicago and Tokyo agree.
//   G2 resume from the frame-900 state: the clock continues exactly (no jump), peers agree.
// Exit status = failed checks.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
    return acc;
  }, []),
);
const coreName = typeof args.core === 'string' ? args.core : 'mgba-gba';
const NOW = Date.UTC(2026, 11, 4, 20, 0, 0);
const ROOM_TZ = 'America/Chicago';

if (args.child) {
  // One peer. job: {state?: b64, set?: [wallMs, rebase], frames, from, saveAt?}
  const job = JSON.parse(fs.readFileSync(0, 'utf8'));
  const { CORES } = await import('./cores.mjs');
  const { script } = await import('./gate-core.mjs');
  const lr = await import('../host/lrcore.mjs');
  const core = CORES[coreName];
  const romPath = typeof args.rom === 'string' ? path.join(root, args.rom) : path.join(root, core.carts[args.cart].rom);
  const mod = (await import(pathToFileURL(path.join(root, core.module)).href)).default;
  const rom = new Uint8Array(fs.readFileSync(romPath));
  const options = (typeof args.cart === 'string' && core.carts[args.cart]?.options) || core.optionsFor(rom);
  const c = await lr.LibretroCore.create(mod, { wasmBinary: fs.readFileSync(path.join(root, core.wasm)), options, print: () => {} });
  c.retroPad = !!core.pad16;
  c.loadRom(rom, path.basename(romPath));
  if (job.state) c.loadState(new Uint8Array(Buffer.from(job.state, 'base64')));
  if (job.set) c.setRtc(job.set[0], job.set[1]);
  const out = { tz: process.env.TZ, clock0: c.rtcNow(), start: Buffer.from(c.saveState()).toString('base64'), hs: [], saved: null, clockAtSave: null };
  const sc = script(4000, undefined, !!core.pad16);
  for (let f = job.from; f < job.from + job.frames; f++) {
    c.runFrame(sc.subarray(f * 2, f * 2 + 2), false, false);
    out.hs.push(c.checksum());
    if (f + 1 === job.saveAt) {
      out.saved = Buffer.from(c.saveState()).toString('base64');
      out.clockAtSave = c.rtcNow();
    }
  }
  out.clockEnd = c.rtcNow();
  fs.writeSync(1, JSON.stringify(out)); // (not stdout.write + exit: a pipe would get only the first 64 KiB)
  process.exit(0);
}

const { wallMs, GAME_EPOCH_MS } = await import(path.join(root, 'web/src/emu/clock.ts'));
const childArgs = process.argv.slice(2);
const peer = (tz, job) => {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...childArgs, '--child'], { input: JSON.stringify(job), env: { ...process.env, TZ: tz }, encoding: 'utf8', maxBuffer: 256 << 20 });
  if (r.status !== 0) throw new Error(`${tz}: ${r.stderr}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`${tz}: bad child output (${r.stdout.length} B) ${r.stderr.slice(0, 500)}`);
  }
};
let fail = 0;
const ok = (cond, what) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  if (!cond) fail++;
};
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', '');
const same = (a, b) => a.hs.findIndex((h, i) => h !== b.hs[i]);

// Real time
const start = wallMs(ROOM_TZ, NOW);
ok(iso(start) === '2026-12-04T14:00:00', `wall time in ${ROOM_TZ} at ${iso(NOW)}Z = ${iso(start)}`);
const host = peer('America/Chicago', { set: [start, false], from: 0, frames: 1800, saveAt: 900 });
ok(Math.abs(host.clock0 - start) < 1000, `R1 host clock at power-on ${iso(host.clock0)}`);
const guest = peer('Asia/Tokyo', { state: host.start, from: 0, frames: 1800 });
ok(same(host, guest) === -1, `R1 Chicago host and Tokyo guest agree for 1800 frames (first diff ${same(host, guest)})`);
ok(host.clockEnd - host.clock0 > 29000 && host.clockEnd - host.clock0 < 31000, `R1 the clock moves with emulated time: ${iso(host.clockEnd)} after 1800 frames`);
const later = wallMs(ROOM_TZ, NOW + 3 * 3600e3);
const host2 = peer('UTC', { state: host.saved, set: [later, true], from: 900, frames: 600 });
ok(Math.abs(host2.clock0 - later) < 1, `R2 resume 3 h later: the clock jumps to ${iso(host2.clock0)} (Chicago now)`);
const guest2 = peer('Pacific/Kiritimati', { state: host2.start, from: 900, frames: 600 });
ok(same(host2, guest2) === -1, `R2 UTC host and Kiritimati guest agree after the resume (first diff ${same(host2, guest2)})`);
// Game time
const g = peer('America/Chicago', { from: 0, frames: 1800, saveAt: 900 });
ok(Math.abs(g.clock0 - GAME_EPOCH_MS) < 1000, `G1 game time at power-on ${iso(g.clock0)}`);
const g2 = peer('Asia/Tokyo', { from: 0, frames: 1800 });
ok(same(g, g2) === -1, `G1 Chicago and Tokyo agree with nobody setting the clock (first diff ${same(g, g2)})`);
ok(same(g, host) !== -1, 'G1 the cart sees a different clock in game time than in real time (it reads the RTC)');
const g3 = peer('UTC', { state: g.saved, from: 900, frames: 900 });
ok(g3.clock0 === g.clockAtSave, `G2 resume continues exactly: ${iso(g3.clock0)} = the state's ${iso(g.clockAtSave)}`);
ok(g3.hs.every((h, i) => h === g.hs[900 + i]), 'G2 the resumed machine matches the straight run frame by frame');
console.log(fail ? `${fail} FAILED` : 'all ok');
process.exit(fail);
