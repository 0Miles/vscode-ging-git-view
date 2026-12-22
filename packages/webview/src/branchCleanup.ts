/**
 * The cleanup dialog's rules that are worth stating apart from its markup.
 *
 * The dialog itself lives in `main.ts` beside the other dialogs (it asks the
 * user something, so it belongs in the graph — ADR-0009/ADR-0017); what lives
 * here is the part with a decision behind it.
 */

import type { CleanupCandidate } from "@ging/shared/types";

import { mergeCheckedKeys, type ToggleState, toggleStateOf } from "./checkedRows";

/**
 * Which rows open pre-checked: the ones whose content is already on the
 * mainline, i.e. merged **or** redundant.
 *
 * Inactive is deliberately never pre-checked, and that omission is the only
 * mechanism holding ADR-0015 up. Remote candidates are offered on the same terms
 * as local ones, and a remote branch idle for years is very likely a colleague's
 * work; unlike merged and redundant, inactivity makes no claim that the content
 * is safe to lose. Anything that would pre-check it needs to revisit that ADR
 * first.
 *
 * The result keeps the list's order, which is the side-view's tree order.
 */
export function defaultCheckedRefs(candidates: readonly CleanupCandidate[]): string[] {
  return candidates.filter((c) => c.facts.merged || c.facts.redundant).map((c) => c.ref);
}

/** The state of the Remote / Local header checkbox for one group
 *  ({@link toggleStateOf}). */
export function groupToggleState(
  candidates: readonly CleanupCandidate[],
  checked: ReadonlySet<string>,
  isRemote: boolean
): ToggleState {
  return toggleStateOf(
    candidates.filter((c) => c.isRemote === isRemote).map((c) => c.ref),
    checked
  );
}

/**
 * The checked refs after a deep check or a fetch replaced the list
 * ({@link mergeCheckedKeys}): a row appearing for the first time gets
 * {@link defaultCheckedRefs}' treatment.
 */
export function mergeCheckedRefs(input: {
  candidates: readonly CleanupCandidate[];
  /** Every ref the user has been offered so far, checked or not. */
  shown: ReadonlySet<string>;
  checked: ReadonlySet<string>;
}): string[] {
  const preChecked = new Set(defaultCheckedRefs(input.candidates));
  return mergeCheckedKeys({
    rows: input.candidates.map(({ ref }) => ({ key: ref, preChecked: preChecked.has(ref) })),
    shown: input.shown,
    checked: input.checked
  });
}
