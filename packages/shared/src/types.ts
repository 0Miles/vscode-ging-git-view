import {
  ActionRequest,
  ActionResponse,
  BatchActionRequest,
  BatchActionResponse,
  BatchRefState,
  CommitIdentities,
  CommitOrdering,
  GitFileChangeOrigin,
  GitFileChangeType,
  GitResetMode,
  QueryRequest,
  QueryResponse,
  WorktreeInProgress
} from "@ging/shared/backend/types";

/** A configurable keyboard shortcut, normalised to a lowercase key char, or
 *  null when the shortcut is set to "UNASSIGNED". */
export type KeybindingConfig = {
  find: string | null;
  refresh: string | null;
  scrollToHead: string | null;
  scrollToStash: string | null;
};
/** Per-action visibility of context-menu items: each action maps to a
 *  boolean; false hides it. */
export type ContextMenuActionsVisibility = {
  commit: {
    addTag: boolean;
    createBranch: boolean;
    checkout: boolean;
    cherrypick: boolean;
    revert: boolean;
    merge: boolean;
    reset: boolean;
    rebase: boolean;
    drop: boolean;
    copyHash: boolean;
    copySubject: boolean;
  };
  branch: {
    checkout: boolean;
    rename: boolean;
    push: boolean;
    createArchive: boolean;
    delete: boolean;
    merge: boolean;
    rebase: boolean;
    checkRedundancy: boolean;
    copyName: boolean;
  };
  remoteBranch: {
    checkout: boolean;
    merge: boolean;
    pull: boolean;
    fetch: boolean;
    delete: boolean;
    checkRedundancy: boolean;
    copyName: boolean;
  };
  tag: {
    viewDetails: boolean;
    delete: boolean;
    push: boolean;
    createArchive: boolean;
    copyName: boolean;
  };
  stash: {
    apply: boolean;
    pop: boolean;
    drop: boolean;
    copyName: boolean;
  };
  uncommittedChanges: {
    openSourceControlView: boolean;
    reset: boolean;
    clean: boolean;
  };
  commitDetailsViewFile: {
    viewDiff: boolean;
    viewFileAtThisRevision: boolean;
    viewDiffWithWorkingFile: boolean;
    openFile: boolean;
    resetFileToThisRevision: boolean;
    copyFilePath: boolean;
  };
};

export type RefSpaceSubstitution = "None" | "Hyphen" | "Underscore";
export type FileViewType = "File Tree" | "File List";

export type GitRepoSet = { [repo: string]: GitRepoState };
export type GitRepoState = {
  columnWidths: number[] | null;
  /** Per-repo commit-ordering override; null/undefined uses the global setting. */
  commitOrdering?: CommitOrdering | null;
  /** Per-repo "Show Remote Branches" override; null/undefined uses the global setting. */
  showRemoteBranches?: boolean | null;
  /** Per-repo "Show Inactive Branches" override in the side-view; null/undefined
   *  uses the global default. */
  showInactiveBranches?: boolean | null;
  /** Per-repo "Show Merged Branches" override in the side-view; null/undefined
   *  uses the global default. Independent of `showInactiveBranches`. */
  showMergedBranches?: boolean | null;
  /** Custom display name for the repo in the Repo dropdown; empty/unset
   *  falls back to the derived folder name. */
  customName?: string | null;
  /** Remote names whose branches are hidden in the graph. */
  hiddenRemotes?: string[];
  /** Per-repo Commit Details View file layout (tree/list) chosen via the
   *  panel's toolbar; null/undefined uses the global setting. */
  fileViewType?: FileViewType | null;
  /** Inline Commit Details View height in px; unset = the default 250. */
  detailsPanelHeight?: number | null;
  /** Inline Commit Details View summary/files split, 0–1; unset = 0.45. */
  detailsDivider?: number | null;
} & {
  /** Per-repo overrides of the settings that decide which commits the graph
   *  loads, set from the Repository Settings drawer (#183); null/undefined uses
   *  the global setting. */
  [K in keyof RepoScopeSettings]?: boolean | null;
};

/** The settings that decide which commits a `loadCommits` request walks and
 *  that a repo can override — all resolved by the host from the repo's state,
 *  none of them riding on the request (the `showRemoteBranches` shape, not the
 *  `commitOrdering` one). Named by the `GitRepoState` field that overrides each. */
export type RepoScopeSettings = {
  /** `history.firstParentOnly` — `git log --first-parent`. */
  onlyFollowFirstParent: boolean;
  /** `history.includeReflogCommits` — `git log --reflog`. */
  includeReflogCommits: boolean;
  /** `show.stashes`. */
  showStashes: boolean;
  /** `show.tagOnlyCommits` — commits reachable only from tags. */
  showTagOnlyCommits: boolean;
  /** `show.remoteHeads` — `origin/HEAD` and its kind. */
  showRemoteHeads: boolean;
  /** `show.upstreamOfFilteredBranches` — with local branches in the branch
   *  filter, their upstreams too (ADR-0050). */
  showUpstreamOfFiltered: boolean;
};

/** The global values the Repository Settings drawer shows for a repo that has
 *  not overridden them. `showRemoteBranches` is not here: the view state has
 *  carried its global value since before the drawer existed. */
export type RepoSettingDefaults = RepoScopeSettings & {
  showInactiveBranches: boolean;
  showMergedBranches: boolean;
};

/** A Repository Setting that has a default in VSCode's settings, named by the
 *  `GitRepoState` field that overrides it: every control in the drawer but the
 *  name. */
export type RepoSettingField = keyof RepoSettingDefaults | "showRemoteBranches" | "commitOrdering";

export type GitGraphViewState = {
  autoCenterCommitDetailsView: boolean;
  commitDetailsViewLocation: "Inline" | "Docked to Bottom";
  referenceLabelAlignment:
    | "Normal"
    | "Branches (on the left) & Tags (on the right)"
    | "Branches (aligned to the graph) & Tags (on the right)";
  combineLocalAndRemoteBranchLabels: boolean;
  dialogDeleteBranchForceDelete: boolean;
  dialogCherryPickNoCommit: boolean;
  dialogAddTagType: "annotated" | "lightweight";
  dialogCreateBranchCheckOut: boolean;
  dialogMergeNoFastForward: boolean;
  dialogMergeSquash: boolean;
  dialogResetMode: GitResetMode;
  /** Remembered "Remember my choice" values for option-bearing dialogs,
   *  injected at load so they can be applied before any dialog opens. */
  dialogMemory: DialogMemoryStore;
  contextMenuActionsVisibility: ContextMenuActionsVisibility;
  customBranchGlobPatterns: { name: string; glob: string }[];
  customEmojiShortcodeMappings: { [code: string]: string };
  dateFormat: DateFormat;
  dateCustomFormat: string;
  defaultColumnVisibility: { date: boolean; author: boolean; commit: boolean };
  enhancedAccessibility: boolean;
  fetchAvatars: boolean;
  fileTreeCompactFolders: boolean;
  fileViewType: FileViewType;
  graphColours: string[];
  graphStyle: GraphStyle;
  initialLoadCommits: number;
  issueLinkingRegex: string;
  issueLinkingUrl: string;
  keybindings: KeybindingConfig;
  lastActiveRepo: string | null;
  loadMoreAutomatically: boolean;
  loadMoreCount: number;
  markdown: boolean;
  muteCommitsNotAncestorsOfHead: boolean;
  muteMergeCommits: boolean;
  onLoadScrollToHead: boolean;
  referenceInputSpaceSubstitution: RefSpaceSubstitution;
  repos: GitRepoSet;
  /** Whether the Source Control view allows several repos to be selected — the
   *  state that gates the repo dropdown. See `ResponseSetScmMultiRepoSelection`. */
  scmMultiRepoSelection: boolean;
  /** Whether extension-run git commands sign the commits they create — the
   *  `-S` the rebase dialog's command preview has to account for. */
  signCommits: boolean;
  showCurrentBranchByDefault: boolean;
  uncommittedChangesAtHead: boolean;
  showSpecificBranches: string[];
  showRemoteBranches: boolean;
  repoSettingDefaults: RepoSettingDefaults;
  showTags: boolean;
};

export type Avatar = {
  image: string;
  timestamp: number;
  identicon: boolean;
};
export type AvatarCache = { [email: string]: Avatar };

export type DateFormat =
  | "Date & Time"
  | "Date Only"
  | "Relative"
  | "ISO Date & Time"
  | "ISO Date Only";
export type GraphStyle = "rounded" | "angular";

/* Infrastructure Request / Response Messages */

export type RequestFetchAvatar = {
  command: "fetchAvatar";
  repo: string;
  email: string;
  commits: string[];
};
export type ResponseFetchAvatar = {
  command: "fetchAvatar";
  email: string;
  image: string;
};

export type RequestSelectRepo = {
  command: "selectRepo";
  repo: string;
};

export type RequestLoadRepos = {
  command: "loadRepos";
  check: boolean;
};
export type ResponseLoadRepos = {
  command: "loadRepos";
  repos: GitRepoSet;
  lastActiveRepo: string | null;
};

export type RequestSaveRepoState = {
  command: "saveRepoState";
  repo: string;
  state: GitRepoState;
};

/** Override who commits in `repo`, for that repository alone. An empty value
 *  goes back to the global one. Answered with a `repoIdentity` read afresh. */
export type RequestSetRepoIdentity = {
  command: "setRepoIdentity";
  repo: string;
  identity: CommitIdentities;
};

/** Persisted "Remember my choice" values for option-bearing confirmation
 *  dialogs. Keyed by a stable dialog key, then by each remembered input's name.
 *  Values use the same encoding the dialog form produces: "checked"/"unchecked"
 *  for checkboxes, the option value for selects. */
export type DialogMemoryStore = { [dialogKey: string]: { [inputName: string]: string } };

export type RequestSaveDialogMemory = {
  command: "saveDialogMemory";
  dialogKey: string;
  /** The values to remember, or null to forget this dialog's choices. */
  values: { [inputName: string]: string } | null;
};

export type RequestCopyToClipboard = {
  command: "copyToClipboard";
  type: string;
  data: string;
};
export type ResponseCopyToClipboard = {
  command: "copyToClipboard";
  type: string;
  success: boolean;
};

/** A CDV file to read: `filePath` as of `commitHash`. */
export type CommitFileRef = {
  repo: string;
  commitHash: string;
  filePath: string;
  /** The file change's `origin`, handed back as the CDV got it. */
  origin?: GitFileChangeOrigin;
};

export type RequestViewDiff = {
  command: "viewDiff";
  repo: string;
  commitHash: string;
  oldFilePath: string;
  newFilePath: string;
  type: GitFileChangeType;
  /** When comparing two commits, the base commit to diff against instead
   *  of `commitHash`'s first parent. */
  fromHash?: string;
  /** The file change's `origin`, handed back as the CDV got it. */
  origin?: GitFileChangeOrigin;
};
export type ResponseViewDiff = {
  command: "viewDiff";
  success: boolean;
};

export type RequestOpenFile = {
  command: "openFile";
  repo: string;
  filePath: string;
  /** The commit the file was viewed from, used to follow renames. */
  commitHash?: string;
};
export type ResponseOpenFile = {
  command: "openFile";
  success: boolean;
};

export type RequestOpenTerminal = {
  command: "openTerminal";
  repo: string;
};

export type RequestOpenMergeEditor = {
  command: "openMergeEditor";
  repo: string;
  filePath: string;
};

export type RequestFetch = {
  command: "fetch";
  repo: string;
};
export type ResponseFetch = {
  command: "fetch";
  status: string | null;
};

export type RequestOpenExternalUrl = {
  command: "openExternalUrl";
  url: string;
};

/** Open the provider's pre-filled pull-request page for a branch. */
export type RequestCreatePullRequest = {
  command: "createPullRequest";
  repo: string;
  branchName: string;
  remote: string;
};

export type RequestOpenScmView = {
  command: "openScmView";
};

/** Clear the branch filter on `repo`, the repo the graph shows — from its
 *  filter chip, or for a locate the filter hides. The host answers it with the
 *  Branches side-view's own "show all" command, which clears nothing once the
 *  side-view has moved to another repo: that repo's filter is not the one the
 *  graph meant (#325). */
export type RequestClearBranchFilter = {
  command: "clearBranchFilter";
  repo: string;
};

/** Show All has run for a `clearBranchFilter`. Any filter it changed reached
 *  the graph as a `setBranchFilter` posted while it ran, so ahead of this:
 *  arriving with no such filter means Show All moved nothing. A locate
 *  waiting on Show All (#310) reads it that way and gives up rather than
 *  waiting for a navigation that is not coming. */
export type ResponseBranchFilterCleared = { command: "branchFilterCleared" };

export type RequestViewFileAtRevision = { command: "viewFileAtRevision" } & CommitFileRef;
export type ResponseViewFileAtRevision = {
  command: "viewFileAtRevision";
  success: boolean;
};

export type RequestViewDiffWithWorking = { command: "viewDiffWithWorking" } & CommitFileRef;
export type ResponseViewDiffWithWorking = {
  command: "viewDiffWithWorking";
  success: boolean;
};

export type RequestCreateArchive = {
  command: "createArchive";
  repo: string;
  ref: string;
};
export type ResponseCreateArchive = {
  command: "createArchive";
  success: boolean;
};

export type RequestExportPatch = {
  command: "exportPatch";
  repo: string;
  commitHash: string;
};
export type ResponseExportPatch = {
  command: "exportPatch";
  success: boolean;
};

export type ResponseRefresh = {
  command: "refresh";
};

export type ResponseSetRepo = {
  command: "setRepo";
  repo: string;
};

/** Push VSCode's `scm.repositories.selectionMode` into the graph: the repo
 *  dropdown is offered only while the Source Control view is in multi-select
 *  mode. In single-select mode that view is itself the repo switcher, so the
 *  graph's title stays a plain label. */
export type ResponseSetScmMultiRepoSelection = {
  command: "setScmMultiRepoSelection";
  enabled: boolean;
};

/** Push the Repository Setting defaults again after one changed in VSCode's
 *  settings (#211). The graph reloads if a moved default is one the repo it
 *  shows loads under — one it has not overridden — and the Repository Settings
 *  drawer redraws from them either way. */
export type ResponseSetRepoSettingDefaults = {
  command: "setRepoSettingDefaults";
  defaults: RepoSettingDefaults;
  /** `show.remoteBranches`, which the view state carries apart from the rest. */
  showRemoteBranches: boolean;
  /** The settings that moved. Named rather than left to a comparison: the
   *  graph holds no copy of the commit order's default to compare against. */
  changed: RepoSettingField[];
};

/** Push a new branch filter into the graph (driven by the Branches side-view).
 *  An empty array means "show all branches". */
export type ResponseSetBranchFilter = {
  command: "setBranchFilter";
  branches: string[];
};

/** Push the "Show Remote Branches" state into the graph (driven by the Branches
 *  side-view's toggle, which is now the sole control). */
export type ResponseSetShowRemoteBranches = {
  command: "setShowRemoteBranches";
  value: boolean;
};

// The side-view branch action vocabulary is declared once, in the shared
// action catalogue (ADR-0010); the wire unions here are derived from it.
export type {
  BatchAction,
  DelegatedBatchAction,
  RefAction
} from "./backend/utils/refActionCatalogue";
import type { DelegatedBatchAction, RefAction } from "./backend/utils/refActionCatalogue";

export type ResponseRunRefAction = {
  command: "runRefAction";
  repo: string;
  /** Canonical ref ("main", "remotes/origin/feature") — the `remotes/` prefix
   *  is the remote-ness, there is no separate flag. `displayRef` is applied
   *  only when rendering. */
  ref: string;
  action: RefAction;
  /** Monotonic per-session sequence number. The webview ignores a message whose
   *  seq it has already executed, so the host may deliver the same action over
   *  two paths (direct post + post-reload flush) without it running twice. */
  seq: number;
};

/** A selected branch the batch action could not apply to. Only reasons the
 *  side-view can determine from what it was drawn from — the branch facts,
 *  another worktree's checkout included; anything else that needs git to
 *  answer is left to fail and appear in the result summary. */
export type BatchSkipped = { ref: string; reason: "checkedOut" | "checkedOutElsewhere" | "remote" };

/**
 * A batch branch action the Branches side-view delegates to the graph webview.
 * Refs are canonical, like {@link ResponseRunRefAction}'s — the format the
 * batch backend requests take, so the webview passes them straight through and
 * only applies `displayRef` when rendering.
 */
export type ResponseRunRefBatchAction = {
  command: "runRefBatchAction";
  repo: string;
  action: DelegatedBatchAction;
  /** The branches the action will run against, already normalised by the host. */
  targets: string[];
  /** Selected branches excluded from `targets`, listed in the confirmation so
   *  the gap between what was selected and what will happen is never silent. */
  skipped: BatchSkipped[];
  /** Monotonic per-session sequence number, shared with `runRefAction` so the
   *  webview's duplicate-delivery guard covers both. */
  seq: number;
};

/** Which of the three facts put a branch on the cleanup list. Carried per row
 *  because their strengths differ wildly — merged has git's `branch -d`
 *  guarantee, redundant has none, and inactive says nothing at all about
 *  whether deleting would lose work (GLOSSARY.md, "Cleanup candidate"). */
export type CleanupCandidateFacts = {
  merged: boolean;
  redundant: boolean;
  inactive: boolean;
};

/** One row of the cleanup dialog. */
export type CleanupCandidate = {
  /** Canonical ref ("main", "remotes/origin/feature"); `displayRef` is applied
   *  only when rendering. */
  ref: string;
  isRemote: boolean;
  facts: CleanupCandidateFacts;
  /** Last commit time (unix seconds) when known, for the row's age label. */
  lastActivitySec?: number;
};

/** Everything the cleanup dialog renders. Produced by the host — the candidate
 *  rules live beside the classification facts (ADR-0013/ADR-0017) — and re-sent
 *  whole whenever a deep check or a fetch changes the answer, so the webview
 *  never has to merge two versions of the list. */
export type BranchCleanupPayload = {
  candidates: CleanupCandidate[];
  /** The basis merged and redundant were measured against. Null disables both,
   *  which the dialog states rather than silently showing a short list. */
  defaultBranch: string | null;
  /** When the basis last moved locally (unix seconds), 0 when unreadable.
   *  Nothing here fetches, so this is what tells the user how stale the answer
   *  may be (ADR-0015). */
  defaultBranchDate: number;
  /** True when this repo currently hides remote branches, so no remote
   *  candidate could be listed. Said out loud rather than left as a silent gap. */
  remotesHidden: boolean;
  /** How many branches a deep check would ask git about; 0 offers no scan. */
  scannable: number;
};

/** Whether a worktree has changes a removal would lose: `git status
 *  --porcelain` listed something besides links to folders (`dirty`) or not
 *  (`clean`), or that could not be told (`unknown`) — which is never taken for
 *  clean. */
export type WorktreeChanges = "clean" | "dirty" | "unknown";

/** One row of the worktree cleanup dialog: a linked worktree proposed for
 *  removal (GLOSSARY.md, "Worktree cleanup candidate"), and which facts put it
 *  there. */
export type WorktreeCleanupCandidate = {
  /** The worktree's folder, as `git worktree list` spells it. */
  path: string;
  /** The local branch checked out there; null when its HEAD is detached. */
  branch: string | null;
  /** The commit checked out there, in full. */
  head: string;
  /** Measured on the branch, or on the HEAD when detached — the same three
   *  facts, and the same strengths, as a branch's. */
  facts: CleanupCandidateFacts;
  /** Git lists it as prunable: its folder is not there, and only git's record
   *  of it is left. Listed for that alone, whatever its facts. */
  prunable: boolean;
  /** Its branch is never deleted with it: the default one (or its local twin),
   *  or one the user always wants to see. It has no facts then. */
  branchExempt: boolean;
  /** Does not decide whether the worktree is listed, only whether it opens
   *  pre-checked. */
  changes: WorktreeChanges;
  /** The operation a removal would abandon, null with none: as `changes`, it
   *  decides only whether the row opens pre-checked. */
  inProgress: WorktreeInProgress | null;
  /** Whether it has submodules initialised, which a removal deletes with what
   *  is only in them (#783): as `changes`, it decides only whether the row
   *  opens pre-checked. */
  submodules: boolean;
  /** Last commit time (unix seconds) when known, for the row's age label. */
  lastActivitySec?: number;
};

/** Everything the worktree cleanup dialog renders. Produced by the host,
 *  like {@link BranchCleanupPayload}, and re-sent whole after a deep check. */
export type WorktreeCleanupPayload = {
  /** In the order the Worktrees side view lists them. */
  candidates: WorktreeCleanupCandidate[];
  /** The other worktrees that can be removed, which nothing suggests removing:
   *  no fact holds, or their branch is exempt. In the same order; a deep
   *  check may move some to `candidates`. */
  others: WorktreeCleanupCandidate[];
  /** The basis merged and redundant were measured against. Null disables
   *  both, and the deep check with them. */
  defaultBranch: string | null;
  /** When the basis last moved locally (unix seconds), 0 when unreadable. */
  defaultBranchDate: number;
  /** How many branches or detached HEADs a deep check would ask git about. */
  scannable: number;
};

/** Open the cleanup dialog on `payload`. Delivered through the same
 *  wait-for-load path and `seq` counter as the delegated ref actions, so a
 *  panel still loading cannot drop it (ADR-0017). */
export type ResponseShowBranchCleanup = {
  command: "showBranchCleanup";
  repo: string;
  payload: BranchCleanupPayload;
  seq: number;
};

/** Select the commit `hash` and bring it into view, loading as far as the
 *  graph has to for it to appear — the blame hover's "locate in the graph"
 *  (#310). Delivered through the same wait-for-load path and `seq` counter as
 *  the delegated ref actions: it is sent right after the graph is opened or
 *  switched to `repo`, and a panel still loading would otherwise drop it. */
export type ResponseLocateCommit = {
  command: "locateCommit";
  repo: string;
  /** The full commit hash. */
  hash: string;
  seq: number;
};

/** A message the host delegates to the graph webview: sent right after the
 *  graph is opened or switched to `repo`, over two paths, and held by the
 *  webview until it shows that repo with nothing loading. One `seq` counter
 *  runs across all of them. */
export type DelegatedMessage =
  | ResponseRunRefAction
  | ResponseRunRefBatchAction
  | ResponseShowBranchCleanup
  | ResponseLocateCommit;

/** A delegated message has been taken off the webview's queue to run. The
 *  host stops holding it for the post-reload flush, which would otherwise hand
 *  a reloaded panel — one that remembers no seq — a dialog the user already
 *  answered, or a locate already done (#325). */
export type RequestDelegatedRan = {
  command: "delegatedRan";
  seq: number;
};

/** Tell the user, quietly, that a commit asked to be located is not in the
 *  graph at all — its settings leave it out (first parent only, a hidden
 *  remote, …). Shown by the host because only it has a non-modal message. */
export type RequestLocateCommitNotInGraph = {
  command: "locateCommitNotInGraph";
  hash: string;
  /** Why, when the graph knows: `filterNotCleared` is a commit the branch
   *  filter hides and Show All did not clear. Absent: the graph's history does
   *  not show it, for whatever reason. */
  reason?: "filterNotCleared";
};

/** Ask the host to judge every scannable branch's redundancy. Which branches
 *  those are is the host's call — it holds the facts that decide it. */
export type RequestBranchCleanupScan = {
  command: "branchCleanupScan";
  repo: string;
  token: number;
};

/** Stop the scan in flight. The verdicts already reached are still returned. */
export type RequestBranchCleanupScanCancel = { command: "branchCleanupScanCancel" };

/** One ref of a `deleteBranches` batch under way was started, or is over. Only
 *  what the progress dialog draws: the batch's own response, at its end, is
 *  what says why a ref failed. */
export type ResponseDeleteBranchesProgress = {
  command: "deleteBranchesProgress";
  ref: string;
  state: BatchRefState;
};

export type ResponseBranchCleanupScanProgress = {
  command: "branchCleanupScanProgress";
  token: number;
  done: number;
  total: number;
};

export type ResponseBranchCleanupScan = {
  command: "branchCleanupScan";
  token: number;
  /** The list with the verdicts in it; null when the check failed. */
  payload: BranchCleanupPayload | null;
  cancelled: boolean;
};

/**
 * Compute the candidates for `repo` and send them back — the webview-initiated
 * way into the dialog, used by the graph's own context menu and by the dialog's
 * "fetch and recompute" button.
 *
 * With `fetch`, the host fetches first. That is the one network round trip the
 * dialog makes, and only when asked: a fetch may need credentials, which is no
 * way to answer "what could I clean up?" (ADR-0015).
 */
export type RequestBranchCleanupOpen = {
  command: "branchCleanupOpen";
  repo: string;
  fetch: boolean;
  token: number;
};

export type ResponseBranchCleanupOpen = {
  command: "branchCleanupOpen";
  token: number;
  payload: BranchCleanupPayload;
  /** True when a requested fetch failed; the payload is then the pre-fetch
   *  answer, which the dialog says so about rather than passing off as fresh. */
  fetchFailed: boolean;
};

/**
 * A failure the webview could not handle, on its way to the GING Output
 * Channel. The webview has no channel of its own and its console sits behind
 * "Developer: Open Webview Developer Tools" — a place no bug report ever comes
 * from — so this message is the whole trail such a failure leaves (ADR-0016).
 */
export type WebviewErrorReport = {
  /** Which boundary caught it. `message` is the one that names an operation
   *  the user can be told did not complete; the other two are the catch-alls
   *  for what runs outside that call stack (timers, promise chains, DOM event
   *  handlers). */
  origin: "message" | "uncaught" | "unhandledRejection";
  /** The response message being applied when it threw. Null for the two
   *  catch-alls: by the time they fire there is no operation left to name. */
  command: ResponseMessage["command"] | null;
  message: string;
  /** The stack as the webview saw it; null when what was thrown carried none
   *  (anything thrown that is not an Error). */
  stack: string | null;
};

export type RequestReportError = {
  command: "reportError";
  report: WebviewErrorReport;
};

export type RequestMessage =
  | ActionRequest
  | BatchActionRequest
  | QueryRequest
  | RequestFetchAvatar
  | RequestSelectRepo
  | RequestLoadRepos
  | RequestSaveRepoState
  | RequestSetRepoIdentity
  | RequestCopyToClipboard
  | RequestViewDiff
  | RequestOpenFile
  | RequestViewFileAtRevision
  | RequestViewDiffWithWorking
  | RequestOpenTerminal
  | RequestOpenMergeEditor
  | RequestOpenExternalUrl
  | RequestOpenScmView
  | RequestClearBranchFilter
  | RequestFetch
  | RequestCreateArchive
  | RequestExportPatch
  | RequestSaveDialogMemory
  | RequestCreatePullRequest
  | RequestBranchCleanupScan
  | RequestBranchCleanupScanCancel
  | RequestBranchCleanupOpen
  | RequestLocateCommitNotInGraph
  | RequestDelegatedRan
  | RequestReportError;

export type ResponseMessage =
  | ActionResponse
  | BatchActionResponse
  | QueryResponse
  | ResponseFetchAvatar
  | ResponseLoadRepos
  | ResponseCopyToClipboard
  | ResponseViewDiff
  | ResponseOpenFile
  | ResponseViewFileAtRevision
  | ResponseViewDiffWithWorking
  | ResponseFetch
  | ResponseCreateArchive
  | ResponseExportPatch
  | ResponseRefresh
  | ResponseSetRepo
  | ResponseSetScmMultiRepoSelection
  | ResponseSetRepoSettingDefaults
  | ResponseSetBranchFilter
  | ResponseBranchFilterCleared
  | ResponseSetShowRemoteBranches
  | ResponseRunRefAction
  | ResponseRunRefBatchAction
  | ResponseShowBranchCleanup
  | ResponseLocateCommit
  | ResponseDeleteBranchesProgress
  | ResponseBranchCleanupScanProgress
  | ResponseBranchCleanupScan
  | ResponseBranchCleanupOpen;
