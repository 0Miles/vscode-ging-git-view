/* Whether a worktree may be added on a local branch as named (#509): one rule
 * for the desktop page's Checkout in New Worktree… (greyed out), the desktop
 * host's check of the branch the page asked for, and core's add, which
 * refuses before running git (#616). git checks a branch out in one worktree
 * at a time. */

/** Why no worktree can be added on a branch: it is checked out here, or
 *  another worktree has it, at `worktreePath`. */
export type WorktreeBranchRefusal =
  | { kind: "head" }
  | { kind: "checkedOutElsewhere"; worktreePath: string };

/**
 * Why no worktree can be added on `branch`, or null when one can. Read from
 * the branch checked out here (`head`, null when detached) and the local
 * branches other worktrees have checked out, each with that worktree's path
 * (never `head`) — as the branch facts and `git worktree list` give them.
 * Only the table's own names count: a branch named `toString` is not held.
 */
export function worktreeRefusedOn(
  branch: string,
  head: string | null,
  checkedOutElsewhere: Readonly<Record<string, string>>
): WorktreeBranchRefusal | null {
  if (branch === head) return { kind: "head" };
  if (Object.hasOwn(checkedOutElsewhere, branch)) {
    return { kind: "checkedOutElsewhere", worktreePath: checkedOutElsewhere[branch] };
  }
  return null;
}
