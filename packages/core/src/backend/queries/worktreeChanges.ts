import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { emptyTree } from "./compareCommits";
import { initialisedIn } from "./worktreeSubmodules";

/** Untracked files are listed whatever the user's own
 *  `status.showUntrackedFiles` says (#782): under `no`, git neither names them
 *  nor refuses to delete them. Given as config, not as an option of `status`:
 *  `git worktree remove` takes none, and hands it on to the `git status` it
 *  checks with. */
export const SHOW_UNTRACKED = ["-c", "status.showUntrackedFiles=normal"];

/** Each path `git status --porcelain -z` lists: a renamed or copied entry's
 *  both. */
function changedPaths(out: string): string[] {
  const fields = out.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") paths.push(fields[++i] ?? "");
  }
  return paths;
}

/**
 * What the working tree `folder` has to lose: each path changed or untracked,
 * as git spells it from `folder`, those in its submodules included, however
 * deep. Null when git cannot say, of it or of one of them: never taken for
 * none. `git` is bound to any working tree.
 *
 * Each submodule is read by a `git status` of its own (#783). The one of the
 * working tree it is in leaves out what changed in a submodule's submodule
 * set to `ignore = all`, as `--ignore-submodules=none` goes no deeper than
 * its own, and names a submodule without saying what changed in it. So with
 * `dirty` it names one only for another commit checked out there.
 *
 * `--branch` puts a `## <branch>` header first in every successful read, so
 * one that printed nothing failed: simple-git reports a git that exits
 * non-zero, or is killed, without a word on stderr as a success with empty
 * output, and empty output is what a clean one gives without it.
 */
export async function changesIn(git: SimpleGit, folder: string): Promise<string[] | null> {
  const here = (...args: string[]) => git.raw(["-C", folder, ...args]);
  try {
    const status = ["status", "--porcelain", "--branch", "-z", "--ignore-submodules=dirty"];
    const out = await here(...SHOW_UNTRACKED, ...status);
    const header = out.startsWith("## ") ? out.indexOf("\0") : -1;
    if (header === -1) return null;
    const changed = changedPaths(out.slice(header + 1));
    const index = await here("ls-files", "--stage", "-z");
    // It failed the same way, unless there is no file to list.
    if (index === "" && changed.length === 0) {
      const tree = (await here("rev-parse", "HEAD^{tree}")).trim();
      if (!Object.values(emptyTree).includes(tree)) return null;
    }
    const inThem = await Promise.all(
      initialisedIn(index, folder).map(async (at) => {
        const inside = await changesInSubmodule(git, path.join(folder, at));
        return inside?.map((file) => `${at}/${file}`) ?? null;
      })
    );
    const read = inThem.filter((inside) => inside !== null);
    return read.length < inThem.length ? null : [...changed, ...read.flat()];
  } catch {
    return null;
  }
}

/** `changesIn` of a submodule's folder; null when its `.git` is not one git
 *  can use, as git then reads the repository above it in its place. */
async function changesInSubmodule(git: SimpleGit, folder: string): Promise<string[] | null> {
  const prefix = await git.raw(["-C", folder, "rev-parse", "--show-prefix"]);
  return prefix === "\n" ? changesIn(git, folder) : null;
}
