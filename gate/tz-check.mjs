#!/usr/bin/env node
// Time-zone check (lr5, cores/mgba-gba.c item 10): runs one cart in a child process per time zone (TZ, which
// Node and Emscripten's libc follow) and compares the per-frame state checksums. Peers in different time
// zones must run the same machine; mGBA's RTC once took its date from localtime_r. Local only, Node only.
//   node core/libretro/gate/tz-check.mjs [--core mgba-gba] [--cart gbagate-rtc | --rom <path>] [--frames 3600]
// Exit status 0 when every zone matches the first one.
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
const frames = +(args.frames ?? 3600);
const ZONES = ['UTC', 'America/Chicago', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/St_Johns'];

if (args.child) {
  const { CORES } = await import('./cores.mjs');
  const { script } = await import('./gate-core.mjs');
  const lr = await import('../host/lrcore.mjs');
  const core = CORES[coreName];
  const romPath = typeof args.rom === 'string' ? path.join(root, args.rom) : path.join(root, core.carts[args.cart ?? 'gbagate-rtc'].rom);
  const mod = (await import(pathToFileURL(path.join(root, core.module)).href)).default;
  const c = await lr.LibretroCore.create(mod, { wasmBinary: fs.readFileSync(path.join(root, core.wasm)), options: core.optionsFor(), print: () => {} });
  c.retroPad = !!core.pad16;
  c.loadRom(new Uint8Array(fs.readFileSync(romPath)), path.basename(romPath));
  const sc = script(frames + 2, undefined, !!core.pad16);
  const hs = [];
  for (let f = 0; f < frames; f++) {
    c.runFrame(sc.subarray(f * 2, f * 2 + 2), false, false);
    hs.push(c.checksum());
  }
  process.stdout.write(JSON.stringify({ tz: process.env.TZ, hs }));
  process.exit(0);
}

const childArgs = process.argv.slice(2).filter((a) => a !== '--child');
const runs = ZONES.map((tz) => {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...childArgs, '--child'], { env: { ...process.env, TZ: tz }, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`${tz}: ${r.stderr}`);
  return JSON.parse(r.stdout);
});
let fail = 0;
for (const r of runs) {
  const d = r.hs.findIndex((h, i) => h !== runs[0].hs[i]);
  console.log(`${r.tz.padEnd(20)} ${d === -1 ? 'same as ' + runs[0].tz : 'DIFFERS from frame ' + d}`);
  if (d !== -1) fail++;
}
process.exit(fail);
