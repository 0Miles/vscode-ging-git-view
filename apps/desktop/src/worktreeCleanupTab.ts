/* A Tab's worktree cleanup dialog (#759): what it lists, the deep check it
 * starts as it opens, the batch the user confirms in it (`removeMany`, #758)
 * and what came of each worktree.
 *
 * The Tab's, not a graph instance's: a batch that removes the worktree the Tab
 * is on takes the Tab back to its main worktree, and with it goes the page the
 * dialog was opened in, instance and all (ADR-0034). What the dialog shows is
 * kept here and drawn again in the page that takes its place (`attach`). A
 * dialog still being chosen in goes with its page: nothing was asked for yet,
 * and the user is the one who left. The Tab closed, the batch stops after the
 * worktree it is removing.
 *
 * Nothing is asked twice (ADR-0017): the dialog is the confirmation, each row
 * the user ticks saying what it loses. The branches of the worktrees removed
 * are deleted by the page, in its graph's batch delete (ADR-0033): this names
 * them, once, to the page that shows the summary. */

import type { WorktreeCleanup } from "@ging/core/extension/worktreeCleanupService";
import { nothingToClean } from "@ging/core/extension/worktreeCleanupService";
import type { WorktreeBatchOutcome } from "@ging/core/extension/worktreeRemoval";
import type { HostLogger, L10n } from "@ging/core/host/ports";
import type { WorktreeEntry, WorktreeInProgress } from "@ging/shared/backend/types";
import { idleDays } from "@ging/shared/backend/utils/idleDays";
import type { WorktreeCleanupCandidate, WorktreeCleanupPayload } from "@ging/shared/types";
import type {
  WorktreeCleanupMessage,
  WorktreeCleanupRequest,
  WorktreeCleanupResult,
  WorktreeCleanupRow,
  WorktreeCleanupStrings,
  WorktreeCleanupView
} from "@ging/webview/desktop/worktreeCleanup/protocol";

import {
  cannotRemove,
  cannotRemoveMessage,
  currentListed,
  type RemovableTabs
} from "./worktreeRemovable";
import type { WorktreeRemover } from "./worktreeRemoval";

type RemoveMany = WorktreeRemover["removeMany"];

/** The Tab's page the dialog is shown in now. */
export type WorktreeCleanupPage = {
  /** The worktree it is on: the Tab's current one. */
  repo: string;
  post(message: WorktreeCleanupMessage): void;
  /** Said natively, over the window. */
  say(message: string): void;
  sayError(message: string): void;
};

export type WorktreeCleanupTabDeps = {
  /** Core's candidates and their deep check (#757). */
  cleanup: Pick<WorktreeCleanup, "build" | "scan">;
  /** Git's listing of the worktrees, the main one first, run in the working
   *  tree — or bare repository — `at`. */
  list(at: string): Promise<WorktreeEntry[]>;
  /** The window's Tabs, as the Worktrees view asks them (`cannotRemove`). */
  tabs: RemovableTabs;
  /** The Tab's batch removal (`WorktreeRemover.removeMany`); null as it is
   *  once the Tab is gone. */
  removeMany(
    rows: Parameters<RemoveMany>[1],
    list: Parameters<RemoveMany>[2],
    options: Parameters<RemoveMany>[3]
  ): ReturnType<RemoveMany>;
  /** Show `folder` in the system's file manager. */
  reveal(folder: string): void;
  l10n: L10n;
  logger: Pick<HostLogger, "logError">;
  nowMs(): number;
};

export type WorktreeCleanupTab = {
  /** `page` listens now: what the dialog shows is shown in it. */
  attach(page: WorktreeCleanupPage): void;
  /** `page` is gone, or loading anew. Nothing when another took its place. */
  detach(page: WorktreeCleanupPage): void;
  /** What the attached page asked. Settles once what it started has. */
  receive(message: WorktreeCleanupRequest): Promise<void>;
  /** The Tabs changed, or whether one waits for an answer: which worktrees
   *  can be removed is said again. */
  tabsChanged(): void;
  /** The Tab is closed: nothing more is started. */
  dispose(): void;
};

/** A commit's SHA, as short as a row shows it. */
const SHORT_SHA = 7;

/** Each operation's name, as the graph's conflict banner words it. */
const OPERATION_KEY: Record<WorktreeInProgress["operation"], string> = {
  merge: "conflict.op.merge",
  rebase: "conflict.op.rebase",
  cherrypick: "conflict.op.cherryPick",
  revert: "conflict.op.revert",
  bisect: "desktop.worktreeCleanup.bisect"
};

/** Git no longer has the worktree: a folder left behind holds no branch. */
const removed = ({ outcome }: WorktreeCleanupResult) =>
  outcome.kind === "removed" || outcome.kind === "folderLeft";

/** `row` once the batch is over: what never started, or never answered, did
 *  not run. */
const ended = (row: WorktreeCleanupResult): WorktreeCleanupResult =>
  row.outcome.kind === "waiting" || row.outcome.kind === "running"
    ? { ...row, outcome: { kind: "notRun" } }
    : row;

type Choosing = {
  phase: "choosing";
  dialog: number;
  payload: WorktreeCleanupPayload;
  /** Git's listing: the main worktree first. */
  listed: readonly WorktreeEntry[];
  /** The deep check while it runs. */
  scan: { cancelled: boolean; done: number; total: number } | null;
  notice: string | null;
};
type Running = { phase: "running"; rows: WorktreeCleanupResult[]; stop: AbortController };
type Done = {
  phase: "done";
  rows: WorktreeCleanupResult[];
  notices: string[];
  branches: string[] | null;
  /** A page has it: the one after it, a reload's, has no dialog. */
  shown: boolean;
};

export function createWorktreeCleanupTab(deps: WorktreeCleanupTabDeps): WorktreeCleanupTab {
  const { l10n } = deps;
  let page: WorktreeCleanupPage | null = null;
  let state: Choosing | Running | Done | null = null;
  /** The number of the last opening asked for: one overtaken, or whose page
   *  went meanwhile, opens nothing. */
  let opening = 0;
  /** An opening is being read. */
  let reading = false;

  const strings: WorktreeCleanupStrings = (() => {
    const t = (key: string) => l10n.t("desktop.worktreeCleanup." + key);
    return {
      title: t("title"),
      selectAll: t("selectAll"),
      reasons: {
        prunable: t("prunable"),
        merged: l10n.t("dialog.cleanup.factMerged"),
        redundant: l10n.t("dialog.cleanup.factRedundant"),
        inactive: l10n.t("dialog.cleanup.factInactive")
      },
      selectReason: t("selectFact"),
      others: t("others"),
      othersSelected: t("othersSelected"),
      stopScan: l10n.t("dialog.cleanup.scanStop"),
      notes: [
        t("noteIgnored"),
        t("noteLinks"),
        t("notePrunable"),
        t("noteCurrent"),
        t("noteElsewhere")
      ],
      deleteBranches: t("deleteBranches"),
      remove: t("remove"),
      cancel: t("cancel"),
      running: t("running"),
      stopping: t("stopping"),
      done: t("done"),
      close: t("close"),
      reveal: l10n.t("worktree.remove.reveal"),
      outcomes: {
        waiting: t("outcome.waiting"),
        running: t("outcome.running"),
        removed: t("outcome.removed"),
        folderLeft: t("outcome.folderLeft"),
        failed: t("outcome.failed"),
        skipped: t("outcome.skipped"),
        notRun: t("outcome.notRun")
      },
      branchDeleted: t("branchDeleted"),
      branchKept: t("branchKept"),
      worktreeStays: t("worktreeStays"),
      branchExempt: t("branchExempt"),
      batchBusy: t("batchBusy")
    };
  })();

  const nameOf = (candidate: WorktreeCleanupCandidate) => ({
    path: candidate.path,
    label: candidate.path.split("/").findLast((part) => part !== "") ?? candidate.path,
    at: candidate.branch ?? candidate.head.slice(0, SHORT_SHA)
  });

  /** What lists a row, as words: never one label for all, each promising such
   *  different things. */
  const factsOf = ({ facts, prunable, lastActivitySec }: WorktreeCleanupCandidate): string[] => {
    const words: string[] = [];
    if (prunable) words.push(l10n.t("desktop.worktreeCleanup.prunable"));
    if (facts.merged) words.push(l10n.t("dialog.cleanup.factMerged"));
    if (facts.redundant) words.push(l10n.t("dialog.cleanup.factRedundant"));
    if (facts.inactive) {
      words.push(
        lastActivitySec === undefined
          ? l10n.t("dialog.cleanup.factInactive")
          : l10n.t("dialog.cleanup.idleDays", idleDays(lastActivitySec, deps.nowMs() / 1000))
      );
    }
    return words;
  };

  /** What removing the worktree loses, a line each: the operation in progress,
   *  the changes it set aside, its submodules, the changes in the worktree. */
  const lossOf = ({ changes, inProgress, submodules }: WorktreeCleanupCandidate): string | null => {
    const lines = [
      ...(inProgress === null ? [] : [l10n.t("desktop.worktreeCleanup.abandonLoss")]),
      ...(inProgress?.autostash ? [l10n.t("desktop.worktreeCleanup.autostashLoss")] : []),
      ...(submodules ? [l10n.t("desktop.worktreeCleanup.submodulesLoss")] : []),
      ...(changes === "dirty" ? [l10n.t("desktop.worktreeCleanup.dirtyLoss")] : [])
    ];
    return lines.length === 0 ? null : lines.join("\n");
  };

  /** The rows to tick: the candidates, then the other worktrees, that git
   *  still lists, each with why the Tabs
   *  as they are now keep it, by the rule the batch refuses it by. */
  const rowsOf = ({ payload, listed }: Choosing, repo: string): WorktreeCleanupRow[] => {
    const current = currentListed(listed, repo);
    const suggested = new Set(payload.candidates);
    return [...payload.candidates, ...payload.others].flatMap((candidate) => {
      const at = listed.findIndex((entry) => entry.path === candidate.path);
      if (at === -1) return [];
      const why = cannotRemove(listed, at, current, deps.tabs);
      const own = candidate.path === current;
      return [
        {
          ...nameOf(candidate),
          candidate,
          suggested: suggested.has(candidate),
          facts: factsOf(candidate),
          marks: [
            ...(candidate.inProgress === null
              ? []
              : [
                  l10n.t(
                    "desktop.worktreeCleanup.inProgress",
                    l10n.t(OPERATION_KEY[candidate.inProgress.operation])
                  )
                ]),
            ...(candidate.changes === "dirty" ? [l10n.t("desktop.worktreeCleanup.dirty")] : []),
            ...(candidate.changes === "unknown"
              ? [l10n.t("desktop.worktreeCleanup.unknownChanges")]
              : []),
            ...(own ? [l10n.t("desktop.worktreeCleanup.current")] : []),
            ...(!own && deps.tabs.shownElsewhere(candidate.path)
              ? [l10n.t("desktop.worktreeCleanup.openElsewhere")]
              : [])
          ],
          loss: lossOf(candidate),
          refused: why === null ? null : cannotRemoveMessage(l10n, why)
        }
      ];
    });
  };

  const viewOf = (now: Choosing | Running | Done, repo: string): WorktreeCleanupView => {
    switch (now.phase) {
      case "choosing": {
        const rows = rowsOf(now, repo);
        const suggested = rows.filter((row) => row.suggested).length;
        return {
          phase: "choosing",
          dialog: now.dialog,
          rows,
          intro:
            suggested > 0
              ? l10n.t("desktop.worktreeCleanup.intro", suggested)
              : now.scan === null
                ? l10n.t("desktop.worktreeCleanup.noneSuggested")
                : l10n.t("desktop.worktreeCleanup.noneYet"),
          notices: [
            ...(now.notice === null ? [] : [now.notice]),
            ...(now.payload.defaultBranch === null
              ? [l10n.t("desktop.worktreeCleanup.noDefaultBranch")]
              : [])
          ],
          scan:
            now.scan === null
              ? null
              : l10n.t("dialog.cleanup.scanning", now.scan.done, now.scan.total)
        };
      }
      case "running":
        return { phase: "running", rows: now.rows, stopping: now.stop.signal.aborted };
      case "done":
        return {
          phase: "done",
          repo,
          rows: now.rows,
          notices: now.notices,
          branches: now.branches
        };
    }
  };

  /** Show what the dialog is at now, in the page there is; with none, the
   *  next one attached is shown it. */
  const show = () => {
    if (page === null || state === null) return;
    if (state.phase === "done") {
      if (state.shown) return;
      state.shown = true;
    }
    page.post({ command: "sideViewWorktreeCleanup", view: viewOf(state, page.repo), strings });
  };

  /** The dialog being chosen in is `dialog` still. */
  const choosing = (dialog: number): Choosing | null =>
    state?.phase === "choosing" && state.dialog === dialog ? state : null;

  /** The deep check of dialog `dialog`, whose list grows by what it finds —
   *  stopped or not. */
  const scan = async (repo: string, dialog: number, run: NonNullable<Choosing["scan"]>) => {
    let found: Partial<Choosing>;
    try {
      const { payload, cancelled } = await deps.cleanup.scan(repo, {
        isCancelled: () => run.cancelled,
        onProgress: (done, total) => {
          run.done = done;
          run.total = total;
          if (choosing(dialog) !== null) show();
        }
      });
      found = {
        payload,
        listed: await deps.list(repo),
        notice: cancelled ? l10n.t("desktop.worktreeCleanup.scanCancelled") : null
      };
    } catch (e: unknown) {
      deps.logger.logError(`worktree cleanup: the deep check of ${repo} failed: ${String(e)}`);
      found = { notice: l10n.t("desktop.worktreeCleanup.scanFailed") };
    }
    const now = choosing(dialog);
    if (now === null) return;
    state = { ...now, ...found, scan: null };
    show();
  };

  /** Read what there is to clean up in `asker`'s repository, and open the
   *  dialog on it — or say there is nothing, opening none. */
  const open = async (asker: WorktreeCleanupPage): Promise<void> => {
    // One is up, or on its way: a second click opens no other.
    if (reading || state !== null) {
      show();
      return;
    }
    const dialog = ++opening;
    const { repo } = asker;
    let payload: WorktreeCleanupPayload;
    let listed: WorktreeEntry[];
    reading = true;
    try {
      [{ payload }, listed] = await Promise.all([
        deps.cleanup.build(repo, { hard: true }),
        deps.list(repo)
      ]);
    } catch (e: unknown) {
      deps.logger.logError(`worktree cleanup: cannot read ${repo}: ${String(e)}`);
      if (dialog === opening) asker.sayError(l10n.t("desktop.worktreeCleanup.failed"));
      return;
    } finally {
      reading = false;
    }
    if (dialog !== opening) return;
    if (nothingToClean(payload)) {
      asker.say(l10n.t("desktop.worktreeCleanup.none"));
      return;
    }
    // Unasked, unlike the branches' (ADR-0045): there are few worktrees.
    const run =
      payload.scannable === 0 ? null : { cancelled: false, done: 0, total: payload.scannable };
    state = { phase: "choosing", dialog, payload, listed, scan: run, notice: null };
    show();
    if (run !== null) await scan(repo, dialog, run);
  };

  /** Remove the worktrees `asked` names, of those the user may tick now, in
   *  the list's order. */
  const run = async (
    asked: Extract<WorktreeCleanupRequest, { command: "sideViewWorktreeCleanupRun" }>
  ): Promise<void> => {
    if (state?.phase !== "choosing" || page === null) return;
    const { listed } = state;
    const ticked = rowsOf(state, page.repo).flatMap((row) => {
      const found = asked.rows.find(({ path }) => path === row.path);
      return found === undefined || row.refused !== null ? [] : [{ row, asked: found }];
    });
    if (ticked.length === 0) {
      show();
      return;
    }
    if (state.scan !== null) state.scan.cancelled = true;
    const stop = new AbortController();
    const now: Running = {
      phase: "running",
      stop,
      rows: ticked.map(({ row }) => ({
        path: row.path,
        label: row.label,
        at: row.at,
        branch: row.candidate.branch,
        outcome: { kind: "waiting" }
      }))
    };
    state = now;
    show();
    /** Row `index` is at `outcome` now. */
    const at = (index: number, outcome: WorktreeBatchOutcome | { kind: "running" }) => {
      now.rows = now.rows.with(index, { ...now.rows[index], outcome });
    };
    const main = listed[0].path;
    let notice: string | null = null;
    try {
      const outcomes = await deps.removeMany(
        ticked.map(({ row, asked: { force, loseAutostash, loseSubmodules } }) => ({
          worktree: row.path,
          force,
          loseAutostash,
          loseSubmodules,
          prunable: row.candidate.prunable,
          // As the facts were measured, not as `listed`: that is read after
          // the deep check, which a commit may be made during (#780).
          shown: { branch: row.candidate.branch, head: row.candidate.head }
        })),
        // From the main worktree: the Tab's own may be gone by then.
        () => deps.list(main),
        {
          signal: stop.signal,
          onProgress: (index, outcome) => {
            at(index, outcome);
            show();
          }
        }
      );
      if (outcomes === "busy") notice = l10n.t("worktree.remove.busy");
      else if (outcomes === null) notice = l10n.t("desktop.worktreeCleanup.notStarted");
      else outcomes.forEach((outcome, index) => at(index, outcome));
    } catch (e: unknown) {
      deps.logger.logError(`worktree cleanup: the batch failed: ${String(e)}`);
      notice = l10n.t("desktop.worktreeCleanup.notStarted");
    }
    const rows = now.rows.map(ended);
    state = {
      phase: "done",
      rows,
      notices: notice === null ? [] : [notice],
      branches: asked.deleteBranches
        ? [
            ...new Set(
              rows.flatMap((r, index) =>
                removed(r) && r.branch !== null && !ticked[index].row.candidate.branchExempt
                  ? [r.branch]
                  : []
              )
            )
          ]
        : null,
      shown: false
    };
    show();
  };

  /** What is being chosen in, or read to be, is given up. */
  const abandon = () => {
    opening++;
    if (state?.phase !== "choosing") return;
    if (state.scan !== null) state.scan.cancelled = true;
    state = null;
  };

  return {
    attach: (next) => {
      page = next;
      // Shown already, in the page this one takes the place of.
      if (state?.phase === "done" && state.shown) state = null;
      show();
    },
    detach: (gone) => {
      if (page !== gone) return;
      page = null;
      abandon();
    },
    receive: async (message) => {
      if (page === null) return;
      switch (message.command) {
        case "sideViewCleanUpWorktrees":
          await open(page);
          break;
        case "sideViewWorktreeCleanupStopScan":
          if (state?.phase === "choosing" && state.scan !== null) state.scan.cancelled = true;
          break;
        case "sideViewWorktreeCleanupRun":
          await run(message);
          break;
        case "sideViewWorktreeCleanupStop":
          if (state?.phase !== "running") break;
          state.stop.abort();
          show();
          break;
        case "sideViewWorktreeCleanupReveal":
          // Only a folder the batch left: a page is not taken at its word.
          if (
            state?.phase === "done" &&
            state.rows.some((r) => r.path === message.path && r.outcome.kind === "folderLeft")
          ) {
            deps.reveal(message.path);
          }
          break;
        case "sideViewWorktreeCleanupClose":
          abandon();
          if (state?.phase === "done") state = null;
          break;
      }
    },
    tabsChanged: () => {
      if (state?.phase === "choosing") show();
    },
    dispose: () => {
      page = null;
      abandon();
      if (state?.phase === "running") state.stop.abort();
    }
  };
}
