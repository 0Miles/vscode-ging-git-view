/* What a worktree the Tab refused to show says (#610): the one place each
 * reason (`WorktreeUnusable`) is told, of the worktree's path — switched to,
 * or opened in a Tab of its own (#516). The Worktrees view says it of the
 * worktree the user chose (sideViews.ts); the remover of the main worktree
 * the Tab could not go back to (worktreeRemoval.ts). */

import type { WorktreeUnusable } from "@ging/core/extension/repoWorktrees";
import type { L10n } from "@ging/core/host/ports";

import type { WorktreeRefusal } from "./tabWindow";

/** What was refused of the worktree: to switch a Tab to it, or to open it in
 *  a Tab of its own. */
export type RefusedAs = "switch" | "open";

const REFUSED_SAYS: Record<WorktreeUnusable, Record<RefusedAs, string>> = {
  bare: {
    switch: "desktop.worktree.cannotSwitch.bare",
    open: "desktop.worktree.cannotOpen.bare"
  },
  prunable: {
    switch: "desktop.worktree.cannotSwitch.prunable",
    open: "desktop.worktree.cannotOpen.prunable"
  },
  missing: {
    switch: "desktop.worktree.cannotSwitch.missing",
    open: "desktop.worktree.cannotOpen.missing"
  },
  notWorkingTree: {
    switch: "desktop.worktree.cannotSwitch.notWorkingTree",
    open: "desktop.worktree.cannotOpen.notWorkingTree"
  },
  otherRepository: {
    switch: "desktop.worktree.cannotSwitch.otherRepository",
    open: "desktop.worktree.cannotOpen.otherRepository"
  },
  notListed: {
    switch: "desktop.worktree.cannotSwitch.notListed",
    open: "desktop.worktree.cannotOpen.notListed"
  }
};

/** What refusing `path`, as `as`, for `refusal`'s reason says. */
export function refusedMessage(
  l10n: Pick<L10n, "t">,
  path: string,
  { unusable }: WorktreeRefusal,
  as: RefusedAs
): string {
  return l10n.t(REFUSED_SAYS[unusable][as], path);
}
