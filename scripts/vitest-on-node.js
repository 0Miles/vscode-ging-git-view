/**
 * Run vitest on Node, not on bun (ADR-0044): `bun scripts/vitest-on-node.js
 * <vitest arguments>`, as the root's `test` and `vitest` scripts do.
 *
 * Everything else in this repo runs on bun, but the code the unit tests cover
 * runs on Node: the extension in VS Code's extension host, the desktop app in
 * Electron's main process. Where the two runtimes differ, the tests have to
 * see Node's behaviour — `Intl`'s ICU data (relative times in zh-TW),
 * recursive `fs.watch`'s events, `process.getActiveResourcesInfo()`.
 *
 * Under `bun run` with bunfig's `[run] bun = true`, `node` on the PATH is
 * bun's own stand-in; this finds the PATH's real Node past it. The tests that
 * run a script as the repo does — on bun — find bun in GING_BUN.
 */

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/** The real path of `file`, or null where there is none. */
function real(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return null;
  }
}

/** Whether `file` is a Node and not bun under another name. */
function isNode(file) {
  const result = spawnSync(file, ["-p", "process.versions.bun ? '' : process.version"], {
    encoding: "utf8",
    windowsHide: true
  });
  return result.status === 0 && result.stdout.trim().startsWith("v");
}

function findNode() {
  const bun = real(process.execPath);
  const names = process.platform === "win32" ? ["node.exe"] : ["node"];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      const resolved = real(candidate);
      if (resolved === null || resolved === bun) continue;
      if (isNode(candidate)) return candidate;
    }
  }
  return null;
}

const node = findNode();
if (node === null) {
  process.stderr.write(
    "The unit tests run on Node (ADR-0044), and there is no Node on the PATH.\n" +
      "Install the version in .nvmrc (`nvm install`), then run them again.\n"
  );
  process.exit(1);
}

// The root's own vitest (its package exports no path to its executable).
const vitest = path.join(__dirname, "..", "node_modules", "vitest", "vitest.mjs");
const result = spawnSync(node, [vitest, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, GING_BUN: process.execPath }
});
if (result.error) {
  process.stderr.write(`vitest could not start on ${node}: ${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
