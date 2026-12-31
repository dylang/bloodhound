// Puts the extension in the Chrome Web Store, Firefox Add-ons and GitHub releases. `bun store.ts` lists the commands, and
// store/README.md has the setup, which includes a first upload by hand.
import { $ } from "bun";
import { createSign } from "node:crypto";
import { homedir } from "node:os";

const API = "https://chromewebstore.googleapis.com";
const SCOPE = "https://www.googleapis.com/auth/chromewebstore";
const REPO = "github.com/dylang/bloodhound";
const MANIFEST_SOURCE = "pack/pack.blood";
const VERSION = /(\npub const VERSION: str = ")(\d+(?:\.\d+)*)(")/;

type Revision = { state: string; distributionChannels?: { crxVersion: string; deployPercentage?: number }[] };
type Status = {
  publishedItemRevisionStatus?: Revision;
  submittedItemRevisionStatus?: Revision;
  lastAsyncUploadState?: string;
  takenDown?: boolean;
  warned?: boolean;
};

$.cwd(import.meta.dir);
$.env({ ...process.env, PATH: `${process.env.PATH}:${homedir()}/.blood/bin` });
const file = (path: string) => Bun.file(`${import.meta.dir}/${path}`);

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

function setting(name: string): string {
  return process.env[name]?.trim() || stop(`${name} is missing from .env. See store/README.md.`);
}

async function signIn(): Promise<string> {
  const path = setting("CHROME_SERVICE_ACCOUNT_KEY").replace(/^~(?=\/)/, homedir());
  const keyFile = Bun.file(path);
  if (!(await keyFile.exists())) stop(`There's no service account key at ${path}.`);
  const key = await keyFile.json();
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claim = { iss: key.client_email, scope: SCOPE, aud: key.token_uri, iat: now, exp: now + 3600 };
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claim)}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key, "base64url");
  const response = await fetch(key.token_uri, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
  });
  if (!response.ok) stop(`Google didn't accept the service account key: ${await response.text()}`);
  return (await response.json()).access_token;
}

async function openStore() {
  const item = `publishers/${setting("CHROME_PUBLISHER_ID")}/items/${setting("CHROME_EXTENSION_ID")}`;
  const token = await signIn();
  async function call(path: string, options: RequestInit = {}) {
    const response = await fetch(`${API}${path}`, {
      ...options,
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
    const text = await response.text();
    if (!response.ok) stop(`The store said no to ${path.split(":").pop()} (${response.status}):\n${text}`);
    return text ? JSON.parse(text) : {};
  }
  return {
    status: (): Promise<Status> => call(`/v2/${item}:fetchStatus`),
    upload: (zip: Blob) => call(`/upload/v2/${item}:upload`, { method: "POST", body: zip }),
    publish: () => call(`/v2/${item}:publish`, { method: "POST" }),
    cancel: () => call(`/v2/${item}:cancelSubmission`, { method: "POST" }),
  };
}

const versionsOf = (revision?: Revision) => (revision?.distributionChannels ?? []).map((channel) => channel.crxVersion);

function compare(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

async function readVersion(): Promise<string> {
  return VERSION.exec(await file(MANIFEST_SOURCE).text())?.[2] ?? stop(`There's no version in ${MANIFEST_SOURCE}.`);
}

async function writeVersion(version: string) {
  const source = await file(MANIFEST_SOURCE).text();
  await Bun.write(file(MANIFEST_SOURCE), source.replace(VERSION, `$1${version}$3`));
}

const packed = (name: string) => console.log(`Packed ${name}, ${(file(name).size / 1e6).toFixed(1)} MB.`);

async function zipFolder(folder: string, name: string) {
  await $`rm -f ${name}`;
  await $`zip -qrX ${import.meta.dir}/${name} . -x ${"*.DS_Store"}`.cwd(folder);
  packed(name);
}

async function pack(): Promise<string> {
  await $`blood test`;
  await $`./build.sh`;
  const name = `bloodhound-chrome-${await readVersion()}.zip`;
  await zipFolder(`${import.meta.dir}/dist`, name);
  return name;
}

// Mozilla's reviewers build the add-on from the source zip and compare, so build it from that zip too.
async function packFirefox(): Promise<{ name: string; source: string }> {
  await $`blood test`;
  const version = await readVersion();
  const source = `bloodhound-firefox-source-${version}.zip`;
  const files = (await $`git ls-files --cached --others --exclude-standard`.text()).trim().split("\n");
  const wanted = files.filter((path) => !/^(public|site\/web)\/|^store\/.*\.png$/.test(path));
  await $`rm -f ${source}`;
  await $`zip -qX ${source} ${wanted}`;
  packed(source);

  const folder = (await $`mktemp -d`.text()).trim();
  await $`unzip -q ${source} -d ${folder}/source`;
  await $`docker build --quiet --file store/firefox.Dockerfile --output ../addon .`.cwd(`${folder}/source`);
  await $`npx --yes web-ext@10 lint --source-dir ${folder}/addon`;
  const name = `bloodhound-firefox-${version}.zip`;
  await zipFolder(`${folder}/addon`, name);
  await $`rm -r ${folder}`;
  return { name, source };
}

// The quoted text under a heading in store/README.md.
async function listingText(heading: string): Promise<string> {
  const [, after] = (await file("store/README.md").text()).split(`**${heading}**\n\n`);
  const quoted = after?.match(/^(?:>.*\n?)+/)?.[0] ?? stop(`store/README.md has no text under "${heading}".`);
  return quoted.replace(/^> ?/gm, "").trim();
}

async function publishFirefox() {
  // web-ext reads these from the environment, so they never show up in a list of running programs.
  setting("WEB_EXT_API_KEY");
  setting("WEB_EXT_API_SECRET");
  if (await $`git status --porcelain`.text()) stop("Commit your changes first, so Mozilla gets the source that's in the repository.");
  const notes = await listingText("Notes to reviewer");
  const description = await listingText("Description");
  const { name, source } = await packFirefox();
  const folder = (await $`mktemp -d`.text()).trim();
  await $`unzip -q ${name} -d ${folder}/addon`;
  const { description: summary } = await Bun.file(`${folder}/addon/manifest.json`).json();
  await Bun.write(`${folder}/listing.json`, JSON.stringify({
    summary: { "en-US": summary },
    description: { "en-US": description },
    version: { approval_notes: notes },
  }));
  // It zips the same files again. A timeout of 0 means it doesn't wait for the review.
  await $`npx --yes web-ext@10 sign --channel listed --source-dir ${folder}/addon --artifacts-dir ${folder} --upload-source-code ${source} --amo-metadata ${folder}/listing.json --approval-timeout 0`;
  await $`rm -r ${folder}`;
  console.log(`Submitted ${await readVersion()} to Firefox Add-ons.`);
}

function describe(status: Status) {
  const line = (label: string, revision?: Revision) =>
    console.log(`${label}: ${revision ? `${versionsOf(revision).join(", ") || "unknown version"}, ${revision.state.toLowerCase().replaceAll("_", " ")}` : "nothing"}`);
  line("Published", status.publishedItemRevisionStatus);
  line("Submitted", status.submittedItemRevisionStatus);
  if (status.takenDown) console.log("It has been taken down for breaking a policy. The developer dashboard says why.");
  if (status.warned) console.log("It has a policy warning. The developer dashboard says why.");
}

async function publish(replace: boolean) {
  const store = await openStore();
  const status = await store.status();
  const waiting = status.submittedItemRevisionStatus?.state === "PENDING_REVIEW";
  if (waiting && !replace) {
    describe(status);
    stop("Google is still reviewing that version. Wait, or run `bun store.ts publish --replace` to send this one instead, which starts the review over.");
  }

  const taken = [status.publishedItemRevisionStatus, status.submittedItemRevisionStatus].flatMap(versionsOf).sort(compare).at(-1);
  if (taken && compare(await readVersion(), taken) <= 0) {
    const parts = taken.split(".").map(Number);
    while (parts.length < 3) parts.push(0);
    parts[parts.length - 1]++;
    await writeVersion(parts.join("."));
    console.log(`The store has ${taken}, so this is ${parts.join(".")}. That's saved in ${MANIFEST_SOURCE}.`);
  }
  const zip = await pack();

  // Only once there's something to replace it with.
  if (waiting) await store.cancel();
  let { uploadState } = await store.upload(file(zip));
  for (let tries = 0; uploadState === "IN_PROGRESS" && tries < 60; tries++) {
    await Bun.sleep(2000);
    uploadState = (await store.status()).lastAsyncUploadState;
  }
  if (uploadState !== "SUCCEEDED") stop(`The upload didn't finish: ${uploadState}. The developer dashboard may say why.`);

  const { state, warningInfo } = await store.publish();
  for (const { description } of warningInfo?.warnings ?? []) console.log(`Warning: ${description}`);
  console.log(`Submitted ${await readVersion()}: ${state.toLowerCase().replaceAll("_", " ")}.`);
}

async function release() {
  if (await $`git status --porcelain`.text()) stop("Commit your changes first, so the tag matches the zip.");
  await $`git fetch -q --tags origin`;
  const commit = (await $`git rev-parse HEAD`.text()).trim();
  if (!(await $`git branch -r --contains ${commit}`.text()).trim()) stop("Push this commit first.");
  const tag = `v${await readVersion()}`;
  if (await $`git tag --list ${tag}`.text()) stop(`${tag} is already released. Raise the version in ${MANIFEST_SOURCE}.`);

  const zips = [await pack(), (await packFirefox()).name];
  const notes = `**Chrome 128 or later**: add it from the [Chrome Web Store](https://chromewebstore.google.com/detail/bloodhound/jiomjgnnfgoinnmnodmpblgpajcnceha), which can be a version behind while Google reviews an update. To install this one yourself, unzip \`${zips[0]}\`, open \`chrome://extensions\`, turn on **Developer mode**, choose **Load unpacked** and pick the folder. To update a copy you installed this way, replace the files in its folder and press its reload button in \`chrome://extensions\`.\n\n**Firefox 153 or later**: add it from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/bloodhound/), which can also be a version behind. To try this one, keep \`${zips[1]}\` zipped, open \`about:debugging#/runtime/this-firefox\`, choose **Load Temporary Add-on** and pick the zip. Firefox removes it when you quit.`;
  await $`gh release create ${tag} ${zips} --repo ${REPO} --target ${commit} --title ${`Bloodhound ${tag.slice(1)}`} --notes ${notes} --generate-notes`;
  await $`git fetch -q --tags origin`;
  console.log("Now update the web site, whose demos run the extension's own code. README.md says how.");
}

const [command, ...flags] = process.argv.slice(2);
const unknown = flags.filter((flag) => !(command === "publish" && flag === "--replace"));
if (unknown.length) stop(`Unknown option: ${unknown.join(" ")}`);
if (command === "pack") await pack();
else if (command === "firefox") await packFirefox();
else if (command === "publish-firefox") await publishFirefox();
else if (command === "status") describe(await (await openStore()).status());
else if (command === "release") await release();
else if (command === "publish") await publish(flags.includes("--replace"));
else {
  stop(`bun store.ts pack       test, build and zip the extension for Chrome
bun store.ts firefox    do that for Firefox, and zip the source for Mozilla's reviewers
bun store.ts publish-firefox
                        do that, upload both and submit them for review
bun store.ts publish    pack it for Chrome, upload it and submit it for review
                        --replace  take back a version that's still being reviewed
bun store.ts release    test, build and zip both, and put them in a tagged GitHub release
bun store.ts status     show which versions are published and submitted`);
}
