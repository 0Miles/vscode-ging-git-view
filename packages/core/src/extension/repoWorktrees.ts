/* A repository's worktrees, as a host that opens a repository by one of them
 * asks for them (#506): which repository a working tree belongs to, every
 * worktree it has, and whether a listed one is a working tree to show now.
 * The desktop host's Tab is a repository, and its Current repository one of
 * these worktrees (GLOSSARY.md's Tab and Worktree). */

import * as fs from "node:fs";

import type { SimpleGit } from "simple-git";

import { runWithin } from "@ging/core/backend/gitRun";
import { findGitDirs } from "@ging/core/backend/queries/gitDirs";
import { listWorktrees, parseWorktreeList } from "@ging/core/backend/queries/listWorktrees";
import { gitFolderPlaceFor } from "@ging/core/backend/utils/git";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import type { WorktreeEntry } from "@ging/shared/backend/types";

/** How long finding a repository's identity may take: a folder on a network
 *  share gone away must not hold a Tab back for ever. */
const IDENTIFY_TIMEOUT_MS = 5000;

/** The repository a working tree belongs to. */
export type RepoIdentity = {
  /** What tells one repository from another: its common dir (`git rev-parse
   *  --git-common-dir`), resolved to the one spelling the OS gives it, so the
   *  main worktree and every linked one — however each is spelled — answer
   *  the same. */
  key: string;
  /** Its main worktree's folder, as git spells it; null when it has no main
   *  working tree: a bare repository, or a submodule, whose "main worktree"
   *  git lists as its git dir under the superproject's `.git/modules`. */
  main: string | null;
  /** Every worktree it has, the main one first, as git listed them. */
  worktrees: WorktreeEntry[];
};

/** `dir` as the OS spells it, or as given when it cannot be resolved. */
function realpath(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    try {
      return fs.realpathSync(dir);
    } catch {
      return dir;
    }
  }
}

/**
 * The repository the working tree at `folder` belongs to; null when git
 * cannot say within its deadline (not a repository, a folder not there, git
 * failing).
 */
export async function identifyRepository(
  folder: string,
  gitPath: string
): Promise<RepoIdentity | null> {
  const run = { gitPath, repoPath: folder, deadline: Date.now() + IDENTIFY_TIMEOUT_MS };
  const dirs = await findGitDirs(run);
  if (dirs === null) return null;
  const listed = await runWithin(run, run.deadline, ["worktree", "list", "--porcelain"]);
  if (listed?.kind !== "ok" || listed.exitCode !== 0) return null;
  const worktrees = parseWorktreeList(listed.stdout.toString());
  const first = worktrees[0];
  let main = first === undefined || first.bare ? null : first.path;
  // A folder that is there but has no working tree is no main worktree to
  // open (a submodule's git dir). One not there — a disk not mounted now —
  // is still the repository's main worktree.
  if (main !== null && (await gitFolderPlaceFor(main, gitPath)) === "noWorkTree") main = null;
  return { key: realpath(dirs.commonDir), main, worktrees };
}

/** Every worktree of the repository `git` is bound to, the main one first.
 *  Throws when git cannot list them. */
export function loadWorktrees(git: SimpleGit): Promise<WorktreeEntry[]> {
  return listWorktrees(git);
}

/** Why a listed worktree is not one to switch to: it has no working tree
 *  (bare), git would prune it, its folder is not there now, the folder is
 *  there but is no longer the top of a working tree, or it is the top of
 *  another repository's (the folder replaced since it was listed). */
export type WorktreeUnusable =
  | "bare"
  | "prunable"
  | "missing"
  | "notWorkingTree"
  | "otherRepository";

/** Whether `entry`, listed as a worktree of the repository `repository`
 *  (a working tree of it: the one shown now), is a working tree of that
 *  repository to show now; asked of the disk and of git, off the caller's
 *  thread. */
export async function worktreeUnusable(
  entry: WorktreeEntry,
  repository: string,
  gitPath: string
): Promise<WorktreeUnusable | null> {
  if (entry.bare) return "bare";
  if (entry.prunable) return "prunable";
  if (!(await isUsableRepoPathAsync(entry.path))) return "missing";
  if ((await gitFolderPlaceFor(entry.path, gitPath)) !== "workTreeTop") return "notWorkingTree";
  const [its, ours] = await Promise.all(
    [entry.path, repository].map(async (folder) => {
      const dirs = await findGitDirs({ gitPath, repoPath: folder });
      return dirs === null ? null : realpath(dirs.commonDir);
    })
  );
  return its !== null && its === ours ? null : "otherRepository";
}
