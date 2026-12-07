/**
 * The commit selection: which commit rows are selected, and what the four mouse
 * gestures do to it (#552, ADR-0037).
 *
 * The selection is a set of commit rows. Only commit rows go in — never the
 * uncommitted-changes row, never a stash — so every operation here is handed
 * the rows in screen order together with which of them may be selected.
 *
 * - **Anchor**: the row of the last click or CTRL/CMD + click, a click that
 *   deselects included. Shift + click does not move it.
 * - **Main row**: the row of the last plain click. The Commit Details View hangs
 *   under it while it is selected, and under the topmost selected row otherwise.
 *
 * Pure: the view turns a gesture into a new selection here and then draws it.
 */

/** What a click on a row asks for, by the modifiers held. */
export type SelectionGesture = "click" | "toggle" | "range" | "rangeApplyAnchor";

/** The rows a gesture can reach, in screen order (top first). */
export interface SelectionRows {
  /** Every row's hash, top to bottom — the uncommitted-changes and stash rows
   *  included, since a range is counted in screen rows. */
  order: readonly string[];
  /** Whether a row may be selected: a commit row that is not a stash. */
  selectable: (hash: string) => boolean;
}

export function emptySelection(): CommitSelection {
  return { hashes: [], anchor: null, primary: null };
}

/** The gesture a click's modifiers spell. CTRL on Windows/Linux and CMD on Mac
 *  are the same key here, as they were for the two-commit comparison. */
export function selectionGesture(e: {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): SelectionGesture {
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.shiftKey) return ctrl ? "rangeApplyAnchor" : "range";
  return ctrl ? "toggle" : "click";
}

/** Select `hash` alone: it becomes the anchor and the main row. A row that may
 *  not be selected (a stash) still becomes both, and leaves nothing selected. */
export function selectOnly(hash: string, rows: SelectionRows): CommitSelection {
  return { hashes: rows.selectable(hash) ? [hash] : [], anchor: hash, primary: hash };
}

/** The gesture a click really makes. With no anchor — none yet since the load,
 *  or one that has left the loaded rows — there is no range, so Shift + click
 *  is a click and CTRL/CMD + Shift + click a CTRL/CMD + click (ruling 4 of
 *  #552). Resolved before anything else looks at the gesture, so a Shift +
 *  click on a stash with no anchor opens the stash as a click does. */
export function effectiveGesture(
  sel: CommitSelection,
  gesture: SelectionGesture,
  rows: SelectionRows
): SelectionGesture {
  const anchored = sel.anchor !== null && rows.order.includes(sel.anchor);
  if (anchored) return gesture;
  if (gesture === "range") return "click";
  if (gesture === "rangeApplyAnchor") return "toggle";
  return gesture;
}

/** The selection after `gesture` on the row `hash`. */
export function applySelectionGesture(
  sel: CommitSelection,
  gesture: SelectionGesture,
  hash: string,
  rows: SelectionRows
): CommitSelection {
  switch (effectiveGesture(sel, gesture, rows)) {
    case "click":
      // Clicking the row that is the whole selection, and the main row, closes
      // the view: the one mouse gesture that ever did (ruling 1 of #552).
      if (sel.hashes.length === 1 && sel.hashes[0] === hash && sel.primary === hash) {
        return { hashes: [], anchor: hash, primary: hash };
      }
      return selectOnly(hash, rows);
    case "toggle":
      // A stash cannot be selected, so CTRL on one changes nothing (ruling 3).
      if (!rows.selectable(hash)) return sel;
      return {
        hashes: sel.hashes.includes(hash)
          ? sel.hashes.filter((h) => h !== hash)
          : [...sel.hashes, hash],
        anchor: hash,
        primary: sel.primary
      };
    case "range":
      return { ...sel, hashes: rangeBetween(sel.anchor!, hash, rows) };
    case "rangeApplyAnchor": {
      // Every row of the range takes the anchor's state; rows outside it keep
      // theirs. Not a per-row toggle — the Windows selection guidelines'
      // "Selection Adjustment", which ADR-0037 quotes.
      const range = rangeBetween(sel.anchor!, hash, rows);
      const hashes = sel.hashes.includes(sel.anchor!)
        ? [...sel.hashes, ...range.filter((h) => !sel.hashes.includes(h))]
        : sel.hashes.filter((h) => !range.includes(h));
      return { ...sel, hashes };
    }
  }
}

/** The selectable rows from `a` to `b` inclusive, counted in screen rows: rows
 *  of another branch that sit between are in it, stashes and the
 *  uncommitted-changes row are not. */
function rangeBetween(a: string, b: string, rows: SelectionRows): string[] {
  const i = rows.order.indexOf(a);
  const j = rows.order.indexOf(b);
  if (i === -1 || j === -1) return [];
  return rows.order.slice(Math.min(i, j), Math.max(i, j) + 1).filter(rows.selectable);
}

/** What the Commit Details View shows for a selection, and the row it hangs
 *  under; null for an empty selection, which has no view.
 *
 *  One row shows that commit. More than one show the diff of the selection
 *  itself (#553): `compare` is every selected commit, top to bottom on screen.
 *  Which of them are the outer ones, and whether the selection has holes, is
 *  ancestry, and the host's to work out. */
export function selectionView(
  sel: CommitSelection,
  rows: SelectionRows
): { panel: string; compare: string[] | null } | null {
  const members = rows.order.filter((h) => sel.hashes.includes(h));
  if (members.length === 0) return null;
  const top = members[0];
  // The main row while it is selected; once it is not, the topmost selected
  // row — "newest" read off the screen, not off ancestry (ruling 5).
  const panel = sel.primary !== null && members.includes(sel.primary) ? sel.primary : top;
  return { panel, compare: members.length === 1 ? null : members };
}

/** Whether two lists name the same commits, in whatever order: how an answer
 *  about a selection is matched with the selection on screen. */
export function sameCommits(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((h) => set.has(h));
}
