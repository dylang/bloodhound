<img src="assets/icon.svg" width="64" height="64" alt="">

# bloodhound

A Chrome extension that highlights [Blood](https://github.com/anomalyco/blood) code on GitHub and explains its keywords, functions, types and libraries. It covers `.blood` files, their blame pages, code search results, and `blood` code blocks in READMEs, issues and comments. It runs on github.com and ghe.com, and you can add other GitHub Enterprise domains.

## Use

- Click the blood drop in the bottom right corner to switch between the look of code on [blood-lang.org](https://blood-lang.org), which is the default, and GitHub's colors, with tooltips like GitHub's own. The extension remembers your choice for each domain. The drop only appears on pages with highlighted Blood code.
- Move the pointer over code to shine a blacklight on it. Words that have an explanation show up as glowing fingerprints.
- Point at one of those words to see what it does, with a link to the Blood docs. Functions, types and services show their signature, their doc comment if they have one, and a link to the line that defines them. Names from Blood's own library also link to code that uses them and to their package's guide, where there is one. The word you're pointing at stays lit while its tooltip is open. Press Escape to dismiss it.
- Click the extension's toolbar button to open its options. There you can turn the Blood theme on or off for every site, and add domains for the extension to run on. Chrome asks for permission for each domain you add.

Names are looked up in the file you're reading, the rest of its repository, Blood's standard library and Blood's own packages. In search results, only the file each result comes from and Blood's own names are looked up. In code blocks, repository names aren't looked up. Methods called on a value (`x.len()`), enum variants written as `.Name`, struct fields and names with several possible definitions aren't explained.

If your system is set to reduce motion, tooltips open and close without the animation and the light doesn't flicker or drift.

## Install

Google is reviewing the extension for the Chrome Web Store. Until it's there, install it yourself in Chrome 128 or later:

1. Download [bloodhound.zip](https://github.com/dylang/bloodhound/releases/latest/download/bloodhound.zip) and unzip it. Keep the folder, because Chrome runs the extension from it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and pick the folder.

This copy doesn't update itself. To update it, replace the files in the folder with a newer release and press the extension's reload button.

## Build

You need Chrome 128 or later, Blood 0.0.24 and `wasm-ld` (`brew install lld`).

```sh
./build.sh
```

In Chrome, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the `dist` folder. After a rebuild, press the extension's reload button and refresh the GitHub page.

## How it works

- `bloodhound/` is built to WebAssembly. It holds the page rules, colors and tooltip text, draws the light and the liquid, and uses Blood's own `syntax` package to read the code.
- `pack/` is a Blood program that writes the extension's manifest and stylesheet.
- `web/bridge.js` passes page text to the highlighter and shows the result with the [CSS Custom Highlight API](https://developer.mozilla.org/en-US/docs/Web/API/CSS_Custom_Highlight_API), so the code's HTML isn't changed.
- `web/options.html` is the options page. `web/worker.js` runs the extension on the domains you add there.
- `web/overlay.js` handles the drop, moves the light and decides when tooltips open and close.
- `web/names.js` finds where names are defined. It starts when the pointer first reaches the code, so it doesn't delay the page. It then reads up to 150 of the repository's other `.blood` files, nearest folder first, from raw.githubusercontent.com or the site's own raw file pages.
- `site/` is the web site. `site/page.blood` fills in the template `site/index.html` with code read from this repository. The demos run the extension's own scripts and WebAssembly.
- `mist/` is the blood mist behind the web site, a small fluid simulation in Blood. It has its own WebAssembly file, so the extension doesn't carry it.
- `library/` lists the names in Blood's standard library and packages, and where to see each one used, so those need no requests. `./library.sh v0.0.24` rebuilds it for a Blood release.
- `assets/fonts/` holds OpenMono Kinky, the font blood-lang.org uses for code, under the [Open Font License](assets/fonts/OpenMono-OFL.txt).

## Release

```sh
bun store.ts publish   # Chrome Web Store
bun store.ts release   # GitHub
```

Both test and build the extension first. The first uploads it and submits it for review. The second tags the commit and puts the zip in a GitHub release. [store/README.md](store/README.md) covers the setup, the first upload and the listing.

## Web site

```sh
./build.sh
./build-site.sh
```

This writes the site to `public/`. To see it, open `public/index.html`. Commit that folder: Vercel can't run Blood, so `vercel.json` tells it to serve `public/` as it is. It's online at https://bloodhound-investigator.vercel.app. To update it, run `npx vercel deploy --prod`.

The Chrome Web Store link and the share image's address are the constants `STORE` and `SHARE` in `site/page.blood`. If you edit `site/investigate/`, update the line numbers and search results in `site/index.html`.

## Change it

To build in another GitHub Enterprise domain, so nobody has to add it in the options, add it to `GITHUB` in `bloodhound/site.blood` (and raise the size of `hosts`), then rebuild.

To add or change a tooltip, edit `TIPS` in `bloodhound/tips.blood` (and its size, if you add one).

Run the tests with `blood test`.

Created in [T3 Code](https://t3.codes).
