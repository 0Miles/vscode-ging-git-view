/* What a watch on a repository's folder does not reach of its git metadata:
 * a linked worktree keeps its HEAD and reflog in `<commonDir>/worktrees/<name>`
 * and shares the branches of the common dir, a submodule keeps all of it in
 * its superproject's `.git/modules/<name>` (#514). */

import * as fs from "node:fs";
import * as path from "node:path";

import {
  findGitDirs,
  type GitDirs,
  gitDirWatchPaths,
  type WatchPath
} from "@ging/core/backend/queries/gitDirs";

/** Whether `inner` is `outer` or inside it. */
function within(outer: string, inner: string): boolean {
  const relative = path.relative(outer, inner);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * What to watch of `dirs` that a recursive watch on `repo` does not reach:
 * `gitDirWatchPaths` — HEAD and its reflog in the git dir, the branches in
 * the common dir — and the common dir's `worktrees`: its entries, which come
 * and go with the worktrees (the Worktrees view, #503), and each one's HEAD,
 * which another worktree's checkout writes and nothing else (#625; the same
 * reach ADR-0030's #507 addendum gives a main worktree's watch, not the other
 * worktrees' index or reflog). `glob` is a name in `base`, `*` any name in it,
 * `*` followed by `/` and a name that name in any folder in it, `**` anything
 * under it. Nothing for a plain repository, whose git dir is inside its
 * folder.
 */
export function watchPathsOutside(repo: string, dirs: GitDirs): WatchPath[] {
  const worktrees = path.join(dirs.commonDir, "worktrees");
  return [
    ...gitDirWatchPaths(dirs),
    { base: worktrees, glob: "*" },
    { base: worktrees, glob: "*/HEAD" }
  ].filter(({ base }) => !within(repo, base));
}

/**
 * `watchPathsOutside` for `repo` as it is on disk; none when git cannot say
 * where its git dirs are. A plain repository's `.git` folder is its git dir
 * and its common dir, so git is not asked; a `.git` file — a linked worktree,
 * a submodule — only points elsewhere, so git is asked where
 * (`findGitDirs`). Looked at off the main thread: a network share that does
 * not answer would freeze every window (ADR-0027's #394 addendum).
 */
export function findWatchPathsOutside(git: {
  gitPath: () => string;
  gitEnv?: NodeJS.ProcessEnv;
}): (repo: string) => Promise<WatchPath[]> {
  return async (repo) => {
    const dotGit = path.join(repo, ".git");
    const stat = await fs.promises.stat(dotGit).catch(() => null);
    if (stat?.isDirectory() === true) return [];
    const dirs = await findGitDirs({ gitPath: git.gitPath(), repoPath: repo, gitEnv: git.gitEnv });
    return dirs === null ? [] : watchPathsOutside(repo, dirs);
  };
}
