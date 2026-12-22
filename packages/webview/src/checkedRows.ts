/**
 * The ticks of a list the user picks rows from, by each row's key: the rules
 * the two cleanup dialogs share — the graph's, whose rows are branches
 * (`branchCleanup.ts`), and the desktop's, whose rows are worktrees (#759).
 */

/** How a select-all header over some rows should read. */
export type ToggleState = "all" | "some" | "none";

/**
 * The state of the select-all checkbox over the rows `keys` name.
 *
 * Tri-state on purpose: `some` is what lets the header render indeterminate
 * instead of claiming something untrue about the rows under it. No rows is
 * `none` rather than `all` — `[].every()` is true, which would put a ticked
 * header over nothing.
 */
export function toggleStateOf(keys: readonly string[], checked: ReadonlySet<string>): ToggleState {
  const ticked = keys.filter((key) => checked.has(key)).length;
  if (ticked === 0) return "none";
  return ticked === keys.length ? "all" : "some";
}

/**
 * The checked keys after the list is replaced — which a deep check or a fetch
 * does, whole (ADR-0017) — in the list's order.
 *
 * Rows in `shown` keep whatever the user decided; only the others are checked as
 * `preChecked` says. Both halves matter:
 * re-running the default over everything would silently re-check a row the user
 * had deliberately unticked, while defaulting nothing would leave a scan's
 * whole point — the squash-merged rows it just found — sitting unchecked.
 */
export function mergeCheckedKeys(input: {
  rows: readonly { key: string; preChecked: boolean }[];
  /** Every key whose check stands as it is in `checked`: in the branch cleanup
   *  each one offered so far, in the worktree one (#759) those settled. */
  shown: ReadonlySet<string>;
  checked: ReadonlySet<string>;
}): string[] {
  return input.rows
    .filter((row) => (input.shown.has(row.key) ? input.checked.has(row.key) : row.preChecked))
    .map((row) => row.key);
}
