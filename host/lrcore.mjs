// LibretroCore: a libretro core (one Emscripten ES module per core, built by ../build.sh) behind
// the same surface the web client uses for tetanes' `Core` (core/wasm/src/lib.rs, docs/ENGINE.md):
//   loadRom, runFrame(inputs, render, audio), frameInto/frameRgba, audioSamples,
//   saveState/loadState, checksum, frame, readRam, frameSize.
// Works in Node and in browsers (plain ES module, no bundler). Used by the gate (gate/) and by the
// web app through web/src/emu/libretro.ts, so the gate tests exactly the code that ships.

export const RETRO_MEMORY_SAVE_RAM = 0;
export const RETRO_MEMORY_SYSTEM_RAM = 2;
export const RETRO_MEMORY_VIDEO_RAM = 3;

// RetroPad bit ids (RETRO_DEVICE_ID_JOYPAD_*).
export const RP = { B: 0, Y: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7, A: 8, X: 9, L: 10, R: 11, L2: 12, R2: 13, L3: 14, R3: 15 };

/**
 * Our 8-bit NES-style mask (web/src/emu/types.ts BTN: A=1 B=2 Select=4 Start=8 Up=16 Down=32
 * Left=64 Right=128) to a 16-bit RetroPad mask. Select..Right already sit on RetroPad bits 2..7;
 * only A and B move. Systems with more buttons (SNES X/Y/L/R, Genesis C/X/Y/Z) would carry a
 * u16 RetroPad mask per port on the wire instead.
 */
export function nesToRetroPad(m) {
  return (m & 0xfc) | ((m & 1) << RP.A) | ((m >> 1) & 1);
}

/** Linear resampler from the core's rate to `outRate`, stereo int16 in, mono f32 out.
 * Its phase is output-side state: it is not saved in snapshots (like tetanes' canonical APU
 * fields), so rollback never changes it and audio stays smooth across a rollback. */
class Resampler {
  constructor(inRate, outRate) {
    this.step = inRate / outRate;
    this.pos = 0;
    this.last = 0;
    this.identity = Math.abs(inRate - outRate) < 0.5;
  }
  run(heap16, ptr, frames) {
    const base = ptr >> 1;
    if (this.identity) {
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) out[i] = (heap16[base + 2 * i] + heap16[base + 2 * i + 1]) / 65536;
      return out;
    }
    const out = [];
    let pos = this.pos;
    const get = (i) => (i < 0 ? this.last : (heap16[base + 2 * i] + heap16[base + 2 * i + 1]) / 65536);
    while (pos < frames - 1) {
      const i = Math.floor(pos);
      const f = pos - i;
      out.push(get(i) * (1 - f) + get(i + 1) * f);
      pos += this.step;
    }
    this.pos = pos - frames;
    if (frames > 0) this.last = get(frames - 1);
    return Float32Array.from(out);
  }
}

export class LibretroCore {
  /** @param factory the Emscripten module factory (default export of dist/<core>/core.mjs) */
  static async create(factory, { wasmBinary, moduleOptions = {}, options = {}, sampleRate = 48000, print, fixups = true } = {}) {
    const m = await factory({
      ...moduleOptions,
      wasmBinary,
      print: print ?? (() => {}),
      printErr: print ?? ((s) => console.warn('[core]', s)),
    });
    const c = new LibretroCore(m, sampleRate);
    if (!fixups) m._lr_fixups_enable(0);
    c.api = m._lr_init();
    for (const [k, v] of Object.entries(options)) c.setOption(k, v);
    return c;
  }

  constructor(m, sampleRate) {
    this.m = m;
    this.outRate = sampleRate;
    this.ports = new Uint16Array(8);
    this.audio = new Float32Array(0);
    this.loaded = false;
    /** true: runFrame's inputs are raw 16-bit RetroPad masks (GBA, 1.22), false: 8-bit NES-style masks (GB). */
    this.retroPad = false;
  }

  str(p) { return this.m.UTF8ToString(p); }
  get name() { return this.str(this.m._lr_core_name()); }
  get version() { return this.str(this.m._lr_core_version()); }

  setOption(key, val) {
    const k = this.m.stringToNewUTF8(key);
    const v = this.m.stringToNewUTF8(String(val));
    this.m._lr_set_option(k, v);
    this.m._free(k);
    this.m._free(v);
  }

  loadRom(bytes, name = 'rom.bin') {
    const p = this.m._malloc(bytes.length);
    this.m.HEAPU8.set(bytes, p);
    const n = this.m.stringToNewUTF8(name);
    const r = this.m._lr_load(p, bytes.length, n);
    this.m._free(p);
    this.m._free(n);
    if (r !== 0) throw new Error(`retro_load_game failed (${r})`);
    this.fps = this.m._lr_fps();
    this.coreRate = this.m._lr_sample_rate();
    this.resampler = new Resampler(this.coreRate, this.outRate);
    this.bootFrames = this.m._lr_boot_frames();
    this.loaded = true;
  }

  /** Run one frame. `inputs`: one 8-bit NES-style mask per port (converted), or raw 16-bit
   * RetroPad masks when `retroPad` (default: the core's `retroPad` field; GBA). `render`/`audio`
   * false = a re-simulated rollback frame (the host tells the core via GET_AUDIO_VIDEO_ENABLE). */
  runFrame(inputs, render = true, audio = true, retroPad = this.retroPad) {
    // retro_run without a game calls through a null pointer in SameBoy ("null function").
    if (!this.loaded) throw new Error('no ROM loaded');
    for (let i = 0; i < 4; i++) {
      const v = inputs[i] ?? 0;
      this.m._lr_set_pad(i, retroPad ? v & 0xffff : nesToRetroPad(v));
    }
    this.m._lr_run((render ? 1 : 0) | (audio ? 2 : 0));
    // A GBA game can change its sound resolution (SOUNDBIAS) and with it the core's output rate
    // (mGBA tells the host via SET_SYSTEM_AV_INFO; Hat Wizard goes 32,768 -> 65,536 Hz): follow it, or
    // a frame's audio comes out twice as long. Output-side only (the resampler isn't in the state). GB's rate never moves.
    const rate = this.m._lr_sample_rate();
    if (rate !== this.coreRate && rate > 0) {
      this.coreRate = rate;
      this.resampler = new Resampler(rate, this.outRate);
    }
    if (audio) {
      const n = this.m._lr_audio_frames();
      this.audio = n ? this.resampler.run(this.m.HEAP16, this.m._lr_audio_ptr(), n) : new Float32Array(0);
    } else this.audio = new Float32Array(0);
  }

  /** Output rate for audioSamples(); takes effect from the next frame (output-side only). */
  setSampleRate(hz) {
    this.outRate = hz;
    if (this.loaded) this.resampler = new Resampler(this.coreRate, hz);
  }

  /** Drop the module. Emscripten has no explicit teardown: the instance and its memory go with
   * the last reference. Any call after free() throws. */
  free() {
    this.m = null;
    this.loaded = false;
  }

  frameSize() { return [this.m._lr_video_w(), this.m._lr_video_h()]; }
  frameRgba() {
    const [w, h] = this.frameSize();
    const p = this.m._lr_video_ptr();
    return p ? this.m.HEAPU8.slice(p, p + w * h * 4) : new Uint8Array(0);
  }
  frameInto(out) {
    const [w, h] = this.frameSize();
    const p = this.m._lr_video_ptr();
    if (p) out.set(this.m.HEAPU8.subarray(p, p + Math.min(out.length, w * h * 4)));
  }
  /** Mono f32 samples at `sampleRate` produced by the last frame. */
  audioSamples() { return this.audio; }
  /** Raw stereo frames the core produced last frame (before resampling). */
  rawAudioFrames() { return this.m._lr_audio_frames(); }

  stateSize() { return this.m._lr_state_size(); }
  saveState() {
    const p = this.m._lr_save();
    if (!p) throw new Error('retro_serialize failed');
    return this.m.HEAPU8.slice(p, p + this.stateSize());
  }
  /** Serialize into the module's scratch buffer only (no copy out): the pure core cost. */
  saveStateInPlace() { return this.m._lr_save(); }
  loadState(bytes) {
    const p = this.m._malloc(bytes.length);
    this.m.HEAPU8.set(bytes, p);
    const r = this.m._lr_load_state(p, bytes.length);
    this.m._free(p);
    if (r !== 0) throw new Error(`retro_unserialize failed (${r})`);
  }
  /** NES (FCEUmm, 1.24): the Four Score adapter (ports 3/4 as gamepads). Part of the machine: in the state, so in the checksum. */
  /** 1.24 cartridge clock (mGBA GB/GBA modules): the RTC reads `wallMs` now (wall time written as UTC ms). `rebase`
   *  false = a power-on start; true = a resume (the clock jumps to wallMs at the current frame). Part of the state. */
  setRtc(wallMs, rebase = false) {
    if (!this.m._lr_rtc_set) throw new Error('this core has no cartridge clock');
    this.m._lr_rtc_set(wallMs, rebase ? 1 : 0);
  }

  /** What the cartridge clock reads now (ms, UTC-written wall time); null for a core without one. */
  rtcNow() {
    return this.m._lr_rtc_now ? this.m._lr_rtc_now() : null;
  }

  get hasRtc() {
    return !!this.m._lr_rtc_set;
  }

  setFourPlayer(on) {
    if (!this.m._lr_nes_set_four) throw new Error('this core has no Four Score');
    this.m._lr_nes_set_four(on ? 1 : 0);
  }
  checksum() { return BigInt.asUintN(64, BigInt(this.m._lr_checksum())).toString(16).padStart(16, '0'); }
  videoHash() { return BigInt.asUintN(64, BigInt(this.m._lr_video_hash())).toString(16).padStart(16, '0'); }
  frame() { return this.m._lr_frame(); }
  quirks() { return this.m._lr_quirks(); }
  readRam(addr, len, id = RETRO_MEMORY_SYSTEM_RAM) {
    const p = this.m._lr_mem_ptr(id);
    const n = this.m._lr_mem_size(id);
    if (!p || addr + len > n) throw new Error('readRam: out of range');
    return this.m.HEAPU8.slice(p + addr, p + addr + len);
  }
  /** The cart's save memory as the core reports it (libretro SAVE_RAM): GB cart RAM, GBA SRAM/flash/EEPROM
   * (128 KiB until mGBA has detected the save type). `written`: any byte differs from an erased chip (0xFF) or 0. */
  saveRamInfo() {
    const n = this.m._lr_mem_size(RETRO_MEMORY_SAVE_RAM);
    const p = this.m._lr_mem_ptr(RETRO_MEMORY_SAVE_RAM);
    const bytes = n && p ? this.m.HEAPU8.slice(p, p + n) : new Uint8Array(0);
    let ff = 0, zero = 0;
    for (const x of bytes) { if (x === 0xff) ff++; else if (x === 0) zero++; }
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193) >>> 0;
    return { size: n, written: n > 0 && ff !== n && zero !== n, hash: h.toString(16).padStart(8, '0') };
  }
  /** Environment commands the core asked for: [{cmd, experimental, ok}]. */
  envReport() {
    const out = [];
    for (let i = 0; i < this.m._lr_env_count(); i++) {
      const v = this.m._lr_env_at(i) >>> 0;
      out.push({ cmd: v & 0xffff, experimental: !!(v & 0x10000), ok: !!(v & 0x20000) });
    }
    return out;
  }
}

export const QUIRK_NAMES = ['INCOMPLETE', 'MUST_INITIALIZE', 'CORE_VARIABLE_SIZE', 'FRONT_VARIABLE_SIZE', 'SINGLE_SESSION', 'ENDIAN_DEPENDENT', 'PLATFORM_DEPENDENT'];
export function quirkList(q) { return QUIRK_NAMES.filter((_, i) => q & (1 << i)); }

/** mGBA options for a GB/GBC cart, used by the shipping loader and the gate alike (they are part
 * of the machine: every peer must use the same ones). The model follows the cart header's CGB flag
 * (0x143 bit 7: CGB-enhanced or CGB-only -> Game Boy Color, else Game Boy); never Super Game Boy,
 * and no SGB borders, so the picture is always 160x144. */
export function gbOptions(rom) {
  const cgb = rom && rom.length > 0x143 && (rom[0x143] & 0x80) !== 0;
  return { mgba_gb_model: cgb ? 'Game Boy Color' : 'Game Boy', mgba_sgb_borders: 'OFF' };
}

/** mGBA options for a GBA cart (pkg/mgba-gba), used by the shipping loader and the gate alike.
 * - no BIOS file, ever: mGBA's built-in HLE BIOS (our host has no system directory and fopen fails anyway);
 * - idle-loop removal off: "Remove Known" (mGBA's default) halts the CPU at known idle loops of some
 *   commercial games with a toggle (gba->haltPending) that isn't in the snapshot, so a machine loaded
 *   from a state could halt one iteration apart from the one that saved it; homebrew has no known
 *   loops, so this only costs speed on bring-your-own copies;
 * - solar sensor fixed at 0 (the first listed value would ask the device's sensor), no Game Boy Player
 *   rumble, no frameskip, no audio low-pass (output-side history), opposing directions filtered
 *   (mGBA's default; stateless). */
export function gbaOptions() {
  return {
    mgba_use_bios: 'OFF',
    mgba_skip_bios: 'OFF',
    mgba_idle_optimization: "Don't Remove",
    mgba_solar_sensor_level: '0',
    mgba_force_gbp: 'OFF',
    mgba_frameskip: '0',
    mgba_audio_low_pass_filter: 'disabled',
    mgba_allow_opposing_directions: 'no',
  };
}

/** GBA cart header check: the fixed byte 0x96 at 0xB2 and the header complement at 0xBD
 * (-(sum of 0xA0..0xBC) - 0x19), which every real cart and homebrew build (gbafix) sets. The
 * Nintendo logo at 0x04 is checked by the web's detectSystem; the HLE BIOS doesn't check it. */
export function gbaHeader(rom) {
  if (!rom || rom.length < 0xc0) return { valid: false, fixed: false, title: '', code: '' };
  let c = 0;
  for (let i = 0xa0; i <= 0xbc; i++) c = (c - rom[i]) & 0xff;
  c = (c - 0x19) & 0xff;
  const str = (a, n) => { let s = ''; for (let i = a; i < a + n && rom[i]; i++) s += rom[i] >= 0x20 && rom[i] < 0x7f ? String.fromCharCode(rom[i]) : ''; return s.trim(); };
  const fixed = rom[0xb2] === 0x96;
  return { valid: fixed && c === rom[0xbd], fixed, title: str(0xa0, 12), code: str(0xac, 4) };
}

/** FCEUmm options for an NES cart (pkg/fceumm, 1.24), used by the web loader and the gate alike: every option pinned (the host's v0 options default to the
 * first listed value, which for the volume options is 0). 256x240, NTSC, RAM powers on as zeros like tetanes, no turbo,
 * opposing directions cancelled, the sprite limit kept, Four Score adapter for ports 3/4 when they are connected. */
export function fceummOptions() {
  return {
    fceumm_region: "NTSC",
    fceumm_game_genie: "disabled",
    fceumm_aspect: "8:7 PAR",
    fceumm_overscan: "disabled",
    fceumm_overscan_h_left: "0",
    fceumm_overscan_h_right: "0",
    fceumm_overscan_v_top: "0",
    fceumm_overscan_v_bottom: "0",
    fceumm_palette: "default",
    fceumm_ntsc_filter: "disabled",
    fceumm_hdpacks: "disabled",
    fceumm_sndrate_hint: "48KHz",
    fceumm_sndquality: "Low",
    fceumm_sndlowpass: "disabled",
    fceumm_removetrianglenoise: "disabled",
    fceumm_reducedmcpopping: "disabled",
    fceumm_sndstereodelay: "disabled",
    fceumm_swapduty: "disabled",
    fceumm_sndvolume: "7",
    fceumm_apu_1: "enabled",
    fceumm_apu_2: "enabled",
    fceumm_apu_3: "enabled",
    fceumm_apu_4: "enabled",
    fceumm_apu_5: "enabled",
    fceumm_apu_fds: "100",
    fceumm_apu_s5b: "100",
    fceumm_apu_n163: "100",
    fceumm_apu_vrc6: "100",
    fceumm_apu_vrc7: "100",
    fceumm_apu_mmc5: "100",
    fceumm_turbo_enable: "None",
    fceumm_turbo_delay: "3",
    fceumm_up_down_allowed: "disabled",
    fceumm_nospritelimit: "disabled",
    fceumm_overclocking: "disabled",
    fceumm_ramstate: "fill $00",
  };
}
