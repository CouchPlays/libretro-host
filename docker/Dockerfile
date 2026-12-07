# Builder for libretro cores as standalone wasm modules (core/libretro/build.sh). Local only; no CI.
# emsdk 4.0.10 (Ubuntu 22.04) + rgbds (SameBoy builds its free boot ROMs from source).
FROM emscripten/emsdk:4.0.10@sha256:90b757eb11fa9a0e3ce4d2d9f76d932a56018e4accc37b5a28b2783751e60eb7
RUN apt-get update && apt-get install -y --no-install-recommends bison libpng-dev pkg-config xxd bsdextrautils \
 && rm -rf /var/lib/apt/lists/*
ARG RGBDS_VERSION=0.9.4
RUN curl -fsSL https://github.com/gbdev/rgbds/archive/refs/tags/v${RGBDS_VERSION}.tar.gz | tar xz -C /tmp \
 && make -C /tmp/rgbds-${RGBDS_VERSION} -j"$(nproc)" Q= \
 && make -C /tmp/rgbds-${RGBDS_VERSION} install PREFIX=/usr/local \
 && rm -rf /tmp/rgbds-${RGBDS_VERSION} && rgbasm --version
