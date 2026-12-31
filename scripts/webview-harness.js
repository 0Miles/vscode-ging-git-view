// @ts-check
/**
 * Local webview rendering harness for visual / layout verification, and the
 * page the webview E2E (e2e/webview) drives.
 *
 * The GING webview is plain HTML/CSS/JS, but jsdom (used by the unit
 * tests) does no layout, so CSS / positioning / SVG changes can't be verified
 * there. This script builds a self-contained page that loads a *real* webview
 * bundle in the page the desktop host writes (buildDesktopPage, in its dark
 * theme, with the English strings both hosts hand the page as markup and as
 * `l10n`), a mock `acquireVsCodeApi`, and sample commit data, so it can be
 * opened in a real browser (manually, or via Playwright) to inspect computed
 * styles and take screenshots.
 *
 * The page loads one of the webview's two entries (ADR-0031):
 *   --entry=vscode   (the default) apps/vscode/out/web.min.js, the bundle the
 *                    extension ships, so `bun run compile` has to run first.
 *   --entry=desktop  packages/webview/src/desktop/main.ts as the desktop app
 *                    starts it (apps/desktop/src/web/page.ts), bundled here.
 *
 * With --entry=desktop, --page=settings writes the desktop entry's settings
 * page (#397) instead of a graph, to out/webview-harness/desktop-settings/,
 * --page=window the desktop window's own page (#393), the tab strip, to
 * out/webview-harness/desktop-window/, and --page=welcome a new tab's page
 * (#501), the Welcome page, to out/webview-harness/desktop-welcome/.
 *
 * --out=<folder> writes the page's folder (<entry>/, desktop-<page>/) under
 * that folder instead of out/webview-harness/, the one the webview E2E builds
 * and loads; the suites that check the pages build theirs elsewhere (#603).
 *
 * Usage:
 *   bun run compile                                  # for --entry=vscode
 *   node scripts/webview-harness.js [--entry=desktop [--page=settings|window|welcome]] [--out=<folder>]
 *                                                     # writes out/webview-harness/<entry>/
 *   (cd out/webview-harness/vscode && python3 -m http.server 8771)
 *   open http://localhost:8771/                       # or file://, or drive with Playwright
 *
 * Edit SAMPLE_COMMITS, HOST_ANSWERS, or the overrides passed to makeViewState
 * in buildWebviewHarness, below to exercise specific scenarios.
 */

const fs = require("node:fs");
const path = require("node:path");

// The package's entry by path: the root tsconfig's `baseUrl` would otherwise
// resolve a bare "esbuild" to the repo's own esbuild.js for the typecheck.
const esbuild = require("esbuild/lib/main.js");

const ROOT = path.resolve(__dirname, "..");
const APP = path.join(ROOT, "apps", "vscode");
const DESKTOP = path.join(ROOT, "apps", "desktop");
const WEBVIEW = path.join(ROOT, "packages", "webview");

const args = process.argv.slice(2);

/** The value of the `--<name>=` flag, or undefined without one. */
function flagValue(/** @type {string} */ name) {
  const flag = args.find((a) => a.startsWith(`--${name}=`));
  return flag === undefined ? undefined : flag.slice(`--${name}=`.length);
}

/** The folder the pages' folders go in: --out's, or the webview E2E's. */
const outFlag = flagValue("out");
const OUT =
  outFlag === undefined ? path.join(ROOT, "out", "webview-harness") : path.resolve(outFlag);

/** @typedef {"vscode" | "desktop"} HarnessEntry */

/** @type {readonly HarnessEntry[]} */
const ENTRIES = ["vscode", "desktop"];

/** @typedef {import("../packages/shared/src/types").ResponseMessage} ResponseMessage */
/** @typedef {import("../packages/shared/src/backend/types/git.types").GitCommitNode} GitCommitNode */

/**
 * The host's answer to one request, as written here: the response message
 * without its `command`, which the page takes from the request, and without the
 * `hard` and `token` the page copies off the request, as the real host does.
 *
 * @template {ResponseMessage["command"]} C
 * @typedef {Omit<Extract<ResponseMessage, { command: C }>, "command" | "hard" | "token">} HostAnswer
 */

/**
 * The script the harness puts before the bundle on every page, in the place
 * the desktop preload holds in the app: it hands the page its host
 * (`acquireVsCodeApi`) and the harness's own globals. A file of its own rather
 * than an inline script, so the page's Content-Security-Policy, as
 * buildDesktopPage writes it, lets it run unchanged.
 */
const HOST_SCRIPT = "harnessHost.js";

/**
 * The nonce the harness's pages are built with: a static page has nothing to
 * keep from guessing it.
 */
const HARNESS_NONCE = "harness";

/** @type {GitCommitNode[]} */
const SAMPLE_COMMITS = [
  {
    hash: "aaaaaaa1",
    parentHashes: ["bbbbbbb2"],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000300,
    message: "Add the login feature",
    refs: [
      { hash: "aaaaaaa1", name: "main", type: "head" },
      { hash: "aaaaaaa1", name: "origin/main", type: "remote" },
      { hash: "aaaaaaa1", name: "v1.2.0", type: "tag" }
    ]
  },
  {
    hash: "bbbbbbb2",
    parentHashes: ["ccccccc3"],
    author: "Bob",
    email: "bob@example.com",
    date: 1700000200,
    message: "Refactor the data layer",
    refs: [{ hash: "bbbbbbb2", name: "feature/long-branch-name", type: "head" }]
  },
  {
    hash: "ccccccc3",
    parentHashes: [],
    author: "Carol",
    email: "carol@example.com",
    date: 1700000100,
    message: "Initial commit",
    refs: []
  }
];

/**
 * The host's half: each load request the webview posts is answered with the
 * entry for its command, and the answer echoes the request's `hard` and
 * `token` as the real host does (messageHandler.ts). Seeding unasked-for
 * answers instead is what drew 0 rows once the webview began dropping answers
 * whose token is not the navigation it is on (#84, #235); taking the token off
 * the request keeps it right however the webview comes to number its
 * navigations.
 *
 * Typed by ResponseMessage, so an answer the protocol no longer accepts fails
 * the typecheck instead of drawing an empty table.
 *
 * @type {{ [C in ResponseMessage["command"]]?: HostAnswer<C> }}
 */
const HOST_ANSWERS = {
  loadRemotes: { remotes: ["origin"], pushDefault: null },
  loadBranches: {
    branches: ["main", "feature/long-branch-name"],
    head: "main",
    isRepo: true,
    filter: [],
    dimmedBranches: []
  },
  repoIdentity: {
    // The repository of the fixture's viewState (viewStateFixture.ts).
    repo: "/workspace/my-repo",
    identity: {
      own: { author: { name: "", email: "" }, committer: { name: "", email: "" } },
      inherited: {
        author: { name: "Alice", email: "alice@example.com" },
        committer: { name: "Alice", email: "alice@example.com" }
      },
      committerFollowsAuthor: { name: true, email: true }
    }
  },
  loadCommits: { commits: SAMPLE_COMMITS, head: "aaaaaaa1", moreCommitsAvailable: false }
};

/**
 * The webview suites' viewState fixture, loaded rather than copied so the two
 * cannot drift (issue #76). It is TypeScript importing the workspace packages,
 * so esbuild bundles it into the harness output (resolving them from the
 * webview package's node_modules) and node requires the bundle.
 *
 * @param {string} out
 * @returns {typeof import("../packages/webview/tests/viewStateFixture")}
 */
function loadViewStateFixture(out) {
  return requireBundled(path.join(WEBVIEW, "tests", "viewStateFixture.ts"), out);
}

/**
 * The desktop host's page shell and theme, and the English the webview suites
 * use: buildDesktopPage writes every harness page, its theme from themeFor,
 * and a graph page's markup (buildWebviewMarkup, #442) and `l10n` from the
 * same English strings, as the hosts hand one bundle to both. Bundled and
 * called rather than copied, as the viewState fixture is, so the pages the E2E
 * drives cannot drift from the real one (#525).
 *
 * @param {string} out
 * @returns {typeof import("../apps/desktop/src/page") & typeof import("../apps/desktop/src/theme") & typeof import("../packages/webview/tests/englishStrings")}
 */
function loadDesktopShell(out) {
  const outfile = path.join(out, "desktopShell.cjs");
  esbuild.buildSync({
    stdin: {
      contents: [
        'export { buildDesktopPage, PAGE_ASSETS } from "./src/page";',
        'export { themeFor } from "./src/theme";',
        'export { englishStrings } from "@ging/webview/tests/englishStrings";'
      ].join("\n"),
      resolveDir: DESKTOP,
      sourcefile: "desktopShell.ts",
      loader: "ts"
    },
    bundle: true,
    format: "cjs",
    platform: "node",
    outfile,
    logLevel: "silent"
  });
  return require(outfile);
}

/**
 * The TypeScript module at `entryPoint`, bundled by esbuild into `out` (as
 * `<its name>.cjs`) and required from there.
 *
 * @param {string} entryPoint
 * @param {string} out
 * @returns {any}
 */
function requireBundled(entryPoint, out) {
  const outfile = path.join(out, path.basename(entryPoint, ".ts") + ".cjs");
  esbuild.buildSync({
    entryPoints: [entryPoint],
    bundle: true,
    format: "cjs",
    platform: "node",
    outfile,
    logLevel: "silent"
  });
  return require(outfile);
}

/**
 * The palette a user who never touched `ging-git-view.graph.palette` gets,
 * read from the manifest that ships it. The fixture's single colour is enough
 * for the suites, but every graph column here would draw in it.
 *
 * @returns {string[]}
 */
function shippedPalette() {
  const manifest = JSON.parse(fs.readFileSync(path.join(APP, "package.json"), "utf8"));
  return manifest.contributes.configuration.properties["ging-git-view.graph.palette"].default;
}

/**
 * Puts the entry's bundle and stylesheet in `out` under the names `assets`
 * gives them, the ones buildDesktopPage's page loads.
 *
 * @param {HarnessEntry} entry
 * @param {string} out
 * @param {{ stylesheet: string, script: string }} assets
 */
function placeEntryBundle(entry, out, assets) {
  // Read and written, not copied: bun's copyFileSync clones the file on
  // macOS, keeping its modification time, and the specs ask that every file
  // be written by this run (#603, ADR-0044).
  /** @type {(from: string, to: string) => void} */
  const copy = (from, to) => fs.writeFileSync(to, fs.readFileSync(from));
  if (entry === "vscode") {
    // Both come out of the extension's compile: the bundle and the stylesheet it serves.
    const bundle = path.join(APP, "out", "web.min.js");
    if (!fs.existsSync(bundle)) {
      throw new Error(bundle + " is missing; run `bun run compile` first.");
    }
    copy(bundle, path.join(out, assets.script));
    copy(path.join(APP, "media", "main.css"), path.join(out, assets.stylesheet));
  } else {
    // The desktop entry as the app starts it (apps/desktop/src/web/page.ts),
    // with the options apps/vscode/esbuild.js builds the VS Code entry with.
    // Its editors (Monaco, #404) are a bundle of the app's own that a page
    // loads on its first diff; no harness page shows one.
    esbuild.buildSync({
      entryPoints: [path.join(DESKTOP, "src", "web", "page.ts")],
      bundle: true,
      format: "iife",
      target: "es6",
      outfile: path.join(out, assets.script),
      logLevel: "silent"
    });
    copy(path.join(WEBVIEW, "media", "main.css"), path.join(out, assets.stylesheet));
  }
}

/**
 * Writes one harness page to `out`/index.html: the page buildDesktopPage
 * writes for `content` in the desktop host's dark theme, with HOST_SCRIPT
 * before its bundle — the one line the harness adds. HOST_SCRIPT runs
 * `globals`, then hands the page a host that keeps every message the page
 * posts on window.harnessRequests and runs `onPost` on it.
 *
 * The VS Code entry gets the same shell: the one its host writes needs VS Code
 * to run, and this one puts the theme where VS Code does, on `<html>` with the
 * kind's class on `<body>`; the VS Code entry does not read `data-ging-page`.
 *
 * @param {HarnessEntry} entry
 * @param {string} out The page's folder, made by the caller.
 * @param {ReturnType<typeof loadDesktopShell>} shell
 * @param {import("../apps/desktop/src/page").PageContent} content
 * @param {{ globals?: string, onPost?: string }} host
 * @returns {string} The page's absolute path.
 */
function writeHarnessPage(entry, out, shell, content, { globals = "", onPost = "" }) {
  const page = shell.buildDesktopPage(shell.themeFor("dark", process.platform), content);
  const bundleTag = `<script src="${shell.PAGE_ASSETS.script}"></script>`;
  if (page.split(bundleTag).length !== 2) {
    throw new Error("buildDesktopPage's page no longer loads its bundle once as " + bundleTag);
  }
  const html = page.replace(bundleTag, `<script src="${HOST_SCRIPT}"></script>\n${bundleTag}`);
  const host = `${globals}
window.harnessRequests = [];
window.acquireVsCodeApi = () => ({
  postMessage(msg) {
    window.harnessRequests.push(msg);${onPost}
  },
  getState() { return null; },
  setState() {}
});
`;

  placeEntryBundle(entry, out, shell.PAGE_ASSETS);
  fs.writeFileSync(path.join(out, HOST_SCRIPT), host);
  const index = path.join(out, "index.html");
  fs.writeFileSync(index, html);
  return index;
}

/**
 * Writes the harness page for one webview entry to
 * out/webview-harness/<entry>/index.html, a folder per entry so the two pages
 * can be built side by side. The E2E opens it at that path.
 *
 * @param {HarnessEntry} entry
 * @returns {string} The page's absolute path.
 */
function buildWebviewHarness(entry) {
  const out = path.join(OUT, entry);
  fs.mkdirSync(out, { recursive: true });

  // Only where the harness deliberately departs from the fixture is spelled out.
  const viewState = loadViewStateFixture(out).makeViewState({
    graphColours: shippedPalette(),
    // Commit subjects render as they ship, with Markdown on.
    markdown: true,
    // A static page has nothing to answer the extra loadCommits a scroll would send.
    loadMoreAutomatically: false
  });

  const shell = loadDesktopShell(out);
  return writeHarnessPage(
    entry,
    out,
    shell,
    { graph: { viewState, l10n: shell.englishStrings(), nonce: HARNESS_NONCE } },
    {
      globals: `// HOST_ANSWERS in scripts/webview-harness.js says how these are answered.
// Every request is kept on window.harnessRequests for drivers to read.
const HOST_ANSWERS = ${JSON.stringify(HOST_ANSWERS)};
// Guard against silently-dropped answers (issues #14, #235): the whole point
// of this harness is to render commit rows, so an empty table is a failure.
window.addEventListener("load", () => {
  if (document.querySelectorAll("#commitTable tr.commit").length === 0) {
    console.error(
      "webview-harness: no tr.commit rows rendered; the webview requested: " +
      (window.harnessRequests.map((m) => m.command).join(", ") || "nothing") +
      ". The answers are probably out of sync with ResponseMessage in packages/shared/src/types.ts"
    );
  }
});`,
      onPost: `
    const answer = HOST_ANSWERS[msg.command];
    if (answer === undefined) return;
    const data = { command: msg.command, ...answer };
    if ("token" in msg) Object.assign(data, { hard: msg.hard, token: msg.token });
    // Asynchronous, as from the real host, but a microtask so the answers
    // have landed before the page's load event.
    queueMicrotask(() => window.dispatchEvent(new MessageEvent("message", { data })));`
    }
  );
}

/**
 * What the desktop host boots its settings page with (#397), built by the
 * desktop app's own code from the schema it ships, as the app would with no
 * settings file and in English. Bundled from TypeScript, as the viewState
 * fixture is, so the harness cannot drift from the app.
 *
 * @param {string} out
 * @returns {import("../packages/webview/src/desktop/settings/protocol").SettingsPageState}
 */
function loadSettingsPageState(out) {
  const outfile = path.join(out, "settingsPageState.cjs");
  esbuild.buildSync({
    stdin: {
      contents: [
        'export { buildSettingsPageState } from "./src/settings/settingsPage";',
        'export { DESKTOP_SETTINGS_SCHEMA } from "./src/settings/schema";',
        'export { createL10n } from "./src/ports/l10n";',
        'export { default as english } from "@ging/shared/l10n/bundle.l10n.json";'
      ].join("\n"),
      resolveDir: DESKTOP,
      sourcefile: "settingsPageState.ts",
      loader: "ts"
    },
    bundle: true,
    format: "cjs",
    platform: "node",
    outfile,
    logLevel: "silent"
  });
  // Typed by hand: the desktop app's own modules resolve through its aliases,
  // which this script's typecheck does not have.
  /** @type {{
   *   DESKTOP_SETTINGS_SCHEMA: { settings: { key: string, default: unknown }[] },
   *   buildSettingsPageState: (options: object) => import("../packages/webview/src/desktop/settings/protocol").SettingsPageState,
   *   createL10n: (base: Record<string, string>) => unknown,
   *   english: Record<string, string>
   * }} */
  const app = require(outfile);
  const schema = app.DESKTOP_SETTINGS_SCHEMA;
  return app.buildSettingsPageState({
    schema,
    // No settings file: every setting at its default.
    settings: {
      get: (/** @type {string} */ key) => schema.settings.find((s) => s.key === key)?.default
    },
    locale: "en",
    l10n: app.createL10n(app.english),
    theme: "system",
    macos: null
  });
}

/**
 * Writes the desktop entry's settings page (#397) to
 * out/webview-harness/desktop-settings/index.html. The host's half answers each
 * `updateSetting` as saved, and keeps every message on window.harnessRequests.
 *
 * @returns {string} The page's absolute path.
 */
function buildSettingsHarness() {
  const out = path.join(OUT, "desktop-settings");
  fs.mkdirSync(out, { recursive: true });
  return writeHarnessPage(
    "desktop",
    out,
    loadDesktopShell(out),
    { settings: { state: loadSettingsPageState(out), nonce: HARNESS_NONCE } },
    {
      onPost: `
    if (msg.command !== "updateSetting") return;
    const data = { command: "settingUpdated", key: msg.key, value: msg.value, error: null };
    queueMicrotask(() => window.dispatchEvent(new MessageEvent("message", { data })));`
    }
  );
}

/**
 * Writes the desktop window's own page (#393) — the tab strip — to
 * out/webview-harness/desktop-window/index.html. Its host sends nothing by
 * itself: the E2E plays the host, posting the window's state to the page, and
 * reads what the page posted off window.harnessRequests.
 *
 * @returns {string} The page's absolute path.
 */
function buildWindowHarness() {
  const out = path.join(OUT, "desktop-window");
  fs.mkdirSync(out, { recursive: true });
  // The height the main process lays the Tabs' views out by, taken from the
  // protocol both sides import and kept on the harness's own global, for the
  // E2E to hold the strip to.
  /** @type {{ TAB_STRIP_HEIGHT: number }} */
  const protocol = requireBundled(
    path.join(WEBVIEW, "src", "desktop", "window", "protocol.ts"),
    out
  );
  return writeHarnessPage(
    "desktop",
    out,
    loadDesktopShell(out),
    { window: true },
    {
      globals: `window.harnessTabStripHeight = ${JSON.stringify(protocol.TAB_STRIP_HEIGHT)};`
    }
  );
}

/**
 * Writes a new tab's page (#501) — the Welcome page — to
 * out/webview-harness/desktop-welcome/index.html. Like the window's page, its
 * host sends nothing by itself: the E2E plays the host, posting the Welcome
 * page's state and prompts to the page, and reads what the page posted off
 * window.harnessRequests.
 *
 * @returns {string} The page's absolute path.
 */
function buildWelcomeHarness() {
  const out = path.join(OUT, "desktop-welcome");
  fs.mkdirSync(out, { recursive: true });
  return writeHarnessPage("desktop", out, loadDesktopShell(out), { welcome: true }, {});
}

/**
 * @param {string} value
 * @returns {value is HarnessEntry}
 */
function isHarnessEntry(value) {
  return /** @type {readonly string[]} */ (ENTRIES).includes(value);
}

const entry = flagValue("entry") ?? "vscode";
if (!isHarnessEntry(entry)) {
  process.stderr.write(`Unknown --entry "${entry}"; expected one of: ${ENTRIES.join(", ")}.\n`);
  process.exit(1);
}
const pageKind = flagValue("page") ?? "graph";
if (
  pageKind !== "graph" &&
  !(
    (pageKind === "settings" || pageKind === "window" || pageKind === "welcome") &&
    entry === "desktop"
  )
) {
  process.stderr.write(
    `Unknown --page "${pageKind}" for --entry=${entry}; expected graph, or settings, window or welcome with --entry=desktop.\n`
  );
  process.exit(1);
}
const written =
  pageKind === "settings"
    ? buildSettingsHarness()
    : pageKind === "window"
      ? buildWindowHarness()
      : pageKind === "welcome"
        ? buildWelcomeHarness()
        : buildWebviewHarness(entry);
process.stdout.write("Wrote " + written + " — open it in a browser, as a file or served.\n");
