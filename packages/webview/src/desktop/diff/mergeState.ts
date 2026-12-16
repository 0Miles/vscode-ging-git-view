/* What the merge editor (#707) keeps of a conflicted file while it is open:
 * which side of each conflict is taken, where each conflict's lines are in
 * the result as the user edits it, and which conflicts were edited by hand.
 * Pure: the panel (diffPanel.ts) hands it what the user does and the editor
 * (editors.ts) draws what it says. The rules are #411's spec:
 *
 * - One side ticked: the conflict's lines are that side's.
 * - Both: ours, then theirs.
 * - Neither: the conflict left unresolved, written with conflict markers.
 * - Lines of a conflict edited by hand are not written over by its boxes any
 *   more: the boxes are off, and say so. */

import type { LineRange, MergeBlock, MergeChoice } from "@ging/shared/backend/types";
import { resolveMergeBlocks } from "@ging/shared/backend/utils/mergeBlocks";
import type {
  MergeConflictState,
  MergeSide,
  ResultEdit,
  ResultPosition
} from "@ging/webview/desktop/editors";

type Conflict = Extract<MergeBlock, { kind: "conflict" }>;

/** How many line breaks `text` holds — a carriage return alone too, as
 *  Monaco counts them. */
const lineBreaks = (text: string) => text.match(/\r\n|\r|\n/g)?.length ?? 0;

/** How many lines `text` takes in an editor: each line break ends one, and
 *  text after the last is one more. */
export function lineCount(text: string): number {
  const breaks = lineBreaks(text);
  return text === "" || /[\r\n]$/.test(text) ? breaks : breaks + 1;
}

/** The choice the boxes of one conflict make. */
export function choiceOf(taken: Record<MergeSide, boolean>): MergeChoice {
  if (taken.ours && taken.theirs) return "both";
  if (taken.ours) return "ours";
  return taken.theirs ? "theirs" : "none";
}

/** Whether `a` comes before `b` in the text. */
const before = (a: ResultPosition, b: ResultPosition) =>
  a.line < b.line || (a.line === b.line && a.column < b.column);

export type MergeState = {
  /** The result to start with: the merge, every conflict unresolved. */
  readonly initial: string;
  /** Each conflict's lines in ours and in theirs. */
  readonly conflicts: readonly Conflict[];
  /** Tick (`taken`) or clear the box of `side` on conflict `index`: the
   *  lines to put in place of the conflict's in the result, and where — or
   *  null when nothing changes, its lines edited by hand. */
  accept(index: number, side: MergeSide, taken: boolean): { lines: LineRange; text: string } | null;
  /** The user changed the result: a conflict whose lines it touched is
   *  edited by hand, and the conflicts below it move with the lines. */
  edited(edits: readonly ResultEdit[]): void;
  /** Each conflict as it is to be drawn now. */
  states(): MergeConflictState[];
  /** How many conflicts are unresolved: neither side taken, nor edited. */
  unresolved(): number;
};

export function createMergeState(blocks: readonly MergeBlock[]): MergeState {
  const conflicts = blocks.filter((block): block is Conflict => block.kind === "conflict");
  const kept = conflicts.map(() => ({
    taken: { ours: false, theirs: false },
    edited: false,
    lines: { start: 1, count: 0 }
  }));
  // Where each conflict starts out: after the lines of every block above it.
  let line = 1;
  let nth = 0;
  for (const block of blocks) {
    const count = lineCount(resolveMergeBlocks([block], []));
    if (block.kind === "conflict") kept[nth++].lines = { start: line, count };
    line += count;
  }

  /** The conflicts after conflict `index` moved down by `by` lines. */
  const shiftAfter = (index: number, by: number) => {
    for (const conflict of kept.slice(index + 1)) {
      conflict.lines = { ...conflict.lines, start: conflict.lines.start + by };
    }
  };

  /** `edit`, made to the result, applied to `conflict`'s lines: moved when
   *  the edit is all above them, marked edited when it touches them — typed
   *  at their first line's start, or taking their line break away included. */
  const apply = (conflict: (typeof kept)[number], edit: ResultEdit) => {
    const delta = lineBreaks(edit.text) - (edit.end.line - edit.start.line);
    const { start, count } = conflict.lines;
    const first: ResultPosition = { line: start, column: 1 };
    const end: ResultPosition = { line: start + count, column: 1 };
    // Above them: they move.
    if (edit.end.line < start) {
      conflict.lines = { start: start + delta, count };
      return;
    }
    // Below them: nothing. A conflict of no lines sits at its line's start,
    // which an edit there touches.
    if (count === 0 ? before(first, edit.start) : !before(edit.start, end)) return;
    conflict.edited = true;
    const from = Math.min(start, edit.start.line);
    const to = Math.max(start + count, edit.end.line + 1) + delta;
    conflict.lines = { start: from, count: Math.max(to - from, 0) };
  };

  return {
    initial: resolveMergeBlocks(blocks, []),
    conflicts,
    accept: (index, side, taken) => {
      const conflict = kept[index];
      if (conflict === undefined || conflict.edited) return null;
      conflict.taken = { ...conflict.taken, [side]: taken };
      const text = resolveMergeBlocks([conflicts[index]], [choiceOf(conflict.taken)]);
      const lines = conflict.lines;
      const count = lineCount(text);
      conflict.lines = { start: lines.start, count };
      shiftAfter(index, count - lines.count);
      return { lines, text };
    },
    edited: (edits) => {
      // From the bottom up: each edit's places are in the result as it was
      // before any of them, and one below another moves nothing above it.
      const bottomUp = edits.toSorted((a, b) =>
        before(a.start, b.start) ? 1 : before(b.start, a.start) ? -1 : 0
      );
      for (const edit of bottomUp) for (const conflict of kept) apply(conflict, edit);
    },
    states: () =>
      kept.map(({ taken, edited, lines }) => ({
        ours: taken.ours,
        theirs: taken.theirs,
        edited,
        unresolved: !edited && !taken.ours && !taken.theirs,
        result: lines
      })),
    unresolved: () => kept.filter((c) => !c.edited && !c.taken.ours && !c.taken.theirs).length
  };
}
