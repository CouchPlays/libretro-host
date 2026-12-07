// mGBA fixups for the Couch Plays libretro host, Game Boy Advance module (pkg/mgba-gba, core id
// mgba-3dedfcd5+lr5; core/libretro/README.md "Game Boy Advance"). The GB module has its own file
// (cores/mgba.c); this one only ever sees a GBA board.
//
// 1. Save memory (SRAM, flash, EEPROM) is part of the state, with a fixed size.
//    mGBA's libretro serialize writes the save memory as an extdata block whose size follows the
//    save type (0 until the game first touches its save chip, then 512 B .. 128 KiB), and its
//    unserialize does not load it back (it only masks it). So a rollback across a save, or a late
//    joiner, kept the wrong save memory, and the snapshot size changed when the type was detected.
//    We drop that block (core->savedataClone returns nothing while we serialize) and append the
//    whole 128 KiB save buffer instead: libretro.c maps every save type into that one buffer
//    (VFileFromMemory), so it holds exactly what the game sees, plus whatever an earlier type left
//    there, which a re-detection after a rollback would see again. The type itself, the flash
//    command state, bank and EEPROM address are in mGBA's own snapshot (GBASavedataSerialize).
//    savedata.mapMode is set to MAP_READ: with MAP_WRITE mGBA's "save file dirty" timer (dirtAge,
//    not in the snapshot) syncs the buffer to itself and, on RTC carts, writes the RTC registers
//    into the buffer behind the save data at a time a loaded machine doesn't reproduce.
// 2. Real-time clock: emulated time, never the wall clock. RTC_FAKE_EPOCH = 2000-01-01T00:00:00Z
//    at power-on plus the emulated time since (frame counter x cycles per frame / 16.78 MHz); the
//    mode, the epoch and the frame counter are all in the snapshot. (Without it mGBA reads time(),
//    which our host pins to 2000-01-01 for every peer: deterministic, but the clock never moves.)
// 3. The PSG channels (GBA keeps the Game Boy's four sound channels): same gap as on GB (cores/mgba.c
//    item 2). mGBA's snapshot leaves out the square-1 sweep countdown and its loader rebuilds the
//    channels from the I/O registers (GBAIODeserialize replays them through GBAIOWrite), so the live
//    channel fields are appended and restored after mGBA's own load.
//    The channel timestamps too: GBAAudioDeserialize writes SOUNDxCNT back after loading the PSG,
//    which runs the channels up to "now".
// 4. The VRAM-stall mask (video.stallMask): GBAVideoDeserialize recomputes it for any state saved in
//    HDraw, also on VBlank lines where a running machine has it at 0, so the loaded machine stalled on
//    VRAM writes and drifted by cycles (found with a CPU-bound test cart). Appended and restored.
// 5. No output-side byte ranges are needed (lr_core_canon_range returns none; see there).
// 6. The link port (1.22.4; only games made for the link cable use it, never our
//    homebrew). mGBA's own load gets three things wrong, all fixed after it in lr_core_extra_load from
//    the state's own bytes (no format change):
//    a. GBAIODeserialize writes SIOCNT through GBASIOWriteSIOCNT, which starts a NEW transfer when the
//       state's start bit is set and the LOADING machine's SIOCNT (its own history) has it clear or
//       another mode (scheduling the complete event a full transfer from now, and in multiplayer mode
//       overwriting SIOMULTI0-3 with 0xFFFF), and then GBAHardwareDeserialize schedules the saved event
//       too: the same event twice in the timing list.
//    b. GBAHardwareDeserialize only reschedules the saved event if its time is in 0..0x20000 as an
//       unsigned number: an event that was due a few cycles before the frame ended (still pending, so
//       negative) is dropped and the transfer never completes on the loaded machine.
//    c. RCNT's low data bits (SC/SD/SI/SO) are kept from the loading machine (GBASIOWriteRCNT).
//    We drop whatever is scheduled and schedule the saved event (mGBA's 0..0x20000 window, plus a
//    little negative: overdue) if a transfer is running, and put SIOMULTI0-3/SIOMLT_SEND and RCNT back as saved.
// 8. The wave channel's RAM (1.22.4, found with a game that keeps its wave channel playing across frames):
//    mGBA's GBAAudioDeserialize replays SOUND3CNT_X after loading the PSG, which runs
//    channel 3 to "now" with the loading machine's timestamps, and the GBA wave channel rotates the
//    playing bank's nibbles as it plays: the loaded wave RAM came out rotated (states 0x154-0x173 differed
//    right after a load, on the frames the game was playing its wave channel). Restored from the state
//    after mGBA's load (wave_fix). Our homebrew never kept channel 3 playing across a frame end that way.
// 7. The link port's event time is written into every state (gpio.c GBAHardwareSerialize) even when no
//    transfer is running, from whatever that machine last scheduled, and a load leaves it alone: once
//    a game had used the link port, peers in the same state hashed differently (a checksum-only desync
//    that resynced one player every 2 s). lr_core_pre_serialize writes the time a
//    machine that never used the link port has (absolute 0) for an unscheduled event; nothing else reads
//    it, and states of games that never touch the link port stay byte for byte what 1.22.3 pages save.
// 9. The direct-sound FIFOs' ring positions and the DMA channels' live fields (lr5, found by
//    loading a state into a fresh machine and running it beside the one that saved it;
//    our regression cart is roms/gbagate-fifo.gba).
//    a. Each FIFO is an 8-word ring. mGBA saves the 8 words in read order plus the fill level, and its loader
//       puts them back at read = 0, write = fill: the same FIFO, rotated. Nothing notices until the game
//       resets the FIFO (SOUNDCNT_H bit 11/15), which sets read = write = 0 on the ring's absolute slots: the
//       stale words then sat in other slots on a loaded machine than on the one that saved, and all 8 words
//       are in every state (fresh load: states differed 602 frames later, FIFO bytes only). We keep both read
//       positions and rotate the loaded ring back.
//    b. GBAAudioScheduleFifoDma forces a sound DMA to 32-bit, fixed destination in the channel's live fields
//       (dma.reg, sourceOffset, destOffset) when it fires; GBADMADeserialize rebuilds them, and dma.cycles,
//       from DMAxCNT_HI as the game wrote it. So the first sound DMA after a load ran with the cycle cost of
//       the game's width (GBAAudioSampleFIFO recalculates cycles before it forces the width) and the loaded
//       machine ended its frame cycles apart (the cart: 3 of 124 load points), and one running across a frame
//       end would have continued with the game's width and destination. The four channels' reg, offsets and
//       cycles are kept and restored.
//    The state size stays what lr4 saves: these fields go into mGBA's own reserved words
//    (GBASerializedState.reserved[6], which this mGBA commit never writes), tagged, so lr4 save states still
//    load (without the tag nothing is restored: lr4 behaviour).
// 10. The RTC's date in UTC on every peer (lr5). mGBA turns the emulated clock (item 2) into the RTC's date
//    registers with localtime_r (gba/cart/gpio.c), and Emscripten's localtime_r uses the browser's (or
//    Node's) time zone: peers in different time zones read different hours/days from the same state and
//    desynced within frames in any game that reads the clock (in a test with a game that reads the RTC,
//    TZ=America/Chicago vs UTC vs Asia/Tokyo differed at frame 9; a page in a UTC-6 zone also
//    showed year "95", i.e. 1999 underflowing mGBA's BCD). We link our own localtime_r = gmtime_r, so the
//    RTC reads 2000-01-01T00:00:00 + emulated time everywhere. The GB module has no such call (MBC3 counts
//    seconds). Test hook: a cart with game code "ZRTC" (ours, roms/gbagate-rtc.gba) gets the GPIO RTC that
//    mGBA otherwise only gives carts in its override table.
#include <time.h>
#include <stddef.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <mgba/core/core.h>
#include <mgba/core/interface.h>
#include <mgba/core/timing.h>
#include <mgba/internal/gba/gba.h>
#include <mgba/internal/gba/savedata.h>
#include <mgba/internal/arm/macros.h>
#include <mgba/internal/gba/io.h>
#include <mgba/internal/gba/serialize.h>
#include <mgba/internal/gba/sio.h>
#include <mgba/internal/gba/cart/gpio.h>
#include <mgba-util/vfs.h>
#include "libretro.h"

struct mCore *lr_mgba_core(void); // our mGBA fork's one commit, at the end of libretro.c

#define SAVE_BUF 0x20000 /* GBA_SIZE_FLASH1M: libretro.c's save buffer, every save type maps into it */
#define EPOCH_MS 946684800000LL /* 2000-01-01T00:00:00Z */

static struct GBA *gba(void) {
  struct mCore *c = lr_mgba_core();
  return c && c->platform(c) == mPLATFORM_GBA ? (struct GBA *)c->board : NULL;
}

static size_t no_savedata_clone(struct mCore *core, void **sram) {
  (void)core;
  *sram = NULL;
  return 0;
}

// Applied lazily from every hook: the core only exists after retro_load_game, and libretro.c's
// deferred setup (the first serialize or run) re-creates the save chip, resetting its mapMode.
static void *setup_board;
static void setup(void) {
  struct mCore *c = lr_mgba_core();
  struct GBA *g = gba();
  if (!g) return;
  c->savedataClone = no_savedata_clone;
  g->memory.savedata.mapMode = MAP_READ;
  if (setup_board != c->board) {
    setup_board = c->board;
    c->rtc.override = RTC_FAKE_EPOCH;
    c->rtc.value = EPOCH_MS;
    // item 10's test cart: our own game code gets the GPIO RTC
    if (g->memory.rom && !memcmp((const char *)g->memory.rom + 0xAC, "ZRTC", 4) && !(g->memory.hw.devices & HW_RTC))
      GBAHardwareInitRTC(&g->memory.hw);
  }
}

#include <emscripten/emscripten.h>
#define RTC_SETUP() setup()

// Cartridge clock (1.24): the page sets the RTC's wall-clock start. mGBA's RTC_FAKE_EPOCH
// clock = rtc.value (ms) + emulated time since power-on (frame counter x cycles per frame / frequency); mode and
// value travel in every state (mGBA's RTC extdata), so peers, late joiners and resyncs never use their own clock.
//  - lr_rtc_set(wall_ms, 0) at power-on: the clock reads wall_ms now (the host's room-zone wall time written as
//    UTC, since the date is built in UTC, or 2000-01-01 for "Game time", the default when nobody calls it).
//  - lr_rtc_set(wall_ms, 1) after a resume from a save state ("Real time" rooms): the clock jumps to wall_ms at the
//    current frame, like a cart's battery clock that kept running.
// Only the host calls it, before the state it is in reaches anyone else.
EMSCRIPTEN_KEEPALIVE double lr_rtc_now(void);
#define RTC_POWERON(c) ((void)(c)) /* the GPIO RTC reads the clock itself on every access */
EMSCRIPTEN_KEEPALIVE void lr_rtc_set(double wall_ms, int rebase) {
  struct mCore *c = lr_mgba_core();
  if (!c || !c->board) return;
  RTC_SETUP();
  int64_t v = (int64_t)wall_ms;
  if (rebase) v -= (int64_t)c->frameCounter(c) * (c->frameCycles(c) * 1000LL) / c->frequency(c);
  c->rtc.override = RTC_FAKE_EPOCH;
  c->rtc.value = v;
  if (!rebase) RTC_POWERON(c);
}
/** What the cart's clock reads now, in ms (UTC-written wall time); tests and the room's clock line. */
EMSCRIPTEN_KEEPALIVE double lr_rtc_now(void) {
  struct mCore *c = lr_mgba_core();
  if (!c || !c->board) return 0;
  RTC_SETUP();
  return (double)(c->rtc.value + (int64_t)c->frameCounter(c) * (c->frameCycles(c) * 1000LL) / c->frequency(c));
}

// Item 10: the RTC's date registers in UTC, whatever the page's time zone.
struct tm *localtime_r(const time_t *restrict t, struct tm *restrict tm) { return gmtime_r(t, tm); }

void lr_core_fixups(void) {}
void lr_core_pre_serialize(void) {
  setup();
  struct GBA *g = gba();
  if (g && !mTimingIsScheduled(&g->timing, &g->sio.completeEvent))
    g->sio.completeEvent.when = 0; // item 7: what a machine that never used the link port has
}

// Item 6: after mGBA's load, from the saved state itself (st = mGBA's GBASerializedState, right before
// our block in the host's buffer).
static void sio_fix(struct GBA *g, const struct GBASerializedState *st) {
  struct GBASIO *sio = &g->sio;
  while (mTimingIsScheduled(&g->timing, &sio->completeEvent)) mTimingDeschedule(&g->timing, &sio->completeEvent);
  uint16_t siocnt, rcnt;
  LOAD_16(siocnt, GBA_REG_SIOCNT, st->io);
  LOAD_16(rcnt, GBA_REG_RCNT, st->io);
  for (int r = GBA_REG_SIOMULTI0; r <= GBA_REG_SIOMLT_SEND; r += 2) LOAD_16(g->memory.io[r >> 1], r, st->io);
  g->memory.io[GBA_REG(SIOCNT)] = siocnt;
  g->memory.io[GBA_REG(RCNT)] = rcnt;
  sio->siocnt = siocnt;
  sio->rcnt = rcnt;
  int32_t when;
  LOAD_32(when, 0, &st->hw.sioNextEvent);
  // mGBA's window (0 .. 0x20000 cycles ahead) plus a transfer that was overdue (a little negative)
  if ((siocnt & 0x0080) && when > -0x20000 && when < 0x20000) mTimingSchedule(&g->timing, &sio->completeEvent, when);
}

// Item 8: the wave channel's RAM as saved. GBAAudioDeserialize writes SOUND3CNT_X back after loading the
// PSG, which runs channel 3 up to "now" on the loading machine's timestamps, and on a GBA running the
// wave channel rotates the playing bank's nibbles (gb/audio.c GB_AUDIO_GBA), so the loaded wave RAM was
// shifted by however far that machine's own channel clock was off.
static void wave_fix(struct GBA *g, const struct GBASerializedState *st) {
  for (int i = 0; i < 8; i++) LOAD_32(g->audio.psg.ch3.wavedata32[i], i * 4, st->audio.psg.ch3.wavebanks);
}

#define CH_FIELDS(X) \
  X(ch1.sweep.shift) X(ch1.sweep.time) X(ch1.sweep.step) X(ch1.sweep.direction) \
  X(ch1.sweep.enable) X(ch1.sweep.occurred) X(ch1.sweep.realFrequency) \
  ENV(X, ch1.envelope) X(ch1.control.frequency) X(ch1.control.length) X(ch1.control.stop) \
  X(ch1.index) X(ch1.sample) \
  ENV(X, ch2.envelope) X(ch2.control.frequency) X(ch2.control.length) X(ch2.control.stop) \
  X(ch2.index) X(ch2.sample) \
  X(ch3.size) X(ch3.bank) X(ch3.enable) X(ch3.sample) X(ch3.length) \
  X(ch3.volume) X(ch3.rate) X(ch3.stop) X(ch3.window) X(ch3.readable) \
  ENV(X, ch4.envelope) X(ch4.ratio) X(ch4.frequency) X(ch4.power) X(ch4.stop) \
  X(ch4.length) X(ch4.lfsr) X(ch4.nSamples) X(ch4.samples) X(ch4.sample) \
  X(playingCh1) X(playingCh2) X(playingCh3) X(playingCh4) X(enable) \
  X(frame) X(skipFrame)
#define ENV(X, e) X(e.length) X(e.duty) X(e.stepTime) X(e.initialVolume) \
  X(e.currentVolume) X(e.direction) X(e.dead) X(e.nextStep)
#define COUNT(f) +1
#define N_FIELDS (0 CH_FIELDS(COUNT))
// Channel timestamps, stored relative to the current time like mGBA does: GBAAudioDeserialize writes
// SOUNDxCNT back through GBAIOWrite after loading the PSG, which runs the channels up to "now" and
// moves these (and the fields above), so the loaded machine differed from the saved one.
#define TS_FIELDS(X) X(ch1.lastUpdate) X(ch2.lastUpdate) X(ch3.nextUpdate) X(ch4.lastEvent)
#define N_TS (0 TS_FIELDS(COUNT))
// + the video's VRAM-stall mask (gba->video.stallMask), last. A running machine sets it at the start of
// each visible line's HDraw from DISPCNT and clears it at HBlank, so it is 0 on VBlank lines.
// GBAVideoDeserialize recomputes it for any state saved in HDraw, VBlank lines included, from the
// current DISPCNT: a machine loaded from a state saved at a VBlank-line HDraw (every frame ends on
// one) stalled on VRAM writes the saving machine didn't, ended its frame cycles apart and drifted
// (gate: a CPU-bound cart desynced on load). We carry the live value.
#define EXTRA_HDR (4 + 4 * N_FIELDS + 4 * N_TS + 4) /* u32 save length, i32 per PSG field, per timestamp, stall mask */

// Item 9 (lr5), in mGBA's reserved words: reserved[0] = tag | FIFO A read << 16 | FIFO B read << 20;
// reserved[1 + i] = DMA i: reg | cycles << 16 | sourceOffset / 2 << 24 | destOffset / 2 << 28 (offsets are
// -4, -2, 0, 2 or 4; cycles are two waitstate counts, < 256).
#define FIX9_TAG 0x3946u /* "F9" */
static void fix9_save(struct GBA *g, struct GBASerializedState *st) {
  uint32_t v = FIX9_TAG | (uint32_t)(g->audio.chA.fifoRead & 7) << 16 | (uint32_t)(g->audio.chB.fifoRead & 7) << 20;
  STORE_32(v, 0, &st->reserved[0]);
  for (int i = 0; i < 4; i++) {
    struct GBADMA *d = &g->memory.dma[i];
    v = (uint32_t)(d->reg & 0xFFFF) | (uint32_t)(d->cycles & 0xFF) << 16 |
        (uint32_t)((d->sourceOffset / 2) & 0xF) << 24 | (uint32_t)((d->destOffset / 2) & 0xF) << 28;
    STORE_32(v, 0, &st->reserved[1 + i]);
  }
}
static void fifo_unrotate(struct GBAAudioFIFO *f, int read) {
  // mGBA's load left the words in read order at read = 0, write = fill level
  if (f->fifoRead != 0) return;
  uint32_t w[GBA_AUDIO_FIFO_SIZE];
  memcpy(w, f->fifo, sizeof w);
  for (int i = 0; i < GBA_AUDIO_FIFO_SIZE; i++) f->fifo[(read + i) % GBA_AUDIO_FIFO_SIZE] = w[i];
  f->fifoRead = read;
  f->fifoWrite = (read + f->fifoWrite) % GBA_AUDIO_FIFO_SIZE;
}
static int nib(uint32_t v, int shift) { return (int)((v >> shift) & 0xF) - (int)((v >> shift) & 0x8) * 2; } // signed 4 bits
static void fix9_load(struct GBA *g, const struct GBASerializedState *st) {
  uint32_t v;
  LOAD_32(v, 0, &st->reserved[0]);
  if ((v & 0xFFFF) != FIX9_TAG) return; // an lr4 state
  fifo_unrotate(&g->audio.chA, (v >> 16) & 7);
  fifo_unrotate(&g->audio.chB, (v >> 20) & 7);
  for (int i = 0; i < 4; i++) {
    struct GBADMA *d = &g->memory.dma[i];
    LOAD_32(v, 0, &st->reserved[1 + i]);
    d->reg = (GBADMARegister)(v & 0xFFFF);
    d->cycles = (v >> 16) & 0xFF;
    d->sourceOffset = nib(v, 24) * 2;
    d->destOffset = nib(v, 28) * 2;
  }
}

static uint8_t *save_buf(void) { return retro_get_memory_data(RETRO_MEMORY_SAVE_RAM); }

size_t lr_core_extra_size(void) {
  setup();
  return gba() ? EXTRA_HDR + SAVE_BUF : 0;
}

void lr_core_extra_save(uint8_t *out) {
  struct GBA *g = gba();
  if (!g) return;
  struct GBAudio *a = &g->audio.psg;
  uint8_t *buf = save_buf();
  uint32_t n = buf ? SAVE_BUF : 0;
  memcpy(out, &n, 4);
  uint8_t *p = out + 4;
  uint32_t now = (uint32_t)mTimingCurrentTime(a->timing);
#define SAVE(f) { int32_t v = (int32_t)a->f; memcpy(p, &v, 4); p += 4; }
#define SAVE_TS(f) { int32_t v = (int32_t)((uint32_t)a->f - now); memcpy(p, &v, 4); p += 4; }
#define X SAVE
  CH_FIELDS(X)
#undef X
  TS_FIELDS(SAVE_TS)
  { uint32_t v = g->video.stallMask; memcpy(p, &v, 4); p += 4; }
  fix9_save(g, (struct GBASerializedState *)(out - retro_serialize_size()));
  if (n) memcpy(out + EXTRA_HDR, buf, n);
}

void lr_core_extra_load(const uint8_t *in) {
  struct GBA *g = gba();
  if (!g) return;
  setup();
  struct GBAudio *a = &g->audio.psg;
  uint32_t n;
  memcpy(&n, in, 4);
  const uint8_t *p = in + 4;
  uint32_t now = (uint32_t)mTimingCurrentTime(a->timing);
#define LOAD(f) { int32_t v; memcpy(&v, p, 4); p += 4; a->f = v; }
#define LOAD_TS(f) { int32_t v; memcpy(&v, p, 4); p += 4; a->f = now + (uint32_t)v; }
#define X LOAD
  CH_FIELDS(X)
#undef X
  TS_FIELDS(LOAD_TS)
  { uint32_t v; memcpy(&v, p, 4); p += 4; g->video.stallMask = v; }
  uint8_t *buf = save_buf();
  if (buf && n == SAVE_BUF) memcpy(buf, in + EXTRA_HDR, n);
  const struct GBASerializedState *st = (const struct GBASerializedState *)(in - retro_serialize_size());
  sio_fix(g, st);
  wave_fix(g, st);
  fix9_load(g, st);
}

// No output-side ranges: everything in mGBA's GBA snapshot survives a save/load round trip once the
// fixups above are in. (0x1E0-0x1E7, the mixer's lastSample/sampleIndex, looked output-side but
// times the PSG runs: zeroing it desynced the noise channel within a frame.)
bool lr_core_canon_range(int i, size_t *off, size_t *len) {
  (void)i;
  (void)off;
  (void)len;
  setup();
  return false;
}
