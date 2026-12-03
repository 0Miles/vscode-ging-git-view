import type { SimpleGit } from "simple-git";

import type { WorktreeEntry } from "@ging/shared/backend/types";

const eolRegex = /\r?\n/;
const headsPrefix = "refs/heads/";

/** What follows `name` on an attribute line that may carry a reason: `null`
 *  for the bare word, the reason after a space, `undefined` for another line. */
function withReason(line: string, name: string): string | null | undefined {
  if (line === name) return null;
  return line.startsWith(name + " ") ? line.slice(name.length + 1) : undefined;
}

/**
 * Parse the output of `git worktree list --porcelain` into ordered entries.
 *
 * Records are separated by a blank line; each line is an attribute. The first
 * record is always the main worktree — a bare one when the repository is
 * bare, linked worktrees following it all the same. Exported separately from
 * the git call so it can be unit-tested against captured fixtures without
 * spawning git.
 */
export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  // Records are separated by a blank line; each record opens with `worktree <path>`.
  for (const block of stdout.split(/\r?\n\r?\n/)) {
    const lines = block.split(eolRegex).filter((line) => line !== "");
    const first = lines.find((line) => line.startsWith("worktree "));
    if (!first) continue;
    const entry: WorktreeEntry = {
      path: first.slice("worktree ".length),
      head: null,
      branch: null,
      detached: false,
      bare: false,
      locked: false,
      lockedReason: null,
      prunable: false,
      prunableReason: null
    };
    for (const line of lines) {
      const locked = withReason(line, "locked");
      const prunable = withReason(line, "prunable");
      if (line.startsWith("HEAD ")) {
        entry.head = line.slice("HEAD ".length);
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length);
        entry.branch = ref.startsWith(headsPrefix) ? ref.slice(headsPrefix.length) : ref;
      } else if (line === "detached") {
        entry.detached = true;
      } else if (line === "bare") {
        entry.bare = true;
      } else if (locked !== undefined) {
        entry.locked = true;
        entry.lockedReason = locked;
      } else if (prunable !== undefined) {
        entry.prunable = true;
        entry.prunableReason = prunable;
      }
    }
    entries.push(entry);
  }
  return entries;
}

/** Every worktree of the repository `git` is bound to, the main one first.
 *  Throws when git cannot list them: the caller decides what that means. */
export async function listWorktrees(git: SimpleGit): Promise<WorktreeEntry[]> {
  return parseWorktreeList(await git.raw(["worktree", "list", "--porcelain"]));
}
