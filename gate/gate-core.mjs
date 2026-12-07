// The per-core gate, environment-neutral: runs in Node and in browsers.
// An adapter gives: create(opts) -> core with loadRom, runFrame(inputs, render, audio),
// saveState, loadState, checksum, frame, frameRgba, audioSamples, stateSize.
// Every check uses the same scripted inputs, so results from different environments
// (Node, Chromium, Firefox) can be compared by their hash chains.

export const now = () => (globalThis.performance ?? Date).now();

/** Scripted inputs: xorshift32, held runs of 2..40 frames, 2 ports, D-pad + A/B/Start/Select.
 * `pad16` (GBA, 1.22): u16 RetroPad masks over the GBA's 10 buttons (B, Select, Start, D-pad, A, L, R);
 * the 8-bit script is unchanged byte for byte (GB/NES chains stay comparable with earlier runs). */
export const GBA_BUTTONS = 0x0dfd; // RetroPad B=0 Select=2 Start=3 Up..Right=4-7 A=8 L=10 R=11
export function script(frames, seed = 0x5eed1234, pad16 = false, ports = 2) {
  let s = seed >>> 0 || 1;
  const rnd = () => ((s ^= s << 13), (s ^= s >>> 17), (s ^= s << 5), (s >>> 0));
  // ports > 2 (1.24: NES Four Score carts) appends ports 3-4; the 2-port script is unchanged byte for byte.
  const out = pad16 ? new Uint16Array(frames * ports) : new Uint8Array(frames * ports);
  out.ports = ports;
  for (let p = 0; p < ports; p++) {
    let f = 0;
    while (f < frames) {
      const run = 2 + (rnd() % 39);
      let m = pad16 ? rnd() & GBA_BUTTONS : rnd() & 0xff;
      if (rnd() % 3 === 0) m = 0; // idle runs
      if (f < 240) m &= ~0x0c; // no Start/Select while the cart boots (same bits in both layouts)
      for (let i = 0; i < run && f < frames; i++, f++) out[f * ports + p] = m;
    }
  }
  return out;
}

const P = (sc) => sc.ports ?? 2;
const inputsAt = (sc, f) => sc.subarray(f * P(sc), f * P(sc) + P(sc));

/** FNV-1a 32 over a byte view (for audio/video chains computed in JS). */
function fnv(h, bytes) {
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193) >>> 0;
  return h;
}

function chainHashes(list) {
  let h = 0x811c9dc5;
  for (const x of list) for (let i = 0; i < x.length; i++) h = Math.imul(h ^ x.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

function stats(arr) {
  const a = [...arr].sort((x, y) => x - y);
  const avg = a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  return { avg: +avg.toFixed(4), p50: +q(0.5).toFixed(4), p95: +q(0.95).toFixed(4), max: +a[a.length - 1].toFixed(4) };
}

/** Straight run: every frame rendered + mixed; records state, video and audio hashes. */
function straight(core, sc, frames, { render = true, audio = true, every = 1 } = {}) {
  const st = [];
  let vh = 0x811c9dc5;
  let ah = 0x811c9dc5;
  for (let f = 0; f < frames; f++) {
    core.runFrame(inputsAt(sc, f), render, audio);
    if ((f + 1) % every === 0) st.push(core.checksum());
    if (render) vh = fnv(vh, core.frameRgba());
    if (audio) {
      const a = core.audioSamples();
      ah = fnv(ah, new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    }
  }
  return { st, video: vh.toString(16), audio: ah.toString(16) };
}

function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}

/**
 * GGPO-style rollback stress: run ahead on predicted inputs (the remote port repeats its last
 * known input), learn the real remote inputs 0..lagMax frames late, load the saved state of the
 * first mispredicted frame and re-simulate with the real inputs (headless except the last frame).
 * Whenever every input up to now is known, the current state is final: its hash must equal the
 * straight run's hash for that frame.
 */
function rollback(core, sc, frames, { lagMax = 8, seed = 7 } = {}) {
  let s = seed;
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0), s >>> 16);
  const ring = new Map(); // frame g -> state before frame g
  const used = new Int16Array(frames).fill(-1); // remote input used when g was last simulated
  const checkpoints = new Map(); // frame g -> hash of the state after g
  let known = -1;
  let rollbacks = 0;
  let resim = 0;
  const tickMs = [];
  // Port 0 is local; every other port is remote (predicted: its last known input repeats).
  const np = P(sc);
  const used4 = np > 2 ? new Int32Array(frames).fill(-1) : null;
  const remotes = (g) => { const x = []; for (let p = 1; p < np; p++) x.push(sc[g * np + p]); return x; };
  const key = (rs) => (np > 2 ? rs.reduce((k, v) => k * 4096 + v, 0) : rs[0]);
  const remoteFor = (g) => (g <= known ? remotes(g) : known >= 0 ? remotes(known) : remotes(0).map(() => 0));
  const sim = (g, render, audio) => {
    const r = remoteFor(g);
    if (used4) used4[g] = key(r); else used[g] = r[0];
    core.runFrame(new sc.constructor([sc[g * np], ...r]), render, audio);
  };
  const learn = (f, newKnown) => {
    let wrong = -1;
    for (let g = known + 1; g <= newKnown; g++) if ((used4 ? used4[g] : used[g]) !== key(remotes(g))) { wrong = g; break; }
    known = Math.max(known, newKnown);
    if (wrong < 0) return;
    rollbacks++;
    core.loadState(ring.get(wrong));
    for (let g = wrong; g < f; g++) {
      ring.set(g, core.saveState());
      sim(g, g === f - 1, false);
      resim++;
    }
  };
  for (let f = 0; f < frames; f++) {
    const t0 = now();
    const lag = rnd() % (lagMax + 1);
    learn(f, Math.min(f - 1, Math.max(known, f - 1 - lag)));
    if (known === f - 1 && f > 0) checkpoints.set(f - 1, core.checksum());
    ring.set(f, core.saveState());
    ring.delete(f - 64);
    sim(f, true, true);
    tickMs.push(now() - t0);
  }
  learn(frames, frames - 1);
  checkpoints.set(frames - 1, core.checksum());
  return { checkpoints, rollbacks, resim, tick: stats(tickMs) };
}

/** Timings. `budgetMs` = phone budget for one core frame (1.15 guess budget: <=5 ms for cap 6). */
function cost(core, sc, frames) {
  const fr = [];
  const head = [];
  const ser = [];
  const serCopy = [];
  const unser = [];
  const chk = [];
  for (let f = 0; f < frames; f++) {
    const inp = inputsAt(sc, f);
    let t = now();
    core.runFrame(inp, true, true);
    fr.push(now() - t);
    t = now();
    const s = core.saveState();
    serCopy.push(now() - t);
    if (core.saveStateInPlace) {
      t = now();
      core.saveStateInPlace();
      ser.push(now() - t);
    }
    t = now();
    core.loadState(s);
    unser.push(now() - t);
    t = now();
    core.checksum();
    chk.push(now() - t);
    t = now();
    core.runFrame(inp, false, false); // a re-simulated frame (state moves on: fine for timing)
    head.push(now() - t);
  }
  // Worst rollback tick: load + 7 headless re-sims + 1 rendered frame (8-frame window).
  const rb = [];
  for (let k = 0; k < Math.min(60, frames); k++) {
    const s = core.saveState();
    const t = now();
    core.loadState(s);
    for (let i = 0; i < 8; i++) {
      core.saveState();
      core.runFrame(inputsAt(sc, k), i === 7, i === 7);
    }
    rb.push(now() - t);
  }
  const state = core.saveState();
  let used = state.length;
  while (used > 0 && state[used - 1] === 0) used--;
  return {
    frameMs: stats(fr),
    headlessMs: stats(head),
    serializeMs: ser.length ? stats(ser) : null,
    serializeCopyMs: stats(serCopy),
    unserializeMs: stats(unser),
    checksumMs: stats(chk),
    rollback8Ms: stats(rb),
    stateBytes: state.length,
    stateBytesUsed: used,
  };
}

/**
 * Run the gate on one adapter. `make()` must return a FRESH core (its own module instance for
 * libretro cores). `skewClock(ms)` (optional) shifts the environment's wall clock for the next
 * make() so a core that reads the clock at boot is caught.
 */
/** hash_state(bytes, 0) from core/netplay/src/emu.rs (what the Rust session's stateHash()/hashAt()
 * use), in JS: FNV-1a style over little-endian u64 words with an xorshift, then the tail bytes. */
export function hashState(bytes, frame = 0) {
  const M = (1n << 64n) - 1n;
  let h = (0xcbf29ce484222325n ^ BigInt(frame)) & M;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n8 = bytes.length - (bytes.length % 8);
  for (let i = 0; i < n8; i += 8) {
    h ^= dv.getBigUint64(i, true);
    h = (h * 0x100000001b3n) & M;
    h ^= h >> 29n;
  }
  for (let i = n8; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]);
    h = (h * 0x100000001b3n) & M;
  }
  return h.toString(16).padStart(16, '0');
}

export async function runGate({ make: make0, rom, romName, frames = 3600, costFrames = 600, skewClock, log = () => {}, requireStateHash = false, pad16 = false, four = false }) {
  const sc = script(frames, undefined, pad16, four ? 4 : 2);
  // Four Score carts (1.24 NES): every instance gets the adapter right after its ROM, as the web does.
  const make = !four ? make0 : async () => { const c = await make0(); const lr = c.loadRom.bind(c); c.loadRom = (b, n) => { c.setFourPlayer(true); lr(b, n); c.setFourPlayer(true); }; return c; };
  const res = { frames, env: {} };
  if (pad16) res.input = 'u16 RetroPad';
  if (four) res.input = 'Four Score, 4 ports';

  log('A: straight run');
  const a = await make();
  a.loadRom(rom, romName);
  const t0 = now();
  const A = straight(a, sc, frames);
  res.straightMs = +(now() - t0).toFixed(1);
  res.finalHash = A.st[A.st.length - 1];
  res.chain = chainHashes(A.st);
  res.videoChain = A.video;
  res.audioChain = A.audio;
  if (a.envReport) res.env.commands = a.envReport();
  if (a.quirks) res.env.quirks = a.quirks();
  if (a.fps) res.env.fps = a.fps;
  if (a.coreRate) res.env.sampleRate = a.coreRate;
  res.env.frameSize = a.frameSize ? a.frameSize() : null;
  // A blank screen with matching hashes is still a failure (every instance equally wrong).
  const px = a.frameRgba();
  const colours = new Set();
  for (let i = 0; i < px.length; i += 4) colours.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
  res.distinctColours = colours.size;
  res.lastFrame = px;

  log('B: second instance' + (skewClock ? ' (wall clock +36 h)' : ''));
  if (skewClock) skewClock(36 * 3600 * 1000);
  const b = await make();
  if (skewClock) skewClock(0);
  b.loadRom(rom, romName);
  const B = straight(b, sc, frames);
  res.twoInstances = { firstDiff: firstDiff(A.st, B.st), video: A.video === B.video, audio: A.audio === B.audio };

  log('C: headless run (no render, no audio)');
  const c = await make();
  c.loadRom(rom, romName);
  const C = straight(c, sc, frames, { render: false, audio: false });
  res.headless = { firstDiff: firstDiff(A.st, C.st) };

  log('D: save at N/2 -> load into a fresh instance -> replay');
  const half = frames >> 1;
  const d = await make();
  d.loadRom(rom, romName);
  straight(d, sc, half, { every: frames + 1 });
  const snap = d.saveState();
  const e = await make();
  e.loadRom(rom, romName);
  e.loadState(snap);
  const E = [];
  for (let f = half; f < frames; f++) {
    e.runFrame(inputsAt(sc, f), true, true);
    E.push(e.checksum());
  }
  res.saveLoadReplay = { firstDiff: firstDiff(A.st.slice(half), E), crossInstance: true };
  // Same instance: rewind to the snapshot after running on, replay again.
  for (let f = half; f < frames; f++) e.runFrame(inputsAt(sc, f), false, false);
  e.loadState(snap);
  const E2 = [];
  for (let f = half; f < frames; f++) {
    e.runFrame(inputsAt(sc, f), true, true);
    E2.push(e.checksum());
  }
  res.rewindReplay = { firstDiff: firstDiff(A.st.slice(half), E2) };
  // Save memory (1.22, GBA save types; GB cart RAM too): the straight run's save chip at the end vs the instance
  // that loaded the N/2 snapshot and replayed. Equal = the save memory travels inside the state.
  if (a.saveRamInfo) {
    const sa = a.saveRamInfo();
    const se = e.saveRamInfo();
    res.saveRam = { size: sa.size, written: sa.written, hash: sa.hash, sameAfterLoad: sa.hash === se.hash && sa.size === se.size };
  }

  log('R: rollback stress (predicted remote input, lag 0..8)');
  const r = await make();
  r.loadRom(rom, romName);
  const R = rollback(r, sc, frames);
  let bad = -1;
  for (const [g, h] of [...R.checkpoints].sort((x, y) => x[0] - y[0])) if (A.st[g] !== h) { bad = g; break; }
  res.rollback = { firstDiff: bad, checkpoints: R.checkpoints.size, rollbacks: R.rollbacks, resimFrames: R.resim, tickMs: R.tick };

  log('cost');
  const k = await make();
  k.loadRom(rom, romName);
  res.cost = cost(k, sc, costFrames);

  // Contract rule (ENGINE.md "Other cores"): an EmuCore's checksum() equals hash_state(saveState(), 0),
  // because watchers/solo pages compare core.checksum() with players' session.hashAt().
  {
    let ok = true;
    for (let f = 0; f < 120 && ok; f++) {
      k.runFrame(inputsAt(sc, f), false, false);
      ok = k.checksum() === hashState(k.saveState(), 0);
    }
    res.checksumIsStateHash = ok;
  }

  res.pass =
    (!requireStateHash || res.checksumIsStateHash) &&
    res.distinctColours > 1 &&
    res.twoInstances.firstDiff === -1 && res.twoInstances.video && res.twoInstances.audio &&
    res.headless.firstDiff === -1 && res.saveLoadReplay.firstDiff === -1 &&
    res.rewindReplay.firstDiff === -1 && res.rollback.firstDiff === -1 &&
    // GB: informational only (mGBA's GB SAVE_RAM buffer lags the live cart RAM by a few frames; the
    // live RAM is what travels in GB states, cores/mgba.c). GBA: the buffer is the live chip, so required.
    (!pad16 || !res.saveRam || res.saveRam.sameAfterLoad);
  return res;
}
