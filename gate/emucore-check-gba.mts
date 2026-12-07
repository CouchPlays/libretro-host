// Checks the shipping wrapper web/src/emu/libretro-gba-core.ts (GbaCore, the EmuCore for system 'gba', 1.22) in
// Node against the committed pkg/mgba-gba build. Run from web/ (it has tsx):
//   npx tsx ../core/libretro/gate/emucore-check-gba.mts [rom path relative to the product root]
// Exit status 0 = every check passed. Determinism proper is gate.mjs / all.sh; this covers the EmuCore surface the
// web app and the Rust JsMachine call, and both input layouts (u16 per port, or little-endian u16 pairs in bytes).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { GbaCore, readGbaHeader, GBA_HZ, GBA_PAD } = await import(path.join(root, 'web/src/emu/libretro-gba-core.ts'));
const { hashState } = await import(path.join(root, 'core/libretro/gate/gate-core.mjs'));
const factory = (await import(path.join(root, 'core/libretro/pkg/mgba-gba/mgba-gba.mjs'))).default;
const meta = JSON.parse(fs.readFileSync(path.join(root, 'core/libretro/pkg/mgba-gba/mgba-gba.json'), 'utf8'));
const gbMeta = JSON.parse(fs.readFileSync(path.join(root, 'core/libretro/pkg/mgba/mgba.json'), 'utf8'));
const mod = await WebAssembly.compile(fs.readFileSync(path.join(root, 'core/libretro/pkg/mgba-gba/mgba-gba.wasm')));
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

const romPath = process.argv[2] ?? 'core/libretro/roms/gbagate-sram.gba';
const rom = new Uint8Array(fs.readFileSync(path.join(root, romPath)));
const h = readGbaHeader(rom);
ok(h.valid, `readGbaHeader(${path.basename(romPath)}) ${JSON.stringify(h)}`);
ok(!readGbaHeader(new Uint8Array(fs.readFileSync(path.join(root, 'roms/dist/pong.nes')))).fixed, 'readGbaHeader(pong.nes) not GBA');
ok(meta.core_id === `mgba-${meta.commit.slice(0, 8)}+lr${meta.lr_version}` && meta.system === 'gba', `core id ${meta.core_id}`);
ok(meta.core_id !== gbMeta.core_id && meta.commit === gbMeta.commit, `differs from the GB module's id ${gbMeta.core_id}, same commit`);

const a = await GbaCore.create(factory, meta.core_id, opts);
const b = await GbaCore.create(factory, meta.core_id, opts);
ok(a.system === 'gba' && a.inputBits === 16 && a.coreId === meta.core_id, 'system gba, inputBits 16, coreId from mgba-gba.json');
ok(a.fps === 16777216 / 280896 && GBA_HZ === a.fps && a.frameSize().w === 240 && a.frameSize().h === 160, 'fps/size before load');
a.loadRom(rom, 'a.gba');
b.loadRom(rom, 'b.gba');
ok(a.fps === GBA_HZ && a.frameSize().w === 240 && a.frameSize().h === 160, 'fps and 240x160 right after load');

const pad = (f: number) => (f % 50 < 25 ? ((f * 2654435761) >>> 20) & 0x0df3 : 0) | (f % 97 < 9 ? GBA_PAD.L : 0) | (f % 61 < 5 ? GBA_PAD.R : 0);
let snap = new Uint8Array(0);
let snapSum = '';
let samples = 0;
for (let f = 0; f < 900; f++) {
  a.runFrame(Uint16Array.of(pad(f), 0x0fff), true, true); // port 1 ignored by a GBA
  samples += a.audioSamples().length;
  if (f === 449) {
    snap = a.saveState();
    snapSum = a.checksum();
  }
}
// Same masks as little-endian u16 pairs (the u16 wire bytes), render/audio mostly off.
for (let f = 0; f < 900; f++) b.runFrame(Uint8Array.of(pad(f) & 0xff, pad(f) >> 8), f % 3 === 0, false);
ok(a.checksum() === b.checksum() && /^[0-9a-f]{16}$/.test(a.checksum()), `Uint16Array and LE byte pairs agree (render/audio off on one) ${a.checksum()}`);
ok(a.frame() === 900, 'frame() counts frames');
ok(Math.abs(samples / 900 - 48000 / a.fps) < 40, `audio ~803.6 samples/frame at 48 kHz (got ${(samples / 900).toFixed(1)})`);
ok(snap.length === a.saveState().length, `state size fixed (${snap.length} B)`);
b.loadState(snap);
ok(b.checksum() === snapSum && b.frame() === 450, 'loadState restores checksum and frame');
for (let f = 450; f < 900; f++) b.runFrame([pad(f)], false, false);
ok(b.checksum() === a.checksum(), 'replay after load matches (number[] input)');
ok(a.checksum() === hashState(a.saveState(), 0), 'checksum() == hash_state(saveState(), 0) (the session hash)');
// L and R are real inputs: a run with them stripped ends elsewhere (the test carts fold every button into their state).
const c = await GbaCore.create(factory, meta.core_id, opts);
c.loadRom(rom);
for (let f = 0; f < 900; f++) c.runFrame([pad(f) & ~(GBA_PAD.L | GBA_PAD.R)], false, false);
if (romPath.includes('gbagate')) ok(c.checksum() !== a.checksum(), 'L/R change the machine');
else console.log(`info L/R ${c.checksum() !== a.checksum() ? 'change' : "don't change"} this game's machine in 900 frames (game-dependent)`);
const before = b.checksum();
b.corrupt();
ok(b.checksum() !== before && b.frame() === 900, 'corrupt() changes the checksum, not the frame');
let diverged = 0;
for (let f = 900; f < 1200; f++) {
  a.runFrame([pad(f)], false, false);
  b.runFrame([pad(f)], false, false);
  if (f % 30 === 29 && a.checksum() !== b.checksum()) diverged++;
}
ok(diverged === 10, `corrupt() stays diverged (${diverged}/10 checks over 300 frames)`);
const buf = new Uint8Array(240 * 160 * 4);
a.runFrame([0], true, true);
a.frameInto(buf);
ok(new Set(new Uint32Array(buf.buffer)).size > 1, 'frameInto: more than one colour');
a.setSampleRate(44100);
let s441 = 0;
for (let f = 0; f < 120; f++) {
  a.runFrame([pad(f)], true, true);
  s441 += a.audioSamples().length;
}
ok(Math.abs(s441 / 120 - 44100 / a.fps) < 40, `setSampleRate(44100) ~738 samples/frame (got ${(s441 / 120).toFixed(1)})`);
ok(a.readRam(0x7f0, 8).every((x: number) => x === 0), 'readRam: zeros');
let threw = false;
try {
  a.loadRom(rom);
} catch {
  threw = true;
}
ok(threw, 'second loadRom refused');
let bad = false;
try {
  const d = await GbaCore.create(factory, meta.core_id, opts);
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
