// Cores and test carts the gate knows. Paths are relative to the product root (above core/).
import { gbOptions, gbaOptions, fceummOptions } from '../host/lrcore.mjs';
// Licence lines are the manual checklist entry (checked by hand against each project's LICENSE).
export const CORES = {
  sameboy: {
    kind: 'libretro',
    module: 'core/libretro/pkg/sameboy/sameboy.mjs',
    wasm: 'core/libretro/pkg/sameboy/sameboy.wasm',
    licence: 'MIT (Expat), SameBoy LICENSE, commit ea667ad7; boot ROMs are SameBoy\'s own free ones (MIT), built from source',
    budgetHz: 59.7275,
    carts: {
      gbgate: { rom: 'core/libretro/roms/gbgate.gb', name: 'gbgate.gb', options: { sameboy_model: 'Game Boy' } },
      'gbgate-cgb': { rom: 'core/libretro/roms/gbgate.gb', name: 'gbgate.gb', options: { sameboy_model: 'Game Boy Color' } },
      acid2: { rom: 'core/libretro/roms/dmg-acid2.gb', name: 'dmg-acid2.gb', options: { sameboy_model: 'Game Boy' } },
    },
  },
  mgba: {
    kind: 'libretro',
    module: 'core/libretro/pkg/mgba/mgba.mjs',
    wasm: 'core/libretro/pkg/mgba/mgba.wasm',
    licence: 'MPL-2.0, mGBA LICENSE; built-in HLE GBA BIOS (no Nintendo BIOS)',
    budgetHz: 59.7275,
    // Same options as the shipping loader (web/src/emu/libretro.ts gbOptions): model from the cart
    // header (CGB flag -> Game Boy Color, else Game Boy), no SGB borders (always 160x144).
    optionsFor: (rom) => gbOptions(rom),
    carts: {
      gbgate: { rom: 'core/libretro/roms/gbgate.gb', name: 'gbgate.gb', options: { mgba_gb_model: 'Game Boy', mgba_sgb_borders: 'OFF' } },
      // 1.24 cartridge clock: MBC3+RTC (ours, CC0; roms/gbrtc.asm), also for gate/rtc-check.mjs
      gbrtc: { rom: 'core/libretro/roms/gbrtc.gb', name: 'gbrtc.gb', options: { mgba_gb_model: 'Game Boy', mgba_sgb_borders: 'OFF' } },
    },
  },
  // Game Boy Advance (1.22): its own module, same mGBA commit, GB compiled out, its own fixups
  // (cores/mgba-gba.c). Input is a u16 RetroPad mask per port (pad16: the gate scripts all 10 GBA
  // buttons, L and R included).
  'mgba-gba': {
    kind: 'libretro',
    module: 'core/libretro/pkg/mgba-gba/mgba-gba.mjs',
    wasm: 'core/libretro/pkg/mgba-gba/mgba-gba.wasm',
    licence: 'MPL-2.0, mGBA LICENSE; built-in HLE GBA BIOS (no Nintendo BIOS file, ever)',
    budgetHz: 16777216 / 280896,
    pad16: true,
    optionsFor: () => gbaOptions(),
    carts: {
      'gbagate-sram': { rom: 'core/libretro/roms/gbagate-sram.gba', name: 'gbagate-sram.gba', options: gbaOptions() },
      'gbagate-flash': { rom: 'core/libretro/roms/gbagate-flash.gba', name: 'gbagate-flash.gba', options: gbaOptions() },
      'gbagate-eeprom': { rom: 'core/libretro/roms/gbagate-eeprom.gba', name: 'gbagate-eeprom.gba', options: gbaOptions() },
      'gbagate-auto': { rom: 'core/libretro/roms/gbagate-auto.gba', name: 'gbagate-auto.gba', options: gbaOptions() },
      // 1.22.4: the link port (cores/mgba-gba.c items 6-7)
      'gbagate-sio': { rom: 'core/libretro/roms/gbagate-sio.gba', name: 'gbagate-sio.gba', options: gbaOptions() },
      // lr5: direct-sound FIFO resets and sound DMA after a load (cores/mgba-gba.c item 9)
      // lr5: the GPIO RTC read every frame (cores/mgba-gba.c item 10; gate/tz-check.mjs runs it per time zone)
      'gbagate-rtc': { rom: 'core/libretro/roms/gbagate-rtc.gba', name: 'gbagate-rtc.gba', options: gbaOptions() },
      'gbagate-fifo': { rom: 'core/libretro/roms/gbagate-fifo.gba', name: 'gbagate-fifo.gba', options: gbaOptions() },
    },
  },
  // NES (1.24): FCEUmm in its own module. Four Score carts (four: true) script 4 ports with the adapter on.
  fceumm: {
    kind: 'libretro',
    module: 'core/libretro/pkg/fceumm/fceumm.mjs',
    wasm: 'core/libretro/pkg/fceumm/fceumm.wasm',
    licence: 'GPL-2.0',
    budgetHz: 1008307711 / 16777215,
    optionsFor: () => fceummOptions(),
    carts: {
      lightcycles: { rom: 'roms/dist/lightcycles.nes', name: 'lightcycles.nes', options: fceummOptions() },
      'lightcycles-4p': { rom: 'roms/dist/lightcycles.nes', name: 'lightcycles.nes', options: fceummOptions(), four: true },
      pong: { rom: 'roms/dist/pong.nes', name: 'pong.nes', options: fceummOptions() },
      eyes: { rom: 'roms/dist/eyes.nes', name: 'eyes.nes', options: fceummOptions() },
      diver: { rom: 'roms/dist/diver.nes', name: 'diver.nes', options: fceummOptions() },
      inputmix: { rom: 'roms/test/inputmix/inputmix.nes', name: 'inputmix.nes', options: fceummOptions() },
      // the homebrew catalogue (roms/dist/homebrew)
      croom: { rom: 'roms/dist/homebrew/croom.nes', name: 'croom.nes', options: fceummOptions() },
      dabg: { rom: 'roms/dist/homebrew/dabg.nes', name: 'dabg.nes', options: fceummOptions() },
      donsol: { rom: 'roms/dist/homebrew/donsol.nes', name: 'donsol.nes', options: fceummOptions() },
      'lunar-limit': { rom: 'roms/dist/homebrew/lunar-limit.nes', name: 'lunar-limit.nes', options: fceummOptions() },
      'opennes-pong': { rom: 'roms/dist/homebrew/opennes-pong.nes', name: 'opennes-pong.nes', options: fceummOptions() },
      'opennes-snake': { rom: 'roms/dist/homebrew/opennes-snake.nes', name: 'opennes-snake.nes', options: fceummOptions() },
      'ralph-4': { rom: 'roms/dist/homebrew/ralph-4.nes', name: 'ralph-4.nes', options: fceummOptions() },
      rhde: { rom: 'roms/dist/homebrew/rhde.nes', name: 'rhde.nes', options: fceummOptions() },
      robotfindskitten: { rom: 'roms/dist/homebrew/robotfindskitten.nes', name: 'robotfindskitten.nes', options: fceummOptions() },
      'sliding-blaster': { rom: 'roms/dist/homebrew/sliding-blaster.nes', name: 'sliding-blaster.nes', options: fceummOptions() },
      'super-tilt-bro': { rom: 'roms/dist/homebrew/super-tilt-bro.nes', name: 'super-tilt-bro.nes', options: fceummOptions() },
      thwaite: { rom: 'roms/dist/homebrew/thwaite.nes', name: 'thwaite.nes', options: fceummOptions() },
      // 3900 frames: with four random players the game sits on a blank screen around 3300-3600
      'dabg-4p': { rom: 'roms/dist/homebrew/dabg.nes', name: 'dabg.nes', options: fceummOptions(), four: true, frames: 3900 },
    },
  },
};

/** An ad-hoc cart from `--rom <path relative to the product root>` (catalogue candidates). */
export function adhocCart(core, romPath, romBytes) {
  const name = romPath.split('/').pop();
  return { rom: romPath, name, options: core.optionsFor ? core.optionsFor(romBytes) : {} };
}
