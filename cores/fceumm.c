// FCEUmm wrapper for the Couch Plays libretro host: the NES since 1.24. Four upstream lines added (the one commit on our fork, see fceumm.env).
//
// Four Score through the stock libretro API: controller ports 3 and 4 set to the core's own
// gamepad device (RETRO_DEVICE_SUBCLASS(RETRO_DEVICE_JOYPAD, 1)) with retro_set_controller_port_device, or to RETRO_DEVICE_NONE.
// lr_nes_set_four() is called after the ROM, before frame 0, on every peer. The switch also goes
// into an 8-byte extra state block ("CPfc", four), and a load that changes it re-applies the ports,
// so a rollback or a late joiner gets the adapter the state was saved with.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <emscripten/emscripten.h>
#include "libretro.h"

static int four;

static void apply(int on) {
  four = on ? 1 : 0;
  unsigned dev = four ? RETRO_DEVICE_SUBCLASS(RETRO_DEVICE_JOYPAD, 1) : RETRO_DEVICE_NONE;
  retro_set_controller_port_device(2, dev);
  retro_set_controller_port_device(3, dev);
}

EMSCRIPTEN_KEEPALIVE void lr_nes_set_four(int on) { apply(on); }
EMSCRIPTEN_KEEPALIVE int lr_nes_four(void) { return four; }

// Canonical ranges (output-side or load-reset fields FCEUmm keeps in its state). Found by gate/rt checks:
//  - "LRST" (MMC1 lreset): saved, but MMC1_Restore sets it to 0 after every load, so a peer that loaded (a
//    rollback, a late joiner) hashes differently from one that didn't, in every MMC1 game. It only gates a
//    write within 2 CPU cycles of the last MMC1 reset (an RMW double write), never across a frame boundary.
//  - "FAC1"/"FAC2"/"FAC3" (the sound output filters' accumulators), "WAVE" (the head of the output mixing
//    buffer, 32 x i32) and "RWDA" (the DMC DAC level, which the CPU
//    can't read): output-side, but saved; re-running a frame from a state changed them (SMB3).
//  - "BC00".."BC03" (1.24 lr2): the expansion-audio chips' positions in the output sample buffer (MMC5, VRC6,
//    Namco 163, Sunsoft 5B), reset to the frame's sample count every frame: output-side like WAVE. A fresh load
//    kept the saver's values and hashed differently from then on (Castlevania III, MMC5).
// The host zeroes these in saved states and keeps the live values on load. Offsets are found once per
// load by scanning FCEUmm's own chunk headers (4-byte tag, u32 LE size) in a fresh serialize.
#include <stdlib.h>
static const char *canon_tags[] = {"LRST", "FAC1", "FAC2", "FAC3", "RWDA", "WAVE", "BC00", "BC01", "BC02", "BC03"};
static size_t canon_off[16], canon_len[16];
static int canon_n = -1;
static uint32_t le32(const uint8_t *p) { return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; }
// FCEUmm's layout (state.c): a 16-byte header, then sections (u8 type, u32 LE size), each a run of
// entries (4-byte tag, u32 LE size, data); sections 1-5 and 0x10 hold entries; host chunks (6+) are opaque and skipped.
static void canon_scan(void) {
  canon_n = 0;
  size_t n = retro_serialize_size();
  uint8_t *b = n ? malloc(n) : NULL;
  if (!b || !retro_serialize(b, n)) { free(b); return; }
  for (size_t p = 16; p + 5 <= n;) {
    uint8_t type = b[p];
    size_t sz = le32(b + p + 1), q = p + 5, end = q + sz;
    if (end > n) break;
    if ((type >= 1 && type <= 5) || type == 0x10)
      while (q + 8 <= end) {
        size_t len = le32(b + q + 4);
        if (q + 8 + len > end) break;
        for (unsigned t = 0; t < sizeof canon_tags / sizeof canon_tags[0] && canon_n < 16; t++)
          if (!memcmp(b + q, canon_tags[t], 4)) { canon_off[canon_n] = q + 8; canon_len[canon_n] = len; canon_n++; }
        q += 8 + len;
      }
    p = end;
  }
  free(b);
}

void lr_core_fixups(void) { four = 0; canon_n = -1; }
void lr_core_pre_serialize(void) {}
size_t lr_core_extra_size(void) { return 8; }

void lr_core_extra_save(uint8_t *out) {
  memset(out, 0, 8);
  memcpy(out, "CPfc", 4);
  out[4] = (uint8_t)four;
}

void lr_core_extra_load(const uint8_t *in) {
  if (memcmp(in, "CPfc", 4) == 0 && (in[4] ? 1 : 0) != four) apply(in[4]);
}

bool lr_core_canon_range(int i, size_t *off, size_t *len) {
  if (canon_n < 0) canon_scan();
  if (i < 0 || i >= canon_n) return false;
  *off = canon_off[i];
  *len = canon_len[i];
  return true;
}
