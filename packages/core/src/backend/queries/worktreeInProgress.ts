import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import type { WorktreeInProgress } from "@ging/shared/backend/types";

import { branchOf, operationIn } from "./operationState";

/* What a linked worktree has in progress (#779), read from the git dir the
 * repository keeps for it (`.git/worktrees/<name>`) rather than by a git run
 * in the worktree: its folder may be gone, or one git will not run in, and
 * `git worktree remove` deletes that git dir all the same. */

async function readTrimmed(file: string): Promise<string | null> {
  try {
    return (await fs.promises.readFile(file, "utf8")).trim();
  } catch {
    return null;
  }
}

const realpath = (folder: string): Promise<string | null> =>
  fs.promises.realpath(folder).catch(() => null);

/**
 * Tells the git dir of each linked worktree of the repository `git` is bound
 * to (in any of its worktrees), by the worktree's folder as git lists it:
 * null for a folder that is no linked worktree of it, or when git cannot say
 * where the repository is. Which folder a git dir is of is read where `git
 * worktree list` reads it, in its `gitdir` file. `realpathOf` reads real paths,
 * those of its other worktrees' folders included.
 */
export async function linkedGitDirs(
  git: SimpleGit,
  realpathOf: (folder: string) => Promise<string | null> = realpath
): Promise<(worktree: string) => Promise<string | null>> {
  const linked: { folder: string; gitDir: string }[] = [];
  try {
    const own = (await git.raw(["rev-parse", "--absolute-git-dir"])).trim();
    // A linked worktree's git dir says where the common one is; the main
    // worktree's is the common one.
    const common = path.resolve(own, (await readTrimmed(path.join(own, "commondir"))) ?? ".");
    const root = path.join(common, "worktrees");
    const names = await fs.promises.readdir(root).catch(() => []);
    await Promise.all(
      names.map(async (name) => {
        const gitDir = path.join(root, name);
        const dotGit = await readTrimmed(path.join(gitDir, "gitdir"));
        // Relative to the git dir, under `worktree.useRelativePaths`.
        if (dotGit) linked.push({ folder: path.dirname(path.resolve(gitDir, dotGit)), gitDir });
      })
    );
  } catch {
    /* git cannot say: none is known */
  }
  return async (worktree) => {
    const asked = path.resolve(worktree);
    const same = linked.find(({ folder }) => folder === asked);
    if (same !== undefined) return same.gitDir;
    // Spelled otherwise than the file does: through a link, say.
    const real = await realpathOf(asked);
    if (real === null) return null;
    const folders = await Promise.all(linked.map(({ folder }) => realpathOf(folder)));
    return linked[folders.indexOf(real)]?.gitDir ?? null;
  };
}

/** Where a rebase (merge or apply backend) keeps the commit holding the
 *  changes `--autostash` set aside, until it is over. Nothing else points to
 *  it: it goes with the git dir. A merge keeps it in `MERGE_AUTOSTASH`. */
const REBASE_AUTOSTASH = [
  path.join("rebase-merge", "autostash"),
  path.join("rebase-apply", "autostash")
];

/** Whether a merge set changes aside in the worktree whose git dir is
 *  `gitDir`. `MERGE_AUTOSTASH` is a ref, which only git reads whatever the
 *  repository keeps its refs in: no file has it in a reftable. git prints
 *  nothing when there is none; when it cannot read that git dir (its `HEAD`
 *  broken, say), the file is all there is to tell by. */
async function hasMergeAutostash(git: SimpleGit, gitDir: string): Promise<boolean> {
  try {
    const args = ["rev-parse", "--quiet", "--verify", "MERGE_AUTOSTASH"];
    return (await git.raw([`--git-dir=${gitDir}`, ...args])).trim() !== "";
  } catch {
    return fs.existsSync(path.join(gitDir, "MERGE_AUTOSTASH"));
  }
}

/** The operation in progress in the worktree whose git dir is `gitDir`, `git`
 *  bound to any worktree of its repository; null with none. A squash merge
 *  leaves no marker but the changes it set aside: with those it is a merge,
 *  until they are put back. */
export async function inProgressIn(
  git: SimpleGit,
  gitDir: string
): Promise<WorktreeInProgress | null> {
  const has = (marker: string) => fs.existsSync(path.join(gitDir, marker));
  const mergeAutostash = await hasMergeAutostash(git, gitDir);
  const operation =
    operationIn(gitDir) ??
    (mergeAutostash ? "merge" : null) ??
    (has("BISECT_LOG") ? "bisect" : null);
  if (operation === null) return null;
  return { operation, autostash: mergeAutostash || REBASE_AUTOSTASH.some(has) };
}

/** The branch a rebase or a bisect in progress took HEAD off, in the worktree
 *  whose git dir is `gitDir` — git lists the worktree as detached meanwhile;
 *  null with neither, or when HEAD was detached before it. */
export async function detachedFromIn(gitDir: string): Promise<string | null> {
  const heads = await Promise.all(
    ["rebase-merge", "rebase-apply"].map((dir) => readTrimmed(path.join(gitDir, dir, "head-name")))
  );
  const rebased = heads.find((head) => head?.startsWith("refs/heads/"));
  if (rebased) return branchOf(rebased);
  // The branch's short name, or the commit HEAD was detached at.
  const start = await readTrimmed(path.join(gitDir, "BISECT_START"));
  return !start || /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(start) ? null : branchOf(start);
}
