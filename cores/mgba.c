// mGBA fixups for the Couch Plays libretro host (core/libretro/README.md). GB layout only; a GBA
// cart has its own snapshot layout (include/mgba/internal/gba/serialize.h) and needs its own gate run.
//
// 1. Output-side audio fields stored inside mGBA's GB snapshot (include/mgba/internal/gb/serialize.h):
//    0x0A8-0x0AF left/right capacitor charge (high-pass filter), 0x1E0-0x25F rendered samples.
//    They differ after a load (blip buffer and filter history are not restored), so snapshots of
//    equal machines hashed differently (gate rollback check). Zeroed in saved states,
//    live values kept on load (lr_core_canon_range).
// 2. Emulation state mGBA leaves out of its snapshot, appended after it (lr_core_extra_*):
//    - the PSG channel state (see CH_FIELDS below): GBAudioPSGSerialize leaves out the square-1
//      sweep countdown (sweep.step), and GBIODeserialize rebuilds frequency/envelope/length from the
//      I/O registers, so after a load the channels differ from the saved machine and any game that
//      uses the sweep or envelopes desyncs on rollback (found by the gate on Tobu Tobu Girl,
//      Geometrix, Big2Small and Flooder; fixed in host version 2).
//    - cartridge RAM (gb->memory.sram, battery or not): mGBA keeps it out of the snapshot, so a game that saves
//      during a rollback window, or a late joiner, would not see the same SRAM. Appended whole
//      (its size is fixed once the cart is loaded; 0 for carts without SRAM).
#include <time.h>
#include <stddef.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <mgba/core/core.h>
#include <mgba/core/interface.h>
#include <mgba/internal/gb/gb.h>
#include <mgba/internal/gb/mbc.h>
#include <emscripten/emscripten.h>
#include "libretro.h"

struct mCore *lr_mgba_core(void); // our mGBA fork's one commit, at the end of libretro.c

static struct GB *gb(void) {
  struct mCore *c = lr_mgba_core();
  return c && c->platform(c) == mPLATFORM_GB ? (struct GB *)c->board : NULL;
}

#define EPOCH_MS 946684800000LL /* 2000-01-01T00:00:00Z */
// Item 3 (1.24): the cartridge clock (MBC3, HuC3) on emulated time, as the GBA module (cores/mgba-gba.c items 2
// and 10). Before, mGBA read time(), which the host pins to 2000-01-01 for every peer: deterministic, but the
// clock never moved. Set once per loaded cart; lr_rtc_set below moves the start.
static void *rtc_board;
static void rtc_setup(void) {
  struct mCore *c = lr_mgba_core();
  if (!c || !c->board || rtc_board == c->board) return;
  rtc_board = c->board;
  c->rtc.override = RTC_FAKE_EPOCH;
  c->rtc.value = EPOCH_MS;
  // The MBC3/HuC3/TAMA5 counter at load came from the (empty) battery-save buffer's RTC footer: it read day 214
  // 19:19:16 on lr2. Start it at 0 from 2000-01-01 00:00, so a game-time cart reads day 0 00:00:00 at power-on.
  struct GB *g = gb();
  if (g) {
    memset(g->memory.rtcRegs, 0, sizeof g->memory.rtcRegs);
    g->memory.rtcLastLatch = (time_t)(EPOCH_MS / 1000);
  }
}
#define RTC_SETUP() rtc_setup()

// Cartridge clock (1.24): the page sets the RTC's wall-clock start. mGBA's RTC_FAKE_EPOCH
// clock = rtc.value (ms) + emulated time since power-on (frame counter x cycles per frame / frequency); mode and
// value travel in every state (mGBA's RTC extdata), so peers, late joiners and resyncs never use their own clock.
//  - lr_rtc_set(wall_ms, 0) at power-on: the clock reads wall_ms now (the host's room-zone wall time written as
//    UTC, since the date is built in UTC, or 2000-01-01 for "Game time", the default when nobody calls it).
//  - lr_rtc_set(wall_ms, 1) after a resume from a save state ("Real time" rooms): the clock jumps to wall_ms at the
//    current frame, like a cart's battery clock that kept running.
// Only the host calls it, before the state it is in reaches anyone else.
EMSCRIPTEN_KEEPALIVE double lr_rtc_now(void);
/* MBC3/HuC3/TAMA5 keep a day/time counter, not a date: registers (0 at power-on) plus the time since the last latch
   (set from the pinned time(), 2000-01-01 00:00, when the cart loaded). A power-on start puts the last latch at
   midnight of the start's day, so the counter reads the room's time of day on day 0 (14:00:00 in a Chicago room at
   14:00; a game-time start, which never calls this, reads 00:00:00 on day 0 the same way) and the jump from 2000 to
   now never counts as elapsed time. */
#define RTC_POWERON(c) do { struct GB *g_ = gb(); if (g_) { int64_t s_ = (int64_t)(lr_rtc_now() / 1000); \
  memset(g_->memory.rtcRegs, 0, sizeof g_->memory.rtcRegs); g_->memory.rtcLastLatch = (time_t)(s_ - s_ % 86400); } } while (0)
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

void lr_core_fixups(void) {}
// Item 4 (1.24): the clock MBCs' battery footer. mGBA's state carries the battery-save buffer past the cart RAM
// (savedata extdata), and for MBC3/HuC3/TAMA5 that tail holds the RTC footer, which mGBA rewrites from the live
// clock only when its SRAM flush timer fires (sramDirtAge, not saved). With a moving clock (item 3) two equal
// machines then saved different footers: an MBC3 clock game failed the gate's rollback model at frame 436. Rewrite it from
// the live clock before every save, as GBSramClean would (copies only; nothing the emulation reads changes).
void lr_core_pre_serialize(void) {
  rtc_setup();
  struct GB *g = gb();
  if (!g || !g->sramVf) return;
  switch (g->memory.mbcType) {
  case GB_MBC3_RTC: GBMBCRTCWrite(g); break;
  case GB_HuC3: GBMBCHuC3Write(g); break;
  case GB_TAMA5: GBMBCTAMA5Write(g); break;
  default: break;
  }
}

// The PSG channels, field by field (no padding bytes, so equal machines give equal bytes). On load,
// mGBA rebuilds these from the I/O registers (GBIODeserialize replays NR10-NR52 writes), which
// loses what the channel did since the game last wrote them: the sweep countdown and swept
// frequency, envelope progress, length counters. We restore the live values exactly; only the
// timestamps (lastUpdate, nextUpdate, lastEvent) stay as mGBA's own relative serialization left them.
#define CH_FIELDS(X) \
  X(audio.ch1.sweep.shift) X(audio.ch1.sweep.time) X(audio.ch1.sweep.step) X(audio.ch1.sweep.direction) \
  X(audio.ch1.sweep.enable) X(audio.ch1.sweep.occurred) X(audio.ch1.sweep.realFrequency) \
  ENV(X, ch1.envelope) X(audio.ch1.control.frequency) X(audio.ch1.control.length) X(audio.ch1.control.stop) \
  X(audio.ch1.index) X(audio.ch1.sample) \
  ENV(X, ch2.envelope) X(audio.ch2.control.frequency) X(audio.ch2.control.length) X(audio.ch2.control.stop) \
  X(audio.ch2.index) X(audio.ch2.sample) \
  X(audio.ch3.size) X(audio.ch3.bank) X(audio.ch3.enable) X(audio.ch3.sample) X(audio.ch3.length) \
  X(audio.ch3.volume) X(audio.ch3.rate) X(audio.ch3.stop) X(audio.ch3.window) X(audio.ch3.readable) \
  ENV(X, ch4.envelope) X(audio.ch4.ratio) X(audio.ch4.frequency) X(audio.ch4.power) X(audio.ch4.stop) \
  X(audio.ch4.length) X(audio.ch4.lfsr) X(audio.ch4.nSamples) X(audio.ch4.samples) X(audio.ch4.sample) \
  X(audio.playingCh1) X(audio.playingCh2) X(audio.playingCh3) X(audio.playingCh4) X(audio.enable) \
  X(audio.frame) X(audio.skipFrame)
#define ENV(X, e) X(audio.e.length) X(audio.e.duty) X(audio.e.stepTime) X(audio.e.initialVolume) \
  X(audio.e.currentVolume) X(audio.e.direction) X(audio.e.dead) X(audio.e.nextStep)
#define COUNT(f) +1
#define N_FIELDS (0 CH_FIELDS(COUNT))
#define EXTRA_HDR (4 + 4 * N_FIELDS) /* u32 SRAM length, then one i32 per channel field */

// The live cart RAM (gb->memory.sram), not libretro's SAVE_RAM buffer: mGBA copies the live RAM
// into that buffer only some frames after the game writes it (sramDirtAge, which isn't saved), so
// the buffer lags and differs between a machine and one loaded from its snapshot.
static size_t sram_size(void) { struct GB *g = gb(); return g && g->memory.sram ? g->sramSize : 0; }

size_t lr_core_extra_size(void) { return gb() ? EXTRA_HDR + sram_size() : 0; }

void lr_core_extra_save(uint8_t *out) {
  struct GB *g = gb();
  if (!g) return;
  uint32_t n = (uint32_t)sram_size();
  memcpy(out, &n, 4);
  uint8_t *p = out + 4;
#define SAVE(f) { int32_t v = (int32_t)g->f; memcpy(p, &v, 4); p += 4; }
#define X SAVE
  CH_FIELDS(X)
#undef X
  if (n) memcpy(out + EXTRA_HDR, g->memory.sram, n);
}

void lr_core_extra_load(const uint8_t *in) {
  struct GB *g = gb();
  if (!g) return;
  uint32_t n;
  memcpy(&n, in, 4);
  const uint8_t *p = in + 4;
#define LOAD(f) { int32_t v; memcpy(&v, p, 4); p += 4; g->f = v; }
#define X LOAD
  CH_FIELDS(X)
#undef X
  if (n && n == sram_size()) memcpy(g->memory.sram, in + EXTRA_HDR, n);
}

bool lr_core_canon_range(int i, size_t *off, size_t *len) {
  static const size_t r[][2] = {{0x0A8, 8}, {0x1E0, 0x80}};
  if (i < 0 || i >= 2) return false;
  *off = r[i][0];
  *len = r[i][1];
  return true;
}
