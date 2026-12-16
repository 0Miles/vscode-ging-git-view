import type { ChildRebaseProgress } from "@ging/shared/backend/types";

/** The two ways of saying how far a rebase moving child branches along has
 *  got (#702): `progress` with `{0}` the branch it is on and `{1}` how many
 *  are left; `remaining`, with `{0}` how many are left, for the rebased
 *  commits of a detached HEAD, which are on no branch to name. */
export type ChildRebaseProgressStrings = { progress: string; remaining: string };

/** The line the graph's conflict banner and the desktop working tree panel's
 *  operation bar both show for a rebase moving child branches along. Filled
 *  in one pass, so a branch named with a placeholder in it stays as named. */
export function childRebaseProgressText(
  progress: ChildRebaseProgress,
  strings: ChildRebaseProgressStrings
): string {
  const args =
    progress.branch === null
      ? [String(progress.remaining)]
      : [progress.branch, String(progress.remaining)];
  const template = progress.branch === null ? strings.remaining : strings.progress;
  return template.replace(/\{(\d+)\}/g, (match, i: string) => args[Number(i)] ?? match);
}
