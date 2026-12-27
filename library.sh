#!/bin/sh
# Rebuilds library/, which lists what Blood's standard library and packages define, from the
# release whose tag is given: ./library.sh v0.0.24
set -eu
cd "$(dirname "$0")"
release=$1
source=$(mktemp -d)
trap 'rm -rf "$source"' EXIT
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$release" https://github.com/anomalyco/blood "$source"
blood run pack.library.main --release -- "$source" "$source/library"
echo "$release" > "$source/library/release.txt"
cp "$source/LICENSE" "$source/library/LICENSE.txt"
rm -rf library
mv "$source/library" library
