/**
 * Install GING's desktop app from this clone, and keep it up to date from it
 * (ADR-0043). For developers, on macOS, Windows and Linux:
 *
 *   bun run desktop:install [--channel main|release]
 *       build the checked-out source and install it, replacing the copy
 *       installed before
 *   bun run desktop:update [--channel main|release]
 *       move the clone to the channel's newest source, then install it
 *
 * The channel is what a copy installed from here follows, kept in this clone's
 * git config (`ging.updateChannel`, `main` when unset): `main` is the newest
 * commit of origin's main, `release` the newest `vX.Y.Z` tag on origin.
 *
 * The installed app updates itself much as a released copy does
 * (apps/desktop/src/sourceUpdate.ts, through the same controller,
 * src/updates.ts): it looks a minute after it starts and once a day, by
 * running this script's `check`; a newer version is built in the background
 * by `prepare`, and once it is built the user is asked to Restart Now or
 * Later, `apply` putting it in place after GING quits. Those three are for
 * the app, not for a terminal.
 *
 * Why: the release's macOS DMG is ad-hoc signed and comes through a browser,
 * so it carries the quarantine flag, and Gatekeeper refuses its first launch,
 * and every new version's, until the user allows it in System Settings. A
 * GING.app built on the Mac has no quarantine flag. On every platform it
 * also lets a developer run main between releases.
 *
 * Where it goes (GING_INSTALL_DIR overrides; on macOS it names the folder
 * GING.app goes in, elsewhere GING's own folder):
 *
 *   macOS    /Applications/GING.app, or ~/Applications/GING.app where
 *            /Applications is not the user's to write to
 *   Windows  %LOCALAPPDATA%\Programs\GING-source, its `ging` command on the
 *            user's PATH, and a Start menu shortcut
 *   Linux    ~/.local/share/ging-source, `ging` linked in ~/.local/bin, and a
 *            desktop entry
 *
 * The app is electron-builder's unpacked `dir` target for this machine's
 * platform and arch, from apps/desktop/electron-builder.yml as the release is
 * (fuses and the mac app's ad-hoc signature included). Its package.json is
 * stamped with `gingSource`: this clone, the commit, and the bun and PATH
 * that built it, which the app runs this script with — an app started from
 * the desktop has no shell's PATH to find them on. It runs on bun, as the
 * repo's scripts do (ADR-0044).
 */

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const DESKTOP = path.join(ROOT, "apps", "desktop");
const DIST = path.join(DESKTOP, "dist");
/** What `prepare` built, for `apply`. */
const STAGED = path.join(DIST, "source-update.json");
/** `apply` runs with no terminal: what it does is written here. */
const APPLY_LOG = path.join(DIST, "source-update.log");
const REMOTE = "origin";
const MAIN = "main";
const CHANNELS = new Set(["main", "release"]);
const RELEASES_URL = "https://github.com/0Miles/vscode-ging-git-view/releases";

/** Where messages go: the terminal, or `apply`'s log. */
let say = (line) => process.stdout.write(`${line}\n`);
let sayError = (line) => process.stderr.write(`${line}\n`);
/** Where the tools' own output goes: the terminal's stdout, or for
 *  `prepare` stderr, stdout being its answer to the app. */
let toolOutput = "inherit";

class Failure extends Error {}

function fail(message) {
  throw new Failure(message);
}

function step(message) {
  say(`\n▸ ${message}`);
}

/** Run `command`, its output on this terminal (or, with `quiet`, kept for a
 *  failure's message); stop here if it fails. */
function run(command, args, { cwd = ROOT, quiet = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: quiet ? "pipe" : ["ignore", toolOutput, "inherit"],
    encoding: "utf8",
    windowsHide: true
  });
  if (result.error) fail(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0) {
    const output = quiet ? `\n${(result.stderr || result.stdout || "").trim()}` : "";
    fail(`${[command, ...args].join(" ")} failed (exit ${result.status})${output}`);
  }
  return result.stdout ?? "";
}

/** `git` in this clone, its output trimmed. */
function git(...args) {
  return run("git", args, { quiet: true }).trim();
}

function gitSucceeds(...args) {
  return spawnSync("git", args, { cwd: ROOT, stdio: "ignore", windowsHide: true }).status === 0;
}

function writable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function rootVersion() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
}

// ── The channel ────────────────────────────────────────────────────────────

function channel() {
  const result = spawnSync("git", ["config", "--get", "ging.updateChannel"], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true
  });
  const kept = result.status === 0 ? result.stdout.trim() : "";
  if (kept === "") return "main";
  if (!CHANNELS.has(kept)) fail(`ging.updateChannel is "${kept}": it is main or release`);
  return kept;
}

function setChannel(named) {
  if (named === undefined) return;
  if (!CHANNELS.has(named)) fail(`--channel is main or release, not "${named}"`);
  git("config", "ging.updateChannel", named);
  say(`Following ${named === "main" ? "origin's main" : "releases"} (ging.updateChannel).`);
}

/** `X.Y.Z` as numbers, or null. */
function semver(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match === null ? null : match.slice(1).map(Number);
}

function newer(a, b) {
  const x = semver(a);
  const y = semver(b);
  if (x === null || y === null) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The newest `vX.Y.Z` tag on origin: its version and tag. */
function latestRelease() {
  const listed = git("ls-remote", "--tags", "--refs", REMOTE, "v*");
  let best = null;
  for (const line of listed.split("\n")) {
    const tag = line.split("\t")[1]?.replace(/^refs\/tags\//, "") ?? "";
    const version = tag.replace(/^v/, "");
    if (semver(version) === null) continue;
    if (best === null || newer(version, best.version)) best = { version, tag };
  }
  if (best === null) fail(`${REMOTE} has no vX.Y.Z tag`);
  return best;
}

/** What the channel has now, fetched: the commit to build and its label. */
function channelHead(following) {
  if (following === "release") {
    const { version, tag } = latestRelease();
    git("fetch", "--quiet", "--no-tags", REMOTE, `refs/tags/${tag}:refs/tags/${tag}`);
    return { commit: git("rev-parse", `${tag}^{commit}`), label: version, ref: tag, version };
  }
  git("fetch", "--quiet", REMOTE, MAIN);
  const commit = git("rev-parse", "FETCH_HEAD");
  return { commit, label: `${MAIN}@${commit.slice(0, 7)}`, ref: commit, version: null };
}

/** Whether the channel has something newer than the copy at `installed`
 *  (its commit) and `version`. */
function isNewer(following, head, installed, version) {
  if (head.commit === installed) return false;
  // A version from before installing from a clone could not update itself
  // again, and has no script for the app to install it with.
  if (!gitSucceeds("cat-file", "-e", `${head.commit}:scripts/desktop-install.js`)) return false;
  if (following === "release") return newer(head.version, version);
  // A copy built from local commits main does not have yet is not behind it.
  return (
    !gitSucceeds("cat-file", "-e", `${installed}^{commit}`) ||
    gitSucceeds("merge-base", "--is-ancestor", installed, head.commit)
  );
}

/** Refuse to move a clone that has changes of its own. */
function requireClean() {
  if (git("status", "--porcelain", "--untracked-files=no") !== "") {
    fail(
      `${ROOT} has uncommitted changes. GING updates from this clone only while it has none: ` +
        "commit or stash them, or update from a terminal with `bun run desktop:update`."
    );
  }
}

/** Move the clone to the channel's newest source. */
function sync(following) {
  step(`Moving the clone to ${following === "main" ? `${REMOTE}/${MAIN}` : "the latest release"}`);
  requireClean();
  const head = channelHead(following);
  if (following === "release") {
    git("checkout", "--quiet", "--detach", head.ref);
  } else {
    if (git("rev-parse", "--abbrev-ref", "HEAD") !== MAIN) git("checkout", "--quiet", MAIN);
    if (!gitSucceeds("merge", "--quiet", "--ff-only", head.commit)) {
      fail(`${MAIN} here has commits ${REMOTE}/${MAIN} does not: it cannot be fast-forwarded.`);
    }
  }
  say(`  At ${head.label} (${head.commit.slice(0, 7)}).`);
  return head;
}

// ── Building ───────────────────────────────────────────────────────────────

/** This bun as the PATH names it (/opt/homebrew/bin/bun), not its real path,
 *  which a package manager versions (…/Cellar/bun/1.4.4/bin/bun) and removes
 *  on the next update. */
function stableBun() {
  const self = fs.realpathSync(process.execPath);
  const name = process.platform === "win32" ? "bun.exe" : "bun";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir === "" || /bun-node-/.test(dir)) continue;
    const candidate = path.join(dir, name);
    try {
      if (fs.realpathSync(candidate) === self) return candidate;
    } catch {
      // Not here.
    }
  }
  return process.execPath;
}

/** The terminal's PATH as the app is to run this script with: without the
 *  folder `bun run` puts its stand-in for `node` in, which is gone once it
 *  ends. */
function buildPath() {
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter((dir) => dir !== "" && !/bun-node-/.test(dir))
    .join(path.delimiter);
}

/** Build the app for this machine; where electron-builder put it (the
 *  .app on macOS, the unpacked folder elsewhere). */
async function build() {
  const commit = git("rev-parse", "HEAD");
  const dirty = git("status", "--porcelain", "--untracked-files=no") !== "";
  say(`GING from ${ROOT} at ${commit.slice(0, 7)}${dirty ? ", with local changes" : ""}`);

  step("Installing dependencies");
  run(process.execPath, ["install", "--frozen-lockfile"]);

  step("Bundling the app (esbuild)");
  fs.rmSync(path.join(DESKTOP, "out"), { recursive: true, force: true });
  run(process.execPath, ["esbuild.js", "--production"], { cwd: DESKTOP });

  step(`Packaging GING for ${process.platform} ${process.arch} (electron-builder)`);
  const builder = createRequire(path.join(DESKTOP, "package.json"))("electron-builder");
  const arch = builder.Arch[process.arch];
  if (arch === undefined) fail(`there is no GING build for the ${process.arch} arch`);
  const platform = builder.Platform.current();
  let appOutDir = null;
  await builder.build({
    projectDir: DESKTOP,
    targets: platform.createTarget("dir", arch),
    publish: "never",
    // Merged over electron-builder.yml.
    config: {
      extraMetadata: {
        version: rootVersion(),
        gingSource: {
          checkout: ROOT,
          commit,
          // The bun this runs on, which the app runs the script with.
          runtime: stableBun(),
          // The terminal's PATH, for git: an app started from the desktop has
          // a bare one.
          path: buildPath() || null
        }
      },
      afterPack: (context) => {
        appOutDir = context.appOutDir;
      }
    }
  });
  if (appOutDir === null) fail("electron-builder packaged nothing");
  const built = process.platform === "darwin" ? path.join(appOutDir, "GING.app") : appOutDir;
  if (!fs.existsSync(built)) fail(`electron-builder made no ${built}`);
  return { built, commit };
}

// ── Installing ─────────────────────────────────────────────────────────────

/** Where this platform's copy goes, when the app does not say (`apply`). */
function defaultTarget() {
  const named = process.env.GING_INSTALL_DIR ? path.resolve(process.env.GING_INSTALL_DIR) : null;
  if (process.platform === "darwin") {
    const dir =
      named ??
      (writable("/Applications") ? "/Applications" : path.join(os.homedir(), "Applications"));
    return path.join(dir, "GING.app");
  }
  if (named !== null) return named;
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return path.join(local, "Programs", "GING-source");
  }
  const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(data, "ging-source");
}

/** The executable inside the copy at `target`. */
function executable(target) {
  if (process.platform === "darwin") return path.join(target, "Contents", "MacOS", "GING");
  if (process.platform === "win32") return path.join(target, "GING.exe");
  return path.join(target, "ging");
}

/** Whether GING runs from `target`: replacing a running copy breaks it the
 *  next time it reads a file from it. Windows says so itself, refusing the
 *  rename. */
function runningFrom(target) {
  if (process.platform === "win32") return false;
  return spawnSync("pgrep", ["-f", executable(target)], { stdio: "ignore" }).status === 0;
}

/** What a rename of a folder in use fails with. */
const LOCKED = new Set(["EPERM", "EBUSY", "EACCES"]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Rename, retried a while on Windows, where a quitting app's files stay
 *  locked for a moment after its process is gone. */
async function renameRetrying(from, to) {
  for (let attempt = 1; attempt <= 40; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      if (!LOCKED.has(e.code)) throw e;
    }
    await sleep(250); // eslint-disable-line no-await-in-loop -- until the lock is gone
  }
  fail(`${from} is in use: quit GING, then try again.`);
}

/** Linux: a chrome-sandbox made setuid root (`sudo chmod 4755`) keeps that
 *  across an update when the new one is the same file, which it is unless
 *  Electron changed. */
function keepSandbox(outgoing, incoming) {
  if (process.platform !== "linux") return;
  const old = path.join(outgoing, "chrome-sandbox");
  const next = path.join(incoming, "chrome-sandbox");
  try {
    const stat = fs.statSync(old);
    if (stat.uid !== 0 || (stat.mode & 0o4000) === 0) return;
    if (!fs.readFileSync(old).equals(fs.readFileSync(next))) return;
    fs.renameSync(old, next);
  } catch {
    // No setuid sandbox to keep.
  }
}

/** Put `built` at `target`, the old copy out of the way only once the new one
 *  is all there. */
async function replace(built, target) {
  step(`Installing ${target}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const incoming = `${target}.new`;
  const outgoing = `${target}.old`;
  fs.rmSync(incoming, { recursive: true, force: true });
  fs.rmSync(outgoing, { recursive: true, force: true });
  if (process.platform === "darwin") {
    // ditto keeps a bundle as it is: symlinks, modes, its signature.
    run("ditto", [built, incoming], { quiet: true });
  } else {
    fs.cpSync(built, incoming, { recursive: true, verbatimSymlinks: true });
  }
  const had = fs.existsSync(target);
  if (had) await renameRetrying(target, outgoing);
  if (had) keepSandbox(outgoing, incoming);
  await renameRetrying(incoming, target);
  fs.rmSync(outgoing, { recursive: true, force: true });
}

/** `text` as a PowerShell string. */
function quote(text) {
  return `'${text.replace(/'/g, "''")}'`;
}

/** Point `link` at `to`, unless something not a link is there. */
function linkTo(link, to) {
  let current = null;
  try {
    current = fs.readlinkSync(link);
  } catch (e) {
    if (e.code === "EINVAL") {
      say(`  ${link} is not a link; left as it is.`);
      return false;
    }
  }
  if (current === to) return true;
  fs.mkdirSync(path.dirname(link), { recursive: true });
  if (current !== null) fs.unlinkSync(link);
  fs.symlinkSync(to, link);
  say(`  Linked ${link} → ${to}`);
  return true;
}

/** The `ging` command and the launcher entry, per platform. */
function integrate(target) {
  if (process.platform === "darwin") {
    const shim = path.join(target, "Contents", "Resources", "bin", "ging");
    const link = "/usr/local/bin/ging";
    if (writable(path.dirname(link))) linkTo(link, shim);
    else if (!fs.existsSync(link)) {
      say("  For the `ging` command, choose GING › Install 'ging' Command in PATH in the app.");
    }
    return;
  }
  if (process.platform === "win32") {
    const ps = (script, args) =>
      run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", script, ...args], {
        quiet: true
      });
    ps("-File", [
      path.join(target, "resources", "userPath.ps1"),
      "-Action",
      "Add",
      "-Folder",
      path.join(target, "resources", "bin")
    ]);
    const appData = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
    const shortcut = path.join(
      appData,
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "GING (source).lnk"
    );
    ps("-Command", [
      `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${quote(shortcut)}); ` +
        `$s.TargetPath = ${quote(executable(target))}; $s.WorkingDirectory = ${quote(target)}; $s.Save()`
    ]);
    say("  `ging` is on your PATH in new terminals; GING (source) is in the Start menu.");
    return;
  }
  // Linux.
  const home = os.homedir();
  linkTo(path.join(home, ".local", "bin", "ging"), path.join(target, "resources", "bin", "ging"));
  const icon = path.join(target, "ging.png");
  fs.copyFileSync(path.join(DESKTOP, "build-resources", "icon.png"), icon);
  const data = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const entry = path.join(data, "applications", "ging-source.desktop");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(
    entry,
    [
      "[Desktop Entry]",
      "Type=Application",
      "Name=GING (source)",
      "Comment=Git graph and branch manager",
      `Exec="${executable(target)}"`,
      `Icon=${icon}`,
      "Categories=Development;",
      "StartupWMClass=GING",
      ""
    ].join("\n")
  );
  const sandbox = path.join(target, "chrome-sandbox");
  const stat = fs.statSync(sandbox, { throwIfNoEntry: false });
  const restricted =
    fs.existsSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns") &&
    fs.readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim() ===
      "1";
  if (restricted && stat !== undefined && (stat.uid !== 0 || (stat.mode & 0o4000) === 0)) {
    say(
      "  This system restricts unprivileged user namespaces, so Electron's sandbox needs its helper\n" +
        "  setuid root before GING starts. Once (updates keep it while Electron is unchanged):\n" +
        `    sudo chown root:root "${sandbox}" && sudo chmod 4755 "${sandbox}"`
    );
  }
}

function relaunch(target) {
  const child =
    process.platform === "darwin"
      ? spawn("open", [target], { detached: true, stdio: "ignore" })
      : spawn(executable(target), [], { detached: true, stdio: "ignore", cwd: os.homedir() });
  child.unref();
}

// ── Commands ───────────────────────────────────────────────────────────────

/** `--name value` options and flags. */
function options(args) {
  const found = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, "");
    if (!args[i].startsWith("--")) fail(`unexpected argument "${args[i]}"`);
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) found[name] = true;
    else {
      found[name] = value;
      i++;
    }
  }
  return found;
}

async function installCommand(opts) {
  setChannel(opts.channel);
  const target = defaultTarget();
  if (runningFrom(target))
    fail(`GING is running from ${target}. Quit it first, then run this again.`);
  const { built, commit } = await build();
  if (runningFrom(target))
    fail(`GING is running from ${target}. Quit it first, then run this again.`);
  await replace(built, target);
  integrate(target);
  say(`\n✔ GING ${commit.slice(0, 7)} is installed at ${target}.`);
  say(`  It follows ${channel()}: Help › Check for Updates... looks now.`);
}

async function updateCommand(opts) {
  setChannel(opts.channel);
  sync(channel());
  // The moved clone's own copy of this script installs: it may have changed.
  run(process.execPath, [path.join(__dirname, "desktop-install.js"), "install"]);
}

/** For the app: whether its channel has a newer version than the app's
 *  `--commit` and `--version`. One JSON line on stdout. */
function checkCommand(opts) {
  if (typeof opts.commit !== "string" || typeof opts.version !== "string") {
    fail("check needs --commit and --version");
  }
  const following = channel();
  const head = channelHead(following);
  const available = isNewer(following, head, opts.commit, opts.version);
  process.stdout.write(`${JSON.stringify({ channel: following, available, label: head.label })}\n`);
}

/** For the app: move the clone and build, leaving the result for `apply`. One
 *  JSON line on stdout, last. */
async function prepareCommand() {
  // Its progress goes to stderr, stdout being the app's answer.
  say = sayError;
  toolOutput = process.stderr;
  const following = channel();
  const head = sync(following);
  const { built, commit } = await build();
  fs.writeFileSync(STAGED, JSON.stringify({ built, commit, label: head.label }, null, 2));
  process.stdout.write(`${JSON.stringify({ label: head.label, commit })}\n`);
}

/** For the app, started detached as it quits: wait for `--pid` to end, put
 *  what `prepare` built at `--target`, and with `--relaunch` start it. */
async function applyCommand(opts) {
  fs.mkdirSync(DIST, { recursive: true });
  const log = fs.openSync(APPLY_LOG, "a");
  say = (line) => fs.writeSync(log, `${new Date().toISOString()} ${line}\n`);
  sayError = say;
  if (typeof opts.target !== "string") fail("apply needs --target");
  const pid = Number(opts.pid);
  if (Number.isInteger(pid) && pid > 0) {
    say(`waiting for GING (pid ${pid}) to quit`);
    for (let waited = 0; ; waited += 200) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      if (waited > 120_000) fail(`GING (pid ${pid}) did not quit`);
      await sleep(200); // eslint-disable-line no-await-in-loop -- until GING has quit
    }
  }
  const staged = JSON.parse(fs.readFileSync(STAGED, "utf8"));
  if (!fs.existsSync(staged.built)) fail(`${staged.built} is gone: nothing to install`);
  try {
    await replace(staged.built, path.resolve(opts.target));
    integrate(path.resolve(opts.target));
    fs.rmSync(STAGED, { force: true });
    say(`installed ${staged.label} (${staged.commit.slice(0, 7)}) at ${opts.target}`);
  } finally {
    if (opts.relaunch === true) relaunch(path.resolve(opts.target));
  }
}

async function main() {
  if (process.versions.bun === undefined) {
    fail(
      "Run this with bun (`bun run desktop:install`): the repo builds and runs on bun (ADR-0044)."
    );
  }
  const [command, ...rest] = process.argv.slice(2);
  const opts = options(rest);
  switch (command) {
    case "install":
      return installCommand(opts);
    case "update":
      return updateCommand(opts);
    case "check":
      return checkCommand(opts);
    case "prepare":
      return prepareCommand();
    case "apply":
      return applyCommand(opts);
    default:
      fail(
        "usage: bun run desktop:install [--channel main|release]\n" +
          "       bun run desktop:update [--channel main|release]\n" +
          `Installers that need no clone: ${RELEASES_URL}`
      );
  }
}

main().catch((e) => {
  sayError(`\n✖ ${e instanceof Failure ? e.message : (e?.stack ?? String(e))}`);
  // Exit now: what electron-builder leaves behind can end the process with 0.
  process.exit(1);
});
