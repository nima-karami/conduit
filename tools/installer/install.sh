#!/bin/sh
set -eu
umask 077
system=$(uname -s)
arch=$(uname -m)
case "$system-$arch" in
 Linux-x86_64) platform=linux-x64 ;;
 Darwin-arm64) platform=darwin-arm64 ;;
 *) echo "Conduit doesn't run on $system $arch yet" >&2; exit 1 ;;
esac
version=${1:?version required}
digest=${2:?SHA-256 required}
origin=${3:?Cloud origin required}
shift 3
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--use-lite" ]; }; then echo 'Expected --use-lite' >&2; exit 1; fi
printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$' || exit 1
base=${CONDUIT_LITE_DOWNLOAD:-https://github.com/nima-karami/conduit/releases/download/v$version}
work=$(mktemp -d "${TMPDIR:-/tmp}/conduit.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
curl -fsSL "$base/conduit-lite-$version-$platform.tar.gz" > "$work/bundle"
if command -v sha256sum >/dev/null; then sum=$(sha256sum "$work/bundle")
else sum=$(shasum -a 256 "$work/bundle"); fi
if [ "${sum%% *}" != "$digest" ]; then echo 'SHA-256 mismatch' >&2; exit 1; fi
tar -xzf "$work/bundle" -C "$work"
"$work/runtime/node" "$work/install.js" "${CONDUIT_LITE_PREFIX:-$HOME/.local}" "$origin" "$version" "$digest" "$@"
