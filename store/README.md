# Chrome Web Store

The listing is [Bloodhound](https://chromewebstore.google.com/detail/bloodhound/jiomjgnnfgoinnmnodmpblgpajcnceha).

After the setup below, this tests, builds, uploads and submits a new version:

```sh
bun store.ts publish
```

If the store already has the version in `pack/pack.blood`, the script raises the last number first. For a bigger change, edit `VERSION` there yourself. `bun store.ts status` shows how the review is going.

Google reviews every version, including private ones. It says most reviews take a few days, and some take a few weeks. To replace a version that's still being reviewed, add `--replace`. You can do that up to six times a day.

## GitHub releases

```sh
bun store.ts release
```

This tests and builds the extension, tags the commit with the version and puts `bloodhound-chrome-VERSION.zip` and `bloodhound-firefox-VERSION.zip` in a GitHub release. Commit and push first. It needs Docker, and the `gh` command signed in to github.com.

The web site's **Add to Chrome** and **Add to Firefox** buttons open the store listings, so they don't change with a release.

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
CHROME_EXTENSION_ID=jiomjgnnfgoinnmnodmpblgpajcnceha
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

> Bloodhound sniffs out Blood code on GitHub, GitHub Enterprise and Tangled, and explains it.
>
> Bloodhound adds syntax highlighting to Blood code, and tooltips that say what it means.
>
> Shine a blacklight: move the pointer over code, and words with an explanation light up as fingerprints.
>
> Follow the trail: point at a keyword, function, type or library to see what it does. Names from the repository link to the line that defines them, and Blood's own names link to its docs.
>
> Pick a look: click the blood drop in the corner to switch between Blood's colors and the site's own.
>
> Where it works:
> - GitHub, on github.com and ghe.com: files, blame pages, code search results, and code blocks in READMEs, issues and comments.
> - GitHub Enterprise on your company's own domain: the same, once you add the domain in the options.
> - Tangled: files, and code blocks in READMEs, once you add tangled.org in the options.
>
> Bloodhound collects no data. Everything runs in the browser.
>
> Created using Blood.

Tangled refuses Chrome for now, with a 403. Until that changes, end its line in the Chrome listing with "Tangled currently blocks Chrome, so this needs Firefox."

The short summary comes from `description` in `pack/pack.blood`.

## Privacy

**Single purpose**

> Highlights Blood programming language code on GitHub, GitHub Enterprise and Tangled, and explains its keywords and names.

**storage**

> Remembers the chosen color theme and the domains the user has added.

**scripting**

> Runs the same highlighter on tangled.org or GitHub Enterprise domains, if the user adds them in the options. It's used only to register the content scripts in the package.

**Host permissions**

> github.com and ghe.com are where the code to highlight is. The extension reads the code on the page, and other Blood files in the same repository to find where names are defined. Access to other sites is optional. It's requested one domain at a time, only when the user chooses to add tangled.org or a GitHub Enterprise domain in the options.

**Remote code**: No. The WebAssembly is in the package.

**Data usage**: the extension reads website content to highlight it, but doesn't collect it or send it to the developer. Read the form's wording and decide which boxes apply. Then certify the three statements.

**Privacy policy URL**: https://bloodhound-investigator.vercel.app/privacy.html

# Firefox Add-ons

The listing is [Bloodhound](https://addons.mozilla.org/firefox/addon/bloodhound/).

After the setup below, this tests, builds, uploads and submits a new version, with its source, the notes to the reviewer and the listing's description:

```sh
bun store.ts publish-firefox
```

Commit first. It needs Docker, and doesn't wait for Mozilla's review. To see what it would send without sending it, run `bun store.ts firefox`, which only makes the two zips:

- `bloodhound-firefox-VERSION.zip` is the add-on.
- `bloodhound-firefox-source-VERSION.zip` is the source. Mozilla asks for it because part of the add-on is compiled, and its reviewers build it again to check that they get the same files. The script builds the add-on from this zip, on the system they use.

Mozilla won't take the same version twice, so raise `VERSION` in `pack/pack.blood` for each upload.

## The first upload

1. Sign in to the [Developer Hub](https://addons.mozilla.org/developers/addon/submit/distribution) and choose **On this site**.
2. Upload the add-on zip, and select only **Firefox**, not Android.
3. When it asks whether you use tools that generate or combine code, answer **Yes** and upload the source zip.
4. Fill in the listing from the section below, and submit.

For later versions, use the script, or open the add-on in the Developer Hub and choose **Upload New Version**. The script also updates the summary and description, from `pack/pack.blood` and this file. Edit the rest of the listing there.

## The script's access to Firefox Add-ons

Create a key on [Mozilla's key page](https://addons.mozilla.org/developers/addon/api/key/) and add it to `.env`:

```sh
WEB_EXT_API_KEY=       # JWT issuer
WEB_EXT_API_SECRET=    # JWT secret
```

As with Chrome's key, anyone who has these can publish as you.

The add-on's ID, `bloodhound@dylang`, is in `pack/pack.blood`. It can't change after the first upload.

## Firefox listing

- **Name**: Bloodhound
- **Summary**: Highlights and explains Blood code on GitHub, GitHub Enterprise and Tangled.
- **Description**: the same as the Chrome listing's
- **Category**: Web Development
- **License**: MIT License
- **Homepage**: https://bloodhound-investigator.vercel.app
- **Support site**: https://github.com/dylang/bloodhound/issues
- **Privacy policy**: https://bloodhound-investigator.vercel.app/privacy.html
- **Screenshots**: the five numbered PNG files in this folder

**Notes to reviewer**

> No account is needed. To try it, open https://github.com/anomalyco/blood/blob/dev/apps/bfd/size.blood and move the pointer over the code.
>
> bloodhound.wasm, manifest.json and colors.css are generated. The source zip has everything needed to build them. README.md has the steps under "Build". On Ubuntu 24.04, or with the Docker command there, the result is identical to the uploaded files, on both ARM and Intel. The .js, .html and overlay.css files are hand-written and copied as they are.
>
> Bloodhound collects nothing. To find where a name is defined, it requests other files of the repository being viewed, from github.com or raw.githubusercontent.com. Access to other sites is optional, for people who add tangled.org or a GitHub Enterprise domain in the options. On tangled.org, it requests the files from there and from api.tangled.org.
