# libretro-host

The small libretro frontend that Couch Plays links into each emulator core's WebAssembly module, the
per-core fixups that make the cores' save states exact enough for rollback netplay, and the build that
produces those modules. Couch Plays runs NES games on FCEUmm and Game Boy, Game Boy Color and Game Boy
Advance games on mGBA, one module per core. **MIT** (`LICENSE`); see Licences for the modules.

## What's here

- `host/lrhost.c`: the frontend side of libretro, reduced to what rollback needs: fixed inputs per frame,
  video converted to RGBA into one buffer, audio collected per frame, serialize/unserialize with a frame
  counter prefix, a 64-bit state hash computed in the module, core options from a table, and a log of every
  environment call the core makes. No clock: nothing in a module reads the wall time.
- `host/lrcore.mjs`: the JavaScript side (loads a module, drives it frame by frame).
- `cores/<core>.c`: fixups per core, linked beside the core without touching its sources: state fields that
  differ between equal machines (output buffers, filter history) zeroed in saved states, state the core
  leaves out kept in an extra block, the NES Four Score switch, the cartridge clock. Each item is explained
  in the file. `cores/<core>.env`: the pinned upstream commit and the build flags.
- `third_party/`: the cores, as submodules: our forks of [mGBA](https://github.com/couchplays/mgba) and
  [FCEUmm](https://github.com/couchplays/libretro-fceumm). Branch `couchplays` of each is the exact upstream
  commit we build plus one commit with our change (an accessor in mGBA's libretro.c; two APU flags into
  FCEUmm's save states).
- `build.sh`, `srctar.py`, `docker/Dockerfile`: the build, in Docker with Emscripten 4.0.10 (the emsdk image
  pinned by digest).
- `gate/`: the determinism gate (two machines with skewed clocks, save/load into a fresh machine, rewind, a
  rollback model under simulated lag, state hash checks) and `roms/`: its test carts.
- `licences/`: the licences of the code inside the modules, and the text that goes with the FCEUmm source
  archive.

## Build

```sh
git submodule update --init
./build.sh fceumm      # NES       -> pkg/fceumm/
./build.sh mgba        # GB / GBC  -> pkg/mgba/
./build.sh mgba-gba    # GBA       -> pkg/mgba-gba/
./build.sh --check mgba   # rebuild into a temp dir and compare with pkg/mgba byte for byte
```

Each build writes `<core>.mjs` + `<core>.wasm` (an ES module and its wasm), `<core>.json` (core id,
upstream commit, licence, wasm sha256), `<core>.d.mts`, and `modified-src/` (the changed upstream file, as
the MPL and GPL ask). It exports the commit of `third_party/<fork>` that this repository pins (no `.git`
inside the build container, so nothing in the module depends on branch or tag names), and refuses to build
unless the fork is the upstream commit in `cores/<core>.env` plus exactly the files that env lists in
`MODIFIED_FILES`. The builder image is built from `docker/Dockerfile` on first use (default tag
`mm-backend-lrbuild:dev`; set `LRBUILD_IMAGE` to use another).

The core id (`<core>-<upstream commit>+lr<n>`) names the upstream commit and our host/fixup version; peers
in a room compare it, so it changes whenever the module's behaviour can.

## Modules Couch Plays serves

| Module | System | Core id | Licence | Upstream + our commit | wasm sha256 |
| --- | --- | --- | --- | --- | --- |
| `fceumm` | NES | `fceumm-fb919fb6+lr2` | GPL-2.0-only | `fb919fb6fa88` + [`b73edd039c1d`](https://github.com/couchplays/libretro-fceumm/commit/b73edd039c1dc56a776c535da804005c52570088) | `6cef0ad514d50dc8c985f7a92d9937119a65be9db9cc94da9c6378a92fa456d5` |
| `mgba` | Game Boy / Game Boy Color | `mgba-3dedfcd5+lr7` | MPL-2.0 | `3dedfcd513f4` + [`75b059238c4e`](https://github.com/couchplays/mgba/commit/75b059238c4e485ef0594ec5b495144d258bcdb6) | `ac416fe4564b77c7f4359dceadd2924c860edaa2a53a1b33c2212f58088f5912` |
| `mgba-gba` | Game Boy Advance | `mgba-3dedfcd5+lr6` | MPL-2.0 | `3dedfcd513f4` + [`75b059238c4e`](https://github.com/couchplays/mgba/commit/75b059238c4e485ef0594ec5b495144d258bcdb6) | `d8ffb0f45be14f9dfd88c8ac4eed44cae73b76db891f2307ad124bfcf2ed5d92` |

Built from this repository with the builder image above, these come out byte for byte (Couch Plays checks
that before every release that touches a core).

## Licences

- **Our files** (`host/`, `cores/`, `build.sh`, `srctar.py`, `docker/`, `gate/`, the test cart sources and
  scripts in `roms/`): MIT, `LICENSE`.
- **The modules are combined works.** `fceumm.wasm` contains FCEUmm (GPL-2.0), so the module as a whole is
  GPL-2.0, and our files in it are conveyed under the GPL-2.0 too; its complete source is the fork commit plus
  this repository (Couch Plays also serves it as one archive, `fceumm-src.tar.gz`, next to the module).
  `mgba.wasm` and `mgba-gba.wasm` contain mGBA (MPL-2.0; with inih, BSD-3-Clause) and our files as a larger
  work. `libretro.h` (MIT) comes from each core's own tree. Texts: `licences/`.
- **Test carts** (`roms/`): ours are CC0 (`roms/LICENSES.md`); `dmg-acid2.gb` is Matt Currie's, MIT
  (`roms/dmg-acid2-LICENSE.txt`). No commercial ROMs, here or anywhere in Couch Plays.

## Using it outside Couch Plays

`build.sh` and the modules stand alone. `gate/` and the test cart build scripts in `roms/` are written for
the Couch Plays product checkout, where this directory is `core/libretro`: the gate's paths are relative to
the product root (its cart list also names the product's own carts), and the GBA test carts build in the
product's GBA toolchain image.
