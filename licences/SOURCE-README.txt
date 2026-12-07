Couch Plays: NES emulation source (FCEUmm libretro core in the Couch Plays libretro host)

The NES emulator on Couch Plays (system "nes", since 1.24) is one WebAssembly module, fceumm.wasm,
built from exactly the files in this archive:

  upstream/    libretro-fceumm (https://github.com/libretro/libretro-fceumm) at the commit in the
               directory name, with our change: the `couchplays` branch of
               https://github.com/couchplays/libretro-fceumm, one commit on top of that commit (four
               lines in src/sound.c that put the APU's sweep reload and envelope start flags into save
               states). Licence: GPL-2.0 (upstream/Copying), with the files under other compatible
               licences as their headers say.
  couchplays/  our code linked into the module, offered under the same GPL-2.0:
    cores/fceumm.c         Four Score switch, the extra state block, and the state fields that
                           are kept out of the saved bytes so every peer's states compare equal
    cores/fceumm.env       the pinned commit and build flags
    host/lrhost.c          the libretro frontend shim (video, audio, input, save states, no clock;
                           the ROM is handed over through an in-memory file)
    build.sh, srctar.py, docker/Dockerfile   the build (emsdk 4.0.10 pinned by digest)

To rebuild: the same files are https://github.com/couchplays/libretro-host, with the fork as the
submodule third_party/libretro-fceumm; there run
  git submodule update --init && ./build.sh fceumm
which exports the fork commit and links the module with Emscripten in Docker. Questions: the
contact on the site's About page.
