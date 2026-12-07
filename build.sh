#!/usr/bin/env bash
# Build one libretro core into a standalone ES-module wasm for the web app (and the gate).
#   core/libretro/build.sh mgba            -> core/libretro/pkg/mgba/{mgba.mjs,mgba.wasm,mgba.json,mgba.d.mts}
#   core/libretro/build.sh --check mgba    rebuild into a temp dir and compare byte for byte with pkg/mgba
# The same file is build.sh at the root of the public libretro-host repository (there: ./build.sh mgba -> pkg/mgba).
# pkg/<core> is committed in the product, so the web image needs no emsdk. Any change to the host (host/*), the
# fixups (cores/<core>.c), the pinned commits (cores/<core>.env, the fork's gitlink) or the builder image must be
# rebuilt here, committed, and gated (gate/all.sh); bump host/VERSION (or the env's LR_VERSION) when the host or
# the fixups change, because the core id (<core>-<commit8>+lr<n>) is what peers compare.
# Source: the core's fork, a submodule at third_party/<FORK> (FORK in cores/<core>.env; looked up next to this
# script, then two levels up at the product root). The commit built is the one the superproject pins (its
# gitlink), and it must be the upstream COMMIT plus changes to exactly the files in MODIFIED_FILES: their changed
# source is copied to pkg/<core>/modified-src/ and served (MPL-2.0 3.2(a); GPL-2.0 3). The tree is exported with
# git archive into .cache/src/<core> (gitignored), fresh for every build, so a build never reuses stale objects
# and never touches a developer's submodule. The container sees no .git (and GIT_DIR=/nonexistent): mGBA's
# version.cmake would otherwise stamp a branch or tag name into the module. COMMIT stays the upstream commit: it
# names the core id, the json and the About links.
# Builder image: mm-backend-lrbuild:dev, built from docker/Dockerfile (emsdk 4.0.10 pinned by digest).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd -P)
check=0
if [ "${1:-}" = --check ]; then check=1; shift; fi
name=${1:?core name}
# shellcheck disable=SC1090
source "$here/cores/$name.env"
fork_name=${FORK:?cores/$name.env sets no FORK}
sub=
for d in "$here/third_party/$fork_name" "$here/../../third_party/$fork_name"; do
  if [ -e "$d/.git" ]; then sub=$(cd "$d" && pwd -P); break; fi
done
[ -n "$sub" ] || { echo "third_party/$fork_name is not checked out: git submodule update --init third_party/$fork_name" >&2; exit 1; }
top=$(git -C "$sub/.." rev-parse --show-toplevel)
fork=$(git -C "$top" ls-files -s -- "${sub#"$top"/}" | awk '$1 == "160000" { print $2 }')
[ -n "$fork" ] || { echo "no gitlink for ${sub#"$top"/} in $top" >&2; exit 1; }
for c in "$fork" "$COMMIT"; do
  git -C "$sub" cat-file -e "$c^{commit}" 2>/dev/null || git -C "$sub" fetch -q origin "$c"
done
git -C "$sub" merge-base --is-ancestor "$COMMIT" "$fork" \
  || { echo "$fork_name: $fork is not based on the upstream commit $COMMIT (cores/$name.env)" >&2; exit 1; }
changed=$(git -C "$sub" diff --name-only "$COMMIT" "$fork" | sort | paste -sd' ')
want=$(printf '%s\n' ${MODIFIED_FILES:-} | sed '/^$/d' | sort | paste -sd' ')
[ "$changed" = "$want" ] \
  || { echo "$fork_name: $fork changes [$changed]; cores/$name.env MODIFIED_FILES says [$want]" >&2; exit 1; }
echo "$name: $fork_name ${fork:0:12} = ${COMMIT:0:12} + [$changed]"
src="$here/.cache/src/$name"
pkg="$here/pkg/$name"
committed_wasm=$(sha256sum "$pkg/$name.wasm" 2>/dev/null | cut -d' ' -f1 || true)
rm -rf "$src"
mkdir -p "$src" "$here/.cache/emcache"
git -C "$sub" archive --format=tar "$fork" | tar -x -C "$src"
if [ $check = 1 ]; then out=$(mktemp -d "$here/.cache/check-$name-XXXX"); else out=$pkg; fi
mkdir -p "$out"
img=${LRBUILD_IMAGE:-mm-backend-lrbuild:dev}
if ! docker image inspect "$img" >/dev/null 2>&1; then
  docker build -t "$img" "$here/docker"
fi

EXPORTS='["_malloc","_free","_lr_init","_lr_fixups_enable","_lr_core_name","_lr_core_version","_lr_set_option","_lr_load","_lr_fps","_lr_sample_rate","_lr_base_w","_lr_base_h","_lr_set_pad","_lr_run","_lr_frame","_lr_video_ptr","_lr_video_w","_lr_video_h","_lr_audio_ptr","_lr_audio_frames","_lr_quirks","_lr_env_count","_lr_env_at","_lr_state_size","_lr_save","_lr_load_state","_lr_hash","_lr_checksum","_lr_video_hash","_lr_mem_ptr","_lr_mem_size","_lr_reset","_lr_boot_frames"]'

# EXTRA_EXPORTS (cores/<core>.env): the core's own exported functions (FCEUmm: the Four Score switch).
if [ -n "${EXTRA_EXPORTS:-}" ]; then EXPORTS="${EXPORTS%]},${EXTRA_EXPORTS}]"; fi

docker run --rm --name "mm-backend-lrbuild-$name-$$" -u "$(id -u):$(id -g)" \
  -e HOME=/tmp -e EM_CACHE=/tmp/emcache -e SOURCE_DATE_EPOCH=0 -e GIT_DIR=/nonexistent \
  ${LR_JOBS:+-e EMCC_CORES=$LR_JOBS} \
  -v "$src":/src -v "$here":/host:ro -v "$out":/out \
  -v "$here/.cache/emcache":/tmp/emcache \
  "$img" bash -euc "
    cd /src
    ${PRE_BUILD:-true}
    emmake make -C $MAKE_DIR $MAKE_ARGS -j${LR_JOBS:-\$(nproc)} ${MAKE_TARGET:-}
    obj=\$(find /src -name '$OBJECT' -print -quit)
    [ -n \"\$obj\" ] || { echo 'no $OBJECT built' >&2; exit 1; }
    emcc -O3 -c ${CORE_CFLAGS:-} -I\$(dirname /src/$LIBRETRO_H) /host/cores/$name.c -o /tmp/fix.o; fix=/tmp/fix.o
    echo \"linking \$obj\"
    case \"\$obj\" in *.a) ;; *) cp \"\$obj\" /tmp/core.a; obj=/tmp/core.a ;; esac
    emcc -O3 -flto=thin -I\$(dirname /src/$LIBRETRO_H) /host/host/lrhost.c \$fix \"\$obj\" ${EXTRA_LINK:-} \
      -o /out/$name.mjs \
      -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,node -sALLOW_MEMORY_GROWTH=1 \
      -sINITIAL_MEMORY=33554432 -sSTACK_SIZE=1048576 -sFILESYSTEM=0 \
      -sEXPORTED_FUNCTIONS='$EXPORTS' \
      -sEXPORTED_RUNTIME_METHODS='[\"HEAPU8\",\"HEAP16\",\"UTF8ToString\",\"stringToNewUTF8\"]'
    emcc --version | head -1 > /out/.emcc-version
    for f in ${MODIFIED_FILES:-}; do mkdir -p /out/modified-src/\$(dirname \$f); cp /src/\$f /out/modified-src/\$f; done
  "

# Metadata the web loader and the server read (core id = what peers compare).
host_version=$(tr -d ' \n' < "$here/host/VERSION")
# CORE_ID_NAME / LR_VERSION (cores/<core>.env): a module whose id isn't <name>-<commit8>+lr<host/VERSION>.
# mgba-gba (GBA, its own module) is mgba-<commit8>+lr<LR_VERSION>: same host as the GB module, plus its own fixups,
# and an id that can never equal the GB module's.
core_id="${CORE_ID_NAME:-$name}-${COMMIT:0:8}+lr${LR_VERSION:-$host_version}"
extra_json=
if [ -n "${LR_VERSION:-}" ]; then extra_json="$extra_json
  \"lr_version\": \"$LR_VERSION\","; fi
if [ -n "${SYSTEM:-}" ]; then extra_json="$extra_json
  \"system\": \"$SYSTEM\","; fi
cat > "$out/$name.json" <<EOF
{
  "core": "$name",
  "core_id": "$core_id",
  "repo": "$REPO",
  "commit": "$COMMIT",
  "licence": "$LICENSE_SPDX",
  "host_version": "$host_version",$extra_json
  "emcc": "$(cat "$out/.emcc-version")",
  "wasm_sha256": "$(sha256sum "$out/$name.wasm" | cut -d' ' -f1)"
}
EOF
rm -f "$out/.emcc-version"
cp "$here/host/core.d.mts" "$out/$name.d.mts"

# SOURCE_TARBALL (cores/<core>.env, FCEUmm): the complete corresponding source of the module (GPL-2.0 §3), served
# next to the wasm: the fork's tree (upstream at COMMIT plus our change) and everything of ours that is linked into
# the module or builds it. Deterministic (sorted, fixed owner and mtime, gzip without a name or time).
# Regenerated only when the module changes: while the new wasm is byte-identical to the committed one, the committed
# archive stays, because it is still that module's exact source (its own recipe rebuilds it), and comment-only edits
# to the files in it don't churn the served source offer. LR_SRC_TARBALL=regen forces a new one. (The served
# licences/SOURCE-README.txt goes with the archive: a new archive needs it rewritten for the fork layout.)
tarball=
if [ -n "${SOURCE_TARBALL:-}" ]; then
  new_wasm=$(sha256sum "$out/$name.wasm" | cut -d' ' -f1)
  if [ "${LR_SRC_TARBALL:-}" != regen ] && [ -f "$pkg/$name-src.tar.gz" ] && [ "$new_wasm" = "$committed_wasm" ]; then
    tarball=kept
    echo "$name-src.tar.gz: kept (module unchanged)"
  else
    tarball=new
    # The served licences/SOURCE-README.txt describes the served archive: it must describe the fork layout first.
    if grep -q "cores/$name.patch" "$here/licences/SOURCE-README.txt"; then
      echo "licences/SOURCE-README.txt still describes the archive with cores/$name.patch: update it for the fork" >&2
      exit 1
    fi
    up_tar=$(mktemp)
    git -C "$sub" archive --format=tar "$fork" > "$up_tar"
    python3 -I "$here/srctar.py" "$up_tar" "$out/$name-src.tar.gz" "$name-${COMMIT:0:8}" "$here" \
      "cores/$name.env" "cores/$name.c" host/lrhost.c host/VERSION build.sh srctar.py \
      docker/Dockerfile licences/SOURCE-README.txt
    rm -f "$up_tar"
  fi
fi

if [ $check = 1 ]; then
  rc=0
  for f in $name.mjs $name.wasm $name.json $name.d.mts ${tarball:+$([ "$tarball" = new ] && echo "$name-src.tar.gz")} ${MODIFIED_FILES:+$(for m in $MODIFIED_FILES; do echo modified-src/$m; done)}; do
    if cmp -s "$out/$f" "$pkg/$f"; then echo "$f: identical"; else echo "$f: DIFFERS from pkg/$name/$f"; rc=1; fi
  done
  rm -rf "$out"
  exit $rc
fi
echo "core id: $core_id"
ls -l "$out"
