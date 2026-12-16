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
 *   more: the boxes are off, and say so.
 *
 * The result starts as the working tree's file, never as a text made anew:
 * what the user, or git's rerere, already did there is kept (`placed`). */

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

/** Each conflict's place in the working tree's file, found by `placeConflicts`. */
type Placed = {
  taken: Record<MergeSide, boolean>;
  edited: boolean;
  /** Its lines in the file. */
  lines: LineRange;
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `text` as a pattern, ending in a line break of either kind — git writes
 *  one after a side whose last line had none — unless it is empty. */
const sidePattern = (text: string) =>
  text === "" || text.endsWith("\n") ? escapeRegExp(text) : `${escapeRegExp(text)}\\r?\\n`;

/** `conflict` as git leaves it in the working tree when nobody has touched
 *  it: its two sides between markers of any label and size, with the base
 *  between them too when git wrote it so (diff3), the last marker ending the
 *  file or a line. Matched at the start of the text alone. */
function markedPattern(conflict: Conflict): RegExp {
  const marker = (char: string) => `${escapeRegExp(char)}{7,}(?:[ \\t][^\\r\\n]*)?`;
  return new RegExp(
    `^${marker("<")}\\r?\\n${sidePattern(conflict.ours)}` +
      `(?:${marker("|")}\\r?\\n${sidePattern(conflict.base)})?` +
      `${marker("=")}\\r?\\n${sidePattern(conflict.theirs)}` +
      `${marker(">")}(?:\\r?\\n|$)`
  );
}

/**
 * Where each conflict of `blocks` is in `working`, the working tree's file,
 * and what became of it there: the merged text of `blocks` is looked for, in
 * order, between them. A conflict still as git marked it is unresolved; one
 * that reads as a side, or both, has that taken; any other text in its place
 * was edited — by hand, or by git's rerere — and its boxes never write over
 * it. Null when the merged text is not all there, in order: the file was
 * changed elsewhere too, and no conflict can be placed in it.
 */
export function placeConflicts(blocks: readonly MergeBlock[], working: string): Placed[] | null {
  const placed: Placed[] = [];
  let at = 0;
  const lineAt = (offset: number) => lineCount(working.slice(0, offset)) + 1;
  for (const [index, block] of blocks.entries()) {
    const end = block.kind === "merged" ? mergedEnd(block.text) : conflictEnd(block, index);
    if (end === null) return null;
    at = end;
  }
  return at === working.length ? placed : null;

  /** Where merged `text` ends, when it is next in `working`; null when not. */
  function mergedEnd(text: string): number | null {
    return working.startsWith(text, at) ? at + text.length : null;
  }

  /** Where conflict `block`, the `index`th of `blocks`, ends in `working`,
   *  placed as it is found there; null when it cannot be told. */
  function conflictEnd(block: Conflict, index: number): number | null {
    const marked = markedPattern(block).exec(working.slice(at));
    const isMarked = marked !== null;
    const next = blocks[index + 1];
    let end: number;
    if (marked !== null) {
      end = at + marked[0].length;
    } else if (next === undefined) {
      end = working.length;
    } else if (next.kind === "merged") {
      end = working.indexOf(next.text, at);
      if (end === -1) return null;
    } else {
      return null;
    }
    const text = working.slice(at, end);
    const taken = (["ours", "theirs", "both"] as const).find(
      (choice) => resolveMergeBlocks([block], [choice]) === text
    );
    placed.push({
      taken: {
        ours: taken === "ours" || taken === "both",
        theirs: taken === "theirs" || taken === "both"
      },
      edited: !isMarked && taken === undefined,
      lines: { start: lineAt(at), count: lineCount(text) }
    });
    return end;
  }
}

export type MergeState = {
  /** The result to start with: the working tree's file, as it is. */
  readonly initial: string;
  /** The working tree's file could not be read as the merge with its
   *  conflicts in it (`placeConflicts`): every conflict is taken as edited by
   *  hand, its boxes off. */
  readonly unplaced: boolean;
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

/** The merge editor's state over `blocks`, its result starting as `working`,
 *  the working tree's file. */
export function createMergeState(blocks: readonly MergeBlock[], working: string): MergeState {
  const conflicts = blocks.filter((block): block is Conflict => block.kind === "conflict");
  const placed = placeConflicts(blocks, working);
  const kept: Placed[] =
    placed ??
    conflicts.map(() => ({
      taken: { ours: false, theirs: false },
      edited: true,
      lines: { start: 1, count: 0 }
    }));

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
    initial: working,
    unplaced: placed === null,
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
