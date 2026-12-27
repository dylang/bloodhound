# Chrome Web Store

After the setup below, this tests, builds, uploads and submits a new version:

```sh
bun store.ts publish
```

If the store already has the version in `pack/pack.blood`, the script raises the last number first. For a bigger change, edit `version` there yourself. `bun store.ts status` shows how the review is going.

Google reviews every version, including private ones. It says most reviews take a few days, and some take a few weeks. To replace a version that's still being reviewed, add `--replace`. You can do that up to six times a day.

## GitHub releases

```sh
bun store.ts release
```

This tests and builds the extension, tags the commit with the version and puts `bloodhound.zip` in a GitHub release. Commit and push first. It needs the `gh` command, signed in to github.com.

The web site's **Add to Chrome** buttons explain how to install the latest release. Once the extension is in the store, link them to its listing instead: change `RELEASE` in `site/page.blood`, and remove `data-install` and the `install` dialog from `site/index.html`.

## The first upload

Google's API can't create an extension, so do this once by hand.

1. Sign up in the [developer dashboard](https://chrome.google.com/webstore/devconsole). There's a one-time fee, the account needs 2-step verification, and its email address can't be changed later.
2. Run `bun store.ts pack`.
3. Choose **Add new item** and upload the zip.
4. Fill in **Store listing** and **Privacy** from the sections below.
5. Under **Distribution**, choose who can install it:
   - **Private**: only the Google accounts you list as trusted testers in your account settings, and Google Groups you own.
   - **Unlisted**: anyone with the link.
   - **Public**: everyone, and it shows up in search.
6. Choose **Submit for review**.

If you change the visibility later, submit once in the dashboard before using the script again.

## The script's access

1. In [Google Cloud](https://console.cloud.google.com), create a project and turn on the **Chrome Web Store API**.
2. Create a [service account](https://console.cloud.google.com/iam-admin/serviceaccounts). It needs no roles. Add a JSON key to it and keep that file outside this folder.
3. In the developer dashboard, add the service account's email address under **Account**.
4. Create `.env` here, which git ignores:

```sh
CHROME_PUBLISHER_ID=       # Publisher > Settings in the dashboard
CHROME_EXTENSION_ID=       # 32 letters, on the extension's Package tab
CHROME_SERVICE_ACCOUNT_KEY=~/.config/bloodhound/chrome-key.json
```

Anyone with the key can publish as you, so never commit it.

## Store listing

- **Category**: Developer Tools
- **Language**: English
- **Homepage URL**: https://bloodhound-investigator.vercel.app
- **Screenshots**: the five numbered PNG files in this folder
- **Small promo tile**: `promo-small-440x280.png`
- **Marquee promo tile**: `promo-marquee-1400x560.png`

**Description**

> Bloodhound sniffs out Blood code on GitHub, and explains it.
>
> GitHub doesn't highlight Blood yet. Bloodhound does, in files, blame pages, code search results, and code blocks in READMEs, issues and comments.
>
> Shine a blacklight: move the pointer over code, and words with an explanation light up as fingerprints.
>
> Follow the trail: point at a keyword, function, type or library to see what it does. Names from the repository link to the line that defines them, and Blood's own names link to its docs.
>
> Pick a look: click the blood drop in the corner to switch between Blood's colors and GitHub's.
>
> It runs on github.com and ghe.com. You can add your own GitHub Enterprise domains in the options.
>
> It collects nothing. The highlighting happens in your browser.
>
> Not affiliated with GitHub or the makers of Blood.

## Privacy

**Single purpose**

> Highlights Blood programming language code on GitHub and explains its keywords and names.

**storage**

> Remembers the chosen color theme and the GitHub Enterprise domains the user has added.

**scripting**

> Runs the same highlighter on GitHub Enterprise domains the user adds in the options. It's used only to register the content scripts in the package.

**Host permissions**

> github.com and ghe.com are where the code to highlight is. The extension reads the code on the page, and other Blood files in the same repository to find where names are defined. Access to other sites is optional. It's requested one domain at a time, only when the user types a GitHub Enterprise domain in the options and chooses to add it.

**Remote code**: No. The WebAssembly is in the package.

**Data usage**: the extension reads website content to highlight it, but doesn't collect it or send it to the developer. Read the form's wording and decide which boxes apply. Then certify the three statements.

**Privacy policy URL**: https://bloodhound-investigator.vercel.app/privacy.html
