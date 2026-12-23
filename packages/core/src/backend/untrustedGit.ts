/* How git is run in a repository the user never opened (#765, ADR-0047): one a
 * scan found, which may have arrived with its `.git` — unpacked from an
 * archive, copied from someone else. git(1)'s SECURITY section says that its
 * config and hooks may have git run any program, so each kind of way there is
 * for a command that only reads is shut here, for every such command alike
 * rather than for those known to need it. A command that writes, or that is to
 * go to the network, is not to be run so.
 *
 * Left to the command: a status runs the repository's filters, and looks into
 * its submodules, unless it is asked otherwise (worktreeActivity.ts). */

import * as path from "node:path";

import type { GitRunOptions } from "./gitRun";

const CONFIG = [
  // No hook, whatever would run one: git looks for them where none can be,
  // `/dev/null/<hook>`, on Windows too. From git 2.54 on the config names
  // hooks as well, which that does not stop. What a command that reads may
  // come to run them for, a ref moved by a fetch or the index written, does
  // not happen (GIT_NO_LAZY_FETCH below, and GIT_OPTIONAL_LOCKS in
  // gitSpawn.ts); from 2.55 on they are off for it besides.
  "core.hooksPath=/dev/null",
  "hook.reference-transaction.enabled=false",
  "hook.post-index-change.enabled=false",
  "core.fsmonitor=false",
  // For a git before 2.45, which knows no GIT_NO_LAZY_FETCH: what it fetches a
  // missing object from before any remote, which GIT_ALLOW_PROTOCOL does not
  // hold for.
  "fetch.bundleURI="
];

const ENV = {
  // An object a partial clone lacks is not fetched but missing.
  GIT_NO_LAZY_FETCH: "1",
  // No such protocol: git allows none, whatever `protocol.*` says, and so runs
  // no ssh, proxy, remote helper or credential helper.
  GIT_ALLOW_PROTOCOL: "none"
};

/** `git`, its runs made ones that start no program the repository names, and
 *  fetch nothing. */
export function untrusted(git: GitRunOptions): GitRunOptions {
  return {
    ...git,
    // Not started in the repository: Windows looks for `git` in the folder a
    // program is started in before the PATH, and would take a `git.exe` there.
    startedIn: path.dirname(process.execPath),
    globalArgs: ["-C", git.repoPath, "--no-pager", ...CONFIG.flatMap((one) => ["-c", one])],
    gitEnv: { ...git.gitEnv, ...ENV }
  };
}
