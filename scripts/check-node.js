/**
 * Refuse to install on a Node the repo's `engines.node` does not take (#602).
 *
 * Run as the root's `pnpm:devPreinstall`, before pnpm installs anything. pnpm
 * itself only warns about the root project's own `engines` (`engine-strict`
 * would make it fail, but also refuse Electron, which needs Node 22.12, on the
 * Node 20 CI jobs that never run it), and goes on to skip, without a word, the
 * optional dependencies whose `engines` the Node does not meet: on Node 18 that
 * is rolldown's native binding, and vitest then fails at startup with an error
 * that says nothing about Node.
 *
 * Only what `engines.node` is written with is understood: `^X.Y.Z` and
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

function checkNode() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const range = manifest.engines?.node;
  if (typeof range !== "string") return;
  const version = parse(process.versions.node);
  let ok;
  try {
    ok = range.split("||").some((term) => meets(version, term.trim()));
  } catch (e) {
    process.stderr.write(`check-node: engines.node "${range}": ${e.message}\n`);
    process.exit(1);
  }
  if (ok) return;
  process.stderr.write(
    `Unsupported engine: this repository needs Node ${range} (engines.node in package.json), ` +
      `but this is Node ${process.versions.node}.\n` +
      "Switch to the version in .nvmrc (`nvm use`) and install again.\n"
  );
  process.exit(1);
}

checkNode();
