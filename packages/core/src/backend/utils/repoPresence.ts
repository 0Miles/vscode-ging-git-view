import * as fs from "node:fs";
import * as path from "node:path";

import { spawnGit } from "@ging/core/backend/gitSpawn";

/**
 * Whether a known repository is still one (#523): a repository; certainly no
 * repository — git ran and said so; or unknown, `why` saying what kept it
 * from being told. A host drops a known repository on `notRepo` alone.
 */
export type RepoPresence =
  | { kind: "repo" }
  | { kind: "notRepo" }
  | { kind: "unknown"; why: string };

/** The looks at the disk `repoPresence` takes, `fs.promises` unless a test
 *  hands it one that never answers (#621). */
export type PresenceDisk = {
  stat(p: string): Promise<{ isFile(): boolean; isDirectory(): boolean }>;
  readFile(p: string, encoding: "utf8"): Promise<string>;
  readdir(p: string): Promise<string[]>;
};

/** How long git may take to answer before the answer is unknown: a network
 *  share gone away may hold it. As long for the looks at the disk taken
 *  before git is asked and after it answers, each time (#621): a stat on a
 *  hard-mounted share gone away never answers at all. */
const ANSWER_WITHIN_MS = 15_000;

/** `p` spelled with forward slashes, as git spells a path. */
const slashed = (p: string) => p.replace(/\\/g, "/");

/** `disk`, each look through it remembered as `at` while it is under way. */
type Looking = PresenceDisk & { at: string };

/**
 * What `looks` finds on `disk` for `repo`, or why not when it took longer
 * than `ANSWER_WITHIN_MS`: which look was then under way. The look still
 * under way is left to answer, or not, to no one.
 */
function lookedInTime(
  repo: string,
  disk: PresenceDisk,
  looks: (look: Looking) => Promise<string | null>
): Promise<string | null> {
  const look: Looking = {
    at: repo,
    stat: (p) => ((look.at = p), disk.stat(p)),
    readFile: (p, encoding) => ((look.at = p), disk.readFile(p, encoding)),
    readdir: (p) => ((look.at = p), disk.readdir(p))
  };
  let late: NodeJS.Timeout | undefined;
  const timeUp = new Promise<string>((resolve) => {
    late = setTimeout(
      () => resolve(`looking at ${slashed(look.at)} for ${repo} did not answer in time`),
      ANSWER_WITHIN_MS
    );
  });
  return Promise.race([looks(look), timeUp]).finally(() => clearTimeout(late));
}

/** Why `repo` cannot be told now, when its folder is not there. */
async function folderNotThere(repo: string, look: Looking): Promise<string | null> {
  // Any stat that fails cannot tell a folder deleted from one on a disk not
  // mounted.
  const isFolder = await look.stat(repo).then(
    (stat) => stat.isDirectory(),
    () => false
  );
  return isFolder ? null : `${repo}'s folder is not there now`;
}

/** Whether `p` can be looked at now: a stat that fails for any reason cannot
 *  tell a folder deleted from one on a disk not mounted. */
const reachable = (p: string, look: Looking) =>
  look.stat(p).then(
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
async function unreachableGitDir(repo: string, look: Looking): Promise<string | null> {
  const dotGit = path.join(repo, ".git");
  let gitFile: string;
  try {
    const stat = await look.stat(dotGit);
    if (!stat.isFile()) return null;
    gitFile = await look.readFile(dotGit, "utf8");
  } catch (e) {
    // No `.git` at all is git's to judge; anything else stopped the look.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return `${repo}'s .git cannot be read now (${String(e)})`;
  }
  const named = /^gitdir:\s*(.+?)\s*$/m.exec(gitFile)?.[1];
  // Not a gitdir file: git's to judge.
  if (named === undefined) return null;
  const gitDir = path.resolve(repo, named);
  if (!(await reachable(gitDir, look))) {
    return `${repo}'s Git folder ${slashed(gitDir)} cannot be reached now`;
  }
  let common: string;
  try {
    common = (await look.readFile(path.join(gitDir, "commondir"), "utf8")).trim();
  } catch {
    // A submodule's Git folder names no common dir: it is its own.
    return null;
  }
  const commonDir = path.resolve(gitDir, common);
  if (!(await reachable(commonDir, look))) {
    return `${repo}'s main repository ${slashed(commonDir)} cannot be reached now`;
  }
  return null;
}

/**
 * Why git's "not a git repository" for `repo` may be the disk's, not the
 * repository's (#623): its folder empty — a mount point with no disk mounted
 * cannot be told from a folder with nothing in it (#454) — or its `.git`
 * there but not to be read now (`EACCES`), which git cannot tell from none.
 * Null when neither is so, and git is believed.
 */
async function notRepoMayBeTheDisks(repo: string, look: Looking): Promise<string | null> {
  let entries: string[];
  try {
    entries = await look.readdir(repo);
  } catch (e) {
    return `${repo}'s folder cannot be read now (${String(e)})`;
  }
  if (entries.length === 0) {
    return `${repo}'s folder is empty: a disk not mounted cannot be told from a folder with nothing in it`;
  }
  const dotGit = path.join(repo, ".git");
  try {
    const stat = await look.stat(dotGit);
    if (stat.isDirectory()) await look.readdir(dotGit);
    else await look.readFile(dotGit, "utf8");
  } catch (e) {
    // No `.git` at all: git is right.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return `${repo}'s .git cannot be read now (${String(e)})`;
  }
  return null;
}

/**
 * Whether `repo`, a known repository, is still one (`RepoPresence`), as git
 * at `gitPath` says, the disk looked at through `disk`.
 *
 * Certainly no repository only when git ran and ended with exit 128 saying
 * "not a git repository", and the disk does not explain it
 * (`notRepoMayBeTheDisks`). Everything else that is not a repository found
 * is unknown: its folder not there (a disk not mounted cannot be told from a
 * folder deleted), or empty, or its `.git` not to be read now; a linked
 * worktree's main repository not there either (`unreachableGitDir`); a look
 * at the disk that does not answer in time (#621); git that cannot start (a
 * wrong git path, `ENOENT`, `EBUSY`, `EMFILE`), that refuses the repository
 * for its owner ("dubious ownership"), that ends any other way, or that does
 * not answer in time.
 * Unlike `isGitRepository`, whose callers take every failure as no
 * repository.
 */
export async function repoPresence(
  repo: string,
  gitPath: string,
  disk: PresenceDisk = fs.promises
): Promise<RepoPresence> {
  const before = await lookedInTime(
    repo,
    disk,
    async (look) => (await folderNotThere(repo, look)) ?? unreachableGitDir(repo, look)
  );
  if (before !== null) return { kind: "unknown", why: before };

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
    const after = await lookedInTime(repo, disk, (look) => notRepoMayBeTheDisks(repo, look));
    return after === null ? { kind: "notRepo" } : { kind: "unknown", why: after };
  }
  const said = ran.stderr.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  return {
    kind: "unknown",
    why: `git could not say whether ${repo} is a repository (exit ${ran.exitCode}): ${said.trim()}`
  };
}
