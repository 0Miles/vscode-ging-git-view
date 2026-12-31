/* What the desktop host and a Tab's page say to each other about the worktree
 * cleanup dialog (#759, ADR-0045). The page's half goes with the side views'
 * requests (`SideViewRequest`), the Worktrees view being where the dialog is
 * opened from.
 *
 * The dialog is the Tab's, not the page's: removing the worktree the Tab is on
 * switches the Tab back to the main worktree, whose page takes this one's
 * place in the middle of a batch. So the host keeps what the dialog shows and
 * sends it whole each time, to whichever page the Tab has by then; the page
 * keeps only what the user has ticked. */

import type { CleanupCandidateFacts, WorktreeCleanupCandidate } from "@ging/shared/types";
import { isRecord } from "@ging/webview/desktop/protocolGuards";

/** A worktree as the dialog names it, worded by the host. */
type WorktreeCleanupName = {
  /** Its folder, as git listed it: what the page names it by. */
  path: string;
  /** Its folder's name. */
  label: string;
  /** Its branch, or its commit's short SHA when detached. */
  at: string;
};

/** A worktree the user may tick. */
export type WorktreeCleanupRow = WorktreeCleanupName & {
  candidate: WorktreeCleanupCandidate;
  /** Whether it is suggested for cleanup; the others are drawn folded away
   *  after the ones that are. */
  suggested: boolean;
  /** What put it on the list: its folder not there, merged, squash merged,
   *  idle N days. */
  facts: string[];
  /** Its state: an operation in progress, uncommitted changes, this Tab's,
   *  open in another Tab. */
  marks: string[];
  /** What ticking it loses, said beside it, a line each; null when nothing is
   *  known to be. */
  loss: string | null;
  /** Why it cannot be removed now, which greys its checkbox out; else null. */
  refused: string | null;
};

/** What came of one worktree of the batch, or how far it is: the host's
 *  `WorktreeBatchOutcome`, and the states before one. */
export type WorktreeCleanupOutcome =
  | { kind: "waiting" }
  | { kind: "running" }
  | { kind: "removed" }
  | { kind: "folderLeft"; reason: string }
  | { kind: "failed"; reason: string }
  | { kind: "skipped"; reason: string }
  | { kind: "notRun" };

/** A worktree the batch was asked to remove. */
export type WorktreeCleanupResult = WorktreeCleanupName & {
  /** Its local branch; null when its HEAD was detached. */
  branch: string | null;
  outcome: WorktreeCleanupOutcome;
};

/** What the dialog shows now. */
export type WorktreeCleanupView =
  | {
      phase: "choosing";
      /** Counts the Tab's openings: another number is another dialog, whose
       *  ticks start over. */
      dialog: number;
      /** The suggested ones, then the others, each in the order of the
       *  Worktrees view. */
      rows: WorktreeCleanupRow[];
      /** How many are suggested, or that none is. */
      intro: string;
      /** One-off lines above the list: a check stopped, no default branch. */
      notices: string[];
      /** How far the deep check is while it runs; null otherwise. */
      scan: string | null;
    }
  | {
      phase: "running";
      rows: WorktreeCleanupResult[];
      /** The user stopped it: the worktree being removed is the last. */
      stopping: boolean;
    }
  | {
      phase: "done";
      /** The repository the Tab shows now — the main worktree, when the batch
       *  removed the one it was on: where the branches are deleted. */
      repo: string;
      rows: WorktreeCleanupResult[];
      notices: string[];
      /** The branches to delete now: those of the worktrees removed, but
       *  for the exempt. Null when the user did not ask for it. Sent once, so they
       *  are deleted once. */
      branches: string[] | null;
    };

/** The dialog's own words. */
export type WorktreeCleanupReason = "prunable" | keyof CleanupCandidateFacts;

export type WorktreeCleanupStrings = {
  title: string;
  /** Ticks the suggested ones: never one folded away. */
  selectAll: string;
  /** What each reason a worktree is suggested for reads as, over the checkbox
   *  that ticks every one suggested for it, and what that says it does (`{0}`
   *  the reason). */
  reasons: Record<WorktreeCleanupReason, string>;
  selectReason: string;
  /** Over the ones not suggested: `{0}` is how many, `{1}` how many of them
   *  are ticked, said once one is. */
  others: string;
  othersSelected: string;
  stopScan: string;
  /** What a removal does whichever worktrees are ticked, a line each. */
  notes: string[];
  deleteBranches: string;
  remove: string;
  cancel: string;
  /** While the batch runs. */
  running: string;
  stopping: string;
  /** Over the summary. */
  done: string;
  close: string;
  reveal: string;
  outcomes: Record<WorktreeCleanupOutcome["kind"], string>;
  /** `{0}` is the branch, `{1}` why. */
  branchDeleted: string;
  branchKept: string;
  /** Why a branch was kept: its worktree still there; it is the default one,
   *  or one always shown; the graph busy with another batch of branches. */
  worktreeStays: string;
  branchExempt: string;
  batchBusy: string;
};

/** Host → page: show this, in place of what the dialog showed. */
export type WorktreeCleanupMessage = {
  command: "sideViewWorktreeCleanup";
  view: WorktreeCleanupView;
  strings: WorktreeCleanupStrings;
};

/** Page → host, with the side views' requests. */
export type WorktreeCleanupRequest =
  /** Open the dialog on the Tab's repository: the Worktrees view's Clean Up. */
  | { command: "sideViewCleanUpWorktrees" }
  /** Stop the deep check: what it found so far is listed. */
  | { command: "sideViewWorktreeCleanupStopScan" }
  /** Remove the worktrees at these paths, each listed last: the dialog is the
   *  one confirmation (ADR-0017). `force` when its row said its uncommitted
   *  changes are lost, `loseAutostash` when it said those set aside are,
   *  `loseSubmodules` when it said its submodules are deleted. */
  | {
      command: "sideViewWorktreeCleanupRun";
      rows: { path: string; force: boolean; loseAutostash: boolean; loseSubmodules: boolean }[];
      deleteBranches: boolean;
    }
  /** Stop the batch after the worktree being removed. */
  | { command: "sideViewWorktreeCleanupStop" }
  /** Show the folder a removal left behind in the system's file manager. */
  | { command: "sideViewWorktreeCleanupReveal"; path: string }
  /** The user closed the dialog. */
  | { command: "sideViewWorktreeCleanupClose" };

/** Whether `data`, heard on the page's `message` channel, is the dialog's. */
export function isWorktreeCleanupMessage(data: unknown): data is WorktreeCleanupMessage {
  return (
    isRecord(data) &&
    data.command === "sideViewWorktreeCleanup" &&
    isRecord(data.view) &&
    Array.isArray(data.view.rows) &&
    isRecord(data.strings)
  );
}

/** Whether `data`, posted by a Tab's page, is one of the dialog's requests,
 *  every field checked. */
export function isWorktreeCleanupRequest(data: unknown): data is WorktreeCleanupRequest {
  if (!isRecord(data)) return false;
  switch (data.command) {
    case "sideViewCleanUpWorktrees":
    case "sideViewWorktreeCleanupStopScan":
    case "sideViewWorktreeCleanupStop":
    case "sideViewWorktreeCleanupClose":
      return true;
    case "sideViewWorktreeCleanupRun":
      return (
        typeof data.deleteBranches === "boolean" &&
        Array.isArray(data.rows) &&
        data.rows.every(
          (row: unknown) =>
            isRecord(row) &&
            typeof row.path === "string" &&
            typeof row.force === "boolean" &&
            typeof row.loseAutostash === "boolean" &&
            typeof row.loseSubmodules === "boolean"
        )
      );
    case "sideViewWorktreeCleanupReveal":
      return typeof data.path === "string";
    default:
      return false;
  }
}
