// Gate adapters: give runGate() fresh cores of one kind. Environment-neutral (Node + browsers):
// the caller passes module URLs and the wasm bytes.
import { LibretroCore } from '../host/lrcore.mjs';

/** A libretro core built by ../build.sh. Each make() instantiates the module again: libretro
 * cores keep their machine in C statics, so one module instance = one console. */
export async function libretroAdapter({ moduleUrl, wasmBytes, options = {}, fixups = true, pad16 = false }) {
  const factory = (await import(moduleUrl)).default;
  return {
    kind: 'libretro',
    make: async () => {
      const c = await LibretroCore.create(factory, { wasmBinary: wasmBytes, options, fixups });
      c.retroPad = pad16; // GBA: the gate's script is already u16 RetroPad masks
      return c;
    },
  };
}
