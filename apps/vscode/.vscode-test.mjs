import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { defineConfig } from "@vscode/test-cli";
import { download } from "@vscode/test-electron";

// CI resolves the stable version once and sets it here, so the copy its
// cache restored or its download step fetched is the one run, with no
// lookup of the latest stable on the way (#603).
const version = process.env.VSCODE_TEST_VERSION || "stable";

/** Whether test-cli's command line names a VS Code version: its option
 *  `code-version`, which its yargs also takes as `codeVersion`, each either
 *  `--option value` or `--option=value`; nothing after a `--`. */
function codeVersionGiven() {
  const own = process.argv.slice(2);
  const end = own.indexOf("--");
  return (end === -1 ? own : own.slice(0, end)).some((arg) =>
    /^--(?:code-version|codeVersion)(?:=|$)/.test(arg)
  );
}

/**
 * On macOS, the path of the downloaded VS Code's own executable when
 * @vscode/test-electron would not find it, else undefined (#602).
 *
 * VS Code 1.110 renamed the macOS binary from `Contents/MacOS/Electron` to
 * `Code`, and the `Electron` link it kept for a while is gone from today's
 * stable, while @vscode/test-electron 2.x still starts `Electron`: a plain
 * `bun run test:ext` on a Mac failed to start VS Code at all. The release of
 * @vscode/test-electron that reads the name from the app's Info.plist (3.x)
 * needs Node 22, which the extension tests' CI job does not run. So the same
 * download it would make is made here, and the name read the same way.
 * A version given on the command line is left to test-cli: an executable named
 * here would win over it, and the suite would run on stable instead.
 */
async function macExecutable() {
  if (process.platform !== "darwin" || codeVersionGiven()) return undefined;
  const expected = await download({ version });
  if (fs.existsSync(expected)) return undefined;
  const contents = path.dirname(path.dirname(expected));
  const plist = fs.readFileSync(path.join(contents, "Info.plist"), "utf8");
  const name = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  return name === undefined ? undefined : path.join(contents, "MacOS", name);
}

const executable = await macExecutable();

/**
 * On macOS, a user data folder whose sockets fit, when the one
 * @vscode/test-electron picks (`.vscode-test/user-data` here) does not (#602).
 * VS Code listens on `<user data>/<version>-main.sock`, and a Unix socket's
 * path is at most 103 bytes there: in a checkout with a long path (a worktree,
 * say) VS Code stopped at once with `listen EINVAL`. One per checkout, so two
 * checkouts' runs do not share a VS Code.
 */
function macUserDataDir() {
  if (process.platform !== "darwin") return undefined;
  const socket = path.join(process.cwd(), ".vscode-test", "user-data", "1.999-main.sock");
  if (Buffer.byteLength(socket) <= 103) return undefined;
  const checkout = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 8);
  return path.join(fs.realpathSync(os.tmpdir()), `ging-vscode-test-${checkout}`);
}

const userDataDir = macUserDataDir();

export default defineConfig({
  // tests/extension/tsconfig.json compiles from the repo root, so the emitted
  // tree mirrors the workspace under tests/out/extension.
  files: "tests/out/extension/apps/vscode/tests/extension/**/*.test.js",
  // The integration tests open the repo root as their workspace.
  workspaceFolder: "../..",
  version,
  ...(executable !== undefined && { useInstallation: { fromPath: executable } }),
  ...(userDataDir !== undefined && { launchArgs: [`--user-data-dir=${userDataDir}`] })
});
