/* What the built-in merge editor reads of one unmerged file, and what it hands
 * back when the user saves (#703, part of #411). */

/** The index's blob ids for an unmerged file, one per stage: stage 1 (the
 *  base), 2 (ours) and 3 (theirs), in full. `null` where git has no such
 *  stage: no base for an add/add, no side for the side that deleted it. */
export type ConflictStages = { base: string | null; ours: string | null; theirs: string | null };

/** Lines of a file, 1-based: `count` lines from `start`. An empty range
 *  (`count` 0) sits just before line `start` — the end of the file when it is
 *  one past the last line. */
export type LineRange = { start: number; count: number };

/**
 * One piece of a three-way merge, in file order.
 *
 * - `merged`: text git merged cleanly, a change from either side or none.
 * - `conflict`: where both sides changed the same lines differently — each
 *   side's text, the base's, and where the ours and theirs texts sit in their
 *   own files.
 *
 * Every text keeps its line endings; one that ends the file without a newline
 * ends without one here too.
 */
export type MergeBlock =
  | { kind: "merged"; text: string }
  | {
      kind: "conflict";
      ours: string;
      base: string;
      theirs: string;
      oursLines: LineRange;
      theirsLines: LineRange;
    };

/** Why a conflicted file is left to another tool: a side or the working
 *  tree's file is `binary` (or not a regular file at all: a symlink, a
 *  submodule), something to read is larger than the editor takes
 *  (`tooLarge`), one side `deleted` it (modify/delete), or it is not unmerged
 *  at all (`notConflicted`). */
export type UnmergeableReason = "binary" | "tooLarge" | "deleted" | "notConflicted";

/**
 * An unmerged file as the merge editor reads it: each stage's blob id, and
 * either why the editor cannot take it or the three sides' text, the working
 * tree's file and the merge cut into `blocks`. All texts are decoded per the
 * `defaultFileEncoding` setting; a missing base (add/add) is empty text.
 */
export type ConflictSides =
  | {
      mergeable: true;
      stages: ConflictStages;
      base: string;
      ours: string;
      theirs: string;
      working: string;
      blocks: MergeBlock[];
    }
  | { mergeable: false; reason: UnmergeableReason; stages: ConflictStages };

/** What the user took for one conflict block: one side, both (ours first), or
 *  neither — the block left unresolved, written back with conflict markers. */
export type MergeChoice = "ours" | "theirs" | "both" | "none";

/**
 * Why a merge editor's save did not go through, judged by the unmerged paths
 * before and after it (ADR-0030):
 *
 * - `notConflicted`: the file was no longer unmerged when the save came, so
 *   nothing was written — it was resolved some other way meanwhile.
 * - `stagesChanged`: a stage's blob is not the one the editor read, so
 *   nothing was written — the conflict is not the one the user resolved.
 * - `stillConflicted`: the text was written, but the file is still unmerged
 *   after it was marked resolved.
 */
export type SaveMergeFailure = "notConflicted" | "stagesChanged" | "stillConflicted";
