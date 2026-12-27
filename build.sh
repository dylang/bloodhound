#!/bin/sh
# Builds the Chrome extension into dist/. Needs Blood and wasm-ld (`brew install lld`).
set -eu
cd "$(dirname "$0")"
rm -rf dist
mkdir dist
blood run pack.main -- dist
blood build bloodhound --cdylib --target wasm32-unknown-unknown -o dist/bloodhound.wasm
cp -R library dist/
cp web/* assets/icon.svg assets/icon-32.png assets/icon-128.png assets/fonts/openmono-kinky-400.woff2 assets/fonts/OpenMono-OFL.txt dist/
