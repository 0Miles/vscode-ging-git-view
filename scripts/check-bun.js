/**
 * Refuse to install on a bun the repo's `engines.bun` does not take, or on a
 * runtime that is not bun (#602, ADR-0044).
 *
 * Run as the root's `preinstall`, before bun installs anything: bun only warns
 * about the root project's own `engines`, and an older bun can resolve the
 * workspace or lay out node_modules differently, which then fails much later
 * with an error that says nothing about bun.
 *
 * Only what `engines.bun` is written with is understood: `^X.Y.Z` and
 * `>=X.Y.Z`, joined by `||`. Anything else is refused as unknown rather than
 * guessed at.
 *
 * The argument names the folder whose package.json to read; it defaults to this
 * repo's root, and exists so a test can drive the script against other ranges.
 */

const fs = require("node:fs");
const path = require("node:path");

const root = process.argv[2] ?? path.join(__dirname, "..");

/** `X.Y.Z` as three numbers, or null. */
function parse(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return match === null ? null : match.slice(1, 4).map(Number);
}

/** Whether `a` is at least `b`. */
function atLeast(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

/** Whether `version` meets the one comparator `term`; throws on a form this
 *  script does not know. */
function meets(version, term) {
  const caret = /^\^\s*(.+)$/.exec(term);
  const min = /^>=\s*(.+)$/.exec(term);
  const bound = parse((caret ?? min ?? [])[1] ?? "");
  if (bound === null) throw new Error(`unknown range "${term}"`);
  if (caret !== null) return version[0] === bound[0] && atLeast(version, bound);
  return atLeast(version, bound);
}

function checkBun() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const range = manifest.engines?.bun;
  if (typeof range !== "string") return;
  const running = process.versions.bun;
  if (running === undefined) {
    process.stderr.write(
      `Unsupported engine: this repository runs on bun ${range} (engines.bun in package.json), ` +
        `but this is Node ${process.versions.node}.\nInstall with \`bun install\`.\n`
    );
    process.exit(1);
  }
  const version = parse(running);
  let ok;
  try {
    ok = range.split("||").some((term) => meets(version, term.trim()));
  } catch (e) {
    process.stderr.write(`check-bun: engines.bun "${range}": ${e.message}\n`);
    process.exit(1);
  }
  if (ok) return;
  process.stderr.write(
    `Unsupported engine: this repository needs bun ${range} (engines.bun in package.json), ` +
      `but this is bun ${running}.\n` +
      "Update it (`bun upgrade`) and install again.\n"
  );
  process.exit(1);
}

checkBun();
