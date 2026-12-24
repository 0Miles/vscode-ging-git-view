import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { initialisedIn } from "./worktreeSubmodules";

/* The repositories in a linked worktree's folder that `git worktree list` does
 * not have there (#793): another repository's worktree or clone, or a worktree
 * of its own listed where it was before the outer one was moved. A folder
 * that holds a `.git` is one; these say which of them are its submodules, and
 * which a locked worktree. */

/** Thrown for a folder the disk did not say in time where it is: on a mount
 *  that answers nothing, where any read may wait for good. */
export class NotInTime extends Error {
  constructor(readonly folder: string) {
    super(`no answer in time: ${folder}`);
  }
}

/** The real path of a folder, "/" between folders; null when it is not there.
 *  Rejects with `NotInTime` rather than wait for good. What a `.git` or git's
 *  config names may be on any disk, so everything here asks this of a folder
 *  before it reads in it. */
export type RealpathInTime = (folder: string) => Promise<string | null>;

async function readTrimmed(file: string): Promise<string | null> {
  try {
    return (await fs.promises.readFile(file, "utf8")).trim();
  } catch {
    return null;
  }
}

const exists = (file: string): Promise<boolean> =>
  fs.promises.lstat(file).then(
    () => true,
    () => false
  );

/** Whether `a` and `b` are one folder, however each is spelled. */
async function sameFolder(a: string, b: string, realpath: RealpathInTime): Promise<boolean> {
  if (a === b) return true;
  const [realA, realB] = await Promise.all([realpath(a), realpath(b)]);
  return realA !== null && realA === realB;
}

/** The git dir of the repository at `folder`: its `.git`, or the one that
 *  names, which may not be there, and whether it does by a relative path; null
 *  when it names none. */
async function namedGitDir(
  folder: string,
  realpath: RealpathInTime
): Promise<{ gitDir: string; relative: boolean } | null> {
  const dotGit = path.join(folder, ".git");
  // Asked of it, not of its folder: it may be a link to another disk.
  if ((await realpath(dotGit)) === null) return null;
  const stat = await fs.promises.stat(dotGit).catch(() => null);
  if (stat?.isDirectory() === true) return { gitDir: dotGit, relative: false };
  if (stat?.isFile() !== true) return null;
  const named = /^gitdir: ([^]+)$/.exec((await readTrimmed(dotGit)) ?? "")?.[1];
  if (named === undefined) return null;
  return { gitDir: path.resolve(folder, named), relative: !path.isAbsolute(named) };
}

/** Whether a repository is a locked worktree; "unknown" when it is a worktree
 *  whose repository cannot be asked. */
export type WorktreeLock = "locked" | "open" | "unknown";

/**
 * Whether the repository at `folder`, in the linked worktree `root` whose git
 * dir is `rootGitDir`, is a locked worktree.
 *
 * Its git dir says, when it is where `folder` names it. It may not be: a
 * relative path breaks as `root` is moved. The worktree `root`'s repository
 * has by the same name is then taken for it when it is not where that one has
 * it: locked, or listed at the same place in a folder that `root` was. Else it
 * is known not to be locked only when its repository is there without it, as
 * git prunes no locked worktree — by a relative path, which may lead to
 * another repository now, only when that is `root`'s own.
 *
 * Rejects with `NotInTime` when a disk it has to ask does not answer.
 */
export async function lockOf(
  folder: string,
  root: string,
  rootGitDir: string | null,
  realpath: RealpathInTime
): Promise<WorktreeLock> {
  const named = await namedGitDir(folder, realpath);
  if (named === null) return "open";
  const { gitDir, relative } = named;
  if ((await realpath(gitDir)) !== null) {
    return (await exists(path.join(gitDir, "locked"))) ? "locked" : "open";
  }
  // No linked worktree's: nothing locks it.
  if (path.basename(path.dirname(gitDir)) !== "worktrees") return "open";
  if (rootGitDir !== null) {
    const own = path.join(path.dirname(rootGitDir), path.basename(gitDir));
    const dotGit = await readTrimmed(path.join(own, "gitdir"));
    const listed = dotGit === null ? null : path.dirname(path.resolve(own, dotGit));
    // Something else may be where it is listed: a clone put there since.
    const there = listed === null ? null : await namedGitDir(listed, realpath);
    if (listed !== null && !(there !== null && (await sameFolder(there.gitDir, own, realpath)))) {
      if (await exists(path.join(own, "locked"))) return "locked";
      if (listed.endsWith(path.sep + path.relative(root, folder))) return "open";
    }
  }
  const common = path.dirname(path.dirname(gitDir));
  const asked = relative
    ? rootGitDir !== null &&
      (await sameFolder(common, path.dirname(path.dirname(rootGitDir)), realpath))
    : (await realpath(common)) !== null && (await exists(path.join(common, "HEAD")));
  return asked ? "open" : "unknown";
}

/**
 * Whether the repository at `repo` is a submodule of the working tree whose git
 * dir is `gitDir`, by where its own is: what tells one that a checkout of a
 * branch without it left in the folder, no longer in the index. A worktree
 * added to a submodule keeps its git dir in there too, and a copy of a
 * submodule's folder names the same one: neither is it.
 */
async function hasGitDirIn(
  git: SimpleGit,
  gitDir: string,
  repo: string,
  realpath: RealpathInTime
): Promise<boolean> {
  const named = await namedGitDir(repo, realpath);
  const [own, modules] = await Promise.all([
    named === null ? null : realpath(named.gitDir),
    realpath(path.join(gitDir, "modules"))
  ]);
  if (own === null || modules === null || !own.startsWith(`${modules}/`)) return false;
  if (await exists(path.join(own, "commondir"))) return false;
  try {
    const at = (await git.raw([`--git-dir=${own}`, "config", "core.worktree"])).trim();
    return at !== "" && (await sameFolder(path.resolve(own, at), repo, realpath));
  } catch {
    // Not set, or a folder that does not answer in time: not this one, which did.
    return false;
  }
}

/** `gitPath` as a disk that takes names apart by neither case nor composed
 *  letters has it. */
const folded = (gitPath: string) => gitPath.normalize("NFC").toLowerCase();

/**
 * Those of `repos` — folders in the working tree `root` that hold a `.git` —
 * that are not submodules initialised in it, whether its index has them still
 * or not, nor in one of those, however deep. `gitDir` is `root`'s; `git` is
 * bound to a repository outside it. With no `gitDir` none is taken for a
 * submodule. Git is run for `root` and its submodules only, not in the repositories
 * returned. Rejects with `NotInTime` when the disk of a git dir does not
 * answer.
 */
export async function withoutSubmodules(
  git: SimpleGit,
  gitDir: string | null,
  root: string,
  repos: readonly string[],
  realpath: RealpathInTime
): Promise<string[]> {
  if (gitDir === null || repos.length === 0) return [...repos];
  let index = "";
  try {
    // The working tree told: a submodule's git dir names one by a path that is
    // wrong once the folder was moved.
    const at = [`--git-dir=${gitDir}`, `--work-tree=${root}`];
    index = await git.raw([...at, "ls-files", "--stage", "-z"]);
  } catch {
    /* none is known to be one by the index */
  }
  const named = repos.map((repo) => ({
    repo,
    at: path.relative(root, repo).split(path.sep).join("/")
  }));
  const indexed = initialisedIn(index, root).flatMap(
    (sub) =>
      // Spelled otherwise than on the disk only when none is spelled so.
      named.find(({ at }) => at === sub) ?? named.find(({ at }) => folded(at) === folded(sub)) ?? []
  );
  const left = await Promise.all(
    named.map(
      async (one) => (await hasGitDirIn(git, gitDir, one.repo, realpath)) && !indexed.includes(one)
    )
  );
  const submodules = [...indexed, ...named.filter((_, i) => left[i])];
  const inOne = (repo: string) =>
    submodules.find((sub) => repo === sub.repo || repo.startsWith(sub.repo + path.sep));
  const theirs = await Promise.all(
    submodules.map(async ({ repo: sub }) =>
      withoutSubmodules(
        git,
        (await namedGitDir(sub, realpath))?.gitDir ?? null,
        sub,
        repos.filter((repo) => repo !== sub && inOne(repo)?.repo === sub),
        realpath
      )
    )
  );
  return [...repos.filter((repo) => inOne(repo) === undefined), ...theirs.flat()].toSorted();
}
