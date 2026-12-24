import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { initialisedIn } from "./worktreeSubmodules";

/* The repositories in a linked worktree's folder that `git worktree list` does
 * not have there (#793): another repository's worktree or clone, or a worktree
 * of its own listed where it was before the outer one was moved. A folder
 * that holds a `.git` is one; these say which of them are its submodules, and
 * which a locked worktree. */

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

/** The git dir of the repository at `folder`: its `.git`, or the one that
 *  names, which may not be there; null when it names none. */
export async function gitDirOf(folder: string): Promise<string | null> {
  const dotGit = path.join(folder, ".git");
  const stat = await fs.promises.stat(dotGit).catch(() => null);
  if (stat?.isDirectory() === true) return dotGit;
  if (stat?.isFile() !== true) return null;
  const named = /^gitdir: ([^]+)$/.exec((await readTrimmed(dotGit)) ?? "");
  return named === null ? null : path.resolve(folder, named[1]);
}

/**
 * Whether the git dir `gitDir` is of a locked worktree. `beside` is the git dir
 * of a linked worktree of the repository asked for. A `gitDir` that is not
 * there tells nothing by itself: a relative path, broken as the folder it is
 * read from was moved. It is then taken for the worktree of that repository by
 * the same name, when that one is not where the repository has it either.
 */
export async function isLockedGitDir(gitDir: string, beside: string | null): Promise<boolean> {
  if (await exists(gitDir)) return exists(path.join(gitDir, "locked"));
  if (beside === null || path.basename(path.dirname(gitDir)) !== "worktrees") return false;
  const own = path.join(path.dirname(beside), path.basename(gitDir));
  const dotGit = await readTrimmed(path.join(own, "gitdir"));
  if (dotGit === null || (await exists(path.resolve(own, dotGit)))) return false;
  return exists(path.join(own, "locked"));
}

/** `gitPath` as a disk that takes names apart by neither case nor composed
 *  letters has it. */
const folded = (gitPath: string) => gitPath.normalize("NFC").toLowerCase();

/**
 * Those of `repos` — folders in the working tree `root` that hold a `.git` —
 * that are not submodules initialised in it, nor in one of those, however
 * deep. `gitDir` is `root`'s; `git` is bound to a repository outside it. With
 * no `gitDir`, or an index git cannot read, none is taken for a submodule.
 * Git is run for `root` and its submodules only, not in the repositories
 * returned.
 */
export async function withoutSubmodules(
  git: SimpleGit,
  gitDir: string | null,
  root: string,
  repos: readonly string[]
): Promise<string[]> {
  if (gitDir === null || repos.length === 0) return [...repos];
  let index = "";
  try {
    // The working tree told: a submodule's git dir names one by a path that is
    // wrong once the folder was moved.
    const at = [`--git-dir=${gitDir}`, `--work-tree=${root}`];
    index = await git.raw([...at, "ls-files", "--stage", "-z"]);
  } catch {
    /* none is known to be a submodule */
  }
  const named = repos.map((repo) => ({
    repo,
    at: path.relative(root, repo).split(path.sep).join("/")
  }));
  const submodules = initialisedIn(index, root).flatMap(
    (sub) =>
      // Spelled otherwise than on the disk only when none is spelled so.
      named.find(({ at }) => at === sub) ?? named.find(({ at }) => folded(at) === folded(sub)) ?? []
  );
  const inOne = (repo: string) =>
    submodules.find((sub) => repo === sub.repo || repo.startsWith(sub.repo + path.sep));
  const theirs = await Promise.all(
    submodules.map(async ({ repo: sub }) =>
      withoutSubmodules(
        git,
        await gitDirOf(sub),
        sub,
        repos.filter((repo) => repo !== sub && inOne(repo)?.repo === sub)
      )
    )
  );
  return [...repos.filter((repo) => inOne(repo) === undefined), ...theirs.flat()].toSorted();
}
