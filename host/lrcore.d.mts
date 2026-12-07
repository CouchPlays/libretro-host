// Types for host/lrcore.mjs (the JS side of the libretro host). Used by web/src/emu/libretro.ts.
import type { LrModule, LrModuleOptions } from './core.d.mts';

export const RETRO_MEMORY_SAVE_RAM: 0;
export const RETRO_MEMORY_SYSTEM_RAM: 2;
export const RETRO_MEMORY_VIDEO_RAM: 3;
export const RP: Readonly<Record<'B' | 'Y' | 'SELECT' | 'START' | 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'A' | 'X' | 'L' | 'R' | 'L2' | 'R2' | 'L3' | 'R3', number>>;
export function nesToRetroPad(mask: number): number;
export function gbOptions(rom: Uint8Array): Record<string, string>;
export function gbaOptions(): Record<string, string>;
/** 1.24: FCEUmm (NES). */
export function fceummOptions(): Record<string, string>;
export interface GbaHeaderInfo { valid: boolean; fixed: boolean; title: string; code: string }
export function gbaHeader(rom: Uint8Array): GbaHeaderInfo;
export const QUIRK_NAMES: string[];
export function quirkList(q: number): string[];

export interface LibretroCreateOptions {
  wasmBinary?: ArrayBuffer | Uint8Array;
  moduleOptions?: LrModuleOptions;
  options?: Record<string, string>;
  sampleRate?: number;
  print?: (s: string) => void;
  fixups?: boolean;
}

export class LibretroCore {
  static create(factory: (opts?: LrModuleOptions) => Promise<LrModule>, opts?: LibretroCreateOptions): Promise<LibretroCore>;
  readonly name: string;
  readonly version: string;
  fps: number;
  coreRate: number;
  bootFrames: number;
  loaded: boolean;
  /** true: runFrame inputs are raw u16 RetroPad masks (GBA); false: u8 NES-style masks (GB). */
  retroPad: boolean;
  setOption(key: string, val: string | number): void;
  loadRom(bytes: Uint8Array, name?: string): void;
  runFrame(inputs: ArrayLike<number>, render?: boolean, audio?: boolean, retroPad?: boolean): void;
  setSampleRate(hz: number): void;
  free(): void;
  frameSize(): [number, number];
  frameRgba(): Uint8Array;
  frameInto(out: Uint8Array): void;
  audioSamples(): Float32Array;
  rawAudioFrames(): number;
  stateSize(): number;
  saveState(): Uint8Array;
  saveStateInPlace(): number;
  loadState(bytes: Uint8Array): void;
  checksum(): string;
  videoHash(): string;
  frame(): number;
  quirks(): number;
  readRam(addr: number, len: number, id?: number): Uint8Array;
  /** NES (FCEUmm): the Four Score adapter. */
  setFourPlayer(on: boolean): void;
  setRtc(wallMs: number, rebase?: boolean): void;
  rtcNow(): number | null;
  readonly hasRtc: boolean;
  saveRamInfo(): { size: number; written: boolean; hash: string };
  envReport(): { cmd: number; experimental: boolean; ok: boolean }[];
}
