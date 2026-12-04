import * as fs from "node:fs";
import * as path from "node:path";

import { spawnGit } from "@ging/core/backend/gitSpawn";

import { isUsableRepoPathAsync } from "./repoPath";

/**
 * Whether a known repository is still one (#523): a repository; certainly no
 * repository — git ran and said so; or unknown, `why` saying what kept it
 * from being told. A host drops a known repository on `notRepo` alone.
 */
export type RepoPresence =
  | { kind: "repo" }
  | { kind: "notRepo" }
  | { kind: "unknown"; why: string };

/** How long git may take to answer before the answer is unknown: a network
 *  share gone away may hold it. */
const ANSWER_WITHIN_MS = 15_000;

/** `p` spelled with forward slashes, as git spells a path. */
const slashed = (p: string) => p.replace(/\\/g, "/");

/** Whether `p` can be looked at now: a stat that fails for any reason cannot
 *  tell a folder deleted from one on a disk not mounted. */
const reachable = (p: string) =>
  fs.promises.stat(p).then(
    () => true,
    () => false
  );

/**
 * Why `repo` cannot be asked of git now, when it is a linked worktree (or a
 * submodule) — its `.git` a file naming the Git folder elsewhere — and that
 * folder, or the common dir it names, cannot be reached: the main repository
 * on a disk not mounted, say. Git itself then says "not a git repository",
 * which is not so. Null when nothing of that keeps it from asking.
 */
async function unreachableGitDir(repo: string): Promise<string | null> {
  const dotGit = path.join(repo, ".git");
  let gitFile: string;
  try {
    const stat = await fs.promises.stat(dotGit);
    if (!stat.isFile()) return null;
    gitFile = await fs.promises.readFile(dotGit, "utf8");
  } catch (e) {
    // No `.git` at all is git's to judge; anything else stopped the look.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return `${repo}'s .git cannot be read now (${String(e)})`;
  }
  const named = /^gitdir:\s*(.+?)\s*$/m.exec(gitFile)?.[1];
  // Not a gitdir file: git's to judge.
  if (named === undefined) return null;
  const gitDir = path.resolve(repo, named);
  if (!(await reachable(gitDir))) {
    return `${repo}'s Git folder ${slashed(gitDir)} cannot be reached now`;
  }
  let common: string;
  try {
    common = (await fs.promises.readFile(path.join(gitDir, "commondir"), "utf8")).trim();
  } catch {
    // A submodule's Git folder names no common dir: it is its own.
    return null;
  }
  const commonDir = path.resolve(gitDir, common);
  if (!(await reachable(commonDir))) {
    return `${repo}'s main repository ${slashed(commonDir)} cannot be reached now`;
  }
  return null;
}

/**
 * Whether `repo`, a known repository, is still one (`RepoPresence`), as git
 * at `gitPath` says.
 *
 * Certainly no repository only when git ran and ended with exit 128 saying
 * "not a git repository". Everything else that is not a repository found is
 * unknown: its folder not there (a disk not mounted cannot be told from a
 * folder deleted), a linked worktree's main repository not there either
 * (`unreachableGitDir`), git that cannot start (a wrong git path, `ENOENT`,
 * `EBUSY`, `EMFILE`), that refuses the repository for its owner ("dubious
 * ownership"), that ends any other way, or that does not answer in time.
 * Unlike `isGitRepository`, whose callers take every failure as no
 * repository.
 */
export async function repoPresence(repo: string, gitPath: string): Promise<RepoPresence> {
  if (!(await isUsableRepoPathAsync(repo))) {
    return { kind: "unknown", why: `${repo}'s folder is not there now` };
  }
  const unreachable = await unreachableGitDir(repo);
  if (unreachable !== null) return { kind: "unknown", why: unreachable };

  // `spawnGit` reports most git that cannot start as `error`, but rejects for
  // some: Node throws from `spawn` itself for `ENOTDIR` and `EBUSY`, and
  // hands back a child with no pipes for `EMFILE` (#523 review). Either way
  // git could not be asked.
  const ran = await spawnGit({
    gitPath,
    cwd: repo,
    args: ["rev-parse", "--is-inside-work-tree"],
    timeoutMs: ANSWER_WITHIN_MS
  }).catch((error: unknown) => ({ kind: "error" as const, error }));
  if (ran.kind === "error") {
    return { kind: "unknown", why: `git could not be run for ${repo}: ${String(ran.error)}` };
  }
  if (ran.kind !== "ok") {
    return {
      kind: "unknown",
      why: `git could not say whether ${repo} is a repository: it did not answer in time`
    };
  }
  // Exit 0: git found a repository, a working tree of it or not.
  if (ran.exitCode === 0) return { kind: "repo" };
  const refusedOwner = /dubious ownership|unsafe repository/i.test(ran.stderr);
  if (ran.exitCode === 128 && !refusedOwner && /not a git repository/i.test(ran.stderr)) {
    return { kind: "notRepo" };
  }
  const said = ran.stderr.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  return {
    kind: "unknown",
    why: `git could not say whether ${repo} is a repository (exit ${ran.exitCode}): ${said.trim()}`
  };
}
