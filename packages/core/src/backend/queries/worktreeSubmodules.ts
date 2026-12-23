import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

/* The submodules a linked worktree has initialised (#783). `git worktree
 * remove` refuses such a worktree without `--force`, clean or not, and with it
 * deletes them whole, commits not pushed included. They are looked for where
 * git looks: in the git dir the repository keeps for the worktree, which goes
 * even when the worktree's folder is gone, and in the worktree's index. */

/** The path of an entry of `git ls-files --stage -z` that is a submodule
 *  (mode 160000); null for a file's. */
const submodulePath = (entry: string): string | null =>
  entry.startsWith("160000 ") ? entry.slice(entry.indexOf("\t") + 1) : null;

/** The submodules in `index` (`git ls-files --stage -z`) that are initialised
 *  in the working tree `folder`: their paths, as git spells them. */
export const initialisedIn = (index: string, folder: string): string[] => {
  const paths = index.split("\0").flatMap((entry) => submodulePath(entry) ?? []);
  // Once each: one in conflict has an entry for each side.
  return [...new Set(paths)].filter((at) => fs.existsSync(path.join(folder, at, ".git")));
};

/**
 * The submodules initialised in the linked worktree `worktree`, whose git dir
 * is `gitDir`, `git` bound to any worktree of its repository: their paths, as
 * git spells them. Empty when git keeps only their git dirs — deinitialised,
 * or the folder gone — and null with neither, when git does not refuse the
 * worktree for them.
 */
export async function submodulesIn(
  git: SimpleGit,
  gitDir: string,
  worktree: string
): Promise<string[] | null> {
  let index = "";
  try {
    index = await git.raw([`--git-dir=${gitDir}`, "ls-files", "--stage", "-z"]);
  } catch {
    /* an index git cannot read: nor can it tell what a removal would lose */
  }
  const initialised = initialisedIn(index, worktree);
  if (initialised.length > 0) return initialised;
  return fs.existsSync(path.join(gitDir, "modules")) ? [] : null;
}
