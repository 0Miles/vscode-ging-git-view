/* The host half of a Tab's Branches, Remotes, Stash and Worktrees side views
 * (#399, #400, #506). The page draws them (packages/webview/src/desktop/sideViews/); this
 * reads what they show through core, as VS Code's side views read it, and
 * answers what they ask. One per webview instance, on its one repository.
 *
 * What it does not do is delegate branch actions to the graph: the graph is
 * in the same page as the side view, which calls it directly (ADR-0033). So
 * there is no `branchActionDelegate` here, nothing held for a reload, and no
 * head guard — that is the page's, which holds the row.
 *
 * A stash's actions are run here, as VS Code's Stash view runs them in its
 * host: the graph's stash dialogs find their stash among the rows it has
 * loaded, and this view lists the stashes it has not (ADR-0029). They are
 * core's own (`LISTED_STASH_ACTIONS`), asked in the page's host prompt
 * overlay, on the stash as it was listed here. */

import * as nodePath from "node:path";

import { formatGitError } from "@ging/core/backend/utils/gitError";
import { relativeAge } from "@ging/core/extension/branchActivity";
import type { BranchFacts, BranchFactsResult } from "@ging/core/extension/branchFacts";
import { showAllRepo } from "@ging/core/extension/branchFilter";
import type { BranchFilterStore } from "@ging/core/extension/branchFilterStore";
import {
  batchNoTargetsMessage,
  resolveSideViewToggle,
  sideViewBranchRoots,
  sideViewBranchTooltip,
  sideViewSearchGroups
} from "@ging/core/extension/branchSideView";
import type { CommitDiffRequest } from "@ging/core/extension/commitDiff";
import type { RemoteCommands, RemoteTarget } from "@ging/core/extension/remoteCommands";
import { type SideViewField, sideViewStateChanged } from "@ging/core/extension/repoSettings";
import { listedWorktreeUnusable } from "@ging/core/extension/repoWorktrees";
import {
  LISTED_STASH_ACTIONS,
  type ListedStashHost,
  loadStashFiles,
  loadStashList,
  type StashFile,
  type StashListItem
} from "@ging/core/extension/stashList";
import { createStashViewWatch } from "@ging/core/extension/stashWatch";
import type { WorktreeCleanupRow } from "@ging/core/extension/worktreeCleanup";
import type {
  Clipboard,
  HostConfig,
  HostLogger,
  L10n,
  Prompts,
  RepoSource
} from "@ging/core/host/ports";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import { displayRef } from "@ging/shared/backend/utils/branchRef";
import type { BranchTreeNode } from "@ging/shared/backend/utils/branchTree";
import { worktreeRefusedOn } from "@ging/shared/backend/utils/worktreeBranch";
import type { GitRepoState } from "@ging/shared/types";
import type {
  SideViewBranches,
  SideViewLayout,
  SideViewMessage,
  SideViewRemote,
  SideViewRequest,
  SideViewRowText,
  SideViewStash,
  SideViewStashFile,
  SideViewStrings,
  SideViewToggleField,
  SideViewWorktree,
  SideViewWorktreeAction
} from "@ging/webview/desktop/sideViews/protocol";

import type { SideViewLayoutStore } from "./sideViewLayout";
import type { WorktreeRefusal } from "./tabWindow";
import type { WorktreeCleanupPage, WorktreeCleanupTab } from "./worktreeCleanupTab";
import { type RefusedAs, refusedMessage } from "./worktreeRefused";
import { cannotRemove, cannotRemoveMessage, currentListed } from "./worktreeRemovable";

/** The page's toggle fields are core's, and core's the page's. */
const SAME_FIELDS: [SideViewField, SideViewToggleField] extends [SideViewToggleField, SideViewField]
  ? true
  : false = true;
void SAME_FIELDS;

export type SideViewsDeps = {
  /** The Tab's repository: the one the views show, and the only one. */
  repo: string;
  /** Into the Tab's page. */
  post(message: SideViewMessage): void;
  branchFacts: Pick<BranchFacts, "facts">;
  filterStore: Pick<BranchFilterStore, "get" | "set" | "onDidChangeFilter">;
  repoSource: Pick<RepoSource, "getRepos" | "updateRepoState">;
  config: Pick<
    HostConfig,
    | "showRemoteBranches"
    | "repoSettingDefaults"
    | "inactiveBranchAlwaysShow"
    | "contextMenuActionsVisibility"
  >;
  l10n: L10n;
  /** The Tab's host prompt overlay: Search Branch is asked there (#459). */
  prompts: Pick<Prompts, "showInformation" | "pickMany">;
  clipboard: Clipboard;
  remoteCommands: Pick<RemoteCommands, "list" | "add" | "editUrl" | "rename" | "remove">;
  /** Fetch one remote, as the Remotes view's Fetch does in VS Code. */
  fetchRemote(repo: string, remote: string): PromiseLike<void>;
  managePullRequestProviders(): void;
  /** The instance's View Reflog, the application menu's own (#459). */
  viewReflog(): PromiseLike<void>;
  /** The column's layout, the app's (sideViewLayout.ts): each Tab's page is
   *  told it, and tells it the width the user dragged to (#459) and the
   *  views the user opened or closed, or dragged into another order. */
  layout: Pick<
    SideViewLayoutStore,
    "get" | "setWidth" | "setSectionOpen" | "onDidChange" | "setOrder" | "onDidChangeOrder"
  >;
  /** Tell the graph whether the repo's remote branches are shown now: it
   *  decides which refs its `git log` walks. */
  setShowRemoteBranches(value: boolean): void;
  /** What core's stash actions run on (#400): the repository's git, and where
   *  they ask — the Tab's host prompt overlay. The list they re-read is this
   *  view's. */
  stash: Omit<ListedStashHost, "refresh">;
  /** How the Stash view watches the repository's stash log, as VS Code's
   *  does (`createStashViewWatch`): git to find the common dir with, and one
   *  non-recursive watch; the rest as `createStashViewWatch` defaults them. */
  stashWatch: Pick<
    Parameters<typeof createStashViewWatch>[0],
    "git" | "watch" | "debounceMs" | "findCommonDir"
  >;
  /** Open a stash file's diff (`Opener.openCommitDiff`); false when it could
   *  not be. */
  openCommitDiff(request: CommitDiffRequest): PromiseLike<boolean>;
  /** A stash's date, as its tooltip shows it. */
  formatDate(unixSec: number): string;
  /** The Worktrees view's (#506): the Tab's repository's worktrees, and
   *  what choosing one does. Null in a standalone worktree Tab (#516), which
   *  has no Worktrees view. */
  worktrees: {
    /** Every worktree of the repository, the main one first; throws when git
     *  cannot list them. */
    list(): Promise<WorktreeEntry[]>;
    /** Switch the Tab to the worktree at `path`, one of the repository's;
     *  settles on whether it did: a busy Tab may be kept where it is, and a
     *  worktree not one to show now is refused, by why (the Tab's checks,
     *  `TabWindow.switchWorktree`, #610). */
    switchTo(path: string): Promise<"switched" | "kept" | WorktreeRefusal>;
    /** Open the worktree at `path`, one of the repository's, in a standalone
     *  worktree Tab (#516) — or bring the Tab showing it to the front; one
     *  not to show now is refused, by why, as `switchTo` refuses it. */
    openInNewTab(path: string): Promise<WorktreeRefusal | null>;
    /** Whether another Tab shows the worktree at `path` now (#516). */
    shownElsewhere(path: string): boolean;
    /** Show the folder at `path`, spelled as the system spells it
     *  (`systemPath`), in the system's file manager. */
    reveal(path: string): void;
    /** Told each listing that landed: what the Tab may switch to. */
    listed(entries: readonly WorktreeEntry[]): void;
    /** Remove the linked worktree at `path` (#510), as listed in `listed` —
     *  the main worktree first, git run there. Settles once it is done with:
     *  removed, or not, which was said. */
    remove(path: string, listed: readonly WorktreeEntry[]): Promise<void>;
    /** Whether the Tab showing the worktree at `path`, or a folder in it —
     *  this one or another — waits for an answer to one of its prompts
     *  (#510, `tabAskingOn`). */
    asking(path: string): boolean;
    /** Add a worktree (#509, core's `WorktreeCommands.addNamed`): on
     *  `branch`, as the Branches view lists it — core tells a local branch
     *  from a remote one by the local branches it reads (#616) — or on one
     *  asked for. Resolves to its path
     *  as git lists it, or null when none was added — dismissed, refused or
     *  failed, which was said. */
    add(branch: string | null): Promise<string | null>;
    /** Add a worktree on a new branch made at `commit`, a full hash (#513,
     *  core's `WorktreeCommands.addAtCommit`): its name, start point and
     *  folder asked. Resolves as `add` does. */
    addAtCommit(commit: string): Promise<string | null>;
    /** Lock, with a reason asked for, or unlock the linked worktree at
     *  `path` (#511, core's `WorktreeCommands`). Each resolves to whether it went through,
     *  as git lists the worktrees afterwards; one that did not was said. */
    lock(path: string): Promise<boolean>;
    unlock(path: string): Promise<boolean>;
    /** The worktrees of `listed` the cleanup dialog would suggest removing,
     *  and why (core's `WorktreeCleanup.suggested`). */
    suggested(listed: readonly WorktreeEntry[]): Promise<WorktreeCleanupRow[]>;
    /** The Tab's worktree cleanup dialog (#759), which outlives this page
     *  when a batch takes the Tab back to its main worktree. */
    cleanup: Pick<WorktreeCleanupTab, "attach" | "detach" | "receive" | "tabsChanged">;
  } | null;
  /** A standalone worktree Tab's (#516), which has no Worktrees view: the
   *  branch menus' Checkout in New Worktree… adds a worktree all the same,
   *  as #509 has it, and the worktree added is opened in a standalone
   *  worktree Tab of its own, this Tab keeping its own (ruling 592-1). Null
   *  in a repository's Tab, whose Worktrees view adds and switches to it
   *  (`worktrees`). */
  standaloneAdd: {
    /** As `worktrees.add`. */
    add(branch: string | null): Promise<string | null>;
    /** Open the worktree at `path`, just added, in a standalone worktree Tab
     *  of its own, in front — or bring the Tab showing it to the front; one
     *  not to show now is refused, by why, as `worktrees.openInNewTab` (#610). */
    openInNewTab(path: string): Promise<WorktreeRefusal | null>;
  } | null;
  logger: Pick<HostLogger, "logError">;
  nowMs(): number;
  /** The system's path module: a worktree's path, as git lists it, is
   *  handed to the system — Reveal — and to the clipboard — Copy Path — in
   *  its spelling (`normalize`), the same for both (#613). The host's own
   *  unless a test says. */
  systemPath?: Pick<typeof nodePath, "normalize">;
};

export type SideViews = {
  /** What the page's side views asked. Settles once what it started has:
   *  the reads it asked for sent to the page, the command it ran finished. */
  receive(message: SideViewRequest): Promise<void>;
  /** Read both views again, as after anything that may move a ref. */
  refresh(): void;
  /** A setting was written: redraw what is read off the settings — the
   *  branches' thresholds and "always show", which mark the worktrees to
   *  clean up too, the menus' visibility — which is the branches, those marks
   *  and the message's own; remotes and stashes read none. */
  settingChanged(): void;
  /** The repo state was written, by the views' toggles or by the graph's
   *  Repository Settings drawer (#183): redraw if a toggle moved. */
  repoStateWritten(before: GitRepoState | undefined, after: GitRepoState): void;
  /** The page is loading anew: nothing is sent until it says it listens. */
  pageLoading(): void;
  /** Switch the Tab to the worktree at `path`, as choosing it in the
   *  Worktrees view does — the graph asked, with a `selectRepo` for it. Only
   *  a worktree this view listed last; anything else does nothing.
   *  "switched" once the Tab has; "kept" when the Tab stayed where it was,
   *  busy; "refused" when it was never asked — its own worktree, one not
   *  listed, or one that cannot be switched to, which is said. */
  switchWorktree(path: string): Promise<WorktreeSwitch>;
  /** Show All for `requested` — the graph's filter chip, through the
   *  dispatch's `showAllBranches` hook (#399): the empty filter, for this
   *  repository and no other (`showAllRepo`). */
  showAll(requested: string): void;
  /** The Tabs, or which one is in front, changed — or whether one of them
   *  waits for an answer: the Worktrees view's "open in another Tab" marks
   *  (#516), and which worktree can be removed (#510), are drawn again. */
  tabsChanged(): void;
  dispose(): void;
};

/** A stash file's row, as VS Code's TreeItem has it: its tooltip is its
 *  path, or where it was renamed from and to. */
const fileRow = ({ name, dir, badge, diff }: StashFile): SideViewStashFile => ({
  path: diff.newFilePath,
  name,
  dir,
  badge,
  tooltip:
    diff.oldFilePath !== diff.newFilePath
      ? diff.oldFilePath + " → " + diff.newFilePath
      : diff.newFilePath
});

/** What came of asking the Tab to switch to a worktree (`switchWorktree`). */
export type WorktreeSwitch = "switched" | "kept" | "refused";

/** A commit named by its full hash, SHA-1 or SHA-256: all a worktree from a
 *  commit (#513) is made at. */
const FULL_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** A commit's SHA, as short as a row shows it. */
const SHORT_SHA = 7;

export function createSideViews(deps: SideViewsDeps): SideViews {
  const { repo, l10n, config } = deps;
  /** A listed worktree's path as the system spells it (#613). */
  const systemSpelling = (folder: string) => (deps.systemPath ?? nodePath).normalize(folder);

  let listening = false;
  /** Disposed of: its Tab closed, or switched to another worktree (#615). */
  let disposed = false;
  /** The last filter the page asked for that this has taken (its `seq`). */
  let filterSeq = 0;
  let branches: SideViewBranches | null = null;
  /** The branches as last read, the ones the toggles hide from the tree
   *  among them: what an added worktree is checked out on is one of these,
   *  since the graph's menu names those too (#513). */
  let branchFacts: BranchFactsResult | null = null;
  let remotes: SideViewRemote[] | null = null;
  /** The stashes as last listed: what the page's requests name by `id`, and
   *  what an action binds to (ADR-0029). */
  let stashes: StashListItem[] | null = null;
  /** Each expanded stash's files, by SHA: a stash never changes under its
   *  SHA. Kept for the stashes still listed. */
  const stashFiles = new Map<string, Promise<StashFile[] | null>>();
  // Guards against a slower earlier read overwriting a later one.
  let branchesRead = 0;
  let remotesRead = 0;
  let stashesRead = 0;
  /** The worktrees as last listed: what the page's requests name by path,
   *  and the only ones an action is run on. */
  let worktrees: WorktreeEntry[] | null = null;
  /** What git said when it last could not list them; null once it has. */
  let worktreesError: unknown = null;
  let worktreesRead = 0;
  /** The worktrees the cleanup dialog would suggest, by path, as last read. */
  let suggested: ReadonlyMap<string, WorktreeCleanupRow> = new Map();
  let suggestedRead = 0;

  const toggles = (): Record<SideViewToggleField, boolean> => {
    const state = deps.repoSource.getRepos()[repo];
    const defaults = config.repoSettingDefaults();
    return {
      showRemoteBranches: resolveSideViewToggle(
        state,
        "showRemoteBranches",
        config.showRemoteBranches()
      ),
      showInactiveBranches: resolveSideViewToggle(
        state,
        "showInactiveBranches",
        defaults.showInactiveBranches
      ),
      showMergedBranches: resolveSideViewToggle(
        state,
        "showMergedBranches",
        defaults.showMergedBranches
      )
    };
  };

  const strings: SideViewStrings = (() => {
    const t = (key: string) => l10n.t(key);
    return {
      // The working tree panel's own title (workingTree.ts).
      changes: t("desktop.workingTree.title"),
      branches: t("desktop.sideView.branches"),
      remotes: t("desktop.sideView.remotes"),
      groupRemote: t("branchView.group.remote"),
      groupLocal: t("branchView.group.local"),
      noBranches: t("desktop.sideView.noBranches"),
      noRemotes: t("desktop.sideView.noRemotes"),
      more: t("desktop.sideView.more"),
      showAll: t("desktop.sideView.showAll"),
      refresh: t("desktop.sideView.refresh"),
      showRemoteBranches: t("desktop.sideView.showRemoteBranches"),
      hideRemoteBranches: t("desktop.sideView.hideRemoteBranches"),
      showInactive: t("desktop.sideView.showInactive"),
      showMerged: t("desktop.sideView.showMerged"),
      collapseAll: t("desktop.sideView.collapseAll"),
      cleanup: t("desktop.sideView.cleanup"),
      deleteSelected: t("desktop.sideView.deleteSelected"),
      pushSelected: t("desktop.sideView.pushSelected"),
      fastForwardSelected: t("desktop.sideView.fastForwardSelected"),
      copyNameSelected: t("desktop.sideView.copyNameSelected"),
      addRemote: t("desktop.sideView.addRemote"),
      managePullRequestProviders: t("desktop.sideView.managePullRequestProviders"),
      fetchRemote: t("desktop.sideView.fetchRemote"),
      editUrl: t("desktop.sideView.editUrl"),
      renameRemote: t("desktop.sideView.renameRemote"),
      removeRemote: t("desktop.sideView.removeRemote"),
      copyUrl: t("desktop.sideView.copyUrl"),
      stashes: t("desktop.sideView.stashes"),
      noStashes: t("desktop.sideView.noStashes"),
      search: t("desktop.sideView.search"),
      worktrees: t("desktop.sideView.worktrees"),
      revealWorktree: t("desktop.sideView.revealWorktree"),
      copyWorktreePath: t("desktop.sideView.copyWorktreePath"),
      openWorktreeInNewTab: t("desktop.sideView.openWorktreeInNewTab"),
      alreadyInThisTab: t("desktop.worktree.alreadyInThisTab"),
      locked: t("desktop.worktree.locked"),
      prunable: t("desktop.worktree.prunable"),
      removeWorktree: t("desktop.sideView.removeWorktree"),
      addWorktree: t("desktop.sideView.addWorktree"),
      checkoutInNewWorktree: t("desktop.sideView.checkoutInNewWorktree"),
      checkoutInNewWorktreeHead: t("desktop.sideView.checkoutInNewWorktree.head"),
      checkoutInNewWorktreeElsewhere: t("desktop.sideView.checkoutInNewWorktree.elsewhere"),
      createWorktreeFromCommit: t("desktop.graph.createWorktreeFromCommit"),
      openInMergeEditor: t("desktop.conflict.openInMergeEditor"),
      openInMergeTool: t("desktop.conflict.openInMergeTool"),
      lockWorktree: t("desktop.sideView.lockWorktree"),
      unlockWorktree: t("desktop.sideView.unlockWorktree"),
      mainWorktreeNotLocked: t("desktop.worktree.mainNotLocked"),
      cleanUpWorktrees: t("desktop.sideView.cleanUpWorktrees"),
      switchToHoldingWorktree: t("desktop.sideView.switchToHoldingWorktree"),
      // The application menu's words: the same command.
      viewReflog: t("desktop.menu.viewReflog"),
      resize: t("desktop.sideView.resize")
    };
  })();

  /** A stash's row, as VS Code's TreeItem has it: its message, its selector
   *  beside it, and the two with its date in its tooltip. */
  const stashRow = ({ id, selector, message, date }: StashListItem): SideViewStash => ({
    id,
    selector,
    message,
    tooltip: [selector, message, ...(date === null ? [] : [deps.formatDate(date)])].join("\n")
  });

  /** The listed worktree that is the Tab's own. */
  const currentPath = (listed: readonly WorktreeEntry[]): string | null =>
    currentListed(listed, repo);

  /** Why the worktree listed `at` in `listed` cannot be removed now, said,
   *  or null when it can (#510): by the rule the remover refuses by too
   *  (`cannotRemove`, #620). */
  const removeRefused = (
    listed: readonly WorktreeEntry[],
    at: number,
    current: string | null
  ): string | null => {
    const why = cannotRemove(listed, at, current, {
      asking: (path) => deps.worktrees?.asking(path) === true,
      shownElsewhere: (path) => deps.worktrees?.shownElsewhere(path) === true
    });
    return why === null ? null : cannotRemoveMessage(l10n, why);
  };

  /** Why the cleanup dialog would suggest removing `entry`, as words: empty
   *  when it would not. What was read of it before it moved to another commit
   *  or was locked says nothing of it now. */
  const suggestedBecause = (entry: WorktreeEntry): string[] => {
    const row = suggested.get(entry.path);
    if (row === undefined || entry.locked) return [];
    if (row.branch !== entry.branch || row.head !== entry.head) return [];
    return [
      ...(row.prunable && entry.prunable ? [strings.prunable] : []),
      ...(row.facts.merged ? [l10n.t("dialog.cleanup.factMerged")] : []),
      ...(row.facts.inactive ? [l10n.t("dialog.cleanup.factInactive")] : [])
    ];
  };

  /** A worktree's row: "current" — or, another Tab showing it, "open in
   *  another Tab" (#516) — its branch or short SHA, and its folder after its
   *  name; what it is, why it is locked or prunable, and why the cleanup dialog
   *  would suggest it, in its tooltip. */
  const worktreeRow = (
    entry: WorktreeEntry,
    main: boolean,
    current: boolean,
    elsewhere: boolean,
    removeRefusedBecause: string | null
  ): SideViewWorktree => {
    const at = entry.bare
      ? l10n.t("desktop.worktree.bare")
      : entry.detached || entry.branch === null
        ? (entry.head ?? "").slice(0, SHORT_SHA)
        : entry.branch;
    const description = [
      ...(current ? [l10n.t("desktop.worktree.current")] : []),
      ...(elsewhere ? [l10n.t("desktop.worktree.openElsewhere")] : []),
      ...(at === "" ? [] : [at]),
      entry.path
    ].join(" · ");
    const lockedLabel = !entry.locked
      ? ""
      : entry.lockedReason === null
        ? strings.locked
        : l10n.t("desktop.worktree.lockedBecause", entry.lockedReason);
    const because = suggestedBecause(entry);
    const tooltip = [
      entry.path,
      l10n.t(main ? "desktop.worktree.main" : "desktop.worktree.linked"),
      ...(entry.bare ? [] : at === "" ? [] : [at]),
      ...(entry.locked ? [lockedLabel] : []),
      ...(entry.prunable
        ? [strings.prunable, ...(entry.prunableReason === null ? [] : [entry.prunableReason])]
        : []),
      // Prunable is said already.
      ...because.filter((why) => why !== strings.prunable)
    ].join("\n");
    return {
      path: entry.path,
      main,
      current,
      label: entry.path.split("/").findLast((part) => part !== "") ?? entry.path,
      description,
      locked: entry.locked,
      lockedLabel,
      prunable: entry.prunable,
      switchable: listedWorktreeUnusable(entry) === null,
      elsewhere,
      removeRefused: removeRefusedBecause,
      cleanupCandidate: because.length > 0,
      tooltip
    };
  };

  const worktreeRows = (): SideViewWorktree[] | null => {
    if (worktrees === null || deps.worktrees === null) return null;
    const current = currentPath(worktrees);
    const { shownElsewhere } = deps.worktrees;
    return worktrees.map((entry, i, listed) =>
      worktreeRow(
        entry,
        i === 0,
        entry.path === current,
        entry.path !== current && shownElsewhere(entry.path),
        removeRefused(listed, i, current)
      )
    );
  };

  const send = () => {
    if (!listening) return;
    deps.post({
      command: "sideViewState",
      repo,
      branches,
      remotes,
      stashes: stashes?.map(stashRow) ?? null,
      worktrees: worktreeRows(),
      worktreesShown: deps.worktrees !== null,
      filterSeq,
      cmv: config.contextMenuActionsVisibility(),
      strings
    });
  };

  /** A leaf's words, as VS Code's TreeItem has them: "current" and the age
   *  of an inactive branch after its name; the ref, what it was merged into
   *  and the other worktree that has it checked out, in its tooltip. */
  const rowTexts = (
    roots: readonly BranchTreeNode[],
    defaultBranch: string | null
  ): Record<string, SideViewRowText> => {
    const nowSec = Math.floor(deps.nowMs() / 1000);
    const rows: Record<string, SideViewRowText> = {};
    const walk = (nodes: readonly BranchTreeNode[]) => {
      for (const node of nodes) {
        if (node.type !== "leaf") {
          walk(node.children);
          continue;
        }
        const description: string[] = [];
        if (node.isHead) description.push(l10n.t("branchView.current"));
        if (node.isInactive && node.lastActivitySec !== undefined) {
          const age = relativeAge(node.lastActivitySec, nowSec);
          description.push(l10n.t("branchView.age." + age.unit, age.value));
        }
        rows[node.branch] = {
          description: description.join(" · "),
          tooltip: sideViewBranchTooltip(l10n, node, defaultBranch)
        };
      }
    };
    walk(roots);
    return rows;
  };

  /** `hard` past the coalescing window: the user asked for it now. */
  const readBranches = async (hard = false) => {
    const read = ++branchesRead;
    const shown = toggles();
    try {
      const facts = await deps.branchFacts.facts(repo, { hard });
      if (read !== branchesRead) return;
      branchFacts = facts;
      const roots = sideViewBranchRoots(
        facts,
        { showInactive: shown.showInactiveBranches, showMerged: shown.showMergedBranches },
        config.inactiveBranchAlwaysShow()
      );
      branches = {
        roots,
        rows: rowTexts(roots, facts.defaultBranch),
        filter: facts.filter,
        toggles: shown
      };
    } catch (e: unknown) {
      if (read !== branchesRead) return;
      deps.logger.logError(`side views: cannot read the branches of ${repo}: ${String(e)}`);
      branches = null;
      branchFacts = null;
    }
    send();
  };

  const readRemotes = async () => {
    const read = ++remotesRead;
    try {
      const listed = await deps.remoteCommands.list(repo);
      if (read !== remotesRead) return;
      remotes = listed;
    } catch (e: unknown) {
      if (read !== remotesRead) return;
      deps.logger.logError(`side views: cannot read the remotes of ${repo}: ${String(e)}`);
      remotes = null;
    }
    send();
  };

  /** The stash read started last: the one whose list is sent, a read started
   *  before it sending nothing. */
  let latestStashRead: Promise<void> = Promise.resolve();
  const readStashes = (): Promise<void> => {
    latestStashRead = readStashesOnce();
    return latestStashRead;
  };
  /** Settles once the stash list a read sent is the latest: a read that a
   *  newer one superseded sends nothing, so this waits for that newer one,
   *  and for any started while it ran. */
  const stashesSent = async (): Promise<void> => {
    const read = latestStashRead;
    await read;
    if (read !== latestStashRead) await stashesSent();
  };

  const readStashesOnce = async () => {
    const read = ++stashesRead;
    try {
      const listed = await loadStashList(deps.stash.git);
      if (read !== stashesRead) return;
      stashes = listed;
      const kept = new Set(listed.map((stash) => stash.hash));
      for (const hash of stashFiles.keys()) if (!kept.has(hash)) stashFiles.delete(hash);
    } catch (e: unknown) {
      if (read !== stashesRead) return;
      deps.logger.logError(`side views: cannot read the stashes of ${repo}: ${String(e)}`);
      stashes = null;
    }
    send();
  };

  /** The worktree read started last, as with the stashes': a read a newer
   *  one superseded lists nothing. */
  let latestWorktreeRead: Promise<void> = Promise.resolve();
  const readWorktrees = (): Promise<void> => {
    latestWorktreeRead = readWorktreesOnce();
    return latestWorktreeRead;
  };
  /** Settles once the worktrees last read — or read since — are listed. */
  const worktreesLanded = async (): Promise<void> => {
    const read = latestWorktreeRead;
    await read;
    if (read !== latestWorktreeRead) await worktreesLanded();
  };

  /** Read which of the worktrees last listed the cleanup dialog would
   *  suggest: after they are shown, which does not wait for it. */
  const readSuggested = async (): Promise<void> => {
    const view = deps.worktrees;
    if (view === null || worktrees === null) return;
    const read = ++suggestedRead;
    let rows: WorktreeCleanupRow[] = [];
    try {
      rows = await view.suggested(worktrees);
    } catch (e: unknown) {
      deps.logger.logError(
        `side views: cannot tell which worktrees of ${repo} to clean up: ${String(e)}`
      );
    }
    if (read !== suggestedRead) return;
    const before = JSON.stringify(worktreeRows());
    suggested = new Map(rows.map((row) => [row.path, row]));
    if (JSON.stringify(worktreeRows()) !== before) send();
  };
  let latestSuggestedRead: Promise<void> = Promise.resolve();

  const readWorktreesOnce = async () => {
    // A standalone worktree Tab has no Worktrees view (#516).
    const view = deps.worktrees;
    if (view === null) return;
    const read = ++worktreesRead;
    try {
      const listed = await view.list();
      if (read !== worktreesRead) return;
      worktrees = listed;
      worktreesError = null;
      view.listed(listed);
      latestSuggestedRead = readSuggested();
    } catch (e: unknown) {
      if (read !== worktreesRead) return;
      deps.logger.logError(`side views: cannot list the worktrees of ${repo}: ${String(e)}`);
      worktrees = null;
      worktreesError = e;
    }
    send();
  };

  const refresh = async (hard = false) => {
    await Promise.all([
      readBranches(hard),
      readRemotes(),
      readStashes().then(stashesSent),
      readWorktrees().then(() => latestSuggestedRead)
    ]);
  };

  /** The worktree a request names, as it was listed last. */
  const listedWorktree = (path: string): WorktreeEntry | null =>
    worktrees?.find((entry) => entry.path === path) ?? null;

  /** Say why the Tab refused `path` (`refusedMessage`): to `switch` to it,
   *  or to `open` it in a Tab of its own. */
  const sayRefused = (path: string, refusal: WorktreeRefusal, as: RefusedAs) =>
    void deps.stash.prompts.showError(refusedMessage(l10n, path, refusal, as));

  /** Switch the Tab to `entry` — unless it is the Tab's own already, or the
   *  Tab refuses it, no working tree of the repository to show now, which
   *  is said, and nothing switches. */
  const switchTo = async (entry: WorktreeEntry): Promise<WorktreeSwitch> => {
    const view = deps.worktrees;
    if (view === null || worktrees === null || entry.path === currentPath(worktrees)) {
      return "refused";
    }
    const outcome = await view.switchTo(entry.path);
    if (typeof outcome === "string") return outcome;
    sayRefused(entry.path, outcome, "switch");
    return "refused";
  };

  /** Switch the Tab to the worktree at `path`, which has a branch checked
   *  out that git refused to check out, move or delete here (#512): as
   *  choosing it in the Worktrees view does, once the worktrees are listed
   *  again — the refusal may be about one added since the view last listed
   *  them. One no longer among them is said, and nothing switches; so are
   *  worktrees git could not list again, with what git said (#612). */
  const switchToHolding = async (path: string): Promise<void> => {
    if (deps.worktrees === null) return;
    void readWorktrees();
    await worktreesLanded();
    if (worktrees === null && worktreesError !== null) {
      void deps.stash.prompts.showError(
        l10n.t("desktop.worktree.cannotSwitch.notListable", path, formatGitError(worktreesError))
      );
      return;
    }
    const entry = listedWorktree(path);
    if (entry === null) {
      sayRefused(path, { unusable: "notListed" }, "switch");
      return;
    }
    await switchTo(entry);
  };

  /** Open `entry` in a Tab of its own (#516) — unless it is the Tab's own,
   *  or is refused as `switchTo` refuses one, which is said. */
  const openInNewTab = async (entry: WorktreeEntry): Promise<void> => {
    const view = deps.worktrees;
    if (view === null || worktrees === null || entry.path === currentPath(worktrees)) return;
    const refused = await view.openInNewTab(entry.path);
    if (refused !== null) sayRefused(entry.path, refused, "open");
  };

  /** Add a worktree through `add`, then switch the Tab to it, as choosing it
   *  in the Worktrees view does. One that failed was said, and nothing
   *  switches; nor does anything once this is disposed of meanwhile — the
   *  Tab has moved on, to a worktree it is not to be pulled from (#615). */
  const addThenSwitch = async (
    add: (view: NonNullable<SideViewsDeps["worktrees"]>) => Promise<string | null>
  ): Promise<void> => {
    const view = deps.worktrees;
    if (view === null) return;
    const added = await add(view);
    if (added === null || disposed) return;
    // Listed now, so the Tab may switch to it.
    void readWorktrees();
    await worktreesLanded();
    const entry = listedWorktree(added);
    if (entry !== null && !disposed) await switchTo(entry);
  };

  /** Whether `branch` is one a worktree may be added on as named: a branch
   *  read last — whether or not the toggles show it in the tree, as the
   *  graph's menu names it all the same (#513) — that the rule the menus grey
   *  it out by lets through (`worktreeRefusedOn`, #616): neither HEAD nor
   *  checked out by another worktree. */
  const addableOn = (branch: string): boolean =>
    branchFacts !== null &&
    branchFacts.branches.includes(branch) &&
    worktreeRefusedOn(branch, branchFacts.head, branchFacts.checkedOutElsewhere) === null;

  /** Add a worktree through `alone`, a standalone worktree Tab's, then open
   *  it in a Tab of its own (ruling 592-1): this Tab is never switched
   *  (#516). One that failed was said, and nothing opens; nor does anything
   *  once this is disposed of meanwhile, as `addThenSwitch` (#615). */
  const addThenOpen = async (
    alone: NonNullable<SideViewsDeps["standaloneAdd"]>,
    branch: string | null
  ): Promise<void> => {
    const added = await alone.add(branch);
    if (added === null || disposed) return;
    const refused = await alone.openInNewTab(added);
    if (refused !== null) sayRefused(added, refused, "open");
  };

  /** Add a worktree on `branch` (#509), one {@link addableOn}, or on one
   *  asked for; then switch the Tab to it — or, a standalone worktree Tab,
   *  open it in a Tab of its own (ruling 592-1). */
  const addWorktree = async (branch: string | null): Promise<void> => {
    // A page is not to be taken at its word. Nor is the branches read last:
    // the graph's own Refresh reads the branches anew without them, so one it
    // names may be newer than they are (#513). Read once more before refusing.
    if (branch !== null && !addableOn(branch)) {
      await readBranches(true);
      if (!addableOn(branch)) return;
    }
    const alone = deps.worktrees === null ? deps.standaloneAdd : null;
    if (alone !== null) await addThenOpen(alone, branch);
    else await addThenSwitch((view) => view.add(branch));
  };

  /** Add a worktree on a new branch made at `commit` (#513), a full hash —
   *  the graph's commit menu names one by it; then switch the Tab to it. */
  const addWorktreeAtCommit = async (commit: string): Promise<void> => {
    if (!FULL_HASH.test(commit)) return;
    await addThenSwitch((view) => view.addAtCommit(commit));
  };

  /** Ask git to change the worktrees through `change`, then list them again:
   *  what the view shows is what git lists, whether it went through or not
   *  (ADR-0030). */
  const changeWorktrees = async (change: () => Promise<boolean>): Promise<void> => {
    await change();
    void readWorktrees();
    await worktreesLanded();
  };

  /** Whether `entry` is the main worktree as listed last: never locked or
   *  unlocked. */
  const isMain = (entry: WorktreeEntry): boolean => worktrees?.[0] === entry;

  const worktreeActions: Record<
    SideViewWorktreeAction,
    (entry: WorktreeEntry) => PromiseLike<void> | void
  > = {
    switch: async (entry) => void (await switchTo(entry)),
    openInNewTab,
    // A folder git says is not there has nothing to show.
    reveal: (entry) => {
      if (!entry.prunable) deps.worktrees?.reveal(systemSpelling(entry.path));
    },
    // What is pasted names the folder Reveal shows (#613).
    copyPath: (entry) => deps.clipboard.writeText(systemSpelling(entry.path)),
    // The main worktree is neither locked nor unlocked, as the menu greys
    // both out; nor is one locked already locked again, nor one not locked
    // unlocked.
    lock: async (entry) => {
      const view = deps.worktrees;
      if (view === null || isMain(entry) || entry.locked) return;
      await changeWorktrees(() => view.lock(entry.path));
    },
    unlock: async (entry) => {
      const view = deps.worktrees;
      if (view === null || isMain(entry) || !entry.locked) return;
      await changeWorktrees(() => view.unlock(entry.path));
    },
    // Only one the view offers removing: the page is not taken at its word.
    remove: async (entry) => {
      const view = deps.worktrees;
      const listed = worktrees;
      if (view === null || listed === null) return;
      if (removeRefused(listed, listed.indexOf(entry), currentPath(listed)) !== null) return;
      await view.remove(entry.path, listed);
    }
  };

  // The Stash view keeps itself current while the page listens, as VS Code's
  // does while shown: the stash log is not among what the graph's watcher
  // takes (`isWatchedRepoPath`), and a drop below the top changes nothing else.
  const stashWatch = createStashViewWatch({
    ...deps.stashWatch,
    refresh: () => void readStashes()
  });
  stashWatch.setRepo(repo);

  /** What core's stash actions are handed: the list they re-read is this. */
  const stashHost: ListedStashHost = { ...deps.stash, refresh: () => void readStashes() };

  /** The stash a request names, as it was listed. */
  const listedStash = (id: string): StashListItem | null =>
    stashes?.find((stash) => stash.id === id) ?? null;

  /** The files of `stash`, read once per SHA; a read that failed is tried
   *  again next time. */
  const filesOf = async (stash: StashListItem): Promise<StashFile[] | null> => {
    let load = stashFiles.get(stash.hash);
    if (load === undefined) {
      load = loadStashFiles(deps.stash.git, repo, stash.hash).catch(() => null);
      stashFiles.set(stash.hash, load);
    }
    const files = await load;
    if (files === null && stashFiles.get(stash.hash) === load) stashFiles.delete(stash.hash);
    return files;
  };

  // A filter written anywhere — this view, the graph's filter chip, a locate,
  // Search Branch — moves the highlight, and the dimming with it: the filter
  // exempts what it holds from hiding.
  const filterSub = deps.filterStore.onDidChangeFilter((change) => {
    if (change.repo === repo) void readBranches();
  });

  // The column's layout is the app's: a width dragged in another Tab, or the
  // View menu's Side Views, reaches this one's page too. Each says which of
  // the page's own resizes it follows: one sent before the page's latest was
  // heard — the echo of an earlier step among them — is older than what the
  // page shows, and the page keeps its width over it.
  let resizeSeq = 0;
  const sendLayout = (layout: SideViewLayout) => {
    if (listening) deps.post({ command: "sideViewLayout", layout, resizeSeq });
  };
  const layoutSub = deps.layout.onDidChange(sendLayout);
  // So is the views' order: dragged in another Tab, it reaches this one too.
  const orderSub = deps.layout.onDidChangeOrder((order) => {
    if (listening) deps.post({ command: "sideViewOrder", order });
  });

  /**
   * VS Code's Search Branch (`searchBranch` in its branchesView.ts), asked in
   * the Tab's host prompt overlay (`Prompts.pickMany`): every leaf of the tree
   * as last read — what the toggles let it list — remote ones first, then
   * local, each group under its name when there are both; the checked-out
   * branch marked current; the filter in force checked. What is checked
   * becomes the filter, written as any filter is (ADR-0033: the highlight is
   * the filter, so there is no tree selection to set besides): none checked
   * is Show All, and a prompt dismissed writes nothing.
   */
  const search = async () => {
    if (branches === null) return;
    // What the tree lists, in its order and groups: core's, shared with VS
    // Code's Search Branch (ADR-0018).
    const groups = sideViewSearchGroups(branches.roots, deps.filterStore.get(repo));
    if (groups.length === 0) return;
    const items = groups.flatMap(({ group, named, items: run }) =>
      run.map(({ leaf, current, picked }, i) => ({
        label: displayRef(leaf.branch),
        description: current ? l10n.t("branchView.current") : undefined,
        picked,
        ...(named &&
          i === 0 && {
            separatorAbove: group === "remote" ? strings.groupRemote : strings.groupLocal
          }),
        value: leaf.branch
      }))
    );
    const picked = await deps.prompts.pickMany(items, {
      placeholder: l10n.t("branchView.search.placeholder"),
      matchOnDescription: true
    });
    if (picked === undefined) return;
    deps.filterStore.set(repo, picked);
  };

  /** This page, as the Tab's worktree cleanup dialog shows itself in it. */
  const cleanupPage: WorktreeCleanupPage = {
    repo,
    post: deps.post,
    say: (message) => void deps.prompts.showInformation(message),
    sayError: (message) => void deps.stash.prompts.showError(message)
  };

  /** The remote a request names, as it was listed: the URL its Edit starts
   *  from is the one the view showed. */
  const listed = (name: string): RemoteTarget | null => {
    const remote = remotes?.find((r) => r.name === name);
    return remote === undefined ? null : { repo, name, fetchUrl: remote.fetchUrl };
  };

  const remoteActions: Record<
    Extract<SideViewRequest, { command: "sideViewRemote" }>["action"],
    (target: RemoteTarget) => PromiseLike<void>
  > = {
    fetch: (target) => deps.fetchRemote(target.repo, target.name),
    editUrl: (target) => deps.remoteCommands.editUrl(target),
    rename: (target) => deps.remoteCommands.rename(target),
    remove: (target) => deps.remoteCommands.remove(target),
    copyUrl: (target) => deps.clipboard.writeText(target.fetchUrl)
  };

  const receive = async (message: SideViewRequest): Promise<void> => {
    switch (message.command) {
      case "sideViewReady":
        listening = true;
        // A page loaded anew counts its resizes from 1 again.
        resizeSeq = 0;
        // The page booted with the layout (page.ts); it may have moved since.
        sendLayout(deps.layout.get());
        send();
        stashWatch.setVisible(true);
        // A batch the page before this one started goes on here (#759).
        deps.worktrees?.cleanup.attach(cleanupPage);
        await refresh();
        break;
      case "sideViewRefresh":
        await refresh(true);
        break;
      case "sideViewToggle": {
        const state = deps.repoSource.getRepos()[repo];
        if (state === undefined) return;
        const next = !toggles()[message.field];
        // Redraws through `repoStateWritten`, which the drawer's writes take
        // too; the broadcast reaches the drawer, which draws from it.
        deps.repoSource.updateRepoState(repo, { [message.field]: next });
        if (message.field === "showRemoteBranches") deps.setShowRemoteBranches(next);
        break;
      }
      case "sideViewSetFilter":
        // Only its own repository's: a page is not to be taken at its word.
        if (message.repo !== repo) break;
        filterSeq = message.seq;
        // A filter that moved is read again, and sent with this number; one
        // that did not still owes the page word that its ask was taken.
        if (!deps.filterStore.set(repo, message.branches)) send();
        break;
      case "sideViewNoTargets":
        void deps.prompts.showInformation(batchNoTargetsMessage(l10n, message.skipped));
        break;
      case "sideViewAddRemote":
        await deps.remoteCommands.add(repo);
        break;
      case "sideViewManagePullRequestProviders":
        deps.managePullRequestProviders();
        break;
      case "sideViewSearch":
        await search();
        break;
      case "sideViewViewReflog":
        await deps.viewReflog();
        break;
      case "sideViewWorktree": {
        // Only a worktree listed last: a page is not to be taken at its word.
        const entry = listedWorktree(message.path);
        if (entry !== null) await worktreeActions[message.action](entry);
        break;
      }
      case "sideViewAddWorktree":
        await addWorktree(message.branch);
        break;
      case "sideViewAddWorktreeAtCommit":
        await addWorktreeAtCommit(message.commit);
        break;
      case "sideViewCleanUpWorktrees":
      case "sideViewWorktreeCleanupStopScan":
      case "sideViewWorktreeCleanupRun":
      case "sideViewWorktreeCleanupStop":
      case "sideViewWorktreeCleanupReveal":
      case "sideViewWorktreeCleanupClose":
        await deps.worktrees?.cleanup.receive(message);
        break;
      case "sideViewSwitchToHoldingWorktree":
        await switchToHolding(message.path);
        break;
      case "sideViewResize":
        resizeSeq = Math.max(resizeSeq, message.seq);
        deps.layout.setWidth(message.width);
        break;
      case "sideViewSectionOpen":
        deps.layout.setSectionOpen(message.section, message.open);
        break;
      case "sideViewSectionOrder":
        deps.layout.setOrder(message.order);
        break;
      case "sideViewRemote": {
        const target = listed(message.name);
        if (target !== null) await remoteActions[message.action](target);
        break;
      }
      case "sideViewStash": {
        // Bound to the stash as listed: core refuses it once that moved.
        const stash = listedStash(message.id);
        if (stash === null) break;
        // `cmv.stash.*` is not checked again here: the page leaves a hidden
        // action off its menu, and VS Code's stash commands do not check it
        // either — the setting hides an action, it does not forbid it.
        await LISTED_STASH_ACTIONS[message.action](stashHost, stash);
        // Settles once the list the action asked for — or a newer one — is
        // sent: the page is not left on the list from before it.
        await stashesSent();
        break;
      }
      case "sideViewStashFiles": {
        const stash = listedStash(message.id);
        if (stash === null) break;
        const files = await filesOf(stash);
        if (listening) {
          deps.post({
            command: "sideViewStashFiles",
            repo,
            id: message.id,
            files: files?.map(fileRow) ?? null
          });
        }
        break;
      }
      case "sideViewStashDiff": {
        const stash = listedStash(message.id);
        const file =
          stash === null
            ? undefined
            : (await filesOf(stash))?.find((f) => f.diff.newFilePath === message.path);
        if (file === undefined) break;
        if (!(await deps.openCommitDiff(file.diff))) {
          void deps.stash.prompts.showError(l10n.t("error.unableToViewDiff"));
        }
        break;
      }
    }
  };

  return {
    receive,
    refresh: () => void refresh(),
    settingChanged: () => {
      void readBranches();
      // Idle and "always show" are settings too.
      void readSuggested();
    },
    repoStateWritten: (before, after) => {
      if (sideViewStateChanged(before, after)) void readBranches();
    },
    pageLoading: () => {
      listening = false;
      deps.worktrees?.cleanup.detach(cleanupPage);
      stashWatch.setVisible(false);
      // The new page counts its asks from 1 again.
      filterSeq = 0;
    },
    switchWorktree: async (path) => {
      const entry = listedWorktree(path);
      return entry === null ? "refused" : switchTo(entry);
    },
    showAll: (requested) => {
      if (showAllRepo(repo, requested) !== null) deps.filterStore.set(repo, []);
    },
    tabsChanged: () => {
      if (worktrees !== null) send();
      deps.worktrees?.cleanup.tabsChanged();
    },
    dispose: () => {
      disposed = true;
      listening = false;
      deps.worktrees?.cleanup.detach(cleanupPage);
      stashWatch.dispose();
      filterSub.dispose();
      layoutSub.dispose();
      orderSub.dispose();
    }
  };
}
