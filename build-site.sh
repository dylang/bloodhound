#!/bin/sh
# Builds the web site into public/, which is committed because Vercel can't run Blood. Run
# ./build.sh first: the site uses the extension's WebAssembly.
set -eu
cd "$(dirname "$0")"
rm -rf public
mkdir -p public/bloodhound/library
cp -R site/web/ public/
rm public/chrome.js public/mist.js public/exhibits.js
blood build mist --cdylib --target wasm32-unknown-unknown -o public/bloodhound/mist.wasm
cp dist/bloodhound.wasm web/overlay.css assets/fonts/openmono-kinky-400.woff2 assets/fonts/OpenMono-OFL.txt public/bloodhound/
# Only the parts of Blood's library that the code on the page mentions.
for part in groups packages guides release std; do cp "library/$part.txt" public/bloodhound/library/; done
blood run site.main -- public
# The same files as a script, for when the page is opened from disk instead of a server.
(
    cd public/bloodhound
    echo "globalThis.bloodhoundFiles = {"
    for file in *.wasm overlay.css library/*.txt; do
        case $file in *.wasm) type=application/wasm ;; *.css) type=text/css ;; *) type=text/plain ;; esac
        printf '"%s": "data:%s;base64,' "$file" "$type"
        base64 < "$file" | tr -d '\n'
        echo '",'
    done
    echo "};"
) > files.js.new
mv files.js.new public/bloodhound/files.js
