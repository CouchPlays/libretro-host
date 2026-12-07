/* gbagate-rtc: Couch Plays' own Game Boy Advance test cart for the cartridge real-time clock (cores/mgba-gba.c
 * items 2 and 10, lr5). CC0 / public domain, written by the team (engine), 2026-12-04. Not a game.
 *
 * Game code "ZRTC": our mGBA wrapper gives this code the GPIO RTC (S-3511 protocol at 0x080000C4) that mGBA
 * otherwise only gives carts in its override table. Every frame it reads the date and time (command 0x65,
 * 7 BCD bytes), folds them with KEYINPUT into a state word and draws the seven bytes as bars plus a line
 * from the state. Every 256 frames it also reads the control register (command 0x63). So a machine whose
 * RTC reads another hour, day or year than its peer (lr4: the page's time zone) ends in another state.
 * gate/tz-check.mjs runs it under several time zones and compares.
 */
#include <stdint.h>

typedef volatile uint16_t vu16;
#define REG16(a) (*(vu16 *)(a))
#define REG_DISPCNT REG16(0x04000000)
#define REG_DISPSTAT REG16(0x04000004)
#define REG_KEYINPUT REG16(0x04000130)
#define REG_IE REG16(0x04000200)
#define REG_IF REG16(0x04000202)
#define REG_WAITCNT REG16(0x04000204)
#define REG_IME REG16(0x04000208)
#define BIOS_IF REG16(0x03007FF8)
#define BIOS_IRQ_HANDLER (*(volatile uint32_t *)0x03007FFC)
#define VRAM ((vu16 *)0x06000000)
#define GPIO_DATA REG16(0x080000C4)
#define GPIO_DIR REG16(0x080000C6)
#define GPIO_CTRL REG16(0x080000C8)
#define SCK 1
#define SIO 2
#define CS 4

static uint32_t state = 0x13572468u, frame;
static uint8_t rtc[8];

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

static void rtc_cmd(uint8_t c)
{
    for (int i = 0; i < 8; i++) {
        uint16_t b = (uint16_t)(((c >> (7 - i)) & 1) << 1);
        GPIO_DATA = b | CS;
        GPIO_DATA = b | CS;
        GPIO_DATA = b | CS | SCK;
    }
}

static uint8_t rtc_byte(void)
{
    uint8_t v = 0;
    for (int i = 0; i < 8; i++) {
        GPIO_DATA = CS;
        GPIO_DATA = CS;
        GPIO_DATA = CS | SCK;
        v = (uint8_t)((v >> 1) | (((GPIO_DATA & SIO) >> 1) << 7));
    }
    return v;
}

static void rtc_read(uint8_t cmd, int n)
{
    GPIO_DATA = SCK;
    GPIO_DATA = SCK | CS;
    GPIO_DIR = SCK | SIO | CS;
    rtc_cmd(cmd);
    GPIO_DIR = SCK | CS;
    for (int i = 0; i < n; i++) rtc[i] = rtc_byte();
    GPIO_DATA = SCK;
    GPIO_DATA = SCK;
}

int main(void)
{
    REG_WAITCNT = 0x4317;
    REG_DISPCNT = 0x0403; /* mode 3, BG2 */
    GPIO_CTRL = 1;        /* GPIO readable */
    BIOS_IRQ_HANDLER = (uint32_t)irq_handler;
    REG_DISPSTAT = 1 << 3;
    REG_IE = 1;
    REG_IME = 1;

    for (;;) {
        bios_vblank_intr_wait();
        if ((frame & 255) == 0) {
            rtc_read(0x63, 1); /* control register */
            state ^= (uint32_t)rtc[0] << 24;
        }
        rtc_read(0x65, 7); /* year, month, day, weekday, hour, minute, second */
        uint16_t keys = (uint16_t)(~REG_KEYINPUT & 0x3FF);
        state = state * 1664525u + 1013904223u;
        state ^= (uint32_t)keys * 0x9E3779B1u;
        for (int i = 0; i < 7; i++) state = (state ^ rtc[i]) * 0x01000193u;

        /* seven bars: the date and time bytes */
        for (int i = 0; i < 7; i++) {
            uint16_t col = (uint16_t)(0x001F << ((i % 3) * 5));
            for (int x = 0; x < 240; x++) VRAM[(8 + i * 8) * 240 + x] = x < rtc[i] ? col : 0;
        }
        int row = 72 + (int)(frame % 88);
        for (int x = 0; x < 240; x++) VRAM[row * 240 + x] = (uint16_t)((state ^ (x * 0x2345u)) & 0x7FFF);
        frame++;
    }
}
