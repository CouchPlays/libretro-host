/* gbagate-fifo: Couch Plays' own Game Boy Advance test cart for the direct-sound FIFOs (cores/mgba-gba.c
 * item 9, lr5). CC0 / public domain, written by the team (engine), 2026-12-04. Not a game.
 *
 * Both Direct Sound channels play all the time, fed by their DMA in FIFO mode:
 *   - FIFO A: Timer 0 at 32768 Hz, DMA1 from a buffer in IWRAM, re-armed every frame with 0xB640 (32-bit,
 *     fixed destination), the way most sound drivers do it;
 *   - FIFO B: Timer 1 at a different rate, DMA2 from a long buffer in EWRAM, armed with 0xB200 (16-bit,
 *     incrementing destination; the hardware and mGBA force 32-bit and a fixed destination for a FIFO DMA)
 *     and re-armed only every 64 frames, so most frames start with the channel in mGBA's forced form.
 * Every few frames (and on L), after a state-dependent delay, it pauses the sound for 1-8 frames: both DMAs
 * stopped and both FIFOs reset (SOUNDCNT_H bits 11/15; again on A during a pause), so the FIFOs run dry and
 * keep their stale words. B writes a word to FIFO A from the CPU. A FIFO reset puts the ring's read and
 * write positions to slot 0, so which stale word sits where depends on where the ring was. mGBA's loader
 * puts a saved ring back at read = 0 (rotated), so on a machine that loaded a state the stale words came
 * out in other slots at the next pause, and they are in every state (lr4: saveload/rewind failed). The
 * frame state folds in KEYINPUT, Timer 2 (free-running, timing-sensitive) and
 * DMA2's progress; the picture shows it.
 */
#include <stdint.h>

typedef volatile uint16_t vu16;
typedef volatile uint32_t vu32;
#define REG16(a) (*(vu16 *)(a))
#define REG32(a) (*(vu32 *)(a))
#define REG_DISPCNT REG16(0x04000000)
#define REG_DISPSTAT REG16(0x04000004)
#define REG_SOUNDCNT_L REG16(0x04000080)
#define REG_SOUNDCNT_H REG16(0x04000082)
#define REG_SOUNDCNT_X REG16(0x04000084)
#define REG_FIFO_A REG32(0x040000A0)
#define REG_DMA1SAD REG32(0x040000BC)
#define REG_DMA1DAD REG32(0x040000C0)
#define REG_DMA1CNT_L REG16(0x040000C4)
#define REG_DMA1CNT_H REG16(0x040000C6)
#define REG_DMA2SAD REG32(0x040000C8)
#define REG_DMA2DAD REG32(0x040000CC)
#define REG_DMA2CNT_L REG16(0x040000D0)
#define REG_DMA2CNT_H REG16(0x040000D2)
#define REG_TM0CNT_L REG16(0x04000100)
#define REG_TM0CNT_H REG16(0x04000102)
#define REG_TM1CNT_L REG16(0x04000104)
#define REG_TM1CNT_H REG16(0x04000106)
#define REG_TM2CNT_L REG16(0x04000108)
#define REG_TM2CNT_H REG16(0x0400010A)
#define REG_KEYINPUT REG16(0x04000130)
#define REG_IE REG16(0x04000200)
#define REG_IF REG16(0x04000202)
#define REG_WAITCNT REG16(0x04000204)
#define REG_IME REG16(0x04000208)
#define BIOS_IF REG16(0x03007FF8)
#define BIOS_IRQ_HANDLER REG32(0x03007FFC)
#define VRAM ((vu16 *)0x06000000)

#define SOUND_ON 0x730E    /* PSG 100 %, A and B 100 %, A left+right on Timer 0, B left+right on Timer 1 */
#define RESET_A 0x0800
#define RESET_B 0x8000
#define BUF_A_WORDS 512    /* IWRAM */
#define BUF_B ((vu32 *)0x02000000) /* EWRAM, 64 frames of FIFO B */
#define BUF_B_WORDS (48 * 1024)

static uint32_t buf_a[BUF_A_WORDS] __attribute__((aligned(4)));
static uint32_t state = 0x2468ACE1u, frame, silent;
static uint16_t prev_keys;

static inline void bios_vblank_intr_wait(void)
{
    asm volatile("swi 0x05" ::: "r0", "r1", "r2", "r3", "memory");
}

__attribute__((target("arm"), section(".iwram"), noinline)) void irq_handler(void)
{
    uint16_t f = REG_IF & REG_IE;
    REG_IF = f;
    BIOS_IF |= f;
}

static uint32_t next(uint32_t s) { return s * 1664525u + 1013904223u; }

static void arm_b(void)
{
    REG_DMA2CNT_H = 0;
    REG_DMA2SAD = (uint32_t)BUF_B;
    REG_DMA2DAD = 0x040000A4;
    REG_DMA2CNT_L = 0;
    REG_DMA2CNT_H = 0xB200; /* enable, FIFO timing, repeat, 16-bit, incrementing destination */
}

int main(void)
{
    REG_WAITCNT = 0x4317;
    REG_DISPCNT = 0x0403; /* mode 3, BG2 */
    uint32_t s = state;
    for (int i = 0; i < BUF_B_WORDS; i++) BUF_B[i] = s = next(s);
    for (int i = 0; i < BUF_A_WORDS; i++) buf_a[i] = s = next(s);

    REG_SOUNDCNT_X = 0x80;
    REG_SOUNDCNT_L = 0;
    REG_SOUNDCNT_H = SOUND_ON | RESET_A | RESET_B;
    REG_TM0CNT_L = (uint16_t)(65536 - 512);
    REG_TM0CNT_H = 0x0080;
    REG_TM1CNT_L = (uint16_t)(65536 - 397);
    REG_TM1CNT_H = 0x0080;
    REG_TM2CNT_L = 0;
    REG_TM2CNT_H = 0x0080; /* free-running at the CPU clock: any cycle difference shows in the state */
    REG_DMA1DAD = 0x040000A0;
    arm_b();

    BIOS_IRQ_HANDLER = (uint32_t)irq_handler;
    REG_DISPSTAT = 1 << 3;
    REG_IE = 1;
    REG_IME = 1;

    for (;;) {
        bios_vblank_intr_wait();
        if (silent) {
            if (!--silent) arm_b();
        } else if ((frame & 63) == 63) {
            arm_b();
        }
        if (!silent) {
            REG_DMA1CNT_H = 0;
            REG_DMA1SAD = (uint32_t)&buf_a[(frame * 37) & (BUF_A_WORDS / 2 - 1)];
            REG_DMA1CNT_H = 0xB640; /* enable, FIFO timing, repeat, 32-bit, fixed destination */
        }

        uint16_t keys = (uint16_t)(~REG_KEYINPUT & 0x3FF);
        uint16_t newp = keys & (uint16_t)~prev_keys;
        prev_keys = keys;
        state = next(state) ^ ((uint32_t)keys * 0x9E3779B1u);
        state += REG_TM2CNT_L ^ (REG32(0x040000C8) << 3) ^ frame;

        /* new sample data for both channels */
        for (int i = 0; i < 8; i++) buf_a[(state + i * 61) & (BUF_A_WORDS - 1)] ^= state + i;
        BUF_B[(state >> 7) % BUF_B_WORDS] = state;

        /* a state-dependent delay, so the pause below starts at a different point of each frame */
        for (volatile uint32_t d = (state >> 20) & 0x3FF; d; d--) {}
        if (silent && (newp & 0x001)) { /* A during a pause: reset both FIFOs again */
            REG_SOUNDCNT_H = SOUND_ON | RESET_A | RESET_B;
            REG_SOUNDCNT_H = SOUND_ON;
        }
        if (keys & 0x002) REG_FIFO_A = state; /* B: a CPU write into FIFO A */
        /* now and then (and on L) a pause: both DMAs stopped, both FIFOs reset, for 1-8 frames. The FIFOs
           run dry and keep their stale words, which are in every state. */
        if (!silent && (((state >> 13) & 7) == 0 || (newp & 0x200))) {
            REG_DMA1CNT_H = 0;
            REG_DMA2CNT_H = 0;
            REG_SOUNDCNT_H = SOUND_ON | RESET_A | RESET_B;
            REG_SOUNDCNT_H = SOUND_ON;
            silent = 1 + ((state >> 5) & 7);
        }

        uint16_t col = (uint16_t)(state & 0x7FFF) | 0x0421;
        int row = (int)(frame % 160);
        for (int x = 0; x < 240; x++) VRAM[row * 240 + x] = (uint16_t)((col ^ (x * (state >> 17))) & 0x7FFF);
        frame++;
    }
}
