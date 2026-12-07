// Types for an Emscripten core module built by core/libretro/build.sh (pkg/<core>/core.mjs).
// Only what host/lrcore.mjs uses. Copied next to each build as <core>.d.mts.
export interface LrModule {
  HEAPU8: Uint8Array;
  HEAP16: Int16Array;
  UTF8ToString(ptr: number): string;
  stringToNewUTF8(s: string): number;
  [fn: `_${string}`]: (...args: number[]) => number;
}
export interface LrModuleOptions {
  wasmBinary?: ArrayBuffer | Uint8Array;
  locateFile?: (path: string, prefix: string) => string;
  instantiateWasm?: (
    imports: WebAssembly.Imports,
    done: (instance: WebAssembly.Instance, module?: WebAssembly.Module) => void,
  ) => object | false;
  print?: (s: string) => void;
  printErr?: (s: string) => void;
}
declare const factory: (opts?: LrModuleOptions) => Promise<LrModule>;
export default factory;
