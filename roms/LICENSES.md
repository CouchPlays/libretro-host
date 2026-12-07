# Test carts for the libretro gate

Only carts we may use and redistribute. No commercial ROMs.

| File | sha1 | Source | Licence |
| --- | --- | --- | --- |
| `gbgate.gb` | a347de84798fe76f1cfda56291a4c51ad40f76a3 | Ours, `gbgate.asm`, built by `build.sh` (rgbds 0.9.4) | CC0 / public domain |
| `gbrtc.gb` | 4223e583d6398cda5cd8373456945597281f6a5a | Ours, `gbrtc.asm`, built by `build.sh` (rgbds 0.9.4): MBC3+TIMER+RAM+BATTERY; latches the RTC every loop, copies seconds/minutes/hours/day into WRAM $C000-$C003, scrolls the background by the seconds | CC0 / public domain |
| `gbagate-sram.gba` | d5eccc4ec22b5478c0cf3a463211d8969158dd3a | Ours, `gbagate/` (gbagate.c, crt0.s, gbagate.ld) built `-DSAVE_SRAM` by `build-gba.sh` (devkitARM r68 in mm-backend-gbahb:dev); ID `SRAM_V113`, 32 KiB SRAM | CC0 / public domain |
| `gbagate-flash.gba` | 8e51617ac35c8fea737b7c76f98551f189e94e74 | Ours, same source, `-DSAVE_FLASH`; ID `FLASH1M_V103`, 128 KiB flash (command protocol, sector erase, bank switch to bank 1) | CC0 / public domain |
| `gbagate-eeprom.gba` | 84281c349c83a879cac1866ab4cfcd7c93c887ed | Ours, same source, `-DSAVE_EEPROM`; ID `EEPROM_V124`, 8 KiB EEPROM over DMA3 (14-bit addresses) | CC0 / public domain |
| `gbagate-auto.gba` | e811975ef0986a32da11f3cdbe4c4ddf57da7427 | Ours, same source, `-DSAVE_AUTO`; no ID string, mGBA autodetects SRAM (32 KiB) on the first write | CC0 / public domain |
| `gbagate-sio.gba` | 6e6a0245d1dd1a8770465a8355396bf80e4fd7f9 | Ours, written by `gbagate/mksio.mjs` (hand-assembled ARM, no toolchain; 1.22.4): starts and polls a normal-mode link transfer every loop, mixes the poll count and KEYINPUT into EWRAM, keeps the wave channel playing; 1 KiB, no save | CC0 / public domain |
| `gbagate-fifo.gba` | 81dbf2fee57bcd06878aa98ccf24c34c6407411c | Ours, `gbagate/gbafifo.c` (with crt0.s, gbagate.ld) built by `build-gba.sh` (devkitARM r68; lr5): Direct Sound A and B fed by DMA1/DMA2 in FIFO mode, sound pauses that stop both DMAs and reset both FIFOs, a CPU write into FIFO A on B; no save | CC0 / public domain |
| `gbagate-rtc.gba` | 3be8cd01fe916a6df7b4bfc2f96699f349aa0d2c | Ours, `gbagate/gbartc.c` (with crt0.s, gbagate.ld) built by `build-gba.sh` (devkitARM r68; lr5): reads the GPIO RTC (S-3511 protocol) every frame and folds the date/time into its state; game code `ZRTC`; no save | CC0 / public domain |
| `dmg-acid2.gb` | e04b6f1b754fca299bea97fc54d00763a6f6b3ef | Matt Currie, https://github.com/mattcurrie/dmg-acid2, release v1.0 binary (the 2020 source needs rgbds < 0.5) | MIT, Copyright (c) 2020 Matt Currie (`dmg-acid2-LICENSE.txt`, from that repo) |

Not used: blargg's test ROMs (no licence stated), mooneye-test-suite (MIT, would need building; not needed for this spike).

The GBA test carts link nothing but our own crt0.s and libgcc (GCC runtime library exception); they are CC0 like their source. The gbafix tool writes the Nintendo logo into the header (needed to boot), as rgbfix does for gbgate.gb.
