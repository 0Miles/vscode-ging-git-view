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
 * Rows in `settled` keep their check; only the others are checked as
 * `preChecked` says. Both halves matter:
 * re-running the default over everything would silently re-check a row the user
 * had deliberately unticked, while defaulting nothing would leave a scan's
 * whole point — the rows it just found nothing unmerged on, some of them listed
 * before as idle only — sitting unchecked.
 */
export function mergeCheckedKeys(input: {
  rows: readonly { key: string; preChecked: boolean }[];
  /** Every key whose check stands as it is in `checked`: the ones the user set,
   *  and in the worktree cleanup (#759) the ones that could not be ticked. */
  settled: ReadonlySet<string>;
  checked: ReadonlySet<string>;
}): string[] {
  return input.rows
    .filter((row) => (input.settled.has(row.key) ? input.checked.has(row.key) : row.preChecked))
    .map((row) => row.key);
}

/** A checkbox that ticks every row listed for one reason. */
export type FactToggle<F extends string> = {
  fact: F;
  /** The rows it ticks, or unticks. */
  keys: string[];
  state: ToggleState;
};

/**
 * One toggle for each of `facts`, in that order, that holds for some of `rows`
 * but not for all of them: over all, it would be the select-all again.
 *
 * This is how every idle row is ticked at once. Idle rows are never
 * *pre*-checked (ADR-0015); ticking them is the user's own act, whether one by
 * one or together.
 */
export function factToggles<F extends string>(
  facts: readonly F[],
  rows: readonly { key: string; facts: Readonly<Record<F, boolean>> }[],
  checked: ReadonlySet<string>
): FactToggle<F>[] {
  return facts.flatMap((fact) => {
    const keys = rows.filter((row) => row.facts[fact]).map((row) => row.key);
    if (keys.length === 0 || keys.length === rows.length) return [];
    return [{ fact, keys, state: toggleStateOf(keys, checked) }];
  });
}
