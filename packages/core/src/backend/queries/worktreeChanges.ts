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

/** An entry `git status --porcelain -z` lists: its two status letters, and its
 *  path — a renamed or copied one's both. */
export type ChangedEntry = { status: string; paths: string[] };

/** Each entry `git status --porcelain -z` lists. */
function changedEntries(out: string): ChangedEntry[] {
  const fields = out.split("\0");
  const entries: ChangedEntry[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry.length < 4) continue;
    const paths = [entry.slice(3)];
    if (entry[0] === "R" || entry[0] === "C") paths.push(fields[++i] ?? "");
    entries.push({ status: entry.slice(0, 2), paths });
  }
  return entries;
}

/** Whether what `entry` has staged is neither what is committed nor what is on
 *  disk — both its letters are set — and so goes with the index alone. */
export const stagedOnly = ({ status }: ChangedEntry) => /^[^ ?][^ ]$/.test(status);

/** The header `git status --porcelain --branch`, which is never translated,
 *  puts before the name of a branch with no commit. */
const NO_COMMITS_YET = "## No commits yet on ";

/** Whether the commit checked out where `here` runs git holds no file: git
 *  said so, not merely nothing. Its tree is the empty one, or has folders with
 *  no file in them, which git itself does not commit but other tools do. */
async function holdsNoFile(here: (...args: string[]) => Promise<string>): Promise<boolean> {
  const tree = (await here("rev-parse", "HEAD^{tree}")).trim();
  if (Object.values(emptyTree).includes(tree)) return true;
  const entries = (await here("ls-tree", "-r", "-t", "-z", "HEAD")).split("\0").slice(0, -1);
  return entries.length > 0 && entries.every((entry) => entry.startsWith("040000 "));
}

/**
 * What the working tree `folder` has to lose: each entry changed or untracked,
 * its paths as git spells them from `folder`, those in its submodules
 * included, however deep. Null when git cannot say, of it or of one of them: never taken for
 * none. `git` is bound to any working tree.
 *
 * Each submodule is read by a `git status` of its own (#783). The one of the
 * working tree it is in leaves out what changed in a submodule's submodule
 * set to `ignore = all`, as `--ignore-submodules=none` goes no deeper than
 * its own, and names a submodule without saying what changed in it. So with
 * `dirty` it names one only for another commit checked out there.
 * `submodule` when `folder` is one: its repository is then the one its `.git`
 * names or none, which is how git reads a submodule. Left to look for it, git
 * would take one above it too, and refuse one in a folder of another user's
 * that `safe.directory` does not name, though it names the working tree's.
 *
 * `--branch` puts a `## <branch>` header first in every successful read, so
 * one that printed nothing failed: simple-git reports a git that exits
 * non-zero, or is killed, without a word on stderr as a success with empty
 * output, and empty output is what a clean one gives without it.
 */
export async function changesIn(
  git: SimpleGit,
  folder: string,
  submodule = false
): Promise<ChangedEntry[] | null> {
  const at = ["-C", folder, ...(submodule ? ["--git-dir=.git"] : [])];
  const here = (...args: string[]) => git.raw([...at, ...args]);
  try {
    // The paths below are named from `folder`: it has to be the top.
    if (submodule && (await here("rev-parse", "--show-prefix")) !== "\n") return null;
    const status = ["status", "--porcelain", "--branch", "-z", "--ignore-submodules=dirty"];
    // Both at once, neither needing the other's, and both over before anything
    // else is done, one failing or not: a removal may be next.
    const [listed, staged] = await Promise.allSettled([
      here(...SHOW_UNTRACKED, ...status),
      here("ls-files", "--stage", "-z")
    ]);
    if (listed.status === "rejected" || staged.status === "rejected") return null;
    const [out, index] = [listed.value, staged.value];
    const header = out.startsWith("## ") ? out.indexOf("\0") : -1;
    if (header === -1) return null;
    const changed = changedEntries(out.slice(header + 1));
    // It failed the same way, unless there is no file to list: none committed,
    // or, on a branch with no commit yet, none that is not among the changes.
    if (index === "" && changed.length === 0 && !out.startsWith(NO_COMMITS_YET)) {
      if (!(await holdsNoFile(here))) return null;
    }
    const inThem = await Promise.all(
      initialisedIn(index, folder).map(async (inner) => {
        const inside = await changesIn(git, path.join(folder, inner), true);
        return (
          inside?.map(({ status: letters, paths }) => ({
            status: letters,
            paths: paths.map((file) => `${inner}/${file}`)
          })) ?? null
        );
      })
    );
    const read = inThem.filter((inside) => inside !== null);
    return read.length < inThem.length ? null : [...changed, ...read.flat()];
  } catch {
    return null;
  }
}
