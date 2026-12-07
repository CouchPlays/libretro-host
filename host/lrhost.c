// Couch Plays libretro host shim. Linked into each core's own wasm module
// (one module per core, so a GPL core never links with our netplay code: this file is MIT, and
// linked with a GPL core it is conveyed under that core's licence terms).
//
// It is the libretro *frontend* side, reduced to what rollback netplay needs:
//   - fixed inputs per frame (RetroPad bitmask per port, set before lr_run);
//   - video converted to RGBA8 into one host buffer;
//   - audio collected per frame (int16 stereo at the core's rate; JS resamples);
//   - serialize / unserialize with our u32 frame-counter prefix (same layout as tetanes' Emu);
//   - a 64-bit state hash computed here, so JS never hashes 50 KB per frame;
//   - core options from a JS-supplied table, defaults from the core's own declarations;
//   - a record of every environment command the core asked for (the gate reports it).
// No threads, no filesystem, no wall clock: anything that needs one is refused.

#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <time.h>
#include <emscripten/emscripten.h>
#include <emscripten/html5.h>
#include "libretro.h"

// Older libretro.h copies (mGBA's) predate these; values from libretro-common.
#ifndef RETRO_ENVIRONMENT_GET_SAVESTATE_CONTEXT
#define RETRO_ENVIRONMENT_GET_SAVESTATE_CONTEXT (72 | RETRO_ENVIRONMENT_EXPERIMENTAL)
#define RETRO_SAVESTATE_CONTEXT_ROLLBACK_NETPLAY 3
#endif
#ifndef RETRO_ENVIRONMENT_GET_TARGET_SAMPLE_RATE
#define RETRO_ENVIRONMENT_GET_TARGET_SAMPLE_RATE (81 | RETRO_ENVIRONMENT_EXPERIMENTAL)
#endif

#define KEEP EMSCRIPTEN_KEEPALIVE
#define MAX_PORTS 8
#define MAX_OPTS 128

// Per-core determinism fixups (cores/<name>.c). Called before retro_init and before each load.
extern void lr_core_fixups(void);
// Per-core hook run before every serialize, to make snapshot bytes canonical (cores/<name>.c).
extern void lr_core_pre_serialize(void);
// Per-core extra state the core leaves out of retro_serialize but that changes emulation
// (SameBoy: held keys and the joypad's change flags). Appended after the core's bytes.
// Per-core output-side byte ranges inside the core's own snapshot (audio filter charge, rendered
// sample buffers). Zeroed in saved snapshots so peers hash alike; on load the live values are kept.
// Returns false past the last range.
extern bool lr_core_canon_range(int i, size_t *off, size_t *len);
extern size_t lr_core_extra_size(void);
extern void lr_core_extra_save(uint8_t *out);
extern void lr_core_extra_load(const uint8_t *in);

static uint16_t pads[MAX_PORTS];
static enum retro_pixel_format pixfmt = RETRO_PIXEL_FORMAT_0RGB1555;
static uint8_t *vid;
static unsigned vid_w, vid_h, vid_cap;
static int16_t *aud;
static size_t aud_frames, aud_cap;
static int av_flags = 3; // bit 0 video, bit 1 audio (RETRO_ENVIRONMENT_GET_AUDIO_VIDEO_ENABLE)
static uint64_t quirks;
static uint32_t frame_no;
static bool opt_dirty;
static struct retro_system_av_info av;
static struct retro_system_info sys;
static uint8_t *rom_copy;
static uint8_t *state_buf;
static size_t state_cap;

#ifdef LR_GAME_INFO_EXT
static struct retro_game_info_ext game_ext;
#endif
static struct { char key[96]; char val[160]; bool set; } opts[MAX_OPTS];
static int n_opts;

// Environment commands seen: low 16 bits of the command, plus whether we said yes.
static int fixups_on = 1;
static int boot_frames;
KEEP uint8_t *lr_save(void);
static uint32_t env_seen[256];
static int n_env_seen;

static void note_env(unsigned cmd, bool ok) {
  uint32_t v = (cmd & 0xffff) | ((cmd & RETRO_ENVIRONMENT_EXPERIMENTAL) ? 0x10000 : 0) | (ok ? 0x20000 : 0);
  for (int i = 0; i < n_env_seen; i++)
    if ((env_seen[i] & 0x1ffff) == (v & 0x1ffff)) { env_seen[i] |= v; return; }
  if (n_env_seen < 256) env_seen[n_env_seen++] = v;
}

static int find_opt(const char *key) {
  for (int i = 0; i < n_opts; i++) if (!strcmp(opts[i].key, key)) return i;
  return -1;
}

static void declare_opt(const char *key, const char *def) {
  if (find_opt(key) >= 0 || n_opts >= MAX_OPTS) return;
  snprintf(opts[n_opts].key, sizeof opts[n_opts].key, "%s", key);
  snprintf(opts[n_opts].val, sizeof opts[n_opts].val, "%s", def ? def : "");
  opts[n_opts].set = false;
  n_opts++;
}

static void log_cb(enum retro_log_level level, const char *fmt, ...) {
  if (level < RETRO_LOG_WARN) return;
  va_list ap;
  va_start(ap, fmt);
  vfprintf(stderr, fmt, ap);
  va_end(ap);
}

static bool env_cb(unsigned cmd, void *data) {
  bool ok = false;
  switch (cmd) {
  case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: {
    enum retro_pixel_format f = *(const enum retro_pixel_format *)data;
    ok = f == RETRO_PIXEL_FORMAT_0RGB1555 || f == RETRO_PIXEL_FORMAT_XRGB8888 || f == RETRO_PIXEL_FORMAT_RGB565;
    if (ok) pixfmt = f;
    break;
  }
  case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
    ((struct retro_log_callback *)data)->log = log_cb;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_GET_CAN_DUPE:
    *(bool *)data = true;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS:
    ok = true;
    break;
  case RETRO_ENVIRONMENT_GET_AUDIO_VIDEO_ENABLE:
    // Rollback re-simulation runs with both off; the core may then skip rendering and mixing.
    *(int *)data = av_flags;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_GET_SAVESTATE_CONTEXT:
    *(int *)data = RETRO_SAVESTATE_CONTEXT_ROLLBACK_NETPLAY;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_SET_SERIALIZATION_QUIRKS:
    quirks = *(uint64_t *)data;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_GET_TARGET_SAMPLE_RATE:
    // Our audio path runs at 48 kHz (web/src/emu/loader.ts SAMPLE_RATE).
    *(unsigned *)data = 48000;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_GET_CORE_OPTIONS_VERSION:
    // Version 0: the core falls back to SET_VARIABLES, whose first value is the default.
    *(unsigned *)data = 0;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_SET_VARIABLES: {
    const struct retro_variable *v = data;
    for (; v && v->key; v++) {
      // "Description; first|second|..." -> default "first"
      const char *semi = strchr(v->value, ';');
      char def[160] = {0};
      if (semi) {
        semi++;
        while (*semi == ' ') semi++;
        size_t n = strcspn(semi, "|");
        if (n >= sizeof def) n = sizeof def - 1;
        memcpy(def, semi, n);
      }
      declare_opt(v->key, def);
    }
    ok = true;
    break;
  }
  case RETRO_ENVIRONMENT_GET_VARIABLE: {
    struct retro_variable *v = data;
    int i = find_opt(v->key);
    v->value = i >= 0 ? opts[i].val : NULL;
    ok = i >= 0;
    break;
  }
  case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
    *(bool *)data = opt_dirty;
    opt_dirty = false;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_SET_GEOMETRY:
    av.geometry = *(const struct retro_game_geometry *)data;
    ok = true;
    break;
  case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO:
    av = *(const struct retro_system_av_info *)data;
    ok = true;
    break;
#ifdef LR_GAME_INFO_EXT
  // Cores that declare need_fullpath but take the ROM from memory through GET_GAME_INFO_EXT
  // (FCEUmm). Compiled only into those modules (cores/<core>.env EXTRA_LINK -DLR_GAME_INFO_EXT),
  // so every other module's bytes are unchanged. The path is fixed: a core must not see the
  // user's file name (FCEUmm reads a region hint from it), or peers could run different machines.
  case RETRO_ENVIRONMENT_GET_GAME_INFO_EXT:
    *(const struct retro_game_info_ext **)data = &game_ext;
    ok = game_ext.data != NULL;
    break;
#endif
  case RETRO_ENVIRONMENT_GET_FASTFORWARDING:
    *(bool *)data = false;
    ok = true;
    break;
  // Accepted and ignored: descriptive only.
  case RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS:
  case RETRO_ENVIRONMENT_SET_CONTROLLER_INFO:
  case RETRO_ENVIRONMENT_SET_SUBSYSTEM_INFO:
  case RETRO_ENVIRONMENT_SET_MEMORY_MAPS:
  case RETRO_ENVIRONMENT_SET_SUPPORT_ACHIEVEMENTS:
  case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_DISPLAY:
  case RETRO_ENVIRONMENT_SET_SUPPORT_NO_GAME:
  case RETRO_ENVIRONMENT_SET_PERFORMANCE_LEVEL:
  case RETRO_ENVIRONMENT_SET_ROTATION:
  case RETRO_ENVIRONMENT_SET_CONTENT_INFO_OVERRIDE:
  case RETRO_ENVIRONMENT_SET_MINIMUM_AUDIO_LATENCY:
  case RETRO_ENVIRONMENT_SET_FASTFORWARDING_OVERRIDE:
  case RETRO_ENVIRONMENT_SET_AUDIO_BUFFER_STATUS_CALLBACK:
    ok = true;
    break;
#ifdef LR_FAKE_DIRS
  // Cores that refuse to load without a system/save directory (Nestopia). Compiled only into those
  // modules (cores/<core>.env EXTRA_LINK -DLR_FAKE_DIRS), so other modules' bytes are unchanged.
  // The directory exists nowhere: fopen always fails, so the core falls back to its built-in data.
  case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
  case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
    *(const char **)data = "/nonexistent";
    ok = true;
    break;
#else
  // Refused on purpose: no filesystem/BIOS dirs, no rumble, no VFS, no clock, no threads.
  case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
  case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
#endif
  case RETRO_ENVIRONMENT_GET_CORE_ASSETS_DIRECTORY:
    *(const char **)data = NULL;
    ok = false;
    break;
  default:
    ok = false;
  }
  note_env(cmd, ok);
  return ok;
}

static inline void put_px(uint8_t *o, unsigned r, unsigned g, unsigned b) {
  o[0] = r; o[1] = g; o[2] = b; o[3] = 255;
}

static void video_cb(const void *data, unsigned w, unsigned h, size_t pitch) {
  if (!data || !(av_flags & 1)) return; // dupe, or video off (re-simulated frame)
  if (w * h * 4 > vid_cap) {
    vid_cap = w * h * 4;
    vid = realloc(vid, vid_cap);
  }
  vid_w = w;
  vid_h = h;
  const uint8_t *src = data;
  uint8_t *o = vid;
  for (unsigned y = 0; y < h; y++, src += pitch) {
    if (pixfmt == RETRO_PIXEL_FORMAT_XRGB8888) {
      const uint32_t *p = (const uint32_t *)src;
      for (unsigned x = 0; x < w; x++, o += 4) put_px(o, (p[x] >> 16) & 255, (p[x] >> 8) & 255, p[x] & 255);
    } else if (pixfmt == RETRO_PIXEL_FORMAT_RGB565) {
      const uint16_t *p = (const uint16_t *)src;
      for (unsigned x = 0; x < w; x++, o += 4) {
        unsigned r = (p[x] >> 11) & 31, g = (p[x] >> 5) & 63, b = p[x] & 31;
        put_px(o, (r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2));
      }
    } else {
      const uint16_t *p = (const uint16_t *)src;
      for (unsigned x = 0; x < w; x++, o += 4) {
        unsigned r = (p[x] >> 10) & 31, g = (p[x] >> 5) & 31, b = p[x] & 31;
        put_px(o, (r << 3) | (r >> 2), (g << 3) | (g >> 2), (b << 3) | (b >> 2));
      }
    }
  }
}

static void aud_push(const int16_t *s, size_t frames) {
  if (!(av_flags & 2)) return;
  if (aud_frames + frames > aud_cap) {
    aud_cap = (aud_frames + frames) * 2;
    aud = realloc(aud, aud_cap * 4);
  }
  memcpy(aud + aud_frames * 2, s, frames * 4);
  aud_frames += frames;
}

static void audio_cb(int16_t l, int16_t r) {
  int16_t s[2] = {l, r};
  aud_push(s, 1);
}

static size_t audio_batch_cb(const int16_t *data, size_t frames) {
  aud_push(data, frames);
  return frames;
}

static void input_poll_cb(void) {}

static int16_t input_state_cb(unsigned port, unsigned device, unsigned index, unsigned id) {
  (void)index;
  if (port >= MAX_PORTS || (device & RETRO_DEVICE_MASK) != RETRO_DEVICE_JOYPAD) return 0;
  if (id == RETRO_DEVICE_ID_JOYPAD_MASK) return (int16_t)pads[port];
  return id < 16 ? (pads[port] >> id) & 1 : 0;
}

// No wall clock inside a core: libc's time() is replaced for the whole module (this definition
// wins over the libc archive member). SameBoy reads it for its RNG seed and stores it in every
// save state (RTC "last second"), so two peers' states differed in 3 bytes until this.
// 946684800 = 2000-01-01T00:00:00Z. RTC games then start their clock at that date on every peer.
time_t time(time_t *t) {
  time_t v = fixups_on ? (time_t)946684800 : (time_t)(emscripten_date_now() / 1000.0);
  if (t) *t = v;
  return v;
}

// No files either. With -sFILESYSTEM=0, Emscripten's fopen() did not fail cleanly: SameBoy's
// GB_load_boot_rom() then took it as success, never used its built-in boot ROM, and ran the cart
// from a zeroed boot ROM (LCD left off, a white screen; the gate's hashes still matched, since
// every instance was equally wrong). Cores must fall back to built-in data, so fopen always fails.
#ifdef LR_ROM_FILE
// Cores that declare need_fullpath and read the ROM through files (gpSP): the one file that exists is
// the loaded ROM, read-only, at a fixed path (so no core sees the user's file name). Compiled only into
// those modules (cores/<core>.env EXTRA_LINK -DLR_ROM_FILE).
#define LR_ROM_PATH "/rom/game.gba"
static size_t rom_len;
FILE *fopen(const char *path, const char *mode) {
  if (rom_copy && path && !strcmp(path, LR_ROM_PATH) && mode && mode[0] == 'r' && !strchr(mode, '+'))
    return fmemopen(rom_copy, rom_len, "rb");
  errno = ENOENT;
  return NULL;
}
#else
FILE *fopen(const char *path, const char *mode) {
  (void)path;
  (void)mode;
  errno = ENOENT;
  return NULL;
}
#endif

// ---- exports ----------------------------------------------------------------------------

// Gate negative control only: run without the per-core determinism fixups.
KEEP void lr_fixups_enable(int on) { fixups_on = on; }

KEEP int lr_init(void) {
  if (fixups_on) lr_core_fixups();
  retro_set_environment(env_cb);
  retro_set_video_refresh(video_cb);
  retro_set_audio_sample(audio_cb);
  retro_set_audio_sample_batch(audio_batch_cb);
  retro_set_input_poll(input_poll_cb);
  retro_set_input_state(input_state_cb);
  retro_init();
  retro_get_system_info(&sys);
  return (int)retro_api_version();
}

KEEP const char *lr_core_name(void) { return sys.library_name; }
KEEP const char *lr_core_version(void) { return sys.library_version; }

KEEP void lr_set_option(const char *key, const char *val) {
  int i = find_opt(key);
  if (i < 0) {
    declare_opt(key, val);
    i = find_opt(key);
  }
  if (i < 0) return;
  snprintf(opts[i].val, sizeof opts[i].val, "%s", val);
  opts[i].set = true;
  opt_dirty = true;
}

// Loads a ROM from memory. The core may keep the pointer (need_fullpath false), so we own a copy.
KEEP int lr_load(const uint8_t *data, size_t len, const char *path) {
  if (fixups_on) lr_core_fixups();
  free(rom_copy);
  rom_copy = malloc(len);
  memcpy(rom_copy, data, len);
  struct retro_game_info gi = {.path = path, .data = rom_copy, .size = len, .meta = NULL};
#if defined(LR_GAME_INFO_EXT)
  game_ext = (struct retro_game_info_ext){.full_path = "/rom/game.nes", .dir = "/rom", .name = "game", .ext = "nes",
                                          .data = rom_copy, .size = len, .file_in_archive = false, .persistent_data = true};
  gi.path = game_ext.full_path;
#elif defined(LR_ROM_FILE)
  rom_len = len;
  gi.path = LR_ROM_PATH;
#else
  if (sys.need_fullpath) return -2; // would need a filesystem; refused for the spike
#endif
  if (!retro_load_game(&gi)) return -1;
  for (unsigned p = 0; p < 2; p++) retro_set_controller_port_device(p, RETRO_DEVICE_JOYPAD);
  retro_get_system_av_info(&av);
  frame_no = 0;
  // Rollback saves a state before frame 0. Some cores (SameBoy) refuse to serialize until the
  // first retro_run without declaring MUST_INITIALIZE; then every peer runs one silent boot frame
  // with no input here, and that frame does not count.
  boot_frames = 0;
  if (!lr_save()) {
    memset(pads, 0, sizeof pads);
    av_flags = 0;
    retro_run();
    boot_frames = 1;
    if (!lr_save()) return -3;
  }
  return 0;
}

KEEP int lr_boot_frames(void) { return boot_frames; }

KEEP double lr_fps(void) { return av.timing.fps; }
KEEP double lr_sample_rate(void) { return av.timing.sample_rate; }
KEEP unsigned lr_base_w(void) { return av.geometry.base_width; }
KEEP unsigned lr_base_h(void) { return av.geometry.base_height; }
KEEP void lr_set_pad(unsigned port, unsigned mask) { if (port < MAX_PORTS) pads[port] = (uint16_t)mask; }

KEEP void lr_run(int flags) {
  av_flags = flags & 3;
  aud_frames = 0;
  retro_run();
  frame_no++;
}

KEEP uint32_t lr_frame(void) { return frame_no; }
KEEP uint8_t *lr_video_ptr(void) { return vid; }
KEEP unsigned lr_video_w(void) { return vid_w; }
KEEP unsigned lr_video_h(void) { return vid_h; }
KEEP int16_t *lr_audio_ptr(void) { return aud; }
KEEP size_t lr_audio_frames(void) { return aud_frames; }
KEEP uint32_t lr_quirks(void) { return (uint32_t)quirks; }
KEEP int lr_env_count(void) { return n_env_seen; }
KEEP uint32_t lr_env_at(int i) { return i >= 0 && i < n_env_seen ? env_seen[i] : 0; }

// State = u32 LE frame counter + retro_serialize bytes. Size is fixed after load unless the core
// says CORE_VARIABLE_SIZE.
KEEP size_t lr_state_size(void) { return 4 + retro_serialize_size() + (fixups_on ? lr_core_extra_size() : 0); }

// Serialize into the module's own scratch buffer; returns its pointer (JS copies if it keeps it).
KEEP uint8_t *lr_save(void) {
  size_t n = lr_state_size();
  if (n > state_cap) {
    state_cap = n;
    state_buf = realloc(state_buf, n);
  }
  if (fixups_on) lr_core_pre_serialize();
  memset(state_buf, 0, n); // cores may leave padding unwritten; keep hashes stable
  memcpy(state_buf, &frame_no, 4);
  size_t core_n = retro_serialize_size();
  if (!retro_serialize(state_buf + 4, core_n)) return NULL;
  if (fixups_on) {
    size_t off, len;
    for (int i = 0; lr_core_canon_range(i, &off, &len); i++)
      if (off + len <= core_n) memset(state_buf + 4 + off, 0, len);
    lr_core_extra_save(state_buf + 4 + core_n);
  }
  return state_buf;
}

KEEP int lr_load_state(const uint8_t *s, size_t n) {
  if (n < 4) return -1;
  uint32_t f;
  memcpy(&f, s, 4);
  size_t core_n = retro_serialize_size();
  size_t extra = fixups_on ? lr_core_extra_size() : 0;
  if (n < 4 + core_n + extra) return -3;
  const uint8_t *core_bytes = s + 4;
  uint8_t *patched = NULL;
  size_t off, len;
  if (fixups_on && lr_core_canon_range(0, &off, &len)) {
    // Keep the live output-side values: copy them from the current state into the incoming one.
    uint8_t *live = malloc(core_n);
    patched = malloc(core_n);
    if (live && patched && retro_serialize(live, core_n)) {
      memcpy(patched, s + 4, core_n);
      for (int i = 0; lr_core_canon_range(i, &off, &len); i++)
        if (off + len <= core_n) memcpy(patched + off, live + off, len);
      core_bytes = patched;
    }
    free(live);
  }
  bool ok = retro_unserialize(core_bytes, core_n);
  free(patched);
  if (!ok) return -2;
  if (extra) lr_core_extra_load(s + 4 + core_n);
  frame_no = f;
  return 0;
}

// Same mix as core/netplay/src/emu.rs hash_state (FNV-1a 64 over u64 words + xorshift).
KEEP uint64_t lr_hash(const uint8_t *b, size_t n) {
  uint64_t h = 0xcbf29ce484222325ULL;
  size_t i = 0;
  for (; i + 8 <= n; i += 8) {
    uint64_t v;
    memcpy(&v, b + i, 8);
    h ^= v;
    h *= 0x100000001b3ULL;
    h ^= h >> 29;
  }
  for (; i < n; i++) {
    h ^= b[i];
    h *= 0x100000001b3ULL;
  }
  return h;
}

KEEP uint64_t lr_checksum(void) {
  uint8_t *s = lr_save();
  return s ? lr_hash(s, lr_state_size()) : 0;
}

KEEP uint64_t lr_video_hash(void) { return vid ? lr_hash(vid, (size_t)vid_w * vid_h * 4) : 0; }

KEEP void *lr_mem_ptr(unsigned id) { return retro_get_memory_data(id); }
KEEP size_t lr_mem_size(unsigned id) { return retro_get_memory_size(id); }
KEEP void lr_reset(void) { retro_reset(); frame_no = 0; }
