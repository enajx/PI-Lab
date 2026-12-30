#!/bin/sh
# Rebuild prebuilds/linux-x64/pty_termios.node, which the Linux server bundle
# carries (it is packed on macOS). Run after a change to src/termios.c, on a
# Linux x64 machine with gcc, in this folder; then commit both files it writes.
# The headers' Node version does not matter: the addon uses a fixed N-API version.
set -eu
cd "$(dirname "$0")"
[ "$(uname -sm)" = "Linux x86_64" ] || { echo "run this on Linux x86_64" >&2; exit 1; }
headers=$(mktemp -d)
trap 'rm -rf "$headers"' EXIT
curl -fsSL -o "$headers/headers.tar.gz" https://nodejs.org/dist/v24.19.0/node-v24.19.0-headers.tar.gz
tar -xzf "$headers/headers.tar.gz" -C "$headers" --strip-components=1
out=prebuilds/linux-x64/pty_termios.node
mkdir -p prebuilds/linux-x64
gcc -shared -fPIC -O2 -s -Wall -DNODE_GYP_MODULE_NAME=pty_termios \
  -I"$headers/include/node" src/termios.c -o "$out"
sha256sum src/termios.c "$out" >prebuilds/linux-x64/SHA256SUMS
