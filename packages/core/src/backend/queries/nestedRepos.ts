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

/** `read`, or null when nothing is there. Any other failure — a file or folder
 *  that may not be read — is thrown: what it holds is not known. */
async function unlessGone<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (e: unknown) {
    const { code } = e as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw e;
  }
}

const readTrimmed = async (file: string): Promise<string | null> =>
  (await unlessGone(fs.promises.readFile(file, "utf8")))?.trim() ?? null;

const exists = async (file: string): Promise<boolean> =>
  (await unlessGone(fs.promises.lstat(file))) !== null;

/** What `asked` comes to, or `otherwise` when it cannot be read; a disk that
 *  does not answer in time is still thrown. */
const orUnread = <T, U>(asked: Promise<T>, otherwise: U): Promise<T | U> =>
  asked.catch((e: unknown) => {
    if (e instanceof NotInTime) throw e;
    return otherwise;
  });

/** Whether `a` and `b` are one folder, however each is spelled. */
async function sameFolder(a: string, b: string, realpath: RealpathInTime): Promise<boolean> {
  if (a === b) return true;
  const [realA, realB] = await Promise.all([realpath(a), realpath(b)]);
  return realA !== null && realA === realB;
}

/** The git dir of the repository at `folder`: its `.git`, or the one that
 *  names, which may not be there, with the path as it has it; null when it
 *  names none. Rejects when its `.git` cannot be read. */
async function namedGitDir(
  folder: string,
  realpath: RealpathInTime
): Promise<{ gitDir: string; named: string } | null> {
  const dotGit = path.join(folder, ".git");
  // Asked of it, not of its folder: it may be a link to another disk.
  await realpath(dotGit);
  const stat = await unlessGone(fs.promises.stat(dotGit));
  if (stat?.isDirectory() === true) return { gitDir: dotGit, named: dotGit };
  if (stat?.isFile() !== true) return null;
  const named = /^gitdir: ([^]+)$/.exec((await readTrimmed(dotGit)) ?? "")?.[1];
  return named === undefined ? null : { gitDir: path.resolve(folder, named), named };
}

/** The folder a linked worktree's git dir says it is of; null when it says
 *  none, or is not there. */
async function listedAt(gitDir: string): Promise<string | null> {
  const dotGit = await readTrimmed(path.join(gitDir, "gitdir"));
  // Relative to the git dir, under `worktree.useRelativePaths`.
  return dotGit ? path.dirname(path.resolve(gitDir, dotGit)) : null;
}

/** Whether the repository at `folder` has the git dir `gitDir`. */
async function hasGitDir(
  folder: string,
  gitDir: string,
  realpath: RealpathInTime
): Promise<boolean> {
  const named = await namedGitDir(folder, realpath);
  return named !== null && (await sameFolder(named.gitDir, gitDir, realpath));
}

/** Whether a repository is a locked worktree; "unknown" when it is a worktree
 *  whose repository cannot be asked, or may not be the one asked. */
export type WorktreeLock = "locked" | "open" | "unknown";

/**
 * Whether the repository at `folder`, in the linked worktree `root` whose git
 * dir is `rootGitDir`, is a locked worktree. "open" is said only of one known
 * to be: `folder` may name the git dir of another worktree, or one that is not
 * there. A relative path leads elsewhere once `root` is moved, to another
 * repository maybe, and a repository may stand where another was.
 *
 * - The git dir named is its own when it lists `folder`; when it lists a place
 *   that worktree is not at any more, only if named by an absolute path.
 * - Else the worktree of `root`'s repository by the same name may be it, when
 *   not where that one lists it: locked, it is taken for it; not locked, only
 *   if `folder` is as deep in that place as in `root` and its relative path
 *   leads from there to that worktree's git dir.
 * - Named by an absolute path in `root`'s repository, which has none by that
 *   name, it was pruned, as git does to no locked one.
 *
 * Rejects with `NotInTime` when a disk it has to ask does not answer.
 */
export const lockOf = (
  folder: string,
  root: string,
  rootGitDir: string | null,
  realpath: RealpathInTime
): Promise<WorktreeLock> =>
  orUnread(readLock(folder, root, rootGitDir, realpath), "unknown" as const);

async function readLock(
  folder: string,
  root: string,
  rootGitDir: string | null,
  realpath: RealpathInTime
): Promise<WorktreeLock> {
  const dotGit = await namedGitDir(folder, realpath);
  if (dotGit === null) return "open";
  const { gitDir, named } = dotGit;
  const relative = !path.isAbsolute(named);
  // Before it is read in: it may be on a disk that does not answer.
  await realpath(gitDir);
  if (await exists(path.join(gitDir, "locked"))) return "locked";
  // No linked worktree's, but a repository's own: nothing locks it.
  const worktrees = path.dirname(gitDir);
  if (
    path.basename(worktrees) !== "worktrees" ||
    gitDir === path.join(folder, ".git") ||
    (await exists(path.join(gitDir, "objects")))
  ) {
    return "open";
  }
  const listed = await listedAt(gitDir);
  if (listed !== null) {
    if (await sameFolder(listed, folder, realpath)) return "open";
    if (!relative && !(await hasGitDir(listed, gitDir, realpath))) return "open";
  }
  if (rootGitDir === null) return "unknown";
  const own = path.join(path.dirname(rootGitDir), path.basename(gitDir));
  const ownAt = await listedAt(own);
  // Something else may be where it is listed: a clone put there since.
  if (ownAt !== null && !(await hasGitDir(ownAt, own, realpath))) {
    if (await exists(path.join(own, "locked"))) return "locked";
    const samePlace = ownAt.endsWith(path.sep + path.relative(root, folder));
    if (relative && samePlace && (await sameFolder(path.resolve(ownAt, named), own, realpath))) {
      return "open";
    }
  }
  const pruned =
    !relative &&
    !(await exists(gitDir)) &&
    (await sameFolder(worktrees, path.dirname(rootGitDir), realpath));
  return pruned ? "open" : "unknown";
}

/** Whether a commit of the repository whose git dir is `gitDir` has a submodule
 *  at `at`, or had one: in the ones its refs, its `HEAD` and their logs lead to. */
async function hadSubmoduleAt(git: SimpleGit, gitDir: string, at: string): Promise<boolean> {
  const reached = ["--all", "--reflog"];
  const shown = ["--format=", "--raw", "--no-renames", "--diff-filter=ADT"];
  const inRepo = ["-c", "log.showRoot=true", `--git-dir=${gitDir}`];
  const log = await git.raw([...inRepo, "log", ...reached, ...shown, "--", `:(top,literal)${at}`]);
  return /^:(?:160000 |\d+ 160000 )/m.test(log);
}

/**
 * Whether the repository at `repo` is a submodule of the working tree whose git
 * dir is `gitDir`, by where its own is: what tells one that a checkout of a
 * branch without it left in the folder, no longer in the index. A worktree
 * added to a submodule keeps its git dir in there too, and a copy of a
 * submodule's folder names the same one: neither is it. One left where another
 * branch has it, checked out elsewhere since, is not where that git dir says
 * either: a commit has it at `at`, its place in the working tree.
 */
async function hasGitDirIn(
  git: SimpleGit,
  gitDir: string,
  { repo, at }: { repo: string; at: string },
  realpath: RealpathInTime
): Promise<boolean> {
  const named = await orUnread(namedGitDir(repo, realpath), null);
  const [own, modules] = await Promise.all([
    named === null ? null : realpath(named.gitDir),
    realpath(path.join(gitDir, "modules"))
  ]);
  if (own === null || modules === null || !own.startsWith(`${modules}/`)) return false;
  try {
    if (await exists(path.join(own, "commondir"))) return false;
    const tree = (await git.raw([`--git-dir=${own}`, "config", "core.worktree"])).trim();
    if (tree === "") return false;
    if (await sameFolder(path.resolve(own, tree), repo, realpath)) return true;
    return await hadSubmoduleAt(git, gitDir, at);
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
      async (one) => !indexed.includes(one) && (await hasGitDirIn(git, gitDir, one, realpath))
    )
  );
  const submodules = [...indexed, ...named.filter((_, i) => left[i])];
  const inOne = (repo: string) =>
    submodules.find((sub) => repo === sub.repo || repo.startsWith(sub.repo + path.sep));
  const theirs = await Promise.all(
    submodules.map(async ({ repo: sub }) =>
      withoutSubmodules(
        git,
        (await orUnread(namedGitDir(sub, realpath), null))?.gitDir ?? null,
        sub,
        repos.filter((repo) => repo !== sub && inOne(repo)?.repo === sub),
        realpath
      )
    )
  );
  return [...repos.filter((repo) => inOne(repo) === undefined), ...theirs.flat()].toSorted();
}
