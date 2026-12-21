/* What the desktop host and a Tab's working tree panel say to each other
 * (#403). The panel is a desktop-only screen, the Changes view of the side
 * views' column beside the graph, in the same page, so its messages share the page's `message` event and the host's
 * channel with the graph's, and stay out of `RequestMessage` /
 * `ResponseMessage` (ADR-0031). */

import type {
  AmendBasis,
  AmendRefusal,
  CommitRefusal,
  GitOperation,
  HunkArea,
  WorkingTreeChange,
  WorkingTreeStatus
} from "@ging/shared/backend/types";
import type { RequestMessage, ResponseMessage } from "@ging/shared/types";
import type { ChildRebaseProgressStrings } from "@ging/webview/childRebaseProgress";
import { type ConflictOpener, isConflictOpener } from "@ging/webview/desktop/conflictOpen/protocol";
import {
  isRecord,
  isStringArray,
  type NoCommandShared
} from "@ging/webview/desktop/protocolGuards";

/** The panel's words, in the host's language: they come with every status,
 *  so the panel needs none of the graph's strings. */
export type WorkingTreeStrings = {
  /** The view's heading in the side views' column. */
  title: string;
  /** Its heading's button that reads the working tree anew. */
  refresh: string;
  /** The commit message box's placeholder, naming the platform's shortcut. */
  message: string;
  commit: string;
  staged: string;
  unstaged: string;
  conflicted: string;
  stage: string;
  stageAll: string;
  unstage: string;
  unstageAll: string;
  /** Said in place of the lists when nothing has changed. */
  clean: string;
  /** Under a list cut short: `{0}` is how many rows were left out. */
  more: string;
  /** The heading's "…", holding the buttons with no room beside the title. */
  moreActions: string;
  /** On a submodule's row, which the panel does not stage. */
  submodule: string;
  /** Each kind of change, for the letter's tooltip. */
  changes: Record<WorkingTreeChange, string>;
  /** The amend tick box (#407), and the commit button's label while it is ticked. */
  amend: string;
  amendCommit: string;
  /** The sign-off tick box, and its tooltip. */
  signOff: string;
  signOffDetail: string;
  /** Why HEAD cannot be amended: the tick box's tooltip, and what a refused
   *  amend says. */
  cannotAmend: Record<AmendRefusal, string>;
  /** Asked before amending a pushed HEAD: `{0}` is the remote branches it is on. */
  amendPushed: string;
  /** The button that goes on with it. */
  amendPushedConfirm: string;
  /** git knows no committer. */
  identityUnknown: string;
  /** On a conflicted file's row (#410): its button, which opens it the
   *  host's default way (#411), and its menu's two ways by name. */
  openConflict: string;
  openInMergeEditor: string;
  openInMergeTool: string;
  markResolved: string;
  /** Over the lists while an operation is in progress: `{0}` is its name,
   *  from `operations`. */
  inProgress: string;
  operations: Record<GitOperation, string>;
  /** Under it for a rebase moving child branches along (#702): the branch
   *  it is on and how many are left, filled in by the panel. */
  childRebase: ChildRebaseProgressStrings;
  continue: string;
  abort: string;
  /** A row's button that opens the working tree's file. */
  openFile: string;
  /** Discard Changes: a row's, a folder's, and the unstaged group's
   *  (`discardAll`). */
  discard: string;
  discardAll: string;
  /** Asked before discarding (filled in by the panel): one tracked file's,
   *  `{0}` its name; one untracked file's, deleted; several files', `{0}`
   *  how many, and how many of them are untracked, `{0}` too. */
  discardOne: string;
  deleteOne: string;
  discardMany: string;
  discardManyUntracked: string;
  /** The buttons that go on with it: discarding, or deleting the one
   *  untracked file. */
  discardConfirm: string;
  deleteConfirm: string;
  /** The heading's button switching the lists to a tree of folders, and
   *  back. */
  viewAsTree: string;
  viewAsList: string;
};

/** A commit, or an amend of HEAD (#407). Each flag is sent only when set, so
 *  a plain commit is just its message. */
export type WorkingTreeCommitRequest = {
  command: "workingTreeCommit";
  message: string;
  amend?: true;
  signOff?: true;
  /** The commit the user was told is pushed, and said to amend all the
   *  same: HEAD must still be it, or the host asks again. */
  rewritePushed?: string;
};

/** Page → host. */
export type WorkingTreeRequest =
  | { command: "workingTreeLoad" }
  /** Whole files, each named: "Stage All" names every file listed, never
   *  "everything", which would take in the conflicted ones too. */
  | { command: "workingTreeStage"; paths: string[] }
  | { command: "workingTreeUnstage"; paths: string[] }
  /** Their unstaged changes thrown away, an untracked file deleted, once the
   *  user said so in the panel. Never a conflicted file. */
  | { command: "workingTreeDiscard"; paths: string[] }
  /** The working tree's file opened, as the graph's Open File opens one;
   *  answered with the status as it is. */
  | { command: "workingTreeOpenFile"; path: string }
  | WorkingTreeCommitRequest
  /** A conflicted file opened (#411): `using` the merge editor or the merge
   *  tool configured for git (#410), or without it the host's default way —
   *  the merge tool when one is configured, the merge editor otherwise.
   *  Answered at once, with the status as it is: either stays open as long
   *  as the user works in it, and the graph's refresh after it reads the
   *  panel anew. */
  | { command: "workingTreeOpenConflict"; path: string; using?: ConflictOpener }
  /** Conflicted files marked resolved, each staged whole as it is; the host
   *  asks first when conflict markers remain. */
  | { command: "workingTreeResolve"; paths: string[] }
  /** The operation in progress continued, or aborted. */
  | { command: "workingTreeContinue" }
  | { command: "workingTreeAbort" }
  /** A file's change opened in the diff viewer (#460), where its hunks are
   *  staged or unstaged (#406). Not answered with a status: the host shows
   *  the diff. */
  | WorkingTreeShowDiffRequest;

/** A file of the staged or unstaged list, by its path — and a staged
 *  rename's old one — whose change the host shows in the diff viewer. */
export type WorkingTreeShowDiffRequest = {
  command: "workingTreeShowDiff";
  path: string;
  oldPath?: string;
  area: HunkArea;
};

/** Host → page. */
export type WorkingTreeMessage =
  /** Show the panel — its view opened, the message box given the keyboard:
   *  what the graph's Open Source Control View opens. */
  | { command: "workingTreeShow" }
  /** The answer to each request: the working tree as it is after it, and why
   *  it failed, if it did. */
  | {
      command: "workingTreeStatus";
      /** What it answers. */
      request: WorkingTreeRequest["command"];
      /** `null` when it could not be read. */
      status: WorkingTreeStatus | null;
      /** What an amend of HEAD would start from; `null` when it could not
       *  be read. */
      amend: AmendBasis | null;
      error: string | null;
      /** A commit the host declined to make, and why (#407). */
      refused?: CommitRefusal;
      strings: WorkingTreeStrings;
    };

export type WorkingTreeStatusMessage = Extract<
  WorkingTreeMessage,
  { command: "workingTreeStatus" }
>;

/** Checked by the compiler: a message named like one of the graph's would be
 *  taken by the graph's dispatch, or the host's, for its own (ADR-0031). */
export const WORKING_TREE_COMMANDS_STAY_APART: NoCommandShared<
  WorkingTreeMessage["command"],
  ResponseMessage["command"]
> &
  NoCommandShared<WorkingTreeRequest["command"], RequestMessage["command"]> = true;

/** Whether `data`, posted by a Tab's page, is one of the panel's requests. */
export function isWorkingTreeRequest(data: unknown): data is WorkingTreeRequest {
  if (!isRecord(data)) return false;
  switch (data.command) {
    case "workingTreeLoad":
    case "workingTreeContinue":
    case "workingTreeAbort":
      return true;
    case "workingTreeStage":
    case "workingTreeUnstage":
    case "workingTreeDiscard":
    case "workingTreeResolve":
      return isStringArray(data.paths);
    case "workingTreeOpenFile":
      return typeof data.path === "string";
    case "workingTreeOpenConflict":
      return (
        typeof data.path === "string" && (data.using === undefined || isConflictOpener(data.using))
      );
    case "workingTreeShowDiff":
      return (
        typeof data.path === "string" &&
        (data.oldPath === undefined || typeof data.oldPath === "string") &&
        (data.area === "staged" || data.area === "unstaged")
      );
    case "workingTreeCommit":
      return (
        typeof data.message === "string" &&
        [data.amend, data.signOff].every((flag) => flag === undefined || flag === true) &&
        (data.rewritePushed === undefined || typeof data.rewritePushed === "string")
      );
    default:
      return false;
  }
}

/** Whether `data`, heard on the page's `message` channel, is the panel's. */
export function isWorkingTreeMessage(data: unknown): data is WorkingTreeMessage {
  if (!isRecord(data)) return false;
  if (data.command === "workingTreeShow") return true;
  return data.command === "workingTreeStatus" && isRecord(data.strings);
}
