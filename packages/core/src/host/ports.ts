/**
 * The host ports: what the message dispatch (and the core services built
 * beside it) asks of whatever editor or app is hosting GING.
 *
 * Each port is one host capability, and carries only the methods core calls:
 * the dispatch, the services built beside it, and `buildGraphViewState`,
 * which assembles the graph page's view state. They are plain structural
 * interfaces, in the shape of
 * `AvatarConfig`/`AvatarStore`, so a host can often hand over an object it
 * already has.
 *
 * Types are host-neutral: paths are strings, not URIs, and a cancelled prompt
 * answers `undefined`.
 */

import type { SquashMessageFormat } from "@ging/core/backend/actions/merge";
import type { PullRequestProvider } from "@ging/core/backend/utils/pullRequest";
import type { CommitDiffRequest, DiffSide } from "@ging/core/extension/commitDiff";
import type { CommitOrdering, DateType, GitResetMode } from "@ging/shared/backend/types";
import type {
  ContextMenuActionsVisibility,
  DateFormat,
  FileViewType,
  GitGraphViewState,
  GitRepoSet,
  GitRepoState,
  GraphStyle,
  KeybindingConfig,
  RefSpaceSubstitution,
  RepoSettingDefaults
} from "@ging/shared/types";

/** The settings core reads, in two groups that are read at different times.
 *
 *  The first group is read by the dispatch and the core services beside it,
 *  each setting at the moment it is needed — a setting changed between two
 *  requests reaches the second.
 *
 *  The second group (marked below) is read only by `buildGraphViewState`, once,
 *  when the host builds the graph's page. A change to one of those reaches the
 *  graph the next time the host builds the page, not before.
 *  `showRemoteBranches`, `repoSettingDefaults` and `signCommits` sit in the
 *  first group but are read by both. */
export interface HostConfig {
  signTags(): boolean;
  signCommits(): boolean;
  squashMergeMessageFormat(): SquashMessageFormat;
  commitOrder(): CommitOrdering;
  dateType(): DateType;
  showUncommittedChanges(): boolean;
  showSignatureStatus(): boolean;
  useMailmap(): boolean;
  /** Branch-name patterns exempt from being a cleanup candidate. */
  inactiveBranchAlwaysShow(): string[];
  fetchAndPrune(): boolean;
  fetchAndPruneTags(): boolean;
  /** Whether the current repository is fetched on a timer. Unlike the rest,
   *  read only when the timer is armed: the host calls
   *  `FetchService.restartAutoFetch` when either auto-fetch setting changes. */
  autoFetchEnabled(): boolean;
  /** How often, in minutes; clamped to 1–60 by the timer. */
  autoFetchIntervalMinutes(): number;
  pullRequestProviders(): PullRequestProvider[];
  /** "Show remote branches" for a repo that has not overridden it. */
  showRemoteBranches(): boolean;
  /** What a repo that has not overridden its Repository Settings gets: the
   *  load scope, and the two hide toggles. */
  repoSettingDefaults(): RepoSettingDefaults;

  // The second group: read only by `buildGraphViewState`, once per page build
  // (see the interface note). Each is the field of the view state of the same
  // name, which the webview reads instead of asking.

  autoCenterCommitDetailsView(): boolean;
  commitDetailsViewLocation(): GitGraphViewState["commitDetailsViewLocation"];
  referenceLabelAlignment(): GitGraphViewState["referenceLabelAlignment"];
  combineLocalAndRemoteBranchLabels(): boolean;
  /** The dialogs' default options, before "Remember my choice" applies. */
  dialogDeleteBranchForceDelete(): boolean;
  dialogCherryPickNoCommit(): boolean;
  dialogAddTagType(): GitGraphViewState["dialogAddTagType"];
  dialogCreateBranchCheckOut(): boolean;
  dialogMergeNoFastForward(): boolean;
  dialogMergeSquash(): boolean;
  dialogResetMode(): GitResetMode;
  /** Every action present, the user's choices merged over the defaults. */
  contextMenuActionsVisibility(): ContextMenuActionsVisibility;
  /** Only well-formed patterns, each with a non-empty glob. */
  customBranchGlobPatterns(): GitGraphViewState["customBranchGlobPatterns"];
  /** Shortcode (without colons) to emoji. */
  customEmojiShortcodeMappings(): GitGraphViewState["customEmojiShortcodeMappings"];
  dateFormat(): DateFormat;
  dateCustomFormat(): string;
  defaultColumnVisibility(): GitGraphViewState["defaultColumnVisibility"];
  enhancedAccessibility(): boolean;
  /** Whether the user wants commit authors' avatars fetched. The setting
   *  alone: the view state turns it off when the host has nowhere to store
   *  avatars (`ExtensionState.isAvatarStorageAvailable`). */
  fetchAvatars(): boolean;
  fileTreeCompactFolders(): boolean;
  fileViewType(): FileViewType;
  /** Only valid colours, in order. */
  graphColours(): string[];
  graphStyle(): GraphStyle;
  /** How many commits the graph's first load of a repo asks for. */
  initialLoadCommits(): number;
  /** A pattern for issue references in commit messages, `""` for none, and
   *  the URL each links to, with `$1`… standing for the pattern's groups. */
  issueLinkingRegex(): string;
  issueLinkingUrl(): string;
  /** Normalised; `null` is a shortcut turned off. */
  keybindings(): KeybindingConfig;
  loadMoreAutomatically(): boolean;
  /** How many more commits each "load more" asks for. */
  loadMoreCount(): number;
  markdown(): boolean;
  muteCommitsNotAncestorsOfHead(): boolean;
  muteMergeCommits(): boolean;
  onLoadScrollToHead(): boolean;
  referenceInputSpaceSubstitution(): RefSpaceSubstitution;
  /** Whether the host's source-control view lets several repos be selected
   *  at once, which is what offers the graph's repo dropdown. */
  scmMultiRepoSelection(): boolean;
  showCurrentBranchByDefault(): boolean;
  uncommittedChangesAtHead(): boolean;
  /** The branches selected when a repo is first opened. Entries in the
   *  setting that are not strings are dropped. */
  showSpecificBranches(): string[];
  showTags(): boolean;

  /** Where `key`'s value comes from now, and where it could be written. */
  inspect(key: string): SettingInspection;

  /** Write `key`, spelled as in VS Code's settings.json (`ging-git-view.…`),
   *  to the settings of `scope`: the user's global ones when it is left out.
   *  A host with one tier of settings writes that tier whatever `scope` says
   *  (`inspect` never offers it another); none keeps a GING setting per
   *  folder that GING would write. Rejects, writing nothing, for a key
   *  the host has no such setting for, a value its schema does not allow, or
   *  a write that failed. Writing is all it does: what reacts to a setting
   *  changing (the auto-fetch timer, an open graph's Repository Setting
   *  defaults) is told by the host, as for a change made anywhere else. */
  update(key: string, value: unknown, scope?: SettingScope): PromiseLike<void>;
}

/** A tier of settings `HostConfig.update` writes: the user's own, which apply
 *  everywhere, or the open workspace's, which override them there. */
export type SettingScope = "global" | "workspace";

/** What `HostConfig.inspect` says of a setting. */
export type SettingInspection = {
  /** The scope whose value is in force — the workspace's over the user's —
   *  or `null` when neither sets it and the default applies. A list set in
   *  both is the workspace's alone: scopes replace a value whole, never
   *  merge it, so a change has to go back to this scope to be seen. A
   *  folder's own value, where a host has one (VS Code's
   *  `workspaceFolderValue`), is not considered: no GING setting is written
   *  per folder, as before the flow moved into core. */
  source: SettingScope | null;
  /** The scopes `update` can write it to here, the user's first: the
   *  workspace's only while there is a workspace to hold one. */
  scopes: readonly SettingScope[];
};

/** One tier of persisted key-value state. Writes are not awaited by anyone: a
 *  read after a write sees the write. */
export interface StateStore {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** Where GING keeps what outlives a session, in its two tiers: what belongs to
 *  this workspace (its repos, its current repository) and what follows the
 *  user everywhere (dialog memory, avatars), plus the folder the global tier
 *  keeps its files in. Consumed by `ExtensionState`, which is what the
 *  dispatch talks to. */
export interface HostStorage {
  workspace: StateStore;
  global: StateStore;
  globalStoragePath: string;
}

/** One button of a `Prompts.choose`. */
export type ChooseAction<T> = {
  label: string;
  /** What clicking it answers. */
  value: T;
};

/** One row of a `Prompts.pick` or `pickMany`. */
export type PickItem<T> = {
  label: string;
  /** Shown beside the label, dimmer. */
  description?: string;
  /** A second line under the label, dimmer still: what choosing the row
   *  would make concrete, such as the URL it opens. Not filtered on. */
  detail?: string;
  /** A rule above the row, setting it and the rows after it apart from the
   *  ones before; a string is the name of the group they make, written on
   *  the rule, as VS Code's QuickPick names a separator. */
  separatorAbove?: boolean | string;
  /** Checked when a `pickMany` opens; ignored by `pick`. */
  picked?: boolean;
  /** Marked the way the host marks a warning — a commit git's garbage
   *  collection may remove, say. The host draws the mark; the label carries
   *  no icon syntax of its own. */
  warning?: boolean;
  /** What choosing this row answers. */
  value: T;
};

export type PickOptions = {
  placeholder?: string;
  /** Filter on the descriptions as well as the labels. */
  matchOnDescription?: boolean;
};

/** Asking the user something, or telling them. Every answer is `undefined`
 *  when they dismissed the prompt. */
export interface Prompts {
  /** A notification, a dialog when `modal`; resolves to the `value` of the
   *  action clicked. A caller offering no `actions` need not await it. */
  showInformation<T = never>(
    message: string,
    options?: { modal?: boolean; actions?: readonly ChooseAction<T>[] }
  ): PromiseLike<T | undefined>;
  /** A notification that needs no answer, worded as a warning. */
  showWarning(message: string): void;
  /** An error notification offering `actions`; resolves to the one chosen. */
  showError(message: string, ...actions: string[]): PromiseLike<string | undefined>;
  /** A modal question answered by one of `actions`, with `detail` as a second,
   *  quieter line. The host adds its own Cancel, so `actions` lists only the
   *  other answers; resolves to the `value` of the one clicked. Only buttons:
   *  no checkbox, since not every host's modal has one. For a plain
   *  yes-or-no, see core's `confirm`. */
  choose<T>(
    message: string,
    options: { detail?: string; actions: readonly ChooseAction<T>[] }
  ): PromiseLike<T | undefined>;
  /** One of `items`, filtered as the user types; resolves to its `value`.
   *  Unlike `input`, a focus change may dismiss it. */
  pick<T>(items: readonly PickItem<T>[], options?: PickOptions): PromiseLike<T | undefined>;
  /** Any number of `items`, checked or unchecked, starting from their
   *  `picked`; resolves to the `value`s of the rows checked — none is an
   *  answer too. Dismissed as `pick` is. */
  pickMany<T>(items: readonly PickItem<T>[], options?: PickOptions): PromiseLike<T[] | undefined>;
  /** Where to write a file; resolves to the chosen path. */
  pickSaveLocation(options: {
    saveLabel: string;
    /** File-type filters by display name, each a list of extensions. */
    filters: Record<string, string[]>;
    defaultPath: string;
  }): PromiseLike<string | undefined>;
  /** A line of text. The prompt stays up until it is answered or dismissed,
   *  not lost to a focus change: git may be blocked on it waiting for a
   *  credential, and a remote's URL or a stash's new name may be copied from
   *  elsewhere. */
  input(options: {
    prompt: string;
    placeholder?: string;
    /** Mask what is typed. */
    password?: boolean;
    /** Text the answer starts from, e.g. the name being changed. */
    value?: string;
    /** Why `text` is not an answer, shown with the prompt, or `undefined`
     *  when it is one. The prompt never answers with text this refuses: it
     *  stays up, saying why, until the text is one or it is dismissed. A
     *  host may check only once the text is answered and then ask again; a
     *  prompt asked meanwhile may then come first (the desktop host's asks
     *  again as a new prompt, behind any already waiting). */
    validate?: (text: string) => string | undefined;
  }): PromiseLike<string | undefined>;
}

/** Opening things in the host: editors, diffs, a terminal, a browser. */
export interface Opener {
  /** Open a working-tree file. Rejects when it could not be opened. */
  openFile(path: string): PromiseLike<unknown>;
  /** Open a file's contents as of a commit, read-only. Rejects when it could
   *  not be opened. */
  openFileAtRevision(file: DiffSide): PromiseLike<unknown>;
  /** A diff of a file at a commit (left) against a working-tree file (right).
   *  Rejects when it could not be opened. */
  diffWithWorking(left: DiffSide, workingPath: string, title: string): PromiseLike<unknown>;
  /** A commit's change to a file in a diff editor (see `commitDiffView`);
   *  resolves to whether it opened. */
  openCommitDiff(request: CommitDiffRequest): PromiseLike<boolean>;
  /** Hand the conflicted `filePath`, relative to `repo`, to the host's
   *  default way of merging it: its own 3-way merge editor — VS Code's (a
   *  plain editor where that is missing); the desktop host's built-in one
   *  (#411) — unless, in the desktop host, the user configured a merge tool
   *  for git, which the file goes to instead (`git mergetool`, #410). Answers
   *  nothing: what came of it — resolved, still in conflict, a file the merge
   *  editor does not take and why — the host says itself, and the file
   *  watcher or the host's own refresh shows the result. */
  openMergeEditor(repo: string, filePath: string): void;
  /** A terminal in `cwd`, titled `name`, brought into view. */
  openTerminal(cwd: string, name: string): void;
  openExternalUrl(url: string): void;
}

export interface Clipboard {
  /** Rejects when the clipboard could not be written. */
  writeText(text: string): PromiseLike<void>;
}

/** The current repository's file watcher, which turns changes made outside
 *  GING into a graph refresh. */
export interface Watcher {
  /** Watch `repo` instead of whatever was watched before. A host that
   *  looks at the folder before it watches it (the desktop host, #621) hands
   *  back what settles once it watches it, or has given up. */
  start(repo: string): void | PromiseLike<void>;
  /** Whether it watches `repo` now: started on it, and not stopped since —
   *  by an error, or by the folder it watched going away (#523). Asked on
   *  every reload of the graph, so it never looks at the disk on the host's
   *  own thread: a network share that does not answer would freeze it
   *  (ADR-0027's #394 addendum). */
  isWatching(repo: string): PromiseLike<boolean>;
  /** Ignore changes until `unmute` — GING's own git commands are about to make
   *  some, and their effect is reported by other means (ADR-0013). */
  mute(): void;
  unmute(): void;
}

/** A positional argument to a localized string. */
export type L10nArg = string | number | boolean;

/** Localized strings, by the keys of the l10n bundles. The same shape as the
 *  webview's `Translate`, with the bundles' positional arguments. */
export interface L10n {
  t(key: string, ...args: L10nArg[]): string;
}

/** The set of known repositories (`GLOSSARY.md`), with each one's state. */
export interface RepoSource {
  getRepos(): GitRepoSet;
  /** Which repo the graph boots on; see `pickBootRepo`. */
  getBootRepo(): string | null;
  /** Drop the repos that are gone, broadcasting the set when any were;
   *  resolves to whether any were. */
  checkReposExist(): PromiseLike<boolean>;
  /** Remove `repo` and broadcast the set without it to everything showing it. */
  dropRepo(repo: string): void;
  setRepoState(repo: string, state: GitRepoState): void;
  /** Merge `patch` into `repo`'s state as it is now, write it, and broadcast
   *  the set to everything showing it; nothing when `repo` is not known. A
   *  graph that never hears of the change writes its stale copy back the next
   *  time it persists anything, so the two steps are one method. */
  updateRepoState(repo: string, patch: Partial<GitRepoState>): void;
}

/** Run `work`, a change to `repo` made outside the webview bridge, the way the
 *  host runs a repo mutation: its file watcher muted across it, and whatever
 *  shows the repo refreshed once it has settled — whether or not `work` threw,
 *  since a fetch of several remotes can fail half-way. Rejects with what `work`
 *  rejected with, after that. Handed to the command services, not part of
 *  `HostPorts`: the dispatch's changes go through the bridge's own hook. */
export type RunRepoMutation = (repo: string, work: () => Promise<void>) => Promise<void>;

/** The GING log — the Output Channel, in VS Code. */
export interface HostLogger {
  log(message: string): void;
  logError(message: string): void;
  /** Bring the log into view. */
  reveal(): void;
}

/** Every port the message dispatch is handed. */
export interface HostPorts {
  config: HostConfig;
  prompts: Prompts;
  opener: Opener;
  clipboard: Clipboard;
  watcher: Watcher;
  l10n: L10n;
  repoSource: RepoSource;
  logger: HostLogger;
}
