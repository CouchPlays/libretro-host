/* gbagate: Couch Plays' own Game Boy Advance test cart for the libretro gate (save-type coverage).
 * CC0 / public domain, written by the team (backend), 2026-11-22. Not a game.
 *
 * Built in four variants (Makefile): SAVE_SRAM ("SRAM_V113"), SAVE_FLASH ("FLASH1M_V103", 128 KiB
 * flash: command protocol, sector erase, bank switch), SAVE_EEPROM ("EEPROM_V124", 8 KiB EEPROM
 * over DMA3 with 14-bit addresses) and SAVE_AUTO (SRAM code, no ID string: mGBA detects SRAM on
 * the first write).
 *
 * Every frame (after VBlankIntrWait, an HLE BIOS SWI) it:
 *   - reads KEYINPUT (all 10 buttons) into a 32-bit LCG state, together with the frame count, a
 *     timer IRQ counter (Timer 2) and Timer 1, which counts Direct Sound samples (cascade on
 *     Timer 0), so any timing difference changes the state;
 *   - draws in mode 3: a block at a cursor the D-pad moves, one scanline of a pattern from the
 *     state, a bar showing the last value read back from save memory; R clears a band with
 *     CpuSet; positions use the BIOS Div SWI;
 *   - sound: Direct Sound A (Timer 0 at 18157 Hz, DMA1 in FIFO mode, a new 304-sample buffer each
 *     frame whose wave depends on the state), PSG channel 1 (sweep + envelope) on new presses and
 *     every 32 frames, channel 2 on Select, noise (channel 4) on B;
 *   - every 30 frames and on each new A or L press, writes 4 bytes derived from the state to a
 *     state-dependent save address, reads 4 bytes back from another one and folds them into the
 *     state, so a wrong save rollback changes the picture. At boot it folds 16 saved bytes in.
 */
#include <stdint.h>

typedef volatile uint8_t vu8;
typedef volatile uint16_t vu16;
typedef volatile uint32_t vu32;

#define REG16(a) (*(vu16 *)(a))
#define REG32(a) (*(vu32 *)(a))
#define REG_DISPCNT REG16(0x04000000)
#define REG_DISPSTAT REG16(0x04000004)
#define REG_SOUND1CNT_L REG16(0x04000060)
#define REG_SOUND1CNT_H REG16(0x04000062)
#define REG_SOUND1CNT_X REG16(0x04000064)
#define REG_SOUND2CNT_L REG16(0x04000068)
#define REG_SOUND2CNT_H REG16(0x0400006C)
#define REG_SOUND4CNT_L REG16(0x04000078)
#define REG_SOUND4CNT_H REG16(0x0400007C)
#define REG_SOUNDCNT_L REG16(0x04000080)
#define REG_SOUNDCNT_H REG16(0x04000082)
#define REG_SOUNDCNT_X REG16(0x04000084)
#define REG_FIFO_A_ADDR 0x040000A0
#define REG_DMA1SAD REG32(0x040000BC)
#define REG_DMA1DAD REG32(0x040000C0)
#define REG_DMA1CNT_H REG16(0x040000C6)
#define REG_DMA3SAD REG32(0x040000D4)
#define REG_DMA3DAD REG32(0x040000D8)
#define REG_DMA3CNT REG32(0x040000DC)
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

#define IRQ_VBLANK 0x0001
#define IRQ_TIMER2 0x0020
#define KEY_A 0x001
#define KEY_B 0x002
#define KEY_SELECT 0x004
#define KEY_START 0x008
#define KEY_RIGHT 0x010
#define KEY_LEFT 0x020
#define KEY_UP 0x040
#define KEY_DOWN 0x080
#define KEY_R 0x100
#define KEY_L 0x200

#define SAMPLES_PER_FRAME 304 /* 280896 cycles per frame / 924 cycles per sample */

/* The library ID string mGBA (like the real carts' SDK) scans the ROM for. */
#if defined(SAVE_SRAM)
__attribute__((section(".saveid"), used, aligned(4))) static const char save_id[12] = "SRAM_V113";
#elif defined(SAVE_FLASH)
__attribute__((section(".saveid"), used, aligned(4))) static const char save_id[16] = "FLASH1M_V103";
#elif defined(SAVE_EEPROM)
__attribute__((section(".saveid"), used, aligned(4))) static const char save_id[12] = "EEPROM_V124";
#elif !defined(SAVE_AUTO)
#error "define SAVE_SRAM, SAVE_FLASH, SAVE_EEPROM or SAVE_AUTO"
#endif

static volatile uint32_t irq_count, vbl_count;
static uint32_t state, frame, save_count, last_read;
static uint16_t prev_keys;
static int cur_x = 116, cur_y = 76;
static int8_t sound_buf[2][SAMPLES_PER_FRAME] __attribute__((aligned(4)));
static int sound_cur;

/* ---- BIOS calls (mGBA's HLE BIOS implements these) ---- */
static inline void bios_vblank_intr_wait(void)
{
    asm volatile("swi 0x05" ::: "r0", "r1", "r2", "r3", "memory");
}

static inline int bios_mod(int num, int den)
{
    register int r0 asm("r0") = num;
    register int r1 asm("r1") = den;
    register int r3 asm("r3");
    asm volatile("swi 0x06" : "+r"(r0), "+r"(r1), "=r"(r3)::"r2", "memory");
    (void)r3;
    return r1; /* remainder */
}

static inline void bios_cpu_fill32(const uint32_t *src, volatile void *dst, uint32_t words)
{
    register const uint32_t *r0 asm("r0") = src;
    register volatile void *r1 asm("r1") = dst;
    register uint32_t r2 asm("r2") = words | (1u << 24) | (1u << 26); /* fill, 32-bit */
    asm volatile("swi 0x0B" : "+r"(r0), "+r"(r1), "+r"(r2)::"r3", "memory");
}

/* ---- IRQ handler: ARM code in IWRAM, called by the BIOS IRQ vector ---- */
__attribute__((target("arm"), section(".iwram"), noinline)) void irq_handler(void)
{
    uint16_t f = REG_IF & REG_IE;
    if (f & IRQ_TIMER2) irq_count++;
    if (f & IRQ_VBLANK) vbl_count++;
    REG_IF = f;
    BIOS_IF |= f;
}

/* ---- save memory ---- */
#if defined(SAVE_SRAM) || defined(SAVE_AUTO)
#define SRAM ((vu8 *)0x0E000000)
static void save_write(uint32_t key, const uint8_t *b)
{
    uint32_t a = (key >> 8) & 0x7FFC;
    for (int i = 0; i < 4; i++) SRAM[a + i] = b[i];
}
static uint32_t save_read(uint32_t key)
{
    uint32_t a = (key >> 14) & 0x7FFC;
    return SRAM[a] | (SRAM[a + 1] << 8) | (SRAM[a + 2] << 16) | ((uint32_t)SRAM[a + 3] << 24);
}
static void save_init(void) {}

#elif defined(SAVE_FLASH)
#define FL ((vu8 *)0x0E000000)
static void fl_cmd(uint8_t c)
{
    FL[0x5555] = 0xAA;
    FL[0x2AAA] = 0x55;
    FL[0x5555] = c;
}
static void fl_wait(uint32_t a, uint8_t want)
{
    for (int i = 0; i < 20000 && FL[a] != want; i++) {}
}
static void fl_bank(uint8_t b)
{
    fl_cmd(0xB0);
    FL[0] = b;
}
static void save_init(void)
{
    fl_cmd(0x90); /* ID mode: manufacturer + device */
    uint32_t id = FL[0] | (FL[1] << 8);
    fl_cmd(0xF0);
    state ^= id * 0x2C1B3C6Du;
    fl_bank(0);
}
static void save_write(uint32_t key, const uint8_t *b)
{
    fl_bank((key >> 3) & 1);
    uint32_t sector = (key >> 4) & 15;
    fl_cmd(0x80); /* erase sector */
    FL[0x5555] = 0xAA;
    FL[0x2AAA] = 0x55;
    FL[sector << 12] = 0x30;
    fl_wait(sector << 12, 0xFF);
    uint32_t a = (sector << 12) | ((key >> 8) & 0xFFC);
    for (int i = 0; i < 4; i++) {
        fl_cmd(0xA0); /* program byte */
        FL[a + i] = b[i];
        fl_wait(a + i, b[i]);
    }
}
static uint32_t save_read(uint32_t key)
{
    uint32_t a = (key >> 14) & 0xFFFC; /* in the bank selected last */
    return FL[a] | (FL[a + 1] << 8) | (FL[a + 2] << 16) | ((uint32_t)FL[a + 3] << 24);
}

#elif defined(SAVE_EEPROM)
#define EEPROM_ADDR 0x0D000000
static uint16_t ebuf[81] __attribute__((aligned(4)));
static void dma3_16(const volatile void *src, volatile void *dst, uint32_t count)
{
    REG_DMA3SAD = (uint32_t)src;
    REG_DMA3DAD = (uint32_t)dst;
    REG_DMA3CNT = count | (0x8000u << 16); /* enable, 16-bit, increment */
    while (REG_DMA3CNT & (0x8000u << 16)) {}
}
static void eeprom_addr_bits(int *i, uint32_t block)
{
    for (int b = 13; b >= 0; b--) ebuf[(*i)++] = (block >> b) & 1;
}
static void eeprom_write_block(uint32_t block, const uint8_t *d8)
{
    int i = 0;
    ebuf[i++] = 1;
    ebuf[i++] = 0;
    eeprom_addr_bits(&i, block);
    for (int k = 0; k < 8; k++)
        for (int b = 7; b >= 0; b--) ebuf[i++] = (d8[k] >> b) & 1;
    ebuf[i++] = 0;
    dma3_16(ebuf, (void *)EEPROM_ADDR, 81);
    for (int t = 0; t < 20000 && !(*(vu16 *)EEPROM_ADDR & 1); t++) {}
}
static void eeprom_read_block(uint32_t block, uint8_t *d8)
{
    int i = 0;
    ebuf[i++] = 1;
    ebuf[i++] = 1;
    eeprom_addr_bits(&i, block);
    ebuf[i++] = 0;
    dma3_16(ebuf, (void *)EEPROM_ADDR, 17);
    dma3_16((void *)EEPROM_ADDR, ebuf, 68);
    for (int k = 0; k < 8; k++) {
        uint8_t v = 0;
        for (int b = 0; b < 8; b++) v = (v << 1) | (ebuf[4 + k * 8 + b] & 1);
        d8[k] = v;
    }
}
static void save_init(void) {}
static void save_write(uint32_t key, const uint8_t *b)
{
    uint8_t blk[8];
    for (int k = 0; k < 8; k++) blk[k] = b[k & 3] ^ (uint8_t)(k * 37);
    eeprom_write_block((key >> 8) & 1023, blk);
}
static uint32_t save_read(uint32_t key)
{
    uint8_t blk[8];
    eeprom_read_block((key >> 14) & 1023, blk);
    return blk[0] | (blk[1] << 8) | (blk[2] << 16) | ((uint32_t)blk[7] << 24);
}
#endif

static void do_save(void)
{
    uint8_t b[4] = {(uint8_t)state, (uint8_t)(state >> 8), (uint8_t)(state >> 16), (uint8_t)((state >> 24) ^ frame)};
    save_write(state, b);
    last_read = save_read(state * 0x9E3779B1u);
    state ^= last_read * 0x85EBCA6Bu;
    save_count++;
}

/* ---- sound ---- */
static void sound_init(void)
{
    REG_SOUNDCNT_X = 0x80;   /* master enable */
    REG_SOUNDCNT_L = 0xFF77; /* PSG 1-4 left+right, full volume */
    REG_SOUNDCNT_H = 0x0B0E; /* PSG 100%, DMA A 100%, A left+right, timer 0, reset FIFO A */
    REG_TM0CNT_L = (uint16_t)(65536 - 924);
    REG_TM0CNT_H = 0x0080;   /* Timer 0: 18157 Hz sample clock */
    REG_TM1CNT_L = 0;
    REG_TM1CNT_H = 0x0084;   /* Timer 1: counts samples (cascade) */
    REG_DMA1DAD = REG_FIFO_A_ADDR;
}

static void sound_restart_dma(void)
{
    REG_DMA1CNT_H = 0;
    REG_DMA1SAD = (uint32_t)sound_buf[sound_cur];
    REG_DMA1CNT_H = 0xB640; /* enable, FIFO timing, 32-bit, repeat, fixed destination */
    sound_cur ^= 1;
}

static void sound_fill(uint32_t s)
{
    int8_t *buf = sound_buf[sound_cur];
    int period = 8 + ((s >> 24) & 63);
    int amp = 24 + ((s >> 18) & 63);
    int saw = (s >> 9) & 1;
    for (int i = 0; i < SAMPLES_PER_FRAME; i++) {
        int ph = bios_mod(i + (int)(frame * SAMPLES_PER_FRAME), period);
        int v = saw ? (ph * 2 * amp) / period - amp : (ph < period / 2 ? amp : -amp);
        buf[i] = (int8_t)v;
    }
}

static void psg(uint16_t newp)
{
    if ((newp & 0x3FF) || (frame & 31) == 0) {
        REG_SOUND1CNT_L = (uint16_t)((((state & 7) | 1) << 4) | (state & 8) | ((state >> 4) & 7));
        REG_SOUND1CNT_H = (uint16_t)(0x0080 | (3 << 8) | (12 << 12));
        REG_SOUND1CNT_X = (uint16_t)(0x8000 | (0x400 + ((state >> 20) & 0x3FF)));
    }
    if (newp & KEY_SELECT) {
        REG_SOUND2CNT_L = 0xF780;
        REG_SOUND2CNT_H = (uint16_t)(0x8000 | (0x500 + ((state >> 12) & 0x1FF)));
    }
    if (newp & KEY_B) {
        REG_SOUND4CNT_L = 0xA100;
        REG_SOUND4CNT_H = (uint16_t)(0x8000 | (state & 0xFF));
    }
}

/* ---- picture ---- */
static void draw(uint16_t keys)
{
    static const uint32_t zero = 0;
    if (keys & KEY_RIGHT) cur_x++;
    if (keys & KEY_LEFT) cur_x--;
    if (keys & KEY_DOWN) cur_y++;
    if (keys & KEY_UP) cur_y--;
    cur_x = bios_mod(cur_x + 240, 240);
    cur_y = bios_mod(cur_y + 160, 160);
    uint16_t col = (uint16_t)((state >> 8) & 0x7FFF) | 0x0421;
    for (int y = 0; y < 6; y++)
        for (int x = 0; x < 6; x++) VRAM[bios_mod(cur_y + y, 160) * 240 + bios_mod(cur_x + x, 240)] = col;
    int row = 8 + bios_mod((int)frame, 152);
    uint32_t hi = (state >> 16) | 1;
    for (int x = 0; x < 240; x++) VRAM[row * 240 + x] = (uint16_t)(((x * hi) ^ state ^ (x << 5)) & 0x7FFF);
    for (int x = 0; x < 240; x++) {
        uint16_t c = (last_read >> ((x >> 3) & 31)) & 1 ? (uint16_t)(last_read & 0x7FFF) | 0x1F : 0x2108;
        for (int y = 0; y < 4; y++) VRAM[y * 240 + x] = c;
    }
    if (keys & KEY_R) bios_cpu_fill32(&zero, &VRAM[(8 + bios_mod((int)(state >> 4), 136)) * 240], 240 * 16 / 2);
    if (keys & KEY_START) VRAM[bios_mod((int)(state >> 3), 240 * 160)] = 0x7FFF;
}

int main(void)
{
    static const uint32_t zero = 0;
    REG_WAITCNT = 0x4317;
    REG_DISPCNT = 0x0403; /* mode 3, BG2 */
    bios_cpu_fill32(&zero, VRAM, 240 * 160 / 2);

    state = 0x13579BDFu;
    for (int i = 0; i < 256; i++) state = state * 31 + ((vu8 *)0x02000000)[i]; /* power-on EWRAM */
    save_init();
    for (int i = 0; i < 4; i++) state ^= save_read(0x01234567u * (uint32_t)(i + 1)) * (uint32_t)(i * 2 + 1);

    sound_init();
    BIOS_IRQ_HANDLER = (uint32_t)irq_handler;
    REG_TM2CNT_L = (uint16_t)(65536 - 200);
    REG_TM2CNT_H = 0x00C3; /* Timer 2: /1024, IRQ */
    REG_DISPSTAT = 1 << 3; /* VBlank IRQ */
    REG_IE = IRQ_VBLANK | IRQ_TIMER2;
    REG_IME = 1;

    for (;;) {
        bios_vblank_intr_wait();
        sound_restart_dma();
        uint16_t keys = (uint16_t)(~REG_KEYINPUT & 0x3FF);
        uint16_t newp = keys & (uint16_t)~prev_keys;
        prev_keys = keys;
        state = state * 1664525u + 1013904223u;
        state ^= (uint32_t)keys * 0x9E3779B1u;
        state += frame ^ (irq_count << 7) ^ ((uint32_t)REG_TM1CNT_L << 13) ^ (vbl_count << 21);
        draw(keys);
        psg(newp);
        sound_fill(state);
        if ((frame % 30) == 0 || (newp & (KEY_A | KEY_L))) do_save();
        frame++;
    }
}
