import { doesPathExist } from "@ging/core/backend/utils/path";

import { RepoManager } from "./repoManager";

/**
 * Mirrors the repositories VS Code's built-in git extension has open into the
 * repo manager, so the graph can switch to any repository the user selects in
 * the Source Control view. It only adds, never removes, to avoid stomping on
 * the manager's own discovery. A repository already known under another
 * spelling (built-in git spells it as git does) is not added again: the
 * manager's `addRepo` checks (#435, #521).
 */
export function createBuiltinRepoMirror(
  repoManager: Pick<RepoManager, "addRepo" | "sendRepos">,
  openRepoPaths: () => readonly string[]
) {
  /** Whether each repository built-in git has open had a `.git` in its
   *  folder when the mirror first saw it open, known or not (#623, review
   *  F1): one with none is a working tree that a Git folder elsewhere names
   *  as its `core.worktree`. Git run in one finds no repository, so what was
   *  so then is all there is to go by. Kept while it stays open; a look that
   *  never answers holds up only `restore`s while it is open (review F2). */
  const hadDotGit = new Map<string, Promise<boolean>>();

  function addAll(paths: readonly string[]): boolean {
    let added = false;
    for (const repo of paths) if (repoManager.addRepo(repo)) added = true;
    return added;
  }

  return {
    /** Add every open repository not yet known, and broadcast the set if any
     *  was; each one seen open for the first time is remembered with or
     *  without its `.git`. */
    mirror(): void {
      const open = openRepoPaths();
      for (const repo of hadDotGit.keys()) if (!open.includes(repo)) hadDotGit.delete(repo);
      for (const repo of open) {
        if (!hadDotGit.has(repo)) hadDotGit.set(repo, doesPathExist(repo + "/.git"));
      }
      if (addAll(open)) repoManager.sendRepos();
    },
    /**
     * Add back the open repositories that are still repositories on disk, once
     * the workspace watcher has removed repositories: built-in git reports no
     * change for them, so the mirror alone would not (#521). One whose folder
     * or `.git` entry is gone stays out, though built-in git may not have
     * closed it yet: the mirror never removes, so it would stay for good. One
     * the mirror first saw open with no `.git` in its folder comes back while
     * its folder is there (#623).
     * Returns whether any was added; broadcasting is the caller's, with its
     * removal.
     */
    async restore(): Promise<boolean> {
      const open = openRepoPaths();
      // A `.git` folder, or the gitlink file of a worktree or submodule; only
      // the folder, for one seen open with none.
      const present = await Promise.all(
        open.map(async (repo) =>
          doesPathExist((await (hadDotGit.get(repo) ?? true)) ? repo + "/.git" : repo)
        )
      );
      return addAll(open.filter((_, i) => present[i]));
    }
  };
}

export type BuiltinRepoMirror = ReturnType<typeof createBuiltinRepoMirror>;
