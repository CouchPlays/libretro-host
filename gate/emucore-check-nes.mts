// Checks the shipping wrapper web/src/emu/libretro-nes-core.ts (NesLrCore, the EmuCore for system 'nes' since 1.24,
// FCEUmm) in Node against the committed pkg/fceumm build. Run from web/ (it has tsx):
//   npx tsx ../core/libretro/gate/emucore-check-nes.mts [rom path relative to the product root]
// Exit status 0 = every check passed. Determinism proper is gate.mjs / all.sh; this covers the EmuCore surface the web
// app and the Rust JsMachine call: input layouts, Four Score switching (also mid-game, as Crowd does), TV colour
// (palette, output only), the result block through readRam, and refusing a pre-1.24 (tetanes) state cleanly.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { NesLrCore, NES_HZ, isNesRom } = await import(path.join(root, 'web/src/emu/libretro-nes-core.ts'));
const { hashState } = await import(path.join(root, 'core/libretro/gate/gate-core.mjs'));
const factory = (await import(path.join(root, 'core/libretro/pkg/fceumm/fceumm.mjs'))).default;
const meta = JSON.parse(fs.readFileSync(path.join(root, 'core/libretro/pkg/fceumm/fceumm.json'), 'utf8'));
const mod = await WebAssembly.compile(fs.readFileSync(path.join(root, 'core/libretro/pkg/fceumm/fceumm.wasm')));
const opts = {
  instantiateWasm(imports: WebAssembly.Imports, done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) {
    WebAssembly.instantiate(mod, imports).then((i) => done(i, mod));
    return {};
  },
};
let failed = 0;
const ok = (cond: unknown, what: string) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  if (!cond) failed++;
};

const romPath = process.argv[2] ?? 'roms/dist/lightcycles.nes';
const rom = new Uint8Array(fs.readFileSync(path.join(root, romPath)));
ok(isNesRom(rom), `isNesRom(${path.basename(romPath)})`);
ok(meta.core_id === `fceumm-${meta.commit.slice(0, 8)}+lr${meta.lr_version}` && meta.system === 'nes', `core id ${meta.core_id}`);

const mk = async () => {
  const c = await NesLrCore.create(factory, meta.core_id, opts);
  c.loadRom(rom, 'whatever-name.nes');
  return c;
};
const a = await NesLrCore.create(factory, meta.core_id, opts);
ok(a.system === 'nes' && a.inputBits === 8 && a.coreId === meta.core_id, 'system nes, inputBits 8, coreId from fceumm.json');
ok(a.fps === 1008307711 / 16777215 && NES_HZ === a.fps && a.frameSize().w === 256 && a.frameSize().h === 240, 'fps/size before load');
a.loadRom(rom, 'a.nes');
const b = await mk();
ok(a.frameSize().w === 256 && a.frameSize().h === 240, '256x240 after load');

const pad = (f: number, p = 0) => (f % 40 < 20 ? ((f * 2654435761 + p * 977) >>> 23) & 0xff : 0) & ~(f % 120 < 100 ? 0x0c : 0);
let snap = new Uint8Array(0);
let snapSum = '';
let samples = 0;
for (let f = 0; f < 900; f++) {
  a.runFrame(Uint8Array.of(pad(f), pad(f, 1)), true, true);
  samples += a.audioSamples().length;
  if (f === 449) {
    snap = a.saveState();
    snapSum = a.checksum();
  }
}
for (let f = 0; f < 900; f++) b.runFrame([pad(f), pad(f, 1)], f % 3 === 0, false);
ok(a.checksum() === b.checksum() && /^[0-9a-f]{16}$/.test(a.checksum()), `Uint8Array and number[] agree (render/audio off on one) ${a.checksum()}`);
ok(a.frame() === 900, 'frame() counts frames');
ok(Math.abs(samples / 900 - 48000 / a.fps) < 40, `audio ~798.7 samples/frame at 48 kHz (got ${(samples / 900).toFixed(1)})`);
ok(snap.length === a.saveState().length, `state size fixed (${snap.length} B)`);
b.loadState(snap);
ok(b.checksum() === snapSum && b.frame() === 450, 'loadState restores checksum and frame');
for (let f = 450; f < 900; f++) b.runFrame(Uint8Array.of(pad(f), pad(f, 1)), false, false);
ok(b.checksum() === a.checksum(), 'replay after load matches');
ok(a.checksum() === hashState(a.saveState(), 0), 'checksum() == hash_state(saveState(), 0) (the session hash)');

// Four Score: ports 3/4 count only with it on; switching mid-game (Crowd) is part of the state and replays.
const f1 = await mk(), f2 = await mk(), f3 = await mk();
f2.setFourPlayer(true);
for (let f = 0; f < 600; f++) {
  const four = [pad(f), pad(f, 1), pad(f, 2), pad(f, 3)];
  f1.runFrame(four, false, false);
  f2.runFrame(four, false, false);
  if (f === 300) f3.setFourPlayer(true);
  f3.runFrame(f < 300 ? [pad(f), pad(f, 1)] : four, false, false);
}
const off = await mk();
for (let f = 0; f < 600; f++) off.runFrame([pad(f), pad(f, 1)], false, false);
ok(f1.checksum() === off.checksum(), 'Four Score off: ports 3/4 ignored');
ok(f2.checksum() !== f1.checksum(), 'Four Score on: a different machine');
const s3 = f3.saveState();
const f4 = await mk();
f4.loadState(s3);
for (let f = 600; f < 700; f++) {
  f3.runFrame([pad(f), pad(f, 1), pad(f, 2), pad(f, 3)], false, false);
  f4.runFrame([pad(f), pad(f, 1), pad(f, 2), pad(f, 3)], false, false);
}
ok(f3.checksum() === f4.checksum(), 'Four Score switched on mid-game travels in the state (a fresh core that loads it agrees)');
const set4 = await NesLrCore.create(factory, meta.core_id, opts);
set4.setFourPlayer(true); // before the ROM, as game.ts freshCore does
set4.loadRom(rom);
const f2b = await mk();
f2b.setFourPlayer(true);
for (let f = 0; f < 300; f++) {
  set4.runFrame([pad(f), pad(f, 1), pad(f, 2), pad(f, 3)], false, false);
  f2b.runFrame([pad(f), pad(f, 1), pad(f, 2), pad(f, 3)], false, false);
}
ok(set4.checksum() === f2b.checksum(), 'setFourPlayer before loadRom = after');

// TV colour: palette only, never the machine.
const t1 = await mk(), t2 = await mk();
let px = 0;
for (let f = 0; f < 600; f++) {
  if (f % 100 === 50) t2.setNtsc(f % 200 === 50);
  t1.runFrame([pad(f)], true, true);
  t2.runFrame([pad(f)], true, true);
  if (f === 520) {
    const x = t1.frameRgba(), y = t2.frameRgba();
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) px++;
  }
}
ok(t1.checksum() === t2.checksum(), 'setNtsc switching keeps the checksum');
ok(px > 0, `setNtsc(true) changes the picture (${px} bytes at frame 520)`);

const before = b.checksum();
b.corrupt();
ok(b.checksum() !== before && b.frame() === 900, 'corrupt() changes the checksum, not the frame');
let diverged = 0;
for (let f = 900; f < 1200; f++) {
  a.runFrame([pad(f), pad(f, 1)], false, false);
  b.runFrame([pad(f), pad(f, 1)], false, false);
  if (f % 30 === 29 && a.checksum() !== b.checksum()) diverged++;
}
ok(diverged === 10, `corrupt() stays diverged (${diverged}/10 checks over 300 frames)`);
const buf = new Uint8Array(256 * 240 * 4);
a.runFrame([0], true, true);
a.frameInto(buf);
ok(new Set(new Uint32Array(buf.buffer)).size > 1, 'frameInto: more than one colour');
a.setSampleRate(44100);
let s441 = 0;
for (let f = 0; f < 120; f++) {
  a.runFrame([pad(f)], true, true);
  s441 += a.audioSamples().length;
}
ok(Math.abs(s441 / 120 - 44100 / a.fps) < 40, `setSampleRate(44100) ~734 samples/frame (got ${(s441 / 120).toFixed(1)})`);
ok(a.readRam(0, 2048).length === 2048 && a.readRam(0, 2048).some((x: number) => x !== 0), 'readRam: the 2 KiB work RAM');
ok(a.readRam(0x7ff, 8).length === 8, 'readRam out of range: zeros of the right length');
// The demo carts' result block (ENGINE.md): "CLRB" magic at $07F0 once a game has reported (lightcycles does at boot).
if (romPath.endsWith('lightcycles.nes')) {
  const r = a.readRam(0x7f0, 4);
  ok(String.fromCharCode(...r) === 'CLRB' || r.some((x: number) => x !== 0), `result block at $07F0 readable (${Array.from(r).join(',')})`);
}
// A pre-1.24 save (tetanes) or junk: refused with a clear message, and the core still runs.
const sum = a.checksum();
let msg = '';
try {
  a.loadState(new Uint8Array(snap.length + 40).fill(7));
} catch (e) {
  msg = e instanceof Error ? e.message : String(e);
}
ok(/older version of the NES emulator/.test(msg) && a.checksum() === sum, `a foreign state is refused cleanly ("${msg}")`);
let threw = false;
try {
  a.loadRom(rom);
} catch {
  threw = true;
}
ok(threw, 'second loadRom refused');
let bad = false;
try {
  const d = await NesLrCore.create(factory, meta.core_id, opts);
  d.loadRom(new Uint8Array(fs.readFileSync(path.join(root, 'core/libretro/roms/gbgate.gb'))));
} catch {
  bad = true;
}
ok(bad, 'a GB ROM is refused');
a.free();
let after = false;
try {
  a.checksum();
} catch {
  after = true;
}
ok(after, 'calls after free() throw');
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
