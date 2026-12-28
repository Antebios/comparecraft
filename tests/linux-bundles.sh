#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../src-tauri/target/release/bundle"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

check_bin() {
  local bin="$1/usr/bin" program
  for program in comparecraft ccomp comparecraft-backend; do
    if [[ ! -f "$bin/$program" || ! -x "$bin/$program" ]]; then
      echo "Missing or non-executable: $bin/$program" >&2
      exit 1
    fi
  done
  "$bin/ccomp" -h >/dev/null
  "$bin/comparecraft-backend" --version
}

mkdir "$tmp/deb"
bsdtar -xOf deb/*.deb 'data.tar.*' | bsdtar -xf - -C "$tmp/deb"
check_bin "$tmp/deb"

# Pre-release versions contain a hyphen and do not produce an RPM.
if [[ ${COMPARECRAFT_VERSION:-} != *-* ]]; then
  mkdir "$tmp/rpm"
  bsdtar -xf rpm/*.rpm -C "$tmp/rpm"
  check_bin "$tmp/rpm"
fi

bundle=$PWD
(cd "$tmp" && "$bundle"/appimage/*.AppImage --appimage-extract 'usr/bin/*' >/dev/null)
check_bin "$tmp/squashfs-root"
