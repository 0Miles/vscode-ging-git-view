import type { L10n, Prompts } from "@ging/core/host/ports";

/** Tell the user which child branches a rebase GING finished moved along
 *  with it (#702). Nothing to say for none: the rebase moved no child, or
 *  GING has no record of the ones it set out to move. The ones skipped were
 *  named in the rebase dialog already, so they are not named again. */
export function reportMovedChildBranches(
  prompts: Pick<Prompts, "showInformation">,
  l10n: L10n,
  moved: readonly string[]
): void {
  if (moved.length === 0) return;
  void prompts.showInformation(l10n.t("rebase.children.moved", moved.join(", ")));
}
