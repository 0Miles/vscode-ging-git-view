/* What the desktop host and a Tab's page say to each other about the page's
 * Branches, Remotes, Stash and Worktrees side views (#399, #400, #506). Desktop-only, so declared under
 * desktop/ and never part of `RequestMessage` / `ResponseMessage` (ADR-0031):
 * they share the page's `message` event and the host's channel with the
 * graph's, and the compiler keeps their command names apart. */

import type { GitFileChangeType } from "@ging/shared/backend/types";
import type { BranchTreeNode } from "@ging/shared/backend/utils/branchTree";
import { isStashAction, type StashAction } from "@ging/shared/backend/utils/stashActionCatalogue";
import type {
  BatchSkipped,
  ContextMenuActionsVisibility,
  RequestMessage,
  ResponseMessage
} from "@ging/shared/types";
import {
  isRecord,
  isStringArray,
  type NoCommandShared
} from "@ging/webview/desktop/protocolGuards";
import {
  isWorktreeCleanupRequest,
  type WorktreeCleanupMessage,
  type WorktreeCleanupRequest
} from "@ging/webview/desktop/worktreeCleanup/protocol";

/** One of the Branches view's toggles, named by the repo-state field it
 *  writes — core's `SideViewField`, which the host holds this to. */
export type SideViewToggleField =
  | "showRemoteBranches"
  | "showInactiveBranches"
  | "showMergedBranches";

/** How a branch row reads, worded by the host: what follows its name
 *  ("current · 3mo") and its tooltip. */
export type SideViewRowText = { description: string; tooltip: string };

/** The Branches view, as the host read it. */
export type SideViewBranches = {
  /** The tree, as core builds it for both hosts' side views. */
  roots: BranchTreeNode[];
  /** Each leaf's words, by its canonical ref. */
  rows: Record<string, SideViewRowText>;
  /** The branch filter in force. On the desktop host the tree's selection is
   *  always this — nothing stops the page from drawing any set it is given,
   *  so there is no TreeView selection to fall out of step with it. */
  filter: string[];
  toggles: Record<SideViewToggleField, boolean>;
};

/** The column's width, in CSS pixels, until the user drags it (#459). */
export const SIDE_VIEW_WIDTH = 260;
/** How narrow and how wide a drag may make the column. */
export const SIDE_VIEW_MIN_WIDTH = 160;
export const SIDE_VIEW_MAX_WIDTH = 600;

/** `width` as the column may be: whole pixels, within its bounds. */
export const clampSideViewWidth = (width: number): number =>
  Math.min(SIDE_VIEW_MAX_WIDTH, Math.max(SIDE_VIEW_MIN_WIDTH, Math.round(width)));

/** How the column sits in every Tab of the app (#459): its width, and whether
 *  it is shown at all. The app's, not a Tab's or a repository's. */
export type SideViewLayout = { width: number; shown: boolean };

export const DEFAULT_SIDE_VIEW_LAYOUT: SideViewLayout = { width: SIDE_VIEW_WIDTH, shown: true };

/** The column's own views, top to bottom as they sit until the user drags
 *  them elsewhere (`SideViewOrder`): the ones it draws, under the Changes view
 *  the working tree panel draws (ADR-0042). Remotes last: the view least
 *  reached for. */
export const SIDE_VIEW_SECTIONS = ["branches", "stashes", "worktrees", "remotes"] as const;
export type SideViewSection = (typeof SIDE_VIEW_SECTIONS)[number];

/** Every view in the column, top to bottom: the Changes view and the
 *  column's own. Each opens and closes alike, and is kept alike. */
export const SIDE_VIEW_OPENABLE_SECTIONS = ["changes", ...SIDE_VIEW_SECTIONS] as const;
export type SideViewOpenableSection = (typeof SIDE_VIEW_OPENABLE_SECTIONS)[number];

/** The column's views top to bottom, as the user last dragged them: every
 *  view, once. The app's, as the layout is, so every Tab, a new one and the
 *  next launch lay them out so. `SIDE_VIEW_OPENABLE_SECTIONS` until the user
 *  drags one. */
export type SideViewOrder = readonly SideViewOpenableSection[];

/** Which views the user last left open or closed: the app's, as the layout
 *  is, so a new Tab and the next launch open them so. A view not in it opens
 *  as it does until the user says otherwise — Changes, Branches and Stash open,
 *  Remotes closed, Worktrees as its listing says (worktreesView.ts). Not sent
 *  to a page already open: each page keeps the views as its user left them. */
export type SideViewSectionsOpen = Partial<Record<SideViewOpenableSection, boolean>>;

/** What of the side views the user expanded on a Tab's page, and how far each
 *  is scrolled. The Tab keeps it and serves the next page it loads with it —
 *  the next worktree's, when it switches (ADR-0034) — so the trees come back
 *  as they were rather than at their defaults. Which views are open is not
 *  in it: that is the app's (`SideViewSectionsOpen`). Not kept across
 *  sessions. */
export type SideViewUi = {
  /** The Branches tree's groups and folders the user opened or closed, by row
   *  key: overrides of whether each starts expanded. */
  branchesExpanded: [key: string, open: boolean][];
  /** The stashes shown expanded, by id. */
  stashesExpanded: string[];
  /** How far each view's tree is scrolled, in pixels. */
  scroll: Record<SideViewSection, number>;
};

/** One configured remote, as the Remotes view lists it. */
export type SideViewRemote = { name: string; fetchUrl: string; pushUrl: string };

/** One stash, as the Stash view lists it (core's `StashListItem`), worded by
 *  the host as VS Code's TreeItem is. */
export type SideViewStash = {
  /** Its SHA, told apart from a repeat of it (`stashListItems`): what the
   *  page names it by. */
  id: string;
  /** Where it sits now, e.g. `stash@{0}`. */
  selector: string;
  message: string;
  /** Its selector, message and date, a line each. */
  tooltip: string;
};

/** One file of an expanded stash (core's `StashFile`). */
export type SideViewStashFile = {
  /** Its path in the stash: what the page names it by. */
  path: string;
  /** Its name, without its folder. */
  name: string;
  /** Its folder; empty at the top. */
  dir: string;
  /** git's letter, or `U` for a file untracked when stashed. */
  badge: GitFileChangeType | "U";
  /** Its path, or where it was renamed from and to. */
  tooltip: string;
};

/** One worktree of the Tab's repository, as the Worktrees view lists it,
 *  worded by the host. */
export type SideViewWorktree = {
  /** Its folder, as git listed it: what the page names it by. */
  path: string;
  /** The repository's main worktree (bare or not), not a linked one. */
  main: boolean;
  /** The Tab's current worktree: its Current repository. */
  current: boolean;
  /** Its folder's name. */
  label: string;
  /** What follows it: "current", its branch — its commit's short SHA when
   *  detached — and its folder. */
  description: string;
  locked: boolean;
  /** What its locked badge reads: "Locked", with the reason it was locked
   *  when it has one (#511). Empty when it is not locked. */
  lockedLabel: string;
  prunable: boolean;
  /** Whether choosing it is offered at all: not bare, not prunable. One
   *  offered is still checked by the host before the Tab switches to it. */
  switchable: boolean;
  /** Another Tab shows it now — a standalone worktree Tab (#516): choosing
   *  it, or opening it in a new Tab, brings that Tab to the front. */
  elsewhere: boolean;
  /** Why Remove… is greyed out on it (#510) — the main worktree, a locked
   *  one, one whose Tab waits for an answer — or null when it is offered.
   *  One offered is still checked by the host. */
  removeRefused: string | null;
  /** Its folder, what it is, and why it is locked or prunable. */
  tooltip: string;
};

/** The side views' own words. The branch actions' labels are the graph's
 *  (the page's `l10n`): the same actions, under the same names. */
export type SideViewStrings = {
  /** The Changes view's heading: the working tree panel's words for it,
   *  written by the column, so a view collapsed from the start — whose panel
   *  has read nothing yet — is titled all the same. */
  changes: string;
  branches: string;
  remotes: string;
  groupRemote: string;
  groupLocal: string;
  noBranches: string;
  noRemotes: string;
  more: string;
  showAll: string;
  refresh: string;
  showRemoteBranches: string;
  hideRemoteBranches: string;
  showInactive: string;
  showMerged: string;
  collapseAll: string;
  cleanup: string;
  deleteSelected: string;
  pushSelected: string;
  fastForwardSelected: string;
  copyNameSelected: string;
  addRemote: string;
  managePullRequestProviders: string;
  fetchRemote: string;
  editUrl: string;
  renameRemote: string;
  removeRemote: string;
  copyUrl: string;
  stashes: string;
  noStashes: string;
  /** The Branches view's Search Branch (#459). */
  search: string;
  /** The Branches view's More Actions' View Reflog (#459). */
  viewReflog: string;
  /** The column's drag handle (#459). */
  resize: string;
  /** The Worktrees view (#506). */
  worktrees: string;
  revealWorktree: string;
  copyWorktreePath: string;
  /** Open in New Tab (#516), and why it is greyed out on the Tab's own. */
  openWorktreeInNewTab: string;
  alreadyInThisTab: string;
  locked: string;
  prunable: string;
  /** The Worktrees view's Remove… (#510). */
  removeWorktree: string;
  /** The Worktrees view's Add Worktree… (#509). */
  addWorktree: string;
  /** The branch menu's Checkout in New Worktree… (#509), and why it is
   *  greyed out: on HEAD, and on a branch another worktree has checked out —
   *  that worktree's path is written after it. */
  checkoutInNewWorktree: string;
  checkoutInNewWorktreeHead: string;
  checkoutInNewWorktreeElsewhere: string;
  /** The graph's commit menu's item for a worktree on a new branch from the
   *  commit (#513): the desktop entry adds it there, not the side views. */
  createWorktreeFromCommit: string;
  /** The menu of a file in the graph's conflict banner (#411): the desktop
   *  entry adds it there, not the side views. */
  openInMergeEditor: string;
  openInMergeTool: string;
  /** The worktree menu's Lock… and Unlock (#511), and why both are greyed
   *  out on the main worktree. */
  lockWorktree: string;
  unlockWorktree: string;
  mainWorktreeNotLocked: string;
  /** The Worktrees view's Prune Worktrees… (#511). */
  pruneWorktrees: string;
  /** The Worktrees view's Clean Up Worktrees… (#759). */
  cleanUpWorktrees: string;
  /** The graph's dialog of a checkout, move or delete git refused while
   *  another worktree has the branch: its switch to that worktree (#512). */
  switchToHoldingWorktree: string;
};

/** Host → page: every view, whole each time. `null` for a view whose read has
 *  not landed yet, or failed. */
export type SideViewStateMessage = {
  command: "sideViewState";
  repo: string;
  branches: SideViewBranches | null;
  remotes: SideViewRemote[] | null;
  /** Newest first, as git lists them. */
  stashes: SideViewStash[] | null;
  /** The repository's worktrees, the main one first, as git lists them. */
  worktrees: SideViewWorktree[] | null;
  /** Whether the Tab has a Worktrees view: a standalone worktree Tab has
   *  none (#516). */
  worktreesShown: boolean;
  /** The `seq` of the last `sideViewSetFilter` the host had taken when it
   *  sent this; 0 before any since the page loaded. The page keeps its own
   *  highlight against a state from before its latest ask. */
  filterSeq: number;
  /** Which branch and stash actions the settings hide, as the graph's menu
   *  reads them. */
  cmv: Pick<ContextMenuActionsVisibility, "branch" | "remoteBranch" | "stash">;
  strings: SideViewStrings;
};

/** Host → page: the files of a stash the page expanded, `null` when they could
 *  not be read. A stash never changes under its SHA, so the page keeps them. */
export type SideViewStashFilesMessage = {
  command: "sideViewStashFiles";
  repo: string;
  id: string;
  files: SideViewStashFile[] | null;
};

/** Host → page: lay the column out so (#459) — on the page's word that it
 *  listens, and whenever the app's layout changes, from any Tab or the View
 *  menu. */
export type SideViewLayoutMessage = {
  command: "sideViewLayout";
  layout: SideViewLayout;
  /** The `seq` of the last `sideViewResize` from this Tab's page that the host
   *  had handled when it sent this; none (or 0) before the first. A page that
   *  has sent a later one since keeps its own width: this layout is older
   *  than what it last wrote, the echo of an earlier step among them. */
  resizeSeq?: number;
};

/** Host → page: lay the views out top to bottom so — whenever the app's
 *  order changes, from any Tab, the one that dragged it among them. */
export type SideViewOrderMessage = { command: "sideViewOrder"; order: SideViewOrder };

/** Everything the host posts to the side views. */
export type SideViewMessage =
  | SideViewStateMessage
  | SideViewStashFilesMessage
  | SideViewLayoutMessage
  | SideViewOrderMessage
  | WorktreeCleanupMessage;

/** What the Remotes view does to one remote it lists. */
export type SideViewRemoteAction = "fetch" | "editUrl" | "rename" | "remove" | "copyUrl";

/** What the Worktrees view asks of one worktree it lists (#506): switch the
 *  Tab to it, open it in a Tab of its own (#516), show its folder in the
 *  system's file manager, copy its path, remove it (#510), lock or unlock
 *  it (#511). Adding one is `sideViewAddWorktree` (#509), and pruning them
 *  `sideViewPruneWorktrees` (#511), which name no worktree. */
export type SideViewWorktreeAction =
  | "switch"
  | "openInNewTab"
  | "reveal"
  | "copyPath"
  | "remove"
  | "lock"
  | "unlock";

/** Page → host. */
export type SideViewRequest =
  /** The page listens: until it says so after each load, the host holds the
   *  state back rather than send it into nothing. */
  | { command: "sideViewReady" }
  /** Read both views again, past the coalescing window: the user asked. */
  | { command: "sideViewRefresh" }
  | { command: "sideViewToggle"; field: SideViewToggleField }
  /** Make `branches` the repo's branch filter: the tree's selection, or
   *  Show All's empty one. `seq` counts the page's asks, from 1 at each load. */
  | { command: "sideViewSetFilter"; repo: string; branches: string[]; seq: number }
  /** A batch action whose every selected branch was ruled out, for the host
   *  to say so. */
  | { command: "sideViewNoTargets"; skipped: BatchSkipped[] }
  | { command: "sideViewAddRemote" }
  | { command: "sideViewManagePullRequestProviders" }
  | { command: "sideViewRemote"; action: SideViewRemoteAction; name: string }
  /** Run `action` on the stash listed as `id`: in the host, through core
   *  (ADR-0029), on the stash as the host listed it. */
  | { command: "sideViewStash"; action: StashAction; id: string }
  /** Read the files of the stash listed as `id`. */
  | { command: "sideViewStashFiles"; id: string }
  /** Open the diff of the file at `path` in the stash listed as `id`. */
  | { command: "sideViewStashDiff"; id: string; path: string }
  /** VS Code's Search Branch (#459): asked in the host prompt overlay, over
   *  the tree the host last read; what is checked becomes the filter. */
  | { command: "sideViewSearch" }
  /** The instance's View Reflog, as the application menu runs it (#459). */
  | { command: "sideViewViewReflog" }
  /** Run `action` on the worktree listed at `path`. The host acts only on a
   *  worktree it listed last: any other path is nothing it does. */
  | { command: "sideViewWorktree"; action: SideViewWorktreeAction; path: string }
  /** Add a worktree (#509): on `branch`, a branch as the Branches view lists
   *  it (the Branches view's or the graph's branch menu's Checkout in New
   *  Worktree…, #513), or — null — one the host asks for (the Worktrees
   *  view's Add Worktree…). The host takes `branch` only as a branch it read
   *  — whether or not the tree's toggles show it, and read once more before
   *  refusing one — neither HEAD nor checked out by another worktree. */
  | { command: "sideViewAddWorktree"; branch: string | null }
  /** Add a worktree on a new branch made at `commit`, a full hash (#513):
   *  the graph's commit menu's item. The host asks the new branch's name,
   *  its start point — `commit` unless changed — and where, and takes
   *  `commit` only as a full hash. */
  | { command: "sideViewAddWorktreeAtCommit"; commit: string }
  /** Prune the worktrees git lists as prunable (#511): the host asks first,
   *  and does nothing while it listed none last. */
  | { command: "sideViewPruneWorktrees" }
  /** Switch the Tab to the worktree at `path`, which the host reported has a
   *  branch checked out when git refused a checkout, move or delete of it
   *  (#512): the graph's dialog of that refusal offered it. The host takes
   *  it only as a worktree of the repository it lists then. */
  | { command: "sideViewSwitchToHoldingWorktree"; path: string }
  /** The user left the column `width` wide (#459): the app's, from now on.
   *  `seq` counts the page's resizes, from 1 at each load. */
  | { command: "sideViewResize"; width: number; seq: number }
  /** The user opened or closed `section`: the app's, from now on. */
  | { command: "sideViewSectionOpen"; section: SideViewOpenableSection; open: boolean }
  /** The user dragged the views into `order`: the app's, from now on. */
  | { command: "sideViewSectionOrder"; order: SideViewOrder }
  /** The worktree cleanup dialog's (#759), which the Worktrees view opens. */
  | WorktreeCleanupRequest;

/** Page → Tab: the side views as the user left them now (`SideViewUi`),
 *  posted whenever that changes. Not a `SideViewRequest`: the Tab keeps it,
 *  across the instances it shows, and no instance hears it. */
export type SideViewUiReport = { command: "sideViewUi"; ui: SideViewUi };

/** Checked by the compiler (ADR-0031). */
export const SIDE_VIEW_COMMANDS_STAY_APART: NoCommandShared<
  SideViewMessage["command"],
  ResponseMessage["command"]
> &
  NoCommandShared<SideViewRequest["command"], RequestMessage["command"]> &
  NoCommandShared<SideViewUiReport["command"], RequestMessage["command"]> &
  NoCommandShared<SideViewUiReport["command"], SideViewRequest["command"]> = true;

/** A scroll offset as a page may state one. */
const isScroll = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Whether `value` is the side views' UI state (`SideViewUi`): what a page
 *  reports, and what the host serves the next page with. Every field is
 *  checked, a page not being taken at its word. */
export function isSideViewUi(value: unknown): value is SideViewUi {
  if (!isRecord(value)) return false;
  const { branchesExpanded, stashesExpanded, scroll } = value;
  return (
    Array.isArray(branchesExpanded) &&
    branchesExpanded.every(
      (entry: unknown) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "boolean"
    ) &&
    isStringArray(stashesExpanded) &&
    isRecord(scroll) &&
    SIDE_VIEW_SECTIONS.every((name) => isScroll(scroll[name]))
  );
}

/** Whether `data`, posted by a Tab's page, is its side views' UI state. */
export function isSideViewUiReport(data: unknown): data is SideViewUiReport {
  return isRecord(data) && data.command === "sideViewUi" && isSideViewUi(data.ui);
}

/** Whether `data`, heard on the page's `message` channel, is the side views'. */
export function isSideViewStateMessage(data: unknown): data is SideViewStateMessage {
  return (
    isRecord(data) &&
    data.command === "sideViewState" &&
    typeof data.repo === "string" &&
    typeof data.filterSeq === "number" &&
    isRecord(data.cmv) &&
    isRecord(data.strings)
  );
}

/** Whether `value` is a layout, as the host states one. */
export function isSideViewLayout(value: unknown): value is SideViewLayout {
  return (
    isRecord(value) &&
    typeof value.width === "number" &&
    Number.isFinite(value.width) &&
    typeof value.shown === "boolean"
  );
}

/** Whether `value` names one of the column's views, the Changes view among
 *  them. */
export const isSideViewOpenableSection = (value: unknown): value is SideViewOpenableSection =>
  typeof value === "string" && (SIDE_VIEW_OPENABLE_SECTIONS as readonly string[]).includes(value);

/** `value` as the views' open state, keeping only what names a view and says
 *  open or closed: a later version's, or a hand-edited file's, is read as far
 *  as this one understands it. */
export function sideViewSectionsOpenOf(value: unknown): SideViewSectionsOpen {
  const sections: SideViewSectionsOpen = {};
  if (!isRecord(value)) return sections;
  for (const section of SIDE_VIEW_OPENABLE_SECTIONS) {
    const open = value[section];
    if (typeof open === "boolean") sections[section] = open;
  }
  return sections;
}

/** Whether `value` is an order of the views as a page states one: every view,
 *  once. */
export function isSideViewOrder(value: unknown): value is SideViewOrder {
  return (
    Array.isArray(value) &&
    value.length === SIDE_VIEW_OPENABLE_SECTIONS.length &&
    value.every(isSideViewOpenableSection) &&
    new Set(value).size === value.length
  );
}

/** `value` as an order of the views: what names a view, once each, in the
 *  order it says, and any view it leaves out after them in its default place
 *  — a later version's, or a hand-edited file's, read as far as this one
 *  understands it. The default order without one. */
export function sideViewOrderOf(value: unknown): SideViewOrder {
  const order: SideViewOpenableSection[] = [];
  if (Array.isArray(value)) {
    for (const section of value) {
      if (isSideViewOpenableSection(section) && !order.includes(section)) order.push(section);
    }
  }
  for (const section of SIDE_VIEW_OPENABLE_SECTIONS) {
    if (!order.includes(section)) order.push(section);
  }
  return order;
}

/** Whether `data`, heard on the page's `message` channel, is the views'
 *  order. */
export function isSideViewOrderMessage(data: unknown): data is SideViewOrderMessage {
  return isRecord(data) && data.command === "sideViewOrder" && isSideViewOrder(data.order);
}

/** Whether `data`, heard on the page's `message` channel, is the column's
 *  layout. */
export function isSideViewLayoutMessage(data: unknown): data is SideViewLayoutMessage {
  return (
    isRecord(data) &&
    data.command === "sideViewLayout" &&
    isSideViewLayout(data.layout) &&
    (data.resizeSeq === undefined || typeof data.resizeSeq === "number")
  );
}

/** Whether `data`, heard on the page's `message` channel, is a stash's files. */
export function isSideViewStashFilesMessage(data: unknown): data is SideViewStashFilesMessage {
  return (
    isRecord(data) &&
    data.command === "sideViewStashFiles" &&
    typeof data.repo === "string" &&
    typeof data.id === "string" &&
    (data.files === null || Array.isArray(data.files))
  );
}

const TOGGLE_FIELDS: readonly string[] = [
  "showRemoteBranches",
  "showInactiveBranches",
  "showMergedBranches"
] satisfies SideViewToggleField[];
const REMOTE_ACTIONS: readonly string[] = [
  "fetch",
  "editUrl",
  "rename",
  "remove",
  "copyUrl"
] satisfies SideViewRemoteAction[];
const WORKTREE_ACTIONS: readonly string[] = [
  "switch",
  "openInNewTab",
  "reveal",
  "copyPath",
  "remove",
  "lock",
  "unlock"
] satisfies SideViewWorktreeAction[];

/** Whether `data`, posted by a Tab's page, is one of its side views' requests.
 *  A page is not to be taken at its word, so every field is checked. */
export function isSideViewRequest(data: unknown): data is SideViewRequest {
  if (!isRecord(data)) return false;
  switch (data.command) {
    case "sideViewReady":
    case "sideViewRefresh":
    case "sideViewAddRemote":
    case "sideViewManagePullRequestProviders":
    case "sideViewSearch":
    case "sideViewViewReflog":
    case "sideViewPruneWorktrees":
      return true;
    case "sideViewResize":
      return (
        typeof data.width === "number" &&
        Number.isFinite(data.width) &&
        typeof data.seq === "number" &&
        Number.isFinite(data.seq)
      );
    case "sideViewSectionOpen":
      return isSideViewOpenableSection(data.section) && typeof data.open === "boolean";
    case "sideViewSectionOrder":
      return isSideViewOrder(data.order);
    case "sideViewToggle":
      return typeof data.field === "string" && TOGGLE_FIELDS.includes(data.field);
    case "sideViewSetFilter":
      return (
        typeof data.repo === "string" &&
        isStringArray(data.branches) &&
        typeof data.seq === "number"
      );
    case "sideViewNoTargets":
      return (
        Array.isArray(data.skipped) &&
        data.skipped.every(
          (s) =>
            isRecord(s) &&
            typeof s.ref === "string" &&
            (s.reason === "checkedOut" ||
              s.reason === "checkedOutElsewhere" ||
              s.reason === "remote")
        )
      );
    case "sideViewRemote":
      return (
        typeof data.name === "string" &&
        typeof data.action === "string" &&
        REMOTE_ACTIONS.includes(data.action)
      );
    case "sideViewStash":
      return typeof data.id === "string" && isStashAction(data.action);
    case "sideViewStashFiles":
      return typeof data.id === "string";
    case "sideViewStashDiff":
      return typeof data.id === "string" && typeof data.path === "string";
    case "sideViewWorktree":
      return (
        typeof data.path === "string" &&
        typeof data.action === "string" &&
        WORKTREE_ACTIONS.includes(data.action)
      );
    case "sideViewAddWorktree":
      return data.branch === null || typeof data.branch === "string";
    case "sideViewAddWorktreeAtCommit":
      return typeof data.commit === "string";
    case "sideViewSwitchToHoldingWorktree":
      return typeof data.path === "string";
    default:
      return isWorktreeCleanupRequest(data);
  }
}
