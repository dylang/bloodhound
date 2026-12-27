#!/bin/sh
# Builds the extension for Chrome into dist/ and for Firefox into dist-firefox/. README.md lists what it needs.
set -eu
cd "$(dirname "$0")"
rm -rf dist dist-firefox
mkdir dist
# `blood run` fails in Docker's Intel emulation, so build the program and then run it.
tools=$(mktemp -d)
trap 'rm -r "$tools"' EXIT
blood build pack.main -o "$tools/pack"
"$tools/pack" dist
blood build bloodhound --cdylib --target wasm32-unknown-unknown -o dist/bloodhound.wasm
cp -R library dist/
cp web/* assets/icon.svg assets/icon-32.png assets/icon-128.png assets/fonts/openmono-kinky-400.woff2 assets/fonts/OpenMono-OFL.txt dist/
cp -R dist dist-firefox
"$tools/pack" dist-firefox firefox
