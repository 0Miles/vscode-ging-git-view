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
 * worktree list` reads it, in its `gitdir` file.
 */
export async function linkedGitDirs(
  git: SimpleGit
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
    const real = await realpath(asked);
    if (real === null) return null;
    const folders = await Promise.all(linked.map(({ folder }) => realpath(folder)));
    return linked[folders.indexOf(real)]?.gitDir ?? null;
  };
}

/** Where git keeps the commit holding the changes `--autostash` set aside,
 *  until the rebase (merge or apply backend) or the merge is over. Nothing
 *  else points to it: it goes with the git dir. */
const AUTOSTASH = [
  path.join("rebase-merge", "autostash"),
  path.join("rebase-apply", "autostash"),
  "MERGE_AUTOSTASH"
];

/** The operation in progress in the worktree whose git dir is `gitDir`; null
 *  with none. */
export function inProgressIn(gitDir: string): WorktreeInProgress | null {
  const has = (marker: string) => fs.existsSync(path.join(gitDir, marker));
  const operation = operationIn(gitDir) ?? (has("BISECT_LOG") ? "bisect" : null);
  return operation === null ? null : { operation, autostash: AUTOSTASH.some(has) };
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
