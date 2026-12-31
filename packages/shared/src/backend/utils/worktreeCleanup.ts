/* Which rows of the worktree cleanup dialog open pre-checked (#757). Here
 * rather than in core because the dialog's page decides it, and the page
 * reads only this package. */

import type { WorktreeCleanupCandidate } from "@ging/shared/types";

/**
 * Whether a worktree cleanup candidate opens pre-checked: its content is
 * already on the default branch — merged or redundant — **and** it has
 * nothing a removal would lose.
 *
 * Inactive is never enough, for the reason it is not for a branch (ADR-0015):
 * it says nothing about whether removing would lose work. A dirty worktree is
 * listed but left for the user to check, and so is one whose changes could
 * not be read: not knowing is not clean. So is one with an operation in
 * progress, which a removal abandons: paused, a rebase reads as merged and
 * clean, its HEAD on the default branch and the changes in its autostash
 * (#779). And so is one with submodules initialised: they are deleted with
 * it, and clean says nothing of the commits in them that are not pushed
 * (#783).
 *
 * A prunable one has no folder left to lose anything in, so it opens
 * pre-checked whatever its facts — but for what git keeps outside the folder
 * and deletes with the record: an operation in progress, and submodules.
 */
export function isWorktreePreChecked(candidate: WorktreeCleanupCandidate): boolean {
  const { facts, prunable } = candidate;
  return (
    (prunable || facts.merged || facts.redundant) &&
    candidate.changes === "clean" &&
    candidate.inProgress === null &&
    !candidate.submodules
  );
}
