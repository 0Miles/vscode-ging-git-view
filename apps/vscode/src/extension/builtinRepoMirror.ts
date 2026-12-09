import { doesPathExist } from "@ging/core/backend/utils/path";

import { RepoManager } from "./repoManager";

/**
 * Mirrors the repositories VS Code's built-in git extension has open into the
 * repo manager, so the graph can switch to any repository the user selects in
 * the Source Control view. It only adds, never removes, to avoid stomping on
 * the manager's own discovery. A repository already known under another
 * spelling (built-in git spells it as git does) is not added again: the
 * manager's `addRepos` checks, all the open repositories in one pass (#435,
 * #521, #622).
 */
export function createBuiltinRepoMirror(
  repoManager: Pick<RepoManager, "addRepos" | "sendRepos">,
  openRepoPaths: () => readonly string[]
) {
  return {
    /** Add every open repository not yet known, and broadcast the set if any was. */
    mirror(): void {
      if (repoManager.addRepos(openRepoPaths())) repoManager.sendRepos();
    },
    /**
     * Add back the open repositories that are still repositories on disk, once
     * the workspace watcher has removed repositories: built-in git reports no
     * change for them, so the mirror alone would not (#521). One whose folder
     * or `.git` entry is gone stays out, though built-in git may not have
     * closed it yet: the mirror never removes, so it would stay for good.
     * Returns whether any was added; broadcasting is the caller's, with its
     * removal.
     */
    async restore(): Promise<boolean> {
      const open = openRepoPaths();
      // A `.git` folder, or the gitlink file of a worktree or submodule.
      const present = await Promise.all(open.map((repo) => doesPathExist(repo + "/.git")));
      return repoManager.addRepos(open.filter((_, i) => present[i]));
    }
  };
}

export type BuiltinRepoMirror = ReturnType<typeof createBuiltinRepoMirror>;
