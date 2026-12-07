// Checks the shipping wrapper web/src/emu/libretro-core.ts (GbCore, the EmuCore for system 'gb')
// in Node against the committed pkg/mgba build. Run from web/ (it has tsx):
//   npx tsx ../core/libretro/gate/emucore-check.mts
// Exit status 0 = every check passed. The determinism gate proper is gate.mjs / all.sh; this covers
// the EmuCore surface the web app and the Rust JsMachine call.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { GbCore, gbHeader, GB_HZ } = await import(path.join(root, 'web/src/emu/libretro-core.ts'));
const { hashState } = await import(path.join(root, 'core/libretro/gate/gate-core.mjs'));
const factory = (await import(path.join(root, 'core/libretro/pkg/mgba/mgba.mjs'))).default;
const meta = JSON.parse(fs.readFileSync(path.join(root, 'core/libretro/pkg/mgba/mgba.json'), 'utf8'));
const mod = await WebAssembly.compile(fs.readFileSync(path.join(root, 'core/libretro/pkg/mgba/mgba.wasm')));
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

const rom = new Uint8Array(fs.readFileSync(path.join(root, 'core/libretro/roms/gbgate.gb')));
const h = gbHeader(rom);
ok(h.valid && h.title === 'GBGATE' && h.cgb === 'no', `gbHeader(gbgate) ${JSON.stringify(h)}`);
ok(!gbHeader(new Uint8Array(fs.readFileSync(path.join(root, 'roms/dist/pong.nes')))).valid, 'gbHeader(pong.nes) not valid');
ok(meta.core_id === `mgba-${meta.commit.slice(0, 8)}+lr${fs.readFileSync(path.join(root, 'core/libretro/host/VERSION'), 'utf8').trim()}`, `core id ${meta.core_id}`);

const a = await GbCore.create(factory, meta.core_id, opts);
const b = await GbCore.create(factory, meta.core_id, opts);
ok(a.system === 'gb' && a.coreId === meta.core_id, 'system gb, coreId from mgba.json');
ok(a.fps === 4194304 / 70224 && GB_HZ === a.fps && a.frameSize().w === 160 && a.frameSize().h === 144, 'fps/size before load');
a.loadRom(rom, 'gbgate.gb');
b.loadRom(rom, 'gbgate.gb');
ok(a.fps === GB_HZ, `fps after load is the same constant ${a.fps}`);
ok(a.frameSize().w === 160 && a.frameSize().h === 144, 'size 160x144 right after load');

const inp = (f: number) => Uint8Array.of(((f * 2654435761) >>> 24) & 0xf3);
let snap = new Uint8Array(0);
let snapSum = '';
let samples = 0;
for (let f = 0; f < 600; f++) {
  a.runFrame(inp(f), true, true);
  samples += a.audioSamples().length;
  if (f === 299) {
    snap = a.saveState();
    snapSum = a.checksum();
  }
}
for (let f = 0; f < 600; f++) b.runFrame(inp(f), f % 3 === 0, false);
ok(a.checksum() === b.checksum() && /^[0-9a-f]{16}$/.test(a.checksum()), `two instances agree (render/audio off on one) ${a.checksum()}`);
ok(a.frame() === 600, 'frame() counts frames');
ok(Math.abs(samples / 600 - 48000 / a.fps) < 20, `audio ~803.6 samples/frame at 48 kHz (got ${(samples / 600).toFixed(1)})`);
b.loadState(snap);
ok(b.checksum() === snapSum && b.frame() === 300, 'loadState restores checksum and frame');
for (let f = 300; f < 600; f++) b.runFrame(inp(f), false, false);
ok(b.checksum() === a.checksum(), 'replay after load matches');
ok(a.checksum() === hashState(a.saveState(), 0), 'checksum() == hash_state(saveState(), 0) (the session hash)');
const before = b.checksum();
b.corrupt();
ok(b.checksum() !== before && b.frame() === 600, 'corrupt() changes the checksum, not the frame');
const buf = new Uint8Array(160 * 144 * 4);
a.frameInto(buf);
ok(new Set(new Uint32Array(buf.buffer)).size > 1, 'frameInto: more than one colour');
a.setSampleRate(44100);
let s441 = 0;
for (let f = 0; f < 120; f++) {
  a.runFrame(inp(f), true, true);
  s441 += a.audioSamples().length;
}
ok(Math.abs(s441 / 120 - 44100 / a.fps) < 40, `setSampleRate(44100) ~738 samples/frame (got ${(s441 / 120).toFixed(1)})`);
ok(a.readRam(0x7f0, 8).every((x: number) => x === 0), 'readRam: zeros (no NES result block)');
let threw = false;
try {
  a.loadRom(rom);
} catch {
  threw = true;
}
ok(threw, 'second loadRom refused');
let bad = false;
try {
  const c = await GbCore.create(factory, meta.core_id, opts);
  c.loadRom(new Uint8Array(fs.readFileSync(path.join(root, 'roms/dist/pong.nes'))));
} catch {
  bad = true;
}
ok(bad, 'an NES ROM is refused');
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
