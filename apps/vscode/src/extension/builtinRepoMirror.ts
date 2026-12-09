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
  /** The repositories the mirror added whose folder had no `.git` then: a
   *  working tree that a Git folder elsewhere names as its `core.worktree`
   *  (#623). Git run in one finds no repository, so what was so when it was
   *  added is all there is to go by. */
  const withoutDotGit = new Set<string>();
  /** The looks at whether the repositories added had a `.git`, under way. */
  let recording: Promise<unknown> = Promise.resolve();

  function addAll(paths: readonly string[]): boolean {
    let added = false;
    for (const repo of paths) if (repoManager.addRepo(repo)) added = true;
    return added;
  }

  return {
    /** Add every open repository not yet known, and broadcast the set if any
     *  was; each one added is remembered with or without its `.git`. */
    mirror(): void {
      const added = openRepoPaths().filter((repo) => repoManager.addRepo(repo));
      if (added.length === 0) return;
      recording = Promise.all([
        recording,
        ...added.map(async (repo) => {
          if (await doesPathExist(repo + "/.git")) withoutDotGit.delete(repo);
          else withoutDotGit.add(repo);
        })
      ]);
      repoManager.sendRepos();
    },
    /**
     * Add back the open repositories that are still repositories on disk, once
     * the workspace watcher has removed repositories: built-in git reports no
     * change for them, so the mirror alone would not (#521). One whose folder
     * or `.git` entry is gone stays out, though built-in git may not have
     * closed it yet: the mirror never removes, so it would stay for good. One
     * the mirror added with no `.git` in its folder comes back while its
     * folder is there (#623).
     * Returns whether any was added; broadcasting is the caller's, with its
     * removal.
     */
    async restore(): Promise<boolean> {
      await recording;
      const open = openRepoPaths();
      // A `.git` folder, or the gitlink file of a worktree or submodule.
      const present = await Promise.all(
        open.map((repo) => doesPathExist(withoutDotGit.has(repo) ? repo : repo + "/.git"))
      );
      return addAll(open.filter((_, i) => present[i]));
    }
  };
}

export type BuiltinRepoMirror = ReturnType<typeof createBuiltinRepoMirror>;
