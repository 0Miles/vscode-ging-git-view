/* The graph view, for every entry that shows one: `main.ts` (the VS Code
 * entry) and `desktop/main.ts` (ADR-0031). Importing this module builds nothing
 * and reads nothing of the page — no `viewState`, no `vscode.getState()`, no
 * listener on `window` or `document` — so an entry can import it and still
 * decide what runs first. Everything that touches the page happens in
 * {@link startGitGraphView}, at the bottom of the file, once.
 *
 * The one exception sits in an import: `./utils/vscode` calls
 * `acquireVsCodeApi()` as it is evaluated, so whichever Host loads an entry
 * has to have provided it already — VS Code does, and so does the desktop
 * host's preload (#386). */

import type {
  ActionPayload,
  ActionRequest,
  ActionResponseExtra,
  BatchActionPayload,
  BatchActionRequest,
  BatchDeleteResult,
  BatchRefResult,
  BatchRefState,
  BatchResultOf,
  BranchCheckedOutElsewhere,
  BranchSearchEntry,
  BranchRedundancy,
  ChildRebaseProgress,
  CommitOrdering,
  GitCommandStatus,
  GitCommitDetails,
  GitCommitNode,
  GitFileChange,
  GitFileChangeType,
  GitIdentity,
  GitOperation,
  GitResetMode,
  GitTagDetails,
  RebaseChildren,
  RebaseChildSkipReason,
  RedundancyCommit,
  RepoIdentity,
  SelectionConflict,
  SelectionDiff,
  StashApplyFailure
} from "@ging/shared/backend/types";
import { displayRef, REMOTE_PREFIX } from "@ging/shared/backend/utils/branchRef";
import { idleDays } from "@ging/shared/backend/utils/idleDays";
import {
  planRebase,
  type RebaseCommit,
  type RebasePlan,
  rebaseTodo
} from "@ging/shared/backend/utils/rebasePlan";
import { REF_ACTION_CATALOGUE } from "@ging/shared/backend/utils/refActionCatalogue";
import { isRefNameInvalid } from "@ging/shared/backend/utils/refName";
import type { LocalizedStrings } from "@ging/webview/webviewL10n";

import { BatchRun, type BatchRunCommand, type BatchRunOptions } from "./batchRun";
import {
  defaultCheckedRefs,
  groupFactToggles,
  groupToggleState,
  mergeCheckedRefs
} from "./branchCleanup";
import { attachBranchDrag, type BranchDrop } from "./branchDrag";
import { childRebaseProgressText } from "./childRebaseProgress";
import {
  applySelectionGesture,
  effectiveGesture,
  emptySelection,
  sameCommits,
  selectionGesture,
  selectionView,
  selectOnly,
  type SelectionRows
} from "./commitSelection";
import { applyDialogMemory, extractDialogMemory } from "./dialogMemory";
import { createErrorReporter } from "./errorReporting";
import { buildFindMatches, planFindLoad, resolveFindCurrent, type FindMatch } from "./find";
import { Graph } from "./graph";
import { planLocate } from "./locate";
import { progressBar } from "./progressBar";
import { type RebaseReplay, rebaseReplay } from "./rebaseReplay";
import { menuFor, type RefMenuActions, type RefTarget } from "./refContextMenu";
import { formatDate, pad2 } from "./utils/date";
import { addListenerToClass, blinkRow, insertAfter } from "./utils/dom";
import { replaceEmojiShortcodes } from "./utils/emoji";
import {
  alterGitFileTree,
  compactGitFileTree,
  deserializeGitFileTree,
  generateGitFileListHtml,
  generateGitFileTree,
  generateGitFileTreeHtml,
  gitFileRowOrigin,
  isGitFolderOpen,
  parentGitFolderRow,
  serializeGitFileTree,
  setGitFolderOpen,
  visibleGitFileTreeRows
} from "./utils/fileTree";
import {
  arraysEqual,
  branchFilterLabel,
  commitNodeTooltip,
  commitsReachableFrom,
  dropCommitPossible,
  ELLIPSIS,
  graphNavigationTarget,
  latestTagName,
  type RebaseOntoRange,
  rebaseRangeContains,
  selectionRebaseRange,
  signatureCategory,
  splitDisplayRemoteRef,
  substituteRefSpaces
} from "./utils/git";
import {
  escapeHtml,
  fillTemplate,
  firstIssueUrl,
  linkifyCommitHashes,
  linkifyIssues,
  linkifyUrls,
  preserveLeadingWhitespace,
  renderInlineMarkdown,
  unescapeHtml
} from "./utils/html";
import { svgIcons } from "./utils/icons";
import { RovingTabStop, stepWithinGroup } from "./utils/rovingFocus";
import { getVSCodeStyle, sendMessage, vscode } from "./utils/vscode";

/** Where every failure this view cannot handle goes: to the host, and from
 *  there into the GING Output Channel (ADR-0016). Armed as the first thing
 *  {@link startGitGraphView} does, so the failures thrown while the view is
 *  being built are reported too — though not one thrown before that call:
 *  while this module or one it imports is evaluating, or in whatever an entry
 *  does before starting the view. All of that is earlier than anything here
 *  can reach, and none of it reads the page. */
const errorReporter = createErrorReporter((report) =>
  sendMessage({ command: "reportError", report })
);

/** Everything in the graph that keyboard focus can land on. Each is also a
 *  context-menu source, which is the point: a menu that only `contextmenu` can
 *  raise needs a focusable element to be raised from. */
const GRAPH_FOCUSABLE = "tr.commit, tr.unsavedChanges, #tableColHeaders, .tableColHeader, .gitRef";

/** Everything that can raise a context menu, and so everything Shift+F10 and
 *  the Context Menu key have to work on. The header *row* is absent: its menu
 *  belongs to the individual column headers, which Left/Right reach. */
const MENU_SOURCES =
  "tr.commit, tr.unsavedChanges, .tableColHeader, .gitRef, .gitFile, .commitBodyLink";

/** What Enter and Space activate. Commit-message links are absent: they are real
 *  `<a href>`s, and the browser already knows Enter follows a link while Space
 *  scrolls the page. The footer's two controls are absent for the same reason —
 *  they are real `<button>`s, and a second opinion about Enter is how a button
 *  gets pressed twice. */
const ACTIVATABLE = GRAPH_FOCUSABLE + ", .gitFile";

/** The controls inside a dialog whose own Enter means something — a button
 *  presses itself, a link follows, a textarea breaks the line, a summary
 *  opens or closes its details (#303) — so the dialog's "Enter confirms" stays
 *  out of their way (#141). `a[href]`, not `a`: an anchor without one does
 *  nothing on Enter, and so confirms. */
const OWNS_ENTER = "button, a[href], textarea, summary";

/** The graph footer's controls, by id. Peers rather than a roving group: Tab
 *  visits each of them, so neither needs a tabindex and there is no tab stop to
 *  hold between them — being real `<button>`s is the whole of it (#88).
 *
 *  The list exists so a redraw can tell "focus was on a control this footer is
 *  about to destroy" from "focus is somewhere else entirely". See
 *  {@link GitGraphView.rememberFooterFocus}. */
const FOOTER_CONTROLS = new Set(["loadMoreCommitsBtn", "resetLoadedCommitWindowBtn"]);

/** The commit table's column-header row. A row for navigation — Up from the
 *  first commit reaches it, which is what makes the column and commit-ordering
 *  menu keyboard-reachable — but not a place to enter the grid at. */
function isHeaderRow(row: HTMLElement): boolean {
  return row.id === "tableColHeaders";
}

/** How far below the top of the viewport the graph's visible rows begin: the
 *  height of the frozen control bar and column headers (#206), which rows
 *  scroll under. For the scrolls the webview works out by hand; the browser's
 *  own `scrollIntoView` already clears the header without being told.
 *
 *  Read off a row's `scroll-margin-top`, because that rule is how the browser
 *  is told — so main.css stays the one place the number lives, and the two
 *  kinds of scroll cannot disagree about it. 0 with no row to read (nothing is
 *  frozen over a table that is not there) and wherever layout is absent. */
function frozenHeaderHeight(
  row: Element | null = document.querySelector("#commitTable tr.commit")
): number {
  if (row === null) return 0;
  const margin = parseFloat(getComputedStyle(row).scrollMarginTop);
  return Number.isFinite(margin) ? margin : 0;
}

/** How far above the bottom of the viewport the graph's visible rows end: the
 *  height of the Commit Details View while it is open and docked to the
 *  bottom, which rows scroll under the way they scroll under the frozen header
 *  (#217); 0 when nothing is docked. The bottom-edge counterpart of
 *  {@link frozenHeaderHeight}, and read the same way: off a row's
 *  `scroll-margin-bottom`, which main.css sets only while the panel is docked,
 *  so main.css stays the one place the number lives. */
function dockedCdvHeight(
  row: Element | null = document.querySelector("#commitTable tr.commit")
): number {
  if (row === null) return 0;
  const margin = parseFloat(getComputedStyle(row).scrollMarginBottom);
  return Number.isFinite(margin) ? margin : 0;
}

/** A stretch of the viewport, top to bottom, in px down from its top edge. */
type VerticalSpan = { top: number; bottom: number };

/** A link in the Commit Details View's summary, as a redraw finds it again:
 *  where it points, and which of the links pointing there it is (#251). */
type CdvLinkKey = { href: string; index: number };

/** How far to scroll the page — down when positive — to bring `block` into
 *  `visible`, the stretch of the viewport rows can be seen in (below the
 *  frozen header, above anything docked over the bottom). Both are in viewport
 *  coordinates, as `getBoundingClientRect` reports them; 0 means the page stays.
 *
 *  `centre` puts the block's middle at the middle of `visible`. Otherwise the
 *  page moves only as far as it takes: a block starting above `visible` comes
 *  down to its top, and one ending past its bottom comes up to leave a 16px gap
 *  under it. Either way a block too tall to fit stops with its top right at
 *  `visible`'s: the top is the row that was clicked, and it stays in sight
 *  (#216, #228). */
function revealDelta(block: VerticalSpan, visible: VerticalSpan, centre: boolean): number {
  const toTop = block.top - visible.top;
  if (centre) {
    return Math.min((block.top + block.bottom) / 2 - (visible.top + visible.bottom) / 2, toTop);
  }
  if (toTop < 0) return toTop;
  const toBottom = block.bottom - (visible.bottom - 16);
  return toBottom > 0 ? Math.min(toBottom, toTop) : 0;
}

/** Whether `elem` is part of the frozen column-header row — the row or one of
 *  its cells — and so always on screen while the table is (#206). Nothing
 *  there may be scrolled into view: only the *cells* stick, a `tr` cannot, so
 *  the row's own box stays at the top of the page, and `scrollIntoView` on it
 *  hauls the page all the way back up for a row the user is looking at. */
function inFrozenHeader(elem: HTMLElement): boolean {
  return elem.closest("#tableColHeaders") !== null;
}

/** What a commit table row *stands for*, as opposed to which element it is.
 *  `renderTable` replaces every row object, so anything that has to survive a
 *  re-render — the keyboard's place in the graph above all — has to name its
 *  row by this and look it up again afterwards. A commit's hash is the obvious
 *  key; the header and uncommitted-changes rows are one of a kind, so their
 *  place in the table is key enough.
 *
 *  Rows are as fine as this goes, deliberately. Focus sitting on a ref chip
 *  *within* a row comes back to the row, so a re-render resets the Left/Right
 *  axis of ADR-0014 while preserving the Up/Down one. Keying the widgets too
 *  would need a second identity scheme for chips whose row may itself have
 *  gone, to buy back an axis the user re-enters with one keypress — and before
 *  any of this, focus was lost outright, so the row is already the whole of the
 *  ground gained. */
function graphRowKey(row: HTMLElement): string {
  return row.dataset.hash ?? (isHeaderRow(row) ? "#columnHeaders" : "#uncommittedChanges");
}

/** What a Commit Details View file row *stands for*, the way
 *  {@link graphRowKey} names a commit row — the path the row is about, which is
 *  what the user thinks they are standing on. Two renders of the same view give
 *  the same file the same key, so it survives the redraw that replaces every
 *  row object.
 *
 *  The path, not the row's position, for the same reason a commit is keyed by
 *  hash: the tree and list layouts order and label the rows differently, and a
 *  file's index means nothing across the two. The path is written into both
 *  layouts' markup by the same `renderGitFileRow`, so the key is the one thing
 *  that does not change between them. It is also unique within a view: a commit
 *  changes any given path at most once. */
function cdvFileKey(file: HTMLElement): string {
  return file.dataset.newfilepath!;
}

/** Which of `rows` keyboard focus is in — the row itself, or a widget nested
 *  inside it, such as a ref chip. Undefined when focus is somewhere else
 *  entirely, which each caller reads its own way: as no row to key, as a cue to
 *  step from the expanded commit instead, or as nothing to walk. */
function focusedRow(rows: HTMLElement[]): HTMLElement | undefined {
  const active = document.activeElement;
  return rows.find((row) => row === active || row.contains(active));
}

/** The focusable elements of a commit table row, in visual order: the ref chips
 *  of a commit row, the column headers of the header row. Left/Right walk
 *  these — the row itself is what Up/Down move between. */
function rowWidgets(row: HTMLElement): HTMLElement[] {
  // A hidden column's header still exists in the markup but `display: none`
  // takes it out of the focus order, so walking onto it would strand focus.
  return Array.from(row.querySelectorAll<HTMLElement>(".gitRef, .tableColHeader")).filter(
    (widget) => !widget.classList.contains("hidden")
  );
}

/** The keyboard's way of asking for a context menu (Shift+F10, or the Context
 *  Menu key). Dispatched on the focused element so it bubbles to the same
 *  handlers a right-click reaches, and so the innermost source wins — a ref
 *  chip rather than the commit row behind it — exactly as it does for the
 *  pointer. */
const MENU_KEY_EVENT = "ging.contextMenuKey";

/** ExpandedCommit in the JSON-safe form saved with vscode.setState: DOM
 *  references are dropped (renderTable re-binds them to the fresh rows) and
 *  the file tree's Maps are converted to arrays. */
function serializeExpandedCommit(
  expandedCommit: ExpandedCommit | null
): SerializedExpandedCommit | null {
  if (expandedCommit === null) return null;
  const { srcElem: _src, fileTree, ...rest } = expandedCommit;
  return { ...rest, fileTree: fileTree !== null ? serializeGitFileTree(fileTree) : null };
}

/** Revive a persisted ExpandedCommit. An invalid file tree (e.g. saved by a
 *  version that persisted Maps, which JSON collapsed to {}) becomes NULL, so
 *  renderTable re-requests the commit details instead of crashing. */
function deserializeExpandedCommit(
  expandedCommit: SerializedExpandedCommit | null
): ExpandedCommit | null {
  if (!expandedCommit) return null;
  // A state saved before the selection was a set (#552) carries the compared
  // commit's hash; the selection holds it now (see restoreSelection). One saved
  // before the selection's own diff (#553) carries a comparison of its two
  // ends, which is not what the selection shows now: it is asked for again.
  const {
    compareWithHash: _with,
    compareFromHash: _from,
    compareToHash: _to,
    compareFileChanges: _files,
    compareHashes,
    comparison,
    ...rest
  } = expandedCommit;
  return {
    ...rest,
    srcElem: null,
    compareHashes: compareHashes ?? null,
    comparison: comparison ?? null,
    fileTree: deserializeGitFileTree(expandedCommit.fileTree)
  };
}

/** The selection a saved state restores to. A state saved before the
 *  selection was a set (#552) has none, and restores to the commits its Commit
 *  Details View showed: the expanded one, plus the one CTRL-compared with it,
 *  with the expanded one as anchor and main row — so the panel comes back
 *  under the same row. Rows that cannot be selected, or are no longer loaded,
 *  drop out when the table is drawn. */
function restoreSelection(state: WebViewState): CommitSelection {
  if (state.selection !== undefined) return state.selection;
  const saved = state.expandedCommit;
  if (!saved) return emptySelection();
  const withHash = saved.compareWithHash ?? null;
  return {
    hashes: withHash !== null ? [saved.hash, withHash] : [saved.hash],
    anchor: saved.hash,
    primary: saved.hash
  };
}

/** The batch actions a BatchRun can execute, named by their protocol command
 *  so the tag can never drift from the messages it labels. */
type BatchActionKind = BatchActionRequest["command"];
/** What one batch action needs to execute its run's commands: how to send a
 *  round, what to show while it runs, how to title a failed summary, and —
 *  for actions with a retry round — the retry confirmation's body. */
type BatchSpec<K extends BatchActionKind> = {
  send: (refs: string[], round: 1 | 2, params: BatchParams & BatchActionParams<K>) => void;
  running: string;
  errorTitle: string;
  retryBody?: (refs: string[]) => string;
  /** HTML shown once beneath a failed summary's list of refs, or null for
   *  none — for a reason several refs share that git's own lines leave
   *  unexplained. Handed only the failed results. */
  failureNote?: (failed: BatchResultOf<K>[]) => string | null;
};
/** What every batch run carries for its adapter whatever the action is: the
 *  repository the run was started for. Each action's own parameters intersect
 *  with this, so no `send` has to read the repo at send time — by then the
 *  confirmation, the host round-trip and possibly a retry dialog have all
 *  happened. */
type BatchParams = { repo: string };
/** One batch action's own parameters: its request, less the refs that each
 *  round names for itself. */
type BatchActionParams<K extends BatchActionKind> = Omit<
  BatchActionPayload<K>,
  "refs" | "branchNames"
>;
/** What a {@link BatchRun} is told about each batch action: its per-ref result
 *  and the parameters its run echoes. */
type BatchActionTypes = {
  [K in BatchActionKind]: { result: BatchResultOf<K>; params: BatchParams & BatchActionParams<K> };
};

/** Where Find is standing, in the form something that moved it can put it back.
 *  The hash is the position; the index is only what `resolveFindCurrent` falls
 *  back to on the one case the hash cannot cover — the match having stopped
 *  matching while the branch index was out. */
type FindPosition = { hash: string | null; index: number };

/** A step onto a match that a branch names, waiting on a fresh branch index —
 *  the branch may have moved since the one in hand was fetched, so where the
 *  step lands is settled against the answer, not against the click. Nothing
 *  about the step has happened yet; `direction` is the one thing it would set,
 *  carried here rather than written, and written only if the step goes ahead. */
type PendingFindNavigation = { hash: string; branchRefs: string[]; direction: -1 | 1 };

/** Whether the step that called {@link GitGraphView.loadFindMatch} may record
 *  itself.
 *
 *  - `move`: go ahead. Either the match is already loaded and no request was
 *    needed — emphatically not a failure, and the ordinary case — or a load is
 *    on its way and the page that lands will draw it.
 *  - `hold`: nothing went out, so nothing may be recorded. Either the request
 *    was dropped ({@link GitGraphView.commitLoadInFlight}), or the plan needs
 *    confirming and the user has not answered — and while that dialog stands,
 *    no more has happened than if the request had been dropped.
 *
 *  Both sources of `hold` are visible to the user, and neither caller has to
 *  know which one it got: the confirming one put a question on screen, and the
 *  dropped one raises `dialogFindStepBusy` where it is refused (#137). That
 *  parity is why the callers may go on treating `hold` as one answer — before
 *  it held, half of every `hold` was a step that reported nothing at all. */
type FindLoadOutcome = "move" | "hold";

/** What brought {@link GitGraphView.loadMoreCommits} here — and therefore
 *  whether a refusal has anyone to report to.
 *
 *  Named for ADR-0019's own two categories rather than for the two input
 *  devices, because the category is the part a third caller would have to get
 *  right. Pressing the footer button is an **operation**: the user asked for the
 *  next page, so a page that cannot be fetched is news they are owed. Reaching
 *  the bottom of the graph is **browsing** —「捲到底是瀏覽:使用者什麼都沒要
 *  求」— so there is no request to refuse and nobody to tell, and an error
 *  dialog raised over a scroll is exactly the operation-level side effect that
 *  ADR's title forbids.
 *
 *  Until now the two paths shared every effect they had. The ADR's 後果 section
 *  is sometimes read as an earlier divergence, but it is not one: it took
 *  `hideCommitDetails()` off *both* paths, which is the two of them going on
 *  agreeing about everything. How the refusal is delivered is the first thing
 *  they genuinely do not share — hence a named distinction rather than a
 *  boolean, so the next reader sees a claim rather than a flag. */
type LoadMoreTrigger = "operation" | "browsing";

/**
 * A commit or branch a rebase is aimed at, in the two spellings its dialog
 * needs: `value` is what git is handed and what travels on the wire, `label`
 * how that same object is written for the user — an abbreviated hash for a
 * commit, its own name for a branch.
 *
 * They are two values, not one: an abbreviated hash is not the hash the
 * message carries. Keeping them apart is also what makes the escaping
 * decidable — **both are raw text**. The printed command escapes the whole
 * line it builds (`rebasePickCommandHtml`), and the confirmation escapes
 * `label` at the point it interpolates it, so no caller has to remember which
 * form it owes. Passing pre-escaped HTML in here is the bug this shape exists
 * to prevent: it printed `fix&amp;bug` in a command line that runs against
 * `fix&bug`, which ADR-0022 requires to be the same string.
 */
type RebaseTarget = { value: string; label: string };

/** The rebase target a commit is: git takes the full hash, the user reads the
 *  abbreviated one. */
const commitTarget = (hash: string): RebaseTarget => ({ value: hash, label: abbrevCommit(hash) });

/** The rebase target a local branch is — git and the user read the same name.
 *  Only local branches reach this: rebase is a `refKinds: "local"` action, so
 *  the display ref and the canonical ref are the one string (GLOSSARY.md,
 *  "Ref 的兩種形"). */
const branchTarget = (refName: string): RebaseTarget => ({ value: refName, label: refName });

/** What a Repository Settings change costs the graph: its branch list and its
 *  commits, only its commits, or nothing — the side-view's two hide toggles
 *  steer a view the graph does not draw. */
type RepoSettingReload = "branches" | "commits" | null;

/** The Repository Settings drawer's checkboxes (#183), in the order it shows
 *  them, each named by the repo-state field it overrides.
 *
 *  Labels are l10n *keys*, for the reason {@link ACTION_FAILURE}'s are: this is
 *  module level, and `l10n` is a global the host injects into the page. So is
 *  `info`: the full explanation an ⓘ beside the label carries, for a toggle
 *  whose label cannot say everything it does. */
const REPO_SETTING_TOGGLES: {
  field: Exclude<GG.RepoSettingField, "commitOrdering">;
  label: keyof LocalizedStrings;
  reload: RepoSettingReload;
  info?: keyof LocalizedStrings;
}[] = [
  // Which refs `git log` walks, and which branches the branch list offers.
  // Its note is a warning: turning remote branches off prunes them from the
  // branch filter, and turning them back on does not restore them (ADR-0013).
  // The side-view's toggle has always done that; a panel of several switches
  // makes it easier to do by accident.
  {
    field: "showRemoteBranches",
    label: "repoSettingsShowRemoteBranches",
    reload: "branches",
    info: "repoSettingsRemotePruneInfo"
  },
  { field: "showRemoteHeads", label: "repoSettingsShowRemoteHeads", reload: "commits" },
  {
    field: "showUpstreamOfFiltered",
    label: "repoSettingsShowUpstreamOfFiltered",
    reload: "commits",
    info: "repoSettingsUpstreamOfFilteredInfo"
  },
  { field: "showStashes", label: "repoSettingsShowStashes", reload: "commits" },
  { field: "showTagOnlyCommits", label: "repoSettingsShowTagOnlyCommits", reload: "commits" },
  { field: "includeReflogCommits", label: "repoSettingsIncludeReflogCommits", reload: "commits" },
  // "First parent" is git's term, and says nothing about what disappears.
  {
    field: "onlyFollowFirstParent",
    label: "repoSettingsFirstParentOnly",
    reload: "commits",
    info: "repoSettingsFirstParentInfo"
  },
  { field: "showInactiveBranches", label: "repoSettingsShowInactiveBranches", reload: null },
  { field: "showMergedBranches", label: "repoSettingsShowMergedBranches", reload: null }
];

/** The name a repo goes by when it has no custom name: its folder's. */
const repoFolderName = (repo: string) => repo.substring(repo.lastIndexOf("/") + 1);

/** `name <email>`, or whichever of the two is set; "" when neither is. */
const identityLabel = ({ name, email }: GitIdentity) =>
  [name, email === "" ? "" : `<${email}>`].filter((part) => part !== "").join(" ");

/** Who git records in the repo's next commit. */
function identityInForce({ own, inherited, committerFollowsAuthor }: RepoIdentity) {
  const committerValue = (field: keyof GitIdentity) =>
    own.committer[field] ||
    (committerFollowsAuthor[field] && own.author[field]) ||
    inherited.committer[field];
  return {
    author: {
      name: own.author.name || inherited.author.name,
      email: own.author.email || inherited.author.email
    },
    committer: { name: committerValue("name"), email: committerValue("email") }
  };
}

/** Keep the placeholder of a blank committer field at what it would follow: the
 *  author's as typed, or else the global value. */
function showFollowed(author: HTMLInputElement, committer: HTMLInputElement, global: string) {
  const show = () => {
    committer.placeholder = author.value.trim() || global;
  };
  author.addEventListener("input", show);
  show();
}

/** The commit-order select's value for "no override". A select's values are
 *  strings, so null needs a stand-in. */
const REPO_SETTING_ORDER_DEFAULT = "default";

class GitGraphView {
  private gitRepos: GG.GitRepoSet;
  // Whether the Source Control view is in multi-select mode. Only then does the
  // graph offer a repo dropdown — see `repoDropdownRepos`.
  private scmMultiRepoSelection = true;
  private gitBranches: string[] = [];
  /** Who commits in the repo the drawer was last opened on; `identity` is null
   *  until the host answers, and when it could not read it. */
  private repoIdentity: { repo: string; identity: RepoIdentity | null } | null = null;
  private gitBranchHead: string | null = null;
  private remotes: string[] = [];
  private pushDefault: string | null = null;
  private findActive = false;
  private findMatches: FindMatch[] = [];
  private findCurrent = -1;
  /** The {@link findIdentity} the last pass over the matches resolved — every
   *  pass claims it, whether or not that pass moved the viewport, and whether
   *  or not the target had a row to move to. Null while Find points at nothing,
   *  and reset when the widget closes.
   *
   *  {@link cdvBroughtIntoView} is the same idea one misuse over, and is named
   *  for the scroll because it only ever records one it performed. This one
   *  cannot borrow that name: what it stands for is where Find is pointing, not
   *  where the viewport has been. */
  private findSettledOn: string | null = null;
  // When on, navigating find matches also opens each one's details view.
  private findOpenCommitDetails = false;
  /** The commit whose centring Find, or a locate (#310), left to the CDV
   *  opening it caused (#256), until that opening scrolls — or until the
   *  details cannot be loaded, when there is no opening and the row is centred
   *  here instead ({@link failCommitDetails}). Null once anything else becomes
   *  of it. */
  private centreOwedToDetails: string | null = null;
  private branchSearchToken = 0;
  private branchSearchIndex: BranchSearchEntry[] = [];
  private findDirection: -1 | 1 = 1;
  private pendingFindTargetHash: string | null = null;
  private pendingFindNavigation: PendingFindNavigation | null = null;
  private commits: GitCommitNode[] = [];
  private commitHead: string | null = null;
  private commitLookup: { [hash: string]: number } = {};
  private avatars: AvatarImageCollection = {};
  // The branch filter, owned by the extension host (the Branches side-view) and
  // pushed in via `loadBranches`/`setBranchFilter`. The refs to show; an empty
  // list means "show all branches". null until the first load resolves it.
  // Write it only through `setCurrentBranches`, which redraws the toolbar chip.
  private currentBranches: string[] | null = null;
  // Refs the host says to render dimmed: merged into the default branch and not
  // exempt. Kept verbatim, in the `loadBranches` format the host sends
  // (`main`, `remotes/origin/main`), because that is what change detection and
  // state persistence compare. The graph's chips carry the other spelling
  // (`origin/main`), so the lookup set is built where it is read — in
  // {@link renderTable} — rather than stored beside this one. It was stored,
  // and the pair then had to be written together by hand; the write that
  // clears the graph for a repo-less panel updated only this half.
  private dimmedBranches: string[] = [];
  // Refs the cleanup dialog would propose, normalised to the chips' names. Not
  // the same set as `dimmedRefs` — the exemptions differ by the branch filter —
  // and it affects nothing that is drawn: it gates one context-menu item, which
  // is how the graph comes to know about inactive branches without expressing
  // them anywhere (ADR-0017).
  private cleanupCandidateRefs = new Set<string>();
  // Local branch → the path of the other worktree that has it checked out, as
  // the host read it (#508). Its chip wears the worktree icon and names that
  // path in its tooltip. Never this worktree's own head: the host leaves it
  // out, and the head keeps its own `.active` marking.
  private checkedOutElsewhere: Record<string, string> = {};
  private currentRepo!: string;
  // The last branch-deletion request, so a failed non-force delete can offer a
  // one-click force delete.
  private pendingDeleteBranch: {
    repo: string;
    branchName: string;
    deleteOnRemotes: boolean;
  } | null = null;
  // Messages the host delegates here — side-view ref actions, the cleanup
  // dialog, the blame hover's locate — held in seq order until this view shows
  // their repo with its data loaded (#325). lastDelegatedSeq dedupes the host's
  // two delivery paths (direct post + post-reload flush).
  private delegatedQueue: GG.DelegatedMessage[] = [];
  private lastDelegatedSeq = 0;
  /** The blame hover's locate (#310) once it has started — see
   *  {@link startLocate}. `navigation` is the {@link loadToken} it started
   *  under: a navigation since (ADR-0024) abandons it. `logDepth` is undefined
   *  while the host is still measuring where the commit sits, and `paging`
   *  says its own page has been asked for. Null when no locate is under way. */
  private locate: {
    hash: string;
    navigation: number;
    token: number;
    logDepth?: number | null;
    paging: boolean;
    /** The depth being asked is across every branch, not the filtered
     *  history: whether the branch filter is what hides the commit. */
    acrossAllBranches: boolean;
  } | null = null;
  private locateToken = 0;
  /** A locate waiting on the Show All it asked the host for — see
   *  {@link resumeLocateAfterShowAll}. `navigation` is the {@link loadToken} of
   *  the navigation Show All brought, once it has come: `arriving` marks the
   *  empty filter that is that navigation, between its arrival and the token
   *  moving on. */
  private locateAfterShowAll: {
    hash: string;
    repo: string;
    arriving: boolean;
    navigation: number | null;
  } | null = null;
  // The one batch run in flight (at most): rounds, retry offer and summary all
  // live behind its interface — the adapters below only execute its commands.
  private batchRun = new BatchRun<BatchActionTypes>();
  /** Who hears how the delete run in flight ended, in place of the summary
   *  dialog; null when it is the graph's own to say. See
   *  {@link deleteConfirmedBranches}. */
  private deleteRunEnded: ((results: BatchDeleteResult[]) => void) | null = null;

  private graph: Graph;
  private config: Config;
  private moreCommitsAvailable: boolean = false;
  /** Whether the loaded commits came from a `--first-parent` walk, as the load
   *  answer said; see the response type (#205). */
  private onlyFollowFirstParent = false;
  // Scroll offset to restore once the next load re-renders the table, so an
  // action / manual refresh keeps the user's place rather than jumping.
  private pendingScrollRestore: number | null = null;
  private showRemoteBranches: boolean = true;
  private expandedCommit: ExpandedCommit | null = null;
  /** The commit selection (#552, ADR-0037). The Commit Details View is drawn
   *  from it — {@link showSelection} — save for a stash's details, which open
   *  with nothing selected. Its rows wear `commitDetailsOpen`, and no other row
   *  does ({@link paintSelection}). */
  private selection: CommitSelection = emptySelection();
  // The CDV identity already scrolled into view, so a redraw of the same view
  // does not scroll again. Null whenever no CDV is open.
  private cdvBroughtIntoView: string | null = null;
  /** The selection's diff the Commit Details View on screen was drawn from;
   *  null while it shows one commit, or nothing. Not `expandedCommit.comparison`:
   *  that is the answer the view wants, and while a changed selection's answer
   *  is on its way the old panel stays up — its file actions have to keep
   *  acting on what it shows, not on a commit it does not show (#553). */
  private cdvDrawnDiff: SelectionDiff | null = null;
  private maxCommits: number;
  // Whether the *next commit load to land* may take the viewport with it when
  // it puts focus back. Set by the one operation that shrinks the loaded set on
  // purpose, and spent in loadCommits — deliberately not in restoreGraphFocus,
  // which every redraw reaches. `renderTable` has upstreams that owe nothing to
  // a commit load (a remote list arriving, a column toggled) and none of them
  // is held back by one in flight, so hanging it on "the next redraw" loses
  // both ways: that redraw scrolls though the user asked for nothing, and the
  // reset's own redraw finds the permission already spent.
  private pendingFocusScroll = false;
  private hasScrolledToHeadOnLoad = false;
  // Cached `document.body.offsetHeight` for the near-the-bottom threshold; null
  // means "not measured since the last change that could have moved the bottom".
  // See getPageHeight / observePageHeight.
  private pageHeight: number | null = null;
  private columnVisibility = { date: true, author: true, commit: true };
  private currentStashScroll = -1;
  private alwaysAcceptCheckoutCommit = false;

  private tableElem: HTMLElement;
  private footerElem: HTMLElement;
  private scrollShadowElem: HTMLElement;

  /** Which of the {@link FOOTER_CONTROLS} held focus when the footer was last
   *  redrawn, or null when focus was not there to lose. It is state and not a
   *  local because a Load More press takes two redraws to answer — the spinner
   *  goes in when the request leaves, the button comes back when the page
   *  lands — and there is nothing in the footer to hold focus in between. See
   *  {@link rememberFooterFocus}. */
  private footerFocusId: string | null = null;

  // The graph and the Commit Details View's file list are each one roving-
  // tabindex group, so Tab crosses each in a single press and the arrow keys
  // move within them. Two groups, not one: they are separate widgets, and
  // arrowing through files must not walk out into the commits behind them.
  private graphTabStop = new RovingTabStop();
  private cdvFileTabStop = new RovingTabStop((file) => this.rememberCdvFileTabStop(file));
  /** Which file last held the file list's tab stop, in which view, at which
   *  index. The element itself does not outlive a redraw, so this is what
   *  {@link restoreCdvFileTabStop} finds the user's place again from. */
  private cdvFileTabStopMemory: { cdvIdentity: string | null; key: string; index: number } | null =
    null;

  private loadBranchesCallback: ((changes: boolean, isRepo: boolean) => void) | null = null;
  private loadCommitsCallback: ((changes: boolean) => void) | null = null;
  /** A redraw a soft branch load owes and has handed to the commit load that
   *  follows it (#629). Its change — the dimmed branches, the worktree map —
   *  shows only on the chips, which only {@link render} draws; drawn there and
   *  then again for the commits, a load that changed both drew the table twice.
   *  Any {@link render} pays it; the commit load's short-circuit, which draws
   *  nothing of its own, pays it there. */
  private chipRedrawPending = false;
  /** Which navigation the panel is on. Stamped onto every branch/commit request
   *  and echoed back on the response, so an answer that belongs to a navigation
   *  the user has left is recognisable on arrival — see
   *  {@link abandonLoadsInFlight}, which is what puts two of them in the air. */
  private loadToken = 0;

  constructor(
    repos: GG.GitRepoSet,
    lastActiveRepo: string | null,
    config: Config,
    prevState: WebViewState | null
  ) {
    this.gitRepos = repos;
    this.scmMultiRepoSelection = viewState.scmMultiRepoSelection !== false;
    this.config = config;
    this.columnVisibility = viewState.defaultColumnVisibility;
    this.showRemoteBranches = config.showRemoteBranches;
    this.maxCommits = config.initialLoadCommits;
    // Reference-label alignment: CSS hooks for the chosen layout.
    document.body.classList.toggle("branchLabelsAlignedToGraph", config.branchLabelsAlignedToGraph);
    document.body.classList.toggle("tagLabelsRightAligned", config.tagLabelsRightAligned);
    this.graph = new Graph("commitGraph", this.config);
    this.tableElem = document.getElementById("commitTable")!;
    attachBranchDrag(this.tableElem, (drop) => this.moveBranchAction(drop));
    this.footerElem = document.getElementById("footer")!;
    this.scrollShadowElem = <HTMLInputElement>document.getElementById("scrollShadow")!;
    const refreshBtn = document.getElementById("refreshBtn")!;
    refreshBtn.innerHTML = svgIcons.refresh;
    refreshBtn.addEventListener("click", () => {
      this.refresh(true, true); // manual refresh keeps the user's scroll position
    });
    const fetchBtn = document.getElementById("fetchBtn");
    if (fetchBtn) {
      fetchBtn.innerHTML = svgIcons.download;
      fetchBtn.addEventListener("click", () => {
        if (!this.currentRepo) return;
        sendMessage({ command: "fetch", repo: this.currentRepo });
        showActionRunningDialog(l10n.fetching);
      });
    }
    const blinkBtn = document.getElementById("blinkHeadBtn");
    if (blinkBtn) {
      blinkBtn.innerHTML = svgIcons.locate;
      blinkBtn.addEventListener("click", () => {
        this.scrollToHead();
      });
    }
    const findBtn = document.getElementById("findBtn");
    if (findBtn) {
      findBtn.innerHTML = svgIcons.search;
      findBtn.addEventListener("click", () => this.showFind());
    }
    const repoSettingsBtn = document.getElementById("repoSettingsBtn");
    const repoSettingsDrawer = document.getElementById("repoSettingsDrawer");
    if (repoSettingsBtn && repoSettingsDrawer) {
      repoSettingsBtn.innerHTML = svgIcons.settings;
      // The toolbar's popups close on any click that reaches the document, so
      // the clicks that belong to the drawer are kept from reaching it — the
      // repo dropdown's arrangement.
      repoSettingsBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleRepoSettings();
      });
      repoSettingsBtn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.toggleRepoSettings();
        }
      });
      repoSettingsDrawer.addEventListener("click", (e) => {
        e.stopPropagation();
        const target = <HTMLElement>e.target;
        if (target.closest("#repoSettingsRename") !== null) this.showRenameRepo();
        else if (target.closest("#repoSettingsEditAuthor") !== null) this.showRepoAuthor();
      });
      repoSettingsDrawer.addEventListener("change", (e) => this.repoSettingChanged(e.target));
      repoSettingsDrawer.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          this.closeRepoSettings(true);
        } else if (e.key === "Enter" || e.key === " ") {
          const { id } = <HTMLElement>e.target;
          if (id !== "repoSettingsRename" && id !== "repoSettingsEditAuthor") return;
          e.preventDefault();
          // Or the document's own listener would take the very press that
          // opens the dialog for the Enter that confirms it.
          e.stopPropagation();
          if (id === "repoSettingsRename") this.showRenameRepo();
          else this.showRepoAuthor();
        }
      });
    }
    const terminalBtn = document.getElementById("terminalBtn");
    if (terminalBtn) {
      terminalBtn.innerHTML = svgIcons.terminal;
      terminalBtn.addEventListener("click", () => {
        if (this.currentRepo) {
          sendMessage({ command: "openTerminal", repo: this.currentRepo });
        }
      });
    }
    const repoTitle = document.getElementById("repoTitle");
    if (repoTitle) {
      const chevron = document.getElementById("repoTitleChevron");
      if (chevron) chevron.innerHTML = svgIcons.chevronDown;
      repoTitle.addEventListener("click", (e) => {
        // Only swallow the click when it actually opens the dropdown: it would
        // otherwise reach the document listener below and close what it just
        // opened. As a plain label the block is inert, and the click must carry
        // on to the document — that is what dismisses an open context menu.
        if (!this.repoDropdownOnOffer()) return;
        e.stopPropagation();
        this.toggleRepoDropdown();
      });
      repoTitle.addEventListener("keydown", (e) => {
        if (!this.repoDropdownOnOffer()) return;
        const key = (<KeyboardEvent>e).key;
        if (key === "Enter" || key === " " || key === "ArrowDown") {
          e.preventDefault();
          this.toggleRepoDropdown();
        } else if (key === "Escape") {
          this.closeRepoDropdown(true);
        }
      });
    }
    const repoList = document.getElementById("repoDropdownList");
    if (repoList) {
      repoList.addEventListener("click", (e) => e.stopPropagation());
      repoList.addEventListener("keydown", (e) => this.repoDropdownKeydown(<KeyboardEvent>e));
    }
    // The toolbar's two popups — this dropdown and the Repository Settings
    // drawer — close on a click anywhere that did not keep it for itself. A
    // right-click anywhere is about to raise a context menu, and popups must
    // not share the screen.
    const closeToolbarPopups = () => {
      this.closeRepoDropdown();
      this.closeRepoSettings();
    };
    document.addEventListener("click", closeToolbarPopups);
    document.addEventListener("contextmenu", closeToolbarPopups);
    const filterIcon = document.getElementById("branchFilterIcon");
    if (filterIcon) filterIcon.innerHTML = svgIcons.filter;
    const filterClear = document.getElementById("branchFilterClear");
    if (filterClear) {
      filterClear.innerHTML = svgIcons.close;
      // The host owns the filter, so this only asks. The chip disappears when
      // the resulting `setBranchFilter` comes back — no optimistic clear, which
      // would show "all branches" over a graph still rendering the subset.
      filterClear.addEventListener("click", () =>
        sendMessage({ command: "clearBranchFilter", repo: this.currentRepo })
      );
    }
    const findInput = <HTMLInputElement | null>document.getElementById("findInput");
    if (findInput) {
      findInput.addEventListener("keyup", (e) => {
        if (e.key === "Enter") this.findStep(e.shiftKey ? -1 : 1);
        else if (e.key === "Escape") this.hideFind();
        else this.runFind(findInput.value);
      });
    }
    document.getElementById("findPrev")?.addEventListener("click", () => this.findStep(-1));
    document.getElementById("findNext")?.addEventListener("click", () => this.findStep(1));
    document.getElementById("findOpenCdv")?.addEventListener("click", () => {
      // Toggle opening the current match's details view as you navigate.
      this.findOpenCommitDetails = !this.findOpenCommitDetails;
      document
        .getElementById("findOpenCdv")
        ?.classList.toggle("active", this.findOpenCommitDetails);
      if (this.findOpenCommitDetails) this.applyFindHighlights(true);
    });
    document.getElementById("findClose")?.addEventListener("click", () => this.hideFind());
    this.observeWindowSizeChanges();
    this.observeWebviewStyleChanges();
    this.observeWebviewScroll();

    this.renderShowLoading();
    // The extension may have retargeted the view while the webview was dead
    // (e.g. following a Source Control repo switch with the panel hidden):
    // lastActiveRepo then names a different repo than the saved state, and the
    // saved per-repo state must not win over it — loadRepos below only consults
    // lastActiveRepo when no current repo was restored. On ordinary reloads the
    // two match (selectRepo persists both), so restores keep working.
    const repoRetargeted =
      prevState !== null &&
      lastActiveRepo !== null &&
      lastActiveRepo !== prevState.currentRepo &&
      typeof this.gitRepos[lastActiveRepo] !== "undefined";
    if (prevState) {
      this.showRemoteBranches = prevState.showRemoteBranches;
      if (prevState.columnVisibility) this.columnVisibility = prevState.columnVisibility;
      this.alwaysAcceptCheckoutCommit = prevState.alwaysAcceptCheckoutCommit === true;
      if (!repoRetargeted && typeof this.gitRepos[prevState.currentRepo] !== "undefined") {
        this.setCurrentBranches(prevState.currentBranches);
        this.currentRepo = prevState.currentRepo;
        this.maxCommits = prevState.maxCommits;
        this.expandedCommit = deserializeExpandedCommit(prevState.expandedCommit);
        this.selection = restoreSelection(prevState);
        this.avatars = prevState.avatars;
        // Restore remotes before rendering the saved commits: folding a remote
        // branch label into its local head needs the remote names to split
        // "<remote>/<branch>", otherwise the labels render separately.
        this.remotes = prevState.remotes ?? [];
        this.pushDefault = prevState.pushDefault ?? null;
        this.loadBranches(
          prevState.gitBranches,
          prevState.gitBranchHead,
          true,
          true,
          prevState.currentBranches ?? [],
          // Restore the dimmed set too: without it the saved commits render
          // undimmed until the next load resolves, a visible flash.
          prevState.dimmedBranches ?? [],
          [],
          // And the worktree marks, for the same flash.
          prevState.checkedOutElsewhere ?? {}
        );
        this.loadCommits(
          prevState.commits,
          prevState.commitHead,
          prevState.moreCommitsAvailable,
          true,
          prevState.onlyFollowFirstParent ?? false
        );
      }
    }
    this.loadRepos(this.gitRepos, lastActiveRepo);
    this.applyShowRemoteBranchesForRepo();
    this.requestLoadBranchesAndCommits(false);
  }

  /** Switch the graph to another known repository (a sub-repo clicked in the
   *  file tree, #155). No-op if already on it. */
  private switchToRepo(repo: string) {
    if (repo === this.currentRepo) return;
    this.currentRepo = repo;
    this.shrinkLoadedCommitWindow();
    this.clearExpandedCommit();
    this.setCurrentBranches(null);
    this.applyShowRemoteBranchesForRepo();
    this.updateRepoTitle();
    this.saveState();
    sendMessage({ command: "selectRepo", repo });
    this.navigateReload();
  }

  /** The absolute path of the known sub-repository at `filePath` within the
   *  current repo, or null if none — used to load a clicked submodule. */
  private subrepoForPath(filePath: string): string | null {
    if (this.currentRepo === undefined) return null;
    const candidate = this.currentRepo.replace(/\/$/, "") + "/" + filePath;
    return candidate !== this.currentRepo && this.gitRepos[candidate] !== undefined
      ? candidate
      : null;
  }

  /** Resolve the "Show Remote Branches" state for the current repo: a per-repo
   *  override wins over the global setting. The toggle now lives in the Branches
   *  side-view; the graph just consumes the resolved value. */
  private applyShowRemoteBranchesForRepo() {
    const override = this.gitRepos[this.currentRepo]?.showRemoteBranches;
    this.showRemoteBranches =
      typeof override === "boolean" ? override : this.config.showRemoteBranches;
  }

  /** Record the branch filter and redraw the chip that reports it. Every write
   *  to `currentBranches` goes through here: the chip is the only outward sign
   *  that the graph is showing a subset, so any path that changed the filter
   *  without redrawing it would leave the toolbar quietly lying. `null` means
   *  "not resolved yet" (a repo switch) and reads the same as "show all". */
  private setCurrentBranches(branches: string[] | null) {
    this.currentBranches = branches;
    this.renderBranchFilterChip();
  }

  /** Redraw the toolbar's branch-filter chip from the current filter. */
  private renderBranchFilterChip() {
    const chip = document.getElementById("branchFilterChip");
    const text = document.getElementById("branchFilterText");
    if (chip === null || text === null) return;
    const label = branchFilterLabel(this.currentBranches ?? [], l10n.branchFilterTooltip);
    chip.classList.toggle("active", label !== null);
    text.textContent = label?.text ?? "";
    chip.title = label?.tooltip ?? "";
  }

  /** The name the toolbar and repo dropdown show for a repo: its custom name
   *  when one is set, else its folder name. */
  private repoDisplayName(repo: string): string {
    return this.gitRepos[repo]?.customName || repoFolderName(repo);
  }

  /** Apply a change to VSCode's Source Control repo-selection mode: leaving
   *  multi-select takes the dropdown away, so an open list is stale. */
  public setScmMultiRepoSelection(enabled: boolean) {
    if (this.scmMultiRepoSelection === enabled) return;
    this.scmMultiRepoSelection = enabled;
    this.closeRepoDropdown();
    this.updateRepoTitle();
  }

  /** The repos the dropdown offers. Empty unless the Source Control view is in
   *  multi-select mode: in single-select mode that view is itself the repo
   *  switcher, and the graph's title is just a label for what it shows. Which
   *  repos are ticked there is not knowable — only the mode is. */
  private repoDropdownRepos(): string[] {
    return this.scmMultiRepoSelection ? Object.keys(this.gitRepos) : [];
  }

  /** Whether the title block is currently a dropdown trigger rather than a
   *  plain label — one repo to choose from is a label, not a choice. */
  private repoDropdownOnOffer(): boolean {
    return this.repoDropdownRepos().length > 1;
  }

  /** Refresh the toolbar's title block: the repo's display name (custom name,
   *  else its folder name), with the checked-out branch beside it. Where the
   *  dropdown is on offer the block becomes its select-style trigger (#16);
   *  otherwise it stays a plain label naming the repo on screen. */
  private updateRepoTitle() {
    const titleElem = document.getElementById("repoTitle");
    const nameElem = document.getElementById("repoTitleName");
    const branchElem = document.getElementById("repoTitleBranch");
    if (titleElem === null || nameElem === null || branchElem === null) return;
    const multipleRepos = this.repoDropdownOnOffer();
    titleElem.classList.toggle("multipleRepos", multipleRepos);
    titleElem.title = multipleRepos ? l10n.switchRepo : "";
    if (multipleRepos) {
      titleElem.setAttribute("role", "button");
      titleElem.setAttribute("aria-haspopup", "listbox");
      // Keyboard-reachable whenever it acts as a control, so the dropdown can
      // be opened without a mouse and closing can hand focus back to it.
      titleElem.tabIndex = 0;
      if (titleElem.getAttribute("aria-expanded") === null) {
        titleElem.setAttribute("aria-expanded", "false");
      }
    } else {
      titleElem.removeAttribute("role");
      titleElem.removeAttribute("aria-haspopup");
      titleElem.removeAttribute("aria-expanded");
      titleElem.removeAttribute("tabindex");
      // A repo may have vanished while the list was open (loadRepos).
      this.closeRepoDropdown();
    }
    // Falsy, not `undefined`: "none selected" arrives as the empty string when
    // the host had no live repo to offer ({@link loadRepos}), and as
    // `undefined` only in the moment before the first handshake. Tested for
    // `undefined` alone, the empty string walked past and left the *previous*
    // repo's branch name standing next to an empty repo name.
    const repo: string | undefined = this.currentRepo;
    if (!repo) {
      nameElem.textContent = "";
      branchElem.textContent = "";
      // Closes it: there is no repo left for it to be about.
      this.refreshRepoSettings();
      return;
    }
    const branch = this.gitBranchHead ?? "";
    nameElem.textContent = this.repoDisplayName(repo);
    // As a trigger the block owns the tooltip: a nested one here would win over
    // it across most of the control, hiding what the click does. The full path
    // is still a tooltip on each item of the open list.
    if (multipleRepos) nameElem.removeAttribute("title");
    else nameElem.title = repo;
    branchElem.textContent = branch;
    branchElem.title = branch;
    // An open Repository Settings drawer is about the repo this title names and
    // draws that repo's state, so it follows every change that reaches here: a
    // repo switch, a `loadRepos` push (the side-view's toggles land that way),
    // a rename.
    this.refreshRepoSettings();
  }

  /* The repo dropdown (#16): a select-style listbox of the workspace's repos,
   * from which the user switches the graph. Offered only when the Source
   * Control view is in multi-select mode and there is more than one repo —
   * otherwise the title is a plain label and clicks no-op. */

  private toggleRepoDropdown() {
    const list = document.getElementById("repoDropdownList");
    if (list === null) return;
    if (list.classList.contains("active")) {
      this.closeRepoDropdown(true);
    } else {
      this.openRepoDropdown();
    }
  }

  private openRepoDropdown() {
    const repoPaths = this.repoDropdownRepos();
    if (repoPaths.length < 2) return;
    const list = document.getElementById("repoDropdownList");
    const trigger = document.getElementById("repoTitle");
    if (list === null || trigger === null) return;
    // The click that opens this never reaches the document listener that would
    // dismiss a context menu, so retire one here rather than stacking popups.
    hideContextMenu();
    this.closeRepoSettings();
    list.innerHTML = "";
    for (const repo of repoPaths) {
      const current = repo === this.currentRepo;
      const item = document.createElement("li");
      item.className = "repoDropdownItem" + (current ? " current" : "");
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(current));
      item.tabIndex = -1;
      // The item shows only the display name; the full path rides along as a
      // tooltip so same-named folders stay tellable apart.
      item.title = repo;
      item.textContent = this.repoDisplayName(repo);
      item.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.closeRepoDropdown(true);
        this.setRepo(repo);
      });
      list.appendChild(item);
    }
    list.classList.add("active");
    trigger.setAttribute("aria-expanded", "true");
    // Nothing is focused within the list yet: matching native selects, the
    // first arrow key is what moves onto an item.
    list.focus({ preventScroll: true });
  }

  private closeRepoDropdown(returnFocus: boolean = false) {
    const list = document.getElementById("repoDropdownList");
    const trigger = document.getElementById("repoTitle");
    if (list === null || !list.classList.contains("active")) return;
    const hadFocus = list.contains(document.activeElement) || document.activeElement === trigger;
    list.classList.remove("active");
    list.innerHTML = "";
    if (trigger !== null) {
      trigger.setAttribute("aria-expanded", "false");
      // The trigger keeps its tabindex (updateRepoTitle owns it), so focusing
      // it here sticks — dropping the attribute after focus() would blur it.
      if (returnFocus && hadFocus) trigger.focus({ preventScroll: true });
    }
  }

  private repoDropdownKeydown(e: KeyboardEvent) {
    const list = document.getElementById("repoDropdownList");
    if (list === null || !list.classList.contains("active")) return;
    const items = Array.from(list.querySelectorAll<HTMLElement>(".repoDropdownItem"));
    if (items.length === 0) return;
    const focused = items.indexOf(<HTMLElement>document.activeElement);
    let next: number | null = null;
    // No wrap-around: like a native select, the ends are hard stops.
    if (e.key === "ArrowDown") next = focused < 0 ? 0 : Math.min(focused + 1, items.length - 1);
    else if (e.key === "ArrowUp") next = focused < 0 ? items.length - 1 : Math.max(focused - 1, 0);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "Escape" || e.key === "Tab") {
      // Tab dismisses rather than walking out of the popup — the same rule the
      // context menu follows.
      this.closeRepoDropdown(true);
    } else if ((e.key === "Enter" || e.key === " ") && focused > -1) {
      items[focused].click();
    } else {
      return;
    }
    if (next !== null) {
      const target = items[next];
      target.focus({ preventScroll: true });
      // The list scrolls once it outgrows its max-height, so walk the viewport
      // along with the focus — otherwise arrowing past the fold moves focus to
      // an item nobody can see. (jsdom has no scrollIntoView.)
      if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /** Apply a "Show Remote Branches" change driven by the Branches side-view's
   *  toggle, keeping the local per-repo copy in sync and reloading the graph. */
  public setShowRemoteBranches(value: boolean) {
    if (this.showRemoteBranches === value) return;
    this.showRemoteBranches = value;
    if (typeof this.gitRepos[this.currentRepo] !== "undefined") {
      this.gitRepos[this.currentRepo].showRemoteBranches = value;
    }
    this.shrinkLoadedCommitWindow();
    this.saveState();
    this.navigateReload();
  }

  /* Repository Settings (#183) */

  /** The drawer that slides out of the toolbar's gear: a shortcut to the
   *  current repo's own overrides, gathered off the settings page into one
   *  place.
   *
   *  A shortcut and not a second copy. The repo state stays the one holder: the
   *  drawer is drawn from what is in force now — the override where there is
   *  one, the global setting where there is not — and every other way in (the
   *  side-view's toggles, the column-header menu, the rename command) stays. */
  private repoSettingsDrawer(): HTMLElement | null {
    return document.getElementById("repoSettingsDrawer");
  }

  private repoSettingsOpen(): boolean {
    return this.repoSettingsDrawer()?.classList.contains("active") === true;
  }

  private toggleRepoSettings() {
    if (this.repoSettingsOpen()) this.closeRepoSettings(true);
    else this.openRepoSettings();
  }

  private openRepoSettings() {
    const drawer = this.repoSettingsDrawer();
    if (drawer === null || !this.currentRepo) return;
    // The click that opens this never reaches the document listeners that
    // would dismiss the other popups, so they are retired here rather than
    // left sharing the screen with it.
    hideContextMenu();
    this.closeRepoDropdown();
    this.requestRepoIdentity();
    this.renderRepoSettings();
    drawer.classList.add("active");
    document.getElementById("repoSettingsBtn")?.setAttribute("aria-expanded", "true");
    drawer.querySelector<HTMLElement>("#repoSettingsRename")?.focus({ preventScroll: true });
  }

  private closeRepoSettings(returnFocus: boolean = false) {
    const drawer = this.repoSettingsDrawer();
    if (drawer === null || !drawer.classList.contains("active")) return;
    const hadFocus = drawer.contains(document.activeElement);
    drawer.classList.remove("active");
    const trigger = document.getElementById("repoSettingsBtn");
    trigger?.setAttribute("aria-expanded", "false");
    if (returnFocus && hadFocus) trigger?.focus({ preventScroll: true });
  }

  /** Redraw an open drawer from the state now in force. Called wherever that
   *  state can move under it: a repo switch, a `loadRepos` push (the side-view
   *  toggled something, the shareable config changed), the drawer's own
   *  writes. The controls are rebuilt wholesale, so focus is put back on the
   *  one it was on. */
  private refreshRepoSettings() {
    if (!this.repoSettingsOpen()) return;
    if (!this.currentRepo) {
      this.closeRepoSettings();
      return;
    }
    // Switched to another repo under the open drawer.
    if (this.repoIdentity?.repo !== this.currentRepo) this.requestRepoIdentity();
    const drawer = this.repoSettingsDrawer()!;
    const active = document.activeElement;
    const focusKey =
      active instanceof HTMLElement && drawer.contains(active) ? active.dataset.field : undefined;
    this.renderRepoSettings();
    if (focusKey !== undefined) {
      drawer
        .querySelector<HTMLElement>('[data-field="' + focusKey + '"]')
        ?.focus({ preventScroll: true });
    }
  }

  /** Ask who commits in the current repo. Asked each time the drawer opens:
   *  it is git's config, which anything may have changed since. What was last
   *  read of the same repo stays on show until the answer lands. */
  private requestRepoIdentity() {
    const repo = this.currentRepo!;
    if (this.repoIdentity?.repo !== repo) this.repoIdentity = { repo, identity: null };
    sendMessage({ command: "repoIdentity", repo });
  }

  public loadRepoIdentity(repo: string, identity: RepoIdentity | null) {
    if (repo !== this.currentRepo) return;
    this.repoIdentity = { repo, identity };
    this.refreshRepoSettings();
  }

  /** The drawer's Author row. Its pencil waits for the identity: the dialog is
   *  filled from it. */
  private repoAuthorRow(): string {
    const identity = this.repoIdentity?.identity ?? null;
    let value = "";
    let title = "";
    if (identity !== null) {
      const { author, committer } = identityInForce(identity);
      value = identityLabel(author) || l10n.repoSettingsAuthorUnset;
      title = value;
      if (identityLabel(committer) !== identityLabel(author)) {
        title += "\n" + l10n.repoSettingsCommitter + ": " + identityLabel(committer);
      }
    }
    return (
      '<div class="repoSettingsRow"><span class="repoSettingsLabel">' +
      escapeHtml(l10n.repoSettingsAuthor) +
      '</span><span class="repoSettingsName" id="repoSettingsAuthor" title="' +
      escapeHtml(title) +
      '">' +
      escapeHtml(value) +
      "</span>" +
      (identity === null
        ? ""
        : '<span id="repoSettingsEditAuthor" role="button" tabindex="0"' +
          ' data-field="author" title="' +
          escapeHtml(l10n.repoSettingsEditAuthor) +
          '" aria-label="' +
          escapeHtml(l10n.repoSettingsEditAuthor) +
          '">' +
          svgIcons.pencil +
          "</span>") +
      "</div>"
    );
  }

  private renderRepoSettings() {
    const drawer = this.repoSettingsDrawer();
    const repo = this.currentRepo;
    if (drawer === null || !repo) return;
    const state = this.gitRepos[repo];
    if (state === undefined) return;
    // What a repo that has not overridden a toggle gets.
    const defaults: Record<(typeof REPO_SETTING_TOGGLES)[number]["field"], boolean> = {
      ...viewState.repoSettingDefaults,
      showRemoteBranches: this.config.showRemoteBranches
    };
    const order = state.commitOrdering ?? REPO_SETTING_ORDER_DEFAULT;
    const orderOption = (value: string, label: string) =>
      '<option value="' +
      value +
      '"' +
      (value === order ? " selected" : "") +
      ">" +
      escapeHtml(label) +
      "</option>";
    let html =
      '<div class="repoSettingsHeader">' +
      escapeHtml(l10n.repoSettings) +
      "</div>" +
      '<div class="repoSettingsRow">' +
      '<span class="repoSettingsLabel">' +
      escapeHtml(l10n.repoSettingsName) +
      "</span>" +
      '<span class="repoSettingsName" title="' +
      escapeHtml(repo) +
      '">' +
      escapeHtml(this.repoDisplayName(repo)) +
      "</span>" +
      '<span id="repoSettingsRename" role="button" tabindex="0"' +
      ' data-field="customName" title="' +
      escapeHtml(l10n.repoSettingsRename) +
      '" aria-label="' +
      escapeHtml(l10n.repoSettingsRename) +
      '">' +
      svgIcons.pencil +
      "</span></div>" +
      this.repoAuthorRow() +
      '<label class="repoSettingsRow"><span class="repoSettingsLabel">' +
      escapeHtml(l10n.repoSettingsCommitOrder) +
      '</span><select data-field="commitOrdering">' +
      orderOption(REPO_SETTING_ORDER_DEFAULT, l10n.repoSettingsOrderDefault) +
      orderOption("date", l10n.repoSettingsOrderDate) +
      orderOption("author-date", l10n.repoSettingsOrderAuthorDate) +
      orderOption("topo", l10n.repoSettingsOrderTopo) +
      "</select></label>";
    for (const t of REPO_SETTING_TOGGLES) {
      // The side-view's two toggles steer a view the graph does not draw, so
      // they sit apart from the ones that decide what the graph loads.
      if (t.field === "showInactiveBranches") html += '<div class="repoSettingsSeparator"></div>';
      const checked = state[t.field] ?? defaults[t.field];
      html +=
        '<label class="repoSettingsRow repoSettingsCheck"><input type="checkbox" data-field="' +
        t.field +
        '"' +
        (checked ? " checked" : "") +
        "/><span>" +
        escapeHtml(l10n[t.label]) +
        "</span>" +
        (t.info !== undefined
          ? '<span class="repoSettingsInfo" title="' + escapeHtml(l10n[t.info]) + '">&#9432;</span>'
          : "") +
        "</label>";
    }
    drawer.innerHTML = html;
  }

  /** A control in the drawer changed: write it, and reload if it steers the
   *  load. Every change applies as it is made — there is no Apply to gather
   *  them behind. */
  private repoSettingChanged(target: EventTarget | null) {
    const repo = this.currentRepo;
    if (!repo) return;
    if (target instanceof HTMLSelectElement && target.dataset.field === "commitOrdering") {
      const order =
        target.value === REPO_SETTING_ORDER_DEFAULT ? null : <CommitOrdering>target.value;
      this.applyRepoSettings(repo, { commitOrdering: order }, "commits");
      return;
    }
    if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") return;
    const toggle = REPO_SETTING_TOGGLES.find((t) => t.field === target.dataset.field);
    if (toggle === undefined) return;
    this.applyRepoSettings(repo, { [toggle.field]: target.checked }, toggle.reload);
  }

  /** Rename the repo from the drawer's pencil. The drawer steps aside first:
   *  it sits above the graph and a docked Commit Details View, and so above the
   *  dialog too. */
  private showRenameRepo() {
    const repo = this.currentRepo;
    if (!repo || this.gitRepos[repo] === undefined) return;
    const shown = this.gitRepos[repo].customName ?? null;
    this.closeRepoSettings();
    showFormDialog(
      escapeHtml(l10n.repoSettingsRenamePrompt),
      [
        {
          type: "text",
          name: l10n.repoSettingsName,
          default: shown ?? "",
          placeholder: repoFolderName(repo)
        }
      ],
      l10n.repoSettingsRename,
      (values) => {
        const name = values[0].trim();
        const next = name === "" ? null : name;
        // Bound at consent ({@link confirmForRepo}): the name is for the repo
        // the dialog was opened on, whichever one is current by now.
        if (next !== shown) this.applyRepoSettings(repo, { customName: next }, null);
      },
      document.getElementById("repoSettingsBtn")
    );
    // The pencil was pressed to type: the form only focuses a ref-name field
    // of its own accord, and this one is plain text.
    const input = document.querySelector<HTMLInputElement>('#dialog input[type="text"]');
    input?.focus();
    input?.select();
  }

  /** Override who commits in the repo, from the drawer's Author pencil. A
   *  field shows only what the repo itself overrides; left blank it follows
   *  the global config, whose value is its placeholder. The committer is
   *  folded away, as it follows the author unless told otherwise — and open
   *  when it already has been told, so that no override is out of sight. */
  private showRepoAuthor() {
    const identity = this.repoIdentity?.identity ?? null;
    if (!this.currentRepo || identity === null) return;
    const { own, inherited, committerFollowsAuthor } = identity;
    this.closeRepoSettings();
    const inputsOf = (who: "author" | "committer"): DialogInput[] => [
      {
        type: "text",
        name: l10n.repoSettingsName,
        default: own[who].name,
        placeholder: inherited[who].name
      },
      {
        type: "text",
        name: l10n.repoSettingsEmail,
        default: own[who].email,
        placeholder: inherited[who].email
      }
    ];
    const save = this.forRepo((repo, author: string[], committer: string[]) =>
      sendMessage({
        command: "setRepoIdentity",
        repo,
        identity: {
          author: { name: author[0], email: author[1] },
          committer: { name: committer[0], email: committer[1] }
        }
      })
    );
    showFormDialog(
      escapeHtml(l10n.repoSettingsAuthorPrompt),
      inputsOf("author"),
      l10n.repoSettingsAuthorSave,
      save,
      document.getElementById("repoSettingsBtn"),
      undefined,
      { summary: l10n.repoSettingsCommitter, inputs: inputsOf("committer") }
    );

    // A blank committer field shows who it follows as the author is typed.
    const [authorName, authorEmail, committerName, committerEmail] = [0, 1, 2, 3].map(
      (i) => <HTMLInputElement>dialogInputElem(i)
    );
    if (committerFollowsAuthor.name)
      showFollowed(authorName, committerName, inherited.committer.name);
    if (committerFollowsAuthor.email) {
      showFollowed(authorEmail, committerEmail, inherited.committer.email);
    }

    dialog.querySelector<HTMLDetailsElement>("details.dialogAdvanced")!.open =
      identityLabel(own.committer) !== "";
    if (identityLabel(own.author) === "" && identityLabel(own.committer) === "") return;
    const useGlobal = document.createElement("button");
    useGlobal.type = "button";
    useGlobal.id = "repoAuthorUseGlobal";
    useGlobal.className = "roundedBtn";
    useGlobal.textContent = l10n.repoSettingsAuthorUseGlobal;
    useGlobal.title = identityLabel(inherited.author) || l10n.repoSettingsAuthorUnset;
    useGlobal.addEventListener("click", () => {
      hideDialog();
      save(["", ""], ["", ""]);
    });
    dialog.querySelector(".dialogButtons")!.prepend(useGlobal);
  }

  /** Write a Repository Settings change to `repo`'s state, and reload the
   *  graph if it steers the load.
   *
   *  A change that reloads is a navigation, and it abandons the load in flight
   *  rather than being refused by it — as the side-view's toggle already does
   *  (ADR-0024). The drawer's control has moved by the time anything here
   *  runs, which is the ADR's test for which way to go: state that has moved
   *  before the load goes out can only be followed by abandoning. Refusing
   *  would also cost more here than in the column-header menu: a drawer of
   *  switches invites flipping two in a row, and the second would always land
   *  on the first one's load. */
  private applyRepoSettings(
    repo: string,
    changes: Partial<GG.GitRepoState>,
    reload: RepoSettingReload
  ) {
    // Re-read: the repo can have left the set while a dialog was open.
    const repoState = this.gitRepos[repo];
    if (repoState === undefined) return;
    Object.assign(repoState, changes);
    // Ahead of the reload: the host resolves the load scope from this state,
    // not from the request, and handles the two in the order they are sent.
    sendMessage({ command: "saveRepoState", repo, state: repoState });
    // Redraws an open drawer too, which a change of any field needs.
    this.updateRepoTitle();
    // A repo the graph is not showing has nothing on screen to reload: it
    // loads under its new state the next time it is switched to.
    if (repo !== this.currentRepo || reload === null) return;
    if (reload === "branches") {
      // The side-view's toggle already does all of this, memo included.
      this.setShowRemoteBranches(repoState.showRemoteBranches ?? this.config.showRemoteBranches);
      return;
    }
    // Only the commits: none of these fields moves the branch list. Shaped like
    // {@link reloadForBranchChange}, which is the same navigation one field
    // over — less its closing of the Commit Details View, which nobody asked for.
    this.shrinkLoadedCommitWindow();
    this.abandonLoadsInFlight();
    this.saveState();
    this.beginBusyLoad();
    this.requestLoadCommits(true, () => this.endBusyLoad());
  }

  /** The Repository Setting defaults changed in VSCode's settings (#211).
   *
   *  The graph reloads only if a moved default steers the load of the repo it
   *  shows — one that repo has no override for. A repo that overrides it loads
   *  as it did, and the side-view's two defaults steer nothing here. Any other
   *  repo picks the new defaults up the next time it is switched to, since the
   *  host resolves the scope afresh on every load.
   *
   *  It arrives from outside the panel, as a fact rather than as a call, so it
   *  is a navigation that leaves the loaded commit window where the user put
   *  it, as the repo state {@link loadRepos} recognises does (ADR-0024). */
  public setRepoSettingDefaults(
    defaults: GG.RepoSettingDefaults,
    showRemoteBranches: boolean,
    changed: GG.RepoSettingField[]
  ) {
    viewState.repoSettingDefaults = defaults;
    this.config.showRemoteBranches = showRemoteBranches;
    this.applyShowRemoteBranchesForRepo();
    this.saveState();
    this.refreshRepoSettings();
    const state = this.gitRepos[this.currentRepo];
    if (state === undefined) return;
    const steersLoad = (field: GG.RepoSettingField) =>
      field === "commitOrdering" ||
      (REPO_SETTING_TOGGLES.find((t) => t.field === field)?.reload ?? null) !== null;
    if (changed.some((field) => steersLoad(field) && (state[field] ?? null) === null)) {
      this.navigateReload();
    }
  }

  /** Send a branch-deletion request, remembering its parameters so a failed
   *  non-force delete can offer a one-click force delete. */
  private sendDeleteBranch(
    repo: string,
    branchName: string,
    forceDelete: boolean,
    deleteOnRemotes: boolean
  ) {
    this.pendingDeleteBranch = { repo, branchName, deleteOnRemotes };
    sendMessage({
      command: "deleteBranch",
      repo,
      branchName,
      forceDelete,
      deleteOnRemotes
    });
  }

  /** Handle a deleteBranch response: if it failed only because the branch isn't
   *  fully merged, offer a force delete; otherwise refresh or show the error.
   *  `notFullyMerged` is classified by the host — `status` carries only git's
   *  primary error line, which does not say a force delete would work. */
  public handleDeleteBranchResponse(
    status: string | null,
    notFullyMerged: boolean,
    checkedOutElsewhere: BranchCheckedOutElsewhere | null
  ) {
    const pending = this.pendingDeleteBranch;
    if (notFullyMerged && pending !== null) {
      // Bound at consent like every other confirmation ({@link confirmForRepo}),
      // only earlier: the repository this question is about is the one the
      // refused delete went to, and currentRepo has had the host's whole
      // round-trip to move since. So the pending record carries it — which is
      // also what lets the offer wait behind a dialog of the user's (#243).
      // Owed, the offer goes the way of every debt if the panel moves to
      // another repository meanwhile: it is dropped (see `owedDialogs`).
      raiseAnswerDialog(() =>
        showConfirmationDialog(
          fillTemplate(
            l10n.dialogForceDeleteBranchConfirm,
            "<b><i>" + escapeHtml(pending.branchName) + "</i></b>"
          ),
          () =>
            this.sendDeleteBranch(pending.repo, pending.branchName, true, pending.deleteOnRemotes),
          null
        )
      );
    } else {
      refreshGraphOrDisplayHeldError(status, l10n.unableToDeleteBranch, checkedOutElsewhere);
    }
  }

  /** The repository the panel shows, for what is owed against it (#243). */
  public shownRepo(): string {
    return this.currentRepo;
  }
  /** Switch the visible repo: driven by the toolbar's repo dropdown or by an
   *  extension-side message (e.g. user clicked a repo in the sidebar). */
  public setRepo(repo: string) {
    if (this.currentRepo === repo) return;
    if (typeof this.gitRepos[repo] === "undefined") return;
    this.currentRepo = repo;
    this.shrinkLoadedCommitWindow();
    this.clearExpandedCommit();
    this.setCurrentBranches(null);
    this.applyShowRemoteBranchesForRepo();
    this.updateRepoTitle();
    this.saveState();
    sendMessage({ command: "selectRepo", repo: this.currentRepo });
    this.navigateReload();
  }

  /* Loading Data */
  public loadRepos(repos: GG.GitRepoSet, lastActiveRepo: string | null) {
    // Captured before the incoming set replaces it. The comparison at the end
    // asks whether the state this panel has been loading under has moved, and
    // `this.gitRepos` stops being that state on the very next line.
    const previousState = this.gitRepos[this.currentRepo];
    this.gitRepos = repos;
    this.saveState();

    let changedRepo = false;
    if (typeof repos[this.currentRepo] === "undefined") {
      // `lastActiveRepo` is the host's seed, already resolved against the file
      // system — the webview no longer picks one itself. It used to fall back
      // to `repoPaths[0]`, and `repos` is persisted state that can still name
      // directories that are gone; the webview cannot tell, and the host can.
      // The old fallback selected a deleted repo whenever it sorted first, and
      // `<root>/.claude/worktrees/…` sorts ahead of every alphanumeric sibling
      // once the workspace root is not itself a repo. Selecting it threw in the
      // host, unhandled, with the spinner never cleared.
      //
      // Empty string when the host has no live repo to offer — and *only*
      // then, which is why `pickBootRepo` requires the seed to be a member of
      // this very set. Without that, a seed that had merely stayed on disk
      // after leaving the set landed the panel here with live repos sitting in
      // `repos`: blank title, no graph, and no way back short of closing the
      // tab. The empty string says "none selected" and nothing else — the
      // guards that must read it that way are in {@link updateRepoTitle} and
      // {@link requestLoadBranchesAndCommits}, both of which take a falsy repo
      // as an answer rather than as a path.
      this.currentRepo =
        lastActiveRepo !== null && typeof repos[lastActiveRepo] !== "undefined"
          ? lastActiveRepo
          : "";
      this.saveState();
      changedRepo = true;
    }

    if (changedRepo) {
      this.applyShowRemoteBranchesForRepo();
      // The repo moved without anyone navigating to it — it vanished from the
      // set — so this reload cannot be dropped either. It is the one navigation
      // that does not also reset the panel around the switch (no shrunken
      // window, no cleared filter, no closed details): the three that do are
      // acting on a repo the user chose, and can say what the new repo starts
      // from; this one is landing somewhere by elimination.
      this.navigateReload();
      // Landing nowhere, in fact — the host had no live repository to offer.
      // {@link navigateReload} still runs: the loads out belong to the repo
      // that vanished and have to be abandoned. What it does not do is send
      // anything, so nothing is coming to replace the graph on screen. See
      // {@link renderNoRepo} for why that has to be said rather than left.
      if (!this.currentRepo) this.renderNoRepo();
    } else if (this.commitScopeChanged(previousState, repos[this.currentRepo])) {
      // Same repository, different question — the fifth navigation, and the
      // only one that arrives as a fact rather than as a call. Hiding a remote
      // becomes `--exclude=<remote>/*` on the `git log`, so the commits on
      // screen stop being the ones that belong there; but the command that
      // does it (`toggleRemoteVisibility`) only writes the repo state and asks
      // for a plain refresh, and a plain refresh is droppable. Recognising the
      // change in the state that arrives is what makes it a navigation without
      // the host having to say so — and it is why this is a comparison rather
      // than a fifth kind of message: the next field that steers the query is
      // covered the day it is named in {@link commitScopeChanged}, by whoever
      // adds it.
      //
      // The loaded commit window is left where the user put it — by *this
      // route*, whichever field moved, and not by the navigation's identity
      // (ADR-0024). The commit ordering shrinks it when the panel's own menu
      // changes it and does not when it arrives here already decided, and that
      // is deliberate rather than an oversight: the reason is the route, not
      // the field. This path fires for changes made outside this panel (the
      // shareable config file, a second graph panel), where collapsing a
      // widened graph would be a loss the user cannot account for and can only
      // undo one Load More at a time — and "navigate, do not shrink" is the
      // only safe default for a generalisation, because the alternative hands
      // every field added to {@link commitScopeChanged} a destructive side
      // effect nobody chose for it. Hiding a remote is not a new repository or
      // a longer read either, so it has no cost argument to answer.
      this.navigateReload();
    }
    // Unconditional: a repo's customName may have changed without a repo switch.
    this.updateRepoTitle();
  }

  /** Whether a repo's state moved in a way that changes *which* commits a
   *  `loadCommits` request brings back. Compared field by field and normalised
   *  the way {@link requestLoadCommits} reads them, so a difference here is
   *  exactly a difference in the request that would go out; the graph never
   *  reloads over a field the host would have ignored anyway.
   *
   *  `before` is undefined when the panel held no state for this repo yet — a
   *  boot, or a repo that has just appeared. There is nothing to have moved
   *  away from then, and whatever arrived is what the opening load is already
   *  asking with, so it is not a change.
   *
   *  Only the fields the request carries. `showRemoteBranches` steers the same
   *  query, but the host resolves it from the repo's own state and it never
   *  rides on the request (ADR-0013); catching it here would also mean
   *  re-syncing the copy the side-view's toggle draws itself from, which is a
   *  different fix from this one. */
  private commitScopeChanged(
    before: GG.GitRepoState | undefined,
    after: GG.GitRepoState | undefined
  ): boolean {
    if (before === undefined || after === undefined) return false;
    // A missing `commitOrdering` and an explicit null both mean "use the global
    // setting", which is the `?? undefined` the request sends.
    if ((before.commitOrdering ?? null) !== (after.commitOrdering ?? null)) return true;
    // Sorted, because these names become `--exclude` arguments and `git log`
    // does not care what order they arrive in. The one writer that can reorder
    // them without adding or removing any is the shareable config file, which
    // a user edits by hand; reloading the graph over a reordered line would be
    // work nobody asked for.
    const hiddenBefore = (before.hiddenRemotes ?? []).toSorted();
    const hiddenAfter = (after.hiddenRemotes ?? []).toSorted();
    return !arraysEqual(hiddenBefore, hiddenAfter, (a, b) => a === b);
  }

  /** Reload commits after the branch selection changed: reset paging, close any
   *  open details, show the loading state, and request the new commit set.
   *
   *  A filter change is a navigation, so the request must go out — none of the
   *  state reset below survives a dropped one: the loaded commit window would
   *  sit silently back at the opening count, the search index would be gone and
   *  the busy indicator would spin, for a graph that never reloaded (ADR-0019).
   *  It used to refuse the whole thing when a load was already out, which left
   *  the graph showing commits from a filter the user had replaced (#84).
   *
   *  The branch half is abandoned along with the commit half, and it is the
   *  half worth naming: its answer carries the filter the host resolved
   *  *before* this change, and applying it would push the old selection back
   *  over the new one. The branch list itself has not moved — a filter decides
   *  which branches are drawn, not which exist — so nothing is lost by letting
   *  that read go. */
  private reloadForBranchChange() {
    // No repository, no reload. This one does not go through
    // {@link requestLoadBranchesAndCommits}, so it needs the guard of its own —
    // without it the filter push arrived, the reset below ran, and a
    // `loadCommits` went out naming a repository that is the empty string.
    if (!this.currentRepo) return;
    this.abandonLoadsInFlight();
    this.shrinkLoadedCommitWindow();
    this.clearExpandedCommit();
    this.saveState();
    // Keep the current graph on screen and show the busy indicator while the new
    // commits load, rather than blanking to a loading screen (which flickers on
    // every branch toggle/switch). render() replaces the table atomically.
    this.beginBusyLoad();
    this.requestLoadCommits(true, () => this.endBusyLoad());
  }

  public loadBranches(
    branchOptions: string[],
    branchHead: string | null,
    hard: boolean,
    isRepo: boolean,
    filter: string[],
    dimmedBranches: string[] = [],
    cleanupCandidates: string[] = [],
    checkedOutElsewhere: Record<string, string> = {}
  ) {
    // The callback runs whichever way this leaves, as {@link loadCommits}'s
    // does: a throw that skipped it would leave the busy claim up and
    // {@link branchLoadInFlight} true, and every later refresh would be dropped
    // onto a load that is never coming. A throw still escapes to the message
    // listener, which reports it (ADR-0016).
    //
    // Unlike there, a throw reports no changes even after the state has moved
    // — the same "a load that never ran brought none with it" a dropped request
    // gets. The only reader is the close-out's dismissal, and a hard reload is
    // dismissed on `hard` alone; what it costs is a soft reload that throws
    // after the branch state is written and finds no commit change either —
    // that one skips the dismissal it was owed, and the progress dialog stays
    // up until the next reload that changes something.
    let changes = false;
    try {
      if (!isRepo) return;
      // Not part of the change comparison below, and not saved with the view
      // state: it decides nothing that is drawn, only whether a context-menu
      // item is offered, so a stale set has nothing to flash and self-corrects
      // on the next load.
      this.cleanupCandidateRefs = new Set(cleanupCandidates.map(displayRef));
      const worktreesUnchanged = recordsEqual(this.checkedOutElsewhere, checkedOutElsewhere);
      // What only the chips show: which branches are dimmed, and which another
      // worktree holds.
      const chipsUnchanged =
        arraysEqual(this.dimmedBranches, dimmedBranches, (a, b) => a === b) && worktreesUnchanged;
      const branchesUnchanged =
        arraysEqual(this.gitBranches, branchOptions, (a, b) => a === b) &&
        this.gitBranchHead === branchHead;
      const filterUnchanged = arraysEqual(this.currentBranches ?? [], filter, (a, b) => a === b);
      if (!hard && branchesUnchanged && filterUnchanged && chipsUnchanged) return;

      this.gitBranches = branchOptions;
      this.gitBranchHead = branchHead;
      this.dimmedBranches = dimmedBranches;
      this.checkedOutElsewhere = checkedOutElsewhere;
      this.updateRepoTitle();
      // The branch filter is owned by the extension host (the Branches
      // side-view); apply whatever it resolved for this repo. An empty list
      // means "show all".
      this.setCurrentBranches(filter);
      this.saveState();
      changes = true;
      // A worktree added or removed elsewhere changes nothing but the map, and
      // a branch merged or deleted elsewhere may change nothing but the dimmed
      // set; the soft reload git's watcher starts for either gets the same
      // commits back, which {@link loadCommits} short-circuits without a
      // redraw, so the chips are owed one, as {@link loadRemotes} pays its own
      // (#508, #629). When a commit load follows — the callback is what sends
      // it — the debt goes with it: it redraws anyway when its commits changed,
      // and pays the debt from its short-circuit when they did not, so a load
      // that changed both draws once. An answer no request is waiting on has
      // no commit load behind it, and redraws here. A hard load needs none —
      // its commits always redraw.
      if (!hard && !chipsUnchanged && this.commits.length > 0) {
        if (this.loadBranchesCallback !== null) this.chipRedrawPending = true;
        else this.render();
      }
    } finally {
      // If the body threw and the callback throws too, the callback's
      // exception replaces the original one, and ADR-0016 reports only that
      // second failure.
      this.triggerLoadBranchesCallback(changes, isRepo);
    }
  }

  /** Apply a branch filter pushed from the extension host — a selection change
   *  in the Branches side-view, or its "Show All" action. An empty list means
   *  show all. Deduped against the current filter to avoid a redundant reload. */
  public setBranchFilter(branches: string[]) {
    if (arraysEqual(this.currentBranches ?? [], branches, (a, b) => a === b)) return;
    // No guard ahead of this one, deliberately. Unlike the webview's own
    // gestures, this is a fire-and-forget push from the host with no follow-up
    // and no retry: refusing it would leave the side-view showing a filter the
    // graph has never heard of, and nothing would ever correct that. Neither
    // half can be dropped now — the reload abandons whatever is out rather than
    // standing down for it (#84).
    this.setCurrentBranches(branches);
    this.noteFilterForLocate(branches);
    this.reloadForBranchChange();
  }
  /** Spend the branch callback. Cleared before it runs, not after: the
   *  callback goes on to request commits and to close the reload out, and a
   *  throw from in there would otherwise leave it set — the load finished, but
   *  {@link branchLoadInFlight} saying it never will. The commit side's twin
   *  below does the same. */
  private triggerLoadBranchesCallback(changes: boolean, isRepo: boolean) {
    const callback = this.loadBranchesCallback;
    if (callback === null) return;
    this.loadBranchesCallback = null;
    callback(changes, isRepo);
  }

  public loadCommits(
    commits: GitCommitNode[],
    commitHead: string | null,
    moreAvailable: boolean,
    hard: boolean,
    onlyFollowFirstParent: boolean
  ) {
    // Spent here, at the top: this load owns the permission, and it owns it
    // whichever way the function leaves — including the short-circuit below and
    // the throw the try/finally exists to survive. Reading it any later would
    // leave it set for a redraw that has nothing to do with it.
    const focusMayScroll = this.pendingFocusScroll;
    this.pendingFocusScroll = false;
    // Nothing in here may leave the load callback unfired: if anything throws,
    // loadCommitsCallback would stay set and every later refresh/commit would be
    // silently dropped (the busy indicator never clears), freezing the view
    // until the tab is reopened. The whole body is guarded, the short-circuit
    // included — it compares and redraws too. A throw still escapes to the
    // message listener, which reports it (ADR-0016). It reports changes once the
    // state has been replaced, as a redraw that failed half-way still has.
    let changes = false;
    try {
      if (
        !hard &&
        this.moreCommitsAvailable === moreAvailable &&
        // Same commits, other mode: the graph draws them differently.
        this.onlyFollowFirstParent === onlyFollowFirstParent &&
        this.commitHead === commitHead &&
        arraysEqual(
          this.commits,
          commits,
          (a, b) =>
            a.hash === b.hash &&
            arraysEqual(a.refs, b.refs, (ra, rb) => ra.name === rb.name && ra.type === rb.type) &&
            arraysEqual(a.parentHashes, b.parentHashes, (pa, pb) => pa === pb)
        )
      ) {
        if (this.commits.length > 0 && this.commits[0].hash === "*") {
          this.commits[0] = localizeUncommittedChanges(commits[0]);
          this.saveState();
          this.renderUncommitedChanges();
        }
        // The branch load ahead of this one left its redraw here (#629).
        if (this.chipRedrawPending && this.commits.length > 0) this.render();
        this.chipRedrawPending = false;
        if (this.findActive) this.requestBranchSearchIndex();
        return;
      }

      changes = true;
      this.moreCommitsAvailable = moreAvailable;
      this.onlyFollowFirstParent = onlyFollowFirstParent;
      this.commits = commits;
      this.commitHead = commitHead;
      if (this.commits.length > 0 && this.commits[0].hash === "*") {
        this.commits[0] = localizeUncommittedChanges(this.commits[0]);
      }
      this.commitLookup = {};
      this.saveState();

      let i: number,
        expandedCommitVisible = false,
        avatarsNeeded: { [email: string]: string[] } = {};
      for (i = 0; i < this.commits.length; i++) {
        this.commitLookup[this.commits[i].hash] = i;
        if (this.expandedCommit !== null && this.expandedCommit.hash === this.commits[i].hash)
          expandedCommitVisible = true;
        if (
          this.config.fetchAvatars &&
          typeof this.avatars[this.commits[i].email] !== "string" &&
          this.commits[i].email !== ""
        ) {
          if (typeof avatarsNeeded[this.commits[i].email] === "undefined") {
            avatarsNeeded[this.commits[i].email] = [this.commits[i].hash];
          } else {
            avatarsNeeded[this.commits[i].email].push(this.commits[i].hash);
          }
        }
      }

      this.graph.loadCommits(
        this.commits,
        this.commitHead,
        this.commitLookup,
        this.onlyFollowFirstParent
      );

      if (this.expandedCommit !== null && !expandedCommitVisible) {
        this.clearExpandedCommit();
        this.saveState();
      }
      this.render(focusMayScroll);

      if (this.findActive) {
        this.refreshFind("redraw", this.pendingFindTargetHash);
        this.pendingFindTargetHash = null;
        this.requestBranchSearchIndex();
      }

      // Restore the pre-refresh scroll offset now the table has its full height
      // back; this takes precedence over the one-time scroll-to-head.
      //
      // Not held back while a dialog stands (#269), though `html.dialogOpen`
      // only stops the user's scrolling, not this. Three refreshes take the
      // offset: an action's success, a batch that ended clean, and the Refresh
      // button. The first two start under their own progress dialog — or under
      // whatever dialog of the user's replaced a dismissed one — so the offset
      // was taken with the page already held, and writing it back cannot move
      // it. The button is pressed with no dialog up; a dialog opened before
      // its load lands sees the page put back where the press found it, as it
      // would be without one.
      // The other scrolls that can land under a dialog — to HEAD here, Find's
      // match (when stepped, and when the branch index re-arrives with a
      // different current match), a CDV opening, and the focus scroll the
      // loaded-commit-window reset asks of this redraw — each answer something
      // the user asked for, and reach a standing dialog only when one was
      // opened in between. Held to its close, they would jump the page just as
      // the user looks back at it, onto a row the wait may have taken away.
      if (this.pendingScrollRestore !== null) {
        window.scrollTo(0, this.pendingScrollRestore);
        this.pendingScrollRestore = null;
      } else if (
        // Scroll to HEAD once after the first load that contains it, if configured.
        this.config.onLoadScrollToHead &&
        !this.hasScrolledToHeadOnLoad &&
        this.commitHead !== null &&
        this.commitLookup[this.commitHead] !== undefined
      ) {
        this.hasScrolledToHeadOnLoad = true;
        this.scrollToHead(false);
      }

      this.fetchAvatars(avatarsNeeded);
    } finally {
      // As in {@link loadBranches}: a callback that throws here masks the
      // body's own exception, and ADR-0016 reports only the second one.
      this.triggerLoadCommitsCallback(changes);
    }
  }
  /** Spend the commit callback, clearing it before it runs for the reason at
   *  {@link triggerLoadBranchesCallback}: a close-out that throws — a dismissal
   *  hook on the dialog it takes down, say — must not leave
   *  {@link commitLoadInFlight} answering true for good. */
  private triggerLoadCommitsCallback(changes: boolean) {
    const callback = this.loadCommitsCallback;
    this.loadCommitsCallback = null;
    try {
      if (callback !== null) callback(changes);
    } finally {
      // A side-view-delegated action may have been waiting for this load, and
      // it goes on waiting for nothing if a throwing close-out skips this.
      this.runDelegatedQueue();
      // So may a locate that found this load in flight, or one waiting on the
      // reload Show All brings.
      this.continueLocate();
      this.resumeLocateAfterShowAll();
    }
  }

  public loadAvatar(email: string, image: string) {
    this.avatars[email] = image;
    this.saveState();
    let avatarsElems = <HTMLCollectionOf<HTMLElement>>document.getElementsByClassName("avatar"),
      escapedEmail = escapeHtml(email);
    for (let i = 0; i < avatarsElems.length; i++) {
      if (avatarsElems[i].dataset.email === escapedEmail) {
        avatarsElems[i].innerHTML = '<img class="avatarImg" src="' + image + '">';
      }
    }
  }

  /* Refresh */
  public refresh(hard: boolean, preserveScroll: boolean = false) {
    if (hard) {
      // Keep the current graph on screen while reloading (the busy indicator is
      // shown by requestLoadBranchesAndCommits, and render() swaps the table
      // atomically) rather than blanking to a loading screen, which flickers.
      // preserveScroll keeps the scroll offset; repo/branch changes pass false.
      this.pendingScrollRestore = preserveScroll ? window.scrollY : null;
      if (this.expandedCommit !== null) {
        this.clearExpandedCommit();
        this.saveState();
      }
    }
    this.requestLoadBranchesAndCommits(hard);
  }

  /** Whether an answer stamped with `token` is still wanted — i.e. whether it
   *  belongs to the navigation the panel is on, rather than to one abandoned
   *  under it ({@link abandonLoadsInFlight}). Asked at the wire, which is the
   *  only place a token arrives from outside. */
  public isCurrentNavigation(token: number): boolean {
    return token === this.loadToken;
  }

  /** Reload because the user changed *which* commits belong on screen — the
   *  repository, whether remote branches count, the branch filter.
   *
   *  A navigation cannot be dropped, which is what separates it from
   *  {@link refresh}. A refresh that loses its race has nothing to correct:
   *  the load it was dropped onto is asking the same question and its answer
   *  will be right. A navigation dropped onto that same load is left with the
   *  *previous* repo's graph under the new repo's title, and nothing is coming
   *  to fix it — the load in flight has never heard of the repo the user is now
   *  looking at, and the panel's own gate refuses every later attempt to ask.
   *  That is the freeze that only closing the tab could clear (#84): a worktree
   *  switch mid-load, then a graph that never reloads again.
   *
   *  So the loads out are abandoned rather than waited for. Their answers still
   *  arrive — nothing here can stop a git read already running — and are
   *  dropped on the doorstep by {@link loadToken}. */
  private navigateReload() {
    this.abandonLoadsInFlight();
    this.refresh(true);
  }

  /** Give up on the loads in flight, so the next request is not refused by the
   *  panel's one-load-at-a-time gate (ADR-0019).
   *
   *  The two halves are given up differently, and the asymmetry is the whole
   *  of this function.
   *
   *  The commit half's callback is **run**, with no changes to report — the
   *  same "a load that never ran brought no changes with it" this file already
   *  uses for a dropped request. Running it is what settles the busy ledger
   *  without anyone tracking it: a callback releases exactly the claim its own
   *  caller raised, and the callers that raise none pass one that does nothing
   *  ({@link beginBusyLoad}). It also discharges what that reload owed the
   *  action behind it — the progress dialog it was going to dismiss is
   *  dismissed now rather than waiting on a load the user has walked away from.
   *
   *  The branch half's callback is **dropped**, because running it would send
   *  the commit request for the repo the user just left: its tail is the other
   *  half of the load, not a close-out. Dropping it means taking over what it
   *  owed, and it owes two things, not one. The busy claim is the obvious one —
   *  the only caller that asks for branches always raises one. The other is the
   *  dismissal: the close-out the branch callback would have built is where
   *  {@link hideReloadOwnedOverlays} is called from, and nothing else builds
   *  one, so dropping the callback silently dropped that too. A checkout's
   *  progress dialog then sat on screen with Escape as its only exit, while the
   *  graph reloaded correctly underneath it and the indicator went out.
   *
   *  Unconditionally, and not only for an abandoned *hard* reload. The
   *  close-out's rule is "hard, or something changed", and the tempting reading
   *  is that a soft reload's dismissal was never owed — but the rule belongs to
   *  the load that finishes, and here that is the navigation's own reload,
   *  which is always hard (both callers reload with `hard: true`). The soft
   *  case is not hypothetical either: the host's `refresh` push is soft, and it
   *  is sent by the auto-fetch timer, the Fetch command, a remote change and an
   *  error dialog's dismissal — none of them muted while a progress dialog
   *  stands. Testing `hard` left exactly that case stranded.
   *
   *  This dismissal can reach a dialog the reload does not own — the existence
   *  check in {@link hideReloadOwnedOverlays} cannot tell them apart, which
   *  predates this — and through {@link reloadForBranchChange}
   *  that is a way in the panel did not have before: a filter pushed from the
   *  side-view can now take down a Branch Cleanup deep scan (its dismissal hook
   *  sends `branchCleanupScanCancel`, and, told the system closed it, abandons
   *  the list so the cancelled answer does not bring it back — #134) or a
   *  "Check for Unmerged Changes" whose
   *  answer is then dropped on arrival (by its owner token, so it cannot land
   *  in a progress dialog raised since — #127). It is the same trade
   *  {@link hideReloadOwnedOverlays} already makes, made once more: a dialog
   *  that closes early beats one that never closes at all, and both end when
   *  the dialog is correlated with the reload that owns it.
   *
   *  Deliberately not routed through {@link triggerLoadCommitsCallback}: that
   *  one also retries a delegated ref action, and here the gate is about to be
   *  taken again by the navigation's own load, so the action must go on waiting.
   *
   *  Bumping the token here rather than in {@link navigateReload} keeps the two
   *  halves of the same fact together: the loads are abandoned, and the token
   *  is how their answers are recognised as abandoned when they land. */
  private abandonLoadsInFlight() {
    this.loadToken++;
    this.bindLocateAfterShowAll();
    if (this.branchLoadInFlight) {
      this.loadBranchesCallback = null;
      this.endBusyLoad();
      hideReloadOwnedOverlays();
    }
    if (this.commitLoadInFlight) {
      const abandoned = this.loadCommitsCallback!;
      this.loadCommitsCallback = null;
      abandoned(false);
    }
  }

  /** How many loads are currently claiming the busy indicator on the Refresh
   *  button.
   *
   *  Counted rather than set, because the indicator is one class on one button
   *  and six separate things raise it: a refresh, a branch-change reload, a
   *  Find step that has to page, a locate that has to page
   *  ({@link continueLocate}), a Repository Setting that reloads the commits
   *  ({@link applyRepoSettings}), and a commit ordering picked from the
   *  column-header menu. ADR-0019's "at most one commit load in
   *  flight" is what makes the overlap easy to miss — it holds, and it is not
   *  the whole story. A refresh's branch half is out well before its commit
   *  half exists, so a second refresh starting in that window is a second live
   *  refresh; and a refresh whose own commit request is dropped runs its
   *  close-out immediately, while the load it was dropped onto is still going.
   *
   *  Set rather than counted, it let whichever load ended first answer "idle"
   *  on behalf of one that was still running. The wrong answer was corrected by
   *  the real load landing, which is why it read as a flicker rather than as a
   *  lie — but the indicator is the only thing on screen that says a load is
   *  under way, and one number costs less than a rule every caller has to
   *  remember. */
  private busyLoads = 0;

  /** Claim the busy indicator for a load that is starting.
   *
   *  Pairs with exactly one {@link endBusyLoad} on every path that load can end
   *  on — including the paths where the request was dropped and no load ever
   *  happened. That pairing is the whole invariant: a claim that is never
   *  dropped leaves the button spinning for the life of the panel, and one
   *  dropped twice takes another load's claim with it. */
  private beginBusyLoad() {
    this.busyLoads++;
    this.updateBusyIndicator();
  }

  /** Drop this load's claim. The indicator goes out with the last claim only —
   *  a load that ends while another is still out has finished, but the panel
   *  has not. */
  private endBusyLoad() {
    this.busyLoads--;
    this.updateBusyIndicator();
  }

  /** Repaint the indicator from the count. The one place the class is written. */
  private updateBusyIndicator() {
    document.getElementById("refreshBtn")?.classList.toggle("refreshing", this.busyLoads > 0);
  }

  /* Requests */
  /** Whether a branch load is in flight — the branch-side twin of
   *  {@link commitLoadInFlight}, and likewise the answer to "would a request
   *  sent now be dropped?". */
  private get branchLoadInFlight(): boolean {
    return this.loadBranchesCallback !== null;
  }
  /** Request the branch list, reporting whether it was actually sent. Dropped
   *  while {@link branchLoadInFlight}, on the same terms as
   *  {@link requestLoadCommits}: nothing is sent and `loadedCallback` never
   *  runs.
   *
   *  A request the bridge throws on is not in flight either, so the gate is
   *  opened again before the throw goes on (#241). Unlike the commit side's,
   *  the callback is not run: its tail is the commit half of the load, not a
   *  close-out, so running it would send that half for a load whose first half
   *  never went out. The caller, which holds the claim, closes the reload. */
  private requestLoadBranches(
    hard: boolean,
    loadedCallback: (changes: boolean, isRepo: boolean) => void
  ): boolean {
    if (this.branchLoadInFlight) return false;
    this.loadBranchesCallback = loadedCallback;
    try {
      sendMessage({ command: "selectRepo", repo: this.currentRepo });
      sendMessage({ command: "loadRemotes" });
      // No showRemoteBranches: the host resolves the repo's own state, which is
      // what this copy echoes anyway (ADR-0013).
      sendMessage({ command: "loadBranches", hard: hard, token: this.loadToken });
    } catch (error) {
      this.loadBranchesCallback = null;
      throw error;
    }
    return true;
  }
  public loadRemotes(remotes: string[], pushDefault: string | null) {
    const changed = !arraysEqual(this.remotes, remotes, (a, b) => a === b);
    this.remotes = remotes;
    this.pushDefault = pushDefault;
    // Branch labels are laid out using the remote names (to fold a remote into
    // its matching local head), so commits rendered with stale remotes need a
    // re-render. loadCommits won't do it: an unchanged commit list short-circuits.
    if (changed && this.commits.length > 0) {
      this.saveState();
      this.render();
    }
  }
  /** Render (or clear) the conflict-resolution banner for an in-progress
   *  operation. Handlers close over `conflictedFiles`, so a `data-index`
   *  (never the path) is all that goes into the markup. A rebase moving child
   *  branches along also says which one it is on and how many are left
   *  (#702). */
  public showConflictBanner(
    operation: GitOperation | null,
    conflictedFiles: string[],
    childRebase?: ChildRebaseProgress
  ) {
    const banner = document.getElementById("conflictBanner");
    if (banner === null) return;
    if (operation === null) {
      banner.className = "";
      banner.innerHTML = "";
      return;
    }
    const opLabel = {
      merge: l10n.conflictOpMerge,
      rebase: l10n.conflictOpRebase,
      cherrypick: l10n.conflictOpCherryPick,
      revert: l10n.conflictOpRevert
    }[operation];
    const hasConflicts = conflictedFiles.length > 0;
    let html =
      '<div class="conflictBannerHeader"><span class="conflictBannerTitle">' +
      escapeHtml(l10n.conflictBannerTitle.replace("{0}", opLabel)) +
      '</span><span class="conflictBannerButtons">' +
      '<div id="conflictContinue" class="roundedBtn' +
      (hasConflicts ? " disabled" : "") +
      '">' +
      escapeHtml(l10n.conflictContinue) +
      '</div><div id="conflictAbort" class="roundedBtn">' +
      escapeHtml(l10n.conflictAbort) +
      "</div></span></div>";
    if (childRebase !== undefined) {
      html +=
        '<div class="conflictBannerProgress">' +
        escapeHtml(
          childRebaseProgressText(childRebase, {
            progress: l10n.conflictChildRebaseProgress,
            remaining: l10n.conflictChildRebaseRemaining
          })
        ) +
        "</div>";
    }
    if (hasConflicts) {
      html +=
        '<ul class="conflictBannerList">' +
        conflictedFiles
          .map(
            (f, i) =>
              '<li><span class="conflictFile" data-index="' +
              i +
              '" title="' +
              escapeHtml(l10n.conflictOpenInMergeEditor) +
              '">' +
              escapeHtml(f) +
              '</span><span class="conflictResolveBtn" data-index="' +
              i +
              '">' +
              escapeHtml(l10n.conflictMarkResolved) +
              "</span></li>"
          )
          .join("") +
        "</ul>";
    } else {
      html +=
        '<div class="conflictBannerAllResolved">' + escapeHtml(l10n.conflictAllResolved) + "</div>";
    }
    banner.className = "active";
    banner.innerHTML = html;

    // innerHTML wiped any previous listeners; (re)attach.
    const repo = this.currentRepo!;
    if (!hasConflicts) {
      document
        .getElementById("conflictContinue")
        ?.addEventListener("click", () => sendMessage({ command: "continueOperation", repo }));
    }
    document
      .getElementById("conflictAbort")
      ?.addEventListener("click", () => sendMessage({ command: "abortOperation", repo }));
    banner.querySelectorAll<HTMLElement>(".conflictFile").forEach((el) => {
      const filePath = conflictedFiles[parseInt(el.dataset.index!)];
      // The host's default way of merging it: in the desktop app, the merge
      // tool configured for git or the built-in merge editor (#411).
      el.addEventListener("click", () => {
        sendMessage({ command: "openMergeEditor", repo, filePath });
      });
      // The other ways, where the host's entry added a menu for them
      // (`GraphMenuContributions.conflictFile`, ADR-0035): the desktop
      // entry's. The VS Code entry adds none, and the file has no menu.
      el.addEventListener("contextmenu", (e) => {
        const items = menuContributions?.conflictFile?.(filePath) ?? [];
        if (items.length === 0) return;
        e.stopPropagation();
        showContextMenu(e, items, el);
      });
    });
    banner.querySelectorAll(".conflictResolveBtn").forEach((el) => {
      el.addEventListener("click", () => {
        const i = parseInt((el as HTMLElement).dataset.index!);
        sendMessage({ command: "markResolved", repo, filePath: conflictedFiles[i] });
      });
    });
  }
  /** Whether a commit load is in flight. At most one ever is: ADR-0019 declined
   *  queueing the extra one, because delegated ref actions schedule themselves
   *  off that single fact. It is therefore also the answer to "would a request
   *  sent now be dropped?", which is how every caller that must not act on a
   *  dropped request decides whether to act at all.
   *
   *  Every caller *that can be dropped*, which is no longer all of them: a
   *  navigation abandons the load in flight rather than standing down for it
   *  (ADR-0024), so it reads false by the time it asks. The invariant is
   *  untouched — the abandonment comes first, so one is still the most that is
   *  ever out. */
  private get commitLoadInFlight(): boolean {
    return this.loadCommitsCallback !== null;
  }
  /** Request a page of commits, reporting whether it was actually sent. A
   *  request arriving while {@link commitLoadInFlight} is dropped: nothing is
   *  sent and `loadedCallback` never runs.
   *
   *  Callers whose request carries state they must mutate first (the loaded
   *  commit window, a persisted preference) cannot act on the return value —
   *  by then the state would already be wrong — so they check
   *  {@link commitLoadInFlight} up front instead. The return value is for the
   *  one caller that requests from inside a callback and so has nowhere
   *  earlier to stand: {@link requestLoadBranchesAndCommits}.
   *
   *  A request the bridge throws on was accepted and then never went out, so
   *  `loadedCallback` **does** run, with no changes to report, before the throw
   *  goes on to be reported (ADR-0016) — the same "a load that never ran
   *  brought no changes with it" {@link abandonLoadsInFlight} settles a load
   *  with. Left set, it was the gate shut and the caller's busy claim up for the
   *  life of the panel (#241). Through {@link triggerLoadCommitsCallback}, so a
   *  delegated ref action waiting on the load is retried as well: when this is
   *  the commit half of a refresh, the action was waiting on the branch half,
   *  and with both gates now open nothing else would retry it until a load the
   *  user has to start. If it throws in turn, its exception masks the bridge's
   *  and ADR-0016 reports only that one — the trade #138 made for a throwing
   *  close-out. */
  private requestLoadCommits(hard: boolean, loadedCallback: (changes: boolean) => void): boolean {
    if (this.commitLoadInFlight) return false;
    this.loadCommitsCallback = loadedCallback;
    try {
      sendMessage({
        command: "loadCommits",
        repo: this.currentRepo!,
        branchNames: this.currentBranches !== null ? this.currentBranches : [""],
        maxCommits: this.maxCommits,
        hard: hard,
        token: this.loadToken,
        commitOrder: this.gitRepos[this.currentRepo!]?.commitOrdering ?? undefined,
        hiddenRemotes: this.gitRepos[this.currentRepo!]?.hiddenRemotes ?? undefined
      });
    } catch (error) {
      this.triggerLoadCommitsCallback(false);
      throw error;
    }
    return true;
  }
  private requestLoadBranchesAndCommits(hard: boolean) {
    // No repository, so no load — the panel is not waiting on anything and
    // nothing that came back could be about it. Ahead of the busy claim
    // deliberately: a load that was never started has no claim to drop, and the
    // indicator would otherwise spin for a panel with nothing in flight.
    //
    // `currentRepo` is falsy exactly when the host offered no live repository
    // ({@link loadRepos}), plus the moment before the first handshake lands.
    // Sending regardless is what put `selectRepo` with an empty path on the
    // wire, and simple-git reads an empty `baseDir` as absent and falls back to
    // the extension host's own working directory — so the panel could end up
    // drawing an unrelated repository. The host refuses that path too; this is
    // the near side of the same refusal, and it is the one that also keeps the
    // ledger straight.
    //
    // No dismissal debt is taken over here, unlike {@link abandonLoadsInFlight},
    // and that is a claim about reachability rather than about the rule. A
    // dialog standing when the repository goes away is taken down on the
    // transition, by {@link renderNoRepo}; and once the panel is repo-less
    // nothing can raise another — the Fetch button is guarded on the repo, the
    // graph has no rows to open a context menu on, and a delegated ref action
    // will not run for a repo that is not the current one
    // ({@link runDelegatedQueue}). Paying it here anyway would be a line
    // no test could ever turn red. If a dialog source that survives this state
    // is added, this is where it comes back.
    if (!this.currentRepo) return;
    this.beginBusyLoad();
    let branchesSent: boolean;
    try {
      // Refresh the conflict banner alongside every (re)load so it tracks the
      // repo's operation state (.git changes trigger a refresh via the watcher).
      sendMessage({ command: "operationState", repo: this.currentRepo });
      branchesSent = this.requestLoadBranches(hard, (branchChanges: boolean, isRepo: boolean) => {
        if (isRepo) {
          const finish = (commitChanges: boolean) => {
            this.endBusyLoad();
            // Dismiss what this reload owns once it finishes — see
            // {@link hideReloadOwnedOverlays} for why that is the progress
            // dialog and the context menu but not a confirmation. Hard
            // refreshes follow an action (checkout, merge, …) so always close;
            // soft refreshes only close when something changed.
            //
            // A hard reload whose branch handler ran to the end always arrives
            // here with `branchChanges` set — {@link loadBranches} never
            // short-circuits a hard one — so `hard` reads as redundant, and is
            // not: it states the intent, and it is the one arm left standing
            // when that handler threw part-way, which reports no changes.
            //
            // Not held back when this refresh's own request was dropped, unlike
            // the claim above, and the two part company on what is left to do
            // rather than on how loud to be. The claim reports this panel's
            // state, and a load is still running, so it goes back to being the
            // other refresh's to drop. The dismissal discharges a debt to an
            // action that has already finished — and there is no one to hand it
            // to: the refresh still out may be a soft one that finds nothing
            // changed, and it would then close nothing. Deferring it is how the
            // action-running dialog came to sit there with Escape as its only
            // exit.
            if (hard || branchChanges || commitChanges) {
              hideReloadOwnedOverlays();
            }
          };
          // A load that never ran brought no changes with it, so finish it as
          // one. Letting the dropped request take the callback with it left the
          // Refresh button spinning until the panel was reopened.
          if (!this.requestLoadCommits(hard, finish)) finish(false);
        } else {
          this.endBusyLoad();
          sendMessage({ command: "loadRepos", check: true });
        }
      });
    } catch (error) {
      // The bridge threw on one of the messages above, so no branch load is out
      // and nothing is coming to close this reload: it is closed here, as a
      // load that never ran and so brought no changes — its claim dropped, and
      // the dismissal `finish` owes on that same footing, which is `hard`
      // alone. The throw goes on to be reported (ADR-0016) (#241).
      this.endBusyLoad();
      if (hard) hideReloadOwnedOverlays();
      throw error;
    }
    // The same asymmetry one level out: a dropped branches request takes the
    // whole reload with it, callback included, so this refresh has to drop its
    // own claim. Only its own — the request was dropped onto another refresh's
    // branch load (nothing else asks for one), so that refresh is still out and
    // the indicator is still telling the truth.
    if (!branchesSent) this.endBusyLoad();
  }
  private fetchAvatars(avatars: { [email: string]: string[] }) {
    let emails = Object.keys(avatars);
    for (let i = 0; i < emails.length; i++) {
      sendMessage({
        command: "fetchAvatar",
        repo: this.currentRepo!,
        email: emails[i],
        commits: avatars[emails[i]]
      });
    }
  }

  /* State */
  private saveState() {
    vscode.setState({
      gitRepos: this.gitRepos,
      gitBranches: this.gitBranches,
      gitBranchHead: this.gitBranchHead,
      dimmedBranches: this.dimmedBranches,
      checkedOutElsewhere: this.checkedOutElsewhere,
      remotes: this.remotes,
      pushDefault: this.pushDefault,
      commits: this.commits,
      commitHead: this.commitHead,
      avatars: this.avatars,
      currentBranches: this.currentBranches,
      currentRepo: this.currentRepo,
      moreCommitsAvailable: this.moreCommitsAvailable,
      onlyFollowFirstParent: this.onlyFollowFirstParent,
      maxCommits: this.maxCommits,
      showRemoteBranches: this.showRemoteBranches,
      expandedCommit: serializeExpandedCommit(this.expandedCommit),
      selection: this.selection,
      columnVisibility: this.columnVisibility,
      alwaysAcceptCheckoutCommit: this.alwaysAcceptCheckoutCommit
    });
  }

  /* Renderers */
  /** `focusMayScroll` is passed rather than read from the instance so that it
   *  describes *this* redraw: every other caller redraws without it, which is
   *  the default and the rule (ADR-0019 — a redraw is not a move). */
  /** Draws the table, then the graph, then the one write `renderTable` handed
   *  back instead of doing itself.
   *
   *  Running that write last is the point of handing it back. Layout is
   *  computed lazily: a write dirties it and the next read of a geometric
   *  property computes all of it. Done where it was measured, this write sat
   *  between that measurement and the heights `renderGraph` derives `grid.y`
   *  from, so the redraw stopped a second time for a full layout of the table.
   *
   *  It does not make that layout go away, and this does not claim it does: the
   *  write still dirties the table and the browser still lays it out before it
   *  paints. What changes is who waits for it — the browser's own rendering
   *  step rather than this task. Re-measured on the shipped bundle at 3000
   *  rows, `reusedDense`, Chromium 148, median of 9: the two forced layouts
   *  were 245.5ms and 77.3ms and are now 251.0ms and 0.00ms; the redraw's task
   *  fell from 508ms to 413ms; and settling the page afterwards, which the
   *  browser does either way, rose from 25.0ms to 100.5ms — the same work, on
   *  the other side of the return. (`docs/perf/2026-08-webview-large-window.md`
   *  put the same two layouts at 237.9ms and 80.7ms using a stand-in for
   *  `renderTable`. These are a fresh run against the real one, not those.)
   *
   *  The `finally` covers `renderGraph` only. A throw inside `renderTable`
   *  loses the write with it, and nothing here can reach that — which is the
   *  one thing handing it back costs. It costs little: the window it leaves
   *  open spans the rest of `renderTable`, listener registration included, so
   *  a throw in there already means the rows have no click or context menu.
   *  A missing column padding is the smallest loss in that pile. */
  private render(focusMayScroll: boolean = false) {
    // Whatever it was owed for, this redraw draws the chips as they stand.
    this.chipRedrawPending = false;
    const applyGraphColumnWidth = this.renderTable(focusMayScroll);
    try {
      this.renderGraph();
    } finally {
      applyGraphColumnWidth();
    }
  }
  /**
   * Set of commit hashes reachable from HEAD by following parent links (HEAD
   * included), restricted to the commits currently loaded. Used to mute commits
   * that are not ancestors of HEAD.
   */
  private parentsOf(hash: string): string[] | undefined {
    const idx = this.commitLookup[hash];
    return idx === undefined ? undefined : this.commits[idx].parentHashes;
  }
  private ancestorsOfHead(): Set<string> {
    if (this.commitHead === null || this.commitLookup[this.commitHead] === undefined) {
      return new Set();
    }
    return commitsReachableFrom([this.commitHead], (h) => this.parentsOf(h));
  }
  /** Whether the commit referenced by tag `tagName` is reachable from any loaded
   *  remote branch. Returns true (no warning) when it can't be determined. */
  private tagCommitOnRemote(tagName: string): boolean {
    const tagCommit = this.commits.find((c) =>
      c.refs.some((r) => r.type === "tag" && r.name === tagName)
    )?.hash;
    if (tagCommit === undefined) return true;
    const remoteTips = this.commits
      .filter((c) => c.refs.some((r) => r.type === "remote"))
      .map((c) => c.hash);
    if (remoteTips.length === 0) return true;
    return commitsReachableFrom(remoteTips, (h) => this.parentsOf(h)).has(tagCommit);
  }
  private renderGraph() {
    let colHeadersElem = document.getElementById("tableColHeaders");
    if (colHeadersElem === null) return;
    // A docked Commit Details View floats over the bottom of the window, so it
    // doesn't push the graph down — treat it as having no inline expansion.
    const inlineExpanded = this.isCdvDocked() ? null : this.expandedCommit;
    let headerHeight = colHeadersElem.clientHeight + 1,
      expandedCommitElem =
        inlineExpanded !== null ? document.getElementById("commitDetails") : null;
    this.config.grid.expandY =
      expandedCommitElem !== null
        ? expandedCommitElem.getBoundingClientRect().height
        : this.config.grid.expandY;
    this.config.grid.y =
      this.commits.length > 0
        ? (this.tableElem.children[0].clientHeight -
            headerHeight -
            (inlineExpanded !== null ? this.config.grid.expandY : 0)) /
          this.commits.length
        : this.config.grid.y;
    this.config.grid.offsetY = headerHeight + this.config.grid.y / 2;
    this.graph.render(inlineExpanded);
  }

  /** Bind `event` on every element under `root` carrying `className`. The one
   *  implementation behind both scoped families — {@link addGraphListenerToClass}
   *  for the graph's table, {@link addCdvListenerToClass} for the Commit Details
   *  View — which exist to name a root, not to bind differently.
   *
   *  **`root` is required, and that is the whole of the difference from
   *  `addListenerToClass`.** The exported helper keeps its signature on purpose,
   *  and the argument for that (in `utils/dom.ts`) is narrower than it first
   *  reads: a root parameter *there* would have to default to `document`,
   *  because nothing else could be added without changing every remaining call
   *  site at once — so the wrong scope would stay the **default**, and the next
   *  class family rendered in two places would repeat #128 and #144 while
   *  reading exactly like the calls around it. A *private* helper that cannot be
   *  called without a root carries none of that: there is no default left to be
   *  wrong. So the objection was always to a defaulted root on a shared exported
   *  helper, never to scoping itself, and this is where the two scoped families
   *  stop being two copies of one loop.
   *
   *  Two differences from `addListenerToClass` that do not bite today and are
   *  written down so they go on not biting: `querySelectorAll` never matches the
   *  root itself, so a class on `#commitTable` or on `#commitDetails` would not
   *  be bound; and `className` is interpolated into a selector, so a
   *  space-separated pair would read as a descendant combinator rather than as
   *  both classes.
   *
   *  The two families differ in one thing only, and it is why just one of them
   *  checks for a missing root: `tableElem` is non-nullable and set in the
   *  constructor, so the graph always has a table, while {@link cdvPanel} returns
   *  `null` whenever no panel is open. */
  private addScopedListenerToClass(
    root: HTMLElement,
    className: string,
    event: string,
    listener: EventListener
  ) {
    root
      .querySelectorAll<HTMLElement>("." + className)
      .forEach((elem) => elem.addEventListener(event, listener));
  }

  /** Wire a context-menu handler within `root` to both ways of raising one.
   *  Both, not just the pointer's: the keyboard's `MENU_KEY_EVENT` is dispatched
   *  at whatever holds focus, and focus reaches the branch-redundancy dialog's
   *  rows, which have had tab stops of their own since #145. */
  private addScopedContextMenuListener(
    root: HTMLElement,
    className: string,
    listener: EventListener
  ) {
    this.addScopedListenerToClass(root, className, "contextmenu", listener);
    this.addScopedListenerToClass(root, className, MENU_KEY_EVENT, listener);
  }

  /** The graph's root, named: the only binder {@link renderTable} and
   *  {@link makeTableResizable} may use for a class the graph's table carries —
   *  rows, ref chips, headers, resize handles — binding within `#commitTable`
   *  instead of across the whole document.
   *
   *  **A class name is never proof of the graph.** The branch-redundancy dialog
   *  builds its own commit list out of `redundancyCommitRow`, which emits
   *  `<tr class="commit" data-hash="…">` — the same shape the graph's rows have
   *  and the same shape both handlers here read a hash out of. Bound
   *  document-wide, every redraw behind a standing dialog wired the graph's
   *  click and context menu onto rows for commits the graph never loaded (#144).
   *
   *  Scope belongs to the caller that knows what it renders, and the scope this
   *  one needs already existed: `this.tableElem` is `#commitTable`, which
   *  {@link graphRows} has drawn for the focus path all along. Not a second
   *  scoping rule — the same one named once more.
   *
   *  `tableElem` is read live rather than captured because `renderTable`
   *  replaces its `innerHTML`, never the element, so the boundary outlives every
   *  redraw that runs through here.
   *
   *  **Every class the graph binds goes through here since #166.** The ref
   *  chips, the uncommitted-changes row, the column headers and the resize
   *  handles were the last to bind document-wide, on the ground that no other
   *  view drew those classes — a ground a branch drag's ghost, a `.gitRef`
   *  clone on `<body>`, had already broken. What still binds unscoped, and why,
   *  is listed beside `addListenerToClass` in `utils/dom.ts`.
   *
   *  **Binding was only half of it, and #150 took the other half.** The reads
   *  that go looking for a commit row are scoped to the same `#commitTable`
   *  now, through {@link graphRowByHash} and {@link graphRowById} — see there
   *  for what each one was one markup change away from doing. */
  private addGraphListenerToClass(className: string, event: string, listener: EventListener) {
    this.addScopedListenerToClass(this.tableElem, className, event, listener);
  }

  /** {@link addGraphListenerToClass}'s context-menu pair, wiring both ways of
   *  raising one within `#commitTable`. */
  private addGraphContextMenuListener(className: string, listener: EventListener) {
    this.addScopedContextMenuListener(this.tableElem, className, listener);
  }

  /** The graph's commit row carrying `hash`, or `null` when the graph has not
   *  drawn one — the read side of {@link addGraphListenerToClass}'s boundary,
   *  and the reason no lookup that *means the graph's row* starts at `document`
   *  any more. Lookups that mean the dialog's still do, and say so in the
   *  selector; see the last paragraph.
   *
   *  **A class name is no more proof of the graph when reading than when
   *  binding.** `redundancyCommitRow` emits `<tr class="commit" data-hash="…">`
   *  for the branch-redundancy dialog's own list, so `document.querySelector`
   *  has had two candidates for every one of these lookups all along and
   *  answered with whichever came first in the page. What made it answer with
   *  the graph's is that `buildWebviewMarkup` writes `#commitTable` before
   *  `#dialog` — a fact about the markup, not about any of the reads, and one
   *  nothing records as load-bearing. Moving `#dialog` up, or drawing a future
   *  dialog inside `#content`, would have turned every one of them over at once
   *  (#150). Counted by what they do rather than by a total, because a total is
   *  the one thing a later reader cannot check: the **row lookups** listed
   *  below, all of which resolve one row and live in this file; the two
   *  **class sweeps** in {@link clearFindHighlights}, which resolve no row and
   *  carry their own note; and `blinkRow` in `utils/dom.ts`, which was neither —
   *  it re-derived from the hash a row its caller had already resolved.
   *
   *  The row lookups, and what each was one markup change away from doing:
   *
   *  - `renderTable`'s re-attach picks the row an inline Commit Details View is
   *    `insertAfter`'d onto, so a dialog row put the **panel inside the modal**,
   *    and set `expandedCommit.id` to the `NaN` a row with no `data-id` parses
   *    to. The worst of them. The selection's other rows are the easiest of
   *    all of these to overlook: the panel goes after one row only, so where
   *    it lands says nothing about where the rest came from — they show
   *    instead in which rows wear the selection ({@link paintSelection}, a
   *    sweep of `#commitTable` since #552), and that wants a test of its own
   *    for exactly that reason;
   *  - {@link commitDetailsNavigateGraph} (by id) and the `commitBodyHash` chip
   *    both hand what they find to `loadCommitDetails`, which is the same wound
   *    one step earlier: it takes the row as the panel's new source;
   *  - {@link applyFindHighlights}, twice — the match and the current one —
   *    would paint the mark, and the bring-into-view scroll, onto the dialog's
   *    copy, leaving the graph's row unmarked while the counter went on saying a
   *    match was current; {@link clearFindHighlights} is the other half of that
   *    and carries its own note;
   *  - {@link scrollToHead} and {@link scrollToStash} would centre and flash a
   *    row inside the dialog, so the graph would not move at all — which reads
   *    as a dead command rather than as one that found the wrong tree.
   *
   *  Scope belongs to the caller that knows what it renders, and this is the
   *  same `this.tableElem` the binders and {@link graphRows} already name — not
   *  a second scoping rule, the one rule named on the other side of the
   *  read/write line. `tableElem` is read live for the reason given at
   *  {@link addGraphListenerToClass}: `renderTable` replaces its `innerHTML`,
   *  never the element.
   *
   *  Left document-wide on purpose, and correct there: the redundancy dialog's
   *  own reads (`#dialog .commitList tr.commit`, `redundancyDetailsCell`), which
   *  name their surface in the selector and want the rows this one refuses. */
  private graphRowByHash(hash: string): HTMLElement | null {
    return this.tableElem.querySelector<HTMLElement>('tr.commit[data-hash="' + hash + '"]');
  }

  /** The graph's row for the loaded-commit index `id`, or `null`.
   *
   *  {@link graphRowByHash}'s sibling rather than a delegation through some
   *  `graphRowBy(attribute, value)`: the two selectors differ only in an
   *  attribute name, and hiding that behind a parameter would cost the one
   *  property this whole family exists for — that you can grep a selector and
   *  see which tree it reads. Two one-line siblings that each name
   *  `this.tableElem` are not two rules; a parameterised selector *is* a second
   *  thing to get wrong.
   *
   *  Worth its own name because `data-id` is an index into `this.commits`, and
   *  so means nothing at all on a row the graph did not draw — which is exactly
   *  what the scope now guarantees and exactly what a document-wide read could
   *  not. */
  private graphRowById(id: number): HTMLElement | null {
    return this.tableElem.querySelector<HTMLElement>('tr.commit[data-id="' + id + '"]');
  }

  /** Close a context menu opened on a commit row, a ref, a column header or
   *  anything in the Commit Details View — everything a redraw replaces.
   *
   *  Left open, the menu would stay at the page coordinates it opened at, over
   *  whatever row the redraw puts there, still offering Reset and Delete for
   *  the row that was. Closing it afterwards is too late for focus as well:
   *  `hideContextMenu` hands focus back only to a source still in the document,
   *  and the old row is not, so focus fell to `<body>`. Closing it here, first,
   *  puts focus back on the source while it exists, which is where
   *  `focusedRowKey` and `focusedCdvFileKey` read it from — and the redraw's
   *  own restore then carries it over to the new row by key.
   *
   *  Hard reloads and reloads that change something close the menu anyway
   *  ({@link hideReloadOwnedOverlays}), only after the redraw. The path this is
   *  for is the one that closes nothing: a soft reload whose remote names
   *  changed, which redraws from `loadRemotes` alone. Closing rather than
   *  re-anchoring is deliberate — the menu's items were computed from the
   *  state the redraw replaces, the reason `hideReloadOwnedOverlays` gives. */
  private closeContextMenuAnchoredInGraph() {
    if (contextMenuSource === null) return;
    const cdv = this.cdvPanel();
    if (this.tableElem.contains(contextMenuSource) || cdv?.contains(contextMenuSource) === true) {
      hideContextMenu();
    }
  }

  /** Rebuilds the commit table and hands back the one write it deliberately did
   *  not do — see {@link makeTableResizable} and {@link render}. Whoever calls
   *  this must run that write, and must run it after the last layout read of
   *  the same redraw. {@link render} is the only caller, and that is not an
   *  accident: a second one would be a second place to get it wrong, and
   *  ignoring the returned value is not a type error. */
  private renderTable(focusMayScroll: boolean = false): () => void {
    // First of all, while its source is still in the document: a menu opened
    // on a row this is about to replace would outlive the row (#126).
    this.closeContextMenuAnchoredInGraph();
    // Read before a single row is replaced; `restoreGraphFocus` at the end puts
    // the keyboard back on the same commit once the new rows are in place.
    const focusedKey = this.focusedRowKey();
    // The Commit Details View's file list is the other roving group a redraw
    // destroys, and it is read here for the same reason — one capture point
    // covers both layouts, because this runs before the table an inline panel
    // lives in is replaced and before a docked one is rebuilt further down.
    const focusedFileKey = this.focusedCdvFileKey();
    // And the panel's links, which no roving group holds (#251). At most one
    // of the three keys is non-null: focus is in one place, and neither a file
    // row nor a link is ever inside a commit row or each other.
    const focusedLinkKey = this.focusedCdvLinkKey();
    const hiddenDate = this.columnVisibility.date ? "" : " hidden";
    const hiddenAuthor = this.columnVisibility.author ? "" : " hidden";
    const hiddenCommit = this.columnVisibility.commit ? "" : " hidden";
    // The header row and its cells are part of the grid: Up from the first
    // commit lands here, which is what makes the column/ordering menu reachable
    // without a mouse. Each `th` carries its own tabindex so Left/Right can walk
    // to the one whose menu the user wants.
    const colHeader = 'role="columnheader" tabindex="-1"';
    let html = `<tr id="tableColHeaders" role="row" tabindex="-1"><th id="tableHeaderGraphCol" class="tableColHeader" ${colHeader}></th><th class="tableColHeader" ${colHeader}>${l10n.description}</th><th class="tableColHeader${hiddenDate}" ${colHeader} data-col="date">${l10n.date}</th><th class="tableColHeader${hiddenAuthor}" ${colHeader} data-col="author">${l10n.author}</th><th class="tableColHeader${hiddenCommit}" ${colHeader} data-col="commit">${l10n.commit}</th></tr>`,
      i,
      currentHash = this.commits.length > 0 && this.commits[0].hash === "*" ? "*" : this.commitHead;
    // Only mute by ancestry when HEAD is actually within the loaded commits;
    // otherwise ancestry is unknown and nothing should be muted on that basis.
    const ancestors =
      this.config.muteCommitsNotAncestorsOfHead &&
      this.commitHead !== null &&
      this.commitLookup[this.commitHead] !== undefined
        ? this.ancestorsOfHead()
        : null;
    // Branch labels can be aligned to their graph vertex; precompute the
    // per-vertex x-offsets only when that layout is active.
    const widthsAtVertices = this.config.branchLabelsAlignedToGraph
      ? this.graph.getWidthsAtVertices()
      : [];
    // Whether a branch ref chip should read as dimmed. The host has already
    // applied the exemptions (head, filter selection, "always show" patterns),
    // so this is a plain lookup — replicating that rule here is exactly how the
    // two surfaces would drift apart. `displayRef` normalises the host's
    // `remotes/origin/x` to the `origin/x` the chips carry; without it the
    // remote chips would silently never match and never dim.
    const dimmedRefs = new Set(this.dimmedBranches.map(displayRef));
    const isDimmedRef = (name: string) => dimmedRefs.has(name);
    // The other worktree holding a local branch, or null. Own keys only: a
    // branch named `toString` must not read what every object inherits.
    const otherWorktreeOf = (name: string): string | null =>
      Object.hasOwn(this.checkedOutElsewhere, name) ? this.checkedOutElsewhere[name] : null;
    // A bare `<span class="gitRef …">`; `dataName`/`label` are pre-escaped.
    const refSpan = (
      type: string,
      dataName: string,
      label: string,
      active: boolean,
      dimmed = false
    ) =>
      '<span class="gitRef ' +
      type +
      (active ? " active" : "") +
      (dimmed ? " dimmedRef" : "") +
      // Focusable so its menu — the only place a branch/tag/stash's actions
      // live — can be raised from the keyboard. Left/Right reach it from the row.
      '" tabindex="-1" data-name="' +
      dataName +
      '">' +
      (type === "tag" ? svgIcons.tag : type === "stash" ? svgIcons.stash : svgIcons.branch) +
      '<span class="gitRefName">' +
      label +
      "</span></span>";
    for (i = 0; i < this.commits.length; i++) {
      // Classify refs first so labels can be laid out by alignment and so
      // a remote branch can be folded into its matching local head label.
      let message = escapeHtml(
          replaceEmojiShortcodes(this.commits[i].message, this.config.customEmojiShortcodeMappings)
        ),
        date = getCommitDate(this.commits[i].date),
        refTags = "",
        stashHtml = "";
      const heads: { name: string; active: boolean }[] = [];
      const remotes: { name: string; remote: string; branch: string }[] = [];
      for (const ref of this.commits[i].refs) {
        if (ref.type === "tag") {
          if (this.config.showTags)
            refTags += refSpan("tag", escapeHtml(ref.name), escapeHtml(ref.name), false);
        } else if (ref.type === "stash") {
          stashHtml += refSpan("stash", escapeHtml(ref.name), escapeHtml(ref.name), false);
        } else if (ref.type === "remote") {
          // Split "<remote>/<branch>" using the known remote names.
          const remote = this.remotes.find((r) => ref.name === r || ref.name.startsWith(r + "/"));
          remotes.push({
            name: ref.name,
            remote: remote ?? "",
            branch: remote !== undefined ? ref.name.slice(remote.length + 1) : ref.name
          });
        } else {
          heads.push({ name: ref.name, active: ref.name === this.gitBranchHead });
        }
      }
      // Fold each remote into a matching head when combining is enabled.
      const consumed = new Set<string>();
      const combine = this.config.combineLocalAndRemoteBranchLabels;
      let refBranches = "";
      for (const head of heads) {
        let badges = "";
        if (combine) {
          for (const r of remotes) {
            if (r.branch !== head.name || consumed.has(r.name)) continue;
            consumed.add(r.name);
            // Nested .gitRef.remote so the existing context-menu / double-click
            // handlers resolve a click on the badge to the remote branch.
            // Focusable like every other chip (see `refSpan`): a menu closed
            // on a chip that had to borrow a tabindex took the loan back from
            // the element it had just focused, and Chromium dropped focus to
            // <body> (#251).
            // Titled with its own name: a tooltip is the nearest title, and
            // without one the badge showed its head's — for a head another
            // worktree holds, a worktree the remote branch has nothing to do
            // with (#629).
            badges +=
              '<span class="gitRef remote gitRefCombined' +
              (isDimmedRef(r.name) ? " dimmedRef" : "") +
              '" tabindex="-1" data-name="' +
              escapeHtml(r.name) +
              '" title="' +
              escapeHtml(r.name) +
              '">' +
              escapeHtml(r.remote) +
              "</span>";
          }
        }
        // A branch another worktree has checked out wears the worktree icon in
        // place of the branch icon, and names that worktree in its tooltip
        // (#508). Only the icon: the head's `.active` stays the head's alone.
        const otherWorktree = head.active ? null : otherWorktreeOf(head.name);
        const headHtml =
          '<span class="gitRef head' +
          (head.active ? " active" : "") +
          (isDimmedRef(head.name) ? " dimmedRef" : "") +
          '" tabindex="-1" data-name="' +
          escapeHtml(head.name) +
          '"' +
          (otherWorktree === null
            ? ""
            : ' title="' +
              escapeHtml(fillTemplate(l10n.tooltipCheckedOutElsewhere, otherWorktree)) +
              '"') +
          ">" +
          (otherWorktree === null ? svgIcons.branch : svgIcons.worktree) +
          '<span class="gitRefName">' +
          escapeHtml(head.name) +
          "</span>" +
          badges +
          "</span>";
        refBranches = head.active ? headHtml + refBranches : refBranches + headHtml;
      }
      for (const r of remotes) {
        if (!consumed.has(r.name)) {
          refBranches += refSpan(
            "remote",
            escapeHtml(r.name),
            escapeHtml(r.name),
            false,
            isDimmedRef(r.name)
          );
        }
      }
      refBranches += stashHtml;
      const mergeMuted = this.config.muteMergeCommits && this.commits[i].parentHashes.length > 1;
      const ancestorMuted = ancestors !== null && !ancestors.has(this.commits[i].hash);
      const muted = mergeMuted || ancestorMuted;
      const tooltip = commitNodeTooltip(
        this.commits[i].refs,
        this.commits[i].hash === this.commitHead,
        {
          head: l10n.tooltipCommitNodeHead,
          branches: l10n.tooltipCommitNodeBranches,
          tags: l10n.tooltipCommitNodeTags
        }
      );
      const sigCategory = signatureCategory(this.commits[i].signatureStatus);
      const signatureHtml =
        sigCategory === null
          ? ""
          : '<span class="commitSignature ' +
            sigCategory +
            '" title="' +
            (sigCategory === "good"
              ? l10n.signatureGood
              : sigCategory === "unverified"
                ? l10n.signatureUnverified
                : l10n.signatureBad) +
            '">' +
            (sigCategory === "bad" ? "✗" : sigCategory === "good" ? "✓" : "?") +
            "</span> ";
      // Lay out the graph + description cells per the reference-label alignment
      //. Tags either trail the message ("right") or sit with the branches.
      const headDot =
        this.commits[i].hash === this.commitHead
          ? '<span class="commitHeadDot" title="' + l10n.tooltipCommitHead + '"></span>'
          : "";
      const messageBold = this.commits[i].hash === currentHash ? "<b>" + message + "</b>" : message;
      const msgAndSig = signatureHtml + messageBold;
      const descCore = this.config.tagLabelsRightAligned
        ? msgAndSig + refTags
        : refTags + msgAndSig;
      // When aligned, branches live in the (otherwise-empty) graph cell, indented
      // to their vertex; otherwise the graph cell is empty and branches sit inline
      // ahead of the message in the description cell.
      const aligned = this.config.branchLabelsAlignedToGraph;
      const graphCell =
        aligned && refBranches !== ""
          ? '<td role="gridcell"><span style="margin-left:' +
            (widthsAtVertices[i] - 4) +
            'px"' +
            refBranches.substring(5) +
            "</td>"
          : '<td role="gridcell"></td>';
      const descCell =
        '<td role="gridcell">' + headDot + (aligned ? "" : refBranches) + descCore + "</td>";
      html +=
        "<tr " +
        (this.commits[i].hash !== "*"
          ? 'class="commit' +
            (muted ? " muted" : "") +
            '" data-hash="' +
            this.commits[i].hash +
            '"' +
            (tooltip !== "" ? ' title="' + escapeHtml(tooltip) + '"' : "")
          : 'class="unsavedChanges"') +
        // Focusable, but never a tab stop of its own: the table hands its single
        // tabindex="0" to one row at a time (see `graphTabStop`), so Tab steps
        // over the graph rather than through every commit in it.
        ' role="row" tabindex="-1" data-id="' +
        i +
        '" data-color="' +
        this.graph.getVertexColour(i) +
        '">' +
        graphCell +
        descCell +
        optionalColumnCell(this.columnVisibility.date, date.title, date.value) +
        optionalColumnCell(
          this.columnVisibility.author,
          escapeHtml(this.commits[i].author + " <" + this.commits[i].email + ">"),
          this.avatarHtml(this.commits[i].email) + escapeHtml(this.commits[i].author)
        ) +
        optionalColumnCell(
          this.columnVisibility.commit,
          escapeHtml(this.commits[i].hash),
          abbrevCommit(this.commits[i].hash)
        ) +
        "</tr>";
    }
    // `role="grid"` rather than the implicit `table`: the rows are interactive
    // and keyboard-navigable, which is the distinction between the two roles.
    this.tableElem.innerHTML =
      '<table role="grid" aria-label="' + escapeHtml(l10n.commitGraph) + '">' + html + "</table>";
    // Re-apply find highlighting to the freshly-rendered rows (without scrolling).
    if (this.findActive) this.applyFindHighlights(false);
    this.renderFooter();
    const applyGraphColumnWidth = this.makeTableResizable();

    if (this.expandedCommit === null) {
      // No view, so nothing selected: the two go together.
      this.selection = { ...this.selection, hashes: [] };
    } else {
      // The selection keeps only rows the graph still draws and may select; a
      // state saved before stashes were kept out of it (#552) drops them here.
      const rows = this.selectionRows();
      this.selection = {
        ...this.selection,
        hashes: this.selection.hashes.filter(rows.selectable)
      };
      // The graph's row, and this is the read the dialog's copy hurt most:
      // `elem` becomes the row an inline panel is `insertAfter`'d onto a few
      // lines down, so answering with a dialog row moved the Commit Details View
      // into the modal — and, the row carrying no `data-id`, set the expanded
      // commit's id to `NaN` on the way. See {@link graphRowByHash}.
      const expanded = this.expandedCommit;
      const elem = this.graphRowByHash(expanded.hash);
      const view = selectionView(this.selection, rows);
      const sameView =
        view !== null &&
        view.panel === expanded.hash &&
        sameCommits(view.compare, expanded.compareHashes);
      // A stash's details, which stand with nothing selected.
      const stashView = view === null && elem !== null && !rows.selectable(expanded.hash);
      if (elem !== null && (sameView || stashView)) {
        expanded.id = parseInt(elem.dataset.id!);
        expanded.srcElem = elem;
        this.paintSelection();
        this.saveState();
        if (expanded.compareHashes !== null) {
          if (expanded.comparison !== null && expanded.fileTree !== null) {
            this.showCommitComparison(
              expanded.compareHashes,
              expanded.comparison,
              expanded.fileTree
            );
          } else {
            this.requestCdv();
          }
        } else if (expanded.commitDetails !== null && expanded.fileTree !== null) {
          this.showCommitDetails(expanded.commitDetails, expanded.fileTree);
        } else {
          this.requestCdv();
        }
      } else if (view !== null) {
        // Part of the selection left the loaded set, so the view it asks for
        // is another one — a comparison whose other end went falls back to the
        // main row's own details. Known gap in the "a redraw moves nothing"
        // guarantee: that view is an opening, so it does scroll into view.
        // Appending pages cannot reach it (nothing leaves the loaded set), but
        // a soft refresh that drops a selected commit can.
        this.showSelection();
      } else {
        // The expanded commit is no longer loaded. An inline panel was already
        // discarded with the re-rendered table, but a docked panel lives in
        // <body> and must be removed explicitly.
        this.clearExpandedCommit();
      }
      this.saveState();
    }
    // All three restores run after the expanded commit has been re-bound to its
    // new row: the panel is by now either redrawn from cache, with file rows and
    // links to be found, or gone pending a re-request, which restoreCdvFileFocus
    // documents as its one reachable miss (a link's miss falls back to that
    // row). The graph's tab stop can likewise land back on the expanded commit
    // rather than on the top of the graph, so it goes last.
    this.restoreCdvFileFocus(focusedFileKey);
    this.restoreCdvLinkFocus(focusedLinkKey);
    this.restoreGraphFocus(focusedKey, focusMayScroll);

    this.addGraphContextMenuListener("tableColHeader", (e: Event) => {
      const headerElem = <HTMLElement>(<Element>e.target).closest(".tableColHeader")!;
      // Only the Date/Author/Commit headers carry a data-col and can be toggled.
      if (headerElem.dataset.col === undefined) return;
      e.stopPropagation();
      const toggle = (col: "date" | "author" | "commit") => {
        this.columnVisibility[col] = !this.columnVisibility[col];
        this.saveState();
        // Every redraw goes through render(): it is the only place the write
        // renderTable hands back is run, and a path that spells out renderTable
        // + renderGraph for itself drops that write without saying so.
        this.render();
      };
      const item = (col: "date" | "author" | "commit", label: string) => ({
        title: label,
        checked: this.columnVisibility[col],
        onClick: () => toggle(col)
      });
      // Per-repo commit-ordering override (null = use the global setting).
      const currentOrder = this.gitRepos[this.currentRepo!]?.commitOrdering ?? null;
      const setOrder = (order: CommitOrdering | null) => {
        // Nothing below survives a dropped reload: the preference would be
        // persisted, the loaded commit window snapped back to the opening
        // count and the branch search index thrown away for a graph that never
        // reloads — and the shrunken window would then silently collapse the
        // graph at some later refresh. Either the whole change happens or none
        // of it does.
        //
        // And "none of it" has to be said out loud. This is a menu item the
        // user picked: the menu closes, the tick does not move, no error, and
        // the next attempt works — which is the shape of a dead menu item, not
        // of a refusal. The precedent is `dialogBatchBusy` and the four
        // refusals that followed it (`dialogHeadMoved`, `dialogStashMoved`,
        // `dialogPushRemoteGone`, `dialogPushRepoMoved`): state moved under an
        // action the user asked
        // for, so the action is refused *visibly*. Silence is only right where
        // there is nothing left to do — the Find step whose match was amended
        // away while its question stood, a few thousand lines down, which has
        // no match to step onto at all. Here there is something left: the very
        // same click, a moment later.
        if (this.commitLoadInFlight) {
          showErrorDialog(l10n.dialogCommitOrderBusy, null, null);
          return;
        }
        const repoState = this.gitRepos[this.currentRepo!];
        if (repoState === undefined) return;
        repoState.commitOrdering = order;
        sendMessage({
          command: "saveRepoState",
          repo: this.currentRepo!,
          state: repoState
        });
        this.shrinkLoadedCommitWindow();
        // Claimed, as the drawer's reload of the same field is
        // ({@link applyRepoSettings}): the whole graph is reordered, so this
        // is a reload of what is on screen rather than a page at the footer,
        // and it said nothing at all while it ran (#245).
        this.beginBusyLoad();
        this.requestLoadCommits(true, () => this.endBusyLoad());
      };
      const orderItem = (order: CommitOrdering | null, label: string) => ({
        title: label,
        checked: currentOrder === order,
        onClick: () => setOrder(order)
      });
      showContextMenu(
        <MouseEvent>e,
        [
          item("date", l10n.date),
          item("author", l10n.author),
          item("commit", l10n.commit),
          null,
          orderItem(null, l10n.commitOrderDefault),
          orderItem("date", l10n.commitOrderDate),
          orderItem("author-date", l10n.commitOrderAuthorDate),
          orderItem("topo", l10n.commitOrderTopo)
        ],
        headerElem
      );
    });
    // Scoped, like the click below: `.commit` is the dialog's shape too, and
    // this menu is where that cost the most — 11 items, Checkout and Reset among
    // them, aimed at whatever hash the clicked row carried (#144).
    this.addGraphContextMenuListener("commit", (e: Event) => {
      e.stopPropagation();
      let sourceElem = <HTMLElement>(<Element>e.target).closest(".commit")!;
      let hash = sourceElem.dataset.hash!;
      // Drop is only offered when the topological check passes.
      const canDrop = dropCommitPossible(hash, this.commits, this.commitLookup, this.commitHead);
      // The selection bounds the range `rebase --onto` replays, and the
      // right-clicked commit is the new base (#554).
      const ontoRange = this.selectionRangeOnto(hash);
      const cmv = viewState.contextMenuActionsVisibility.commit; // per-action visibility
      showContextMenu(
        <MouseEvent>e,
        [
          {
            title: l10n.addTag + ELLIPSIS,
            icon: "tag",
            visible: cmv.addTag,
            onClick: () => {
              const hasRemotes = this.remotes.length > 0;
              const pushRemote = hasRemotes ? this.defaultPushRemote() : "";
              const addTagInputs: DialogInput[] = [
                { type: "text-ref", name: l10n.dialogAddTagName, default: "" },
                {
                  type: "select",
                  name: l10n.dialogAddTagType,
                  default: this.config.dialogAddTagType,
                  options: [
                    { name: l10n.dialogAddTagTypeAnnotated, value: "annotated" },
                    { name: l10n.dialogAddTagTypeLightweight, value: "lightweight" }
                  ]
                },
                {
                  type: "text",
                  name: l10n.dialogAddTagMessage,
                  default: "",
                  placeholder: l10n.dialogAddTagOptional
                }
              ];
              if (hasRemotes) {
                addTagInputs.push({
                  type: "checkbox",
                  name: l10n.dialogAddTagPushToRemote,
                  value: false
                });
              }
              const latestTag = latestTagName(this.commits);
              showFormDialog(
                l10n.dialogAddTagTitle.replace("{0}", "<b><i>" + abbrevCommit(hash) + "</i></b>") +
                  (latestTag !== null
                    ? "<br>" +
                      fillTemplate(l10n.dialogAddTagLatest, "<b>" + escapeHtml(latestTag) + "</b>")
                    : ""),
                addTagInputs,
                l10n.dialogAddTagSubmit,
                this.forRepo((repo, values: string[]) => {
                  const tagName = values[0];
                  const pushToRemote = hasRemotes && values[3] === "checked" ? pushRemote : null;
                  const send = (force: boolean) => {
                    // The tag and its push are one request, so a remote that
                    // has gone refuses both: creating the tag and failing the
                    // push would be half of what was agreed to.
                    if (
                      pushToRemote !== null &&
                      !this.remotesStillThereOrRefuse(repo, [pushToRemote])
                    ) {
                      return;
                    }
                    sendMessage({
                      command: "addTag",
                      repo,
                      tagName,
                      commitHash: hash,
                      lightweight: values[1] === "lightweight",
                      message: values[2],
                      pushToRemote,
                      force
                    });
                  };
                  // A tag with this name already exists: confirm replacing it.
                  // Bare, because the repo was bound one dialog earlier, by
                  // the form this question follows. Like create branch's, the
                  // check reads the screen's repo, so it is only asked while
                  // that is still the one bound.
                  const tagExists =
                    this.currentRepo === repo &&
                    this.commits.some((c) =>
                      c.refs.some((r) => r.type === "tag" && r.name === tagName)
                    );
                  if (tagExists) {
                    showConfirmationDialog(
                      fillTemplate(
                        l10n.dialogAddTagExists,
                        "<b><i>" + escapeHtml(tagName) + "</i></b>"
                      ),
                      () => send(true),
                      null
                    );
                  } else {
                    send(false);
                  }
                }),
                sourceElem
              );
            }
          },
          {
            title: l10n.createBranch + ELLIPSIS,
            icon: "branch",
            visible: cmv.createBranch,
            onClick: () => {
              showFormDialog(
                l10n.dialogCreateBranchTitle.replace(
                  "{0}",
                  "<b><i>" + abbrevCommit(hash) + "</i></b>"
                ),
                [
                  { type: "text-ref", name: l10n.dialogCreateBranchName, default: "" },
                  {
                    type: "checkbox",
                    name: l10n.dialogCreateBranchCheckout,
                    value: this.config.dialogCreateBranchCheckOut
                  }
                ],
                l10n.dialogCreateBranchSubmit,
                this.forRepo((repo, values: string[]) => {
                  const branchName = values[0];
                  const checkout = values[1] === "checked";
                  const send = (force: boolean) => {
                    sendMessage({
                      command: "createBranch",
                      repo,
                      branchName,
                      commitHash: hash,
                      checkout,
                      force
                    });
                  };
                  // A local branch with this name already exists: confirm
                  // replacing it. Bare, because the repo was bound one dialog
                  // earlier, by the form this question follows. The branch
                  // list is the screen's, though, so once the repo has moved
                  // it cannot say whether the name is taken in this one: no
                  // replacement is offered on its word, and git refuses a
                  // taken name out loud.
                  if (this.currentRepo === repo && this.gitBranches.includes(branchName)) {
                    showConfirmationDialog(
                      fillTemplate(
                        l10n.dialogCreateBranchExists,
                        "<b><i>" + escapeHtml(branchName) + "</i></b>"
                      ),
                      () => send(true),
                      null
                    );
                  } else {
                    send(false);
                  }
                }),
                sourceElem
              );
            }
          },
          // What the host's webview entry adds beside Create Branch… (ADR-0035):
          // the desktop entry's worktree from this commit (#513); none from the
          // VS Code entry, whose menu is as it always was.
          ...(menuContributions?.commit?.(hash) ?? []),
          null,
          {
            visible: cmv.checkout,
            title: l10n.checkout + ELLIPSIS,
            icon: "arrowSwitch",
            onClick: () => {
              const doCheckout = (repo: string) => {
                sendMessage({ command: "checkoutCommit", repo, commitHash: hash });
              };
              // "Always Accept" suppresses this confirmation in future (persisted).
              if (this.alwaysAcceptCheckoutCommit) {
                doCheckout(this.currentRepo!);
                return;
              }
              showFormDialog(
                l10n.dialogCheckoutConfirm.replace(
                  "{0}",
                  "<b><i>" + abbrevCommit(hash) + "</i></b>"
                ),
                [{ type: "checkbox", name: l10n.dialogCheckoutAlwaysAccept, value: false }],
                l10n.dialogYes,
                this.forRepo((repo, values: string[]) => {
                  if (values[0] === "checked") {
                    this.alwaysAcceptCheckoutCommit = true;
                    this.saveState();
                  }
                  doCheckout(repo);
                }),
                sourceElem
              );
            }
          },
          {
            visible: cmv.cherrypick,
            title: l10n.cherryPick + ELLIPSIS,
            icon: "cherryPick",
            onClick: () => {
              // A HEAD site, like revert below, though neither names a branch:
              // `git cherry-pick <hash>` commits onto whatever is checked out
              // when it runs, so HEAD is one of its inputs.
              const confirmMsg = l10n.dialogCherryPickConfirm.replace(
                "{0}",
                "<b><i>" + abbrevCommit(hash) + "</i></b>"
              );
              if (this.commits[this.commitLookup[hash]].parentHashes.length === 1) {
                showFormDialog(
                  confirmMsg,
                  [
                    {
                      type: "checkbox",
                      name: l10n.dialogCherryPickNoCommit,
                      value: this.config.dialogCherryPickNoCommit,
                      remember: true
                    },
                    {
                      type: "checkbox",
                      name: l10n.dialogCherryPickRecordOrigin,
                      value: false,
                      remember: true
                    }
                  ],
                  l10n.dialogYesCherryPick,
                  this.forRepoAndHead((repo, values: string[]) => {
                    sendMessage({
                      command: "cherrypickCommit",
                      repo,
                      commitHash: hash,
                      parentIndex: 0,
                      noCommit: values[0] === "checked",
                      recordOrigin: values[1] === "checked"
                    });
                  }),
                  sourceElem,
                  "cherryPick"
                );
              } else {
                let options = this.commits[this.commitLookup[hash]].parentHashes.map(
                  (parentHash, index) => ({
                    name:
                      abbrevCommit(parentHash) +
                      (typeof this.commitLookup[parentHash] === "number"
                        ? ": " + this.commits[this.commitLookup[parentHash]].message
                        : ""),
                    value: (index + 1).toString()
                  })
                );
                showFormDialog(
                  confirmMsg,
                  [
                    { type: "select", name: l10n.dialogCherryPickParent, options, default: "1" },
                    {
                      type: "checkbox",
                      name: l10n.dialogCherryPickNoCommit,
                      value: this.config.dialogCherryPickNoCommit,
                      remember: true
                    },
                    {
                      type: "checkbox",
                      name: l10n.dialogCherryPickRecordOrigin,
                      value: false,
                      remember: true
                    }
                  ],
                  l10n.dialogYesCherryPick,
                  this.forRepoAndHead((repo, values: string[]) => {
                    sendMessage({
                      command: "cherrypickCommit",
                      repo,
                      commitHash: hash,
                      parentIndex: parseInt(values[0]),
                      noCommit: values[1] === "checked",
                      recordOrigin: values[2] === "checked"
                    });
                  }),
                  sourceElem,
                  "cherryPick"
                );
              }
            }
          },
          {
            visible: cmv.revert,
            title: l10n.revert + ELLIPSIS,
            icon: "undo",
            onClick: () => {
              if (this.commits[this.commitLookup[hash]].parentHashes.length === 1) {
                this.confirmForRepoAndHead(
                  l10n.dialogRevertConfirm.replace(
                    "{0}",
                    "<b><i>" + abbrevCommit(hash) + "</i></b>"
                  ),
                  (repo) => {
                    sendMessage({
                      command: "revertCommit",
                      repo,
                      commitHash: hash,
                      parentIndex: 0
                    });
                  },
                  sourceElem
                );
              } else {
                let options = this.commits[this.commitLookup[hash]].parentHashes.map(
                  (parentHash, index) => ({
                    name:
                      abbrevCommit(parentHash) +
                      (typeof this.commitLookup[parentHash] === "number"
                        ? ": " + this.commits[this.commitLookup[parentHash]].message
                        : ""),
                    value: (index + 1).toString()
                  })
                );
                showSelectDialog(
                  l10n.dialogRevertConfirm.replace(
                    "{0}",
                    "<b><i>" + abbrevCommit(hash) + "</i></b>"
                  ),
                  "1",
                  options,
                  l10n.dialogYesRevert,
                  this.forRepoAndHead((repo, parentIndex: string) => {
                    sendMessage({
                      command: "revertCommit",
                      repo,
                      commitHash: hash,
                      parentIndex: parseInt(parentIndex)
                    });
                  }),
                  sourceElem
                );
              }
            }
          },
          null,
          {
            visible: cmv.merge,
            title: l10n.merge + ELLIPSIS,
            icon: "gitMerge",
            onClick: () => {
              showFormDialog(
                fillTemplate(
                  l10n.dialogMergeConfirm,
                  `<b><i>${abbrevCommit(hash)}</i></b>`,
                  this.currentBranchLabel()
                ) + conflictPredictionPlaceholder(this.currentRepo!, hash),
                [
                  {
                    type: "checkbox",
                    name: l10n.dialogMergeNoFastForward,
                    value: this.config.dialogMergeNoFastForward,
                    remember: true
                  },
                  {
                    type: "checkbox",
                    name: l10n.dialogMergeSquash,
                    value: this.config.dialogMergeSquash,
                    remember: true
                  },
                  { type: "checkbox", name: l10n.dialogMergeNoCommit, value: false, remember: true }
                ],
                l10n.dialogYesMerge,
                this.forRepoAndHead((repo, values: string[]) => {
                  sendMessage({
                    command: "mergeCommit",
                    repo,
                    commitHash: hash,
                    createNewCommit: values[0] === "checked",
                    squash: values[1] === "checked",
                    noCommit: values[2] === "checked"
                  });
                }),
                null,
                "merge"
              );
            }
          },
          {
            visible: cmv.reset,
            title: l10n.reset + ELLIPSIS,
            icon: "history",
            onClick: () => this.resetToCommitAction(hash, sourceElem)
          },
          // One rebase entry, whichever rebase is on offer (#173): with a range
          // to replay it says so and moves the selection, otherwise it replays
          // the current branch. Two entries would have asked the user to pick
          // between them, and the gesture that decides it — selecting the
          // commits — is already made by the time the menu opens.
          {
            visible: cmv.rebase,
            title:
              (ontoRange === null
                ? l10n.rebaseOnCommit
                : fillTemplate(l10n.rebaseSelectionHere, String(ontoRange.selected.length))) +
              ELLIPSIS,
            icon: "rebase",
            onClick: () =>
              ontoRange === null
                ? this.rebaseOnAction(commitTarget(hash), hash, sourceElem)
                : this.rebaseOntoAction(commitTarget(hash), ontoRange, sourceElem)
          },
          ...(canDrop
            ? <ContextMenuElement[]>[
                {
                  title: l10n.drop + ELLIPSIS,
                  icon: "trash",
                  visible: cmv.drop,
                  onClick: () => {
                    // A HEAD site, though it names no branch in its own
                    // message: `git rebase --onto <hash>~1 <hash>` omits
                    // git's `<branch>`, so git supplies HEAD. Its own
                    // availability test says so too — `dropCommitPossible`
                    // requires a linear path from the commit down to
                    // `commitHead`, computed when the menu opened. Let HEAD
                    // move and the replayed range becomes `<hash>..HEAD` on a
                    // branch nobody agreed to, silently and without a git
                    // error. The dialog says it: "rewrites the history of the
                    // current branch".
                    this.confirmForRepoAndHead(
                      l10n.dialogDropConfirm.replace(
                        "{0}",
                        "<b><i>" + abbrevCommit(hash) + "</i></b>"
                      ),
                      (repo) => {
                        sendMessage({
                          command: "dropCommit",
                          repo,
                          commitHash: hash
                        });
                        showActionRunningDialog(l10n.dropping);
                      },
                      sourceElem
                    );
                  }
                }
              ]
            : []),
          {
            visible: true,
            title: l10n.exportPatch + ELLIPSIS,
            onClick: () => {
              sendMessage({ command: "exportPatch", repo: this.currentRepo!, commitHash: hash });
            }
          },
          null,
          {
            visible: cmv.copyHash,
            title: l10n.copyCommitHash,
            onClick: () => {
              sendMessage({ command: "copyToClipboard", type: "Commit Hash", data: hash });
            }
          },
          {
            visible: cmv.copySubject,
            title: l10n.copyCommitSubject,
            onClick: () => {
              const commit = this.commits[this.commitLookup[hash]];
              if (commit !== undefined) {
                sendMessage({
                  command: "copyToClipboard",
                  type: "Commit Subject",
                  data: commit.message
                });
              }
            }
          }
        ],
        sourceElem
      );
    });
    // The `!`s below rest on the scope, not on luck: every row this reaches was
    // rendered by the loop above, so it has both a `data-id` and a `data-hash`.
    // Unscoped, this also reached the redundancy dialog's rows, which have a
    // hash but no id — `loadCommitDetails` parsed `NaN` for one, asked the host
    // for a commit the graph had never loaded, and closed the panel standing
    // behind the dialog before it did (#144).
    //
    // A click changes the selection by the modifiers held — click, CTRL/CMD,
    // Shift, CTRL/CMD + Shift — and the Commit Details View follows it (#552,
    // ADR-0037; the gestures themselves are in `commitSelection.ts`).
    this.addGraphListenerToClass("commit", "click", (e: Event) => {
      const sourceElem = <HTMLElement>(<Element>e.target).closest(".commit")!;
      const hash = sourceElem.dataset.hash!;
      const rows = this.selectionRows();
      const gesture = effectiveGesture(this.selection, selectionGesture(e as MouseEvent), rows);
      if (gesture === "click" && !rows.selectable(hash)) {
        // A stash is never selected, but a click still opens its details, and
        // a second click closes them, as it always did (ruling 3 of #552).
        if (this.expandedCommit !== null && this.expandedCommit.hash === hash) {
          this.hideCommitDetails();
        } else {
          this.loadCommitDetails(sourceElem);
        }
        return;
      }
      // CTRL/CMD on a stash changes nothing at all — not the selection, and so
      // not a stash's details standing open either (ruling 3 of #552).
      if (gesture === "toggle" && !rows.selectable(hash)) return;
      this.selection = applySelectionGesture(this.selection, gesture, hash, rows);
      this.showSelection();
      this.saveState();
    });
    // Shift + click extends the selection, so the browser must not extend its
    // text selection over the rows in between as well. Cancelling the
    // mousedown also cancels the focus it would have given the row, so that is
    // done here instead: the clicked row takes focus and the roving tab stop,
    // as on any other click, or the arrow keys would step on from the row
    // focus was left on.
    this.addGraphListenerToClass("commit", "mousedown", (e: Event) => {
      if (!(e as MouseEvent).shiftKey) return;
      e.preventDefault();
      this.graphTabStop.focusInPlace(<HTMLElement>(<Element>e.target).closest(".commit")!);
    });
    this.addGraphContextMenuListener("unsavedChanges", (e: Event) => {
      e.stopPropagation();
      const sourceElem = <HTMLElement>(<Element>e.target).closest(".unsavedChanges")!;
      const ucv = viewState.contextMenuActionsVisibility.uncommittedChanges; // #198
      showContextMenu(
        <MouseEvent>e,
        [
          {
            title: l10n.openScmView,
            visible: ucv.openSourceControlView,
            onClick: () => sendMessage({ command: "openScmView" })
          },
          null,
          {
            title: l10n.resetUncommitted + ELLIPSIS,
            icon: "history",
            visible: ucv.reset,
            onClick: () => {
              this.confirmForRepo(
                l10n.dialogResetUncommittedConfirm,
                (repo) => sendMessage({ command: "resetUncommittedChanges", repo }),
                null
              );
            }
          },
          {
            title: l10n.cleanUntracked + ELLIPSIS,
            icon: "trash",
            visible: ucv.clean,
            onClick: () => {
              this.confirmForRepo(
                l10n.dialogCleanUntrackedConfirm,
                (repo) => sendMessage({ command: "cleanUntrackedFiles", repo }),
                null
              );
            }
          }
        ],
        sourceElem
      );
    });
    this.addGraphContextMenuListener("gitRef", (e: Event) => {
      e.stopPropagation();
      const sourceElem = <HTMLElement>(<Element>e.target).closest(".gitRef")!;
      const refName = unescapeHtml(sourceElem.dataset.name!);
      // Classified once, here at the DOM boundary: menuFor decides the menu's
      // content from this typed target instead of reading classes back off the
      // DOM. The precedence mirrors the chip markup — a combined remote badge
      // is a .remote chip nested inside a .head chip, and closest() has
      // already resolved to the innermost one.
      const target: RefTarget = sourceElem.classList.contains("stash")
        ? { kind: "stash", name: refName }
        : sourceElem.classList.contains("tag")
          ? { kind: "tag", name: refName }
          : sourceElem.classList.contains("head")
            ? { kind: "branch", name: refName, isHead: this.gitBranchHead === refName }
            : { kind: "remoteBranch", name: refName };
      const isRemote = target.kind === "remoteBranch";
      // The range this branch's rebase entry would replay onto it, or null for
      // the plain "rebase the current branch onto this branch" the entry
      // always was (#173). Only local branches can be a `--onto` target here;
      // rebase is a `refKinds: "local"` action, so no other kind of chip
      // carries the entry at all.
      const ontoRange =
        target.kind === "branch" ? this.selectionRangeOnto(this.commitOfRef(refName)) : null;
      const issueUrl = firstIssueUrl(
        refName,
        this.config.issueLinkingRegex,
        this.config.issueLinkingUrl
      );
      const applyOrPop = (command: "applyStash" | "popStash", title: string) => {
        showFormDialog(
          fillTemplate(title, "<b><i>" + escapeHtml(refName) + "</i></b>"),
          [
            {
              type: "checkbox",
              name: l10n.dialogStashReinstateIndex,
              value: false,
              remember: true
            }
          ],
          command === "popStash" ? l10n.stashPop : l10n.stashApply,
          this.forStash(refName, (repo, expectedHash, values: string[]) => {
            sendMessage({
              command,
              repo,
              selector: refName,
              expectedHash,
              reinstateIndex: values[0] === "checked"
            });
          }),
          sourceElem,
          "stashApplyPop"
        );
      };
      // What activating each item does. The behaviour stays here — dialogs
      // anchor on the chip, messages carry this.currentRepo — while menuFor
      // owns which items appear.
      const actions: RefMenuActions = {
        applyStash: () => applyOrPop("applyStash", l10n.dialogStashApplyConfirm),
        popStash: () => applyOrPop("popStash", l10n.dialogStashPopConfirm),
        dropStash: () => {
          // The reload that renumbers the stack no longer takes the question
          // away with it, so the selector is bound like the other two stash
          // dialogs' ({@link forStash}).
          showConfirmationDialog(
            fillTemplate(l10n.dialogStashDropConfirm, "<b><i>" + escapeHtml(refName) + "</i></b>"),
            this.forStash(refName, (repo, expectedHash) => {
              sendMessage({ command: "dropStash", repo, selector: refName, expectedHash });
            }),
            sourceElem
          );
        },
        renameStash: () => {
          // Pre-fill with the stash's current displayed name (its commit
          // subject), taken from the loaded stash node for this ref.
          const currentMessage = this.stashNodeFor(refName)?.message ?? "";
          const rename = this.forStash(refName, (repo, expectedHash, message: string) => {
            sendMessage({ command: "renameStash", repo, selector: refName, expectedHash, message });
          });
          showFormDialog(
            fillTemplate(l10n.dialogStashRenameTitle, "<b><i>" + escapeHtml(refName) + "</i></b>"),
            [{ type: "text", name: "", default: currentMessage, placeholder: null }],
            l10n.dialogStashRenameSubmit,
            (values) => {
              const message = values[0].trim();
              if (message === "") return; // empty message: treat as cancel
              rename(message);
            },
            sourceElem
          );
        },
        viewTagDetails: () => {
          sendMessage({ command: "tagDetails", repo: this.currentRepo!, tagName: refName });
        },
        deleteTag: () => {
          const confirmMsg = fillTemplate(
            l10n.dialogDeleteConfirm,
            l10n.labelTag,
            "<b><i>" + escapeHtml(refName) + "</i></b>"
          );
          if (this.remotes.length === 0) {
            this.confirmForRepo(
              confirmMsg,
              (repo) => {
                sendMessage({
                  command: "deleteTag",
                  repo,
                  tagName: refName,
                  deleteOnRemote: null
                });
              },
              null
            );
          } else {
            // Offer to also delete the tag from a remote.
            showSelectDialog(
              confirmMsg + "<br>" + l10n.dialogDeleteTagOnRemote,
              "",
              [
                { name: l10n.dialogDeleteTagLocalOnly, value: "" },
                ...this.remotes.map((r) => ({ name: r, value: r }))
              ],
              l10n.deleteTag,
              this.forRepo((repo, remote: string) => {
                // Deleting on a remote is a push, and the local and remote
                // deletes are one request: a remote that cannot be pushed to
                // refuses both, rather than leave the tag gone here and still
                // there ({@link remotesStillThereOrRefuse}). The select's values are
                // names already, so nothing positional needs carrying.
                if (remote !== "" && !this.remotesStillThereOrRefuse(repo, [remote])) return;
                sendMessage({
                  command: "deleteTag",
                  repo,
                  tagName: refName,
                  deleteOnRemote: remote === "" ? null : remote
                });
                if (remote !== "") showActionRunningDialog(l10n.deletingTag);
              }),
              null
            );
          }
        },
        pushTag: () => this.pushTagAction(refName),
        checkout: () => this.checkoutBranchAction(refName, isRemote),
        rename: () => this.renameBranchAction(refName),
        push: () => this.pushBranchAction(refName),
        createArchive: () => {
          sendMessage({ command: "createArchive", repo: this.currentRepo!, ref: refName });
        },
        delete: () => this.deleteBranchAction(refName),
        merge: () => this.mergeBranchAction(refName),
        // `refName` stands as the new base as well as its label. A display ref
        // is normally barred from flowing back as an identity (GLOSSARY.md,
        // "Ref 的兩種形"), but `kind: "branch"` has already carried that
        // identity: this is a local branch, whose two forms are the same
        // string. It is the spelling `rebaseOn` has always sent for the same
        // chip.
        rebase: () =>
          ontoRange === null
            ? this.rebaseOnBranchAction(refName)
            : this.rebaseOntoAction(branchTarget(refName), ontoRange, sourceElem),
        fastForward: () => this.fastForwardBranchAction(refName),
        pull: () => this.pullRemoteBranchAction(refName),
        fetchIntoLocal: () => this.fetchIntoLocalBranchAction(refName, sourceElem),
        deleteRemote: () => this.deleteRemoteBranchAction(refName),
        checkRedundancy: () => requestBranchRedundancy(this.currentRepo!, refName),
        cleanupBranches: () => requestBranchCleanup(this.currentRepo!),
        createPullRequest: () => this.createPullRequestAction(refName, isRemote),
        // Only reachable when menuFor put the item on the menu, which it does
        // solely for a non-null issueUrl.
        viewIssue: () => sendMessage({ command: "openExternalUrl", url: issueUrl! }),
        copyName: (type) => sendMessage({ command: "copyToClipboard", type, data: refName })
      };
      // The branch as the host's webview entry is told it (ADR-0035): its
      // canonical ref — `kind` carried the identity the prefix spells — and
      // the facts the host read. Not the symbolic "<remote>/HEAD": no branch.
      const hostTarget: GraphBranchMenuTarget | null =
        target.kind === "branch"
          ? {
              ref: refName,
              isRemote: false,
              isHead: target.isHead,
              otherWorktreePath: Object.hasOwn(this.checkedOutElsewhere, refName)
                ? this.checkedOutElsewhere[refName]
                : null
            }
          : target.kind === "remoteBranch" && splitDisplayRemoteRef(refName) !== null
            ? {
                ref: REMOTE_PREFIX + refName,
                isRemote: true,
                isHead: false,
                otherWorktreePath: null
              }
            : null;
      showContextMenu(
        e,
        menuFor(target, {
          cmv: viewState.contextMenuActionsVisibility, // per-action visibility
          hasRemotes: this.remotes.length > 0,
          isCleanupCandidate: this.cleanupCandidateRefs.has(refName),
          issueUrl,
          rebaseSelectionSize: ontoRange === null ? null : ontoRange.selected.length,
          hostItems: hostTarget === null ? [] : (menuContributions?.branch?.(hostTarget) ?? []),
          actions
        }),
        sourceElem
      );
    });
    this.addGraphListenerToClass("gitRef", "click", (e: Event) => e.stopPropagation());
    this.addGraphListenerToClass("gitRef", "dblclick", (e: Event) => {
      e.stopPropagation();
      hideDialogAndContextMenu("user");
      let sourceElem = <HTMLElement>(<Element>e.target).closest(".gitRef")!;
      // Only branches are checkout-able; tag/stash refs share the gitRef class.
      if (sourceElem.classList.contains("head") || sourceElem.classList.contains("remote")) {
        this.checkoutBranchAction(
          unescapeHtml(sourceElem.dataset.name!),
          sourceElem.classList.contains("remote")
        );
      }
    });

    return applyGraphColumnWidth;
  }
  /** Rewrite the uncommitted-changes row in place, for a reload that changed
   *  nothing else. Found within `#commitTable`, as the graph's reads are since
   *  #150: a dialog can draw a row of the same class (#261). Its Date, Author
   *  and Commit cells come from `optionalColumnCell`, as `renderTable`'s do,
   *  so a hidden column stays hidden. */
  private renderUncommitedChanges() {
    const row = this.tableElem.querySelector("tr.unsavedChanges");
    if (row === null) return;
    let date = getCommitDate(this.commits[0].date);
    row.innerHTML =
      '<td role="gridcell"></td><td role="gridcell"><b>' +
      escapeHtml(this.commits[0].message) +
      "</b></td>" +
      optionalColumnCell(this.columnVisibility.date, date.title, date.value) +
      optionalColumnCell(this.columnVisibility.author, "* &lt;&gt;", "*") +
      optionalColumnCell(this.columnVisibility.commit, "*", "*");
  }
  /** The footer under the graph: Load More while there is more history to
   *  fetch — or the spinner that stands in for it while its page is on the way
   *  — and, only once the loaded commit window has been widened past the
   *  opening count, what that window stands at with the way back to it.
   *
   *  **The one place that writes the footer.** It used to have three, and the
   *  other two took the whole element: Load More replaced `btn.parentNode`,
   *  which is the footer and not the button, so every press wiped the line for
   *  the duration of the load — the moment the user most wants it, having just
   *  widened the window another page. Reading the state here, once, is what
   *  stops the footer describing a window the graph does not have.
   *
   *  The line reads `maxCommits`: the loaded commit window is the cap the graph
   *  is currently asking the backend for, so it moves when the request goes
   *  out, not when the page comes back. One quantity, one reading.
   *
   *  Its two conditions are independent, deliberately. The footer is empty when
   *  no more commits are available, and that is exactly the moment the window
   *  is most worth resetting: the user got there by widening it until the whole
   *  history was in. Hanging the line off "is Load More showing?" would hide it
   *  precisely there. At the opening count the footer gains nothing at all —
   *  the default view carries no chrome describing a state it is already in.
   *
   *  Both controls are real `<button>`s (#88). They were `div.roundedBtn` with
   *  neither a tabindex nor a role, which left ADR-0019's condition for keeping
   *  automatic loading — the loaded commit window must be visible *and* have a
   *  way back — half empty: the line is text and reads fine, but the way back
   *  was reachable only with a mouse. The alternative, a tabindex and a role on
   *  the `div`, would have meant wiring up Enter and Space by hand, and that is
   *  the half of a fake button most often forgotten. Being one tag rather than
   *  three attributes plus a key handler is the whole argument.
   *
   *  Writing the whole `innerHTML` is what costs focus, and
   *  {@link rememberFooterFocus} is what pays it back. */
  private renderFooter(loading: boolean = false) {
    // Read before the innerHTML below destroys whichever control holds focus;
    // restored at the end, once the replacements are in and listening.
    this.rememberFooterFocus();
    const widened = this.maxCommits > this.config.initialLoadCommits;
    this.footerElem.innerHTML =
      (loading
        ? '<h2 id="loadingHeader">' + svgIcons.loading + l10n.loading + "</h2>"
        : this.moreCommitsAvailable
          ? '<button type="button" id="loadMoreCommitsBtn" class="roundedBtn">' +
            l10n.loadMore +
            "</button>"
          : "") +
      (widened
        ? '<div id="loadedCommitWindow"><span id="loadedCommitWindowCount">' +
          l10n.loadedCommitWindow.replace("{0}", String(this.maxCommits)) +
          '</span><button type="button" id="resetLoadedCommitWindowBtn" class="roundedBtn">' +
          l10n.resetLoadedCommitWindow.replace("{0}", String(this.config.initialLoadCommits)) +
          "</button></div>"
        : "");

    if (!loading && this.moreCommitsAvailable) {
      document.getElementById("loadMoreCommitsBtn")!.addEventListener("click", () => {
        this.loadMoreCommits("operation");
      });
    }
    if (widened) {
      document.getElementById("resetLoadedCommitWindowBtn")!.addEventListener("click", () => {
        this.resetLoadedCommitWindow();
      });
    }
    this.restoreFooterFocus(loading);
  }

  /** Note which footer control holds focus, so the redraw about to destroy it
   *  can put focus back on its replacement (#82). Without this a keyboard user
   *  who pressed Load More was left on `<body>` and had to Tab in from the top
   *  of the document to press it again — a silent loss, invisible to a mouse,
   *  which is why it went unreported for as long as it did.
   *
   *  Three readings of `document.activeElement`, and the second is the one
   *  that makes this state rather than a local:
   *
   *  - **A footer control.** The redraw is about to destroy it; hold its id.
   *  - **The footer itself.** Where an earlier redraw parked focus because the
   *    control it had was away — exactly what a Load More press leaves while
   *    the spinner stands in for the button. The held id stands, waiting for
   *    the redraw that brings the control back.
   *  - **Anywhere else, `<body>` included.** The user moved on, so there is
   *    nothing to put back and any held id is spent. This is what keeps a slow
   *    page from yanking focus out of wherever they went while it was out.
   *
   *  The third reading sees less than it sounds like it does, and deliberately
   *  no more is made of it: `renderTable` replaces the commit table *before* it
   *  calls `renderFooter`, so focus that was on a row, a ref chip or an inline
   *  Commit Details View file row has already fallen to `<body>` by the time
   *  this runs. That costs nothing, because those are precisely the groups
   *  {@link restoreGraphFocus} and {@link restoreCdvFileFocus} put back
   *  afterwards — and they run last, so whatever the footer did with focus, the
   *  group the user was actually in wins. What it does catch first-hand is
   *  everything outside the table: the toolbar, the Find input, a docked
   *  panel's file rows. */
  private rememberFooterFocus() {
    const active = document.activeElement;
    if (active instanceof HTMLElement && FOOTER_CONTROLS.has(active.id)) {
      this.footerFocusId = active.id;
    } else if (active !== this.footerElem) this.footerFocusId = null;
  }

  /** Put focus back on the control {@link rememberFooterFocus} named, now that
   *  the footer has been rewritten. When that control is not in the new footer,
   *  focus goes to the footer element itself.
   *
   *  **Why the footer and not the other control**, which is usually right there
   *  and pressable at once. Three reasons, any one of which decides it:
   *
   *  - A held Enter auto-repeats, and each repeat is another activation. A
   *    Load More held down until the history runs out would land on the way
   *    back and then press it, throwing away every page the user just waited
   *    for. Moving focus onto an action is moving it onto a *loaded gun*.
   *  - A screen reader announces the swap as though the user had navigated,
   *    when all they did was press the control they were already on — and the
   *    thing announced is the action that undoes theirs.
   *  - It is the only answer that covers the press which empties the footer
   *    outright (the window back at its opening count with the whole history
   *    already in). #82's complaint is `<body>`, and `<body>` is where a
   *    fallback naming the other control leaves that case.
   *
   *  The footer carries `tabindex="-1"`, so this is somewhere focus can be put
   *  but never somewhere Tab stops: Tab from here goes on to whatever follows
   *  the footer, and Shift+Tab back into the graph, exactly as it would have
   *  from the control that is gone.
   *
   *  The id is held through a *loading* redraw and spent on a settled one. The
   *  spinner has the button's place only until the page lands, so a control
   *  missing from a loading footer is coming back and focus is only parked;
   *  missing from a settled footer, it is gone and the parking is where focus
   *  stays.
   *
   *  `preventScroll`, the same as every other restoration in this file and for
   *  the same reason (ADR-0019): a redraw is not a focus *move*, so nothing may
   *  move on the user's behalf. The one redraw entitled to take the viewport
   *  with it — the loaded commit window reset — spends that in
   *  {@link restoreGraphFocus} on the row the graph now begins at, which is
   *  *not* where this leaves focus. That divergence is the trade-off
   *  {@link resetLoadedCommitWindow} already argues: the footer is at the
   *  bottom of the page, the bottom of the page is the near-the-bottom
   *  threshold, and following focus there would have automatic loading widen
   *  the window the press just shrank. A container holding no action is a
   *  cheap thing to leave off screen; a scroll that undoes the press is not. */
  private restoreFooterFocus(loading: boolean) {
    const held = this.footerFocusId;
    if (held === null) return;
    const back = document.getElementById(held);
    if (back !== null) this.footerFocusId = null;
    else if (!loading) this.footerFocusId = null;
    (back ?? this.footerElem).focus({ preventScroll: true });
  }
  /** Replace the graph with "no repositories", and drop the commits behind it.
   *
   *  Not cosmetic. {@link refresh} deliberately keeps the current graph on
   *  screen rather than blanking — it is reloading, and a blank flickers — but
   *  a panel that has just lost its repository is not reloading: nothing was
   *  requested, so nothing is coming to replace what is up. Left there, the
   *  previous repository's rows keep their listeners, and every context-menu
   *  action on them is dispatched with `repo: ""` against a host that resolves
   *  actions from its own binding rather than from the message — a live action
   *  surface aimed at a repository the panel says it is not on.
   *
   *  The state goes with the rows for the same reason: any later redraw (a
   *  remote list arriving, a column toggled) would put them straight back. */
  private renderNoRepo() {
    hideDialogAndContextMenu("system");
    this.commits = [];
    this.commitLookup = {};
    this.commitHead = null;
    this.moreCommitsAvailable = false;
    this.gitBranches = [];
    this.gitBranchHead = null;
    this.dimmedBranches = [];
    this.checkedOutElsewhere = {};
    this.setCurrentBranches(null);
    this.invalidateBranchSearchIndex();
    this.saveState();
    this.graph.clear();
    this.tableElem.innerHTML = '<h2 id="loadingHeader">' + escapeHtml(l10n.noRepos) + "</h2>";
    this.renderFooter();
  }
  private renderShowLoading() {
    hideDialogAndContextMenu("system");
    this.graph.clear();
    this.tableElem.innerHTML =
      '<h2 id="loadingHeader">' + svgIcons.loading + l10n.loading + "</h2>";
    // Through renderFooter rather than blanking the element: this runs once, at
    // boot before any state is restored, where the window is still at the
    // opening count and nothing is known to be loadable — so it renders the
    // same empty footer, from the state, instead of asserting emptiness.
    this.renderFooter();
  }
  /** Ask for a mode, then reset the checked-out branch to `hash` — the commit
   *  menu's Reset, and what dropping the checked-out branch's label on a commit
   *  opens too (#208). */
  private resetToCommitAction(hash: string, sourceElem: HTMLElement) {
    showSelectDialog(
      fillTemplate(
        l10n.dialogResetConfirm,
        this.currentBranchLabel(),
        "<b><i>" + abbrevCommit(hash) + "</i></b>"
      ),
      this.config.dialogResetMode,
      [
        { name: l10n.dialogResetSoft, value: "soft" },
        { name: l10n.dialogResetMixed, value: "mixed" },
        { name: l10n.dialogResetHard, value: "hard" },
        { name: l10n.dialogResetKeep, value: "keep" }
      ],
      l10n.dialogYesReset,
      this.forRepoAndHead((repo, mode: string) => {
        sendMessage({
          command: "resetToCommit",
          repo,
          commitHash: hash,
          resetMode: <GitResetMode>mode
        });
      }),
      sourceElem,
      "resetMode"
    );
  }
  /** Confirm, then move a dragged branch to the commit it was dropped on
   *  (#208). The checked-out branch is not moved but reset, so dropping it
   *  asks what the commit menu's Reset asks: which mode. That is the webview's
   *  reading of HEAD; the host reads HEAD again as `moveBranch` runs, so a
   *  stale one still moves the branch that was dragged.
   *
   *  The dialog says "from A", and `branch -f` would move the branch from
   *  wherever it really is by then — so, like the rebase-onto tip, a branch
   *  that left A while the question was up is refused rather than moved
   *  (ADR-0019). A repo switch is a refusal too: the branch is checked against
   *  the loaded commits, which by then are another repository's. */
  private moveBranchAction(drop: BranchDrop) {
    if (this.gitBranchHead === drop.branchName) {
      this.resetToCommitAction(drop.toHash, drop.label);
      return;
    }
    const name = "<b><i>" + escapeHtml(drop.branchName) + "</i></b>";
    this.confirmForRepo(
      fillTemplate(
        l10n.dialogMoveBranchConfirm,
        name,
        "<b><i>" + abbrevCommit(drop.fromHash) + "</i></b>",
        "<b><i>" + abbrevCommit(drop.toHash) + "</i></b>"
      ),
      (repo) => {
        if (this.currentRepo !== repo || !this.branchPointsAt(drop.branchName, drop.fromHash)) {
          showErrorDialog(fillTemplate(l10n.dialogMoveBranchMoved, name), null, null);
          return;
        }
        sendMessage({
          command: "moveBranch",
          repo,
          branchName: drop.branchName,
          commitHash: drop.toHash
        });
        showUnstoppableActionRunningDialog(l10n.movingBranch);
      },
      drop.label
    );
  }
  private checkoutBranchAction(refName: string, isRemote: boolean) {
    if (!isRemote) {
      showActionRunningDialog(l10n.checkoutBranch);
      sendMessage({
        command: "checkoutBranch",
        repo: this.currentRepo!,
        branchName: refName,
        remoteBranch: null,
        force: false
      });
    } else {
      // refName is "<remote>/<branch>"; strip only the remote prefix so the
      // local branch keeps the full branch path (e.g. "fix/something-1")
      // rather than just the segment after the last slash.
      const remote = this.remotes.find((r) => refName === r || refName.startsWith(r + "/"));
      const leaf = remote !== undefined ? refName.slice(remote.length + 1) : refName;
      const promptNewLocalBranch = (repo: string) => {
        showRefInputDialog(
          fillTemplate(l10n.dialogCreateBranchTitle, "<b><i>" + escapeHtml(refName) + "</i></b>"),
          leaf,
          l10n.checkoutBranch,
          (newBranch) => {
            showActionRunningDialog(l10n.checkoutBranch);
            sendMessage({
              command: "checkoutBranch",
              repo,
              branchName: newBranch,
              remoteBranch: refName,
              force: false
            });
          },
          null
        );
      };
      if (this.gitBranches.includes(leaf)) {
        // A local branch with the same name already exists: let the user check
        // it out directly, check it out and pull the remote into it (keeping
        // local commits), reset it to the remote (discarding local commits), or
        // create a new local branch under a different name.
        showSelectDialog(
          fillTemplate(l10n.dialogCheckoutRemoteExists, "<b><i>" + escapeHtml(leaf) + "</i></b>"),
          "existing",
          [
            { name: l10n.dialogCheckoutExistingLocal, value: "existing" },
            // Pulling needs the remote's name, which is only known once the
            // remotes have loaded.
            ...(remote !== undefined
              ? [{ name: l10n.dialogCheckoutPullLocal, value: "pull" }]
              : []),
            { name: l10n.dialogCheckoutResetLocal, value: "reset" },
            { name: l10n.dialogCheckoutNewLocal, value: "new" }
          ],
          l10n.checkoutBranch,
          // The other two choices open a second dialog, which carries this
          // one's repo rather than binding its own: the choice was made about
          // the local branch of the repo this select opened on.
          this.forRepo((repo, choice: string) => {
            if (choice === "existing") {
              showActionRunningDialog(l10n.checkoutBranch);
              sendMessage({
                command: "checkoutBranch",
                repo,
                branchName: leaf,
                remoteBranch: null,
                force: false
              });
            } else if (choice === "pull" && remote !== undefined) {
              showActionRunningDialog(l10n.pulling);
              sendMessage({
                command: "checkoutAndPullBranch",
                repo,
                branchName: leaf,
                remote,
                branchOnRemote: leaf
              });
            } else if (choice === "reset") {
              // Destructive: confirm before discarding the local branch's commits.
              showConfirmationDialog(
                fillTemplate(
                  l10n.dialogCheckoutResetLocalConfirm,
                  "<b><i>" + escapeHtml(leaf) + "</i></b>"
                ),
                () => {
                  showActionRunningDialog(l10n.checkoutBranch);
                  sendMessage({
                    command: "checkoutBranch",
                    repo,
                    branchName: leaf,
                    remoteBranch: refName,
                    force: true
                  });
                },
                null
              );
            } else {
              promptNewLocalBranch(repo);
            }
          }),
          null,
          // Remembering "reset" is safe: that path keeps its own destructive
          // confirmation above. "pull" needs none: it never discards a commit,
          // and a conflict stops git mid-merge or mid-rebase for the user.
          "checkoutRemoteExists"
        );
      } else {
        promptNewLocalBranch(this.currentRepo!);
      }
    }
  }
  private renameBranchAction(refName: string) {
    showRefInputDialog(
      fillTemplate(l10n.dialogRenameBranchTitle, "<b><i>" + escapeHtml(refName) + "</i></b>"),
      refName,
      l10n.dialogRenameBranchSubmit,
      this.forRepo((repo, newName: string) => {
        sendMessage({ command: "renameBranch", repo, oldName: refName, newName });
      }),
      null
    );
  }
  private deleteBranchAction(refName: string) {
    const confirmMsg = fillTemplate(
      l10n.dialogDeleteConfirm,
      l10n.labelBranch,
      "<b><i>" + escapeHtml(refName) + "</i></b>"
    );
    if (this.remotes.length > 0) {
      // Offer to also delete the branch on the remote(s) it exists on.
      showFormDialog(
        confirmMsg,
        [
          {
            type: "checkbox",
            name: l10n.dialogDeleteForceDelete,
            value: this.config.dialogDeleteBranchForceDelete,
            remember: true
          },
          {
            type: "checkbox",
            name: l10n.dialogDeleteOnRemotes,
            value: false,
            remember: true
          }
        ],
        l10n.deleteBranch,
        this.forRepo((repo, values: string[]) => {
          this.sendDeleteBranch(repo, refName, values[0] === "checked", values[1] === "checked");
        }),
        null,
        "deleteBranch"
      );
    } else {
      showCheckboxDialog(
        confirmMsg,
        l10n.dialogDeleteForceDelete,
        this.config.dialogDeleteBranchForceDelete,
        l10n.deleteBranch,
        this.forRepo((repo, forceDelete: boolean) => {
          this.sendDeleteBranch(repo, refName, forceDelete, false);
        }),
        null,
        "deleteBranch"
      );
    }
  }
  private rebaseOnBranchAction(refName: string) {
    this.rebaseOnAction(branchTarget(refName), this.commitOfRef(refName), null);
  }

  /**
   * The rebase that would move the commit selection onto `newBaseHash`, or
   * null when there is no such rebase to offer and the plain one stands (#173,
   * #554, ADR-0037).
   *
   * The range is read off the selection itself, never off what the Commit
   * Details View is comparing ({@link selectionRebaseRange}): two selected
   * commits bound it as they are, three or more by their outer commits. Null
   * when the selection bounds no range — fewer than two commits, or no one
   * oldest and newest among them; when the new base is a selected commit, or
   * lies anywhere in the range git would replay, since `--onto` aimed inside
   * its own range is a no-op or a self-copy (ADR-0022, widened from the
   * range's two ends to all of it); or when the new base could not be placed
   * among the loaded commits at all, so whether it is inside cannot be told.
   * Each leaves the menu entry saying and doing what it always did, which is
   * the answer a rebase menu owes when the range is in doubt.
   *
   * `selected` is the selection as it stood when the menu opened: the dialog
   * ticks those commits, and the label counts them.
   */
  private selectionRangeOnto(newBaseHash: string | null): SelectionRebase | null {
    const selected = this.selection.hashes;
    if (newBaseHash === null || selected.includes(newBaseHash)) return null;
    const range = selectionRebaseRange(selected, this.commits, this.commitLookup);
    if (range === null) return null;
    if (rebaseRangeContains(range, newBaseHash, this.commits, this.commitLookup)) return null;
    return { range, selected: [...selected] };
  }

  /**
   * `git rebase <obj>` — replay the current branch onto `obj`, a commit the user
   * right-clicked or a branch whose label they did.
   *
   * The dialog lists `obj..HEAD`, the commits git would replay, and lets each be
   * unticked (#172). Untick nothing and the message sent is the one this action
   * always sent, field for field; untick some and the ticks pick the command
   * ({@link sendRebasePick}).
   *
   * `objHash` is where `obj` sits among the loaded commits, and null when it is
   * outside them — a branch the graph is not showing. The range is then unknown
   * rather than empty, which is what {@link RebaseReplay.incomplete} carries and
   * why a range that cannot be read leaves the rebase exactly as it was.
   *
   * `obj` arrives as raw text on both spellings ({@link RebaseTarget}); the
   * escaping each site needs is applied here.
   */
  private rebaseOnAction(
    obj: RebaseTarget,
    objHash: string | null,
    sourceElem: HTMLElement | null
  ) {
    const tipHash = this.commitHead;
    const replay: RebaseReplay =
      objHash === null || tipHash === null
        ? { commits: [], mergesSquashed: 0, strandedBranches: [], incomplete: true }
        : rebaseReplay(objHash, tipHash, this.commits, this.commitLookup);
    // `git rebase <obj>` replays `obj..HEAD` onto `obj`, so the range's lower
    // bound and its landing point are the same commit. The tip is the branch git
    // will move: the plain command names no branch and lets git use HEAD, but
    // the narrowed form has to name one, so it is resolved here and a detached
    // HEAD falls through to the interactive form.
    const range: RebasePickRange = {
      newBase: obj.value,
      upstream: obj.value,
      tip: this.gitBranchHead
    };
    // What the dialog prints, for whichever command the ticks make (ADR-0022).
    // Untouched, that is the one-argument `git rebase <obj>` this action has
    // always run; anything else is the `--onto` form, whose lower bound is
    // `obj` itself until narrowing replaces it with a commit off the list.
    const preview = (command: RebasePickCommand) =>
      rebasePickCommandHtml(
        command.kind === "none"
          ? null
          : "git rebase " +
              (this.config.signCommits ? "-S " : "") +
              (command.kind === "unchanged"
                ? obj.label
                : (isInteractiveRebase(command) ? "--interactive " : "") +
                  "--onto " +
                  obj.label +
                  " " +
                  (command.kind === "onto" ? abbrevCommit(command.upstream) : obj.label) +
                  (command.tip === null ? "" : " " + command.tip))
      );
    this.confirmForRepoAndHead(
      fillTemplate(
        l10n.dialogRebaseConfirm,
        "<b><i>" + escapeHtml(obj.label) + "</i></b>",
        this.currentBranchLabel()
      ) + openRebasePick(replay, range, preview, null, this.currentRepo!),
      (repo) => {
        const command = rebasePickCommand(range.tip);
        // The list stands on a reading of `obj..HEAD` taken when the dialog
        // opened. Only a command that writes that range into itself depends on
        // it still holding — `unchanged` sends `git rebase <obj>`, which git
        // resolves for itself — so only those re-take the reading, and refuse
        // out loud when it has changed (ADR-0019).
        if (command.kind !== "unchanged" && this.commitHead !== tipHash) {
          showErrorDialog(
            fillTemplate(l10n.dialogHeadMoved, this.currentBranchLabel()),
            null,
            null
          );
          return;
        }
        sendRebasePick(repo, command, () => {
          sendMessage({ command: "rebaseOn", repo, obj: obj.value });
        });
      },
      sourceElem
    );
    bindRebasePickHandlers();
  }

  /** The loaded commit a *local* branch points at, or null when it is outside
   *  the loaded commits — which the side view's actions can reach, since its
   *  refs are not restricted to what the graph is showing.
   *
   *  Read the same way {@link branchPointsAt} reads it, `head` type included:
   *  a display ref is never an identity, because a local branch may genuinely
   *  be called `origin/main` (GLOSSARY.md) and matching a remote ref by name
   *  would answer with the wrong commit — and so with the wrong replay list.
   *  Local-only costs nothing: rebase is a `refKinds: "local"` action. */
  private commitOfRef(refName: string): string | null {
    const commit = this.commits.find((c) =>
      c.refs.some((r) => r.type === "head" && r.name === refName)
    );
    return commit?.hash ?? null;
  }

  /**
   * `git rebase --onto <newBase> <upstream> <tip>` over the range the commit
   * selection bounds (`onto.range`), with the right-clicked commit as the new
   * base.
   *
   * The dialog's list opens with the selected commits ticked and the rest of
   * the range unticked (#554, ADR-0037): a selection with holes moves only what
   * was selected, through the interactive form, and a selection that is the
   * whole range ticks everything and runs the one `--onto` line it always did.
   *
   * The tip is handed to git as a branch name whenever a local branch points at
   * it, so that branch is what moves; with several to choose from the dialog
   * asks, and with none the rebase can only be spelled as a hash and the dialog
   * says so — git leaves HEAD detached in that case. The command is shown on
   * every path, since the range's direction was resolved for the user; while
   * the branch is still being picked it stands as a literal `<branch>`.
   *
   * `newBase` carries both spellings ({@link RebaseTarget}): an abbreviated
   * hash for a right-clicked commit, the branch's own name for a right-clicked
   * ref. Raw text on both, escaped here where a site needs HTML.
   */
  private rebaseOntoAction(
    newBase: RebaseTarget,
    onto: SelectionRebase,
    sourceElem: HTMLElement | null
  ) {
    const { range, selected } = onto;
    const replay = rebaseReplay(range.upstream, range.tip, this.commits, this.commitLookup);
    // Every branch that could stand in for the tip is a name, so this dialog
    // never reaches the detached-tip case `rebasePickCommand` guards against;
    // the tip stored here only has to be the same *kind* of tip as the one the
    // select settles on, which it is.
    const pickRange: RebasePickRange = {
      newBase: newBase.value,
      upstream: range.upstream,
      tip: range.tipBranches[0] ?? range.tip
    };
    // `branch` undefined is the tip spelled as its hash, which nothing can move.
    const run = (repo: string, branch: string | undefined) => {
      // This dialog prints the command verbatim, branch name included, and
      // that line is the whole of what was agreed to. git resolves the name
      // when the command runs, not when it was printed, so a branch that
      // moved while the question was on screen replays a different range than
      // the one on screen. Unlike the repository, nothing here can be
      // re-aimed — the printed command would simply be false — so this one
      // refuses, and says so (ADR-0019). A branch picked from the select
      // below is the same name read off the same snapshot, so it is held to
      // the same check. A repo that moved refuses first, as the branch drag
      // does: `branchPointsAt` reads the loaded commits, which are by then
      // another repository's, and would answer by coincidence.
      if (
        branch !== undefined &&
        (this.currentRepo !== repo || !this.branchPointsAt(branch, range.tip))
      ) {
        showErrorDialog(
          fillTemplate(l10n.dialogRebaseOntoTipMoved, "<b><i>" + escapeHtml(branch) + "</i></b>"),
          null,
          null
        );
        return;
      }
      const tip = branch ?? range.tip;
      sendRebasePick(repo, rebasePickCommand(tip), () => {
        sendMessage({
          command: "rebaseOnto",
          repo,
          newBase: newBase.value,
          upstream: range.upstream,
          tip
        });
      });
    };
    const confirmMsg = (tipLabel: string) =>
      fillTemplate(
        l10n.dialogRebaseOntoConfirm,
        "<b><i>" + abbrevCommit(range.from) + "</i></b>",
        "<b><i>" + tipLabel + "</i></b>",
        "<b><i>" + escapeHtml(newBase.label) + "</i></b>"
      );
    // The printed command is the whole of what is agreed to (ADR-0022), so it
    // is a function of the command the ticks make rather than a fixed line: an
    // interactive rebase and a moved lower bound are different commands, and an
    // emptied list is no command at all. The tip is the caller's, not the
    // command's, because while several branches are still in the running the
    // line carries git's `<branch>` placeholder instead of a name.
    const commandPreview = (tip: string) => (command: RebasePickCommand) =>
      rebasePickCommandHtml(
        command.kind === "none"
          ? null
          : "git rebase " +
              (this.config.signCommits ? "-S " : "") +
              (isInteractiveRebase(command) ? "--interactive " : "") +
              "--onto " +
              newBase.label +
              " " +
              abbrevCommit(command.kind === "onto" ? command.upstream : range.upstream) +
              " " +
              tip
      );

    if (range.tipBranches.length > 1) {
      // Several local branches sit on the tip commit and only one of them can be
      // the branch git moves, so the preview carries git's own `<branch>`
      // placeholder — the select below is what fills it.
      showSelectDialog(
        confirmMsg(abbrevCommit(range.tip)) +
          openRebasePick(
            replay,
            pickRange,
            commandPreview("<branch>"),
            selected,
            this.currentRepo!
          ),
        range.tipBranches[0],
        [
          ...range.tipBranches.map((branch) => ({ name: branch, value: branch })),
          { name: l10n.dialogRebaseOntoDetachedNone, value: "" }
        ],
        l10n.dialogYesRebase,
        this.forRepo((repo, branch: string) => run(repo, branch === "" ? undefined : branch)),
        sourceElem
      );
      bindRebasePickHandlers();
      // The 子分支 are the branches other than the one git moves, so another
      // pick asks again — for the tip as `run` will spell it.
      const repo = this.currentRepo!;
      const select = <HTMLSelectElement | null>document.getElementById("dialogInput0");
      select?.addEventListener("change", () =>
        reaskRebaseChildren(repo, select.value === "" ? range.tip : select.value)
      );
      return;
    }
    const branch = range.tipBranches[0];
    this.confirmForRepo(
      confirmMsg(branch !== undefined ? escapeHtml(branch) : abbrevCommit(range.tip)) +
        openRebasePick(
          replay,
          pickRange,
          commandPreview(branch !== undefined ? branch : abbrevCommit(range.tip)),
          selected,
          this.currentRepo!
        ) +
        (branch === undefined
          ? '<span class="dialogNote">' +
            escapeHtml(fillTemplate(l10n.dialogRebaseOntoDetached, abbrevCommit(range.tip))) +
            "</span>"
          : ""),
      (repo) => run(repo, branch),
      sourceElem
    );
    bindRebasePickHandlers();
  }

  /** Whether `branch` still points at `hash`, read off the loaded commits the
   *  same way {@link rebaseOntoRange} read the tip's branches in the first
   *  place. A commit that has left the loaded window answers false: what a
   *  consent check owes is proof the premise still holds, and "cannot tell" is
   *  not that. */
  private branchPointsAt(branch: string, hash: string): boolean {
    const index = this.commitLookup[hash];
    return (
      index !== undefined &&
      this.commits[index].refs.some((r) => r.type === "head" && r.name === branch)
    );
  }
  private fastForwardBranchAction(refName: string) {
    this.confirmForRepo(
      fillTemplate(l10n.dialogFastForwardConfirm, "<b><i>" + escapeHtml(refName) + "</i></b>"),
      (repo) => {
        sendMessage({
          command: "fastForwardBranch",
          repo,
          branchName: refName
        });
      },
      null
    );
  }
  private pullRemoteBranchAction(refName: string) {
    const parts = splitDisplayRemoteRef(refName);
    if (parts === null) return;
    this.confirmForRepoAndHead(
      fillTemplate(
        l10n.dialogPullConfirm,
        "<b><i>" + escapeHtml(refName) + "</i></b>",
        this.currentBranchLabel()
      ),
      (repo) => {
        sendMessage({
          command: "pullBranch",
          repo,
          remote: parts.remote,
          branchName: parts.branchOnRemote
        });
        showActionRunningDialog(l10n.pulling);
      },
      null
    );
  }
  private fetchIntoLocalBranchAction(refName: string, sourceElem: HTMLElement | null = null) {
    const parts = splitDisplayRemoteRef(refName);
    if (parts === null) return;
    showFormDialog(
      fillTemplate(
        l10n.dialogFetchIntoLocalBranchTitle,
        "<b><i>" + escapeHtml(refName) + "</i></b>"
      ),
      [
        {
          type: "text-ref",
          name: l10n.dialogFetchIntoLocalBranchName,
          default: parts.branchOnRemote
        },
        {
          type: "checkbox",
          name: l10n.dialogFetchIntoLocalBranchForce,
          value: false,
          remember: true
        }
      ],
      l10n.dialogFetchIntoLocalBranchSubmit,
      this.forRepo((repo, values: string[]) => {
        sendMessage({
          command: "fetchIntoLocalBranch",
          repo,
          remote: parts.remote,
          remoteBranch: parts.branchOnRemote,
          localBranch: values[0],
          force: values[1] === "checked"
        });
        showActionRunningDialog(l10n.fetchingIntoLocalBranch);
      }),
      sourceElem,
      "fetchIntoLocalBranch"
    );
  }
  private deleteRemoteBranchAction(refName: string) {
    const parts = splitDisplayRemoteRef(refName);
    if (parts === null) return;
    this.confirmForRepo(
      fillTemplate(
        l10n.dialogDeleteRemoteBranchConfirm,
        "<b><i>" + escapeHtml(refName) + "</i></b>"
      ),
      (repo) => {
        sendMessage({
          command: "deleteRemoteBranch",
          repo,
          remote: parts.remote,
          branchName: parts.branchOnRemote
        });
        showActionRunningDialog(l10n.deletingRemoteBranch);
      },
      null
    );
  }
  private createPullRequestAction(refName: string, isRemote: boolean) {
    let remote = this.defaultPushRemote();
    let branch = refName;
    if (isRemote) {
      // refName is "<remote>/<branch>"; split off the remote.
      const r = this.remotes.find((rm) => refName === rm || refName.startsWith(rm + "/"));
      if (r !== undefined) {
        remote = r;
        branch = refName.slice(r.length + 1);
      }
    }
    sendMessage({
      command: "createPullRequest",
      repo: this.currentRepo!,
      branchName: branch,
      remote
    });
  }
  /** Entry point for branch actions delegated by the Branches side-view: run
   *  the exact same flow (dialogs included) as the in-graph context menu. */
  public runRefAction(msg: GG.ResponseRunRefAction) {
    this.queueDelegated(msg);
  }
  /** Entry point for batch branch actions delegated by the Branches side-view.
   *  Shares the sequence counter and the wait-for-load queue with the single
   *  action above, so the host's two delivery paths dedupe the same way. */
  public runRefBatchAction(msg: GG.ResponseRunRefBatchAction) {
    this.queueDelegated(msg);
  }
  /** Entry point for the cleanup dialog the host built. Rides the same queue and
   *  seq counter as the two above: a panel still loading would otherwise drop
   *  the message, and the host delivers over two paths to cover that
   *  (ADR-0017). */
  public showBranchCleanup(msg: GG.ResponseShowBranchCleanup) {
    this.queueDelegated(msg);
  }
  /** The desktop host's side views (#399) are in this same page: they run a
   *  branch action the way the in-graph menu does, at once, rather than over
   *  the delegation queue — no panel to open, no load to wait for, no seq to
   *  dedupe (ADR-0033). For the repository this view shows, and nothing while
   *  it shows another or none yet. The head guard is the caller's: it is the
   *  one holding the row. */
  public runSideViewRefAction(action: GG.RefAction, ref: string, repo: string) {
    if (repo !== this.currentRepo) return;
    this.dispatchRefAction({ action, ref, repo });
  }
  /** The batch counterpart of {@link runSideViewRefAction}: targets resolved
   *  and never empty, the skipped ones named for the confirmation. */
  public runSideViewRefBatchAction(
    action: GG.DelegatedBatchAction,
    targets: string[],
    skipped: GG.BatchSkipped[],
    repo: string
  ) {
    if (repo !== this.currentRepo) return;
    this.dispatchRefBatchAction({ action, targets, skipped });
  }
  /** The cleanup dialog, as the in-graph menu opens it (the host builds the
   *  payload, and says itself when there is nothing to propose). */
  public openSideViewCleanup(repo: string) {
    if (repo !== this.currentRepo) return;
    requestBranchCleanup(repo);
  }
  /** Entry point for the blame hover's "locate in the graph" (#310). The host
   *  sends it right after opening the graph on the commit's repository or
   *  switching to it, so it rides the same wait-for-load queue and seq counter
   *  as the three above: it starts once this view shows that repository with
   *  nothing loading. */
  public locateCommit(msg: GG.ResponseLocateCommit) {
    this.queueDelegated(msg);
  }
  /** Queue a delegated message for {@link runDelegatedQueue}, unless its seq has
   *  run or is queued already — the host delivers over two paths.
   *
   *  Every message opens the graph on its own repo, so one for another repo
   *  means the graph has left the repo of those asked for before it: they are
   *  dropped, as is a late delivery of one that a later request overtook: kept,
   *  they could run long after the user moved on. The queue therefore only ever
   *  holds one repo's messages, as the host's does. */
  private queueDelegated(msg: GG.DelegatedMessage) {
    if (msg.seq <= this.lastDelegatedSeq) return;
    if (this.delegatedQueue.some((q) => q.seq === msg.seq)) return;
    if (this.delegatedQueue.some((q) => q.seq > msg.seq && q.repo !== msg.repo)) return;
    this.delegatedQueue = this.delegatedQueue
      .filter((q) => q.repo === msg.repo)
      .concat(msg)
      .toSorted((a, b) => a.seq - b.seq);
    this.runDelegatedQueue();
  }
  /** Run the queued delegated messages, in seq order, while this view shows
   *  their repo with no load in flight (a fresh panel / repo switch reloads
   *  branches+commits; the remotes for that repo arrive before them, as
   *  requests are handled in order). Re-tried after each load completes. */
  private runDelegatedQueue() {
    for (;;) {
      const next = this.delegatedQueue[0];
      if (next === undefined || next.repo !== this.currentRepo) return;
      if (this.branchLoadInFlight || this.commitLoadInFlight) return;
      this.delegatedQueue.shift();
      this.lastDelegatedSeq = next.seq;
      // Said before it runs: one that throws has still been tried, and a
      // reload must not bring it round again.
      sendMessage({ command: "delegatedRan", seq: next.seq });
      if (next.command === "runRefBatchAction") this.dispatchRefBatchAction(next);
      else if (next.command === "showBranchCleanup") {
        openCleanupDialog(next.repo, next.payload);
      } else if (next.command === "locateCommit") this.startLocate(next.hash);
      else this.dispatchRefAction(next);
    }
  }

  /** Select `hash` and bring it into view — at once when it is drawn, or once
   *  the host has said where it sits in the graph's `git log` and a page that
   *  deep has landed ({@link continueLocate}). Replaces any locate still under
   *  way: the latest request is what the user is asking for. */
  private startLocate(hash: string) {
    this.locate = null;
    this.locateAfterShowAll = null;
    if (this.commitLookup[hash] !== undefined) {
      this.revealLocatedCommit(hash);
      return;
    }
    this.locate = {
      hash,
      navigation: this.loadToken,
      token: 0,
      paging: false,
      acrossAllBranches: false
    };
    this.requestLocateDepth(this.locate);
  }

  /** Ask the host where the locate's commit sits — in the history on screen,
   *  or, with `acrossAllBranches`, in the one Show All would put there. */
  private requestLocateDepth(locate: NonNullable<typeof this.locate>) {
    locate.token = ++this.locateToken;
    const history = this.historyQuery();
    sendMessage({
      command: "commitLogDepth",
      hash: locate.hash,
      ...history,
      branchNames: locate.acrossAllBranches ? [""] : history.branchNames,
      token: locate.token
    });
  }

  /** The history the graph reads, as the `git log` walks behind Find's branch
   *  index and a locate's depth ask for it. */
  private historyQuery() {
    return {
      repo: this.currentRepo,
      branchNames: this.currentBranches !== null ? this.currentBranches : [""],
      commitOrder: this.gitRepos[this.currentRepo]?.commitOrdering ?? undefined,
      hiddenRemotes: this.gitRepos[this.currentRepo]?.hiddenRemotes ?? []
    };
  }

  /** The host's answer to {@link startLocate}'s question. An answer to a
   *  locate since replaced, or one a navigation has abandoned, is dropped.
   *
   *  A commit the filtered history leaves out is measured once more across
   *  every branch, and only a commit found there is the branch filter's doing:
   *  the filter is then cleared through Show All and the locate starts over on
   *  the history that brings (the maintainer's ruling on #310). Clearing it on
   *  a guess would throw away the user's filter — and, as a navigation, their
   *  loaded commit window — for a commit no filter was hiding. */
  public loadCommitLogDepth(
    hash: string,
    logDepth: number | null,
    token: number,
    status: string | null
  ) {
    const locate = this.locate;
    if (locate === null || locate.token !== token || locate.hash !== hash) return;
    // Recognised as stale before anything is read off it, its failure included:
    // a locate the user has navigated away from has nothing left to report
    // (ADR-0024).
    if (locate.navigation !== this.loadToken) {
      this.locate = null;
      return;
    }
    if (status !== null) {
      this.locate = null;
      raiseAnswerError(l10n.unableToLocateCommit, status);
      return;
    }
    const filtered = this.currentBranches !== null && this.currentBranches.length > 0;
    if (logDepth === null && filtered && !locate.acrossAllBranches) {
      locate.acrossAllBranches = true;
      this.requestLocateDepth(locate);
      return;
    }
    if (locate.acrossAllBranches) {
      this.locate = null;
      if (logDepth === null) {
        sendMessage({ command: "locateCommitNotInGraph", hash });
        return;
      }
      // Show All is the host's: it clears the side-view's highlight with the
      // filter (a direct write), and its empty filter comes back to this view
      // as a navigation, after which the locate resumes
      // ({@link resumeLocateAfterShowAll}).
      this.locateAfterShowAll = {
        hash,
        repo: this.currentRepo,
        arriving: false,
        navigation: null
      };
      sendMessage({ command: "clearBranchFilter", repo: this.currentRepo });
      return;
    }
    locate.logDepth = logDepth;
    this.continueLocate();
  }

  /** A filter pushed by the host, about to reload the graph. The empty one, for
   *  this repository, while a locate waits on Show All is that Show All
   *  arriving: the navigation it starts is the one the locate binds to
   *  ({@link bindLocateAfterShowAll}). */
  private noteFilterForLocate(branches: string[]) {
    const waiting = this.locateAfterShowAll;
    if (waiting === null || waiting.navigation !== null) return;
    waiting.arriving = branches.length === 0 && waiting.repo === this.currentRepo;
  }

  /** Every navigation passes here as it moves {@link loadToken} on. The first
   *  one after a locate asked for Show All either is that Show All — the empty
   *  filter {@link noteFilterForLocate} saw arrive — and the locate binds to
   *  it, or it is something else the user did, and the locate is abandoned with
   *  the loads (ADR-0024). Any navigation after the bound one abandons it too. */
  private bindLocateAfterShowAll() {
    const waiting = this.locateAfterShowAll;
    if (waiting === null) return;
    if (waiting.arriving && waiting.navigation === null) {
      waiting.arriving = false;
      waiting.navigation = this.loadToken;
    } else {
      this.locateAfterShowAll = null;
    }
  }

  /** The host has run Show All, or tried to. Had it changed the filter, the
   *  empty filter would have arrived ahead of this and bound the locate; still
   *  unbound, Show All moved nothing — it failed, or the filter was already
   *  empty where the host keeps it — and no navigation is coming to resume on.
   *  The locate is let go rather than left for some later, unrelated Show All
   *  to revive, and the user is told: they asked from the editor, and would
   *  otherwise see nothing happen. */
  public branchFilterCleared() {
    const waiting = this.locateAfterShowAll;
    if (waiting === null || waiting.navigation !== null) return;
    this.locateAfterShowAll = null;
    sendMessage({
      command: "locateCommitNotInGraph",
      hash: waiting.hash,
      reason: "filterNotCleared"
    });
  }

  /** Start the locate waiting on Show All over, once the reload of the
   *  navigation it bound to has landed with that navigation still current. */
  private resumeLocateAfterShowAll() {
    const waiting = this.locateAfterShowAll;
    if (waiting === null || waiting.navigation !== this.loadToken) return;
    if (this.branchLoadInFlight || this.commitLoadInFlight) return;
    this.locateAfterShowAll = null;
    if (waiting.repo === this.currentRepo) this.startLocate(waiting.hash);
  }

  /** Take the locate's next step, if it has one to take now. Re-tried after
   *  every commit load lands, so a locate that found a load in flight waits for
   *  it rather than being refused: the user asked from the editor and cannot
   *  see the graph's footer, so there is no one to say "try again" to.
   *
   *  The step is planned here, not when the depth arrived — the loaded commit
   *  window and the drawn commits can both move while a load is out, and a
   *  stale plan would set the window back (ADR-0019). */
  private continueLocate() {
    const locate = this.locate;
    if (locate === null || locate.logDepth === undefined || locate.paging) return;
    // A navigation since it began: the commits it was measured against are not
    // the ones on screen any more, and nothing about the new ones was asked.
    if (locate.navigation !== this.loadToken) {
      this.locate = null;
      return;
    }
    const step = planLocate({
      loaded: this.commitLookup[locate.hash] !== undefined,
      logDepth: locate.logDepth,
      maxCommits: this.maxCommits
    });
    if (step.kind === "reveal") {
      this.locate = null;
      this.revealLocatedCommit(locate.hash);
      return;
    }
    if (step.kind === "notInGraph") {
      this.locate = null;
      sendMessage({ command: "locateCommitNotInGraph", hash: locate.hash });
      return;
    }
    if (this.branchLoadInFlight || this.commitLoadInFlight) return;
    locate.paging = true;
    this.maxCommits = step.maxCommits;
    this.saveState();
    // Claimed like a Find step that has to page: the user asked for this load,
    // and the footer it would otherwise speak in may be nowhere near the
    // viewport.
    this.beginBusyLoad();
    const sent = this.requestLoadCommits(true, () => {
      this.endBusyLoad();
      if (this.locate !== locate) return;
      this.locate = null;
      // Abandoned by a navigation, which runs this callback after moving the
      // token on: the page it asked for is not coming.
      if (locate.navigation !== this.loadToken) return;
      if (this.commitLookup[locate.hash] !== undefined) this.revealLocatedCommit(locate.hash);
      // Loaded as deep as it was measured, and still not drawn: the history
      // moved under it.
      else sendMessage({ command: "locateCommitNotInGraph", hash: locate.hash });
    });
    // Unreachable past the guard above, but a dropped request never runs its
    // callback: the claim and the locate would both be left standing.
    if (!sent) {
      this.endBusyLoad();
      this.locate = null;
    }
  }

  /** Select the located commit's row and centre it, blinking it the way
   *  "Locate HEAD" does. Focus is the graph's selection and an open Commit
   *  Details View follows it (ADR-0014), so one already open moves onto the
   *  commit; a closed one stays closed (#310) — this answers "where is it",
   *  not "show me what it changed".
   *
   *  The page moves once. When the view that moves centres its own opening,
   *  the whole move is left to it, as Find leaves it (#256): focus goes over
   *  without the focus path's own nearest-edge scroll, which would otherwise
   *  run first and have the opening move the page a second time — and if the
   *  details never arrive, {@link failCommitDetails} centres the row instead. */
  private revealLocatedCommit(hash: string) {
    const row = this.graphRowByHash(hash);
    if (row === null) {
      sendMessage({ command: "locateCommitNotInGraph", hash });
      return;
    }
    const opensDetails = this.expandedCommit !== null && this.expandedCommit.hash !== hash;
    if (opensDetails && this.config.autoCenterCommitDetailsView) {
      // `focusGraphRow` without its scroll.
      this.graphTabStop.focusInPlace(row);
      this.loadCommitDetails(row);
      this.centreOwedToDetails = hash;
    } else {
      this.focusGraphRow(row);
      if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "center" });
    }
    blinkRow(row);
  }
  /** One handler per delegated action, keyed by the catalogue-derived union —
   *  a new catalogue entry fails compilation here until it is handled, so a
   *  silent no-op cannot be expressed (ADR-0010). Handlers take the display
   *  ref (what the in-graph menu's actions eat); the remote/local split, where
   *  an action has one, comes off the canonical ref's prefix. The head guard
   *  is the host's, applied before the message was ever sent. */
  private readonly refActionHandlers: Record<
    GG.RefAction,
    (ref: string, isRemote: boolean, repo: string) => void
  > = {
    checkout: (ref, isRemote) => this.checkoutBranchAction(ref, isRemote),
    rename: (ref) => this.renameBranchAction(ref),
    delete: (ref, isRemote) =>
      isRemote ? this.deleteRemoteBranchAction(ref) : this.deleteBranchAction(ref),
    merge: (ref) => this.mergeBranchAction(ref),
    // Always the plain rebase, even while the graph has two commits compared
    // (#173). The side-view's own label is a static package.json title and
    // cannot change with the graph's selection, and the gesture that turns the
    // in-graph entry into a range replay — CTRL-comparing two rows — is only
    // visible in the graph. A menu raised where neither the label nor the
    // selection can be seen must do what its label says.
    rebase: (ref) => this.rebaseOnBranchAction(ref),
    fastForward: (ref) => this.fastForwardBranchAction(ref),
    push: (ref) => this.pushBranchAction(ref),
    createArchive: (ref, _isRemote, repo) => sendMessage({ command: "createArchive", repo, ref }),
    createPullRequest: (ref, isRemote) => this.createPullRequestAction(ref, isRemote),
    pull: (ref) => this.pullRemoteBranchAction(ref),
    fetchIntoLocal: (ref) => this.fetchIntoLocalBranchAction(ref),
    deleteRemote: (ref) => this.deleteRemoteBranchAction(ref),
    checkRedundancy: (ref, _isRemote, repo) => requestBranchRedundancy(repo, ref)
  };
  private dispatchRefAction(msg: Pick<GG.ResponseRunRefAction, "action" | "ref" | "repo">) {
    // Only this side knows the remotes, so this one guard cannot move to the host.
    if (REF_ACTION_CATALOGUE[msg.action].needsRemotes && this.remotes.length === 0) return;
    this.refActionHandlers[msg.action](
      displayRef(msg.ref),
      msg.ref.startsWith(REMOTE_PREFIX),
      msg.repo
    );
  }
  /** The batch counterpart of {@link refActionHandlers} — same total-record
   *  guarantee over the delegated batch actions. */
  private readonly refBatchActionHandlers: Record<
    GG.DelegatedBatchAction,
    (targets: string[], skipped: GG.BatchSkipped[]) => void
  > = {
    delete: (targets, skipped) => this.deleteBranchesAction(targets, skipped),
    push: (targets, skipped) => this.pushBranchesAction(targets, skipped),
    fastForward: (targets, skipped) => this.fastForwardBranchesAction(targets, skipped)
  };
  /** Run a batch action delegated by the Branches side-view. The dialogs are
   *  written for the batch rather than replaying a single-branch dialog N times:
   *  one confirmation for the whole set, and — for delete — one force round at
   *  the end instead of a prompt per branch (ADR-0009). */
  private dispatchRefBatchAction(
    msg: Pick<GG.ResponseRunRefBatchAction, "action" | "targets" | "skipped">
  ) {
    // The host reports an empty target set itself, and never sends one.
    if (msg.targets.length === 0) return;
    if (REF_ACTION_CATALOGUE[msg.action].needsRemotes && this.remotes.length === 0) return;
    this.refBatchActionHandlers[msg.action](msg.targets, msg.skipped);
  }
  /** Refs as the bolded, remote-prefix-free names the rest of the dialogs use. */
  private batchRefNames(refs: string[]): string {
    return refs.map((r) => "<b><i>" + escapeHtml(displayRef(r)) + "</i></b>").join(", ");
  }
  /** A batch confirmation body: the count-bearing question, every branch it will
   *  touch, and — never silently — the selected branches it will not. */
  private batchConfirmBody(
    template: string,
    targets: string[],
    skipped: GG.BatchSkipped[]
  ): string {
    const note = (noteTemplate: string, reason: GG.BatchSkipped["reason"]) => {
      const refs = skipped.filter((s) => s.reason === reason).map((s) => s.ref);
      return refs.length === 0
        ? ""
        : "<br><br>" + fillTemplate(noteTemplate, this.batchRefNames(refs));
    };
    return (
      template.replace("{0}", String(targets.length)) +
      "<br>" +
      this.batchRefNames(targets) +
      note(l10n.dialogBatchSkippedCheckedOut, "checkedOut") +
      note(l10n.dialogBatchSkippedCheckedOutElsewhere, "checkedOutElsewhere") +
      note(l10n.dialogBatchSkippedRemote, "remote")
    );
  }
  /** The {@link BatchSpec} for `action`. A table looked up by the action rather
   *  than a switch over it: a switch cannot narrow a generic `K`, and the
   *  lookup is what lets each entry's `send` and `failureNote` see their own
   *  action's params and results. */
  private batchSpec<K extends BatchActionKind>(action: K): BatchSpec<K> {
    const specs: { [A in BatchActionKind]: BatchSpec<A> } = {
      deleteBranches: {
        send: (refs, round, p) => {
          sendMessage({
            command: "deleteBranches",
            repo: p.repo,
            refs,
            // The retry round exists to force what round 1 could not delete.
            forceDelete: round === 2 || p.forceDelete,
            deleteOnRemotes: p.deleteOnRemotes
          });
        },
        running: l10n.deletingBranches,
        errorTitle: l10n.unableToDeleteBranch,
        retryBody: (refs) =>
          l10n.dialogDeleteBatchForceConfirm.replace("{0}", String(refs.length)) +
          "<br>" +
          this.batchRefNames(refs),
        // Which worktree has each refused branch checked out, as a single
        // delete names it (#507): the host judged it from the worktree list,
        // so git's line above is never read for it.
        failureNote: (failed) => {
          const held = failed.flatMap((r) =>
            r.checkedOutElsewhere === null
              ? []
              : [
                  escapeHtml(displayRef(r.ref)) +
                    ": " +
                    fillTemplate(
                      l10n.dialogBranchCheckedOutElsewhere,
                      "<b>" + escapeHtml(r.checkedOutElsewhere.worktreePath) + "</b>"
                    )
                ]
          );
          return held.length === 0 ? null : held.join("<br>");
        }
      },
      pushBranches: {
        send: (refs, _round, p) => {
          sendMessage({
            command: "pushBranches",
            repo: p.repo,
            branchNames: refs,
            remotes: p.remotes,
            forceMode: p.forceMode
          });
        },
        running: l10n.pushingBranch,
        errorTitle: l10n.unableToPushBranch,
        // Each kind of lease refusal is explained once for the whole batch, like
        // a single push explains it (ADR-0025). Each ref keeps git's own line;
        // no force round is offered.
        failureNote: (failed) => {
          return leaseRefusalNote({
            remoteUpdatedSinceCheckout: failed.some((r) => r.remoteUpdatedSinceCheckout),
            staleInfoRefs: failed.flatMap((r) => r.staleInfoRefs)
          });
        }
      },
      fastForwardBranches: {
        send: (refs, _round, p) => {
          sendMessage({ command: "fastForwardBranches", repo: p.repo, branchNames: refs });
        },
        running: l10n.fastForwardingBranches,
        errorTitle: l10n.unableToFastForward
      }
    };
    return specs[action];
  }
  /** Start one batch run and execute its first command. The action tag feeds
   *  the run and the command executor from the one argument, so the two can
   *  never drift apart.
   *
   *  `repo` rides in the run's echoed `params` rather than being read at send
   *  time, because a run outlives two waits: the host round-trip for round 1,
   *  and the retry confirmation between the rounds. `params` exists for exactly
   *  this — "no adapter state has to survive between rounds" — and the
   *  repository is adapter state that must (ADR-0019, and see
   *  {@link confirmForRepo} for why it is carried rather than re-read).
   *
   *  There is deliberately no guard here for "a retry offer is still on
   *  screen", though `BatchRun.start` treating a standing `offeringRetry` as an
   *  ended run would otherwise make one look necessary — the reachability the
   *  guard would answer is the reason #127 and #141 were raised, and it was
   *  real as a *gesture*: the context menu sat above the dialog and stayed
   *  clickable, and background controls stayed tabbable behind it, so the user
   *  could reach for a second batch with the offer in front of them. Both doors
   *  are shut now (#218, #141); the argument below never rested on them.
   *  What they cannot do is arrive *here* that way. Every caller below is
   *  inside a dialog's own action callback, because ADR-0009 sends exactly the
   *  batch actions that ask through the webview, so each one raises its
   *  question first — and raising it is what writes over the offer and
   *  abandons the run (see {@link abandonBatchRun}). By the time a start is
   *  reached the offer is gone and the run really is over, which is the state
   *  `BatchRun.start` then reads. A guard here would never fire. */
  private startBatchRun<K extends BatchActionKind>(
    action: K,
    repo: string,
    targets: string[],
    options: Pick<BatchRunOptions<BatchActionTypes, K>, "retryWhen"> & {
      params: BatchActionParams<K>;
    }
  ) {
    // A run whose offer was never answered is over (`BatchRun.start`), and so
    // is its claim on the next summary.
    if (!this.batchRun.isAwaitingResults()) this.deleteRunEnded = null;
    this.runBatchCommand(
      this.batchRun.start(targets, { ...options, action, params: { ...options.params, repo } }),
      action
    );
  }
  /** Execute one BatchRun command, re-entering as the retry dialog resolves.
   *  All round state lives in the run; this only performs its side effects. */
  private runBatchCommand<K extends BatchActionKind>(
    command: BatchRunCommand<BatchActionTypes, K>,
    action: K
  ) {
    const spec = this.batchSpec(action);
    switch (command.kind) {
      case "send":
        spec.send(command.refs, command.round, command.params);
        if (action === "deleteBranches") showDeleteProgressDialog(command.refs);
        else showActionRunningDialog(spec.running);
        break;
      case "offerRetry":
        // An offer cannot wait behind a dialog of the user's the way a report
        // can (#243): the run would sit in `offeringRetry` with no question on
        // screen, and the next batch's `start` reads exactly that as a run
        // already over. So it is given up on arrival — the run abandoned, and
        // what round 1 did owed like any abandoned run's summary.
        if (usersDialogStands()) {
          this.abandonBatchRun();
          break;
        }
        // No repo capture here: the run already carries the one its first round
        // was started for, and hands it back on the retry round's `send`.
        showConfirmationDialog(
          // `#batchRetryOffer` marks this dialog as an unanswered retry offer,
          // the way `#actionRunning` marks a progress dialog. It is a mark in
          // the dialog's own markup rather than a flag beside it because that
          // is what makes it un-stale-able: `showDialog` and `hideDialog` both
          // destroy it by destroying the dialog, so it is present exactly while
          // the question is on screen with neither answer given.
          '<span id="batchRetryOffer">' + (spec.retryBody?.(command.refs) ?? "") + "</span>",
          () => this.runBatchCommand(this.batchRun.onRetryConfirmed(action), action),
          null,
          // Declining the retry round still ends a batch that did real work, so
          // report what the first round managed rather than closing in silence.
          // Only the user declines, though: an offer the system took away was
          // answered by nobody, which is an abandoned run and owes its summary
          // rather than raising it into the slot just emptied (#134).
          (reason) => {
            if (reason === "system") this.abandonBatchRun();
            else this.runBatchCommand(this.batchRun.onRetryDeclined(action), action);
          }
        );
        break;
      case "summarise":
        if (!this.handOverDeleteResults(command.results)) {
          this.reportBatchResults(command.results, spec);
        }
        break;
      case "busy":
        showErrorDialog(l10n.dialogBatchBusy, null, null);
        break;
      case "none":
        break;
    }
  }
  /** Feed a batch action's response to the run in flight. */
  public handleBatchActionResponse<K extends BatchActionKind>(
    action: K,
    results: BatchResultOf<K>[]
  ) {
    this.runBatchCommand(this.batchRun.onResults(results, action), action);
  }
  /** End the run whose retry offer has just been taken away, and keep what
   *  its first round did until there is a screen to say it on.
   *
   *  Called from {@link showDialog} whenever a dialog is raised over a standing
   *  `#batchRetryOffer`, and from the offer's own dismissal hook when the
   *  system rather than the user closed it (#134). A third caller is the offer
   *  that never reached the screen: it arrived over a dialog of the user's, and
   *  could not wait there (`runBatchCommand`, #243). The offer's two answers
   *  both close it themselves, so arriving here means neither was given and
   *  nobody is going to give one.
   *  Without this the run holds the single in-flight slot for the life of the
   *  panel (`BatchRun.start`'s backstop then catches it, but only by dropping
   *  these results on the floor).
   *
   *  The summary is *owed*, not shown. The dialog arriving over the offer (or
   *  standing where the offer would have gone) keeps the screen, because the
   *  route this exists for is `runDelegatedQueue`, which has already taken
   *  its delegated action off `delegatedQueue` before
   *  dispatching it — writing over that confirmation would lose a request the
   *  user made outright, the same harm this ticket is about pointed the other
   *  way. But a summary shown into a slot that is about to be overwritten is a
   *  summary nobody reads, which is the silent drop this exists to prevent. So
   *  it waits in {@link owedDialogs}, which raises it at the first moment the
   *  slot is free — behind any summary an earlier abandoned run is still owed
   *  (#253). Only *why* each ref failed waits — the refresh below happens now,
   *  because the graph is worth putting right at the moment the run ends, and
   *  it can show which branches went but never why the rest stayed.
   *
   *  If the panel never frees the slot the summary is never shown, and it does
   *  not survive a reload. That is the accepted floor: the run is already
   *  ended, the graph was already refreshed, and what is lost is the reason
   *  each remaining ref failed — the same thing that was lost unconditionally
   *  before, now only in the case where the user never closes another dialog. */
  public abandonBatchRun() {
    const command = this.batchRun.abandon();
    // `none` is the ordinary case, not a defensive one: the offer's markup is
    // still up while its own summary is raised, so this re-enters once.
    if (command.kind !== "summarise") return;
    if (this.handOverDeleteResults(command.results)) return;
    oweDialog(() => this.reportBatchResults(command.results, this.batchSpec(command.action)));
    this.refresh(false);
  }
  /** Delete `refs` of `repo` with no question in front: the desktop's worktree
   *  cleanup asked it in its own dialog (#759, ADR-0017), and shows the results
   *  in its own summary, so `ended` hears them instead of the graph's summary
   *  dialog. Safe deletes first; what git refuses as not fully merged is still
   *  offered the force round. `ended` hears null when nothing was sent, another
   *  batch being under way. */
  public deleteConfirmedBranches(
    repo: string,
    refs: string[],
    ended: (results: BatchDeleteResult[] | null) => void
  ) {
    if (this.batchRun.isAwaitingResults()) {
      ended(null);
      return;
    }
    // No question of this batch's own takes a standing force offer off the
    // screen first, as other batches' do (`startBatchRun`): end that run here,
    // or `start` drops what its first round did unsaid.
    this.abandonBatchRun();
    this.startCleanupDelete(repo, refs, { forceDelete: false, deleteOnRemotes: false });
    this.deleteRunEnded = ended;
  }
  /** Hand the delete run just ended to whoever {@link deleteConfirmedBranches}
   *  was asked by; false when the graph is to say it itself. */
  private handOverDeleteResults(results: BatchRefResult[]): boolean {
    const ended = this.deleteRunEnded;
    if (ended === null) return false;
    this.deleteRunEnded = null;
    if (document.getElementById("actionRunning") !== null) dismissDialog("system");
    this.refresh(true, true);
    ended(results as BatchDeleteResult[]);
    return true;
  }
  private deleteBranchesAction(targets: string[], skipped: GG.BatchSkipped[]) {
    const inputs: DialogInput[] = [
      {
        type: "checkbox",
        name: l10n.dialogDeleteForceDelete,
        value: this.config.dialogDeleteBranchForceDelete
      }
    ];
    // Only worth offering when there is a remote to delete on.
    if (this.remotes.length > 0) {
      inputs.push({ type: "checkbox", name: l10n.dialogDeleteOnRemotes, value: false });
    }
    // No remember key: a batch delete is confirmed from scratch every time.
    showFormDialog(
      this.batchConfirmBody(l10n.dialogDeleteBatchConfirm, targets, skipped),
      inputs,
      l10n.deleteBranches,
      this.forRepo((repo, values: string[]) =>
        this.startBatchRun("deleteBranches", repo, targets, {
          // A classification the host makes more reliably than us: a refusal
          // a force round can fix.
          retryWhen: (r) => r.notFullyMerged,
          params: {
            forceDelete: values[0] === "checked",
            deleteOnRemotes: inputs.length > 1 && values[1] === "checked"
          }
        })
      ),
      null
    );
  }
  /** The cleanup dialog's own confirmation is the only one (ADR-0017), so it
   *  starts the run directly — but through the same `BatchRun` and the same
   *  `deleteBranches` request as the side-view's batch delete, force round and
   *  summary included. Only the question in front of it differs. */
  public startCleanupDelete(
    repo: string,
    refs: string[],
    params: { forceDelete: boolean; deleteOnRemotes: boolean }
  ) {
    // The dialog carries the repo its candidates were computed for, and the
    // delete goes to that one — the shape every confirmation uses, see
    // {@link confirmForRepo}. This used to refuse instead, which left "pressed
    // Delete, nothing happened" whenever the host had posted `setRepo` in the
    // meantime.
    this.startBatchRun("deleteBranches", repo, refs, {
      retryWhen: (r) => r.notFullyMerged,
      params
    });
  }
  /** Read by the cleanup dialog for its one delete option's default. */
  public dialogDeleteBranchForceDelete(): boolean {
    return this.config.dialogDeleteBranchForceDelete;
  }
  private pushBranchesAction(targets: string[], skipped: GG.BatchSkipped[]) {
    // No remember key: a force mode remembered from a single push must not
    // silently apply to a batch, where it would rewrite several branches at once.
    this.showPushForm(
      {
        oneRemote: this.batchConfirmBody(l10n.dialogPushBatchConfirm, targets, skipped),
        manyRemotes: this.batchConfirmBody(l10n.dialogPushBatchSelectRemote, targets, skipped)
      },
      (repo, remotes, forceMode) => {
        this.startBatchRun("pushBranches", repo, targets, {
          params: { remotes, forceMode }
        });
      }
    );
  }
  private fastForwardBranchesAction(targets: string[], skipped: GG.BatchSkipped[]) {
    this.confirmForRepo(
      this.batchConfirmBody(l10n.dialogFastForwardBatchConfirm, targets, skipped),
      (repo) => this.startBatchRun("fastForwardBranches", repo, targets, { params: {} }),
      null
    );
  }
  /** Summarise a finished batch. Failures are collected into one dialog listing
   *  each ref and its git error — one dialog per failed ref would punish exactly
   *  the case the batch exists to make cheap. The spec's `failureNote`, if any,
   *  goes once beneath the list. */
  public reportBatchResults<K extends BatchActionKind>(
    results: BatchResultOf<K>[],
    spec: Pick<BatchSpec<K>, "errorTitle" | "failureNote">
  ) {
    const failed = results.filter((r) => r.status !== null);
    if (failed.length === 0) {
      this.refresh(true, true); // keep the scroll position, as single actions do
      return;
    }
    // The results are the host's answer, and may land after the user has
    // dismissed the progress dialog and opened something else (#243).
    raiseAnswerDialog(() =>
      showErrorDialog(
        spec.errorTitle +
          "<br>" +
          fillTemplate(
            l10n.dialogBatchResult,
            String(results.length - failed.length),
            String(failed.length)
          ),
        failed.map((r) => displayRef(r.ref) + ": " + r.status).join("\n"),
        null,
        () => this.refresh(false),
        spec.failureNote?.(failed) ?? null
      )
    );
  }
  /** Display label for the checked-out branch in dialogs: its actual name when
   *  on a branch, or the generic "current branch" wording when detached. */
  private currentBranchLabel(): string {
    return branchLabel(this.gitBranchHead);
  }

  /* Binding a dialog's premises to the moment of consent — ADR-0019 */

  /** The loaded commit a stash selector currently points at, if any.
   *
   *  One lookup for both readers of it, because they are two halves of the same
   *  fact: the rename dialog pre-fills from this node's message, and every
   *  stash dialog carries this node's hash across the wait as the premise its
   *  `stash@{n}` stands on ({@link forStash}). Two copies would let the second
   *  reader drift off what the first one meant by "this stash". */
  private stashNodeFor(selector: string): GitCommitNode | undefined {
    return this.commits.find((c) => c.refs.some((r) => r.type === "stash" && r.name === selector));
  }

  /**
   * Open a confirmation whose deferred half acts on the repository the question
   * was *about*, rather than on whichever repository is current by the time it
   * is answered.
   *
   * `currentRepo` can move underneath an open dialog: the host posts `setRepo`
   * when the native Source Control view's focused repo changes, and that
   * dismisses nothing. A callback that reads `this.currentRepo` after the user
   * has answered is therefore reading a fact younger than the consent it acts
   * on — ADR-0019's "the guard and the state change must not have a wait
   * between them", seen from the other side: the reading has to be taken where
   * the consent was given, and carried across the wait.
   *
   * Sending to the captured repo rather than refusing is deliberate. The user
   * agreed to act on repo A, the dialog's own wording described A, and the
   * switch was not their doing; doing A is what honours the answer. Refusing
   * would leave "pressed Yes, nothing happened" — the half-done state the same
   * ADR rules out.
   *
   * Every confirmation whose action carries a repo goes through here, or
   * through one of the `for…` captures below that it shares, so the next
   * reader finds one shape rather than a captured one and a refusing one side
   * by side. A bare `showConfirmationDialog` whose action carries a repo holds
   * one bound somewhere else — most often by the dialog it follows — and says
   * so where it stands.
   */
  private confirmForRepo(
    message: string,
    confirmed: (repo: string) => void,
    sourceElem: HTMLElement | null
  ) {
    showConfirmationDialog(message, this.forRepo(confirmed), sourceElem);
  }

  /**
   * The same, for the actions git aims at HEAD — pull, and the two rebases that
   * replay onto the current branch, then drop and revert ({@link forRepoAndHead}
   * is the twin for forms). Most of their dialogs name the checked-out branch
   * ({@link currentBranchLabel}), but the command carries no branch at all, so a
   * `git checkout` in the terminal — reaching the webview through the file
   * watcher, mid-dialog — silently repoints the whole action.
   *
   * These cannot use the capture above: you cannot pull into, or rebase, a
   * branch that is not checked out. Refusing is the only faithful answer, so it
   * has to be a refusal the user can *see* — the precedent is
   * `dialogBatchBusy`, an error dialog raised when state moved under an action.
   * A silent return here would be indistinguishable from a dead button, on an
   * action whose damage is history-rewriting.
   */
  private confirmForRepoAndHead(
    message: string,
    confirmed: (repo: string) => void,
    sourceElem: HTMLElement | null
  ) {
    showConfirmationDialog(message, this.forRepoAndHead(confirmed), sourceElem);
  }

  /** {@link confirmForRepo}'s capture, for the dialogs that answer with
   *  something — a form's values, a select's choice. Call it where the dialog
   *  opens and hand what it returns to the dialog as its callback: the repo is
   *  read then, and passed in front of the answer once there is one. */
  private forRepo<A extends unknown[]>(
    actioned: (repo: string, ...answer: A) => void
  ): (...answer: A) => void {
    const repo = this.currentRepo!;
    return (...answer) => actioned(repo, ...answer);
  }

  /** {@link confirmForRepoAndHead}'s refusal, for the dialogs that answer with
   *  something: merge, reset, cherry-pick and revert all write onto whatever
   *  HEAD is when git runs, while their question was asked about the branch
   *  checked out when it opened. */
  private forRepoAndHead<A extends unknown[]>(
    actioned: (repo: string, ...answer: A) => void
  ): (...answer: A) => void {
    const head = this.gitBranchHead;
    return this.forRepo((repo, ...answer: A) => {
      // The repo is checked *first*, and a repo that moved is itself a
      // refusal. `gitBranchHead` is one scalar for whichever repo is on
      // screen, not a per-repo fact: once the host has switched repos and the
      // new branch list has landed, it is another repository's answer, and it
      // agrees or disagrees with `head` by coincidence. Two repos both on
      // `main` would let this through having verified nothing at all.
      //
      // So this is the same rule as {@link branchPointsAt}: what cannot be
      // shown to still hold has not been shown to still hold. It is also why
      // these sites do not follow `confirmForRepo`'s "send it to the captured
      // repo anyway" — that answer needs a premise about the captured repo,
      // and a repo switch is exactly what takes it away.
      if (this.currentRepo !== repo || this.gitBranchHead !== head) {
        showErrorDialog(fillTemplate(l10n.dialogHeadMoved, branchLabel(head)), null, null);
        return;
      }
      actioned(repo, ...answer);
    });
  }

  /**
   * The capture for a dialog about one stash, whose selector `stash@{n}` is a
   * position on the stack rather than a name: any `git stash push` — the
   * terminal, the SCM view, a `pull --autostash` — pushes onto the top and
   * renumbers everything below it. So the number the user is agreeing to stops
   * naming this stash the moment another one lands. What it pointed at is
   * bound here, with the repo, and re-read on the far side: the premise is not
   * the number, it is what the number pointed at.
   *
   * Refused out loud, and not redirected at the captured stash. Redirecting is
   * *possible* — the captured hash could be looked back up to whatever
   * `stash@{m}` it wears now — and it is still the wrong answer: the number in
   * the dialog is the whole of what it said, so acting on a different one acts
   * on something the user was never shown. A drop leaves no ref behind and a
   * pop applies someone else's work before dropping it, so this is
   * {@link confirmForRepoAndHead}'s case rather than `confirmForRepo`'s — fail
   * safe, and say so.
   *
   * The bound hash also goes out as the action's `expectedHash`, for the
   * host's own check (`StashTarget`, {@link handleStashResponse}).
   */
  private forStash<A extends unknown[]>(
    selector: string,
    actioned: (repo: string, expectedHash: string, ...answer: A) => void
  ): (...answer: A) => void {
    // Always set for a drawn row — the menu was opened on one this lookup's
    // own list drew. Should it ever not be, refuse rather than send no hash.
    const stashHash = this.stashNodeFor(selector)?.hash;
    return this.forRepo((repo, ...answer: A) => {
      if (stashHash === undefined || this.stashNodeFor(selector)?.hash !== stashHash) {
        showErrorDialog(fillTemplate(l10n.dialogStashMoved, escapeHtml(selector)), null, null);
        return;
      }
      actioned(repo, stashHash, ...answer);
    });
  }

  /**
   * Whether `remotes` — names a form showed when it opened — can still be
   * pushed to in `repo`, re-taken at the moment of consent. A refusal is shown
   * here, and false returned for the caller to stop on.
   *
   * The names are carried rather than positions in `this.remotes`, because a
   * `git remote add` / `remove` in the terminal reorders that list under an
   * open form, and a tick read back by position lands on another remote. A
   * name that has gone refuses the *whole* push and says which one: the user
   * agreed to a set, and pushing to what is left of it is a push nobody agreed
   * to.
   *
   * A repo that moved is a refusal too, and for {@link confirmForRepoAndHead}'s
   * reason: `this.remotes` describes only the repo on screen, so once that is
   * another repo, whether the names still exist in the captured one cannot be
   * shown — and what cannot be shown to still hold has not been shown to.
   */
  private remotesStillThereOrRefuse(repo: string, remotes: string[]): boolean {
    if (this.currentRepo !== repo) {
      showErrorDialog(l10n.dialogPushRepoMoved, null, null);
      return false;
    }
    const gone = remotes.find((remote) => !this.remotes.includes(remote));
    if (gone !== undefined) {
      showErrorDialog(fillTemplate(l10n.dialogPushRemoteGone, escapeHtml(gone)), null, null);
      return false;
    }
    return true;
  }
  /** Merge `branchName` (a local or remote branch) into the current branch,
   *  prompting for the no-fast-forward / squash / no-commit options. */
  private mergeBranchAction(branchName: string) {
    showFormDialog(
      fillTemplate(
        l10n.dialogMergeConfirm,
        "<b><i>" + escapeHtml(branchName) + "</i></b>",
        this.currentBranchLabel()
      ) + conflictPredictionPlaceholder(this.currentRepo!, branchName),
      [
        {
          type: "checkbox",
          name: l10n.dialogMergeNoFastForward,
          value: this.config.dialogMergeNoFastForward,
          remember: true
        },
        {
          type: "checkbox",
          name: l10n.dialogMergeSquash,
          value: this.config.dialogMergeSquash,
          remember: true
        },
        { type: "checkbox", name: l10n.dialogMergeNoCommit, value: false, remember: true }
      ],
      l10n.dialogYesMerge,
      this.forRepoAndHead((repo, values: string[]) => {
        sendMessage({
          command: "mergeBranch",
          repo,
          branchName,
          createNewCommit: values[0] === "checked",
          squash: values[1] === "checked",
          noCommit: values[2] === "checked"
        });
      }),
      null,
      "merge"
    );
  }
  /** Push a local branch to a remote. Pushes directly when a single remote
   *  exists, otherwise prompts which remote to push to. Only invoked when at
   *  least one remote is configured. */
  /** Preferred default remote to push to: the repo's configured
   *  remote.pushDefault when it is one of the available remotes, otherwise
   *  "origin" if present, else the first remote. */
  private defaultPushRemote(): string {
    if (this.pushDefault !== null && this.remotes.includes(this.pushDefault)) {
      return this.pushDefault;
    }
    return this.remotes.includes("origin") ? "origin" : this.remotes[0];
  }
  /** The push forms' force-mode select. `remember` is false for the batch,
   *  where a force mode remembered from a single push must not silently apply
   *  to several branches at once. */
  private pushForceInput(remember: boolean): DialogSelectInput {
    return {
      type: "select",
      name: l10n.dialogPushForce,
      default: "normal",
      options: [
        { name: l10n.dialogPushForceNone, value: "normal" },
        { name: l10n.dialogPushForceForce, value: "force" },
        { name: l10n.dialogPushForceLease, value: "forceWithLease" }
      ],
      remember
    };
  }
  /**
   * The push forms' remote ticks, one per remote, the push-default one alone
   * pre-ticked and none remembered, and which remotes a form's tick values
   * pick. A lone remote gets no tick: it is the only destination there is.
   *
   * The remote names are taken now, as the form opens, and the ticks read back
   * against them rather than `this.remotes` as it stands at consent. A checkbox
   * label is HTML to the form, and a remote's name is not ours to trust — git
   * allows `<`, `&` and `"` in one — so it is escaped here, where it is known
   * to be a name, rather than in the form, whose other labels are l10n strings
   * that may carry markup on purpose.
   */
  private pushRemoteTicks(): {
    inputs: DialogInput[];
    ticked: (tickValues: string[]) => string[];
  } {
    const remotes = [...this.remotes];
    if (remotes.length === 1) return { inputs: [], ticked: () => remotes };
    return {
      inputs: remotes.map((r) => ({
        type: "checkbox",
        name: escapeHtml(r),
        value: r === this.defaultPushRemote()
      })),
      ticked: (tickValues) => remotes.filter((_, i) => tickValues[i] === "checked")
    };
  }
  /**
   * `push`, called only with what a push form showed: the repo it opened on
   * and the remote names it listed, checked at consent by
   * {@link remotesStillThereOrRefuse}. Unticking every remote asks for
   * nothing, so that answer calls nothing.
   */
  private pushSender(
    push: (
      repo: string,
      remotes: string[],
      forceMode: ActionPayload<"pushBranch">["forceMode"],
      targetBranch: ActionPayload<"pushBranch">["targetBranch"]
    ) => void
  ) {
    return this.forRepo(
      (
        repo,
        chosen: string[],
        forceMode: string,
        targetBranch: ActionPayload<"pushBranch">["targetBranch"]
      ) => {
        if (chosen.length === 0) return;
        if (!this.remotesStillThereOrRefuse(repo, chosen)) return;
        push(repo, chosen, toPushForceMode(forceMode), targetBranch);
      }
    );
  }
  /**
   * The batch push form: the remote ticks when there is more than one remote,
   * then the force-mode select, nothing remembered. `bodies` picks the
   * wording for each of those two shapes. No advanced section: several
   * branches cannot share one target name.
   */
  private showPushForm(
    bodies: { oneRemote: string; manyRemotes: string },
    push: (
      repo: string,
      remotes: string[],
      forceMode: ActionPayload<"pushBranch">["forceMode"]
    ) => void
  ) {
    const send = this.pushSender(push);
    const ticks = this.pushRemoteTicks();
    showFormDialog(
      ticks.inputs.length === 0 ? bodies.oneRemote : bodies.manyRemotes,
      [...ticks.inputs, this.pushForceInput(false)],
      l10n.pushBranch,
      (values) => send(ticks.ticked(values), values[ticks.inputs.length], undefined),
      null
    );
  }
  /**
   * Push one local branch. The form asks only for the force mode — the one
   * choice "Remember my choice" keeps — and folds the destination under
   * "Advanced" (#17): the remote ticks, the push-default remote alone ticked,
   * then the target branch, the source's own name to start with, and the
   * preview of every `<source> → <remote>/<target>` the push would update
   * (#304). Folding only hides them, and left as they start they push where
   * the form always did, the same message and the same `git push` as before
   * the section existed: a target still named like the source sends no
   * `targetBranch` at all.
   */
  private pushBranchAction(branchName: string) {
    const boldName = "<b><i>" + escapeHtml(branchName) + "</i></b>";
    const send = this.pushSender((repo, remotes, forceMode, targetBranch) => {
      sendMessage({
        command: "pushBranch",
        repo,
        branchName,
        remotes,
        forceMode,
        ...(targetBranch !== undefined ? { targetBranch } : {})
      });
      showActionRunningDialog(l10n.pushingBranch);
    });
    const ticks = this.pushRemoteTicks();
    // Where an answer of the form pushes, read off the advanced section's
    // values: the ticks, then the target. The push and its preview both read
    // the form through this, so the preview cannot name a destination the push
    // would not use, nor miss one it would.
    const destinations = (advancedValues: string[]) => {
      const target = advancedValues[ticks.inputs.length];
      return {
        remotes: ticks.ticked(advancedValues),
        targetBranch: target === branchName ? undefined : target
      };
    };
    showFormDialog(
      fillTemplate(l10n.dialogPushBranchConfirm, boldName),
      [this.pushForceInput(true)],
      l10n.pushBranch,
      (values, advancedValues) => {
        const to = destinations(advancedValues);
        send(to.remotes, values[0], to.targetBranch);
      },
      null,
      "pushBranchForce",
      {
        summary: l10n.dialogPushBranchAdvanced,
        inputs: [
          ...ticks.inputs,
          { type: "text-ref", name: l10n.dialogPushBranchTarget, default: branchName }
        ]
      },
      (_, advancedValues) => {
        const to = destinations(advancedValues);
        return pushPreviewHtml(branchName, to.remotes, to.targetBranch ?? branchName);
      }
    );
  }
  /** Push a tag to a remote. Confirms when a single remote exists, otherwise
   *  prompts which remote to push to. Only invoked when a remote is configured. */
  private pushTagAction(tagName: string) {
    // Only what the dialog showed is pushed: the remote names it listed, by
    // name, in the repo it opened on ({@link remotesStillThereOrRefuse}). The empty
    // check stays silent — reaching it means the user unticked every remote
    // and asked for nothing — while a remote that has gone is a refusal of
    // something they did ask for, and is said out loud.
    const push = (repo: string, remotes: string[]) => {
      if (remotes.length === 0) return;
      if (!this.remotesStillThereOrRefuse(repo, remotes)) return;
      sendMessage({ command: "pushTag", repo, tagName, remotes });
      showActionRunningDialog(l10n.pushingTag);
    };
    // `repo` is the one the first question was about: the warning below, when
    // there is one, and otherwise this one. Whichever repo the remotes listed
    // here belong to, a moved repo refuses at the far end, in `push`.
    const chooseRemoteAndPush = (repo: string) => {
      const remotes = [...this.remotes];
      if (remotes.length === 1) {
        showConfirmationDialog(
          fillTemplate(l10n.dialogPushTagConfirm, "<b><i>" + escapeHtml(tagName) + "</i></b>"),
          () => push(repo, remotes),
          null
        );
      } else {
        // One checkbox per remote so the tag can be pushed to several.
        const remoteInputs: DialogInput[] = remotes.map((r) => ({
          type: "checkbox",
          name: r,
          value: r === this.defaultPushRemote()
        }));
        showFormDialog(
          fillTemplate(l10n.dialogPushTagSelectRemote, "<b><i>" + escapeHtml(tagName) + "</i></b>"),
          remoteInputs,
          l10n.pushTag,
          (values) =>
            push(
              repo,
              remotes.filter((_, i) => values[i] === "checked")
            ),
          null
        );
      }
    };
    // Warn first if the tagged commit isn't on any remote branch — pushing the
    // tag would publish a commit that isn't otherwise reachable on the remote.
    if (this.tagCommitOnRemote(tagName)) {
      chooseRemoteAndPush(this.currentRepo!);
    } else {
      showConfirmationDialog(
        fillTemplate(l10n.dialogPushTagNotOnRemote, "<b><i>" + escapeHtml(tagName) + "</i></b>"),
        this.forRepo(chooseRemoteAndPush),
        null
      );
    }
  }
  /**
   * Wires up column resizing on the freshly-rendered header row, and sizes the
   * graph column to the graph.
   *
   * Returns that sizing as a write to be run later rather than doing it here.
   * The auto-laid-out branch has to *measure* the column before it can size it,
   * and that measurement is the redraw's first layout — unavoidable, the table
   * has just entered the document. Doing the write here, though, dirtied layout
   * again before `renderGraph` measured the two heights it derives `grid.y`
   * from, so the browser laid every row out a second time.
   *
   * Holding it back changes what those two heights are only if they depend on
   * it, and they do not. Measured rather than argued, at 3000 rows and in both
   * label-alignment modes: with the padding and without it, `#tableColHeaders`
   * is 31px and the table body 36031px.
   *
   * Worth knowing *why*, because the obvious reason is wrong. `padding` is a
   * shorthand, so this write also zeroes the cell's vertical padding and the
   * cell genuinely changes height (30px to 18px). The row does not: its height
   * comes from the description header, which keeps its 6px and is the taller
   * cell either way. Nor does an expanded Commit Details View, whose row height
   * is fixed in CSS and whose panels are absolutely positioned — that row is
   * the one place cells are not `nowrap`. See {@link render}.
   */
  private makeTableResizable(): () => void {
    // The headers are read from the graph's own header row, for the reason the
    // handles below are bound within `#commitTable`: a `.tableColHeader` ahead
    // of the table anywhere in the page would otherwise be `cols[0]`, take a
    // pair of handles, and be sized as the graph column (#166).
    let colHeadersElem = document.getElementById("tableColHeaders")!,
      cols = <HTMLCollectionOf<HTMLElement>>colHeadersElem.getElementsByClassName("tableColHeader");
    // `?.`, because this runs on a redraw and a redraw does not imply a
    // repository: a panel the host could offer no live repo to keeps the graph
    // it had on screen ({@link refresh} does not blank), and there is then no
    // state to read widths from. Unguarded this threw here — inside
    // `renderTable`, *after* `innerHTML` had already been replaced — so the
    // rows were on screen with none of the listeners below this line attached,
    // and clicking one did nothing at all.
    let columnWidths = this.gitRepos[this.currentRepo]?.columnWidths ?? null,
      mouseX = -1,
      col = -1,
      colRight = -1;
    // A negative width is what the first drag stored for a hidden column before
    // #261: there is nothing to apply, so lay the table out afresh, and the next
    // drag measures every column again.
    if (columnWidths?.some((width) => width < 0)) columnWidths = null;
    // The handles pair each column with its nearest *displayed* neighbour. A
    // hidden column has no edge on screen, and resizing it from a visible one's
    // would change a width nobody can see (#261).
    const visibleCols = Array.from(cols, (_, i) => i).filter(
      (i) => !cols[i].classList.contains("hidden")
    );

    const makeTableFixedLayout = () => {
      if (columnWidths !== null) {
        cols[0].style.width = columnWidths[0] + "px";
        cols[0].style.padding = "";
        cols[2].style.width = columnWidths[1] + "px";
        cols[3].style.width = columnWidths[2] + "px";
        cols[4].style.width = columnWidths[3] + "px";
        this.tableElem.className = "fixedLayout";
        this.graph.limitMaxWidth(columnWidths[0] + 16);
      }
    };
    const stopResizing = () => {
      if (col === -1 || columnWidths === null) return;
      // The drag ends either way — releasing the mouse must always put the
      // header back — and only the persistence depends on there being a repo
      // to persist against.
      col = -1;
      colRight = -1;
      mouseX = -1;
      colHeadersElem.classList.remove("resizing");
      const repoState = this.gitRepos[this.currentRepo];
      if (repoState === undefined) return;
      repoState.columnWidths = columnWidths;
      sendMessage({
        command: "saveRepoState",
        repo: this.currentRepo,
        state: repoState
      });
    };

    // An edge's `data-col` is the column on its left; the one on its right is
    // the next displayed column, looked up when the drag starts.
    visibleCols.forEach((i, k) => {
      cols[i].innerHTML +=
        (k > 0
          ? '<span class="resizeCol left" data-col="' + visibleCols[k - 1] + '"></span>'
          : "") +
        (k < visibleCols.length - 1
          ? '<span class="resizeCol right" data-col="' + i + '"></span>'
          : "");
    });
    let applyGraphColumnWidth: () => void;
    if (columnWidths !== null) {
      makeTableFixedLayout();
      // Stored widths need no measurement, so this branch has nothing to hold
      // back — and never had the second layout the other branch paid for.
      applyGraphColumnWidth = () => {};
    } else {
      this.tableElem.className = "autoLayout";
      // On narrow auto-laid-out views, cap the graph column at a third of the
      // viewport so a wide graph doesn't crowd out the other columns.
      const maxGraphWidth = Math.round(window.innerWidth / 3);
      let graphWidth = this.graph.getWidth() + 16;
      if (graphWidth > maxGraphWidth) {
        this.graph.limitMaxWidth(maxGraphWidth);
        graphWidth = maxGraphWidth;
      } else {
        this.graph.limitMaxWidth(-1);
      }
      const graphColumn = cols[0];
      const padding =
        "0 " + Math.round((Math.max(graphWidth, 64) - (graphColumn.offsetWidth - 24)) / 2) + "px";
      applyGraphColumnWidth = () => {
        graphColumn.style.padding = padding;
      };
    }

    this.addGraphListenerToClass("resizeCol", "mousedown", (e) => {
      col = parseInt((<HTMLElement>e.target).dataset.col!);
      colRight = visibleCols[visibleCols.indexOf(col) + 1];
      mouseX = (<MouseEvent>e).clientX;
      if (columnWidths === null) {
        const sized = [0, 2, 3, 4];
        // No narrower than a drag may leave a column, and never negative.
        const measure = (i: number) => Math.max(cols[i].clientWidth - 24, 40);
        const widths = sized.map(measure);
        // A hidden header measures 0, which stored as -24 (#261). Displayed for
        // the one read, it measures what auto layout would give it — the width
        // it should come back at. All hidden columns in one pass, so this
        // costs a single extra layout.
        const hidden = sized.filter((i) => !visibleCols.includes(i));
        if (hidden.length > 0) {
          this.tableElem.classList.add("measuringHiddenColumns");
          for (const i of hidden) widths[widthIndex(i)] = measure(i);
          this.tableElem.classList.remove("measuringHiddenColumns");
        }
        columnWidths = widths;
        makeTableFixedLayout();
      }
      colHeadersElem.classList.add("resizing");
    });
    colHeadersElem.addEventListener("mousemove", (e) => {
      if (col > -1 && columnWidths !== null) {
        let mouseEvent = <MouseEvent>e;
        let mouseDeltaX = mouseEvent.clientX - mouseX;
        switch (col) {
          case 0:
            if (columnWidths[0] + mouseDeltaX < 40) mouseDeltaX = -columnWidths[0] + 40;
            if (cols[1].clientWidth - mouseDeltaX < 64) mouseDeltaX = cols[1].clientWidth - 64;
            columnWidths[0] += mouseDeltaX;
            cols[0].style.width = columnWidths[0] + "px";
            this.graph.limitMaxWidth(columnWidths[0] + 16);
            break;
          case 1: {
            const right = widthIndex(colRight);
            if (cols[1].clientWidth + mouseDeltaX < 64) mouseDeltaX = -cols[1].clientWidth + 64;
            if (columnWidths[right] - mouseDeltaX < 40) mouseDeltaX = columnWidths[right] - 40;
            columnWidths[right] -= mouseDeltaX;
            cols[colRight].style.width = columnWidths[right] + "px";
            break;
          }
          default: {
            const left = widthIndex(col),
              right = widthIndex(colRight);
            if (columnWidths[left] + mouseDeltaX < 40) mouseDeltaX = -columnWidths[left] + 40;
            if (columnWidths[right] - mouseDeltaX < 40) mouseDeltaX = columnWidths[right] - 40;
            columnWidths[left] += mouseDeltaX;
            columnWidths[right] -= mouseDeltaX;
            cols[col].style.width = columnWidths[left] + "px";
            cols[colRight].style.width = columnWidths[right] + "px";
          }
        }
        mouseX = mouseEvent.clientX;
      }
    });
    colHeadersElem.addEventListener("mouseup", stopResizing);
    colHeadersElem.addEventListener("mouseleave", stopResizing);

    return applyGraphColumnWidth;
  }

  /* Observers */
  private observeWindowSizeChanges() {
    let windowWidth = window.outerWidth,
      windowHeight = window.outerHeight;
    window.addEventListener("resize", () => {
      if (windowWidth === window.outerWidth && windowHeight === window.outerHeight) {
        this.renderGraph();
      } else {
        windowWidth = window.outerWidth;
        windowHeight = window.outerHeight;
      }
    });
  }
  private observeWebviewStyleChanges() {
    let fontFamily = getVSCodeStyle("--vscode-editor-font-family");
    // Only honour the theme's text-selection colour when it actually defines one
    //; otherwise the browser default selection highlight is used.
    const updateSelectionBackground = () => {
      document.body.classList.toggle(
        "selection-background-color-exists",
        getVSCodeStyle("--vscode-selection-background") !== ""
      );
    };
    updateSelectionBackground();
    new MutationObserver(() => {
      let ff = getVSCodeStyle("--vscode-editor-font-family");
      if (ff !== fontFamily) {
        fontFamily = ff;
      }
      updateSelectionBackground();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  }
  private observeWebviewScroll() {
    let active = window.scrollY > 0;
    this.scrollShadowElem.className = active ? "active" : "";
    document.addEventListener("scroll", () => {
      if (active !== window.scrollY > 0) {
        active = window.scrollY > 0;
        this.scrollShadowElem.className = active ? "active" : "";
      }
      // Infinite scroll: load the next page once the user nears the bottom.
      //
      // Neither throttled nor passive, in both cases deliberately: see
      // ADR-0020's rejected alternatives for the throttling measurement, which
      // is not restated here. `{ passive: true }` is the other one — `scroll`
      // is not cancelable, so it has nothing to promise; the cost was always
      // the measurement below, never the listener's right to block.
      //
      // Not while a dialog is up. `#dialogBacking` is an unscrollable
      // full-screen overlay, so a wheel over it used to chain to the document
      // and fire this — but a user reading a modal question is not browsing
      // the graph underneath it, which is the whole premise ADR-0019 keeps
      // automatic loading on. Its condition fails here twice over: the loaded
      // commit window would widen out of sight, and the footer carrying both
      // the count and the only control that shrinks it is behind the overlay.
      // A deferral, not a refusal — the next scroll after the dialog closes
      // loads as it always did.
      //
      // Since #230 the page itself holds still behind a dialog
      // (`html.dialogOpen`), so the wheel no longer gets here at all. The gate
      // stays for the scrolls that lock cannot stop: the browser bringing a
      // focused background control into view was one, measured in Chromium.
      //
      // The gate closed the wheel and *only* the wheel. The keyboard's door was
      // the footer's Load More, a real `<button>` that Tab reached and Space
      // pressed behind the overlay, because `showDialog` contained no focus at
      // all. #141 closed that one where it belonged, in the dialog rather than
      // in this condition: the background is `inert` while a dialog stands and
      // Tab cycles inside it, so no background control takes focus — and none
      // is scrolled into view by taking it — until the dialog is gone. The
      // gate is kept anyway: it costs one term, and it does not depend on
      // every scroll source having been found.
      //
      // `"browsing"` is what keeps a refused load silent on this path while the
      // footer button reports its own (#137). It is not a nicety: this listener
      // is gated on `isDialogOpen()` two lines up, so a dialog raised from here
      // would switch off the feature that raised it until the user cleared it.
      if (
        this.config.loadMoreAutomatically &&
        this.moreCommitsAvailable &&
        !isDialogOpen() &&
        window.innerHeight + window.scrollY >= this.getPageHeight() - 250
      ) {
        this.loadMoreCommits("browsing");
      }
    });
    // Nothing invalidates a height nobody reads, and only the branch above
    // reads one — so the watchers are the switch's dependents, not the panel's.
    if (this.config.loadMoreAutomatically) this.observePageHeight();
  }
  /** The page height the near-the-bottom threshold measures against.
   *
   *  Measuring it lays the document out synchronously, and the threshold sits
   *  on the scroll path — so the measurement is cached, and `pageHeight` is
   *  null exactly when something has happened that could have moved the bottom.
   *  The reflow window is therefore "once per change while more commits are
   *  still loadable" rather than "once per tick", and the three booleans in
   *  front still take it to nothing at all once the whole history is in.
   *
   *  Three since #124 added the dialog gate; two before it. Anything added to
   *  that condition belongs in front of this call if it is cheap, and the count
   *  here belongs in the same edit — ADR-0019 carries a bullet whose whole
   *  subject is this number going stale. */
  private getPageHeight() {
    if (this.pageHeight === null) this.pageHeight = document.body.offsetHeight;
    return this.pageHeight;
  }
  /** Drop the cached page height whenever the document changes at all.
   *
   *  Deliberately not a list of the places that change the height: such a list
   *  is right only until the next one is added, and the failure is silent and
   *  awful — a stale height that reads short loads pages nobody scrolled to,
   *  one that reads long strands the user at the bottom with a Load More they
   *  have to find. Mutations are watched from `documentElement` so a theme
   *  landing on `<html>` counts too, and `resize` is listened for separately
   *  because a viewport change moves the bottom without touching the DOM.
   *
   *  Ordering is what makes the cache safe rather than merely cheap: mutation
   *  records are delivered on a microtask, and a real scroll event is dispatched
   *  by the user agent from the rendering steps, so the invalidation has always
   *  run before the next scroll handler sees the cache. A ResizeObserver would
   *  be the more direct instrument and is the wrong one here — its broadcast is
   *  ordered *after* the frame's scroll events, leaving one tick of stale height
   *  right where it does the most damage, immediately after a load lands.
   *  loadMoreOnScrollLayoutCost.test.ts pins the microtask half of that; the
   *  frame-lifecycle half rests on the spec, because jsdom runs no rendering
   *  steps and so cannot exhibit it.
   *
   *  One exception to that guarantee, and it is in the scroll handler itself:
   *  the `scrollShadow` class is written the statement before the threshold is
   *  read, so within that tick the record has not been delivered and the read
   *  is of the pre-write cache. Harmless — `#scrollShadow.active` is
   *  `position: fixed; height: 0` (`media/main.css:33`), so it is not in flow
   *  and cannot move the bottom — but it is the one place the ordering above
   *  does not hold, so it is written down rather than left to be rediscovered.
   *
   *  What this does *not* cover: layout that settles after the mutation that
   *  caused it, where the record arrives while the height is still the old one.
   *  Nothing in this webview does that today — there is no `@font-face` and no
   *  height-affecting `transition` anywhere in `media/`, and the one late-
   *  decoding image, the avatar, is pinned to 18px in both axes
   *  (`media/main.css:548`) inside a row whose `line-height: 24px` is taller
   *  still. Adding either would want a ResizeObserver alongside this, as the
   *  second source rather than the first.
   *
   *  The watchers are a standing cost that those booleans do *not* gate: they
   *  keep queueing records after `moreCommitsAvailable` goes false, for a cache
   *  nobody will read again. Accepted rather than fixed, because gating them
   *  means a connect/disconnect state machine around an assignment in
   *  `loadCommits` for a state most repositories never reach. The bound is
   *  looser than "records only appear when the height could have moved", and
   *  `applyFindHighlights` is the counter-example that keeps that honest: it
   *  toggles a class per matching row on every keystroke, hundreds of records
   *  that cannot move the height by construction. Human-paced and bounded, so
   *  still the cheaper side of the trade — but not free, and not correlated. */
  private observePageHeight() {
    const invalidate = () => {
      this.pageHeight = null;
    };
    new MutationObserver(invalidate).observe(document.documentElement, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true
    });
    window.addEventListener("resize", invalidate);
  }
  /** Pull the loaded commit window back to the opening count — the one width it
   *  ever shrinks to, never an intermediate one.
   *
   *  The branch search index goes with it because the index is built over the
   *  loaded set: leaving the wider one standing would have Find offering to
   *  reach commits the graph no longer holds. The two have never moved apart in
   *  any caller, which is what makes them one action rather than two that keep
   *  turning up next to each other.
   *
   *  The state change only — every caller pairs it with a reload of its own.
   *  Three of them (switchToRepo, setRepo, setShowRemoteBranches) used to run
   *  it before knowing whether that reload could go out at all, and the window
   *  then sat back at the opening count for a graph that never reloaded (#84).
   *  They go through {@link navigateReload} now, which cannot be refused, so
   *  the shrink and the reload can no longer come apart. The fourth
   *  (the commit-ordering menu) never could: it refuses out loud, ahead of any
   *  state change (ADR-0024). */
  private shrinkLoadedCommitWindow() {
    this.maxCommits = this.config.initialLoadCommits;
    this.invalidateBranchSearchIndex();
  }

  /** Load the next page of commits. Guarded so concurrent scroll events (or a
   *  press during a pending load) don't stack multiple requests — and guarded
   *  *before* any state change, because a request that cannot go out must
   *  leave the footer, the loaded commit window and the saved state exactly as
   *  they were. The in-flight load itself is the guard: a separate flag was
   *  raised before the drop was known, so it never came back down and Load
   *  More stayed dead for the life of the panel.
   *
   *  How the refusal is delivered is the one thing the two callers do not
   *  share, and {@link LoadMoreTrigger} carries which of them is asking. A
   *  press is refused out loud — a button that answers with nothing is
   *  indistinguishable from a dead one ({@link confirmForRepoAndHead}), and the
   *  next press a moment later works, so there is something to say. A scroll is
   *  refused in silence, because it never asked: raising a dialog over browsing
   *  is the operation-level side effect ADR-0019 exists to forbid, and it would
   *  cost more than the page — the dialog takes the graph's keyboard, and while
   *  it stands this very listener is gated (#124), so one page too many would
   *  stop every page after it.
   *
   *  Speaking from behind a standing dialog costs that dialog — #141 was why
   *  the user could get here, #127 is why arriving destroys the standing
   *  question; the measurement and why silence is not the cure are in ADR-0019.
   *  Since #141 the button is `inert` while a dialog stands, so the press can no
   *  longer come from behind one. */
  private loadMoreCommits(trigger: LoadMoreTrigger) {
    if (this.commitLoadInFlight) {
      if (trigger === "operation") showErrorDialog(l10n.dialogLoadMoreBusy, null, null);
      return;
    }
    this.maxCommits += this.config.loadMoreCount;
    // The expanded Commit Details View stays open: loading strictly appends, so
    // the expanded commit cannot vanish, and renderTable re-binds it to its new
    // row (clearing it itself if it really did fall out of the loaded set).
    // Closing it here moved content under the user, destroyed the keyboard
    // focus fallback anchor, and closed the panel nobody asked to close.
    // Re-binding it does not move the viewport either: renderCommitDetailsPanel
    // only scrolls a CDV into view when it is being opened, not redrawn.
    this.saveState();
    this.renderFooter(true);
    this.requestLoadCommits(true, () => {});
  }

  /** Shrink the loaded commit window back to the opening count and reload.
   *
   *  The only entry that does this on purpose. The four that already did it —
   *  switching repository, changing the branch filter, toggling remote
   *  branches, changing the commit ordering — do it as a side effect of doing
   *  something else, so a user who only wants the window back has to go and
   *  change something they did not want changed (ADR-0019).
   *
   *  Not every navigation, and the line is drawn by route rather than by
   *  kind: a change recognised through {@link commitScopeChanged} — hiding a
   *  remote, or an ordering arriving already decided from outside this panel —
   *  deliberately leaves the window alone, so that the generalisation does not
   *  hand every future field a side effect nobody chose for it (ADR-0024). The
   *  commit ordering therefore shrinks it from the column-header menu and not
   *  from that comparison, which is the same field on two routes.
   *
   *  Guarded before any state changes, on the same terms as Load More and the
   *  commit-ordering menu: a request sent while a load is in flight is dropped,
   *  and shrinking the window first would leave the graph still showing the
   *  wide page while the window says otherwise — with the line gone, so nothing
   *  on screen says the two came apart, and the next refresh silently
   *  collapsing the graph as the payment.
   *
   *  And refused out loud, on the same terms too. This is the *only* way back
   *  from a widened window, and ADR-0019 keeps automatic loading on the
   *  condition that such a way back exists — one that answers a press with
   *  nothing at all is indistinguishable from a dead button
   *  ({@link confirmForRepoAndHead}), which is the condition failing while
   *  appearing to hold. Nothing is lost by saying so: the same press works a
   *  moment later.
   *
   *  Speaking from behind a standing dialog costs that dialog — #141 was why
   *  the user could get here, #127 is why arriving destroys the standing
   *  question; the measurement and why silence is not the cure are in ADR-0019.
   *  What holds for Load More beside it holds here: same footer, same overlay,
   *  and since #141 the same `inert` while a dialog stands. */
  private resetLoadedCommitWindow() {
    if (this.commitLoadInFlight) {
      showErrorDialog(l10n.dialogResetWindowBusy, null, null);
      return;
    }
    this.shrinkLoadedCommitWindow();
    // Viewport and focus must not end up contradicting each other, and here
    // they would: the page shrinks under the user, the browser clamps them to
    // its new bottom, and #73 puts focus back on a row that may be hundreds
    // above it — one arrow key later `scrollIntoView` hauls them back down.
    // With automatic loading on it is worse: the clamp is itself a scroll event
    // at the near-the-bottom threshold, so the window widens straight back out
    // and the reset visibly undoes half of itself. So the viewport follows the
    // restored focus (ADR-0014's "back to where the operation was", read
    // literally), or the row the graph now begins at when focus was dropped.
    //
    // A trade-off, not a treatment. The cause is that the threshold cannot tell
    // the browser's own clamping scroll from the user's, and nothing available
    // in a scroll handler distinguishes them cleanly. Reaching for a scroll
    // *offset* instead would be the compensation ADR-0019 refused; moving with
    // the anchor the user actually has is not.
    this.pendingFocusScroll = true;
    this.saveState();
    // The expanded Commit Details View is left to renderTable, which re-binds
    // it or clears it depending on whether its commit is still loaded. Unlike
    // Load More this reload can genuinely drop it — the window is shrinking —
    // but only renderTable knows which happened.
    this.renderFooter(true);
    this.requestLoadCommits(true, () => {});
  }

  /* Commit Details */
  /** Select `sourceElem`'s commit alone and open its details — what a click
   *  does, and what every other way of moving the view onto one commit does
   *  too (the arrow keys, Find, a locate, a hash link in a commit body). A
   *  stash opens its details with nothing selected (ruling 3 of #552). */
  private loadCommitDetails(sourceElem: HTMLElement) {
    const rows = this.selectionRows();
    this.selection = selectOnly(sourceElem.dataset.hash!, rows);
    if (this.selection.hashes.length === 0) {
      this.openCdv(sourceElem, null);
    } else {
      this.showSelection();
    }
    this.saveState();
  }

  /** The loaded rows in screen order, and which of them may be selected:
   *  commit rows, not the uncommitted-changes row and not a stash. */
  private selectionRows(): SelectionRows {
    return {
      order: this.commits.map((commit) => commit.hash),
      selectable: (hash) => {
        const index = this.commitLookup[hash];
        return (
          hash !== "*" &&
          index !== undefined &&
          !this.commits[index].refs.some((ref) => ref.type === "stash")
        );
      }
    };
  }

  /** Mark the selection on the graph: every selected row wears
   *  `commitDetailsOpen` and no other row does (ruling 2 of #552), so that one
   *  class is both what the user sees and what a test reads. A stash's row,
   *  open but never selected, wears `stashDetailsOpen` instead, which looks the
   *  same. */
  private paintSelection() {
    const selected = new Set(this.selection.hashes);
    const stash =
      this.expandedCommit !== null && selected.size === 0 ? this.expandedCommit.hash : null;
    this.tableElem.querySelectorAll<HTMLElement>("tr.commit").forEach((row) => {
      row.classList.toggle("commitDetailsOpen", selected.has(row.dataset.hash!));
      row.classList.toggle("stashDetailsOpen", row.dataset.hash === stash);
    });
  }

  /** Bring the Commit Details View in line with the selection: closed for none,
   *  one commit's details for one, and the diff of the selection itself for
   *  more (#553) — hung under the main row while it is selected, and under the
   *  topmost selected row once it is not ({@link selectionView}). A view
   *  already showing what the selection asks for is left alone. */
  private showSelection() {
    const view = selectionView(this.selection, this.selectionRows());
    if (view === null) {
      this.hideCommitDetails();
      this.paintSelection();
      return;
    }
    const row = this.graphRowByHash(view.panel);
    if (row === null) return;
    const expanded = this.expandedCommit;
    const sameContent =
      expanded !== null &&
      sameCommits(expanded.compareHashes, view.compare) &&
      (view.compare !== null || expanded.hash === view.panel);
    if (expanded !== null && sameContent) {
      const moved = expanded.hash !== view.panel;
      expanded.id = parseInt(row.dataset.id!);
      expanded.hash = view.panel;
      expanded.srcElem = row;
      this.paintSelection();
      if (!moved) return;
      // The same comparison, under another row: the main row left the
      // selection. Redrawn from what is already here when it has arrived;
      // otherwise the panel goes, and comes back under the new row with it.
      if (
        expanded.compareHashes !== null &&
        expanded.comparison !== null &&
        expanded.fileTree !== null
      ) {
        this.showCommitComparison(expanded.compareHashes, expanded.comparison, expanded.fileTree);
      } else {
        document.getElementById("commitDetails")?.remove();
        this.cdvDrawnDiff = null;
        this.renderGraph();
      }
      return;
    }
    if (expanded !== null && expanded.hash === view.panel && view.compare !== null) {
      // The panel stays under its row and is asked for another comparison;
      // what it shows now stays up until that arrives.
      expanded.id = parseInt(row.dataset.id!);
      expanded.srcElem = row;
      expanded.compareHashes = view.compare;
      expanded.comparison = null;
      expanded.fileTree = null;
      this.paintSelection();
      this.requestCdv();
      return;
    }
    this.openCdv(row, view.compare);
  }

  /** Open a Commit Details View under `row`: one commit's details, or the
   *  diff of the selected commits `compare` names. Whatever view was open goes
   *  first. */
  private openCdv(row: HTMLElement, compare: string[] | null) {
    // A docked panel is coming straight back, so the space it takes stays
    // reserved until it does — see `clearExpandedCommit`.
    this.hideCommitDetails(true);
    this.expandedCommit = {
      id: parseInt(row.dataset.id!),
      hash: row.dataset.hash!,
      srcElem: row,
      commitDetails: null,
      fileTree: null,
      compareHashes: compare,
      comparison: null
    };
    this.paintSelection();
    this.saveState();
    this.requestCdv();
  }

  /** Ask the host for what the open view shows: the comparison, or the one
   *  commit's details. */
  private requestCdv() {
    const expanded = this.expandedCommit;
    if (expanded === null) return;
    if (expanded.compareHashes !== null) {
      sendMessage({
        command: "compareCommits",
        repo: this.currentRepo!,
        hashes: expanded.compareHashes
      });
      return;
    }
    const idx = this.commitLookup[expanded.hash];
    const isStash = idx !== undefined && this.commits[idx].refs.some((r) => r.type === "stash");
    sendMessage({
      command: "commitDetails",
      repo: this.currentRepo!,
      commitHash: expanded.hash,
      isStash
    });
  }
  /** What the open CDV is showing: the row it hangs under, plus the selected
   *  commits when it shows their diff. Two renders sharing an identity are the
   *  same view drawn twice, which is what {@link renderCommitDetailsPanel} uses
   *  to tell a redraw from an opening.
   *
   *  A redraw that cannot keep the same identity is an opening by definition,
   *  and does scroll: see renderTable's fallback for a selected commit that
   *  left the loaded set. */
  private cdvIdentity(): string | null {
    if (this.expandedCommit === null) return null;
    const { hash, compareHashes } = this.expandedCommit;
    return hash + "|" + (compareHashes ?? []).join(",");
  }
  /** The host could not load the expanded commit's details: close the view.
   *  If Find, or a locate, was leaving the centring of its row to this view's
   *  opening (#256), there will be no opening, so the centring happens here
   *  instead — otherwise the row it moved to never comes into view. */
  public failCommitDetails() {
    const owed = this.centreOwedToDetails;
    this.hideCommitDetails();
    const row = owed === null ? null : this.graphRowByHash(owed);
    if (row !== null && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "center" });
    }
  }
  public hideCommitDetails(anotherOpening = false) {
    if (this.expandedCommit !== null) {
      this.clearExpandedCommit(anotherOpening);
      this.saveState();
      this.renderGraph();
    }
  }

  /** Tear down the Commit Details View DOM — an inline `<tr>` or a docked
   *  `<body>`-level panel — clear the selection and its highlights and the
   *  `cdvDocked` body class, and reset the expanded-commit state. Every place
   *  that drops the expanded commit must go through this so a docked panel
   *  (which is NOT inside the re-rendered table) can never be orphaned.
   *
   *  The selection goes with the view (#552): a selection with no view would
   *  leave rows highlighted that nothing acts on. Its anchor and main row stay,
   *  so a Shift + click after closing still ranges from where the user was.
   *
   *  `anotherOpening` keeps `cdvDocked`, and the selection, for a view about to
   *  be replaced by another one (#256). The class is the page's bottom padding:
   *  dropped for the round trip, the page is a panel's height shorter, and a
   *  user scrolled to the bottom is clamped up by it — at once, too, since
   *  `renderGraph` reads layout straight after — and pushed back when the panel
   *  arrives. Whatever closes the view for good instead, an unanswerable
   *  request included, comes through here without it and takes the class away. */
  private clearExpandedCommit(anotherOpening = false) {
    const panel = document.getElementById("commitDetails");
    if (panel !== null) panel.remove();
    // The next CDV is an opening, however it compares to this one.
    this.cdvBroughtIntoView = null;
    this.cdvFileTabStopMemory = null;
    this.cdvDrawnDiff = null;
    this.centreOwedToDetails = null;
    if (!anotherOpening) {
      document.body.classList.remove("cdvDocked");
      this.selection = { ...this.selection, hashes: [] };
    }
    this.expandedCommit = null;
    this.paintSelection();
  }

  /** Whether the Commit Details View docks to the bottom of the window rather
   *  than expanding inline within the table. */
  private isCdvDocked(): boolean {
    return this.config.commitDetailsViewLocation === "Docked to Bottom";
  }

  /** The diff of the selection the Commit Details View on screen shows, when
   *  it has files to show; null for a single commit, no panel, and a selection
   *  with no diff to show. */
  private get cdvSelectionDiff(): Extract<SelectionDiff, { kind: "range" | "holes" }> | null {
    const drawn = this.cdvDrawnDiff;
    return drawn !== null && (drawn.kind === "range" || drawn.kind === "holes") ? drawn : null;
  }

  /** Whether the files on screen are at a commit in history, so that what needs
   *  one — open the file, view it at the revision, diff it with the working
   *  file, reset it, and the host's own items — may be offered on them. Not for
   *  a selection with holes, whose diff ends at a tree no commit points at
   *  (#553). The one place this is decided: the file rows' buttons and their
   *  menu both ask here. */
  private get cdvAtCommit(): boolean {
    return this.cdvDrawnDiff?.kind !== "holes";
  }

  /** The revision the Commit Details View's file actions act on: while it
   *  shows a selection's diff, the diff's `tip` — `T` for a whole range, and
   *  for a selection with holes the temporary commit the diff ends at, which
   *  only View Diff and Copy Path are offered on (#553). Otherwise the
   *  expanded commit. */
  private get cdvHash(): string {
    if (this.expandedCommit === null) return "";
    return this.cdvSelectionDiff?.tip ?? this.expandedCommit.hash;
  }

  /** The base revision for view-diff while showing a selection's diff — `L^`,
   *  or the empty tree for a root `L`; undefined for a single-commit view
   *  (diffs against the commit's parent). */
  private get cdvFromHash(): string | undefined {
    return this.cdvSelectionDiff?.base;
  }

  /* Find Widget */
  public showFind() {
    this.findActive = true;
    document.getElementById("findWidget")?.classList.add("active");
    const input = <HTMLInputElement | null>document.getElementById("findInput");
    if (input !== null) {
      input.focus();
      input.select();
      this.runFind(input.value);
    }
    this.requestBranchSearchIndex();
  }
  private requestBranchSearchIndex() {
    // Falsy, not `=== null`: "none selected" is the empty string when the host
    // had no live repository to offer ({@link loadRepos}), and `=== null` waved
    // it through — Ctrl+F then asked the host to index a repository named "".
    if (!this.currentRepo) return;
    sendMessage({
      command: "branchSearch",
      ...this.historyQuery(),
      token: ++this.branchSearchToken
    });
  }
  private invalidateBranchSearchIndex() {
    this.branchSearchToken++;
    this.branchSearchIndex = [];
    this.pendingFindNavigation = null;
  }
  public hideFind() {
    this.findActive = false;
    document.getElementById("findWidget")?.classList.remove("active");
    // Return focus to the document so keyboard shortcuts work again.
    (<HTMLElement | null>document.getElementById("findInput"))?.blur();
    this.findMatches = [];
    this.findCurrent = -1;
    // Whatever the next search lands on, Find has not settled on it yet.
    this.findSettledOn = null;
    this.pendingFindNavigation = null;
    // Both pending fields are cleared here, not just the navigation one: a
    // closed widget has no outstanding step, and a target left standing would
    // be read by the next load as a move somebody asked for. `runFind` happens
    // to clear it on the way back in, but that is its business, not a reason
    // for this one to leave a live field behind.
    this.pendingFindTargetHash = null;
    this.clearFindHighlights();
  }
  /** The commit Find is pointing at, or null when it points at nothing.
   *  {@link findPosition} reads it for the plain reason — that is the match to
   *  put Find back on — and {@link refreshFind} asks it one question and only
   *  one: has the branch
   *  index that just landed changed the target, or is it the same answer to the
   *  same search arriving again? The index is re-requested after every load, so
   *  without this the first search that matches a branch name would re-centre
   *  itself on every page the user browses past.
   *
   *  It deliberately does **not** decide anything on the redraw path. Whether a
   *  target changed says nothing about whether the user asked for it to — see
   *  refreshFind.
   *
   *  `findCurrent` is not part of it: `buildFindMatches` emits at most one match
   *  per hash, so the index says nothing the hash does not, and it is the one
   *  part a rebuild moves on its own — a match keeping its hash while matches
   *  inserted above it shift its index is not a new target.
   *
   *  Neither is the search text. {@link applyFindHighlights} re-settles this on
   *  every scroll it is asked to make, and every search asks for one, so the
   *  identity already stands for the search now in the box. Carrying the text
   *  as well would only add a false positive: an input value that changed
   *  without reaching Find — a right-click paste fires no keyup — would make
   *  the next index arrival look like a move to a new target. */
  private findIdentity(): string | null {
    return this.findCurrent >= 0 ? (this.findMatches[this.findCurrent]?.hash ?? null) : null;
  }
  private runFind(query: string) {
    this.pendingFindTargetHash = null;
    this.pendingFindNavigation = null;
    this.findMatches = buildFindMatches(query, this.commits, this.branchSearchIndex);
    this.findCurrent = this.findMatches.length > 0 ? 0 : -1;
    this.applyFindHighlights(true);
  }
  /** Rebuild the matches against the commits and branch index as they now
   *  stand, keeping the current match on the same commit where it survived.
   *
   *  `source` says what arrived, and it — not the identity — is what decides
   *  whether this may move the viewport. See the comment on the decision.
   *  `mayScroll` false takes the decision away altogether, for a caller that
   *  makes it itself once the rebuild is done. */
  private refreshFind(
    source: "redraw" | "branchIndex",
    preferredHash: string | null,
    mayScroll = true
  ) {
    const input = <HTMLInputElement | null>document.getElementById("findInput");
    const previousIndex = this.findCurrent;
    const currentHash =
      preferredHash ??
      (this.findCurrent >= 0 ? (this.findMatches[this.findCurrent]?.hash ?? null) : null);
    const currentDepth =
      currentHash === null
        ? undefined
        : this.findMatches.find((match) => match.hash === currentHash)?.depth;
    this.findMatches = buildFindMatches(input?.value ?? "", this.commits, this.branchSearchIndex);
    this.findCurrent = resolveFindCurrent(
      this.findMatches,
      currentHash,
      previousIndex,
      this.findDirection,
      currentDepth
    );
    // Bringing the current match into view belongs to *moving* to it, not to
    // drawing it (ADR-0019: automatic loading is browsing, and browsing must
    // not move anything in front of the user). What separates the two is
    // whether the user asked, and **a change of target does not answer that
    // question** — it is wrong in both directions. A background refresh that
    // amends the current match away moves the target with nobody asking. A
    // search that has found nothing yet keeps the same target — "still
    // nothing" — right up to the page that silently turns it into a commit.
    // So the caller says what arrived, and that decides.
    //
    // A `redraw` is a page or a refresh landing: browsing, or an operation
    // that already owns its own viewport decision. It moves nothing — unless
    // it is the answer to a step still outstanding, which `preferredHash` is
    // non-null exactly when, `loadFindMatch` having set it on the load it sent
    // to reach a match past the loaded commit window.
    //
    // A `branchIndex` arrival is the second half of the search itself: matches
    // on branch names cannot exist before it lands, so centring what it
    // reveals is part of searching, which the user did ask for. But it is
    // re-requested after every load, so only the arrival that actually changes
    // the target may scroll — which is the identity's whole job, and its only
    // one.
    //
    // Stepping and searching call applyFindHighlights directly and are
    // unconditional: those are moves, and one that happens to land back on the
    // current match still owes the user the scroll.
    const scroll =
      mayScroll &&
      (preferredHash !== null ||
        (source === "branchIndex" && this.findIdentity() !== this.findSettledOn));
    this.applyFindHighlights(scroll);
  }
  public loadBranchSearchIndex(
    branches: BranchSearchEntry[],
    token: number,
    status: string | null
  ) {
    if (token !== this.branchSearchToken) return;
    if (status !== null) {
      raiseAnswerError(l10n.unableToSearchBranches, status);
      return;
    }
    const pendingNavigation = this.pendingFindNavigation;
    this.branchSearchIndex = branches;
    if (!this.findActive) return;
    // Where Find is standing as this arrival begins. The step that raised the
    // pending navigation deliberately moved nothing, so this is still the match
    // the user is looking at — and `refreshFind` is about to move off it, which
    // is why it is read here rather than after.
    const position = this.findPosition();
    // With a step pending, the rebuild only resolves: whether anything moves
    // is the step's to decide, below, and it scrolls for itself if it goes
    // ahead. Left to scroll here, a step that turns out not to be happening
    // has already centred the row the rebuild guessed for it (#246).
    this.refreshFind(
      "branchIndex",
      pendingNavigation?.hash ?? this.pendingFindTargetHash,
      pendingNavigation === null
    );
    if (pendingNavigation === null) return;

    this.pendingFindNavigation = null;
    this.applyPendingFindNavigation(pendingNavigation, position);
  }
  /** Finish a step onto a branch match, against the index that has just been
   *  revalidated for it. `position` is where Find stood before this arrival,
   *  which is where the step goes back to if it turns out not to be happening.
   *
   *  This is the whole of the step: the click that asked for it recorded a
   *  wish and nothing else. That is ADR-0019's rule read literally — the guard
   *  belongs at the front of the same synchronous stretch as the state change,
   *  and a change waiting on a round trip has to wait with it. */
  private applyPendingFindNavigation(navigation: PendingFindNavigation, position: FindPosition) {
    const branchRefs = new Set(navigation.branchRefs);
    const movedIndex = this.findMatches.findIndex((match) =>
      match.branches.some((branch) => branchRefs.has(branch.ref))
    );
    // No match carries the branch any more — it was deleted, or the index no
    // longer lists it — so the step has nowhere to go and does not happen. The
    // rebuild above resolved Find onto the target regardless, or onto its
    // neighbour, and that has to be taken back like any other step that is
    // not happening (#246).
    if (movedIndex === -1) {
      this.restoreFindPosition(position);
      return;
    }
    if (this.loadFindMatch(this.findMatches[movedIndex], navigation.direction) === "hold") {
      this.restoreFindPosition(position);
      return;
    }
    this.findCurrent = movedIndex;
    this.findDirection = navigation.direction;
    // Painted whether or not a page is on its way. When one is, the match has
    // no row yet and this moves only the counter — onto the match Find is now
    // on, which is the point: the two are readings of one fact, and the rebuild
    // above resolved its reading from the branch's *old* tip.
    this.applyFindHighlights(true);
  }
  private findStep(delta: number) {
    if (this.findMatches.length === 0) return;
    const n = this.findMatches.length;
    // Presses compound while an answer is out. A step waiting on a branch index
    // has recorded nothing — that is the whole point of it — but it is still
    // where the user has asked to be, so this press counts from there.
    // Counting from `findCurrent` instead would swallow every press made during
    // the round trip, and the branch index is a `git` call, not a local read.
    const pending = this.pendingFindNavigation;
    const outstanding =
      pending === null ? -1 : this.findMatches.findIndex((match) => match.hash === pending.hash);
    const next = ((outstanding === -1 ? this.findCurrent : outstanding) + delta + n) % n;
    const direction: -1 | 1 = delta < 0 ? -1 : 1;
    const match = this.findMatches[next];
    if (match.branches.length > 0) {
      // A branch may have moved since the index in hand was fetched, so where
      // this lands is decided against a fresh one. Nothing is written until
      // then — not even the direction — because a step recorded now is a step
      // the answer may say never happened.
      this.pendingFindNavigation = {
        hash: match.hash,
        branchRefs: match.branches.map((branch) => branch.ref),
        direction
      };
      this.requestBranchSearchIndex();
      return;
    }
    // Decided before anything moves, which on this path costs nothing: no
    // branch to revalidate means no round trip, so the guard and the state
    // change are already in the same synchronous stretch (ADR-0019).
    if (this.loadFindMatch(match, direction) === "hold") return;
    // This press counted from a step still waiting on its answer, and went
    // past it. That step is superseded, not merely overtaken: left standing,
    // its answer would land after this move and take Find back to the branch,
    // undoing the press that counted from it (#247).
    this.pendingFindNavigation = null;
    this.findCurrent = next;
    this.findDirection = direction;
    this.applyFindHighlights(true);
  }
  /** Where Find is standing now, in the form something that moves it can put it
   *  back. */
  private findPosition(): FindPosition {
    return { hash: this.findIdentity(), index: this.findCurrent };
  }
  /** Put Find back on the match it was on before this arrival rebuilt the
   *  matches and resolved itself onto the target of a step that is not
   *  happening. Nothing was sent, so nothing is coming to move the highlight,
   *  and a counter left one ahead of it would sit there for good.
   *
   *  The repaint is not optional: the arrival that carried the news has already
   *  refreshed the widget once, over the position being undone here. */
  private restoreFindPosition(position: FindPosition) {
    this.findCurrent = resolveFindCurrent(
      this.findMatches,
      position.hash,
      position.index,
      this.findDirection
    );
    this.applyFindHighlights(false);
  }
  /** Bring `match` within reach of the graph, reporting whether the caller's
   *  step may go ahead — see {@link FindLoadOutcome}.
   *
   *  The confirmation path answers `hold` because that is the truth while the
   *  dialog stands: the request goes out when the user says yes, if a load has
   *  not started underneath it in the meantime, and it may never go out at all.
   *  A step recorded when the question went up would be describing a navigation
   *  nobody has agreed to, and Cancel would leave it described for ever.
   *
   *  Which is why `direction` is handed over rather than kept: on that path the
   *  step commits an unbounded wait after the caller has returned, so the only
   *  code left to record it is the request going out. The rest of the move
   *  travels the same way — {@link pendingFindTargetHash} carries the target to
   *  the page that lands, so the counter, the highlight and the viewport all
   *  arrive together with it. */
  private loadFindMatch(match: FindMatch, direction: -1 | 1): FindLoadOutcome {
    // Ahead of the in-flight guard, and that order is the point: "no request was
    // needed" and "the request could not be sent" are different answers, and
    // only the second is a reason to hold Find back. Taking the guard first
    // would stall every step onto an already-drawn match for the length of any
    // background load — which is nearly every step.
    const plan = planFindLoad(this.maxCommits, match);
    if (plan === null) return "move";
    if (this.commitLoadInFlight) {
      // Refused out loud, because `hold` has two sources and only one of them
      // is visible. The other is the confirmation below, which the user is
      // looking at; this one is a step that moved the graph not at all and said
      // nothing — a dead Enter key, on the control a user presses most often
      // (`confirmForRepoAndHead`: an invisible refusal and a broken button
      // cannot be told apart). Neither caller can say it for us, since neither
      // can tell the two sources of `hold` apart.
      //
      // Something is left to do, which is what separates this from the silence
      // a few lines down when the match has been amended away: the very same
      // press, once the load in flight lands.
      //
      // Speaking from behind a standing dialog costs that dialog — #141 was why
      // the user could get here, #127 is why arriving destroys the standing
      // question; the measurement and why silence is not the cure are in
      // ADR-0019. This path was live too — the Find input's own keyup listener
      // stepped on Enter from behind an overlay — until #141 made the Find
      // widget `inert` with the rest of the background. A step that waited on
      // its branch index still gets here from behind one, though: the index is
      // an answer, and the user may have opened a dialog while it was out. So
      // the refusal waits its turn rather than taking the slot (#243).
      raiseAnswerError(l10n.dialogFindStepBusy);
      return "hold";
    }
    const load = () => {
      // Guarded again, not just at the top: when the plan needs confirming, this
      // runs after the user answers the dialog, and a load can have started in
      // the meantime. Everything below changes state, so the check belongs here
      // as well — the check above only covers the path that acts immediately.
      //
      // And reported, for the reason the `now === null` branch below already
      // spells out about itself: returning here is the "pressed Yes, nothing
      // happened" half-state the same ADR rules out. This guard is
      // only ever reached from the confirmed path — on the immediate path the
      // check above has already answered `hold` — so by construction there is a
      // question the user just answered, which is the loudest possible claim
      // that something was about to happen. The wording says a load *started*
      // rather than that one is running: when the question went up there was
      // none, and the user has no other way to learn that changed.
      //
      // Speaking from behind a standing dialog costs that dialog — #141 was why
      // the user could get here, #127 is why arriving destroys the standing
      // question; the measurement and why silence is not the cure are in
      // ADR-0019. Cheapest to see here of the four: this runs from the answer
      // to a dialog, so another may well have been raised over it in between —
      // by the host, which #141's `inert` does nothing to stop.
      if (this.commitLoadInFlight) {
        showErrorDialog(l10n.dialogFindLoadBusy, null, null);
        return;
      }
      // And the plan is re-taken with it, for the same reason and on the same
      // terms (ADR-0019: when the change is deferred into a callback, so is the
      // reading it rests on). The plan above was sized against two things as
      // they stood when the question went up, and both still move while the
      // dialog stands.
      // The loaded commit window: automatic loading no longer widens it there
      // — #124 gated the scroll listener on the dialog — and since #141 the
      // footer's Load More cannot either, being `inert` behind the dialog with
      // the rest of the background. The re-take is kept for it all the same:
      // it is the rule ADR-0019 states, not a patch for one route to the
      // window, and the rule outlives the routes. And the match: a background
      // reload lands on the file watcher's schedule, not the user's, so a rebase or an amend in the
      // terminal can redraw the very commit this plan was sized to go and
      // fetch.
      // Acting on a stale plan sets `maxCommits` *back* to the older, smaller
      // number, silently discarding commits already drawn; and if the target
      // came in on one of those pages, it reloads the whole table and closes
      // the Commit Details View to reach a row that is already on screen.
      // Silent, unlike the stash drop's refusal a few hundred lines up, and the
      // difference is what there is left to do rather than how loud to be. That
      // one has a stash it could still act on and declines to; this one has no
      // match to step onto at all — the query itself has changed underneath the
      // question, so Find has already moved on and repainted, and there is no
      // half-state to report.
      const current = this.findMatches.find((m) => m.hash === match.hash);
      if (current === undefined) return;
      // The step happens from here on, either way below. A step still waiting
      // on its branch index is superseded by it, as {@link findStep} supersedes
      // one with a press that moves at once (#247): the answer to a question is
      // the last thing the user asked for, and a wish left standing would have
      // the page's own index answer carry Find back off it. Only a wish raised
      // under the question can be standing here, and #141's `inert` keeps the
      // widget out of reach while one stands — kept for the rule, as the
      // re-take below is.
      this.pendingFindNavigation = null;
      const now = planFindLoad(this.maxCommits, current);
      if (now === null) {
        // Nothing left to load — but the step the user pressed Yes for still
        // has to happen. Returning here would be the "pressed Yes, nothing
        // happened" half-state the same ADR rules out, and no page is coming to
        // move the highlight instead.
        this.findCurrent = this.findMatches.indexOf(current);
        this.findDirection = direction;
        this.applyFindHighlights(true);
        return;
      }
      this.pendingFindTargetHash = match.hash;
      // The step is happening as of this line, so this is where its direction
      // belongs. Leaving it to the caller loses it on the confirmed path: that
      // caller answered `hold` and returned long before the user said yes, and
      // the page that lands knows the target but not which way Find was going.
      // A navigation that completes without recording its direction leaves the
      // next amended-away match resolving off some earlier step's.
      this.findDirection = direction;
      this.maxCommits = now.maxCommits;
      this.hideCommitDetails();
      this.saveState();
      this.beginBusyLoad();
      this.requestLoadCommits(true, () => this.endBusyLoad());
    };
    if (plan.confirm) {
      // Owed rather than raised over a dialog of the user's, for the same
      // reason as the refusal above. Until it is answered the step has not
      // happened, owed or on screen, so `hold` is the truth either way; `load`
      // re-takes everything it rests on when Yes comes.
      raiseAnswerDialog(() =>
        showConfirmationDialog(
          fillTemplate(l10n.dialogFindLoadMoreConfirm, String(plan.additionalCommits)),
          load,
          null
        )
      );
      return "hold";
    }
    load();
    return "move";
  }
  /** Take Find's marks off the graph. Scoped for the reason at
   *  {@link graphRowByHash}, with one wrinkle of its own: a clear can only ever
   *  reach *too far*, never too short, so document-wide it never lost a mark —
   *  it went into the dialog and stripped classes off rows it had not marked.
   *  Harmless while nothing else uses the names, which is the same argument that
   *  held for the bindings right up until it didn't.
   *
   *  The selector tightened from `.commit` to `tr.commit` on the way, which is a
   *  change and so is written down rather than left to be noticed: within
   *  `#commitTable` the two select the same set, because `renderTable` puts the
   *  class on `<tr>` and on nothing else. It is here so that every selector in
   *  this family reads the same, and so that the one thing they have in common
   *  is visible at a glance — they all name a row of a table.
   *
   *  The ref half is scoped with it rather than left behind. `findBranchMatch`
   *  is set, ten lines down, only on refs inside a row this now cannot find
   *  outside the table, and a clear with a wider reach than the paint it undoes
   *  is the asymmetry both #128 and #144 were. This is the *read*; #166 scoped
   *  `gitRef`'s **bindings** to the same table. */
  private clearFindHighlights() {
    this.tableElem
      .querySelectorAll("tr.commit.findMatch, tr.commit.findMatchCurrent")
      .forEach((el) => el.classList.remove("findMatch", "findMatchCurrent"));
    this.tableElem
      .querySelectorAll(".gitRef.findBranchMatch")
      .forEach((el) => el.classList.remove("findBranchMatch"));
  }
  /** Re-apply find styling to the current DOM. Pass scroll=true to bring the
   *  current match into view (e.g. on a new search or step, not on re-render).
   *
   *  Every row here is {@link graphRowByHash}'s. The matches come from
   *  `this.commits`, so the rows they mean are the graph's by construction —
   *  what the scope adds is that the lookup can no longer answer with anything
   *  else. Painting the dialog's copy of a hash left the graph's row unmarked
   *  while the counter went on saying a match was current, and sent the
   *  bring-into-view scroll into the modal: a search that reads as broken rather
   *  than as looking in the wrong place. */
  private applyFindHighlights(scroll: boolean) {
    // Every pass claims the target it resolved, including the ones that move
    // nothing. `loadCommits` refreshes Find and then re-requests the branch
    // index, whose answer refreshes Find again — so a redraw that declined to
    // scroll and also declined to claim what it had just resolved would leave
    // the index one message later comparing the page's new target against a
    // record from before the page, reading its own load as a change and
    // scrolling the browsing user after all. Declining to move and declining to
    // settle are different things, and only the first one was ever wanted.
    this.findSettledOn = this.findIdentity();
    this.clearFindHighlights();
    // One walk of the rows, not one attribute-selector query per match.
    // `data-hash` is not indexed, so each `graphRowByHash` walks the subtree
    // linearly — and this runs on every keystroke in the Find box, where a
    // loose query matches most of the graph. A thousand matches over a
    // thousand rows was a million node visits per character typed; the string
    // matching that produced the matches is not what costs.
    const byHash = new Map(this.findMatches.map((match) => [match.hash, match]));
    if (byHash.size > 0) {
      this.tableElem.querySelectorAll<HTMLElement>("tr.commit").forEach((row) => {
        const match = byHash.get(row.dataset.hash ?? "");
        if (match === undefined) return;
        row.classList.add("findMatch");
        row.querySelectorAll<HTMLElement>(".gitRef").forEach((ref) => {
          if (match.branches.some((branch) => branch.name === (ref.dataset.name ?? ""))) {
            ref.classList.add("findBranchMatch");
          }
        });
      });
    }
    const countElem = document.getElementById("findCount");
    if (countElem !== null) {
      countElem.textContent =
        this.findMatches.length === 0
          ? l10n.noResultsFound
          : l10n.findCount
              .replace("{0}", String(this.findCurrent + 1))
              .replace("{1}", String(this.findMatches.length));
    }
    if (this.findCurrent >= 0) {
      const currentRow = this.graphRowByHash(this.findMatches[this.findCurrent].hash);
      if (currentRow !== null) {
        currentRow.classList.add("findMatchCurrent");
        // In "open details" mode, open the current match's details view,
        // unless it's already the expanded commit.
        const opensDetails =
          scroll &&
          this.findOpenCommitDetails &&
          (this.expandedCommit === null ||
            this.expandedCommit.hash !== this.findMatches[this.findCurrent].hash);
        // A view Find opens centres the row itself once its panel is drawn,
        // when centring is on, and knows where the panel is — this centre
        // does not: a docked one is not open yet, an inline one not under the
        // row. Doing both moved the page twice, the second time by half the
        // panel's height (#256). With centring off the opening only nudges,
        // so Find's own centre is still the one that brings the match in.
        const openingCentres = opensDetails && this.config.autoCenterCommitDetailsView;
        if (scroll && !openingCentres && typeof currentRow.scrollIntoView === "function") {
          currentRow.scrollIntoView({ block: "center" });
        }
        if (opensDetails) {
          this.loadCommitDetails(currentRow);
          if (openingCentres) this.centreOwedToDetails = this.findMatches[this.findCurrent].hash;
        }
      }
    }
  }
  /** Scroll the view to centre the commit referenced by HEAD, optionally blinking
   *  it. The row is {@link graphRowByHash}'s, and the blink is handed that same
   *  row rather than the hash: "Locate HEAD" that centres and flashes a copy of
   *  the row inside a dialog moves the graph not at all, which reads as the
   *  button being dead rather than as it having found the wrong tree. */
  public scrollToHead(blink = true) {
    if (this.commitHead === null) return;
    const row = this.graphRowByHash(this.commitHead);
    if (row !== null && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "center" });
    }
    if (blink) blinkRow(row);
  }
  /** Cycle the view to the next (or previous) stash on the graph, centring and
   *  blinking it. No-op when no stashes are shown.
   *
   *  The cycle is over `this.commits` — the graph's own loaded set — so the row
   *  it then wants is the graph's by construction; {@link graphRowByHash} is
   *  what makes the lookup say so. */
  public scrollToStash(forward: boolean) {
    const stashRows: number[] = [];
    for (let i = 0; i < this.commits.length; i++) {
      if (this.commits[i].refs.some((r) => r.type === "stash")) stashRows.push(i);
    }
    if (stashRows.length === 0) return;
    this.currentStashScroll = forward
      ? (this.currentStashScroll + 1) % stashRows.length
      : (this.currentStashScroll - 1 + stashRows.length) % stashRows.length;
    const hash = this.commits[stashRows[this.currentStashScroll]].hash;
    const row = this.graphRowByHash(hash);
    if (row !== null && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "center" });
    }
    blinkRow(row);
  }

  /* Keyboard Navigation */

  /** Every row keyboard focus can land on, in visual order: the column-header
   *  row, then one per commit / uncommitted-changes row. Rebuilt from the DOM on
   *  each call because `renderTable` replaces the lot. */
  private graphRows(): HTMLElement[] {
    return Array.from(
      this.tableElem.querySelectorAll<HTMLElement>("#tableColHeaders, tr.commit, tr.unsavedChanges")
    );
  }

  /** Which row keyboard focus is in, or null when it is not in the graph at
   *  all. Read immediately *before* the table is replaced: once the rows are
   *  gone `document.activeElement` has fallen back to `<body>` and nothing is
   *  left to say where the user was. */
  private focusedRowKey(): string | null {
    const row = focusedRow(this.graphRows());
    return row === undefined ? null : graphRowKey(row);
  }

  /** The key of the graph row `elem` is, or sits in — null when it is not in
   *  the graph. What a modal dialog keeps of the element it took focus from, so
   *  that a redraw replacing that element while the dialog stands does not cost
   *  the user their place (#141). */
  public graphRowKeyOf(elem: HTMLElement): string | null {
    const row = this.graphRows().find((r) => r === elem || r.contains(elem));
    return row === undefined ? null : graphRowKey(row);
  }

  /** Put focus back on the row `key` names, in place. False when no such row
   *  is drawn any more. */
  public focusGraphRowByKey(key: string): boolean {
    const row = this.graphRows().find((r) => graphRowKey(r) === key);
    if (row === undefined) return false;
    this.graphTabStop.focusInPlace(row);
    return true;
  }

  /** Where the arrow keys step from: the row holding focus, falling back to the
   *  expanded commit's row. That fallback is what keeps Up/Down stepping
   *  through the Commit Details View from wherever focus happens to be, which
   *  is what they did before rows could be focused. */
  private focusedRowIndex(rows: HTMLElement[]): number {
    const focused = focusedRow(rows);
    if (focused !== undefined) return rows.indexOf(focused);
    const anchored = this.expandedCommit?.srcElem ?? null;
    return anchored === null ? -1 : rows.indexOf(anchored);
  }

  /** Move focus `delta` rows through the graph (negative = up). */
  public moveRowFocus(delta: number) {
    const rows = this.graphRows();
    if (rows.length === 0) return;
    const from = this.focusedRowIndex(rows);
    if (from === -1) {
      // Nothing to step from, so enter the grid at the end the key is coming
      // from — never the column-header row, which is somewhere to arrive at
      // rather than to start from.
      const first = rows.find((row) => !isHeaderRow(row)) ?? rows[0];
      this.focusGraphRow(delta > 0 ? first : rows[rows.length - 1]);
      return;
    }
    this.focusGraphRow(rows[stepWithinGroup(rows.length, from, delta)]);
  }

  /** Focus `row` and, while the Commit Details View is open, swap the panel to
   *  the commit it lands on. Selection follows focus: arrowing through the graph
   *  was already how the details view was navigated, and leaving the panel on a
   *  commit the user has focused away from would have the two disagree. */
  private focusGraphRow(row: HTMLElement) {
    this.focusGraphMember(row);
    if (
      this.expandedCommit !== null &&
      row.classList.contains("commit") &&
      row.dataset.hash !== this.expandedCommit.hash
    ) {
      this.loadCommitDetails(row);
    }
  }

  /** Move focus between the widgets inside the focused row — a commit row's ref
   *  chips, the header row's columns — or back out to the row itself. This is
   *  how a grid exposes what a row holds: Up/Down pick the row, Left/Right walk
   *  its contents. False when there is nothing to walk, leaving the key to do
   *  whatever it otherwise would. */
  public moveWidgetFocus(delta: number): boolean {
    const rows = this.graphRows();
    const row = focusedRow(rows);
    if (row === undefined) return false;
    const widgets = rowWidgets(row);
    if (widgets.length === 0) return false;
    // From the row itself, Right enters at the first widget and Left at the
    // last; stepping off either end hands focus back to the row.
    const at = widgets.indexOf(<HTMLElement>document.activeElement);
    const next = at === -1 ? (delta > 0 ? 0 : widgets.length - 1) : at + delta;
    this.focusGraphMember(next < 0 || next >= widgets.length ? row : widgets[next]);
    return true;
  }

  /** The graph's one way of *moving* focus: onto `target`, brought into view —
   *  except in the frozen header (#206), which is already in view wherever the
   *  page stands, and whose row would drag the page to the top if asked. See
   *  {@link inFrozenHeader}. */
  private focusGraphMember(target: HTMLElement) {
    if (inFrozenHeader(target)) this.graphTabStop.focusInPlace(target);
    else this.graphTabStop.focus(target);
  }

  /** The open Commit Details View, or null when none is. **A class name is never
   *  proof of the panel**, so this is where everything that has to tell the
   *  panel's markup from a look-alike asks: the branch-redundancy dialog renders
   *  a commit's files through the same `commitFilesHtml`, so `.gitFile`,
   *  `.gitFolder` and every row action's class exist in the modal too, carrying
   *  another commit's paths. The focus path (`cdvFileRows`, #113) and the
   *  binding path ({@link addCdvListenerToClass}, #128) share this one answer
   *  rather than each writing a selector.
   *
   *  Not every `getElementById("commitDetails")` in this class goes through it,
   *  and the ones that don't are asking a different question: they want the
   *  panel itself — to remove it, to replace it, or (in `renderGraph`) to
   *  measure its height — not to decide whether some element already in hand
   *  belongs to it. */
  private cdvPanel(): HTMLElement | null {
    return document.getElementById("commitDetails");
  }

  /** The Commit Details View's file rows, in visual order. Files inside a
   *  collapsed folder are left out — `display: none` takes them out of the focus
   *  order, so stepping onto one would strand focus. */
  private cdvFileRows(): HTMLElement[] {
    const panel = this.cdvPanel();
    if (panel === null) return [];
    return Array.from(panel.querySelectorAll<HTMLElement>(".gitFile")).filter(
      (file) => file.closest(".hidden") === null
    );
  }

  /** The {@link cdvIdentity} the panel on screen was drawn with, or null when
   *  there is no panel. Not the same question as `cdvIdentity()`: a CTRL-click
   *  comparison re-points the view the moment it is asked for, while the old
   *  panel stays up until the answer comes. A file focused in that gap is a file
   *  of the view the user can see, and remembering it under the one they cannot
   *  carried its place over into the comparison it never belonged to (#268). */
  private drawnCdvIdentity(): string | null {
    return this.cdvPanel()?.dataset.cdvIdentity ?? null;
  }

  /** Which file in the Commit Details View keyboard focus is in, or null when it
   *  is not in that list at all. Read immediately *before* the table is
   *  replaced, the same way {@link focusedRowKey} is: the panel goes with the
   *  table it is inline in, and a docked one is removed and rebuilt a moment
   *  later, so by the end of the redraw `document.activeElement` is `<body>`
   *  under either layout and nothing is left to say where the user was.
   *
   *  Asked of {@link cdvFileRows}, not of the focused element's nearest
   *  `.gitFile`: a `.gitFile` row is not proof of the Commit Details View. The
   *  branch-redundancy dialog renders its commit's files through the same
   *  `renderGitFileRow`, carrying the same paths, and a redraw arriving while
   *  focus sits in that dialog must not haul it out of the modal and onto the
   *  panel behind it. */
  private focusedCdvFileKey(): string | null {
    const file = focusedRow(this.cdvFileRows());
    return file === undefined ? null : cdvFileKey(file);
  }

  /** Move focus `delta` file rows through the Commit Details View. False when
   *  focus isn't in the file list, so the caller falls back to the graph's rows
   *  — the file list is its own widget, and arrowing through it must not walk
   *  out into the commits behind it. */
  public moveCdvFileFocus(delta: number): boolean {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    const file = active.closest<HTMLElement>(".gitFile");
    if (file === null) return false;
    const files = this.cdvFileRows();
    const from = files.indexOf(file);
    if (from === -1) return false;
    this.cdvFileTabStop.focus(files[stepWithinGroup(files.length, from, delta)]);
    return true;
  }

  /** Put the graph's keyboard state back after a re-render, given the row that
   *  held focus before it (`focusedRowKey`, or null when focus was elsewhere).
   *
   *  `mayScroll` is false for every redraw but one — a redraw is not a move, so
   *  nothing may move on the user's behalf. The exception is the loaded-commit-
   *  window reset, where standing still is not the neutral choice: see
   *  {@link resetLoadedCommitWindow}. It arrives as an argument rather than as
   *  instance state so that it describes this redraw and no other.
   *
   *  Focus goes back onto the same commit, in its new row. Automatic loading on
   *  scroll is browsing, and browsing must leave the user where they were
   *  (ADR-0019) — but arrowing onto a row scrolls it into view, that scroll is
   *  what trips the load, and the load destroys the very row that focus was on.
   *  Without putting it back, the next Down key finds no focused row, falls
   *  through to its "enter the grid" branch and starts again from the first
   *  commit, hundreds of rows above where the user actually was. Arrow keys
   *  move between rows (ADR-0014); nothing else may move between them.
   *
   *  The tab stop follows focus, and when there is none to restore — focus was
   *  outside the graph, or the commit that held it is no longer loaded — it
   *  lands on the expanded commit's row, else the first commit. Without that,
   *  the table would carry no `tabindex="0"` at all and Tab would skip the
   *  graph entirely.
   *
   *  **This changes every other redraw too, deliberately.** Automatic loading
   *  is what forced the question, but every redraw runs `renderTable` — a soft
   *  refresh, a find, a branch-filter or commit-ordering change, toggling a
   *  column — and focus now survives all of them. That is the same argument,
   *  not a wider one: in each of those the user did not move focus either, so
   *  dropping it was never right. It is the mirror of ADR-0019's note that
   *  fixing the Commit Details View's auto-centre also stopped soft refreshes
   *  dragging the user back to the expanded commit — one cause, treated once,
   *  visible on every path that shared it. */
  private restoreGraphFocus(focusedKey: string | null, mayScroll: boolean) {
    const rows = this.graphRows();
    const refocused =
      focusedKey === null ? undefined : rows.find((row) => graphRowKey(row) === focusedKey);
    if (refocused !== undefined) {
      // `focusInPlace`, not `focusGraphRow`: a redraw is not a focus *move*, so
      // it may neither scroll nor — selection follows focus — swap the open
      // Commit Details View onto a commit the user never arrowed onto.
      // `focus` only when the caller shrank the loaded set on purpose, which is
      // the one case where standing still is not the neutral choice.
      if (mayScroll) this.focusGraphMember(refocused);
      else this.graphTabStop.focusInPlace(refocused);
      return;
    }
    const anchored = this.expandedCommit?.srcElem ?? null;
    const target =
      anchored !== null && rows.includes(anchored)
        ? anchored
        : (rows.find((row) => !isHeaderRow(row)) ?? rows[0]);
    if (target === undefined) return;
    this.graphTabStop.set(target);
    // No row holds focus, so there is none for the viewport to agree with — it
    // goes to where the graph now begins for the keyboard, which is this one.
    // `set`, not `focus`: the tab stop moves, focus does not. Since #88 focus
    // may be in the footer rather than dropped outright, and then this does
    // leave the two apart; `restoreFooterFocus` argues why that is the cheaper
    // of the two errors on the one path (the reset) where this scrolls at all.
    // The header row is the fallback only when no commit is loaded, and it is
    // frozen in view anyway (#206); scrolling to it would mean the page top.
    if (mayScroll && !inFrozenHeader(target) && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }

  /** Put the Commit Details View's file list back on the file that held focus
   *  before the redraw (`focusedCdvFileKey`, or null when focus was elsewhere).
   *
   *  This is {@link restoreGraphFocus}'s argument applied to the other roving
   *  group, and for the same reason: a redraw is not a focus *move*, so a
   *  browsing-triggered load (ADR-0019) may not take the user out of the list
   *  they were reading. It cost the user twice without this. Focus fell to
   *  `<body>`, and `moveCdvFileFocus` — which reads the focused file to decide
   *  whether the file list even owns the arrow keys — then found nothing and
   *  returned false, so the next Down key fell through to `moveRowFocus` and
   *  put them in the graph. Restoring the tab stop, which is all
   *  {@link restoreCdvFileTabStop} does, brought Tab back but not the arrow
   *  keys: the tab stop is where Tab *re-enters*, focus is where the arrows
   *  *continue from*, and only the second one was the user's place.
   *
   *  `focusInPlace`, so nothing scrolls. There is no `mayScroll` counterpart to
   *  the graph's here: the one redraw allowed to take the viewport with it is
   *  the loaded-commit-window reset, and that is a change to which *commits*
   *  are loaded — the graph's own restore carries the viewport there, and an
   *  inline panel travels with the row it hangs off while a docked one is
   *  fixed to the window. Either way the file is already wherever the commit
   *  is.
   *
   *  Looks the file up in {@link cdvFileRows} rather than the raw markup, so a
   *  restore can only land where the arrow keys can step from — a file buried
   *  in a collapsed folder is out of the focus order, and reaching it any other
   *  way would strand focus on a row the user cannot leave.
   *
   *  A miss changes nothing: the list keeps the tab stop
   *  `attachCdvFileListeners` gave it when the panel was rebuilt, or there is
   *  no panel to leave alone. The reachable miss is a redraw that has to
   *  *re-request* rather than redraw from cache — a comparison whose compared
   *  commit left the loaded set, or whose file changes are not cached. Those
   *  tear the panel down and wait for an answer that opens a view the user was
   *  never in. When the *expanded* commit is itself the one that left,
   *  `loadCommits` drops the panel before `renderTable` runs, so focus is
   *  already gone and there is no key to miss with. */
  private restoreCdvFileFocus(fileKey: string | null) {
    if (fileKey === null) return;
    const refocused = this.cdvFileRows().find((file) => cdvFileKey(file) === fileKey);
    if (refocused === undefined) return;
    this.cdvFileTabStop.focusInPlace(refocused);
  }

  /** The Commit Details View's summary links to `href`, in document order. */
  private cdvLinksTo(href: string): HTMLElement[] {
    const panel = this.cdvPanel();
    if (panel === null) return [];
    return Array.from(panel.querySelectorAll<HTMLElement>(".commitBodyLink")).filter(
      (link) => link.getAttribute("href") === href
    );
  }

  /** Which of the Commit Details View's `.commitBodyLink`s holds focus, or null
   *  when none does — read before the redraw, like {@link focusedCdvFileKey}.
   *  A link is named by where it points and which of the links pointing there
   *  it is: a message can cite one address twice, and an author can be their
   *  own committer. Asked of the panel, so a link in the branch-redundancy
   *  dialog's copy of a summary is not one (see {@link cdvPanel}). */
  private focusedCdvLinkKey(): CdvLinkKey | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !active.matches(".commitBodyLink")) return null;
    const href = active.getAttribute("href") ?? "";
    const index = this.cdvLinksTo(href).indexOf(active);
    return index === -1 ? null : { href, index };
  }

  /** {@link restoreCdvFileFocus} for the summary's links, which belong to no
   *  roving group and so had nothing to put focus back on them: it fell to
   *  `<body>` on every redraw, with a context menu open on the link or not
   *  (#251). In place, for the reason the file list's is.
   *
   *  A miss is not left at `<body>`. The summary is redrawn from the same
   *  cached details, so only something that rewrites the links themselves can
   *  cause one; focus then goes to the nearest place still standing — the
   *  file list's tab stop in the same panel, else the expanded commit's row. */
  private restoreCdvLinkFocus(key: CdvLinkKey | null) {
    if (key === null) return;
    const link = this.cdvLinksTo(key.href)[key.index];
    if (link !== undefined) {
      link.focus({ preventScroll: true });
      return;
    }
    const file = this.cdvFileTabStop.current;
    if (file !== null) {
      this.cdvFileTabStop.focusInPlace(file);
      return;
    }
    const row = this.expandedCommit?.srcElem ?? null;
    if (row !== null && row.isConnected) this.graphTabStop.focusInPlace(row);
  }

  /** Give the Commit Details View's file list a tab stop, so Tab can reach it
   *  at all. Re-run whenever the visible set changes — a fresh render leaves
   *  every row at `-1`, and collapsing a folder can bury the row that held it.
   *
   *  Only *this* list's, through this method. The branch-redundancy dialog's
   *  copy of a commit's files is a roving group of its own (#145), with a tab
   *  stop of its own that `bindDialogFileList` gives it — a question #128 was
   *  asked and the maintainer deferred to #145, so that #128's own defect (the
   *  file actions crossing between the two lists) could be fixed without a
   *  keyboard design riding along.
   *
   *  The stop goes back onto the file that last held it, found by
   *  {@link cdvFileKey} in the new rows — the same lookup
   *  {@link restoreCdvFileFocus} makes, for the same reason: the tree and list
   *  layouts put a file at different indices, so only the path survives the
   *  layout toggle, and a redraw (a page of commits, a refresh) replaces every
   *  row. Without it Tab came back to the first file after every one of those,
   *  wherever the user had left the list (#129).
   *
   *  When that file is no longer among the rows the keyboard can reach — the
   *  same commit answered again with different files, as the uncommitted
   *  changes do, or a collapsed folder burying it — the stop takes the row now
   *  at its old index, clamped to the shorter list. That is not the index
   *  ADR-0019 rules out as an identity: the path is still the identity, and
   *  the index only answers what to do once that identity is gone. It is a
   *  guess, and a rough one after a collapse — the folder's other files leave
   *  the list too, so the index lands that many files further on — but it
   *  keeps the user in the part of the list they were in, which the first row
   *  did not. The stop then belongs to the row it landed on, so a file that
   *  comes back on a later redraw does not take it back.
   *
   *  Only for the same view, though. A different commit, or a different
   *  comparison, is an opening, and its list starts from the top even when it
   *  has a file at the same path. */
  private restoreCdvFileTabStop() {
    const held = this.cdvFileTabStop.current;
    if (held !== null && held.closest(".hidden") === null) return;
    const files = this.cdvFileRows();
    if (files.length === 0) return;
    const memory = this.cdvFileTabStopMemory;
    const target =
      memory === null || memory.cdvIdentity !== this.drawnCdvIdentity()
        ? files[0]
        : (files.find((file) => cdvFileKey(file) === memory.key) ??
          files[Math.max(0, Math.min(memory.index, files.length - 1))]);
    this.cdvFileTabStop.set(target);
  }

  /** Note which file now holds the file list's tab stop — see
   *  {@link cdvFileTabStopMemory}. Every way the stop moves ends here, through
   *  {@link RovingTabStop}'s `onSet`, so the memory never lags the markup. */
  private rememberCdvFileTabStop(file: HTMLElement) {
    this.cdvFileTabStopMemory = {
      cdvIdentity: this.drawnCdvIdentity(),
      key: cdvFileKey(file),
      index: this.cdvFileRows().indexOf(file)
    };
  }

  /** Keep each group's tab stop wherever it last held focus, however focus got
   *  there — a click, Tab, or the arrow keys — so Tab returns to where the user
   *  left off rather than to the top of the graph.
   *
   *  Asked of {@link cdvFileRows} rather than matched as a bare `.gitFile`, for
   *  the same reason {@link focusedCdvFileKey} is: a `.gitFile` row is not proof
   *  of the Commit Details View. The branch-redundancy dialog renders its
   *  commit's files through the same `renderGitFileRow`, so focus landing on one
   *  of *its* rows would hand the panel's single tab stop to a row in the modal.
   *  Setting it is also what *takes* it: `set` demotes the previous holder, so
   *  the panel is left with no `tabindex="0"` at all and Tab steps straight past
   *  the file list. Nor does {@link restoreCdvFileTabStop} give one back while
   *  the dialog is open — it sees a holder that is still connected and still
   *  unhidden and returns early — and once the dialog closes and takes its rows
   *  with it, nothing calls that method until the panel is next rebuilt. So the
   *  list stays unreachable until some *other* thing redraws it: a refresh, a
   *  load of more commits, a layout toggle. Leaving the panel's where it was is the
   *  whole of the fix here; the dialog's rows keep a tab stop of their own, in a
   *  group of their own (#145), which `syncDialogTabStop` points the same way
   *  this points the panel's. It claimed nothing about how those rows behave
   *  otherwise, and at the time they were not inert at all; the binding path
   *  has since been scoped the same way this one is (#128), so
   *  {@link commitFilesHtml} can now say what they do — on three conditions it
   *  lists there.
   *
   *  The `.gitFile` match survives in front of the scope check as a cheap way
   *  in, not as a second scoping rule: `cdvFileRows` is the only thing that says
   *  what counts, and everything it returns is a `.gitFile`. Without it every
   *  `focusin` anywhere — each row an arrow key steps onto in the graph — scans
   *  the panel and builds an array of its rows, to ask a question whose answer
   *  is already no. */
  public syncTabStop(target: EventTarget | null) {
    if (!(target instanceof HTMLElement)) return;
    if (target.matches(".gitFile") && this.cdvFileRows().includes(target)) {
      this.cdvFileTabStop.set(target);
    } else if (target.closest("#commitTable") !== null && target.matches(GRAPH_FOCUSABLE)) {
      this.graphTabStop.set(target);
    }
  }

  /** Navigate the expanded Commit Details View along the graph: to the first
   *  parent ("parent") or to a child commit that lists it as a parent
   *  ("child"). Returns false (no-op) when there's no such commit loaded. */
  public commitDetailsNavigateGraph(
    direction: "parent" | "child",
    alternative: boolean = false
  ): boolean {
    if (this.expandedCommit === null || this.expandedCommit.srcElem === null) return false;
    const current = this.commits[this.expandedCommit.id];
    if (current === undefined) return false;
    const targetHash = graphNavigationTarget(current, this.commits, direction, alternative);
    if (targetHash === undefined || this.commitLookup[targetHash] === undefined) return false;
    // By id, and so only ever the graph's: `commitLookup` indexes `this.commits`,
    // and `data-id` carries that index on rows `renderTable` wrote. Read
    // document-wide the number would have been matched against whatever else
    // happened to carry the attribute, and handed to `loadCommitDetails` as the
    // panel's new source. See {@link graphRowById}.
    const elem = this.graphRowById(this.commitLookup[targetHash]);
    if (elem === null) return false;
    this.loadCommitDetails(elem);
    return true;
  }
  public showCommitDetails(commitDetails: GitCommitDetails, fileTree: GitFolder) {
    if (
      this.expandedCommit === null ||
      this.expandedCommit.srcElem === null ||
      this.expandedCommit.hash !== commitDetails.hash ||
      // A late answer for a view that has since become a selection's diff.
      this.expandedCommit.compareHashes !== null
    )
      return;
    let elem = document.getElementById("commitDetails");
    if (typeof elem === "object" && elem !== null) elem.remove();

    if (this.config.fileTreeCompactFolders) compactGitFileTree(fileTree);
    this.expandedCommit.commitDetails = commitDetails;
    this.cdvDrawnDiff = null;
    this.expandedCommit.fileTree = fileTree;
    this.paintSelection();
    this.saveState();

    this.renderCommitDetailsPanel(
      this.commitSummaryHtml(commitDetails, true),
      commitDetails.fileChanges,
      fileTree
    );
  }

  /**
   * The Commit Details View's summary block — the key/value header, avatar and
   * message body. Shared with the branch-redundancy dialog, which renders the
   * same commit the same way.
   *
   * **`interactive` governs the hashes only — never the mailto links.** Both
   * `.commitBodyLink`s are emitted unconditionally, so a caller passing `false`
   * still gets two elements of a class the Commit Details View binds a context
   * menu to. That read as "the dialog's summary is inert" for as long as the
   * binding was document-wide, and it was not: the panel's Copy Link menu opened
   * on the dialog's links after any redraw (#144). The binding is scoped to the
   * panel now, so the claim holds — but it holds because of where the *handler*
   * goes, not because of this flag, and a third surface rendering a summary
   * would inherit the markup without inheriting the scope.
   *
   * `interactive` is false for that dialog: the clickable parent hashes and the
   * hashes linkified inside the body both navigate the graph's own rows, and a
   * commit listed in a dialog need not be among them.
   */
  public commitSummaryHtml(commitDetails: GitCommitDetails, interactive: boolean): string {
    let html =
      '<span class="commitDetailsSummaryTop' +
      (typeof this.avatars[commitDetails.email] === "string" ? " withAvatar" : "") +
      '"><span class="commitDetailsSummaryTopRow"><span class="commitDetailsSummaryKeyValues">';
    html += "<b>" + l10n.detailCommit + "</b>" + escapeHtml(commitDetails.hash) + "<br>";
    html +=
      "<b>" +
      l10n.detailParents +
      "</b>" +
      commitDetails.parents
        .map((p) =>
          interactive && this.commitLookup[p] !== undefined
            ? '<span class="commitBodyHash" data-hash="' + p + '">' + abbrevCommit(p) + "</span>"
            : abbrevCommit(p)
        )
        .join(", ") +
      "<br>";
    html +=
      "<b>" +
      l10n.detailAuthor +
      "</b>" +
      escapeHtml(commitDetails.author) +
      ' &lt;<a class="commitBodyLink" href="mailto:' +
      encodeURIComponent(commitDetails.email) +
      '">' +
      escapeHtml(commitDetails.email) +
      "</a>&gt;<br>";
    html +=
      "<b>" +
      l10n.detailDate +
      "</b>" +
      new Date(commitDetails.authorDate * 1000).toString() +
      "<br>";
    html +=
      "<b>" +
      l10n.detailCommitter +
      "</b>" +
      escapeHtml(commitDetails.committer) +
      ' &lt;<a class="commitBodyLink" href="mailto:' +
      encodeURIComponent(commitDetails.committerEmail) +
      '">' +
      escapeHtml(commitDetails.committerEmail) +
      "</a>&gt;";
    // Show the commit date too when it differs from the author date.
    if (commitDetails.commitDate !== commitDetails.authorDate) {
      html +=
        "<br><b>" +
        l10n.detailCommitDate +
        "</b>" +
        new Date(commitDetails.commitDate * 1000).toString();
    }
    html += "</span>";
    if (typeof this.avatars[commitDetails.email] === "string")
      html +=
        '<span class="commitDetailsSummaryAvatar"><img src="' +
        this.avatars[commitDetails.email] +
        '"></span>';
    html += "</span></span><br><br>";
    const resolveHash = (token: string): string | null => {
      if (!interactive) return null;
      if (this.commitLookup[token] !== undefined) return token;
      for (const h in this.commitLookup) {
        if (h.startsWith(token)) return h;
      }
      return null;
    };
    let body = preserveLeadingWhitespace(
      linkifyUrls(
        replaceEmojiShortcodes(commitDetails.body, this.config.customEmojiShortcodeMappings),
        (t) =>
          linkifyCommitHashes(t, resolveHash, (t2) =>
            linkifyIssues(t2, this.config.issueLinkingRegex, this.config.issueLinkingUrl)
          )
      )
    );
    if (this.config.markdown) body = renderInlineMarkdown(body);
    return html + body.replace(/\n/g, "<br>");
  }

  /** Show the diff of the selected commits `hashes` (#553): what the host
   *  answered for them, under the title "N selected commits". A whole range
   *  and a selection with holes list their files; a selection with holes also
   *  lists, apart from them, the files that depend on unselected commits, each
   *  with the selected commits that changed it. A selection with no diff to
   *  show — no single outer commit, or a git too old for holes — says why, and
   *  lists nothing. An answer for any other selection than the one on screen
   *  is dropped. */
  public showCommitComparison(hashes: string[], comparison: SelectionDiff, fileTree: GitFolder) {
    if (
      this.expandedCommit === null ||
      this.expandedCommit.srcElem === null ||
      // A stale answer, for a selection that is no longer the one on screen.
      !sameCommits(this.expandedCommit.compareHashes, hashes)
    )
      return;
    let elem = document.getElementById("commitDetails");
    if (typeof elem === "object" && elem !== null) elem.remove();

    if (this.config.fileTreeCompactFolders) compactGitFileTree(fileTree);
    this.expandedCommit.comparison = comparison;
    this.expandedCommit.fileTree = fileTree;
    this.cdvDrawnDiff = comparison;
    this.paintSelection();
    this.saveState();

    let html =
      '<b class="cdvSelectionTitle">' +
      escapeHtml(fillTemplate(l10n.selectedCommits, String(hashes.length))) +
      "</b>";
    const notice =
      comparison.kind === "noOuter"
        ? l10n.selectionNoOuter
        : comparison.kind === "unsupported"
          ? l10n.selectionNeedsGit240
          : null;
    if (notice !== null) {
      html += '<p class="cdvSelectionNotice">' + escapeHtml(notice) + "</p>";
    }
    const fileChanges =
      comparison.kind === "range" || comparison.kind === "holes" ? comparison.fileChanges : [];
    this.renderCommitDetailsPanel(html, fileChanges, fileTree);
  }

  /** Apply the per-repo inline Commit Details View height & divider, and wire
   *  the drag handles to resize them, persisting on release. */
  private setupCdvResize(row: HTMLElement) {
    const repoState = this.gitRepos[this.currentRepo];
    const summary = document.getElementById("commitDetailsSummary");
    const files = document.getElementById("commitDetailsFiles");
    const divider = document.getElementById("detailsDivider");
    const heightGrip = document.getElementById("detailsResizeGrip");
    // `repoState` joins the DOM lookups rather than being asserted: everything
    // below reads a per-repo size or writes one back, and a panel with no
    // repository selected has neither. Both halves are the same kind of
    // absence — the pieces this needs are not there — and both leave the view
    // at its CSS defaults rather than throwing mid-render.
    if (
      repoState === undefined ||
      summary === null ||
      files === null ||
      divider === null ||
      heightGrip === null
    ) {
      return;
    }

    if (typeof repoState.detailsPanelHeight === "number")
      row.style.height = repoState.detailsPanelHeight + "px";
    let ratio = typeof repoState.detailsDivider === "number" ? repoState.detailsDivider : 0.45;
    const applyDivider = () => {
      const pct = (ratio * 100).toFixed(2) + "%";
      summary.style.width = pct;
      files.style.left = pct;
      divider.style.left = pct;
    };
    applyDivider();

    const drag = (onMove: (e: MouseEvent) => void, persist: () => void) => {
      const move = (e: MouseEvent) => onMove(e);
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        persist();
        this.saveState();
        sendMessage({
          command: "saveRepoState",
          repo: this.currentRepo!,
          state: repoState
        });
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    };

    divider.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const cell = divider.parentElement!; // the description <td> (position:relative)
      drag(
        (ev) => {
          const rect = cell.getBoundingClientRect();
          ratio = Math.min(0.9, Math.max(0.1, (ev.clientX - rect.left) / rect.width));
          applyDivider();
        },
        () => (repoState.detailsDivider = ratio)
      );
    });

    heightGrip.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const startHeight = row.getBoundingClientRect().height;
      let height = startHeight;
      drag(
        (ev) => {
          height = Math.min(800, Math.max(100, startHeight + (ev.clientY - startY)));
          row.style.height = height + "px";
          this.renderGraph();
        },
        () => (repoState.detailsPanelHeight = Math.round(height))
      );
    });
  }

  /** Build the `#commitDetails` row from a prepared summary fragment plus the
   *  file tree/list, insert it after the expanded commit, and wire up the file
   *  actions. Shared by the commit-details and commit-comparison views. */
  private renderCommitDetailsPanel(
    summaryHtml: string,
    fileChanges: GitFileChange[],
    fileTree: GitFolder
  ) {
    if (this.expandedCommit === null || this.expandedCommit.srcElem === null) return;
    const fileViewType = this.getFileViewType();
    // Shared inner content: summary + file tree/list + right-hand toolbar
    // (close button above the tree/list layout toggle).
    const inner =
      '<div id="commitDetailsSummary">' +
      summaryHtml +
      "</div>" +
      '<div id="commitDetailsFiles">' +
      this.cdvFilesHtml(fileChanges, fileTree, fileViewType) +
      "</table></div>" +
      // Draggable summary/files divider and bottom height grip (inline only).
      '<div id="detailsDivider"></div>' +
      '<div id="detailsResizeGrip"></div>' +
      '<div id="commitDetailsClose">' +
      svgIcons.close +
      "</div>" +
      '<div id="cdvFileViewToggle">' +
      '<div class="cdvFileViewBtn' +
      (fileViewType === "File Tree" ? " active" : "") +
      '" data-viewtype="File Tree" title="' +
      l10n.fileLayoutTree +
      '">' +
      svgIcons.fileTreeView +
      "</div>" +
      '<div class="cdvFileViewBtn' +
      (fileViewType === "File List" ? " active" : "") +
      '" data-viewtype="File List" title="' +
      l10n.fileLayoutList +
      '">' +
      svgIcons.fileListView +
      "</div>" +
      "</div>";

    const docked = this.isCdvDocked();
    const cdv = this.cdvIdentity();
    let newElem: HTMLElement;
    if (docked) {
      // Docked to bottom: a fixed panel below the graph rather than a row
      // inserted into the table, so the graph keeps its full height (no gap).
      newElem = document.createElement("div");
      newElem.id = "commitDetails";
      newElem.className = "docked";
      newElem.innerHTML = inner;
      document.body.appendChild(newElem);
      document.body.classList.add("cdvDocked");
    } else {
      newElem = document.createElement("tr");
      newElem.id = "commitDetails";
      newElem.innerHTML = '<td></td><td colspan="4">' + inner + "</td>";
      insertAfter(newElem, this.expandedCommit.srcElem);
      this.setupCdvResize(newElem); // height + divider drag, inline only
    }
    // The view this panel shows, for as long as it stands — see
    // {@link drawnCdvIdentity}.
    newElem.dataset.cdvIdentity = cdv ?? "";

    this.renderGraph();

    // Bringing the CDV into view belongs to *opening* it, not to drawing it.
    // renderTable re-renders the panel on every reload that leaves it open —
    // a Load More page, a soft refresh — and the user asked for none of those:
    // re-running this would drag them back to the expanded commit from
    // wherever they had scrolled to, which on the auto-load-on-scroll path
    // means fighting the scroll that triggered the load (ADR-0019: automatic
    // loading is browsing, and browsing must not move anything). So it runs
    // once per CDV, and again only when the CDV becomes a different one.
    if (cdv !== this.cdvBroughtIntoView) {
      this.cdvBroughtIntoView = cdv;
      this.centreOwedToDetails = null;
      const commitRow = this.expandedCommit.srcElem;
      const centre = this.config.autoCenterCommitDetailsView;
      if (docked && !centre) {
        // Docked, the panel opens over the bottom of the window rather than
        // under the row, so a row clicked low down is the one it covers
        // (#231). Not centring, the row only has to come out from under it,
        // and this is the very scroll the arrow keys make when they step onto
        // a row (#217's margin keeps it above the panel). With the panel
        // open, every arrow press also reopens it on the new row; a scroll of
        // any other size here would then nudge the page a second time, a
        // beat after the first, on every step past the panel's edge.
        if (typeof commitRow.scrollIntoView === "function") {
          commitRow.scrollIntoView({ block: "nearest" });
        }
      } else {
        // Inline, what has to be in sight is the commit's row down to the
        // panel's bottom, measured on screen rather than worked out from the
        // panel's `offsetTop`: that is measured from the table, and the table
        // starts lower by the conflict banner's height while one is shown
        // (#228); the panel's height, too, is the user's to drag. Docked, the
        // panel is not under the row, so it is the row alone (#231). Either
        // way the visible rows run from under the frozen header (#206) to
        // above the docked panel, if there is one (#217) — both read off a
        // commit row: a docked panel is a <div> under <body>, outside the
        // table and its scroll margins.
        const rowBox = commitRow.getBoundingClientRect();
        const delta = revealDelta(
          {
            top: rowBox.top,
            bottom: docked ? rowBox.bottom : newElem.getBoundingClientRect().bottom
          },
          { top: frozenHeaderHeight(), bottom: window.innerHeight - dockedCdvHeight() },
          centre
        );
        if (delta !== 0) window.scrollTo(0, window.pageYOffset + delta);
      }
    }

    document.getElementById("commitDetailsClose")!.addEventListener("click", () => {
      this.hideCommitDetails();
    });
    // Nothing this function binds goes through `addListenerToClass`. Only the
    // last of the three was actually leaking, but the panel is a surface the
    // dialog copies wholesale, and a scoped call sitting next to an unscoped one
    // is how the next class family gets bound the wrong way while reading
    // exactly like its neighbours (#144).
    this.addCdvListenerToClass("cdvFileViewBtn", "click", (e) => {
      const btn = <HTMLElement>(<Element>e.target).closest(".cdvFileViewBtn")!;
      this.setFileViewType(<GG.FileViewType>btn.dataset.viewtype);
    });
    this.attachCdvFileListeners();
    this.addCdvListenerToClass("commitBodyHash", "click", (e) => {
      let sourceElem = <HTMLElement>(<Element>e.target).closest(".commitBodyHash")!;
      // The chip is bound within the *panel*, but its destination is a *graph*
      // row: the click means "show me that commit in the graph", and what it
      // finds is handed to `loadCommitDetails` as the panel's next source. Two
      // roots one line apart, and they are not the same one — a docked panel is
      // not inside the table at all. See {@link graphRowByHash}.
      let row = this.graphRowByHash(sourceElem.dataset.hash!);
      if (row !== null) {
        if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "center" });
        this.loadCommitDetails(row);
      }
    });
    // The dialog renders these too: `commitSummaryHtml` emits `.commitBodyLink`
    // whether or not it is `interactive`, so asking for the non-interactive
    // rendering does not opt out of them. Their scope is the panel's rather than
    // the table's — a docked panel is not inside `#commitTable` at all.
    this.addCdvContextMenuListener("commitBodyLink", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      let sourceElem = <HTMLElement>(<Element>e.target).closest(".commitBodyLink")!;
      showContextMenu(
        <MouseEvent>e,
        [
          {
            title: l10n.copyLink,
            onClick: () => {
              sendMessage({
                command: "copyToClipboard",
                type: "Link",
                data: sourceElem.textContent ?? ""
              });
            }
          }
        ],
        sourceElem
      );
    });
  }

  /** The Commit Details View's root, named: the only binder
   *  {@link attachCdvFileListeners} or {@link renderCommitDetailsPanel} may use,
   *  binding within {@link cdvPanel} instead of across the whole document.
   *
   *  Scope belongs to the caller that knows what it renders, and the one this
   *  caller needs already existed: {@link cdvPanel}, drawn for the focus path by
   *  #113. Not a second scoping rule — the same one.
   *
   *  Binding, unlike {@link cdvFileRows}, must reach rows inside a *collapsed*
   *  folder as well: opening a folder unhides its rows without re-rendering
   *  anything, and nothing re-binds afterwards.
   *
   *  No panel means nothing to bind — but that is unreachable today rather than
   *  a case being handled: every caller has the panel in the document first.
   *  {@link renderCommitDetailsPanel} binds only after it has inserted the panel
   *  and reached into it by id, and both callers of
   *  {@link attachCdvFileListeners} are downstream of that. The check is here
   *  and not in {@link addGraphListenerToClass} because only this root can be
   *  missing — see {@link addScopedListenerToClass}.
   *
   *  **The rest of the family arrived with #144, and it needed a second scope
   *  rather than this one.** The dialog's copy of a commit also carries
   *  `.commitBodyLink` — the author and committer mailto links, which
   *  {@link commitSummaryHtml} emits whether or not it is `interactive` — and
   *  `tr.commit` rows of its own. The links are the panel's, so they bind
   *  through here. The commit rows are the *graph's*, and the graph is a
   *  different element: {@link addGraphListenerToClass} binds those within
   *  `#commitTable`. Neither scope contains the other — a docked panel is
   *  appended to `<body>`, outside the table entirely — so this is two
   *  boundaries because there are two surfaces, not two rules. */
  private addCdvListenerToClass(className: string, event: string, listener: EventListener) {
    const panel = this.cdvPanel();
    if (panel === null) return;
    this.addScopedListenerToClass(panel, className, event, listener);
  }

  /** {@link addCdvListenerToClass}'s context-menu pair, wiring both ways of
   *  raising one within {@link cdvPanel}. */
  private addCdvContextMenuListener(className: string, listener: EventListener) {
    const panel = this.cdvPanel();
    if (panel === null) return;
    this.addScopedContextMenuListener(panel, className, listener);
  }

  /** Wire up the file rows of the Commit Details View file tree/list. Called on
   *  each render of the panel and again whenever the file section is re-rendered
   *  by the tree/list layout toggle (the old rows are replaced wholesale).
   *
   *  **Every binding here goes through {@link addCdvListenerToClass}, never
   *  `addListenerToClass`.** Being called repeatedly is what makes that
   *  load-bearing: an unscoped bind reaches rows that this function's callers do
   *  not replace — the branch-redundancy dialog's — and leaves one more copy of
   *  each handler on them every time (#128). */
  private attachCdvFileListeners() {
    this.restoreCdvFileTabStop();
    this.addCdvListenerToClass("gitFolder", "click", (e) => {
      const sourceElem = <HTMLElement>(<Element>e.target!).closest(".gitFolder");
      const isOpen = !isGitFolderOpen(sourceElem);
      setGitFolderOpen(sourceElem, isOpen);
      // Both `!`s rest on the scope, not on luck: this handler only exists on
      // rows inside {@link cdvPanel}, and `clearExpandedCommit` removes that
      // panel and nulls `expandedCommit` in the same breath. Unscoped, the
      // dialog's rows kept the handler after the panel closed and this line
      // threw for every redraw the dialog had lived through (#128) — which is
      // why the fix is the scope rather than a null check here.
      alterGitFileTree(
        this.expandedCommit!.fileTree!,
        decodeURIComponent(sourceElem.dataset.folderpath!),
        isOpen
      );
      // Collapsing a folder can bury the row holding the list's tab stop.
      this.restoreCdvFileTabStop();
      this.saveState();
    });
    this.addCdvListenerToClass("gitFile", "click", (e) => {
      let sourceElem = <HTMLElement>(<Element>e.target).closest(".gitFile")!;
      if (this.expandedCommit === null) return;
      // If the entry is a known sub-repository (e.g. a changed submodule gitlink),
      // load it in GING instead of trying to diff the gitlink.
      const subrepo = this.subrepoForPath(decodeURIComponent(sourceElem.dataset.newfilepath!));
      if (subrepo !== null) {
        this.switchToRepo(subrepo);
        return;
      }
      if (!sourceElem.classList.contains("gitDiffPossible")) return;
      const { repo, commitHash, filePath, origin } = this.cdvFileRef(sourceElem);
      sendMessage({
        command: "viewDiff",
        repo,
        commitHash,
        fromHash: this.cdvFromHash,
        oldFilePath: decodeURIComponent(sourceElem.dataset.oldfilepath!),
        newFilePath: filePath,
        type: <GitFileChangeType>sourceElem.dataset.type,
        origin
      });
    });
    this.addCdvListenerToClass("cdvSelectionConflictCommit", "click", (e) => {
      const sourceElem = <HTMLElement>(<Element>e.target).closest(".cdvSelectionConflictCommit")!;
      // That commit's own change to the file: no `fromHash`, so the host diffs
      // it against its first parent.
      sendMessage({
        command: "viewDiff",
        repo: this.currentRepo!,
        commitHash: sourceElem.dataset.hash!,
        oldFilePath: decodeURIComponent(sourceElem.dataset.oldfilepath!),
        newFilePath: decodeURIComponent(sourceElem.dataset.newfilepath!),
        type: <GitFileChangeType>sourceElem.dataset.type
      });
    });
    this.addCdvListenerToClass("gitFileCopyPath", "click", (e) => {
      e.stopPropagation(); // don't also trigger the file's view-diff click
      let sourceElem = <HTMLElement>(<Element>e.target).closest(".gitFileCopyPath")!;
      sendMessage({
        command: "copyToClipboard",
        type: "File Path",
        data: decodeURIComponent(sourceElem.dataset.filepath!)
      });
    });
    this.addCdvContextMenuListener("gitFile", (e: Event) => {
      e.stopPropagation();
      if (this.expandedCommit === null) return;
      const sourceElem = <HTMLElement>(<Element>e.target).closest(".gitFile")!;
      const file = this.cdvFileRef(sourceElem);
      const { commitHash, filePath } = file;
      const fileType = sourceElem.dataset.type;
      const fromHash = this.cdvFromHash;
      const oldFilePath = decodeURIComponent(sourceElem.dataset.oldfilepath!);
      // A selection's diff with holes ends at a tree no commit in history
      // points at, so nothing that needs a real commit is offered on it — the
      // host's own items included, which are all about the revision (#553).
      const realRevision = this.cdvAtCommit;
      const revisionActions = fileType !== "D" && realRevision;
      // Per-action visibility; each action can be hidden via config.
      const v = viewState.contextMenuActionsVisibility.commitDetailsViewFile;
      const menu: ContextMenuElement[] = [];
      // Mirror the row's hover actions in the context menu.
      if (sourceElem.classList.contains("gitDiffPossible") && v.viewDiff) {
        menu.push({
          title: l10n.viewDiff,
          icon: "fileDiff",
          onClick: () =>
            sendMessage({
              command: "viewDiff",
              repo: file.repo,
              commitHash,
              fromHash,
              oldFilePath,
              newFilePath: filePath,
              type: <GitFileChangeType>fileType,
              origin: file.origin
            })
        });
      }
      // Open File / View File at Revision / View Diff with Working don't apply
      // to files deleted at this commit, nor to a diff with holes (mirrors the
      // hover-button availability).
      if (revisionActions && v.viewFileAtThisRevision) {
        menu.push({
          title: l10n.viewFileAtRevision,
          icon: "viewRevision",
          onClick: () => sendMessage({ command: "viewFileAtRevision", ...file })
        });
      }
      if (revisionActions && v.viewDiffWithWorkingFile) {
        menu.push({
          title: l10n.viewDiffWithWorking,
          icon: "compare",
          onClick: () => sendMessage({ command: "viewDiffWithWorking", ...file })
        });
      }
      if (revisionActions && v.openFile) {
        menu.push({
          title: l10n.openFile,
          icon: "openFile",
          onClick: () =>
            sendMessage({ command: "openFile", repo: this.currentRepo!, filePath, commitHash })
        });
      }
      // Resetting a deleted file's revision would just re-create it; offer it
      // only for files that still exist at this commit.
      if (revisionActions && v.resetFileToThisRevision) {
        menu.push({
          title: l10n.resetFileToRevision + ELLIPSIS,
          icon: "history",
          onClick: () => {
            this.confirmForRepo(
              fillTemplate(
                l10n.dialogResetFileConfirm,
                "<b><i>" + escapeHtml(filePath) + "</i></b>",
                "<b><i>" + abbrevCommit(commitHash) + "</i></b>"
              ),
              (repo) => sendMessage({ command: "resetFileToRevision", ...file, repo }),
              null
            );
          }
        });
      }
      if (v.copyFilePath) {
        menu.push({
          title: l10n.copyFilePath,
          onClick: () => {
            sendMessage({ command: "copyToClipboard", type: "File Path", data: filePath });
          }
        });
      }
      // What the rest of the page adds (`GraphInPage.addCdvFileMenuItems`):
      // the VS Code entry adds nothing, so its menu is as it was.
      const extra = realRevision
        ? cdvFileMenuItems?.({ ...file, oldFilePath, type: <GitFileChangeType>fileType })
        : undefined;
      if (extra !== undefined && extra.length > 0) {
        if (menu.length > 0) menu.push(null);
        menu.push(...extra);
      }
      showContextMenu(<MouseEvent>e, menu, sourceElem);
    });
    this.addCdvListenerToClass("gitFileOpen", "click", (e) => {
      e.stopPropagation(); // don't also trigger the file's view-diff click
      let sourceElem = <HTMLElement>(<Element>e.target).closest(".gitFileOpen")!;
      sendMessage({
        command: "openFile",
        repo: this.currentRepo!,
        filePath: decodeURIComponent(sourceElem.dataset.filepath!),
        commitHash: this.cdvHash
      });
    });
    this.addCdvListenerToClass("gitFileViewRev", "click", (e) => {
      e.stopPropagation(); // don't also trigger the file's view-diff click
      if (this.expandedCommit === null) return;
      sendMessage({ command: "viewFileAtRevision", ...this.cdvFileRef(<Element>e.target) });
    });
    this.addCdvListenerToClass("gitFileDiffWorking", "click", (e) => {
      e.stopPropagation(); // don't also trigger the file's view-diff click
      if (this.expandedCommit === null) return;
      sendMessage({ command: "viewDiffWithWorking", ...this.cdvFileRef(<Element>e.target) });
    });
  }

  /** The CDV file whose row `elem` is or sits in (as one of its hover buttons
   *  does), as the requests that read it name it. */
  private cdvFileRef(elem: Element): GG.CommitFileRef {
    const row = elem.closest<HTMLElement>(".gitFile")!;
    return {
      repo: this.currentRepo!,
      commitHash: this.cdvHash,
      filePath: decodeURIComponent(row.dataset.newfilepath!),
      origin: gitFileRowOrigin(row)
    };
  }

  /** The Commit Details View file layout: the per-repo choice when one has
   *  been made via the panel's toolbar, otherwise the global setting. */
  private getFileViewType(): GG.FileViewType {
    return this.gitRepos[this.currentRepo]?.fileViewType ?? this.config.fileViewType;
  }

  /** The avatar span of a commit table's author cell — empty until the image
   *  for that address has been fetched, and empty entirely when avatars are
   *  turned off. Shared with the branch-redundancy dialog's list. */
  public avatarHtml(email: string): string {
    if (!this.config.fetchAvatars) return "";
    return (
      '<span class="avatar" data-email="' +
      escapeHtml(email) +
      '">' +
      (typeof this.avatars[email] === "string"
        ? '<img class="avatarImg" src="' + this.avatars[email] + '">'
        : "") +
      "</span>"
    );
  }

  /** The Commit Details View's file section for a set of changes, in whichever
   *  layout the repo is set to. Shared with the branch-redundancy dialog so a
   *  commit's files read the same wherever they are shown.
   *
   *  **The dialog's file rows are inert, and that rests on three legs, not
   *  one.** (Its folders fold, by listeners the dialog binds on its own rows —
   *  `bindDialogFileList`, #145 — which read nothing of the panel's.) First,
   *  nothing here binds a listener — the generator emits markup only. Second,
   *  the panel's own binding stays out: {@link attachCdvFileListeners} goes
   *  through {@link addCdvListenerToClass}, scoped to {@link cdvPanel}. Third —
   *  and this leg is held up by something that is not about these rows at all —
   *  the rows ship at `tabindex="-1"` and match both `MENU_SOURCES` and
   *  `ACTIVATABLE`, whose handlers *are* still document-wide; what keeps them
   *  off is that the one document `keydown` listener returns as soon as
   *  `isDialogOpen()`, above every branch that reads either constant, and a
   *  dialog row exists only while a dialog is open.
   *
   *  **So check the third leg when #145 or #141 lands.** #145 would give these
   *  rows a tab stop, and #141 would contain focus in the dialog; either changes
   *  what can be focused here, and the third leg survives only because that
   *  early return outranks the branches — not because the rows are unreachable.
   *  The first two legs are this ticket's and hold on their own.
   *
   *  #141 has landed, and the third leg held: its Tab and Enter handling went
   *  *inside* that early return rather than in front of it, and its Tab stops
   *  are `tabIndex >= 0` only, so the rows — all at `-1` then — were never
   *  stepped onto.
   *
   *  #145 has landed too, and the third leg held again, though the rows are now
   *  reachable — one of them holds its list's tab stop, at `0`, so Tab does
   *  step onto that one. Its keys went inside
   *  the same early return (`dialogListKeydown`), and read neither constant:
   *  Enter and Space on a file are taken there and do nothing, and the menu
   *  key is never dispatched while a dialog stands.
   *
   *  This comment claimed inertness for years on a different ground that was never
   *  true — that the row actions are bound to the graph's expanded row — while
   *  the binding actually went through `addListenerToClass`, i.e.
   *  `document.getElementsByClassName`, which has no scope at all. Every call of
   *  `attachCdvFileListeners` reached every `.gitFile` on the page, the dialog's
   *  included, so after one redraw a click here sent `viewDiff` carrying the
   *  path from *that* row and the commit from the graph's expanded one, and each
   *  further redraw bound another copy (#128). The claim is kept, its reason
   *  replaced: an inert list is a property of who binds, not of who renders, and
   *  the next person to render a commit's files somewhere new inherits the
   *  claim only if they leave the scope alone. */
  public commitFilesHtml(fileChanges: GitFileChange[]): string {
    const fileTree = generateGitFileTree(fileChanges);
    if (this.config.fileTreeCompactFolders) compactGitFileTree(fileTree);
    return this.generateCdvFilesHtml(fileChanges, fileTree, this.getFileViewType());
  }

  private generateCdvFilesHtml(
    fileChanges: GitFileChange[],
    fileTree: GitFolder,
    fileViewType: GG.FileViewType,
    revisionActions = true
  ): string {
    const a11y = this.config.enhancedAccessibility;
    return fileViewType === "File List"
      ? generateGitFileListHtml(fileChanges, a11y, revisionActions)
      : generateGitFileTreeHtml(fileTree, fileChanges, a11y, revisionActions);
  }

  /** The Commit Details View's own file section, for what it shows now. A
   *  selection's diff with holes is diffed against a tree no commit points at,
   *  so its rows offer nothing that needs a real commit, and the files that
   *  depend on unselected commits follow them in a group of their own (#553).
   *  A selection with no diff to show has no files at all. */
  private cdvFilesHtml(
    fileChanges: GitFileChange[],
    fileTree: GitFolder,
    fileViewType: GG.FileViewType
  ): string {
    const drawn = this.cdvDrawnDiff;
    if (drawn?.kind === "noOuter" || drawn?.kind === "unsupported") return "";
    return (
      this.generateCdvFilesHtml(fileChanges, fileTree, fileViewType, this.cdvAtCommit) +
      (drawn?.kind === "holes" ? this.selectionConflictsHtml(drawn.conflicts) : "")
    );
  }

  /** The files of a selection with holes that depend on unselected commits,
   *  each with the selected commits that changed it, parent before child. Each
   *  commit opens its own change to the file — `C^..C` — since there is no
   *  diff of the selection to show for it (ruling 553-1 (b)). */
  private selectionConflictsHtml(conflicts: SelectionConflict[]): string {
    if (conflicts.length === 0) return "";
    let html =
      '<div class="cdvSelectionConflicts"><div class="cdvSelectionConflictsTitle">' +
      escapeHtml(l10n.dependsOnUnselected) +
      "</div><ul>";
    for (const conflict of conflicts) {
      html +=
        '<li class="cdvSelectionConflict" data-path="' +
        encodeURIComponent(conflict.path) +
        '"><span class="gitFileIcon">' +
        svgIcons.file +
        "</span>" +
        escapeHtml(conflict.path) +
        "<ul>";
      for (const commit of conflict.commits) {
        const idx = this.commitLookup[commit.hash];
        const subject = idx !== undefined ? this.commits[idx].message : "";
        html +=
          '<li><button type="button" class="cdvSelectionConflictCommit" data-hash="' +
          escapeHtml(commit.hash) +
          '" data-oldfilepath="' +
          encodeURIComponent(commit.oldFilePath) +
          '" data-newfilepath="' +
          encodeURIComponent(commit.newFilePath) +
          '" data-type="' +
          commit.type +
          '"><b>' +
          abbrevCommit(commit.hash) +
          "</b>" +
          (subject !== "" ? " " + escapeHtml(subject) : "") +
          "</button></li>";
      }
      html += "</ul></li>";
    }
    return html + "</ul></div>";
  }

  /** Switch the open Commit Details View between the tree and list file
   *  layouts: persist the choice for the repo, re-render the file section in
   *  place, and reflect the active state on the toggle buttons. */
  private setFileViewType(fileViewType: GG.FileViewType) {
    if (fileViewType !== "File Tree" && fileViewType !== "File List") return;
    if (fileViewType === this.getFileViewType()) return;
    // Nowhere to persist the choice to, so there is no choice to make. Reached
    // only through a Commit Details View left open over a panel that has since
    // lost its repository; {@link getFileViewType} already falls back to the
    // setting on the read side.
    const repoState = this.gitRepos[this.currentRepo];
    if (repoState === undefined) return;
    repoState.fileViewType = fileViewType;
    this.saveState();
    sendMessage({
      command: "saveRepoState",
      repo: this.currentRepo,
      state: repoState
    });

    const expanded = this.expandedCommit;
    const filesElem = document.getElementById("commitDetailsFiles");
    if (expanded === null || expanded.fileTree === null || filesElem === null) return;
    const fileChanges =
      expanded.compareHashes !== null
        ? (this.cdvSelectionDiff?.fileChanges ?? [])
        : expanded.commitDetails?.fileChanges;
    if (fileChanges === undefined) return;
    filesElem.innerHTML = this.cdvFilesHtml(fileChanges, expanded.fileTree, fileViewType);
    this.attachCdvFileListeners();
    const buttons = document.getElementsByClassName("cdvFileViewBtn");
    for (let i = 0; i < buttons.length; i++) {
      buttons[i].classList.toggle(
        "active",
        (<HTMLElement>buttons[i]).dataset.viewtype === fileViewType
      );
    }
  }
}

let contextMenu: HTMLElement,
  contextMenuSource: HTMLElement | null = null,
  // Whether the open menu's source was made focusable for the occasion, so that
  // closing removes only what opening added. The graph's own sources carry a
  // tabindex permanently now; a commit-message link is an <a href> and needs
  // none. What's left is anything else that grows a menu later.
  contextMenuSourceBorrowedFocus = false;
let dialog: HTMLElement,
  dialogBacking: HTMLElement,
  dialogMenuSource: HTMLElement | null = null,
  /** The open dialog's dismissal hook, if it declared one.
   *
   *  Held here rather than only inside the Dismiss button's click closure,
   *  because the button is not the only way a dialog closes unanswered: Escape
   *  closes one, and so do a background reload that finds its own progress
   *  dialog still up and the panel losing its repository. A hook wired to one
   *  of those routes is not a hook, it is a coincidence.
   *
   *  The five of them do quite different things, and it is worth not flattening
   *  that. The cleanup refetch clears the state a late answer would otherwise
   *  put back on screen; the cleanup scan stops work the host is still doing;
   *  the error dialog and the batch summary go and fetch what they were
   *  standing in front of (the conflict banner); the batch retry's decline ends
   *  a run that did real work, and opens a summary dialog of its own. What they
   *  share is only the occasion — the dialog is gone unanswered.
   *
   *  Who took it away is passed in ({@link DismissalReason}), because two of
   *  them answer differently for it (#134); the other three do the same either
   *  way. The cleanup scan's Stop is a "come
   *  back with what you found" contract, so after the user's dismissal the
   *  answer fills the list back in; after the system's nobody asked for it, and
   *  it would land over whatever the user is on by then. The retry offer taken
   *  away by the system was not declined — nobody answered — so the run is
   *  abandoned rather than summarised on the spot.
   *
   *  Set on every {@link showDialog}, including the ones that overwrite an open
   *  dialog, so a stale hook can never outlive its dialog. Overwriting does not
   *  *run* the hook it replaces: an answer that legitimately replaces the
   *  dialog it was awaited by is not a dismissal — `handleBranchCleanupOpen`
   *  builds the new `cleanupState` before rendering over the refetch dialog,
   *  and running that dialog's hook would null it straight back out. */
  dialogDismissAction: ((reason: DismissalReason) => void) | null = null,
  /** Where the standing run of dialogs took focus from; see {@link showDialog}. */
  dialogOpener: DialogOpener | null = null;
/**
 * Dialogs owed to the slot: each found it taken when it had something to say,
 * and waits here to raise itself once the slot is free. Oldest first, one per
 * free slot — paying one raises a dialog, and the next waits for that one to
 * close.
 *
 * A queue rather than a single slot (#253). Two abandoned batch runs can each
 * owe a summary before the user has closed anything, and a slot that held one
 * let the second write over the first, so the first run's failures were never
 * shown to anyone. Merging them into one summary was the other way out, and
 * the worse one: two runs may be different actions, each with its own title,
 * note and dismissal, and a merged dialog has to pick one of each.
 *
 * Each debt is owed in the repository the panel showed when it was run up,
 * and is dropped rather than paid once the panel shows another: an error, a
 * summary or a question about the repository the user has left would read as
 * being about the one on screen, and none of them names its repository.
 */
const owedDialogs: { raise: () => void; repo: string }[] = [];
function oweDialog(raise: () => void) {
  owedDialogs.push({ raise, repo: gitGraph.shownRepo() });
}
/** Pay the oldest dialog owed, now that the slot has emptied.
 *
 *  Called from {@link hideDialog} — the one place the slot is emptied — and run
 *  as a microtask, so that whatever the closing route does *next* has already
 *  had its turn: a Yes that fires off the next action and raises its progress
 *  dialog, a dismissal hook that opens a dialog of its own. If one of those
 *  claimed the slot, the debt stays owed and waits for the next close.
 *
 *  Only when nothing was owed *by this close*, though, and that is why the
 *  queue is read here rather than when the microtask runs. A close that runs
 *  up a debt — the system taking a retry offer away, whose hook abandons the
 *  run after the close (#134) — was a removal, not the slot freeing: paying
 *  anything at it, its own debt or an older one, would put a dialog straight
 *  back into the slot the removal emptied. Every debt then waits for the slot
 *  to free again.
 *
 *  It is deliberately not hung off `dialogDismissAction`. The slot frees for
 *  the user's dismissal, the system's, an answer, and a debt is owed whichever
 *  of those happened. What this waits for is the slot, not anyone's dismissal
 *  — except that the close which *ran up* a debt pays none. */
function payOwedDialog() {
  const due = owedDialogs[0];
  if (due === undefined) return;
  const owedAtClose = owedDialogs.length;
  queueMicrotask(() => {
    if (owedDialogs.length !== owedAtClose || owedDialogs[0] !== due || isDialogOpen()) return;
    // Debts from a repository the panel has left are dropped on the way to the
    // first one still owed here. One run up while the panel showed none — it
    // had just lost its repository, and the system took a retry offer down
    // with it — names none to have left, and is paid wherever the panel is.
    const repo = gitGraph.shownRepo();
    let next = owedDialogs.shift();
    while (next !== undefined && next.repo !== "" && next.repo !== repo) {
      next = owedDialogs.shift();
    }
    next?.raise();
  });
}
/** Whether the dialog up is the user's: one that asks or tells them something,
 *  as against a progress dialog, which is the webview narrating a wait. The
 *  same line {@link hideReloadOwnedOverlays} draws, by the same mark, and for
 *  the same reason it is an existence check rather than an identity. */
function usersDialogStands(): boolean {
  return isDialogOpen() && document.getElementById("actionRunning") === null;
}
/**
 * Raise a dialog a host answer brings: now, over an empty slot or a progress
 * dialog; owed until the slot frees, over a dialog of the user's (#243).
 *
 * An answer arrives when the host is done, not when the user is, and
 * {@link showDialog} writes over whatever is up and runs no hook for it. Over
 * the action's own progress dialog that is the point — the answer is what the
 * wait was for. But a progress dialog can be dismissed while the work goes on,
 * a request may raise none at all, and either leaves the user free to open a
 * question of their own before the answer lands; written over, that question
 * goes with its answers, and a form with what was typed into it. The answers
 * that can tell their own dialog by owner already do (#127, `progressDialogOwnedBy`),
 * and drop themselves when it has gone. These cannot be dropped: they are
 * what the user is owed for a request they made — git's refusal, the details
 * asked for — so they wait, behind anything owed before them.
 *
 * Not in `showDialog` itself. A delegated action's dialog takes the slot by
 * design, abandoning a retry offer it lands on (see `abandonBatchRun`); the
 * owner-checked answers replace the dialog they own; and every other raise
 * comes from a gesture, which a standing dialog leaves no way to make (#141) —
 * including the ones a gesture shares with an answer, such as `loadFindMatch`,
 * which a Find step reaches at once or when its branch index lands, and which
 * comes through here either way. The rule belongs to the answers, so it is
 * written where they arrive.
 */
function raiseAnswerDialog(raise: () => void) {
  if (usersDialogStands()) oweDialog(raise);
  else raise();
}
/**
 * Ask in the graph's own dialog whether to go on, as an answer the host
 * brought (#407): for a desktop screen that shares the graph's page, the
 * working tree panel, whose questions are the page's to ask rather than the
 * host prompts' (ADR-0027). Raised as {@link raiseAnswerDialog} raises one, so
 * a question of the user's standing at the time is not written over.
 * `actionName` is plain text; `html` is markup, escaped by the caller.
 */
export function askInGraphDialog(html: string, actionName: string, confirmed: () => void): void {
  raiseAnswerDialog(() =>
    showDialog(
      html,
      escapeHtml(actionName),
      l10n.dialogCancel,
      () => {
        hideDialog();
        confirmed();
      },
      null
    )
  );
}
/**
 * Say `message`, plain text, in the graph's own dialog, as an answer the host
 * brought: for a desktop screen that shares the graph's page — the merge
 * editor (#707), once it has closed on a save git refused. Raised as
 * {@link askInGraphDialog} raises its question.
 */
export function tellInGraphDialog(message: string): void {
  raiseAnswerError(escapeHtml(message));
}
/** {@link raiseAnswerDialog} for the commonest answer: the request was refused. */
function raiseAnswerError(
  message: string,
  reason: string | null = null,
  onDismiss?: (reason: DismissalReason) => void
) {
  raiseAnswerDialog(() => showErrorDialog(message, reason, null, onDismiss));
}
/** Marks what arrives in `<body>` while a dialog stands — a docked Commit
 *  Details View rebuilt by a background reload — inert like the rest. */
const lateBackgroundObserver = new MutationObserver((records) => {
  for (const record of records) {
    record.addedNodes.forEach((node) => {
      if (node instanceof Element && node.parentElement === document.body) markInert(node, true);
    });
  }
});
// "Remember my choice" values per dialog key, seeded from the extension host at
// load and updated optimistically on each confirm (the save message is one-way).
let dialogMemory: GG.DialogMemoryStore;
let gitGraph: GitGraphView;
/** The graph view the page's `viewState` and the webview's saved state
 *  describe — built once, by {@link startGitGraphView}. */
function createGitGraphView(): GitGraphView {
  return new GitGraphView(
    viewState.repos,
    viewState.lastActiveRepo,
    {
      autoCenterCommitDetailsView: viewState.autoCenterCommitDetailsView,
      commitDetailsViewLocation: viewState.commitDetailsViewLocation,
      branchLabelsAlignedToGraph:
        viewState.referenceLabelAlignment ===
        "Branches (aligned to the graph) & Tags (on the right)",
      tagLabelsRightAligned: viewState.referenceLabelAlignment !== "Normal",
      combineLocalAndRemoteBranchLabels: viewState.combineLocalAndRemoteBranchLabels,
      dialogDeleteBranchForceDelete: viewState.dialogDeleteBranchForceDelete,
      dialogCherryPickNoCommit: viewState.dialogCherryPickNoCommit,
      dialogAddTagType: viewState.dialogAddTagType,
      dialogCreateBranchCheckOut: viewState.dialogCreateBranchCheckOut,
      dialogMergeNoFastForward: viewState.dialogMergeNoFastForward,
      dialogMergeSquash: viewState.dialogMergeSquash,
      dialogResetMode: viewState.dialogResetMode,
      customBranchGlobPatterns: viewState.customBranchGlobPatterns,
      customEmojiShortcodeMappings: viewState.customEmojiShortcodeMappings,
      enhancedAccessibility: viewState.enhancedAccessibility,
      fetchAvatars: viewState.fetchAvatars,
      fileTreeCompactFolders: viewState.fileTreeCompactFolders,
      fileViewType: viewState.fileViewType,
      graphColours: viewState.graphColours,
      graphStyle: viewState.graphStyle,
      grid: { x: 16, y: 24, offsetX: 8, offsetY: 12, expandY: 250 },
      initialLoadCommits: viewState.initialLoadCommits,
      issueLinkingRegex: viewState.issueLinkingRegex,
      issueLinkingUrl: viewState.issueLinkingUrl,
      loadMoreAutomatically: viewState.loadMoreAutomatically,
      loadMoreCount: viewState.loadMoreCount,
      markdown: viewState.markdown,
      muteCommitsNotAncestorsOfHead: viewState.muteCommitsNotAncestorsOfHead,
      muteMergeCommits: viewState.muteMergeCommits,
      signCommits: viewState.signCommits,
      onLoadScrollToHead: viewState.onLoadScrollToHead,
      showCurrentBranchByDefault: viewState.showCurrentBranchByDefault,
      uncommittedChangesAtHead: viewState.uncommittedChangesAtHead,
      showSpecificBranches: viewState.showSpecificBranches,
      showRemoteBranches: viewState.showRemoteBranches,
      showTags: viewState.showTags
    },
    vscode.getState() ?? null
  );
}

/* Conflict prediction (merge dialogs) */
// Correlates an async predictConflicts response with the dialog that asked for
// it: only one dialog is open at a time, but a stale response from a previous
// dialog must not fill a newer one.
let conflictPredictionSeq = 0;
function conflictPredictionPlaceholder(repo: string, theirs: string): string {
  const token = ++conflictPredictionSeq;
  sendMessage({ command: "predictConflicts", repo, ours: "HEAD", theirs, token });
  return (
    '<br><span id="conflictPrediction" class="conflictPrediction checking" data-token="' +
    token +
    '">' +
    escapeHtml(l10n.conflictPredictionChecking) +
    "</span>"
  );
}

/* Branch redundancy (on-demand check) */
// Correlates an answer with the request that asked for it. The check runs a
// merge and may scan history, so it can outlive the dialog that started it: a
// late answer must neither replace whatever the user opened in the meantime nor
// reappear after they dismissed the "checking" dialog.
let redundancyCheckSeq = 0;
/** The progress dialog the latest check raised. The sequence says the answer
 *  is to the latest request; this says that request's dialog is still up. */
let redundancyDialogOwner = 0;
/** The repo the open dialog is reporting on, for its lazy detail requests. */
let redundancyRepo: string | null = null;
/** The dialog's commit rows are one roving group (#145): one tab stop, Up/Down
 *  between them, Enter or Space to expand. Each dialog brings fresh rows, so a
 *  holder left over from the last one is simply disconnected. */
const redundancyRowTabStop = new RovingTabStop();

/** A commit row of the redundancy dialog's list, asked of elements already
 *  known to be in `#dialog` — never a bare `tr.commit`: the graph's rows carry
 *  the same class (#144). */
const REDUNDANCY_ROW = ".commitList tr.commit";

/** The open dialog's commit rows, in order. */
function redundancyCommitRows(): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(REDUNDANCY_ROW));
}

/** Ask whether `branch` still has anything to contribute to the default branch.
 *  Deliberately reports and forgets: the answer is a snapshot, and folding it
 *  into the always-on merged badge would break that badge's "safe to delete"
 *  promise (ADR-0006). */
function requestBranchRedundancy(repo: string, branch: string) {
  redundancyRepo = repo;
  redundancyDialogOwner = showActionRunningDialog(l10n.redundancyChecking);
  sendMessage({ command: "branchRedundancy", repo, branch, token: ++redundancyCheckSeq });
}

function showBranchRedundancy(branch: string, result: BranchRedundancy, token: number) {
  if (token !== redundancyCheckSeq || progressDialogOwnedBy(redundancyDialogOwner) === null) return;
  const message = branchRedundancyMessage(branch, result) + branchRedundancyBasis(result);
  // A redundant branch, and every branch we couldn't judge, is a one-line
  // answer with nothing to list. Those stay plain centred alerts: the wide
  // left-aligned box exists to hold the commit table, and wrapping it round a
  // single sentence just makes the dialog look like something failed to load.
  const list =
    result.kind === "unmerged" && result.commits.length > 0 ? redundancyCommitList(result) : "";
  showDialog(
    list === ""
      ? message
      : '<div class="redundancyResult"><span class="redundancySummary">' +
          message +
          "</span>" +
          list +
          "</div>",
    null,
    l10n.dialogDismiss,
    null,
    null
  );
  const rows = redundancyCommitRows();
  for (const row of rows) row.addEventListener("click", () => toggleRedundancyCommit(row));
  if (rows.length > 0) redundancyRowTabStop.set(rows[0]);
}

/* The rebase dialogs' replay checklist (#172) */
/**
 * The open rebase dialog's replay list and its ticks.
 *
 * Module-level for the same reason `cleanupState` is: the checkboxes live in
 * the dialog's markup, and the handlers that read them are re-bound whenever
 * that markup is rewritten.
 */
let rebasePickState: {
  replay: RebaseReplay;
  /** Hashes still ticked. Opens as every commit on the list for the plain
   *  rebase, and as the selected ones for a range rebase ({@link openRebasePick}). */
  checked: Set<string>;
  /** The rebase the dialog is asking about, as git spells it. */
  range: RebasePickRange;
  /** The line the dialog prints for a command. Supplied by the dialog because
   *  only it knows how to write its own refs; fed the same command the message
   *  is built from, so the two cannot disagree (ADR-0022). */
  preview: (command: RebasePickCommand) => string;
  /** The **子分支** the dialog offers to move along (#706), or null when it
   *  offers none: a list that may be short, or nothing to replay. */
  children: RebaseChildrenPick | null;
} | null = null;

/**
 * The open rebase dialog's 「一併搬動子分支」 (#194, #706): the rebaseChildren
 * query's answer (#701) and what the user did with it.
 *
 * The answer arrives after the dialog has opened, so the section it fills is
 * drawn into the dialog then ({@link showRebaseChildren}).
 */
interface RebaseChildrenPick {
  /** Correlates the answer with the dialog that asked; a late one for a dialog
   *  since closed or reopened is dropped. */
  token: number;
  /** The tip the query was asked about, as git's argument: a branch name, a
   *  hash, or `HEAD` for a detached one. The answer only holds for that tip, so
   *  a command for another one carries no children. */
  tip: string;
  /** The answer, once it came and when git could give one. */
  answer: RebaseChildren | null;
  /** Whether 「一併搬動子分支」 is ticked. */
  move: boolean;
  /** The child branches still ticked, by name. Every movable one to start
   *  with: ticking the option is choosing them, and each can then be unticked. */
  chosen: Set<string>;
  /** Whether "Remember my choice" is ticked, and whether there was a choice to
   *  remember when the dialog opened — as the merge dialog's form keeps them. */
  remember: boolean;
  hadMemory: boolean;
}

/** The dialogMemory key 「一併搬動子分支」 is remembered under, and the input
 *  name its value is kept by (see dialogMemory.ts). */
const REBASE_CHILDREN_MEMORY = "rebaseChildren";
const REBASE_CHILDREN_MOVE_INPUT = "moveChildren";
let rebaseChildrenSeq = 0;

/** A rebase that moves the commit selection (#554): the range it bounds, and
 *  the selected commits the dialog opens ticked. */
interface SelectionRebase {
  range: RebaseOntoRange;
  selected: readonly string[];
}

/** The range a rebase replays, in the spellings git's arguments take. */
interface RebasePickRange {
  /** Where the commits land — git's `<newBase>`. */
  newBase: string;
  /** The exclusive lower bound of the range — git's `<upstream>`. */
  upstream: string;
  /** How the tip is spelled to git — git's `<branch>`. A branch name whenever
   *  one is on the tip, so git moves the branch; null leaves the argument off
   *  and lets git use HEAD, which is what the plain rebase does. */
  tip: string | null;
}

/**
 * The git command a plan actually becomes, once the range's spelling is taken
 * into account — everything but the repository.
 *
 * Both the printed line and the message sent are read off this one value, so
 * the dialog cannot print one command and run another (ADR-0022).
 */
type RebasePickCommand =
  /** Whatever this dialog ran before the list existed. */
  | { kind: "unchanged" }
  /** The plain `--onto` form, with the lower bound moved forward. */
  | { kind: "onto"; newBase: string; upstream: string; tip: string }
  /** The interactive form, with a todo we write. */
  | { kind: "interactive"; newBase: string; upstream: string; tip: string | null; todo: string }
  /** The interactive form carrying the chosen 子分支 along, with a todo the
   *  backend writes (ADR-0038): the `rebaseWithChildren` action, field for
   *  field. */
  | ({ kind: "withChildren" } & ActionPayload<"rebaseWithChildren">)
  /** Nothing to run; the dialog says why instead. */
  | { kind: "none" };

/** Whether a command runs `git rebase --interactive`, which is what the printed
 *  line says of it. */
function isInteractiveRebase(command: RebasePickCommand): boolean {
  return command.kind === "interactive" || command.kind === "withChildren";
}

/** The child branches the ticks carry along for a rebase of `tip`: none unless
 *  the answer is in, git can move them, 「一併搬動子分支」 is ticked, and the
 *  answer was given for this very tip. */
function rebaseChildrenChosen(
  children: RebaseChildrenPick | null,
  tip: string | null
): { name: string; expectedTip: string }[] {
  if (children === null || children.answer === null) return [];
  if (!children.answer.supported || !children.move || children.tip !== (tip ?? "HEAD")) return [];
  return children.answer.children
    .filter((child) => children.chosen.has(child.name))
    .map((child) => ({ name: child.name, expectedTip: child.tip }));
}

/** The replay list with the current ticks on it — what the plan, the todo and
 *  the ticked count are all worked out from. */
function rebasePickCommits(): RebaseCommit[] {
  const state = rebasePickState;
  if (state === null) return [];
  return state.replay.commits.map((commit) => ({
    hash: commit.hash,
    message: commit.message,
    parentHashes: commit.parentHashes,
    keep: state.checked.has(commit.hash)
  }));
}

/**
 * The plan a set of ticks makes.
 *
 * The untouched case is answered here rather than handed to `planRebase`, and
 * that is the whole point of the wrapper: a dialog nobody has touched must run
 * exactly the command it always ran, and `planRebase` reads an *empty* list as
 * "everything was unticked". An empty list is not that — a range with nothing
 * to replay is a fast-forward, which git performs. Written this way, "unticking
 * nothing cannot change what runs" is structural rather than derived.
 */
function rebasePickPlan(commits: readonly RebaseCommit[]): RebasePlan {
  if (commits.every((commit) => commit.keep)) return { kind: "unchanged" };
  return planRebase(commits);
}

/**
 * The command the current ticks make, for a tip settled now rather than when
 * the dialog opened — the range dialog's branch select is answered at the same
 * moment the dialog itself is.
 */
function rebasePickCommand(tip: string | null): RebasePickCommand {
  const state = rebasePickState;
  if (state === null) return { kind: "unchanged" };
  const commits = rebasePickCommits();
  const plan = rebasePickPlan(commits);
  const { newBase, upstream } = state.range;
  // Child branches change the command whatever the ticks are, but not an empty
  // list: that is still no rebase at all, children or not. With none chosen the
  // command is the one the ticks alone make, so an option ticked and every
  // child unticked runs what the untouched dialog runs.
  const children = rebaseChildrenChosen(state.children, tip);
  if (plan.kind !== "empty" && children.length > 0) {
    return {
      kind: "withChildren",
      newBase,
      upstream,
      tip,
      picks: commits.map(({ hash, message, keep }) => ({ hash, message, keep })),
      children
    };
  }
  switch (plan.kind) {
    case "empty":
      return { kind: "none" };
    case "unchanged":
      return { kind: "unchanged" };
    case "interactive":
      return { kind: "interactive", newBase, upstream, tip, todo: plan.todo };
    case "narrowed":
      // A narrowed range still needs git's `<branch>` to move a branch, and a
      // rebase aimed at a detached HEAD has none to give. The interactive form
      // replays the same commits — the dropped ones spelled as `drop` lines —
      // so it is the same rebase written the other way, not a different one.
      return tip === null
        ? { kind: "interactive", newBase, upstream, tip, todo: rebaseTodo(commits) }
        : { kind: "onto", newBase, upstream: plan.upstream, tip };
  }
}

/** Wrap a printed command line, or print nothing when there is no command. */
function rebasePickCommandHtml(line: string | null): string {
  return line === null ? "" : '<span class="commandPreview">' + escapeHtml(line) + "</span>";
}

/** The list, newest first — the graph's own order, so the rows read against the
 *  graph behind the dialog rather than against git's todo. */
function rebasePickList(state: NonNullable<typeof rebasePickState>): string {
  // A list that may be short cannot be edited: the ticks would then drop
  // commits the user was never shown. The rows are still worth showing, so they
  // are shown and disabled, and the notice above says why.
  const disabled = state.replay.incomplete ? " disabled" : "";
  return (
    '<div class="rebasePickList"><table>' +
    state.replay.commits
      .toReversed()
      .map(
        (commit) =>
          '<tr class="rebasePickRow"><td><label><input type="checkbox" data-hash="' +
          escapeHtml(commit.hash) +
          '"' +
          (state.checked.has(commit.hash) ? " checked" : "") +
          disabled +
          "/><span>" +
          escapeHtml(
            replaceEmojiShortcodes(commit.message, viewState.customEmojiShortcodeMappings)
          ) +
          '</span></label></td><td class="rebasePickHash" title="' +
          escapeHtml(commit.hash) +
          '">' +
          abbrevCommit(commit.hash) +
          "</td></tr>"
      )
      .join("") +
    "</table></div>"
  );
}

/**
 * Open a checklist over `replay` and return the markup for it.
 *
 * `selected` is the commit selection a range rebase moves, and the list opens
 * with just those of its commits ticked — the replay list ∩ the selection
 * (#554, ADR-0037). Null, for the plain rebase, ticks every commit on it. So
 * does a list that may be short: it is shown disabled and cannot be edited,
 * and unticked rows there would drop commits the user can neither see nor
 * tick back, where every row ticked runs the command git resolves for itself
 * ({@link RebaseReplay.incomplete}).
 *
 * The caller puts it under the dialog's own question and then calls
 * {@link bindRebasePickHandlers}; the dialog helpers render synchronously, so
 * the rows exist by the time they return.
 */
function openRebasePick(
  replay: RebaseReplay,
  range: RebasePickRange,
  preview: (command: RebasePickCommand) => string,
  selected: readonly string[] | null,
  repo: string
): string {
  const ticked =
    selected === null || replay.incomplete
      ? replay.commits
      : replay.commits.filter((commit) => selected.includes(commit.hash));
  // 子分支 are offered only over a list that can be trusted whole: the move
  // writes the parent's commits into one todo with them, and a list that may
  // be short would leave commits out of it that nobody was shown.
  const offerChildren = !replay.incomplete && replay.commits.length > 0;
  const state = {
    replay,
    checked: new Set(ticked.map((commit) => commit.hash)),
    range,
    preview,
    children: offerChildren ? requestRebaseChildren(repo, range.upstream, range.tip) : null
  };
  rebasePickState = state;
  return (
    '<div class="rebasePick"><div id="rebasePickCommand">' +
    rebasePickPreviewHtml(state) +
    "</div>" +
    (replay.commits.length === 0 ? "" : rebasePickList(state)) +
    (state.children === null ? "" : '<div id="rebaseChildren" class="rebaseChildren"></div>') +
    "</div>"
  );
}

/** What the dialog prints for the command the ticks make now: the dialog's own
 *  line, and under it the `update-ref` lines of the 子分支 the todo moves. Both
 *  are read off the one command the message is built from (ADR-0022). */
function rebasePickPreviewHtml(state: NonNullable<typeof rebasePickState>): string {
  const command = rebasePickCommand(state.range.tip);
  return (
    state.preview(command) +
    (command.kind === "withChildren"
      ? command.children
          .map(
            (child) =>
              '<span class="commandPreview rebaseUpdateRef">' +
              escapeHtml("update-ref refs/heads/" + child.name) +
              "</span>"
          )
          .join("")
      : "")
  );
}

/** Reprint the command after anything that can change it. */
function redrawRebasePickCommand() {
  const state = rebasePickState;
  const printed = document.getElementById("rebasePickCommand");
  if (state !== null && printed !== null) printed.innerHTML = rebasePickPreviewHtml(state);
}

/** Wire the row ticks. Re-bound after every render, since each replaces the
 *  markup they hang off. */
function bindRebasePickHandlers() {
  document.querySelectorAll<HTMLInputElement>("#dialog .rebasePickRow input").forEach((box) => {
    box.addEventListener("change", () => {
      const state = rebasePickState;
      if (state === null) return;
      const hash = box.dataset.hash!;
      if (box.checked) state.checked.add(hash);
      else state.checked.delete(hash);
      redrawRebasePickCommand();
    });
  });
}

/**
 * Ask which 子分支 a rebase of `<upstream>..<tip>` has (#701), for the dialog
 * opening now, and start its 「一併搬動子分支」 off as last remembered —
 * unticked when nothing is.
 *
 * `tip` is the rebased branch's name, so that branch is kept out of its own
 * children; null is a detached HEAD, asked as `HEAD`, which is also what the
 * backend asks again with before it runs (ADR-0038).
 */
function requestRebaseChildren(
  repo: string,
  upstream: string,
  tip: string | null
): RebaseChildrenPick {
  const token = ++rebaseChildrenSeq;
  const asked = tip ?? "HEAD";
  sendMessage({ command: "rebaseChildren", repo, upstream, tip: asked, token });
  const memory = dialogMemory[REBASE_CHILDREN_MEMORY];
  return {
    token,
    tip: asked,
    answer: null,
    move: memory?.[REBASE_CHILDREN_MOVE_INPUT] === "checked",
    chosen: new Set(),
    remember: memory !== undefined,
    hadMemory: memory !== undefined
  };
}

/**
 * Ask again for another tip: the range dialog's branch select settles which
 * branch git moves, and the children are the branches other than that one.
 * Until the new answer is in, the option is gone and the command is the one
 * the ticks alone make.
 */
function reaskRebaseChildren(repo: string, tip: string) {
  const state = rebasePickState;
  if (state === null || state.children === null) return;
  state.range = { ...state.range, tip };
  state.children = requestRebaseChildren(repo, state.range.upstream, tip);
  const box = document.getElementById("rebaseChildren");
  if (box !== null) box.innerHTML = "";
  redrawRebasePickCommand();
}

/** The rebaseChildren query's answer, drawn into the dialog that asked for it
 *  if it is still open. */
function showRebaseChildren(msg: { token: number; result: RebaseChildren | null }) {
  const children = rebasePickState?.children;
  if (children === undefined || children === null || msg.token !== children.token) return;
  if (document.getElementById("rebaseChildren") === null) return;
  children.answer = msg.result;
  children.chosen = new Set((msg.result?.children ?? []).map((child) => child.name));
  renderRebaseChildren();
}

/** Why a skipped child branch stays where it is, one sentence each. */
function rebaseChildSkipReason(reason: RebaseChildSkipReason): string {
  switch (reason) {
    case "checkedOutElsewhere":
      return l10n.dialogRebaseChildrenSkippedCheckedOutElsewhere;
    case "squashedMergeSide":
      return l10n.dialogRebaseChildrenSkippedSquashedMergeSide;
    case "containsMerge":
      return l10n.dialogRebaseChildrenSkippedContainsMerge;
  }
}

/**
 * The section 「一併搬動子分支」 fills: nothing when there are no 子分支 (or
 * git could not say); one line saying git 2.38+ is needed when this git cannot
 * move them; otherwise the option, and once it is ticked every child branch —
 * nested ones indented under their parent child, each with its own commit
 * count and a tick of its own — with the skipped ones below, unticked,
 * untickable, and why.
 */
function rebaseChildrenHtml(children: RebaseChildrenPick): string {
  const answer = children.answer;
  if (answer === null || answer.children.length + answer.skipped.length === 0) return "";
  if (!answer.supported) {
    return (
      '<span class="dialogNote rebaseChildrenUnsupported">' +
      escapeHtml(l10n.dialogRebaseChildrenUnsupported) +
      "</span>"
    );
  }
  const option = (id: string, checked: boolean, label: string) =>
    '<tr><td><span class="dialogFormCheckbox"><label><input id="' +
    id +
    '" type="checkbox"' +
    (checked ? " checked" : "") +
    "/>" +
    escapeHtml(label) +
    "</label></span></td></tr>";
  let html =
    '<table class="dialogForm single">' +
    option("rebaseChildrenMove", children.move, l10n.dialogRebaseChildrenMove) +
    option("rebaseChildrenRemember", children.remember, l10n.dialogRememberChoice) +
    "</table>";
  if (!children.move) return html;
  // `children` lists a parent child before the ones nested under it.
  const depth = new Map<string, number>();
  for (const child of answer.children) {
    depth.set(child.name, child.parent === null ? 0 : (depth.get(child.parent) ?? 0) + 1);
  }
  const indent = (name: string) => ' style="padding-left: ' + 1.5 * (depth.get(name) ?? 0) + 'em"';
  html +=
    '<div class="rebasePickList rebaseChildrenList"><table>' +
    answer.children
      .map(
        (child) =>
          '<tr class="rebaseChildRow"><td><label' +
          indent(child.name) +
          '><input type="checkbox" data-name="' +
          escapeHtml(child.name) +
          '"' +
          (children.chosen.has(child.name) ? " checked" : "") +
          "/><span>" +
          escapeHtml(child.name) +
          '</span></label></td><td class="rebaseChildCommits">' +
          escapeHtml(fillTemplate(l10n.dialogRebaseChildrenOwnCommits, String(child.ownCommits))) +
          "</td></tr>"
      )
      .join("") +
    answer.skipped
      .map(
        (child) =>
          '<tr class="rebaseChildRow rebaseChildSkipped"><td colspan="2"><label>' +
          '<input type="checkbox" disabled data-name="' +
          escapeHtml(child.name) +
          '"/><span>' +
          escapeHtml(child.name) +
          '</span></label><span class="dialogNote rebaseChildSkipReason">' +
          escapeHtml(rebaseChildSkipReason(child.reason)) +
          "</span></td></tr>"
      )
      .join("") +
    "</table></div>";
  return html;
}

/** Draw the section from its state and wire it; every change redraws it, and
 *  the command with it. */
function renderRebaseChildren() {
  const children = rebasePickState?.children;
  const box = document.getElementById("rebaseChildren");
  if (children === undefined || children === null || box === null) return;
  box.innerHTML = rebaseChildrenHtml(children);
  document.getElementById("rebaseChildrenMove")?.addEventListener("change", (e) => {
    children.move = (<HTMLInputElement>e.target).checked;
    renderRebaseChildren();
  });
  document.getElementById("rebaseChildrenRemember")?.addEventListener("change", (e) => {
    children.remember = (<HTMLInputElement>e.target).checked;
  });
  box.querySelectorAll<HTMLInputElement>(".rebaseChildRow input:not(:disabled)").forEach((tick) => {
    tick.addEventListener("change", () => {
      if (tick.checked) children.chosen.add(tick.dataset.name!);
      else children.chosen.delete(tick.dataset.name!);
      redrawRebasePickCommand();
    });
  });
  redrawRebasePickCommand();
}

/** On consent, keep or forget 「一併搬動子分支」 as "Remember my choice" says
 *  — the merge dialog's rule ({@link saveOrForgetDialogMemory}), for an option
 *  drawn after its dialog opened, and so only when it was drawn. */
function saveRebaseChildrenMemory() {
  const children = rebasePickState?.children;
  const answer = children?.answer;
  if (children === undefined || children === null || answer === null || answer === undefined)
    return;
  if (!answer.supported || answer.children.length + answer.skipped.length === 0) return;
  if (children.remember) {
    const remembered = { [REBASE_CHILDREN_MOVE_INPUT]: children.move ? "checked" : "unchecked" };
    dialogMemory[REBASE_CHILDREN_MEMORY] = remembered;
    sendMessage({
      command: "saveDialogMemory",
      dialogKey: REBASE_CHILDREN_MEMORY,
      values: remembered
    });
  } else if (children.hadMemory) {
    delete dialogMemory[REBASE_CHILDREN_MEMORY];
    sendMessage({ command: "saveDialogMemory", dialogKey: REBASE_CHILDREN_MEMORY, values: null });
  }
}

/**
 * Run the rebase the ticks chose, or say why there is none to run.
 *
 * `sendUnchanged` is a closure rather than a message shape so that the
 * untouched path stays the caller's *existing* message, field for field.
 */
function sendRebasePick(repo: string, command: RebasePickCommand, sendUnchanged: () => void) {
  saveRebaseChildrenMemory();
  switch (command.kind) {
    case "none":
      showErrorDialog(l10n.dialogRebasePickNothingChecked, null, null);
      return;
    case "unchanged":
      sendUnchanged();
      break;
    case "onto":
      sendMessage({
        command: "rebaseOnto",
        repo,
        newBase: command.newBase,
        upstream: command.upstream,
        tip: command.tip
      });
      break;
    case "interactive":
      sendMessage({
        command: "rebaseInteractive",
        repo,
        newBase: command.newBase,
        upstream: command.upstream,
        tip: command.tip,
        todo: command.todo
      });
      break;
    case "withChildren":
      sendMessage({
        command: "rebaseWithChildren",
        repo,
        newBase: command.newBase,
        upstream: command.upstream,
        tip: command.tip,
        picks: command.picks,
        children: command.children
      });
      break;
  }
  showActionRunningDialog(l10n.rebasing);
}

/* Branch cleanup (the candidate dialog) */
/** The open cleanup dialog's state. */
let cleanupState: {
  repo: string;
  payload: GG.BranchCleanupPayload;
  /** The rows whose tick the user has set: a deep check or a fetch replaces the
   *  whole list, and leaves those as they are (see `mergeCheckedRefs`). */
  settled: Set<string>;
  checked: Set<string>;
  /** A one-off line above the list: a stopped scan, a failed fetch. */
  notice: string | null;
  /** Correlates async answers with this dialog; a late one for a dialog since
   *  closed or reopened must not fill it in. */
  token: number;
  /** The deep check while it runs. Its own token, not the dialog's: the answer
   *  of one a fetch has overtaken must not put the older list back. */
  scan: { token: number; done: number; total: number } | null;
} | null = null;
let cleanupSeq = 0;
/** The request behind a not-yet-open dialog: the graph's own menu asks the host
 *  for a payload, and only that answer may open one. */
let cleanupOpenToken = 0;
/** The repo that request was made for. */
let cleanupOpenRepo: string | null = null;
/** The progress dialog that request raised, which its answer replaces. */
let cleanupOpenDialogOwner = 0;
/** The progress dialog the open dialog's "fetch and recompute" raised. */
let cleanupRefetchDialogOwner = 0;

/** Ask the host for a payload and open the dialog on it. The graph's context
 *  menu route (the side-view command has the payload already). */
function requestBranchCleanup(repo: string) {
  cleanupOpenRepo = repo;
  cleanupOpenToken = ++cleanupSeq;
  cleanupOpenDialogOwner = showActionRunningDialog(l10n.cleanupChecking);
  sendMessage({ command: "branchCleanupOpen", repo, fetch: false, token: cleanupOpenToken });
}

/**
 * A payload arriving from `branchCleanupOpen`, for either of its two callers.
 *
 * The open dialog's own "fetch and recompute" carries that dialog's token, so it
 * updates in place. Anything else is a fresh open, and only counts while the
 * "working" dialog its request raised is still up — a late answer must not
 * reopen a dialog the user has already dismissed, nor take over the progress
 * dialog of whatever they started since.
 */
function handleBranchCleanupOpen(msg: GG.ResponseBranchCleanupOpen) {
  const notice = msg.fetchFailed ? l10n.cleanupFetchFailed : null;
  if (cleanupState !== null && msg.token === cleanupState.token) {
    // Only over the refetch's own progress dialog. Its hook clears
    // `cleanupState` when the user walks away, but a dialog that replaces it
    // runs no hook, and the answer would render the list over that one.
    if (progressDialogOwnedBy(cleanupRefetchDialogOwner) !== null) {
      takeCleanupPayload(cleanupState, msg.payload, notice);
      renderBranchCleanup(cleanupState);
    }
    return;
  }
  if (
    msg.token !== cleanupOpenToken ||
    cleanupOpenRepo === null ||
    progressDialogOwnedBy(cleanupOpenDialogOwner) === null
  ) {
    return;
  }
  // Nothing listed is not nothing to clean up while the deep check, which the
  // dialog starts by itself, may still find some.
  if (msg.payload.candidates.length === 0 && msg.payload.scannable === 0) {
    showDialog(l10n.cleanupNone, null, l10n.dialogDismiss, null, null);
    return;
  }
  openCleanupDialog(cleanupOpenRepo, msg.payload, notice);
}

/** Open the dialog on a payload the extension host built (ADR-0017). */
function openCleanupDialog(
  repo: string,
  payload: GG.BranchCleanupPayload,
  notice: string | null = null
) {
  // One replaced by this one, its scan still running.
  if (cleanupState !== null) stopCleanupScan(cleanupState);
  cleanupState = {
    repo,
    payload,
    settled: new Set(),
    checked: new Set(defaultCheckedRefs(payload.candidates)),
    notice,
    token: ++cleanupSeq,
    scan: null
  };
  renderBranchCleanup(cleanupState);
}

/** Put a new list in place of the dialog's, carrying the user's ticks across. */
function takeCleanupPayload(
  state: NonNullable<typeof cleanupState>,
  payload: GG.BranchCleanupPayload,
  notice: string | null
) {
  state.checked = new Set(
    mergeCheckedRefs({
      candidates: payload.candidates,
      settled: state.settled,
      checked: state.checked
    })
  );
  state.payload = payload;
  state.notice = notice;
}

/** What each fact reads as. */
const cleanupFactWords = (): Record<keyof GG.CleanupCandidateFacts, string> => ({
  merged: l10n.cleanupFactMerged,
  redundant: l10n.cleanupFactRedundant,
  inactive: l10n.cleanupFactInactive
});

/** The facts that put a row on the list, as words. Never collapsed into one
 *  label: merged carries git's guarantee, redundant does not, and inactive says
 *  nothing about whether deleting loses work (GLOSSARY.md). An idle one says for
 *  how long, with the date itself in its tooltip. */
function cleanupRowFacts({ facts, lastActivitySec }: GG.CleanupCandidate): string {
  const words = cleanupFactWords();
  const chip = (word: string, title?: string) =>
    '<span class="cleanupFact"' +
    (title === undefined ? "" : ' title="' + escapeHtml(title) + '"') +
    ">" +
    escapeHtml(word) +
    "</span>";
  const idle = () =>
    lastActivitySec === undefined
      ? chip(words.inactive)
      : chip(
          fillTemplate(
            l10n.cleanupIdleDays,
            String(idleDays(lastActivitySec, new Date().getTime() / 1000))
          ),
          getCommitDate(lastActivitySec).title
        );
  return (
    (facts.merged ? chip(words.merged) : "") +
    (facts.redundant ? chip(words.redundant) : "") +
    (facts.inactive ? idle() : "")
  );
}

function cleanupRow(candidate: GG.CleanupCandidate, checked: boolean): string {
  return (
    '<tr class="cleanupRow"><td><label><input type="checkbox" data-ref="' +
    escapeHtml(candidate.ref) +
    '"' +
    (checked ? " checked" : "") +
    "/><span>" +
    escapeHtml(displayRef(candidate.ref)) +
    "</span></label></td><td>" +
    cleanupRowFacts(candidate) +
    "</td></tr>"
  );
}

/**
 * The list, grouped and ordered exactly as the host put the rows in — the
 * side-view's tree order.
 *
 * Unlike the tree, a heading is rendered whenever its group is non-empty, not
 * only when both kinds are present. The tree omits a lone "Local" because it
 * would be pure noise, but here the heading carries the group's select-all, and
 * a group with no way to select all of it is the worse outcome.
 */
function cleanupList(state: NonNullable<typeof cleanupState>): string {
  const words = cleanupFactWords();
  const factToggle = (fact: keyof GG.CleanupCandidateFacts, count: number, isRemote: boolean) =>
    '<label title="' +
    escapeHtml(fillTemplate(l10n.cleanupSelectFact, words[fact])) +
    '"><input type="checkbox" class="cleanupFactToggle" data-remote="' +
    String(isRemote) +
    '" data-fact="' +
    fact +
    '"/><span>' +
    escapeHtml(words[fact] + " (" + count + ")") +
    "</span></label>";
  const heading = (label: string, isRemote: boolean) =>
    '<tr class="cleanupGroup"><td colspan="2"><div class="cleanupGroupTicks">' +
    '<label><input type="checkbox"' +
    ' class="cleanupGroupToggle" data-remote="' +
    String(isRemote) +
    '" title="' +
    escapeHtml(l10n.cleanupSelectAll) +
    '"/><span>' +
    escapeHtml(label) +
    "</span></label>" +
    groupFactToggles(state.payload.candidates, state.checked, isRemote)
      .map(({ fact, keys }) => factToggle(fact, keys.length, isRemote))
      .join("") +
    "</div></td></tr>";
  const group = (label: string, isRemote: boolean) => {
    const rows = state.payload.candidates.filter((c) => c.isRemote === isRemote);
    return rows.length === 0
      ? ""
      : heading(label, isRemote) +
          rows.map((c) => cleanupRow(c, state.checked.has(c.ref))).join("");
  };
  return (
    "<table>" +
    group(l10n.cleanupGroupRemote, true) +
    group(l10n.cleanupGroupLocal, false) +
    "</table>"
  );
}

/** Say again what the ticks decide: the group headers and their by-fact
 *  checkboxes (set from script because `indeterminate` has no markup form), the
 *  notices, and whether there is anything to delete. */
function syncCleanupTicks(state: NonNullable<typeof cleanupState>) {
  document.querySelectorAll<HTMLInputElement>("#dialog .cleanupFactToggle").forEach((box) => {
    const toggle = cleanupFactToggleOf(state, box)?.state;
    box.checked = toggle === "all";
    box.indeterminate = toggle === "some";
  });
  document.querySelectorAll<HTMLInputElement>("#dialog .cleanupGroupToggle").forEach((box) => {
    const toggle = groupToggleState(
      state.payload.candidates,
      state.checked,
      box.dataset.remote === "true"
    );
    box.checked = toggle === "all";
    box.indeterminate = toggle === "some";
  });
  document.getElementById("cleanupNotices")!.innerHTML = cleanupNotices(state);
  (<HTMLButtonElement>document.getElementById("dialogAction")).disabled = state.checked.size === 0;
}

/** What a by-fact checkbox of a group header stands for now. */
const cleanupFactToggleOf = (state: NonNullable<typeof cleanupState>, box: HTMLInputElement) =>
  groupFactToggles(state.payload.candidates, state.checked, box.dataset.remote === "true").find(
    ({ fact }) => fact === box.dataset.fact
  );

/** The standing caveats about what this list can and cannot tell you. Each is
 *  stated rather than left as a silent gap in the answer (ADR-0015). */
function cleanupNotices(state: NonNullable<typeof cleanupState>): string {
  const lines: string[] = [];
  if (state.notice !== null) lines.push(state.notice);
  if (state.payload.defaultBranch === null) lines.push(l10n.cleanupNoDefaultBranch);
  if (state.payload.remotesHidden) lines.push(l10n.cleanupRemotesHidden);
  // Said whenever a ticked local row lacks the one fact that guarantees git will
  // allow the delete. `merged` is that fact and nothing else is: `redundant`
  // makes no such promise, and an idle branch that was never merged will be
  // refused just as surely — so the test is the absence of `merged`, not the
  // presence of anything. Remote rows are excluded because `push --delete` has
  // no such refusal to warn about (ADR-0015).
  if (
    state.payload.candidates.some((c) => state.checked.has(c.ref) && !c.isRemote && !c.facts.merged)
  ) {
    lines.push(l10n.cleanupForceNote);
  }
  return lines.map((line) => '<div class="cleanupNotice">' + escapeHtml(line) + "</div>").join("");
}

/** How current the basis is. Same wording and same source as the single-branch
 *  check, so the two never date the same ref differently. */
function cleanupBasis(state: NonNullable<typeof cleanupState>): string {
  if (state.payload.defaultBranch === null || state.payload.defaultBranchDate === 0) return "";
  const date = getCommitDate(state.payload.defaultBranchDate);
  return (
    '<div class="redundancyBasis" title="' +
    escapeHtml(date.title) +
    '">' +
    fillTemplate(
      l10n.redundancyBasisDate,
      escapeHtml(displayRef(state.payload.defaultBranch)),
      escapeHtml(date.value)
    ) +
    "</div>"
  );
}

/** Raise the dialog on `state`, and start the deep check of what is left to
 *  judge. */
function renderBranchCleanup(state: NonNullable<typeof cleanupState>) {
  // Force delete is the only option here. "Also delete on remotes" belongs to
  // the side-view's batch delete, where the selection is local branches and the
  // remote is otherwise unreachable; in this dialog every remote candidate is a
  // row of its own, so the checkbox would be a second, invisible way to delete
  // the same refs.
  const inputs: DialogInput[] = [
    {
      type: "checkbox",
      name: l10n.dialogDeleteForceDelete,
      value: gitGraph.dialogDeleteBranchForceDelete()
    }
  ];
  // The parts `drawBranchCleanup` fills in, over and over while the dialog
  // stands. Real `<button>`s, as the dialog's own are (#141): Tab stops, pressed
  // by Enter or Space, and so never the dialog's "confirm".
  const body =
    '<div class="cleanupResult" id="cleanupBody" data-token="' +
    state.token +
    '"><h2 class="dialogTitle">' +
    escapeHtml(l10n.cleanupTitle) +
    '</h2><span id="cleanupIntro" class="cleanupSummary"></span><div id="cleanupNotices"></div>' +
    '<div id="cleanupScan" role="status"><span></span>' +
    '<button type="button" id="cleanupScanStop" class="roundedBtn">' +
    escapeHtml(l10n.cleanupScanStop) +
    '</button></div><div id="cleanupList" class="cleanupList"></div>' +
    cleanupBasis(state) +
    '<div class="cleanupTools"><button type="button" id="cleanupRefetch" class="roundedBtn">' +
    escapeHtml(l10n.cleanupRefetch) +
    "</button></div></div>";

  // The dialog is the confirmation: there is no second one behind it. The row
  // ticks, the delete option and the batch run all hang off this one action
  // (ADR-0017).
  showFormDialog(
    body,
    inputs,
    l10n.deleteBranches,
    (values) => {
      stopCleanupScan(state);
      cleanupState = null;
      gitGraph.startCleanupDelete(state.repo, [...state.checked], {
        forceDelete: values[0] === "checked",
        // Never implied here — a remote is only deleted by ticking its own row.
        deleteOnRemotes: false
      });
    },
    null,
    undefined,
    undefined,
    undefined,
    () => {
      stopCleanupScan(state);
      cleanupState = null;
    }
  );
  bindBranchCleanupHandlers(state);
  drawBranchCleanup(state);
  if (state.payload.scannable > 0) startCleanupScan(state);
}

/** What tells one checkbox of the list from the others, from one drawing to
 *  the next; null for anything else. */
const cleanupBoxKey = (elem: Element | null): string | null =>
  elem instanceof HTMLInputElement && elem.closest("#cleanupList") !== null
    ? [elem.dataset.ref, elem.dataset.remote, elem.dataset.fact].join("\n")
    : null;

/** Draw the list and what is said about it into the dialog `state` has on
 *  screen. In place, never by raising the dialog again: the deep check's answer
 *  arrives while the user is at work in it, and must leave alone the option
 *  below the list, the focus, and how far the list is scrolled. */
function drawBranchCleanup(state: NonNullable<typeof cleanupState>) {
  const { candidates } = state.payload;
  document.getElementById("cleanupIntro")!.textContent =
    candidates.length > 0
      ? fillTemplate(l10n.cleanupIntro, String(candidates.length))
      : state.payload.scannable > 0 && state.scan !== null
        ? l10n.cleanupNoneYet
        : l10n.cleanupNone;
  drawCleanupScan(state);
  const list = document.getElementById("cleanupList")!;
  const held = cleanupBoxKey(document.activeElement);
  const top = list.scrollTop;
  list.innerHTML = cleanupList(state);
  list.hidden = candidates.length === 0;
  list.scrollTop = top;
  if (held !== null) {
    const box = Array.from(list.querySelectorAll("input")).find(
      (input) => cleanupBoxKey(input) === held
    );
    (box ?? dialog).focus({ preventScroll: true });
  }
  syncCleanupTicks(state);
}

/** The deep check's own line: how far it is, and its Stop. */
function drawCleanupScan({ scan }: NonNullable<typeof cleanupState>) {
  const line = document.getElementById("cleanupScan")!;
  // Hiding the focused Stop would drop the focus out of the dialog.
  if (scan === null && line.contains(document.activeElement)) dialog.focus();
  line.hidden = scan === null;
  if (scan === null) return;
  line.querySelector("span")!.textContent = fillTemplate(
    l10n.cleanupScanning,
    String(scan.done),
    String(scan.total)
  );
}

/** Wire the parts `showFormDialog` knows nothing about: the ticks and the
 *  tools. On what stays while the list is drawn anew. */
function bindBranchCleanupHandlers(state: NonNullable<typeof cleanupState>) {
  /** Tick or untick every row of `refs` at once. */
  const tickAll = (refs: ReadonlySet<string>, next: boolean) => {
    for (const ref of refs) {
      state.settled.add(ref);
      if (next) state.checked.add(ref);
      else state.checked.delete(ref);
    }
    document.querySelectorAll<HTMLInputElement>("#dialog .cleanupRow input").forEach((row) => {
      if (refs.has(row.dataset.ref!)) row.checked = next;
    });
    syncCleanupTicks(state);
  };
  document.getElementById("cleanupList")!.addEventListener("change", (e) => {
    const box = e.target;
    if (!(box instanceof HTMLInputElement)) return;
    if (box.dataset.ref !== undefined) {
      tickAll(new Set([box.dataset.ref]), box.checked);
    } else if (box.dataset.fact !== undefined) {
      tickAll(new Set(cleanupFactToggleOf(state, box)?.keys), box.checked);
    } else {
      // A partly-ticked header is indeterminate; clicking it ticks the whole
      // group rather than clearing it, which is the direction that matches what
      // the user just reached for. The same goes for a by-fact one.
      const isRemote = box.dataset.remote === "true";
      const group = state.payload.candidates.filter((c) => c.isRemote === isRemote);
      tickAll(new Set(group.map((c) => c.ref)), box.checked);
    }
  });
  // The list is drawn once the answer is in, with what was found so far.
  document
    .getElementById("cleanupScanStop")!
    .addEventListener("click", () => sendMessage({ command: "branchCleanupScanCancel" }));
  document.getElementById("cleanupRefetch")!.addEventListener("click", () => {
    // The fetched list is deep-checked anew.
    stopCleanupScan(state);
    // Dismissing the progress dialog abandons the dialog with it, whoever
    // dismissed it. The fetch itself cannot be recalled, but the answer must not
    // reopen a dialog that has been closed.
    cleanupRefetchDialogOwner = showActionRunningDialogWith(
      l10n.loading,
      l10n.dialogDismiss,
      () => {
        cleanupState = null;
      }
    );
    sendMessage({
      command: "branchCleanupOpen",
      repo: state.repo,
      fetch: true,
      token: state.token
    });
  });
}

/** Have the host judge every branch that is not merged, the dialog staying as
 *  usable as it was. */
function startCleanupScan(state: NonNullable<typeof cleanupState>) {
  state.scan = { token: ++cleanupSeq, done: 0, total: state.payload.scannable };
  drawBranchCleanup(state);
  sendMessage({ command: "branchCleanupScan", repo: state.repo, token: state.scan.token });
}

/** Call off the deep check of a dialog that is done with it, if one is running:
 *  nobody is left to hear what it finds. */
function stopCleanupScan(state: NonNullable<typeof cleanupState>) {
  if (state.scan === null) return;
  state.scan = null;
  sendMessage({ command: "branchCleanupScanCancel" });
}

/** The cleanup dialog whose deep check `token` is, while it is on screen. A
 *  dialog written over it ran no dismissal hook, so that is found out here. */
function cleanupScannedBy(token: number): typeof cleanupState {
  const state = cleanupState;
  if (state === null || state.scan?.token !== token) return null;
  if (document.getElementById("cleanupBody")?.dataset.token === String(state.token)) return state;
  stopCleanupScan(state);
  cleanupState = null;
  return null;
}

/** The deep check's verdicts, finished or cut short by Stop; or none, when it
 *  failed. */
function handleBranchCleanupScan(msg: GG.ResponseBranchCleanupScan) {
  const state = cleanupScannedBy(msg.token);
  if (state === null) return;
  state.scan = null;
  if (msg.payload === null) state.notice = l10n.cleanupScanFailed;
  else takeCleanupPayload(state, msg.payload, msg.cancelled ? l10n.cleanupScanCancelled : null);
  drawBranchCleanup(state);
}

function updateBranchCleanupScanProgress(done: number, total: number, token: number) {
  const state = cleanupScannedBy(token);
  if (state === null || state.scan === null) return;
  state.scan.done = done;
  state.scan.total = total;
  drawCleanupScan(state);
}

/* Branch deletion progress (every `deleteBranches` batch) */
/** The batch being deleted, as its progress dialog draws it. */
let deleteProgress: { owner: number; states: Map<string, BatchRefState | "waiting"> } | null = null;

/** Show how far the deletion of `refs` is: a bar, and what came of each. */
function showDeleteProgressDialog(refs: readonly string[]) {
  // As the host goes through them: the local ones first.
  const inOrder = [
    ...refs.filter((ref) => !ref.startsWith(REMOTE_PREFIX)),
    ...refs.filter((ref) => ref.startsWith(REMOTE_PREFIX))
  ];
  const owner = showProgressDialog(
    l10n.deletingBranches + " ...",
    '<div id="deleteProgressBar"></div><ul class="batchProgressList">' +
      inOrder
        .map(
          (ref) =>
            '<li data-ref="' +
            escapeHtml(ref) +
            '"><span>' +
            escapeHtml(displayRef(ref)) +
            '</span><span class="batchProgressState"></span></li>'
        )
        .join("") +
      "</ul>",
    l10n.dialogDismiss
  );
  deleteProgress = { owner, states: new Map(inOrder.map((ref) => [ref, "waiting"])) };
  drawDeleteProgress(deleteProgress);
}

function drawDeleteProgress({ states }: NonNullable<typeof deleteProgress>) {
  const words = {
    waiting: l10n.deleteStateWaiting,
    running: l10n.deleteStateRunning,
    done: l10n.deleteStateDone,
    failed: l10n.deleteStateFailed
  };
  const count = (...wanted: (BatchRefState | "waiting")[]) =>
    [...states.values()].filter((state) => wanted.includes(state)).length;
  document.getElementById("deleteProgressBar")!.replaceChildren(
    progressBar({
      total: states.size,
      done: count("done", "failed"),
      running: count("running"),
      label: l10n.deletingBranches
    })
  );
  document.querySelectorAll<HTMLElement>("#dialog .batchProgressList li").forEach((row) => {
    const state = states.get(row.dataset.ref!)!;
    if (row.dataset.state === state) return;
    row.dataset.state = state;
    row.querySelector(".batchProgressState")!.textContent = words[state];
    if (state === "running") row.scrollIntoView?.({ block: "nearest" });
  });
}

/** One branch of the batch was started, or is over. Dropped once the dialog is
 *  no longer the one on screen: the batch goes on, and its end is still said. */
function updateDeleteProgress(ref: string, state: BatchRefState) {
  if (deleteProgress === null || progressDialogOwnedBy(deleteProgress.owner) === null) return;
  if (!deleteProgress.states.has(ref)) return;
  deleteProgress.states.set(ref, state);
  drawDeleteProgress(deleteProgress);
}

/** A cell of the Date, Author or Commit column, hidden with its header. */
function optionalColumnCell(visible: boolean, title: string, content: string): string {
  return (
    '<td role="gridcell" class="' +
    (visible ? "" : "hidden") +
    '" title="' +
    title +
    '">' +
    content +
    "</td>"
  );
}

/** Where the graph table's column `i` keeps its width in `columnWidths`:
 *  Description, the one column that takes up the slack, has no entry. */
function widthIndex(i: number): number {
  return i === 0 ? 0 : i - 1;
}

/** The uncommitted-changes node with the host's English label ("Uncommitted
 *  Changes (3)") swapped for the localized one. Both paths that take a new
 *  node in run it: the redraw, and the soft reload that only rewrites the row. */
function localizeUncommittedChanges(node: GitCommitNode): GitCommitNode {
  const match = node.message.match(/\((\d+)\)$/);
  return { ...node, message: fillTemplate(l10n.uncommittedChanges, match ? match[1] : "?") };
}

/**
 * How current the branch the answer was measured against is.
 *
 * Nothing in this check fetches, so every answer is only as fresh as the local
 * copy of the default branch: a branch squash-merged upstream an hour ago still
 * reads as unmerged until the user fetches. Dating the basis is what lets them
 * notice — without it there is no clue on screen that the answer has a
 * best-before. Omitted when there is no basis to date (the `unknown` answers).
 */
function branchRedundancyBasis(result: BranchRedundancy): string {
  if (result.kind === "unknown" || result.defaultBranchDate === 0) return "";
  const date = getCommitDate(result.defaultBranchDate);
  return (
    '<div class="redundancyBasis" title="' +
    escapeHtml(date.title) +
    '">' +
    fillTemplate(
      l10n.redundancyBasisDate,
      escapeHtml(displayRef(result.defaultBranch)),
      escapeHtml(date.value)
    ) +
    "</div>"
  );
}

/** The dialog's headline sentence. The verdict is merge-tree's; the commit
 *  counts are patch-id evidence reported alongside it, and are left out when
 *  they attribute nothing — which is what a squash merge with later work, and a
 *  change that was applied then reverted, both look like. */
function branchRedundancyMessage(branch: string, result: BranchRedundancy): string {
  const name = "<b><i>" + escapeHtml(branch) + "</i></b>";
  if (result.kind === "unknown") {
    const reason =
      result.reason === "noDefaultBranch"
        ? l10n.redundancyNoDefaultBranch
        : result.reason === "noMergeBase"
          ? l10n.redundancyNoMergeBase
          : l10n.redundancyUnsupported;
    return fillTemplate(reason, name);
  }
  const target = "<b><i>" + escapeHtml(displayRef(result.defaultBranch)) + "</i></b>";
  if (result.kind === "redundant") {
    return fillTemplate(l10n.redundancyNone, name, target);
  }
  const missing = result.commits.filter((c) => !c.covered).length;
  const covered = result.commits.length - missing;
  // Past the listing cap the counts are the cap's, not the branch's, so the
  // sentence has to stop asserting an exact number rather than state a wrong one.
  if (result.truncated) {
    return fillTemplate(l10n.redundancyUnmergedAtLeast, name, String(missing), target);
  }
  if (missing === 0) {
    return fillTemplate(l10n.redundancyUnmergedUnknown, name, target);
  }
  if (covered === 0) {
    return fillTemplate(l10n.redundancyUnmerged, name, String(missing), target);
  }
  return fillTemplate(
    l10n.redundancyUnmergedPartial,
    name,
    String(missing),
    target,
    String(covered)
  );
}

/** The branch's commits, split by whether the default branch already carries an
 *  identical patch. Both groups are shown: "already applied" is the half that
 *  explains why a branch the badge calls unmerged may still be nearly done. */
function redundancyCommitList(result: Extract<BranchRedundancy, { kind: "unmerged" }>): string {
  const target = escapeHtml(displayRef(result.defaultBranch));
  const group = (title: string, commits: readonly RedundancyCommit[]) =>
    commits.length === 0
      ? ""
      : '<tr class="commitListGroup"><td colspan="4">' +
        fillTemplate(title, target, String(commits.length)) +
        "</td></tr>" +
        commits.map(redundancyCommitRow).join("");
  return (
    '<div class="commitList"><table>' +
    group(
      l10n.redundancyGroupMissing,
      result.commits.filter((c) => !c.covered)
    ) +
    group(
      l10n.redundancyGroupCovered,
      result.commits.filter((c) => c.covered)
    ) +
    (result.truncated
      ? '<tr class="commitListGroup"><td colspan="4">' +
        escapeHtml(l10n.redundancyTruncated) +
        "</td></tr>"
      : "") +
    "</table></div>"
  );
}

/** One row of the list, built from the same cells as the graph's commit table
 *  with the graph and ref-label column dropped, followed by the (initially
 *  empty) details row that expanding it fills in. */
function redundancyCommitRow(commit: RedundancyCommit): string {
  const date = getCommitDate(commit.date);
  const avatar = gitGraph.avatarHtml(commit.email);
  return (
    '<tr class="commit" tabindex="-1" data-hash="' +
    commit.hash +
    '"><td>' +
    escapeHtml(replaceEmojiShortcodes(commit.subject, viewState.customEmojiShortcodeMappings)) +
    '</td><td title="' +
    escapeHtml(date.title) +
    '">' +
    escapeHtml(date.value) +
    '</td><td title="' +
    escapeHtml(commit.author + " <" + commit.email + ">") +
    '">' +
    avatar +
    escapeHtml(commit.author) +
    '</td><td title="' +
    escapeHtml(commit.hash) +
    '">' +
    abbrevCommit(commit.hash) +
    '</td></tr><tr class="commitListDetails" data-hash="' +
    commit.hash +
    '"><td colspan="4"></td></tr>'
  );
}

/** The details row that follows `row` in the list. Safe as a selector: the hash
 *  comes back from git as hex. */
function redundancyDetailsCell(commitHash: string): HTMLElement | null {
  return document.querySelector(
    '#dialog .commitList tr.commitListDetails[data-hash="' + commitHash + '"] td'
  );
}

/** Expand or collapse a row, fetching its details the first time it opens. */
function toggleRedundancyCommit(row: HTMLElement) {
  const hash = row.dataset.hash!;
  const cell = redundancyDetailsCell(hash);
  if (cell === null) return;
  if (!row.classList.toggle("commitDetailsOpen")) {
    cell.parentElement!.classList.remove("open");
    return;
  }
  cell.parentElement!.classList.add("open");
  if (cell.dataset.requested === "true" || redundancyRepo === null) return;
  cell.dataset.requested = "true";
  cell.dataset.token = String(redundancyCheckSeq);
  cell.innerHTML =
    '<span class="redundancyDetailsNote">' + escapeHtml(l10n.redundancyDetailsLoading) + "</span>";
  sendMessage({ command: "redundancyCommitDetails", repo: redundancyRepo, commitHash: hash });
}

/**
 * Fill in a row's details, using the graph's own Commit Details View renderers
 * so the same commit reads the same in both places.
 *
 * Nothing to do when the dialog has since closed — the row is gone with it. The
 * token guards the case where it has since been *reopened* for another branch
 * that happens to contain the same commit: that row was never expanded, and
 * filling it silently would leave content the user can't see and can't refresh.
 */
function showRedundancyCommitDetails(commitHash: string, details: GitCommitDetails | null) {
  const cell = redundancyDetailsCell(commitHash);
  if (cell === null || cell.dataset.token !== String(redundancyCheckSeq)) return;
  cell.innerHTML =
    details === null
      ? '<span class="redundancyDetailsNote">' +
        escapeHtml(l10n.unableToLoadCommitDetails) +
        "</span>"
      : // The flex layout goes on this wrapper, not on the cell: `display: flex`
        // on a `<td>` stops it being a table cell, and its `colspan` with it.
        '<div class="commitDetailsPanel"><div class="commitDetailsSummary">' +
        gitGraph.commitSummaryHtml(details, false) +
        '</div><div class="commitDetailsFiles">' +
        gitGraph.commitFilesHtml(details.fileChanges) +
        "</div></div>";
  const fileList = cell.querySelector<HTMLElement>(".commitDetailsFiles");
  if (fileList !== null) bindDialogFileList(fileList);
}

/** The keys a roving group inside the dialog owns (#145), handled — and their
 *  default cancelled — when `e` is one. False leaves the key to the dialog's
 *  own rules, which is how a modified key, or any key on anything else in the
 *  dialog, still reaches them. */
function dialogListKeydown(e: KeyboardEvent): boolean {
  const target = e.target;
  if (!(target instanceof HTMLElement) || !dialog.contains(target)) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  const fileList = dialogFileListOf(target);
  const handled = target.matches(REDUNDANCY_ROW)
    ? redundancyRowKeydown(target, e.key)
    : fileList !== null
      ? dialogFileRowKeydown(fileList, target, e.key)
      : false;
  if (handled) e.preventDefault();
  return handled;
}

/** A commit row of the redundancy dialog: Up/Down step between the rows, and
 *  Enter or Space expand or collapse one, the way a click does. */
function redundancyRowKeydown(row: HTMLElement, key: string): boolean {
  if (key === "ArrowUp" || key === "ArrowDown") {
    const rows = redundancyCommitRows();
    const to = stepWithinGroup(rows.length, rows.indexOf(row), key === "ArrowUp" ? -1 : 1);
    redundancyRowTabStop.focus(rows[to]);
    return true;
  }
  if (key === "Enter" || key === " ") {
    toggleRedundancyCommit(row);
    return true;
  }
  return false;
}

/** The dialog's half of the document's `focusin`: whichever of its groups focus
 *  lands in, however it got there, points its tab stop at it. */
function syncDialogTabStop(target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || !dialog.contains(target)) return;
  if (target.matches(REDUNDANCY_ROW)) {
    redundancyRowTabStop.set(target);
    return;
  }
  const fileList = dialogFileListOf(target);
  if (fileList !== null) dialogFileTabStop(fileList).set(target);
}

/* An expanded commit's file list in the redundancy dialog (#145). Each one is
   its own roving group, on the WAI-ARIA APG's tree view pattern: one tab stop,
   Up/Down between the rows that are showing, and — in the tree layout — Left
   and Right folding, unfolding and climbing folders. The flat File List has no
   folders, so only Up/Down mean anything there.

   A file row does nothing, by keyboard or pointer: the Commit Details View's
   file actions stay bound inside that panel (#128), and nothing here binds any
   of its own. Folders are the dialog's to fold, through listeners bound on its
   own rows. The panel's tab stop is `cdvFileTabStop` and is never touched here
   (#113): `syncTabStop` asks `cdvFileRows`, which these rows are not among. */

/** One tab stop per file list, keyed by the list's `.commitDetailsFiles`. */
const dialogFileTabStops = new WeakMap<HTMLElement, RovingTabStop>();

function dialogFileTabStop(fileList: HTMLElement): RovingTabStop {
  let stop = dialogFileTabStops.get(fileList);
  if (stop === undefined) {
    stop = new RovingTabStop();
    dialogFileTabStops.set(fileList, stop);
  }
  return stop;
}

/** The dialog file list `row` is a row of, or null when it is not one. */
function dialogFileListOf(row: HTMLElement): HTMLElement | null {
  if (!row.matches(".gitFolder, .gitFile")) return null;
  const fileList = row.closest<HTMLElement>(".commitDetailsFiles");
  return fileList !== null && dialog.contains(fileList) ? fileList : null;
}

/** Make a freshly rendered file list a group: folders focusable as files
 *  already are, folders folding on a click, and the tab stop on the first row. */
function bindDialogFileList(fileList: HTMLElement) {
  fileList.querySelectorAll<HTMLElement>(".gitFolder").forEach((folder) => {
    folder.tabIndex = -1;
    folder.addEventListener("click", () =>
      setDialogFolderOpen(fileList, folder, !isGitFolderOpen(folder))
    );
  });
  const first = visibleGitFileTreeRows(fileList)[0];
  if (first !== undefined) dialogFileTabStop(fileList).set(first);
}

/** Fold or unfold one of the list's folders. A fold can bury the row holding
 *  the tab stop, and Tab would then have nowhere to come back to: the folder
 *  takes it instead. */
function setDialogFolderOpen(fileList: HTMLElement, folder: HTMLElement, open: boolean) {
  setGitFolderOpen(folder, open);
  const stop = dialogFileTabStop(fileList);
  const held = stop.current;
  if (held === null || held.closest(".hidden") !== null) stop.set(folder);
}

/** A row of a dialog file list. Enter and Space fold a folder and do nothing on
 *  a file, but are taken either way: they are not the dialog's "confirm". */
function dialogFileRowKeydown(fileList: HTMLElement, row: HTMLElement, key: string): boolean {
  const stop = dialogFileTabStop(fileList);
  const isFolder = row.matches(".gitFolder");
  switch (key) {
    case "ArrowUp":
    case "ArrowDown": {
      const rows = visibleGitFileTreeRows(fileList);
      stop.focus(rows[stepWithinGroup(rows.length, rows.indexOf(row), key === "ArrowUp" ? -1 : 1)]);
      return true;
    }
    case "ArrowRight": {
      if (!isFolder) return false;
      if (!isGitFolderOpen(row)) {
        setDialogFolderOpen(fileList, row, true);
      } else {
        // An open folder's first child is the row after it: a folder exists
        // only because something is in it.
        const rows = visibleGitFileTreeRows(fileList);
        const child = rows[rows.indexOf(row) + 1];
        if (child !== undefined) stop.focus(child);
      }
      return true;
    }
    case "ArrowLeft": {
      if (isFolder && isGitFolderOpen(row)) {
        setDialogFolderOpen(fileList, row, false);
        return true;
      }
      const parent = parentGitFolderRow(row);
      if (parent === null) return false;
      stop.focus(parent);
      return true;
    }
    case "Enter":
    case " ":
      if (isFolder) setDialogFolderOpen(fileList, row, !isGitFolderOpen(row));
      return true;
    default:
      return false;
  }
}

/* Command Processing */
function receiveResponseMessage(event: MessageEvent) {
  const msg: GG.ResponseMessage = event.data;
  // Applying a message is the only path that can name the operation it was
  // half-way through, so it is the one that catches; the two global handlers
  // armed by `startGitGraphView` cover everything that runs outside this call
  // stack (ADR-0016).
  errorReporter.whileHandling(msg.command, () => applyResponseMessage(msg));
}

function applyResponseMessage(msg: GG.ResponseMessage) {
  // An answer belonging to a navigation the panel has left, dropped before it
  // reaches anything. Applying one would put the previous repo's branches under
  // this repo's title, or draw its history as this one's; and its callback
  // belongs to a reload abandoned along with it, so running that would send the
  // current repo a commit request built from the filter it just left (#84).
  //
  // Here rather than inside the two handlers because this is where staleness
  // enters — the boot path replays saved state through the very same methods,
  // and it cannot be stale: it is this panel's own state, restored. Guarding
  // inside would have made both of them take a token that path could only
  // satisfy by handing back the field it was about to be compared against.
  if (
    (msg.command === "loadBranches" || msg.command === "loadCommits") &&
    !gitGraph.isCurrentNavigation(msg.token)
  ) {
    return;
  }
  switch (msg.command) {
    case "checkoutBranch":
    case "checkoutAndPullBranch":
    case "moveBranch":
    case "createBranch":
      refreshGraphOrDisplayHeldError(
        msg.status,
        l10n[ACTION_FAILURE[msg.command]],
        msg.checkedOutElsewhere
      );
      break;
    case "addTag":
    case "checkoutCommit":
    case "dropCommit":
    case "resetUncommittedChanges":
    case "cleanUntrackedFiles":
    case "continueOperation":
    case "abortOperation":
    case "markResolved":
    case "resetFileToRevision":
    case "cherrypickCommit":
    case "deleteRemoteBranch":
    case "deleteTag":
    case "fetchIntoLocalBranch":
    case "fastForwardBranch":
    case "mergeBranch":
    case "mergeCommit":
    case "pullBranch":
    case "pushTag":
    case "renameBranch":
    case "resetToCommit":
    case "rebaseOn":
    case "rebaseOnto":
    case "rebaseInteractive":
    case "rebaseWithChildren":
    case "revertCommit":
    case "fetch":
      // Every action whose only report is "git refused it, and this is
      // which one". The message comes from {@link ACTION_FAILURE} rather
      // than from an arm of its own, so the next action is a missing entry
      // in a `Record` — a compile error — instead of a `case` nobody wrote.
      // A dropped response is not silent for long: the success half of
      // `refreshGraphOrDisplayError` is what closes the action's progress
      // dialog, so the omission strands the user behind it.
      refreshGraphOrDisplayError(msg.status, l10n[ACTION_FAILURE[msg.command]]);
      break;
    case "applyStash":
    case "popStash":
    case "dropStash":
    case "renameStash":
      handleStashResponse(
        msg.status,
        msg.movedSelector,
        l10n[ACTION_FAILURE[msg.command]],
        "applyFailure" in msg ? msg.applyFailure : null
      );
      break;
    case "operationState":
      gitGraph.showConflictBanner(msg.operation, msg.conflictedFiles, msg.childRebase);
      break;
    // The merge editor's (#703), which reads and reports them itself: the
    // graph sent neither and raised no dialog for them. A save changed the
    // conflicts the banner shows, with the watcher muted while it ran.
    case "conflictSides":
      break;
    case "saveMergeResult":
      gitGraph.refresh(false);
      break;
    case "commitDetails":
      if (msg.commitDetails === null) {
        gitGraph.failCommitDetails();
        raiseAnswerError(l10n.unableToLoadCommitDetails);
      } else {
        gitGraph.showCommitDetails(
          msg.commitDetails,
          generateGitFileTree(msg.commitDetails.fileChanges)
        );
      }
      break;
    case "compareCommits":
      if (msg.result === null) {
        // Close the (not-yet-rendered) comparison so the selected rows don't
        // stay highlighted with no panel, mirroring the commitDetails error path.
        gitGraph.hideCommitDetails();
        raiseAnswerError(l10n.unableToLoadCommitDetails);
      } else {
        gitGraph.showCommitComparison(
          msg.hashes,
          msg.result,
          generateGitFileTree(
            msg.result.kind === "range" || msg.result.kind === "holes" ? msg.result.fileChanges : []
          )
        );
      }
      break;
    case "branchRedundancy":
      showBranchRedundancy(msg.branch, msg.result, msg.token);
      break;
    case "redundancyCommitDetails":
      showRedundancyCommitDetails(msg.commitHash, msg.commitDetails);
      break;
    case "rebaseChildren":
      // The rebase dialogs' 「一併搬動子分支」 (#706), matched to the dialog
      // that asked by `token`.
      showRebaseChildren(msg);
      break;
    case "predictConflicts": {
      const elem = document.getElementById("conflictPrediction");
      // Ignore a response whose dialog has closed or been superseded.
      if (elem === null || elem.dataset.token !== String(msg.token)) break;
      if (!msg.ok) {
        // Couldn't predict (git too old / error): show nothing rather than a
        // misleading "no conflicts".
        elem.className = "conflictPrediction";
        elem.textContent = "";
      } else if (msg.conflictFiles.length === 0) {
        elem.className = "conflictPrediction noConflict";
        elem.textContent = l10n.conflictPredictionNone;
      } else {
        elem.className = "conflictPrediction hasConflict";
        elem.innerHTML =
          escapeHtml(
            l10n.conflictPredictionConflicts.replace("{0}", String(msg.conflictFiles.length))
          ) +
          '<ul class="conflictPredictionList">' +
          msg.conflictFiles.map((f) => "<li>" + escapeHtml(f) + "</li>").join("") +
          "</ul>";
      }
      break;
    }
    case "copyToClipboard":
      if (msg.success === false) {
        let typeLabel: Record<string, string> = {
          "Commit Hash": l10n.typeCommitHash,
          "Commit Subject": l10n.typeCommitSubject,
          "File Path": l10n.typeFilePath,
          Link: l10n.typeLink,
          "Tag Name": l10n.typeTagName,
          "Branch Name": l10n.typeBranchName
        };
        raiseAnswerError(
          fillTemplate(l10n.unableToCopyToClipboard, typeLabel[msg.type] ?? msg.type)
        );
      }
      break;
    case "deleteBranch":
      gitGraph.handleDeleteBranchResponse(msg.status, msg.notFullyMerged, msg.checkedOutElsewhere);
      break;
    case "pushBranch":
      handlePushBranchResponse(msg.status, msg);
      break;
    case "fetchAvatar":
      gitGraph.loadAvatar(msg.email, msg.image);
      break;
    case "loadBranches":
      gitGraph.loadBranches(
        msg.branches,
        msg.head,
        msg.hard,
        msg.isRepo,
        msg.filter,
        msg.dimmedBranches ?? [],
        msg.cleanupCandidates ?? [],
        msg.checkedOutElsewhere ?? {}
      );
      break;
    case "setBranchFilter":
      gitGraph.setBranchFilter(msg.branches);
      break;
    case "setShowRemoteBranches":
      gitGraph.setShowRemoteBranches(msg.value);
      break;
    case "loadCommits":
      gitGraph.loadCommits(
        msg.commits,
        msg.head,
        msg.moreCommitsAvailable,
        msg.hard,
        msg.onlyFollowFirstParent ?? false
      );
      break;
    case "loadRemotes":
      gitGraph.loadRemotes(msg.remotes, msg.pushDefault);
      break;
    case "branchSearch":
      gitGraph.loadBranchSearchIndex(msg.branches, msg.token, msg.status);
      break;
    case "repoIdentity":
      gitGraph.loadRepoIdentity(msg.repo, msg.identity);
      break;
    case "tagDetails": {
      const details = msg.details;
      raiseAnswerDialog(() => {
        if (details === null) showErrorDialog(l10n.unableToLoadTagDetails, null, null);
        else showTagDetailsDialog(details);
      });
      break;
    }
    case "createArchive":
      if (msg.success === false) raiseAnswerError(l10n.unableToCreateArchive);
      break;
    case "exportPatch":
      if (msg.success === false) raiseAnswerError(l10n.unableToExportPatch);
      break;
    case "loadRepos":
      gitGraph.loadRepos(msg.repos, msg.lastActiveRepo);
      break;
    case "setRepo":
      gitGraph.setRepo(msg.repo);
      break;
    case "setScmMultiRepoSelection":
      gitGraph.setScmMultiRepoSelection(msg.enabled);
      break;
    case "setRepoSettingDefaults":
      gitGraph.setRepoSettingDefaults(msg.defaults, msg.showRemoteBranches, msg.changed);
      break;
    case "runRefAction":
      gitGraph.runRefAction(msg);
      break;
    case "runRefBatchAction":
      gitGraph.runRefBatchAction(msg);
      break;
    case "showBranchCleanup":
      gitGraph.showBranchCleanup(msg);
      break;
    case "locateCommit":
      gitGraph.locateCommit(msg);
      break;
    case "branchFilterCleared":
      gitGraph.branchFilterCleared();
      break;
    case "commitLogDepth":
      gitGraph.loadCommitLogDepth(msg.hash, msg.logDepth, msg.token, msg.status);
      break;
    case "branchCleanupOpen":
      handleBranchCleanupOpen(msg);
      break;
    case "branchCleanupScanProgress":
      updateBranchCleanupScanProgress(msg.done, msg.total, msg.token);
      break;
    case "branchCleanupScan":
      handleBranchCleanupScan(msg);
      break;
    case "deleteBranchesProgress":
      updateDeleteProgress(msg.ref, msg.state);
      break;
    case "deleteBranches":
      gitGraph.handleBatchActionResponse("deleteBranches", msg.results);
      break;
    case "pushBranches":
      gitGraph.handleBatchActionResponse("pushBranches", msg.results);
      break;
    case "fastForwardBranches":
      gitGraph.handleBatchActionResponse("fastForwardBranches", msg.results);
      break;
    case "refresh":
      gitGraph.refresh(false);
      break;
    case "viewDiff":
      if (msg.success === false) raiseAnswerError(l10n.unableToViewDiff);
      break;
    case "openFile":
      if (msg.success === false) raiseAnswerError(l10n.unableToOpenFile);
      break;
    case "viewFileAtRevision":
      if (msg.success === false) raiseAnswerError(l10n.unableToOpenFile);
      break;
    case "viewDiffWithWorking":
      if (msg.success === false) raiseAnswerError(l10n.unableToViewDiff);
      break;
    default: {
      // The floor under the whole dispatch. Without it a response command with
      // no arm compiles clean and is dropped on arrival — and for the action
      // half that is worse than silent, because the arm is also what closes the
      // progress dialog the action raised. `never` makes the omission a
      // compile error at the point the command is added to `ResponseMessage`.
      //
      // The same discipline the ref-action catalogue already uses a few
      // thousand lines up ("a new catalogue entry fails compilation here until
      // it is handled"), applied to the one dispatch that was missing it.
      const unhandled: never = msg;
      return unhandled;
    }
  }
}
/**
 * What to tell the user when git refuses an action, keyed by the action.
 *
 * A `Record` over the action commands rather than a `case` each: the arms were
 * 93 lines that differed only in the string, and — the part that matters —
 * nothing made a missing one an error. `ActionResponse` is a mapped type and
 * the dispatch has no `default`, so an action added without an arm compiled
 * clean and its response was dropped. Not quietly, either: the success half of
 * {@link refreshGraphOrDisplayError} is what closes the progress dialog the
 * action raised, so the user is left behind an overlay whose only exit is
 * Escape. The `Record` moves that from a review question to a compile error.
 *
 * The l10n *key*, not the string: this is module scope, and `l10n` is a global
 * the host injects into the page — read at load time it would be read too
 * early. Keying by `keyof LocalizedStrings` also type-checks the other side.
 *
 * `deleteBranch` and `pushBranch` are excluded because they do not belong
 * here: each reports a classification as well (`notFullyMerged`,
 * `remoteUpdatedSinceCheckout`) and has a response handler built on it.
 * `saveMergeResult` is excluded too: the merge editor sends it and tells its
 * own failures (#703), never the graph. The
 * checkout, move and create actions stay in: their arm adds which worktree holds the
 * branch, when the host found one, to the message here, and offers the switch
 * to it ({@link refreshGraphOrDisplayHeldError}). The four stash actions stay in although
 * {@link handleStashResponse} handles
 * them: it reports a failure with the message here unless the stash moved,
 * or an apply or pop was refused for conflicts already there or conflicted.
 * `fetch` is included though it is not an action — its response carries
 * `status` and reports failure exactly the same way.
 *
 * The three rebases share one message deliberately: which of them ran was
 * decided by the dialog's ticks, not by the user, so they are one operation to
 * the person reading the error (ADR-0022).
 */
const ACTION_FAILURE: Record<
  Exclude<ActionRequest["command"], "deleteBranch" | "pushBranch" | "saveMergeResult"> | "fetch",
  keyof LocalizedStrings
> = {
  addTag: "unableToAddTag",
  checkoutBranch: "unableToCheckoutBranch",
  checkoutAndPullBranch: "unableToCheckoutAndPullBranch",
  checkoutCommit: "unableToCheckoutCommit",
  dropCommit: "unableToDrop",
  applyStash: "unableToApplyStash",
  popStash: "unableToPopStash",
  dropStash: "unableToDropStash",
  resetUncommittedChanges: "unableToResetUncommitted",
  cleanUntrackedFiles: "unableToCleanUntracked",
  continueOperation: "unableToContinueOperation",
  abortOperation: "unableToAbortOperation",
  markResolved: "unableToMarkResolved",
  resetFileToRevision: "unableToResetFile",
  cherrypickCommit: "unableToCherryPick",
  createBranch: "unableToCreateBranch",
  deleteRemoteBranch: "unableToDeleteRemoteBranch",
  deleteTag: "unableToDeleteTag",
  fetchIntoLocalBranch: "unableToFetchIntoLocalBranch",
  renameStash: "unableToRenameStash",
  fastForwardBranch: "unableToFastForward",
  mergeBranch: "unableToMergeBranch",
  mergeCommit: "unableToMergeCommit",
  moveBranch: "unableToMoveBranch",
  pullBranch: "unableToPullBranch",
  pushTag: "unableToPushTag",
  renameBranch: "unableToRenameBranch",
  resetToCommit: "unableToReset",
  rebaseOn: "unableToRebase",
  rebaseOnto: "unableToRebase",
  rebaseInteractive: "unableToRebase",
  rebaseWithChildren: "unableToRebase",
  revertCommit: "unableToRevert",
  fetch: "unableToFetch"
};

function refreshGraphOrDisplayError(status: GitCommandStatus, errorMessage: string) {
  if (status === null) {
    gitGraph.refresh(true, true); // keep the user's scroll position after an action
  } else {
    // Refresh once the error is dismissed: a failed merge/rebase/cherry-pick/
    // revert leaves an operation in progress, and the file watcher is muted
    // during the action, so this is what surfaces the conflict banner without a
    // manual refresh. (Harmless for non-operation failures — state is unchanged.)
    raiseAnswerError(errorMessage, status, () => gitGraph.refresh(false));
  }
}

/** Whether two string records hold the same keys with the same values. */
function recordsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
  );
}

/** {@link refreshGraphOrDisplayError} for checkout, move and delete: a refusal
 *  while another worktree has the branch (#507) names that worktree beneath
 *  `failure`, and its dialog offers the switch to it the page offers
 *  (`offerHoldingWorktreeSwitch`, #512) — read as the dialog is raised, since
 *  one owed behind a dialog of the user's is raised later. However it
 *  closes, the graph is refreshed, as any other refusal's dialog refreshes it
 *  on dismissal: the watcher was muted for the action, and the switch may
 *  leave this page standing — refused, kept by a busy Tab, or answered by
 *  focusing the Tab of its own the worktree is open in. */
function refreshGraphOrDisplayHeldError(
  status: GitCommandStatus,
  failure: string,
  checkedOutElsewhere: BranchCheckedOutElsewhere | null
) {
  const message = withWorktreeHolding(failure, checkedOutElsewhere);
  if (status === null || checkedOutElsewhere === null) {
    refreshGraphOrDisplayError(status, message);
    return;
  }
  const { worktreePath } = checkedOutElsewhere;
  raiseAnswerDialog(() => {
    const offer = holdingWorktreeSwitch;
    const refresh = () => gitGraph.refresh(false);
    showErrorDialog(
      message,
      status,
      null,
      refresh,
      null,
      offer === undefined
        ? null
        : {
            name: offer.label,
            run: () => {
              refresh();
              offer.switchTo(worktreePath);
            }
          }
    );
  });
}

/** A failure header, followed — when the host found another worktree holding
 *  the branch after git refused (#507) — by which worktree that is. The host
 *  judged it from the worktree list, so git's line, kept beneath by the
 *  caller, is never read for it. Shared by checkout, move and delete. */
function withWorktreeHolding(
  failure: string,
  checkedOutElsewhere: BranchCheckedOutElsewhere | null
): string {
  if (checkedOutElsewhere === null) return failure;
  return (
    failure +
    "<br>" +
    fillTemplate(
      l10n.dialogBranchCheckedOutElsewhere,
      "<b>" + escapeHtml(checkedOutElsewhere.worktreePath) + "</b>"
    )
  );
}

/** Handle a stash action's response. The host's moved-stash refusal
 *  (`StashTarget`) reads as {@link GitGraphView.forStash}'s does, with no git
 *  line beneath it, since git ran nothing; the graph refreshes on dismissal.
 *  An apply or pop that did not go through is reported from the host's
 *  judgement (`StashApplyFailure`), in the Stash side-view's words. */
function handleStashResponse(
  status: GitCommandStatus,
  movedSelector: string | null,
  failure: string,
  applyFailure: StashApplyFailure | null
) {
  const refresh = () => gitGraph.refresh(false);
  if (movedSelector !== null) {
    raiseAnswerError(fillTemplate(l10n.dialogStashMoved, escapeHtml(movedSelector)), null, refresh);
    return;
  }
  switch (applyFailure?.kind) {
    case "unmergedBefore":
      raiseAnswerError(l10n.stashApplyUnmergedBefore, null, refresh);
      break;
    case "conflicted":
      raiseAnswerError(
        applyFailure.keptAs === null
          ? l10n.stashApplyConflictedUnlisted
          : fillTemplate(l10n.stashApplyConflicted, escapeHtml(applyFailure.keptAs)),
        null,
        refresh
      );
      break;
    case "unchanged":
      raiseAnswerError(failure + ": " + l10n.stashApplyUnchanged, status, refresh);
      break;
    case undefined:
      refreshGraphOrDisplayError(status, failure);
  }
}

/** Handle a pushBranch response. A Force with lease refused because the remote
 *  tip was never integrated (ADR-0025) gets an explanation — git's own reason,
 *  "remote ref updated since checkout", names no next step — with git's line
 *  kept beneath it. So does one refused for "(stale info)", which names only
 *  the remote's URL. The explanation names the Force option instead of offering
 *  it: overwriting someone's work stays a separate, deliberate choice. Pushed
 *  to several remotes, each may have refused for its own reason (#264), so
 *  every reason that applies is explained. */
function handlePushBranchResponse(status: GitCommandStatus, refusal: PushRefusalFacts) {
  const explanation = leaseRefusalNote(refusal);
  refreshGraphOrDisplayError(
    status,
    explanation === null ? l10n.unableToPushBranch : l10n.unableToPushBranch + "<br>" + explanation
  );
}

/** What the host reports about a refused push beside its status. A batch push
 *  never reports `leaseRefusedForNamedTarget` — it pushes every branch under
 *  its own name — so the field is optional here, as `BatchPushResult` omits
 *  it. */
type PushRefusalFacts = Omit<ActionResponseExtra<"pushBranch">, "leaseRefusedForNamedTarget"> &
  Partial<Pick<ActionResponseExtra<"pushBranch">, "leaseRefusedForNamedTarget">>;

/** Each kind of lease refusal explained once, or null when there was none.
 *  Shared by the single push and the batch push summary. */
function leaseRefusalNote(refusal: PushRefusalFacts) {
  const notes = [
    refusal.remoteUpdatedSinceCheckout
      ? leaseRefusedExplanation(refusal.leaseRefusedForNamedTarget === true)
      : null,
    refusal.staleInfoRefs.length > 0 ? leaseStaleInfoExplanation(refusal.staleInfoRefs) : null
  ].filter((note) => note !== null);
  return notes.length > 0 ? notes.join("<br>") : null;
}

/** Why a Force with lease was refused for an unintegrated remote tip, and what
 *  to do about it, naming the Force option in the UI's own words. Shared by the
 *  single push and the batch push summary so the two never drift apart.
 *
 *  For a named target (#303) no pull or rebase of the pushed branch satisfies
 *  the check (#311), so that refusal skips "pull or rebase first" and points
 *  at Force alone. */
function leaseRefusedExplanation(forNamedTarget: boolean): string {
  const template = forNamedTarget
    ? l10n.dialogPushForceLeaseRefusedNamedTarget
    : l10n.dialogPushForceLeaseRefused;
  return template.replace("{0}", "<b>" + escapeHtml(l10n.dialogPushForceForce) + "</b>");
}

/** Why a Force with lease was refused for "(stale info)" — the tracking refs
 *  named are missing locally or out of date — and what to do about it.
 *  Asks to integrate, not just fetch: a fetch alone only trades this refusal
 *  for {@link leaseRefusedExplanation}'s (ADR-0025). Shared like that one. */
function leaseStaleInfoExplanation(trackingRefs: string[]): string {
  // One pass, with a function: a ref name is free text to `replace`, and may
  // hold "$&" or "{1}" itself.
  const args = [trackingRefs.join(", "), l10n.dialogPushForceForce];
  return l10n.dialogPushForceLeaseStaleInfo.replace(
    /\{([01])\}/g,
    (_, i: string) => "<b>" + escapeHtml(args[Number(i)]) + "</b>"
  );
}

/* Dates */
function getCommitDate(dateVal: number) {
  let date = new Date(dateVal * 1000),
    value;

  let dateStr = formatDate(date, viewState.dateCustomFormat);
  let timeStr = pad2(date.getHours()) + ":" + pad2(date.getMinutes());
  let isoDate = date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
  let isoTime =
    pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds());

  switch (viewState.dateFormat) {
    case "Date Only":
      value = dateStr;
      break;
    case "ISO Date Only":
      value = isoDate;
      break;
    case "ISO Date & Time":
      value = isoDate + " " + isoTime;
      break;
    case "Relative":
      let diff = Math.round(new Date().getTime() / 1000) - dateVal,
        unit,
        unitPlural;
      if (diff < 60) {
        unit = l10n.timeSecond;
        unitPlural = l10n.timeSeconds;
      } else if (diff < 3600) {
        unit = l10n.timeMinute;
        unitPlural = l10n.timeMinutes;
        diff /= 60;
      } else if (diff < 86400) {
        unit = l10n.timeHour;
        unitPlural = l10n.timeHours;
        diff /= 3600;
      } else if (diff < 604800) {
        unit = l10n.timeDay;
        unitPlural = l10n.timeDays;
        diff /= 86400;
      } else if (diff < 2629800) {
        unit = l10n.timeWeek;
        unitPlural = l10n.timeWeeks;
        diff /= 604800;
      } else if (diff < 31557600) {
        unit = l10n.timeMonth;
        unitPlural = l10n.timeMonths;
        diff /= 2629800;
      } else {
        unit = l10n.timeYear;
        unitPlural = l10n.timeYears;
        diff /= 31557600;
      }
      diff = Math.round(diff);
      value = diff + " " + (diff !== 1 ? unitPlural : unit) + " " + l10n.timeAgo;
      break;
    default:
      value = dateStr + " " + timeStr;
  }
  return { title: dateStr + " " + timeStr, value: value };
}

/* Utils */
/** The Push dialog's preview (#304): a heading, then one line per remote ref
 *  the push would update, `<source> → <remote>/<target>` — or, with no remote
 *  to push to, a line saying plainly that nothing will be pushed. Every name
 *  is escaped: git allows `<`, `&` and `"` in a remote's name, and the target
 *  is whatever was typed. */
function pushPreviewHtml(source: string, remotes: string[], target: string): string {
  const lines =
    remotes.length === 0
      ? ['<div class="dialogFormPreviewNone">' + l10n.dialogPushBranchPreviewNone + "</div>"]
      : remotes.map(
          (remote) =>
            "<div>" +
            escapeHtml(source) +
            " &rarr; " +
            escapeHtml(remote) +
            "/" +
            escapeHtml(target) +
            "</div>"
        );
  return (
    '<div class="dialogFormPreviewHeading">' +
    l10n.dialogPushBranchPreview +
    "</div>" +
    lines.join("")
  );
}
function toPushForceMode(v: string): ActionPayload<"pushBranch">["forceMode"] {
  return v === "force" ? "force" : v === "forceWithLease" ? "forceWithLease" : "normal";
}
function abbrevCommit(commitHash: string) {
  return commitHash.substring(0, 8);
}

/** Display label for a checked-out branch in dialogs: its actual name when on a
 *  branch, or the generic "current branch" wording when detached. Takes the
 *  head rather than reading it, so a dialog that has to name the branch it was
 *  *opened* on can say the same thing as one naming the branch it is on now. */
function branchLabel(head: string | null): string {
  return head !== null
    ? "<b><i>" + escapeHtml(head) + "</i></b>"
    : "<b>" + l10n.labelCurrentBranch + "</b>";
}

/* Context Menu */

/** Where a menu opens from. A right-click supplies a pointer position; the
 *  keyboard (`MENU_KEY_EVENT`) supplies none, so the menu hangs off the bottom-
 *  left corner of the element it was raised on, the way a native menu does. */
function menuAnchorPoint(e: Event, sourceElem: HTMLElement): { pageX: number; pageY: number } {
  if (e instanceof MouseEvent) return { pageX: e.pageX, pageY: e.pageY };
  const bounds = sourceElem.getBoundingClientRect();
  return { pageX: bounds.left + window.pageXOffset, pageY: bounds.bottom + window.pageYOffset };
}

function showContextMenu(e: Event, rawItems: ContextMenuElement[], sourceElem: HTMLElement) {
  // Drop items hidden via contextMenuActionsVisibility, then collapse any
  // dividers left leading, trailing, or doubled-up by the removals.
  const items = rawItems
    .filter((it) => it === null || it.visible !== false)
    .filter((it, idx, arr) => !(it === null && (idx === 0 || arr[idx - 1] === null)))
    .filter((it, idx, arr) => !(it === null && idx === arr.length - 1));
  let html = "",
    i: number,
    anchor = menuAnchorPoint(e, sourceElem);
  for (i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === null) {
      html += '<li class="contextMenuDivider" role="separator"></li>';
      continue;
    }
    // Every item reserves the same leading gutter, so the labels of icon-less
    // items still line up with the rest (native menus reserve it for the
    // checkmark whether or not the item is checkable).
    const gutter =
      item.checked === true ? svgIcons.check : item.icon !== undefined ? svgIcons[item.icon] : "";
    html +=
      '<li class="contextMenuItem' +
      (item.disabled === true ? " disabled" : "") +
      '" role="' +
      (item.checked === undefined ? "menuitem" : "menuitemcheckbox") +
      '" tabindex="-1" data-index="' +
      i +
      '"' +
      (item.checked === undefined ? "" : ' aria-checked="' + item.checked + '"') +
      (item.disabled === true ? ' aria-disabled="true"' : "") +
      (item.tooltip === undefined ? "" : ' title="' + escapeHtml(item.tooltip) + '"') +
      '><span class="contextMenuItemGutter">' +
      gutter +
      '</span><span class="contextMenuItemLabel">' +
      item.title +
      "</span></li>";
  }

  hideContextMenuListener();
  contextMenu.style.opacity = "0";
  contextMenu.className = "active";
  contextMenu.innerHTML = html;
  let bounds = contextMenu.getBoundingClientRect();
  // Prefer opening down/right of the anchor, flipping up/left when that side
  // would overflow the viewport.
  let left =
    anchor.pageX - window.pageXOffset + bounds.width < window.innerWidth
      ? anchor.pageX - 2
      : anchor.pageX - bounds.width + 2;
  let top =
    anchor.pageY - window.pageYOffset + bounds.height < window.innerHeight
      ? anchor.pageY - 2
      : anchor.pageY - bounds.height + 2;
  // Clamp into the visible viewport: when the flipped side also lacks room (a
  // menu taller/wider than the space to that edge), the raw position spills past
  // the top/left edge and clips the leading items. Pin it inside instead, so a
  // menu larger than the viewport stays anchored to the top/left and its first
  // items remain reachable.
  left = Math.max(
    window.pageXOffset + 2,
    Math.min(left, window.pageXOffset + window.innerWidth - bounds.width - 2)
  );
  top = Math.max(
    window.pageYOffset + 2,
    Math.min(top, window.pageYOffset + window.innerHeight - bounds.height - 2)
  );
  contextMenu.style.left = left + "px";
  contextMenu.style.top = top + "px";
  contextMenu.style.opacity = "1";

  addListenerToClass("contextMenuItem", "click", (ev) => {
    ev.stopPropagation();
    // The click can land on the item's gutter or label span, so resolve back to
    // the <li> that carries data-index rather than trusting ev.target.
    const item = (<HTMLElement>ev.target).closest<HTMLElement>(".contextMenuItem");
    // A disabled item is chosen to no effect, the menu left open as a native
    // one is.
    if (item === null || item.classList.contains("disabled")) return;
    hideContextMenu();
    items[parseInt(item.dataset.index!)]!.onClick();
  });

  contextMenuSource = sourceElem;
  contextMenuSource.classList.add("contextMenuActive");
  // A source that isn't focusable on its own is lent a tabindex for the life of
  // the menu, so closing can hand focus back rather than dropping it on the
  // body. The graph's sources need no loan — they are permanently focusable.
  contextMenuSourceBorrowedFocus =
    !contextMenuSource.hasAttribute("tabindex") && contextMenuSource.tabIndex < 0;
  if (contextMenuSourceBorrowedFocus) contextMenuSource.tabIndex = -1;
  // Nothing is focused within the menu yet: matching native menus, the first
  // arrow key is what moves onto an item.
  contextMenu.focus({ preventScroll: true });
}

/** The menu's focusable items, in visual order (dividers excluded). */
function contextMenuItemElems() {
  return Array.from(contextMenu.querySelectorAll<HTMLElement>(".contextMenuItem"));
}

function focusContextMenuItem(index: number) {
  const elems = contextMenuItemElems();
  if (elems.length === 0) return;
  // Wrap around, mirroring native menu behaviour at either end.
  const target = elems[((index % elems.length) + elems.length) % elems.length]!;
  target.focus({ preventScroll: true });
  if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
}

function contextMenuKeydownListener(e: KeyboardEvent) {
  const elems = contextMenuItemElems();
  const focused = elems.indexOf(<HTMLElement>document.activeElement);
  switch (e.key) {
    case "ArrowDown":
      e.preventDefault();
      focusContextMenuItem(focused + 1);
      break;
    case "ArrowUp":
      // From the container (focused === -1) this lands on the last item, which
      // is what pressing Up on a freshly opened native menu does.
      e.preventDefault();
      focusContextMenuItem(focused - 1);
      break;
    case "Home":
      e.preventDefault();
      focusContextMenuItem(0);
      break;
    case "End":
      e.preventDefault();
      focusContextMenuItem(elems.length - 1);
      break;
    case "Enter":
    case " ":
      if (focused === -1) return;
      e.preventDefault();
      elems[focused]!.click();
      break;
    case "Tab":
      // Native menus dismiss rather than letting Tab walk out of them.
      e.preventDefault();
      hideContextMenu();
      break;
  }
}
function hideContextMenu() {
  // Only hand focus back when it was inside the menu to begin with. Dismissing
  // by clicking elsewhere must not yank focus away from wherever the click
  // just put it.
  const returnFocus = contextMenu.contains(document.activeElement);
  contextMenu.className = "";
  contextMenu.innerHTML = "";
  contextMenu.style.left = "0px";
  contextMenu.style.top = "0px";
  if (contextMenuSource !== null) {
    contextMenuSource.classList.remove("contextMenuActive");
    if (returnFocus && contextMenuSource.isConnected) {
      contextMenuSource.focus({ preventScroll: true });
    }
    if (contextMenuSourceBorrowedFocus) contextMenuSource.removeAttribute("tabindex");
    contextMenuSourceBorrowedFocus = false;
    contextMenuSource = null;
  }
}

/* Dialogs */
/** Who took a dialog away without answering it, as its dismissal hook is told
 *  (#134). `"user"` is the user walking away: the Dismiss button (Stop, for the
 *  cleanup scan), Escape, a ref's double-click. `"system"` is the webview
 *  closing it for reasons of its own, which the user did not choose and may not
 *  have seen: a reload finishing the progress dialog it owns
 *  ({@link hideReloadOwnedOverlays}), the panel losing its repository or
 *  loading from scratch. An overwrite is neither — it runs no hook at all (see
 *  `dialogDismissAction`). */
type DismissalReason = "user" | "system";
function showConfirmationDialog(
  message: string,
  confirmed: () => void,
  sourceElem: HTMLElement | null,
  onDismiss?: (reason: DismissalReason) => void
) {
  showDialog(
    message,
    l10n.dialogYes,
    l10n.dialogCancel,
    () => {
      hideDialog();
      confirmed();
    },
    sourceElem,
    onDismiss
  );
}
function showRefInputDialog(
  message: string,
  defaultValue: string,
  actionName: string,
  actioned: (value: string) => void,
  sourceElem: HTMLElement | null
) {
  showFormDialog(
    message,
    [{ type: "text-ref", name: "", default: defaultValue }],
    actionName,
    (values) => actioned(values[0]),
    sourceElem
  );
}
function showCheckboxDialog(
  message: string,
  checkboxLabel: string,
  checkboxValue: boolean,
  actionName: string,
  actioned: (value: boolean) => void,
  sourceElem: HTMLElement | null,
  rememberKey?: string
) {
  showFormDialog(
    message,
    [
      {
        type: "checkbox",
        name: checkboxLabel,
        value: checkboxValue,
        remember: rememberKey !== undefined
      }
    ],
    actionName,
    (values) => actioned(values[0] === "checked"),
    sourceElem,
    rememberKey
  );
}
function showSelectDialog(
  message: string,
  defaultValue: string,
  options: { name: string; value: string }[],
  actionName: string,
  actioned: (value: string) => void,
  sourceElem: HTMLElement | null,
  rememberKey?: string
) {
  showFormDialog(
    message,
    [
      {
        // A stable, non-displayed name (single selects never render their name)
        // so the remembered value is keyed by name, not position — see
        // dialogMemory.ts. Only meaningful when rememberKey is set.
        type: "select",
        name: "selection",
        options: options,
        default: defaultValue,
        remember: rememberKey !== undefined
      }
    ],
    actionName,
    (values) => actioned(values[0]),
    sourceElem,
    rememberKey
  );
}
/** On confirm, persist or forget a dialog's remembered choices based on the
 *  "Remember my choice" toggle. Updates the local copy optimistically; the save
 *  message to the extension host is one-way (globalState, shared across repos). */
function saveOrForgetDialogMemory(
  rememberKey: string,
  inputs: DialogInput[],
  values: string[],
  hadMemory: boolean
) {
  const rememberElem = <HTMLInputElement | null>document.getElementById("dialogRememberChoice");
  if (rememberElem === null) return; // present whenever rememberKey is set; defensive
  if (rememberElem.checked) {
    const remembered = extractDialogMemory(inputs, values);
    dialogMemory[rememberKey] = remembered;
    sendMessage({ command: "saveDialogMemory", dialogKey: rememberKey, values: remembered });
  } else if (hadMemory) {
    delete dialogMemory[rememberKey];
    sendMessage({ command: "saveDialogMemory", dialogKey: rememberKey, values: null });
  }
}
/** A form dialog's input `i`, in `showFormDialog`'s one index space. */
function dialogInputElem(i: number) {
  return document.getElementById("dialogInput" + i);
}
/** What the user left in the form inputs `dialogInput<offset + i>`: a select's
 *  value, "checked" or "unchecked" for a checkbox, a text box's text. */
function dialogFormValues(inputs: DialogInput[], offset: number): string[] {
  return inputs.map((input, i) => {
    const elem = dialogInputElem(offset + i);
    if (input.type === "select") return (<HTMLSelectElement>elem).value;
    if (input.type === "checkbox")
      return (<HTMLInputElement>elem).checked ? "checked" : "unchecked";
    return (<HTMLInputElement>elem).value;
  });
}
/** The rows of a form table: one per input, `dialogInput<offset + i>` each. A
 *  multi-input table gives every row a label column; a single one shows only
 *  its control. */
function dialogFormRows(inputs: DialogInput[], offset: number, multiElementForm: boolean) {
  let html = "";
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i],
      id = offset + i;
    if (input.type === "checkbox") {
      // Checkboxes always sit to the left of their own label (the native
      // VS Code direction), spanning the label column in multi-input forms.
      html +=
        "<tr><td" +
        (multiElementForm ? ' colspan="2"' : "") +
        '><span class="dialogFormCheckbox"><label><input id="dialogInput' +
        id +
        '" type="checkbox"' +
        (input.value ? " checked" : "") +
        "/>" +
        input.name +
        "</label></span></td></tr>";
      continue;
    }
    html += "<tr>" + (multiElementForm ? "<td>" + input.name + "</td>" : "") + "<td>";
    if (input.type === "select") {
      html += '<select id="dialogInput' + id + '">';
      for (let j = 0; j < input.options.length; j++) {
        // The value is escaped as well as the name: a remote's name is an
        // option value (the Push dialog's advanced remote), and git allows a
        // `"` in one.
        html +=
          '<option value="' +
          escapeHtml(input.options[j].value) +
          '"' +
          (input.options[j].value === input.default ? " selected" : "") +
          ">" +
          escapeHtml(input.options[j].name) +
          "</option>";
      }
      html += "</select>";
    } else {
      html +=
        '<input id="dialogInput' +
        id +
        '" type="text" value="' +
        escapeHtml(input.default) +
        '"' +
        (input.type === "text" && input.placeholder !== null
          ? ' placeholder="' + escapeHtml(input.placeholder) + '"'
          : "") +
        "/>";
    }
    html += "</td></tr>";
  }
  return html;
}
/**
 * A dialog that asks for a few values at once, and answers `actioned` with
 * them in input order.
 *
 * `advanced`, when given, folds a further set of inputs under a native
 * `<details>/<summary>` disclosure at the foot of the form, below "Remember my
 * choice", collapsed when it opens (#303): the disclosure is
 * keyboard-reachable and toggles without any code of ours. Folding only hides:
 * the section's values count whether it is open or not — a ref input in it
 * blocks submitting while it is empty or invalid, and opening the section on
 * that refused submit shows which — so callers give them defaults that do
 * what the form did before the section existed. `actioned` gets the form's own
 * values as ever, and the section's beside them in its own input order (empty
 * without a section). Their `dialogInput<i>` ids continue where the form's
 * stop, so the two never collide. Advanced inputs are never remembered — see
 * `DialogAdvancedSection`.
 *
 * `preview`, when given, adds a quiet block that says what submitting would do
 * (#304) — inside the advanced section when there is one, beneath the inputs
 * otherwise — drawn when the form opens and again on every edit of any input.
 * It is handed the form read exactly as submitting reads it, so it never
 * describes values other than the ones `actioned` would get. Without it the
 * form is what it always was.
 */
function showFormDialog(
  message: string,
  inputs: DialogInput[],
  actionName: string,
  actioned: (values: string[], advanced: string[]) => void,
  sourceElem: HTMLElement | null,
  rememberKey?: string,
  advanced?: DialogAdvancedSection,
  preview?: DialogFormPreview,
  dismissed?: () => void
) {
  // With a rememberKey, seed the remembered selects/checkboxes and offer a
  // "Remember my choice" toggle below the form (free-text inputs are never
  // remembered). hasMemory drives both the seeding and the toggle's checked
  // state, and lets a later un-check forget the stored choice. Only the form's
  // own inputs take part: the advanced ones are never handed to the memory.
  const hasMemory = rememberKey !== undefined && dialogMemory[rememberKey] !== undefined;
  if (rememberKey !== undefined) inputs = applyDialogMemory(inputs, dialogMemory[rememberKey]);
  const advancedInputs = advanced?.inputs ?? [];
  const allInputs = [...inputs, ...advancedInputs];
  const multiElementForm = inputs.length > 1;
  // A polite live region: a screen reader hears the new destination after an
  // edit without being interrupted.
  const previewHtml =
    preview === undefined ? "" : '<div class="dialogFormPreview" aria-live="polite"></div>';
  let html =
    message +
    '<br><table class="dialogForm ' +
    (multiElementForm ? "multi" : "single") +
    '">' +
    dialogFormRows(inputs, 0, multiElementForm) +
    "</table>";
  if (rememberKey !== undefined) {
    // Its own single-row form table so it inherits the themed checkbox styling
    // without changing the layout of the inputs above. Read back by its fixed
    // id on submit. Above the advanced section: it is about the inputs it
    // sits beneath, and the folded ones are never remembered.
    html +=
      '<br><table class="dialogForm single"><tr><td>' +
      '<span class="dialogFormCheckbox"><label><input id="dialogRememberChoice" type="checkbox"' +
      (hasMemory ? " checked" : "") +
      "/>" +
      l10n.dialogRememberChoice +
      "</label></span></td></tr></table>";
  }
  if (advanced !== undefined) {
    // An explicit tabindex: `summary` is focusable by nature, but the dialog's
    // own Tab cycling only visits what `dialogTabStops` selects. The preview
    // folds with the inputs it describes.
    html +=
      '<details class="dialogAdvanced"><summary tabindex="0">' +
      escapeHtml(advanced.summary) +
      "</summary>" +
      (advancedInputs.length > 0
        ? '<table class="dialogForm multi">' +
          dialogFormRows(advancedInputs, inputs.length, true) +
          "</table>"
        : "") +
      previewHtml +
      "</details>";
  } else {
    html += previewHtml;
  }
  // The form's answer as it stands: what submitting hands `actioned`, and what
  // the preview is drawn from — one reading, so the two cannot drift apart.
  const answer = (): [values: string[], advanced: string[]] => [
    dialogFormValues(inputs, 0),
    dialogFormValues(advancedInputs, inputs.length)
  ];
  // The ref inputs whose value must be a usable ref name before the form can
  // be submitted, folded or not.
  const refInputs = allInputs.flatMap((input, i) => (input.type === "text-ref" ? [i] : []));
  const badRefInput = (i: number) => {
    return isRefNameInvalid((<HTMLInputElement>dialogInputElem(i)).value);
  };
  const checkRefInputs = () => {
    const elems = refInputs.map((i) => <HTMLInputElement>dialogInputElem(i));
    // The rule's one answer split in two: an empty input is said apart.
    const noInput = elems.some((elem) => elem.value === ""),
      invalidInput = elems.some((elem) => elem.value !== "" && isRefNameInvalid(elem.value));
    const newClassName = "active" + (noInput ? " noInput" : invalidInput ? " inputInvalid" : "");
    if (dialog.className !== newClassName) {
      dialog.className = newClassName;
      document.getElementById("dialogAction")!.title = invalidInput
        ? l10n.invalidCharacters.replace("{0}", actionName)
        : "";
    }
  };
  // A form lays its buttons out the native way, primary outermost: Cancel
  // first, in the markup as well as on screen.
  const dismissFirst = true;
  showDialog(
    html,
    actionName,
    l10n.dialogCancel,
    () => {
      // Checked again rather than trusted: the classes are only as fresh as
      // the last keyup, and what is submitted is what is there now.
      if (refInputs.length > 0) checkRefInputs();
      if (dialog.className === "active noInput" || dialog.className === "active inputInvalid") {
        // A refusal for a value folded out of sight would explain nothing:
        // unfold the section that holds it.
        if (refInputs.some((i) => i >= inputs.length && badRefInput(i))) {
          const section = dialog.querySelector<HTMLDetailsElement>("details.dialogAdvanced");
          if (section !== null) section.open = true;
        }
        return;
      }
      const [values, advancedValues] = answer();
      if (rememberKey !== undefined)
        saveOrForgetDialogMemory(rememberKey, inputs, values, hasMemory);
      hideDialog();
      actioned(values, advancedValues);
    },
    sourceElem,
    dismissed,
    dismissFirst
  );
  // A form starts on its first input (#141), not on the dialog it sits in.
  dialogInputElem(0)?.focus();

  for (const i of refInputs) {
    const dialogInput = <HTMLInputElement>dialogInputElem(i);
    dialogInput.addEventListener("keyup", () => {
      const sub = viewState.referenceInputSpaceSubstitution;
      if (sub !== "None" && dialogInput.value.includes(" ")) {
        const pos = dialogInput.selectionStart;
        dialogInput.value = substituteRefSpaces(dialogInput.value, sub);
        if (pos !== null) dialogInput.setSelectionRange(pos, pos);
      }
      checkRefInputs();
    });
  }
  if (refInputs.length > 0) checkRefInputs();
  const previewBox = dialog.querySelector<HTMLElement>(".dialogFormPreview");
  const redrawPreview = () => {
    if (preview !== undefined && previewBox !== null) previewBox.innerHTML = preview(...answer());
  };
  if (previewBox !== null) {
    redrawPreview();
    // `input` for typing, `change` for a select or a tick, and `keyup` as well
    // because a ref input's own keyup listener (added above, so run first)
    // may substitute its spaces after `input` has fired — the preview must
    // show the name that will be sent, not the one typed.
    for (let i = 0; i < allInputs.length; i++) {
      const elem = dialogInputElem(i)!;
      for (const type of ["input", "change", "keyup"]) elem.addEventListener(type, redrawPreview);
    }
  }
}
function showTagDetailsDialog(details: GitTagDetails) {
  let html = "<b>" + l10n.detailTagObject + "</b>" + escapeHtml(details.tagHash) + "<br>";
  html += "<b>" + l10n.detailCommit + "</b>" + escapeHtml(details.commitHash) + "<br>";
  html += "<b>" + l10n.detailTagger + "</b>" + escapeHtml(details.name);
  if (details.email !== "") {
    html +=
      ' &lt;<a href="mailto:' +
      encodeURIComponent(details.email) +
      '">' +
      escapeHtml(details.email) +
      "</a>&gt;";
  }
  html += "<br>";
  if (details.date !== null) {
    html += "<b>" + l10n.detailDate + "</b>" + new Date(details.date * 1000).toString() + "<br>";
  }
  const tagSig = signatureCategory(details.signatureStatus);
  if (tagSig !== null) {
    html +=
      "<b>" +
      l10n.detailSignature +
      '</b><span class="commitSignature ' +
      tagSig +
      '">' +
      (tagSig === "bad" ? "✗" : tagSig === "good" ? "✓" : "?") +
      "</span> " +
      (tagSig === "good"
        ? l10n.signatureGood
        : tagSig === "unverified"
          ? l10n.signatureUnverified
          : l10n.signatureBad) +
      "<br>";
  }
  if (details.message !== "") {
    let msg = preserveLeadingWhitespace(escapeHtml(details.message));
    if (viewState.markdown) msg = renderInlineMarkdown(msg);
    html += "<br>" + msg.replace(/\n/g, "<br>");
  }
  showDialog(html, null, l10n.dialogDismiss, null, null);
}
/** `note`, when given, is HTML shown beneath the reason — callers escape their
 *  own interpolations, as for `message`. `action`, when given, is a button
 *  before Dismiss: its `name` plain text; taking it closes the dialog, which
 *  runs no dismissal hook, then runs `run`. */
function showErrorDialog(
  message: string,
  reason: string | null,
  sourceElem: HTMLElement | null,
  onDismiss?: (reason: DismissalReason) => void,
  note: string | null = null,
  action: { name: string; run: () => void } | null = null
) {
  showDialog(
    svgIcons.alert +
      message +
      (reason !== null
        ? '<br><span class="errorReason">' + escapeHtml(reason).split("\n").join("<br>") + "</span>"
        : "") +
      (note !== null ? "<br>" + note : ""),
    action === null ? null : escapeHtml(action.name),
    l10n.dialogDismiss,
    action === null
      ? null
      : () => {
          hideDialog();
          action.run();
        },
    sourceElem,
    onDismiss
  );
}
/** One sequence for every kind of progress dialog. Per-kind sequences already
 *  keep a kind's stale answers out of its own later dialogs; what they cannot
 *  do is keep one kind's answer out of another kind's dialog, because their
 *  numbers overlap. */
let progressDialogSeq = 0;
/**
 * The one place a progress dialog is built.
 *
 * `#actionRunning` is not decoration: it is the mark by which
 * {@link hideReloadOwnedOverlays} tells a dialog the webview raised for an
 * action in flight from a question it asked the user. A progress dialog written
 * out by hand somewhere else would either carry the mark by imitation — a
 * convention with nothing enforcing it — or lack it, and then survive the very
 * reload it was waiting for. So the markup is built here and the entry points
 * below differ only in what they pass in.
 *
 * The mark says *a* progress dialog is up, not whose. That is what the
 * returned owner token is for: it is written onto the mark as `data-token`
 * (the conflict prediction's precedent), and {@link progressDialogOwnedBy} is
 * how a host answer arriving later asks whether the dialog on screen is still
 * the one its request raised. Every close destroys the mark and the token with
 * it, so there is no owner to forget to clear.
 *
 * `content` is inserted as HTML, so callers escape their own interpolations;
 * `dismissName` is the Dismiss button's label, which the cleanup scan replaces
 * with "Stop" because for that one wait, dismissing is what stops it. Null
 * leaves the button out, for a wait that closing the dialog would not stop.
 */
function showActionRunningDialogWith(
  content: string,
  dismissName: string | null,
  onDismiss?: (reason: DismissalReason) => void
): number {
  return showProgressDialog(svgIcons.loading + content, "", dismissName, onDismiss);
}
/** The progress dialog itself: `content`, then `detail` under it. */
function showProgressDialog(
  content: string,
  detail: string,
  dismissName: string | null,
  onDismiss?: (reason: DismissalReason) => void
): number {
  const owner = ++progressDialogSeq;
  showDialog(
    '<span id="actionRunning" data-token="' + owner + '">' + content + "</span>" + detail,
    null,
    dismissName,
    null,
    null,
    onDismiss
  );
  return owner;
}
/** The progress dialog `owner` raised, while it is still the one on screen. */
function progressDialogOwnedBy(owner: number): HTMLElement | null {
  const running = document.getElementById("actionRunning");
  return running !== null && running.dataset.token === String(owner) ? running : null;
}
function showActionRunningDialog(command: string): number {
  return showActionRunningDialogWith(command + " ...", l10n.dialogDismiss);
}
/** A progress dialog with no Dismiss, for an action the host cannot be asked to
 *  stop: closing it early would only hide work that goes on regardless. It
 *  closes the way the others do — the refresh after success, or the error. */
function showUnstoppableActionRunningDialog(command: string) {
  showActionRunningDialogWith(command + " ...", null);
}
function showDialog(
  html: string,
  actionName: string | null,
  dismissName: string | null,
  actioned: (() => void) | null,
  sourceElem: HTMLElement | null,
  onDismiss?: (reason: DismissalReason) => void,
  dismissFirst: boolean = false
) {
  // Writing over the batch retry offer takes away a question with neither
  // answer given, and the run behind it has no other way to hear about that
  // (#125). This is the one funnel every dialog is raised through, so it is the
  // one place that catches all of the offer's destruction routes rather than
  // the call sites that take it — fewer since host answers wait behind a
  // dialog of the user's instead (#243), but a delegated action's dialog still
  // takes the slot, and the next route need not remember. Before the new markup, so
  // the dialog arriving here keeps the screen — see `abandonBatchRun`.
  if (document.getElementById("batchRetryOffer") !== null) gitGraph.abandonBatchRun();
  // A dialog the host raises on its own — an error, a batch summary — can find
  // a context menu open. The backing covers the menu (#218), so leaving it
  // open would strand it there, to reappear when the dialog closes offering
  // actions from before whatever the dialog reports. A menu item's own dialog
  // never gets here with the menu open: the click closes the menu first.
  if (contextMenu.classList.contains("active")) hideContextMenu();
  // Only the first of a run of dialogs has an opener: one raised over another
  // takes focus from inside the dialog, which is about to be written over, and
  // the place to come back to is still where the first one took it from.
  if (!isDialogOpen()) {
    dialogOpener = takeDialogOpener();
    setBackgroundInert(true);
  }
  dialogBacking.className = "active";
  dialog.className = "active";
  // The page holds still behind it (#230); main.css says how.
  document.documentElement.classList.add("dialogOpen");
  const action =
    actionName !== null
      ? '<button type="button" id="dialogAction" class="roundedBtn">' + actionName + "</button>"
      : "";
  const dismiss =
    dismissName !== null
      ? '<button type="button" id="dialogDismiss" class="roundedBtn">' + dismissName + "</button>"
      : "";
  // In the order they are shown, so that Tab visits them in that order too.
  const buttons = dismissFirst ? dismiss + action : action + dismiss;
  // No row at all without buttons: an empty one keeps its top margin, and the
  // content would sit that much above the dialog's centre.
  dialog.innerHTML =
    html + (buttons !== "" ? '<div class="dialogButtons">' + buttons + "</div>" : "");
  if (actionName !== null && actioned !== null)
    document.getElementById("dialogAction")!.addEventListener("click", actioned);
  dialogDismissAction = onDismiss ?? null;
  document.getElementById("dialogDismiss")?.addEventListener("click", () => dismissDialog("user"));
  // Focus starts on the dialog itself, so Enter confirms and Tab enters at
  // either end; a form dialog then moves it on to its first input. Without
  // the scroll: the page is locked, and the browser bringing a focused element
  // into view is the one scroll that lock cannot stop (#230).
  dialog.focus({ preventScroll: true });

  // A dialog arriving over another one takes its row's highlight too: the row
  // the old dialog was about is no longer what any dialog is about, and nothing
  // else would clear it short of a redraw.
  if (dialogMenuSource !== null) dialogMenuSource.classList.remove("dialogActive");
  dialogMenuSource = sourceElem;
  if (dialogMenuSource !== null) dialogMenuSource.classList.add("dialogActive");
}
/** Close the dialog. The plain close: the dialog's dismissal hook does *not*
 *  run, because this is also how a dialog closes when its action was taken —
 *  a confirmed dialog was not dismissed. Anything closing a dialog the user did
 *  not answer wants {@link dismissDialog} instead. */
function hideDialog() {
  const wasOpen = isDialogOpen();
  dialogBacking.className = "";
  dialog.className = "";
  document.documentElement.classList.remove("dialogOpen");
  dialog.innerHTML = "";
  dialogDismissAction = null;
  if (dialogMenuSource !== null) {
    dialogMenuSource.classList.remove("dialogActive");
    dialogMenuSource = null;
  }
  if (wasOpen) {
    // Live again first: an inert element cannot take focus back.
    setBackgroundInert(false);
    returnDialogFocus(dialogOpener);
    dialogOpener = null;
  }
  // The slot is empty; a dialog owed one is now due — once the closing route
  // has finished, and only one owed as of now (see `payOwedDialog`, which
  // defers and checks both).
  payOwedDialog();
}
/** Close the dialog without an answer, running whatever it declared for that
 *  and telling it who closed it. The hook is read before the close so that a
 *  hook which opens a dialog of its own is not undone by the close that
 *  invited it. */
function dismissDialog(reason: DismissalReason) {
  const onDismiss = dialogDismissAction;
  hideDialog();
  if (onDismiss !== null) onDismiss(reason);
}

/** Whether a modal dialog is up. Three callers want quite different things of
 *  it — one closes the dialog, one hands it the keyboard, one holds automatic
 *  loading back (#124) — and what they share is the question, not the answer,
 *  which is why this is the question rather than a third spelling of it. */
function isDialogOpen() {
  return dialog.classList.contains("active");
}

/* Modal focus (#141), on the WAI-ARIA APG's modal dialog pattern. The backing
   takes the mouse; these take the keyboard: the background is `inert` for as
   long as a dialog stands, Tab cycles inside the dialog, and focus goes back
   to where it came from when the last dialog of a run closes. */

/** Where a dialog took focus from, and how to find that place again if a
 *  redraw replaces the element while the dialog stands: its graph row's key,
 *  else its id (the footer's controls are known by theirs). */
interface DialogOpener {
  readonly elem: HTMLElement;
  readonly rowKey: string | null;
  readonly id: string;
}

/** The element holding focus as a dialog opens, or null when nothing does. */
function takeDialogOpener(): DialogOpener | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return null;
  return { elem: active, rowKey: gitGraph.graphRowKeyOf(active), id: active.id };
}

/** Focus back to the opener; failing that, to the row or control that has
 *  replaced it; failing that, to the commit table, which carries
 *  `tabindex="-1"` for this the way the footer does for its own (#82). Nothing
 *  held focus when the dialog opened, nothing is given it now. */
function returnDialogFocus(opener: DialogOpener | null) {
  if (opener === null) return;
  // Connected is not enough: an element can still have stopped being
  // focusable — a context menu source whose borrowed tabindex was handed back.
  if (opener.elem.isConnected && focusTook(opener.elem)) return;
  if (opener.rowKey !== null && gitGraph.focusGraphRowByKey(opener.rowKey)) return;
  const sameId = opener.id !== "" ? document.getElementById(opener.id) : null;
  if (sameId !== null && focusTook(sameId)) return;
  document.getElementById("commitTable")?.focus({ preventScroll: true });
}

/** Focus `elem` without scrolling, and say whether it took. */
function focusTook(elem: HTMLElement): boolean {
  elem.focus({ preventScroll: true });
  return document.activeElement === elem;
}

/** Make one child of `<body>` inert, or live again — never the dialog or its
 *  backing, which are what stays in reach. */
function markInert(elem: Element, inert: boolean) {
  if (elem !== dialog && elem !== dialogBacking) elem.toggleAttribute("inert", inert);
}

/** Every child of `<body>` but the dialog and its backing, the toolbar's
 *  popups and a docked Commit Details View included, out of reach of focus and
 *  pointer alike. */
function setBackgroundInert(inert: boolean) {
  if (inert) {
    lateBackgroundObserver.observe(document.body, { childList: true });
  } else {
    lateBackgroundObserver.takeRecords();
    lateBackgroundObserver.disconnect();
  }
  for (const child of Array.from(document.body.children)) markInert(child, inert);
}

/** The dialog's Tab stops, in document order. Rendered ones only, where the
 *  browser can say: Tab must not stop on what `display: none` hides. */
function dialogTabStops(): HTMLElement[] {
  return Array.from(
    dialog.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]")
  ).filter(
    (elem) =>
      elem.tabIndex >= 0 &&
      !(elem as HTMLButtonElement).disabled &&
      (typeof elem.checkVisibility !== "function" || elem.checkVisibility())
  );
}

/** Tab and Shift+Tab, wrapping at either end. From the dialog itself, or from
 *  anywhere else focus has ended up, they enter at the end they move towards. */
function cycleDialogFocus(backwards: boolean) {
  const stops = dialogTabStops();
  if (stops.length === 0) {
    dialog.focus({ preventScroll: true });
    return;
  }
  const from = stops.indexOf(<HTMLElement>document.activeElement);
  const to =
    from === -1
      ? backwards
        ? stops.length - 1
        : 0
      : (from + (backwards ? -1 : 1) + stops.length) % stops.length;
  stops[to].focus();
}

/** Escape, and the other places that close both overlays without an answer.
 *  A dismissal, not a plain close; `reason` says whether the user walked away
 *  (Escape, a ref's double-click) or the panel took the dialog down under them
 *  (no repository, a load from scratch). */
function hideDialogAndContextMenu(reason: DismissalReason) {
  if (isDialogOpen()) dismissDialog(reason);
  if (contextMenu.classList.contains("active")) hideContextMenu();
}

/**
 * Close the progress dialog and the context menu when a background reload
 * finishes.
 *
 * The reload's own action put up a progress dialog ("Checking out …") and that
 * dialog has nothing left to say once the reload lands; leaving it up strands
 * the user behind an overlay whose only exit is Escape. But a *confirmation*
 * standing at the same moment belongs to the user, not to the reload: the file
 * watcher fires on any `.git` write, so an unrelated commit in the terminal
 * would otherwise take away a question the user is halfway through reading —
 * and with it any chance of answering Yes.
 *
 * `#actionRunning` is what separates those two, and that is the whole of what
 * it separates. It is an existence check, not an identity, and deliberately
 * so: nothing ties a reload to the action whose progress dialog it finishes —
 * the host's `refresh` carries no such thing — so this cannot ask whether the
 * dialog is *this reload's*. A host query's progress dialog ("Check for
 * Unmerged Changes", the cleanup dialog's opening request, its deep scan) is
 * closed here along with an action's. What the owner token on the mark does
 * settle is what happens next: closing the dialog takes its owner with it, so
 * the query's late answer is dropped on arrival rather than written into
 * whatever progress dialog the user has raised since (#127). And the dialog's
 * hook is told the system closed it, not the user (#134), so a hook whose
 * answer differs — the cleanup scan's, whose Stop asks for the list back — does
 * not treat this close as the user asking for anything. Every progress dialog
 * is built by {@link showActionRunningDialogWith} rather than by hand so that
 * the mark, and its owner, are produced in one place.
 *
 * The context menu is not held back with it, deliberately. Its contents are a
 * snapshot — what can be dropped, what is HEAD, which refs are cleanup
 * candidates, the rebase range — computed from exactly the state the redraw has
 * just replaced, and it is positioned in page coordinates against a row that no
 * longer exists there. Keeping it open would keep offering Drop, Reset and
 * Delete computed against a graph that has moved underneath them. Reopening it
 * costs one right-click; a half-filled dialog cannot be reopened at all.
 */
function hideReloadOwnedOverlays() {
  if (document.getElementById("actionRunning") !== null) dismissDialog("system");
  if (contextMenu.classList.contains("active")) hideContextMenu();
}

/* Global Listeners — registered by `startGitGraphView` */
// However focus arrives — a click, Tab, or the arrow keys — the group it landed
// in points its tab stop at it, so Tab comes back to where the user left off.
function documentFocusin(e: FocusEvent) {
  gitGraph.syncTabStop(e.target);
  syncDialogTabStop(e.target);
}
function documentKeyup(e: KeyboardEvent) {
  // A dialog without Dismiss offers no way out, and Escape is not one either.
  if (
    e.key === "Escape" &&
    !(isDialogOpen() && document.getElementById("dialogDismiss") === null)
  ) {
    hideDialogAndContextMenu("user");
  }
}
// Rows of overlap kept when Page Up/Down jumps a screenful, so the user has
// something to re-orient against on the far side of the jump. Up/Down no longer
// scroll at all — they move focus between rows (see ADR-0014).
const PAGE_SCROLL_OVERLAP = 48;
/** A screenful is what the user can see of the graph, and the frozen header
 *  (#206) is not part of that: jumping the whole viewport would carry rows
 *  from under the header's lower edge straight past it, unseen, and the
 *  overlap is smaller than the header — so it would skip rows outright. Nor is
 *  a Commit Details View docked over the bottom (#217), for the same reason
 *  at the other edge: rows the jump carries under it are never seen. */
function pageScrollStep() {
  const visible = window.innerHeight - frozenHeaderHeight() - dockedCdvHeight();
  return Math.max(visible - PAGE_SCROLL_OVERLAP, PAGE_SCROLL_OVERLAP);
}
function documentKeydown(e: KeyboardEvent) {
  if (isDialogOpen()) {
    if (e.key === "Tab") {
      // The background is inert, so the browser's own Tab would walk off the
      // end of the dialog and out of the webview altogether.
      e.preventDefault();
      cycleDialogFocus(e.shiftKey);
      return;
    }
    // A list in the dialog is a roving group of its own (#145), and the keys it
    // owns — Enter on a row among them — are not "confirm".
    if (dialogListKeydown(e)) return;
    // Enter submits the dialog's primary action, but not while an IME
    // composition is in progress (e.g. the Enter that confirms a CJK candidate
    // on macOS reports isComposing on keydown). The action's own click handler
    // no-ops when the form is empty/invalid, so firing it is safe.
    //
    // Except on a control that OWNS_ENTER. Pressing Action as well would answer
    // a focused Dismiss twice over, both ways (#141). Everywhere else — the
    // dialog itself, a text input, a checkbox — Enter stays "confirm", and the
    // browser's own default is cancelled so it is the only thing Enter does.
    if (e.key === "Enter" && !e.isComposing) {
      const target = e.target;
      if (target instanceof Element && dialog.contains(target) && target.matches(OWNS_ENTER))
        return;
      e.preventDefault();
      const dialogAction = document.getElementById("dialogAction");
      if (dialogAction !== null) dialogAction.click();
    }
    return;
  }
  // An open menu owns the keyboard: arrows walk its items instead of scrolling
  // the graph, and Enter runs the focused action. Escape is handled on keyup.
  if (contextMenu.classList.contains("active")) {
    contextMenuKeydownListener(e);
    return;
  }
  // Don't hijack keys (arrows, Ctrl+R/H/F) while the user is typing in a text
  // field such as the Find input or a dropdown filter.
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
  // The repo dropdown is a popup and owns the keyboard while it is open, the
  // same way the context menu above does — its own listener handles the keys it
  // wants, and nothing here may move focus out from under the rest.
  if (document.getElementById("repoDropdownList")?.classList.contains("active") === true) return;
  // So does the Repository Settings drawer while focus is inside it: its select
  // wants the arrows, and its own listener handles Escape.
  if (active instanceof HTMLElement && active.closest("#repoSettingsDrawer") !== null) return;
  // Configurable CTRL/CMD shortcuts; each is null when set to UNASSIGNED.
  const kb = viewState.keybindings;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && kb.refresh !== null && key === kb.refresh) {
    e.preventDefault();
    gitGraph.refresh(true);
  } else if ((e.ctrlKey || e.metaKey) && kb.scrollToHead !== null && key === kb.scrollToHead) {
    e.preventDefault();
    gitGraph.scrollToHead();
  } else if ((e.ctrlKey || e.metaKey) && kb.find !== null && key === kb.find) {
    e.preventDefault();
    gitGraph.showFind();
  } else if ((e.ctrlKey || e.metaKey) && kb.scrollToStash !== null && key === kb.scrollToStash) {
    e.preventDefault();
    gitGraph.scrollToStash(!e.shiftKey);
  } else if ((e.ctrlKey || e.metaKey) && e.key === "ArrowUp") {
    // Shift follows the alternative branch at a fork.
    if (gitGraph.commitDetailsNavigateGraph("child", e.shiftKey)) e.preventDefault();
  } else if ((e.ctrlKey || e.metaKey) && e.key === "ArrowDown") {
    if (gitGraph.commitDetailsNavigateGraph("parent", e.shiftKey)) e.preventDefault();
  } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    // Down out of the footer is the one direction with nowhere to go. ADR-0014
    // made Up/Down unconditional and had them "enter the grid" when nothing
    // held focus, because nothing holding focus meant `<body>`, which is
    // nowhere; since #88 the footer is somewhere, and it is *below* the graph.
    // That makes the two directions different, so they are treated
    // differently rather than as one "focus is outside the grid" case:
    //
    // - **Up** has the whole table above it, and `moveRowFocus(-1)` steps into
    //   the last row — which is the row directly above the footer, and exactly
    //   what ADR-0014 asks for. It keeps the key.
    // - **Down** has nothing below it. Entering the grid from the *first* row
    //   would answer it by travelling up past every loaded commit to the top
    //   of the table, so the key goes back to the browser, whose answer is to
    //   scroll. That is the one Down here can mean.
    if (e.key === "ArrowDown" && active instanceof HTMLElement) {
      if (active.closest("#footer") !== null) return;
    }
    // Up/Down move focus between rows, as they do in any list — inside the
    // Commit Details View's file list when focus is there, otherwise through
    // the graph's own rows. Scrolling is Page Up/Down's job now.
    e.preventDefault();
    const delta = e.key === "ArrowUp" ? -1 : 1;
    if (!gitGraph.moveCdvFileFocus(delta)) gitGraph.moveRowFocus(delta);
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    if (gitGraph.moveWidgetFocus(e.key === "ArrowLeft" ? -1 : 1)) e.preventDefault();
  } else if (e.key === "PageUp" || e.key === "PageDown") {
    e.preventDefault();
    window.scrollBy(0, e.key === "PageUp" ? -pageScrollStep() : pageScrollStep());
  } else if (e.key === "Enter" || e.key === " ") {
    // Activate the focused row the way a click would. The ref chips and column
    // headers have no click action of their own — their actions live in the
    // menu — but routing every member through the same call keeps the rule to
    // one sentence, and stops Space scrolling the page out from under them.
    if (active instanceof HTMLElement && active.matches(ACTIVATABLE)) {
      e.preventDefault();
      active.click();
    }
  } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
    if (active instanceof HTMLElement && active.matches(MENU_SOURCES)) {
      e.preventDefault();
      active.dispatchEvent(new Event(MENU_KEY_EVENT, { bubbles: true }));
    }
  }
}
function hideContextMenuListener() {
  if (contextMenu.classList.contains("active")) hideContextMenu();
}

/** Items the rest of the page adds to a CDV file's context menu, after the
 *  graph's own; none unless it adds some (`GraphInPage.addCdvFileMenuItems`). */
let cdvFileMenuItems: ((file: CdvFileMenuTarget) => ContextMenuElement[]) | undefined;

/** What the rest of the page offers on a refusal while another worktree has
 *  the branch (#512); none unless it offers it
 *  (`GraphInPage.offerHoldingWorktreeSwitch`). */
let holdingWorktreeSwitch: HoldingWorktreeSwitch | undefined;

/** What the host's webview entry added to the graph's branch and commit menus,
 *  and to its conflict banner, when it started the graph (`startGitGraphView`,
 *  ADR-0035); none from the VS Code entry. */
let menuContributions: GraphMenuContributions | undefined;

/**
 * Build the graph view into the page and start listening — what loading the
 * VS Code entry did before this module could be imported (ADR-0031). Once per
 * page: the view and its listeners live in this module's scope, so a second
 * call would build a second view over the first, both listening.
 *
 * The page has to be ready for it: the markup of `buildWebviewMarkup` in
 * `<body>`, and the `viewState` and `l10n` globals set — both written into the
 * page by whichever Host serves it, VS Code or the desktop host. The order below
 * is the order the statements ran in at load before, and some of it matters:
 * the error reporter is armed before anything that can throw, and the view
 * exists before the first message or key can reach it.
 *
 * `contributions` are the items the entry adds to the graph's branch and
 * commit menus, and the conflict banner's files' menu, fixed for the page's
 * life (ADR-0035): the desktop entry's worktree items (#513) and its ways of
 * opening a conflicted file (#411). The VS Code entry passes none, and its
 * menus are the graph's own alone.
 */
export function startGitGraphView(contributions: GraphMenuContributions = {}): GraphInPage {
  errorReporter.watchGlobals(window);
  menuContributions = contributions;

  contextMenu = document.getElementById("contextMenu")!;
  dialog = document.getElementById("dialog")!;
  dialogBacking = document.getElementById("dialogBacking")!;
  dialogMemory = viewState.dialogMemory ?? {};
  gitGraph = createGitGraphView();

  window.addEventListener("message", receiveResponseMessage);
  document.addEventListener("focusin", documentFocusin);
  document.addEventListener("keyup", documentKeyup);
  document.addEventListener("keydown", documentKeydown);
  document.addEventListener("click", hideContextMenuListener);
  document.addEventListener("contextmenu", hideContextMenuListener);
  document.addEventListener("mouseleave", hideContextMenuListener);
  // A click on the context menu itself but not on a specific item (e.g. a
  // divider or the padding) should keep it open so the user can re-aim, rather
  // than bubbling to the document listener that closes it.
  contextMenu.addEventListener("click", (e) => e.stopPropagation());

  const view = gitGraph;
  return {
    runRefAction: (action, ref, repo) => view.runSideViewRefAction(action, ref, repo),
    runRefBatchAction: (action, targets, skipped, repo) =>
      view.runSideViewRefBatchAction(action, targets, skipped, repo),
    deleteConfirmedBranches: (branches, repo, ended) =>
      view.deleteConfirmedBranches(repo, branches, ended),
    rememberedInputs: (key, inputs) => applyDialogMemory(inputs, dialogMemory[key]),
    rememberInputs: (key, inputs, values) => {
      const remembered = extractDialogMemory(inputs, values);
      dialogMemory[key] = remembered;
      sendMessage({ command: "saveDialogMemory", dialogKey: key, values: remembered });
    },
    openCleanup: (repo) => view.openSideViewCleanup(repo),
    dateTitle: (sec) => getCommitDate(sec).title,
    showContextMenu,
    addCdvFileMenuItems: (items) => {
      cdvFileMenuItems = items;
    },
    offerHoldingWorktreeSwitch: (offer) => {
      holdingWorktreeSwitch = offer ?? undefined;
    }
  };
}

/** A branch whose graph menu is open, as a host's webview entry is told it
 *  (`GraphMenuContributions.branch`). */
export type GraphBranchMenuTarget = {
  /** Its canonical ref (`remotes/origin/x` for a remote branch). */
  ref: string;
  isRemote: boolean;
  /** Checked out here. */
  isHead: boolean;
  /** The other worktree that has it checked out, as the host read it (#508),
   *  or null; always null for a remote branch. */
  otherWorktreePath: string | null;
};

/**
 * What a host's webview entry adds to the graph's own context menus, handed
 * to `startGitGraphView` (ADR-0035). Each is asked as its menu opens and
 * answers the items to add, possibly none: a branch's go beside its checkout,
 * a commit's beside Create Branch…, a conflicted file's make its menu. Titles go into the menu unescaped, as the
 * graph's own do, so they are escaped by whoever writes them.
 */
export type GraphMenuContributions = {
  branch?(target: GraphBranchMenuTarget): ContextMenuElement[];
  /** `hash` is the commit's full hash. */
  commit?(hash: string): ContextMenuElement[];
  /** The conflict banner's file `filePath`, relative to the repository: its
   *  only items, the menu raised only when there are some (#411). */
  conflictFile?(filePath: string): ContextMenuElement[];
};

/** A switch to the worktree that has a branch checked out, offered in the
 *  dialog of a checkout, move or delete git refused for it (#512). */
export type HoldingWorktreeSwitch = {
  /** The dialog's button: plain text. */
  label: string;
  /** Switch to the worktree at `worktreePath`, as the host reported it. */
  switchTo(worktreePath: string): void;
};

/** A file of the Commit Details View whose context menu is open, as the
 *  graph's own items name it. */
export type CdvFileMenuTarget = GG.CommitFileRef & {
  /** Its path before the change; `filePath` but for a rename. */
  oldFilePath: string;
  type: GitFileChangeType;
};

/**
 * What the rest of a page may do in the graph started on it: the desktop
 * entry's side views (#399), which sit beside the graph in the same page and so
 * call it directly instead of having the host delegate to it (ADR-0033). The VS
 * Code entry ignores it — its side views are in another process.
 */
export type GraphInPage = {
  /** Run a catalogue action on canonical `ref` of `repo`, as the graph's own
   *  branch menu runs it, dialogs included. */
  runRefAction(action: GG.RefAction, ref: string, repo: string): void;
  /** Run a batch action on resolved, non-empty `targets` of `repo`. */
  runRefBatchAction(
    action: GG.DelegatedBatchAction,
    targets: string[],
    skipped: GG.BatchSkipped[],
    repo: string
  ): void;
  /** Delete the local `branches` of `repo`, which another dialog of the page
   *  already confirmed (#759): the batch delete of `runRefBatchAction`, force
   *  round included, without its question. `ended` hears each branch's result
   *  in place of the graph's summary dialog — or null, nothing deleted, while
   *  another batch is under way. */
  deleteConfirmedBranches(
    branches: string[],
    repo: string,
    ended: (results: BatchDeleteResult[] | null) => void
  ): void;
  /** `inputs`, those that remember their choice set as the dialog `key` last
   *  left them (dialogMemory.ts). */
  rememberedInputs(key: string, inputs: DialogInput[]): DialogInput[];
  /** Keep what `inputs` were confirmed with for the next dialog `key`. */
  rememberInputs(key: string, inputs: DialogInput[], values: string[]): void;
  /** Open the cleanup dialog on `repo`. */
  openCleanup(repo: string): void;
  /** The moment `sec` (unix seconds) in full, as the graph's tooltips say it. */
  dateTitle(sec: number): string;
  /** Raise the graph's context menu — one menu in the page, with its keyboard
   *  and its dismissal (ADR-0007) — on `source`. */
  showContextMenu(e: Event, items: ContextMenuElement[], source: HTMLElement): void;
  /** Add `items(file)` to the end of each CDV file's context menu, in place
   *  of any added before: the desktop entry's file history (#408). The VS Code
   *  entry adds none. */
  addCdvFileMenuItems(items: (file: CdvFileMenuTarget) => ContextMenuElement[]): void;
  /** Offer `offer` in the dialog of a checkout, move or delete git refused
   *  while another worktree has the branch (#512), in place of any offered
   *  before; null offers none. The desktop entry's, where its Tab can switch
   *  worktrees; the VS Code entry offers none, and its dialog is as it was. */
  offerHoldingWorktreeSwitch(offer: HoldingWorktreeSwitch | null): void;
};
