/* What the desktop host sends a Tab's page to show a diff (#404), one file
 * read-only (#405), or a conflicted file in the merge editor (#707): the text,
 * read by the main process, and the words the viewer's own controls carry. Desktop-only, so declared under desktop/ and
 * never part of `ResponseMessage` (ADR-0031). Once the diff or the file is in
 * the page, it is the page's to show and to close; the one thing the page
 * asks of it is a hunk staged or unstaged (#406), for a diff of the working
 * tree that offers them. */

import type {
  ConflictStages,
  FileHunk,
  HunkArea,
  LineRange,
  MergeBlock,
  SaveMergeFailure
} from "@ging/shared/backend/types";
import type { RequestMessage, ResponseMessage } from "@ging/shared/types";
import { isRecord, type NoCommandShared } from "@ging/webview/desktop/protocolGuards";

import type { FileBlameOffer } from "./blameProtocol";

/** One side of a diff, or the file shown: a file's text, decoded by the host. */
export type DiffDocument = {
  /** The file's path in its repository, `/`-separated: its name tells the
   *  editor what language to colour it as. */
  path: string;
  content: string;
};

/** The diff viewer's own words, in the host's language: they come with each
 *  diff, so the viewer needs no strings of the page's (`webviewL10n`). */
export type DiffViewerStrings = {
  sideBySide: string;
  inline: string;
  close: string;
  /** Said in the viewer when the editor could not be loaded. */
  cannotShow: string;
};

/** The hunks a diff of the working tree offers to stage or unstage one at a
 *  time (#406), and what the page names one by when it asks. */
export type DiffHunks = {
  /** The file, repository-relative. */
  path: string;
  /** Unstaged (index ↔ working tree): each hunk is staged; staged (HEAD ↔
   *  index): each is unstaged. */
  area: HunkArea;
  /** The very diff the hunks were cut from: the host applies one only while
   *  the file's diff is still it. */
  token: string;
  /** Each hunk's lines on both sides, in the order git wrote them. */
  hunks: FileHunk[];
  /** The hunk button's word: Stage Hunk, or Unstage Hunk. */
  label: string;
  /** A hunk's name for assistive technology: `{0}` the button's word, `{1}`
   *  and `{2}` the first and last of its lines. */
  name: string;
  /** How the keyboard reaches the hunks: the editor's context menu, said
   *  with the editor's own name. */
  keyboard: string;
};

/** Host → page: show this diff over the graph, in place of any shown. */
export type ShowDiffMessage = {
  command: "showDiff";
  /** What the diff is of, as VS Code titles its diff editor:
   *  `file.txt (abc1234^ ↔ abc1234)`. */
  title: string;
  /** The left side: before. */
  original: DiffDocument;
  /** The right side: after. */
  modified: DiffDocument;
  /** A 1-based line of the right side to reveal and put the cursor on; null
   *  for none. */
  revealLine: number | null;
  /** Why there is no text to compare — a binary file, or one too large to
   *  send — in one line the viewer shows in place of an editor; null when
   *  there is text. The documents are then empty. */
  notShown: string | null;
  strings: DiffViewerStrings;
  /** Hunks to stage or unstage one at a time (#406); absent for a diff that
   *  offers none — a commit's, or a change that is the whole file. */
  hunks?: DiffHunks;
  /** One line said over the diff: why it offers no hunk, or what became of
   *  the last one asked for. */
  said?: string;
  /** The diff shown anew after a hunk was asked for: the `asked` of that
   *  request. Shown only while the diff it was asked from still is — not
   *  over another diff opened, nor once the viewer was closed, meanwhile. */
  answers?: number;
};

/** Page → host: stage or unstage hunk `hunk` (from 0) of the diff `token`
 *  names (#406). The host answers by showing the file's diff anew. */
export type DiffHunkRequest = {
  command: "diffHunk";
  path: string;
  area: HunkArea;
  token: string;
  hunk: number;
  /** Which diff of the page's it was asked from, echoed in the answer
   *  (`ShowDiffMessage.answers`). */
  asked: number;
};

/** The file viewer's own words: it has no layouts to switch between. */
export type FileViewerStrings = {
  close: string;
  /** Said in the viewer when the editor could not be loaded. */
  cannotShow: string;
};

/** Host → page: show this file, read-only, over the graph, in place of any
 *  diff or file shown (#405). */
export type ShowFileMessage = {
  command: "showFile";
  /** What the file is, as a diff of it is titled: `file.txt (abc1234)`. */
  title: string;
  file: DiffDocument;
  /** Why there is no text to show — a binary file, or one too large to send —
   *  in one line the viewer shows in place of an editor; null when there is
   *  text. The document is then empty. */
  notShown: string | null;
  strings: FileViewerStrings;
  /** Its blame can be shown beside it (#409); absent when it cannot — no
   *  text, or the index's copy. */
  blame?: FileBlameOffer;
};

/** The merge editor's own words (#707), in the host's language. */
export type MergeEditorStrings = {
  /** The upper left editor's heading: ours, stage 2. */
  ours: string;
  /** The upper right editor's heading: theirs, stage 3. */
  theirs: string;
  /** The lower, editable editor's heading. */
  result: string;
  /** The box on each side of a conflict that takes that side into the result. */
  acceptOurs: string;
  acceptTheirs: string;
  /** A box's name for assistive technology: `{0}` its word, `{1}` the
   *  conflict's number, `{2}` how many there are. */
  acceptName: string;
  /** Beside a conflict's boxes once its lines in the result were edited by
   *  hand: the boxes no longer write over them. */
  edited: string;
  /** Said on a conflict's lines in the result while neither side is taken. */
  unresolved: string;
  /** How the keyboard reaches the boxes: the editors' context menu. */
  keyboard: string;
  /** The bar's count of unresolved conflicts: none, one, `{0}` of them. */
  remainingNone: string;
  remainingOne: string;
  remainingMany: string;
  save: string;
  cancel: string;
  /** Asked before what was changed is thrown away: closed, or replaced by
   *  another view; `discard` its answer. */
  discardQuestion: string;
  discard: string;
  /** Why a save was refused, said once the editor is closed: the file was
   *  resolved meanwhile, or its conflict is no longer the one read. */
  notConflicted: string;
  stagesChanged: string;
  /** Written, but git still holds the file unmerged. */
  stillConflicted: string;
  /** A save git failed: `{0}` what it said. */
  saveFailed: string;
  /** Said in the panel when the editor could not be loaded. */
  cannotShow: string;
  /** Said over the editor when the working tree's file is not the merge
   *  with its conflicts in it — changed elsewhere as well — so the result
   *  shows it as it is and no box writes over it. */
  unplaced: string;
};

/** Host → page: show this conflicted file in the merge editor over the graph,
 *  in place of any view shown (#707). What the merge editor reads of it, from
 *  `conflictSides` (#703): only a file it can take is sent. */
export type ShowMergeMessage = {
  command: "showMerge";
  title: string;
  /** The repository, which the save names (`saveMergeResult`). */
  repo: string;
  /** The file, repository-relative and `/`-separated: its name tells the
   *  editors what language to colour it as, and the save writes it. */
  path: string;
  base: string;
  ours: string;
  theirs: string;
  /** The working tree's file: what the result starts as, so nothing already
   *  done in it — by hand, or by git's rerere — is lost. */
  working: string;
  /** The merge cut into blocks, which the result is made of. */
  blocks: MergeBlock[];
  /** The stages read, which the save checks are still the file's. */
  stages: ConflictStages;
  strings: MergeEditorStrings;
};

/** Host → page: the merge editor's save was not made — the user, asked
 *  because conflict markers remain in it, declined (#707). The editor stays
 *  open, as it was. */
export type MergeSaveDeclinedMessage = { command: "mergeSaveDeclined"; path: string };

/** Page → host: open the conflicted `path`, repository-relative, in the merge
 *  editor (#707) — or nothing, when the merge editor cannot take it. */
export type MergeEditorOpenRequest = { command: "mergeEditorOpen"; path: string };

/** The graph's own answer to the merge editor's save (`saveMergeResult`,
 *  #703), as it reaches the page beside the graph's: what the merge editor
 *  reads of it. */
export type SaveMergeAnswer = {
  command: "saveMergeResult";
  status: string | null;
  saveMergeFailure: SaveMergeFailure | null;
};

/** What the host sends the panel over the graph: a diff, a file, or a
 *  conflict to merge — and what came of the merge's save. */
export type ViewerMessage =
  | ShowDiffMessage
  | ShowFileMessage
  | ShowMergeMessage
  | MergeSaveDeclinedMessage;

/** Checked by the compiler: a diff shares the page's `message` event with the
 *  graph's answers, and one named like them would be taken for one
 *  (ADR-0031). */
export const DIFF_COMMANDS_STAY_APART: NoCommandShared<
  ShowDiffMessage["command"],
  ResponseMessage["command"]
> &
  NoCommandShared<DiffHunkRequest["command"], RequestMessage["command"]> = true;

/** As `DIFF_COMMANDS_STAY_APART`, for a file. */
export const FILE_COMMANDS_STAY_APART: NoCommandShared<
  ShowFileMessage["command"],
  ResponseMessage["command"]
> = true;

/** As `DIFF_COMMANDS_STAY_APART`, for the merge editor (#707). Its save is
 *  the graph's own action, and its answer the graph's. */
export const MERGE_COMMANDS_STAY_APART: NoCommandShared<
  ShowMergeMessage["command"] | MergeSaveDeclinedMessage["command"],
  ResponseMessage["command"]
> &
  NoCommandShared<MergeEditorOpenRequest["command"], RequestMessage["command"]> = true;

function isDiffDocument(value: unknown): value is DiffDocument {
  return isRecord(value) && typeof value.path === "string" && typeof value.content === "string";
}

const isArea = (value: unknown): value is HunkArea => value === "staged" || value === "unstaged";

const isSpan = (value: unknown) =>
  isRecord(value) && Number.isInteger(value.start) && Number.isInteger(value.count);

function isDiffHunks(value: unknown): value is DiffHunks {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    isArea(value.area) &&
    typeof value.token === "string" &&
    typeof value.label === "string" &&
    typeof value.name === "string" &&
    typeof value.keyboard === "string" &&
    Array.isArray(value.hunks) &&
    value.hunks.every((hunk) => isRecord(hunk) && isSpan(hunk.original) && isSpan(hunk.modified))
  );
}

/** Whether `data`, heard on the page's `message` channel, is a diff to show. */
export function isShowDiffMessage(data: unknown): data is ShowDiffMessage {
  return (
    isRecord(data) &&
    data.command === "showDiff" &&
    typeof data.title === "string" &&
    isDiffDocument(data.original) &&
    isDiffDocument(data.modified) &&
    (data.revealLine === null || typeof data.revealLine === "number") &&
    (data.notShown === null || typeof data.notShown === "string") &&
    isRecord(data.strings) &&
    (data.hunks === undefined || isDiffHunks(data.hunks)) &&
    (data.said === undefined || typeof data.said === "string") &&
    (data.answers === undefined || Number.isInteger(data.answers))
  );
}

/** Whether `data`, posted by a Tab's page, is a hunk to stage or unstage. */
export function isDiffHunkRequest(data: unknown): data is DiffHunkRequest {
  return (
    isRecord(data) &&
    data.command === "diffHunk" &&
    typeof data.path === "string" &&
    isArea(data.area) &&
    typeof data.token === "string" &&
    Number.isInteger(data.hunk) &&
    (data.hunk as number) >= 0 &&
    Number.isInteger(data.asked)
  );
}

/** Whether `data`, heard on the page's `message` channel, is a file to show. */
export function isShowFileMessage(data: unknown): data is ShowFileMessage {
  return (
    isRecord(data) &&
    data.command === "showFile" &&
    typeof data.title === "string" &&
    isDiffDocument(data.file) &&
    (data.notShown === null || typeof data.notShown === "string") &&
    isRecord(data.strings) &&
    (data.blame === undefined ||
      (isRecord(data.blame) &&
        Number.isSafeInteger(data.blame.file) &&
        typeof data.blame.show === "boolean" &&
        isRecord(data.blame.strings)))
  );
}

const isLineRange = (value: unknown): value is LineRange =>
  isRecord(value) &&
  Number.isSafeInteger(value.start) &&
  (value.start as number) >= 1 &&
  Number.isSafeInteger(value.count) &&
  (value.count as number) >= 0;

function isMergeBlock(value: unknown): value is MergeBlock {
  if (!isRecord(value)) return false;
  if (value.kind === "merged") return typeof value.text === "string";
  return (
    value.kind === "conflict" &&
    typeof value.ours === "string" &&
    typeof value.base === "string" &&
    typeof value.theirs === "string" &&
    isLineRange(value.oursLines) &&
    isLineRange(value.theirsLines)
  );
}

const isStageId = (value: unknown) => value === null || typeof value === "string";

const MERGE_STRINGS: readonly (keyof MergeEditorStrings)[] = [
  "ours",
  "theirs",
  "result",
  "acceptOurs",
  "acceptTheirs",
  "acceptName",
  "edited",
  "unresolved",
  "keyboard",
  "remainingNone",
  "remainingOne",
  "remainingMany",
  "save",
  "cancel",
  "discardQuestion",
  "discard",
  "notConflicted",
  "stagesChanged",
  "stillConflicted",
  "saveFailed",
  "cannotShow",
  "unplaced"
];

/** Whether `data`, heard on the page's `message` channel, is a conflict to
 *  show in the merge editor. */
export function isShowMergeMessage(data: unknown): data is ShowMergeMessage {
  const strings = isRecord(data) ? data.strings : undefined;
  const stages = isRecord(data) ? data.stages : undefined;
  return (
    isRecord(data) &&
    data.command === "showMerge" &&
    typeof data.title === "string" &&
    typeof data.repo === "string" &&
    typeof data.path === "string" &&
    typeof data.base === "string" &&
    typeof data.ours === "string" &&
    typeof data.theirs === "string" &&
    typeof data.working === "string" &&
    Array.isArray(data.blocks) &&
    data.blocks.every(isMergeBlock) &&
    isRecord(stages) &&
    isStageId(stages.base) &&
    isStageId(stages.ours) &&
    isStageId(stages.theirs) &&
    isRecord(strings) &&
    MERGE_STRINGS.every((key) => typeof strings[key] === "string")
  );
}

/** Whether `data`, heard on the page's `message` channel, says a merge's
 *  save was declined. */
export function isMergeSaveDeclinedMessage(data: unknown): data is MergeSaveDeclinedMessage {
  return isRecord(data) && data.command === "mergeSaveDeclined" && typeof data.path === "string";
}

/** Whether `data`, heard on the page's `message` channel, is the graph's
 *  answer to a merge editor's save. */
export function isSaveMergeAnswer(data: unknown): data is SaveMergeAnswer {
  return (
    isRecord(data) &&
    data.command === "saveMergeResult" &&
    (data.status === null || typeof data.status === "string") &&
    (data.saveMergeFailure === null ||
      data.saveMergeFailure === "notConflicted" ||
      data.saveMergeFailure === "stagesChanged" ||
      data.saveMergeFailure === "stillConflicted")
  );
}

/** Whether `data`, posted by a Tab's page, asks for a file's merge editor. */
export function isMergeEditorOpenRequest(data: unknown): data is MergeEditorOpenRequest {
  return isRecord(data) && data.command === "mergeEditorOpen" && typeof data.path === "string";
}
