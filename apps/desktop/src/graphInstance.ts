/* One webview instance of the desktop host: a graph on one worktree of its
 * Tab's repository, with a dispatch, ports and git client of its own over the
 * services every instance shares (sharedServices.ts). Each Tab opens one
 * (#388, #393), and a new one each time it switches to another of its
 * repository's worktrees (#506). */

import { type GitClient, gitClientFactory } from "@ging/core/backend/gitClient";
import { type NetworkGit, stoppableNetworkCommands } from "@ging/core/backend/gitRun";
import { repoPresence } from "@ging/core/backend/utils/repoPresence";
import { reportMovedChildBranches } from "@ging/core/extension/childRebaseReport";
import { createConflictCommands } from "@ging/core/extension/conflictCommands";
import { createConflictOpening } from "@ging/core/extension/conflictOpening";
import { createFetchService } from "@ging/core/extension/fetchService";
import { createFileBlameService } from "@ging/core/extension/fileBlameService";
import { fileCodec } from "@ging/core/extension/fileContents";
import { createFileHistoryService } from "@ging/core/extension/fileHistoryService";
import { findWatchPathsOutside } from "@ging/core/extension/gitDirsOutside";
import { buildGraphViewState } from "@ging/core/extension/graphViewState";
import {
  type MessageHandlerDeps,
  registerMessageHandlers
} from "@ging/core/extension/messageHandler";
import { createReflogCommand } from "@ging/core/extension/reflogCommand";
import { createRemoteCommands } from "@ging/core/extension/remoteCommands";
import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import { createRunRepoMutation } from "@ging/core/extension/repoMutation";
import { listedWorktreeUnusable, loadWorktrees } from "@ging/core/extension/repoWorktrees";
import { SequenceEditorManager } from "@ging/core/extension/sequenceEditor/sequenceEditorManager";
import { type WebviewChannel, webviewBridgeFactory } from "@ging/core/extension/webviewBridge";
import { createWorkingTreeService } from "@ging/core/extension/workingTreeService";
import { createWorktreeCommands } from "@ging/core/extension/worktreeCommands";
import type { Prompts, RepoSource } from "@ging/core/host/ports";
import { createShowDiff, createShowFile, type ShowFile } from "@ging/desktop/diffViewer";
import { createFirstGraphTimes } from "@ging/desktop/firstGraphTimes";
import { createShowMerge, type ShowMerge } from "@ging/desktop/mergeEditor";
import { createDesktopOpener } from "@ging/desktop/ports/opener";
import { createDesktopWatcher, watchOneOnDisk } from "@ging/desktop/ports/watcher";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import type {
  GitGraphViewState,
  GitRepoSet,
  RequestMessage,
  ResponseMessage
} from "@ging/shared/types";
import { isGraphOpenConflictRequest } from "@ging/webview/desktop/conflictOpen/protocol";
import {
  BLAME_LINKS,
  type FileBlameHostMessage,
  isFileBlameRequest
} from "@ging/webview/desktop/diff/blameProtocol";
import {
  type DiffHunkRequest,
  isDiffHunkRequest,
  isMergeEditorOpenRequest,
  type ViewerMessage
} from "@ging/webview/desktop/diff/protocol";
import {
  type FileHistoryHostMessage,
  isFileHistoryRequest
} from "@ging/webview/desktop/fileHistory/protocol";
import { isFirstCommitRowDrawn } from "@ging/webview/desktop/firstCommitRow";
import type { SideViewMessage, SideViewRequest } from "@ging/webview/desktop/sideViews/protocol";
import {
  isWorkingTreeRequest,
  type WorkingTreeMessage,
  type WorkingTreeRequest,
  type WorkingTreeShowDiffRequest
} from "@ging/webview/desktop/workingTree/protocol";

import { type AppCommands, createAppCommands } from "./appCommands";
import { createFileBlame } from "./fileBlame";
import { createFileHistory } from "./fileHistory";
import { pushSettingChange } from "./settingsPush";
import type { SharedServices } from "./sharedServices";
import { createSideViews } from "./sideViews";
import type { WorktreeRefusal } from "./tabWindow";
import { answerWorkingTree, workingTreeStrings } from "./workingTree";
import { createWorkingTreeDiffs } from "./workingTreeDiff";
import type { WorktreeCleanupTab } from "./worktreeCleanupTab";

type GraphInstanceOptions = {
  /** The worktree it opens on, already checked (`repoToOpen`): its Tab's
   *  current worktree. */
  repo: string;
  /** What its Tab does with the repository's worktrees, which its Worktrees
   *  view lists (#506); null in a standalone worktree Tab (#516), which shows
   *  `repo` and no other worktree, with no Worktrees view. */
  tabWorktrees: TabWorktrees | null;
  /** Open `path`, a worktree of its repository, in a standalone worktree Tab
   *  — or bring the Tab showing it to the front (#516): one its Worktrees
   *  view listed, or — in a standalone worktree Tab — one its branch menus'
   *  Checkout in New Worktree… added (ruling 592-1). Refused, by why, as
   *  `TabWorktrees.switchTo` refuses it (#610). */
  openInNewTab: (path: string) => Promise<WorktreeRefusal | null>;
  /** Its page. */
  channel: WebviewChannel;
  /** Asks in its own page: a prompt git raises comes back here. */
  prompts: Prompts;
  /** Into its page, beside the graph's messages: its side views' (#399,
   *  #400), which are not the graph's protocol (ADR-0031). */
  postSideView: (message: SideViewMessage) => void;
  /** Its Tab's: where its Current repository persists (`TabStates`). */
  extensionState: MessageHandlerDeps["extensionState"];
  /** Show setting `key` in the app's settings, as they are now (#397): where
   *  Manage Pull Request Providers' "show the setting" goes. */
  revealSetting: (key: string) => void;
  /** Hand its page a diff (#404), a file (#405) or a conflict to merge
   *  (#707) to show, beside the graph's own messages (ADR-0031); false when
   *  the page is gone. */
  postDiff: (message: ViewerMessage) => boolean;
  /** A file of `repo`, picked in the system's dialog opened on it; null when
   *  none was: the application menu's File History… (#408) and Blame File…
   *  (#409), each its own dialog. */
  pickFile: (repo: string, purpose: "fileHistory" | "blame") => Promise<string | null>;
};

/** What a repository's Tab does with its repository's worktrees, for the
 *  Worktrees view of the graph instance it shows (`tabWorktrees`). */
export type TabWorktrees = {
  /** Switch the Tab to another worktree of the repository, `path` one the
   *  instance listed (#506): the Tab disposes of the instance and opens
   *  another on it. Settles on whether it did: a busy Tab may be kept where
   *  it is, and one not to show now is refused, by why — the Tab's own
   *  checks (`TabWindow.switchWorktree`, #610). */
  switchTo: (path: string) => Promise<"switched" | "kept" | WorktreeRefusal>;
  /** Whether a Tab other than its own shows the worktree at `path` (#516):
   *  asked of every row its Worktrees view sends, so never of the disk on
   *  the main process's thread (#613). */
  shownElsewhere: (path: string) => boolean;
  /** Told the worktrees each listing that landed lists, as git spells them:
   *  their real paths are learned off the main process's thread (#613), and
   *  the Tab is titled by the branch of the one it shows. */
  listed: (entries: readonly WorktreeEntry[]) => void;
  /** Remove `path`, a linked worktree its Worktrees view listed (#510) in
   *  `listed` — git's listing, the main worktree first, git run there (a
   *  bare repository's folder included). `signal` aborts once the instance
   *  is disposed of: its Tab closed, or switched away while the folder was
   *  scanned. */
  remove: (path: string, listed: readonly WorktreeEntry[], signal: AbortSignal) => Promise<void>;
  /** Whether the Tab showing the worktree at `path`, or a folder in it — its
   *  own or another — waits for an answer to one of its prompts (#510,
   *  `tabAskingOn`). */
  asking: (path: string) => boolean;
  /** Its worktree cleanup dialog (#759): the Tab's, so a batch that switches
   *  the Tab goes on in the next instance's page. */
  cleanup: WorktreeCleanupTab;
};

export type GraphInstance = {
  /** The view state its page boots with, built anew for each load of the page. */
  pageViewState(): GitGraphViewState;
  /** Its page is loading anew (a reload): the graph in it has yet to pick its
   *  repository, which the dispatch must bind again rather than take as
   *  already bound. */
  pageLoading(): void;
  /** The host wrote setting `key` (`HostConfig.update`): react as VS Code
   *  does to a configuration change (settingsPush.ts). */
  settingChanged(key: string): void;
  /** What the application menu runs on it (#390, #396). */
  commands: InstanceCommands;
  /** What its page's side views asked (#399). */
  sideView(message: SideViewRequest): Promise<void>;
  /** Show a file read-only in its page, over its graph (#405), as the
   *  `Opener`'s File at Revision does, offered to be blamed (#409). */
  showFile: ShowFile;
  /** Show a conflicted file of its repository in its page's merge editor,
   *  over its graph (#707) — or not, when the merge editor cannot take it. */
  showMerge: ShowMerge;
  /** A git the user started is still out on the network (a fetch, a push):
   *  what disposing of it now would stop (#506). Not its auto-fetch's, which
   *  is stopped unasked (#611). */
  busy(): boolean;
  /** The Tabs, or which is in front, changed — or whether one of them
   *  waits for an answer: its Worktrees view marks the worktrees other Tabs
   *  show again (#516), and which can be removed (#510). */
  tabsChanged(): void;
  /** Its repository changed outside it — a worktree removed (#510): its
   *  graph and side views read it again. */
  refresh(): void;
  /** Its watchers are stopped first, whatever else of it fails: a worktree
   *  being removed is let go of by disposing of what shows it (#510). Every
   *  part is disposed of; the first that threw is thrown again after. */
  dispose(): void;
};

/** Core's command services on an instance's current repository, asking in its
 *  page: the application menu's graph entries, and the app's own as asked
 *  from there. */
export type InstanceCommands = AppCommands & {
  fetch(): Promise<void>;
  /** Asks which remote when there are several. */
  fetchRemote(): Promise<void>;
  manageRemotes(): Promise<void>;
  toggleRemoteVisibility(): Promise<void>;
  viewReflog(): Promise<void>;
  /** The system's terminal in the repository, named after its folder as the
   *  graph's own Terminal button names it. */
  openTerminal(): void;
  /** A file picked, its history shown in the page (#408). */
  fileHistory(): Promise<void>;
  /** A file picked, the working tree's copy shown blamed in the page (#409). */
  blameFile(): Promise<void>;
};

/** The blame hover's icons, as Monaco's Markdown draws codicons. */
const BLAME_HOVER_ICONS: Record<"account" | "change" | "commit", string> = {
  account: "$(account)",
  change: "$(diff)",
  commit: "$(git-commit)"
};

export function createGraphInstance(
  shared: SharedServices,
  {
    repo,
    tabWorktrees,
    openInNewTab,
    channel: pageChannel,
    prompts,
    postSideView: postSideViewToPage,
    extensionState,
    revealSetting,
    postDiff: postDiffToPage,
    pickFile
  }: GraphInstanceOptions
): GraphInstance {
  const { config, l10n, logger, branchFacts, avatarManager } = shared;

  // Aborted when it is disposed of — its Tab closed, the app quitting (#450),
  // or its Tab switched to another worktree (#506): the git its fetches and
  // pushes started is sent a kill, best-effort (ADR-0028), none starts after,
  // and nothing more is said in its page. Its own, so another Tab's git runs
  // on.
  const disposed = new AbortController();
  // How long its page's first graph took, step by step, in the log (#490).
  const firstGraph = createFirstGraphTimes(logger.log);
  // Its page, silent once it is disposed of: a switch loads the next
  // worktree's page in the same view (#506), and an answer of this one's
  // still under way — its branches, its commits — would be taken there as
  // that worktree's (a fresh page's tokens start over).
  const page: WebviewChannel = {
    postMessage: (message) => {
      if (disposed.signal.aborted) return Promise.resolve(false);
      firstGraph.answered(message);
      return pageChannel.postMessage(message);
    },
    onDidReceiveMessage: (listener) =>
      pageChannel.onDidReceiveMessage((message) => {
        firstGraph.asked(message);
        return listener(message);
      })
  };
  const postSideView = (message: SideViewMessage) => {
    if (!disposed.signal.aborted) postSideViewToPage(message);
  };
  const postDiff = (message: ViewerMessage) => !disposed.signal.aborted && postDiffToPage(message);

  // And should the page ask for another repository — it was shown only its
  // own repository's worktrees, but a page is not to be taken at its word —
  // the dispatch never hears it: the Tab would end up on a repository another
  // Tab may have open, or on a worktree its watcher, side views and working
  // tree panel are not on. One of its own repository's worktrees, as listed,
  // switches the Tab to it, as choosing it in the Worktrees view does (#506).
  // The working tree panel's requests are not the graph's: answered here, by
  // core's working tree service, and never handed to the dispatch (ADR-0031).
  // The banner's Mark Resolved is the graph's, asked about first (#410); the
  // way its menu picked to open a file is the Tab's opener's (#411).
  const channel: WebviewChannel = {
    postMessage: (message) => page.postMessage(message),
    onDidReceiveMessage: (listener) =>
      page.onDidReceiveMessage((message) => {
        // Read as what the page posted, not as the graph's: a request typed
        // apart from `RequestMessage` would narrow it to nothing.
        const posted: unknown = message;
        if (isWorkingTreeRequest(posted)) {
          return posted.command === "workingTreeShowDiff"
            ? showFileDiff(posted)
            : answerPanel(posted);
        }
        // The diff viewer's hunks (#406).
        if (isDiffHunkRequest(posted)) return applyHunk(posted);
        if (isFileHistoryRequest(message)) return fileHistory.receive(message);
        if (isFileBlameRequest(posted)) return fileBlame.receive(posted);
        // Its first commit row's time, for the log (#490).
        if (isFirstCommitRowDrawn(posted)) return firstGraph.drawn(posted.ms);
        if (isGraphOpenConflictRequest(posted)) {
          return opener.openConflict(posted.filePath, posted.using);
        }
        if (message.command === "markResolved") return markResolvedAsked(message, listener);
        // The merge editor's (#707): opened, and its save asked about first.
        if (isMergeEditorOpenRequest(posted)) return openMerge(posted.path);
        if (message.command === "saveMergeResult") return saveMergeAsked(message, listener);
        if (message.command === "selectRepo" && message.repo !== repo) {
          if (!message.repo) return;
          if (switchable(message.repo)) {
            logger.log(
              `tabs: the page on ${repo} asked for ${message.repo}, a worktree of its own`
            );
            return switchAsked(message.repo);
          }
          logger.log(`tabs: the Tab on ${repo} stays on it, not ${message.repo}`);
          return;
        }
        return listener(message);
      })
  };

  // Its own askpass route, and its own rebase todo: two instances rebasing at
  // once must not run each other's todo, nor read each other's `wasApplied`.
  const askpass = shared.askpass.route(prompts);
  const sequenceEditor = new SequenceEditorManager(shared.helperDir, shared.helperLaunch);
  const gitEnv = { ...askpass.env, ...sequenceEditor.getEnv() };
  /** Its gits out on the network now. */
  let networkRuns = 0;
  const networkGit: NetworkGit = {
    gitPath: shared.gitPath,
    gitEnv,
    signal: disposed.signal,
    onAborted: (exited) => shared.stoppingGits.add(exited),
    onRun: (ended) => {
      networkRuns++;
      void ended.finally(() => networkRuns--);
    }
  };
  const ownClient = gitClientFactory(repo, shared.gitPath(), firstGraph.spawned, gitEnv);
  // The dispatch's: the graph's Fetch button and its pushes reach git through
  // it, so its network commands go through `networkGit` too.
  const gitClient: GitClient = {
    ...ownClient,
    getInstance: () => stoppableNetworkCommands(ownClient.getInstance(), () => repo, networkGit)
  };
  const gitClients = createRepoGitClients({ gitPath: shared.gitPath, gitEnv });

  /** What a change to the repository costs: every cached branch read (they
   *  are shared, see `SharedServices.branchFacts`), and a redraw of this graph
   *  and its side views. */
  const refresh = () => {
    branchFacts.invalidate();
    void bridge.post({ command: "refresh" });
    sideViews.refresh();
  };
  // A linked worktree's HEAD, reflog and branches are kept outside its folder,
  // and watched there too (#514).
  const watcher = createDesktopWatcher(refresh, {
    onError: logger.logError,
    outside: findWatchPathsOutside({ gitPath: shared.gitPath, gitEnv })
  });
  const bridge = webviewBridgeFactory(channel, watcher, () => {
    // Every branch mutation lands here, the side views' included (they run in
    // the graph, #399), and nothing else redraws them afterwards: the watcher
    // is muted across exactly these.
    branchFacts.invalidate();
    sideViews.refresh();
  });
  avatarManager.registerBridge(bridge.post);
  /** Its changes made outside the bridge: muted, then refreshed, as the
   *  bridge's own are. */
  const runRepoMutation = createRunRepoMutation({
    watcher: () => watcher,
    afterMutation: refresh,
    signal: disposed.signal
  });

  // What core's command services need of it: they change its repository
  // muted and refreshed around each change, as the bridge's own changes are.
  const kitDeps = {
    prompts,
    l10n,
    logger,
    gitClientFor: gitClients.gitClientFor,
    currentRepo: () => repo,
    repoSource: shared.repoSource,
    runRepoMutation
  };
  // Its own auto-fetch timer, on its own current repository.
  const fetchService = createFetchService({
    ...kitDeps,
    config,
    networkGit
  });
  fetchService.restartAutoFetch();

  // The working tree panel's (#403): its stage, unstage and commit refresh
  // the graph after them, so a commit shows up there.
  const workingTree = createWorkingTreeService({
    git: () => gitClient.getInstance(),
    diffRun: () => ({ gitPath: shared.gitPath(), repoPath: repo, gitEnv }),
    repo: () => repo,
    signCommits: () => config.signCommits(),
    runRepoMutation,
    // A rebase its Continue finished names the child branches it moved, as
    // the graph's Continue does (#702).
    childBranchesMoved: (moved) => reportMovedChildBranches(prompts, l10n, moved)
  });
  /** What the working tree panel, a file's history and a blame say to the
   *  host is no `ResponseMessage`: posted past the type, as the host prompts
   *  are (ADR-0031). */
  const postPastType = (
    message: WorkingTreeMessage | FileHistoryHostMessage | FileBlameHostMessage
  ) => void page.postMessage(message as unknown as ResponseMessage);
  // A file's history (#408): only read, so no mutation and no refresh.
  const fileHistoryService = createFileHistoryService({
    gitPath: shared.gitPath,
    repo: () => repo
  });
  const fileHistory = createFileHistory({
    // Its own git, read as a stream: none of the client's process slots held
    // while the panel is open.
    service: fileHistoryService,
    repo: () => repo,
    showDiff: (request) => showDiff(request),
    post: postPastType,
    pickFile: (root) => pickFile(root, "fileHistory"),
    prompts,
    l10n,
    logger
  });
  // The blame of the file its page shows read-only (#409): only read too.
  // Its git runs apart from the client's, so a big file's blame holds none
  // of its process slots; a locate goes to the graph as VS Code's blame
  // hover sends one, through the graph's wait-for-load queue.
  let locateSeq = 0;
  const fileBlame = createFileBlame({
    service: createFileBlameService({
      gitPath: shared.gitPath,
      repo: () => repo,
      l10n,
      locale: shared.locale,
      links: {
        copyShaCommand: BLAME_LINKS.copySha,
        openLineChangeCommand: BLAME_LINKS.openLineChange,
        locateCommitCommand: BLAME_LINKS.locateCommit,
        icon: (name) => BLAME_HOVER_ICONS[name]
      }
    }),
    repo: () => repo,
    showDiff: (request) => showDiff(request),
    showFile: (request) => showFile(request),
    post: postPastType,
    locate: (hash) => void bridge.post({ command: "locateCommit", repo, hash, seq: ++locateSeq }),
    clipboard: shared.clipboard,
    pickFile: (root) => pickFile(root, "blame"),
    isTracked: (filePath) => fileHistoryService.isTracked(filePath),
    prompts,
    l10n,
    logger
  });
  // A conflict's (#410): the user's merge tool, which the panel and the
  // graph's own conflict banner open a file in by the opener's rule
  // (`DesktopOpener.openConflict`, #411), and the question before a file
  // still holding markers is marked resolved, from either. Asked and said in
  // this instance's page.
  const conflicts = createConflictCommands({
    prompts,
    l10n,
    logger,
    git: () => gitClient.getInstance(),
    mergeToolRun: () => ({ gitPath: shared.gitPath(), repoPath: repo, gitEnv }),
    repo: () => repo,
    runRepoMutation
  });
  const panelStrings = workingTreeStrings(l10n, process.platform);
  const answerPanel = async (request: Exclude<WorkingTreeRequest, WorkingTreeShowDiffRequest>) =>
    postPastType(
      await answerWorkingTree(
        workingTree,
        {
          confirmResolve: (files) => conflicts.confirmResolve(files),
          openConflict: (file, using) => opener.openConflict(file, using),
          // As the dispatch's Open File names a working tree file.
          openFile: (file) => opener.openFile(`${repo}/${file}`)
        },
        panelStrings,
        request
      )
    );
  // A file of the panel's, in the diff viewer (#460), and a hunk of it staged
  // or unstaged there (#406). A diff that cannot be read is said in this
  // instance's window, as the `Opener`'s are.
  const workingTreeDiffs = createWorkingTreeDiffs({
    service: workingTree,
    showDiff: (request) => showDiff(request),
    l10n,
    repo: () => repo
  });
  const diffFailed = (e: unknown) => {
    logger.logError(`diff: ${e instanceof Error ? e.message : String(e)}`);
    void prompts.showError(l10n.t("error.unableToViewDiff"));
  };
  const showFileDiff = (request: WorkingTreeShowDiffRequest) =>
    workingTreeDiffs.show(request).then(() => {}, diffFailed);
  const applyHunk = (request: DiffHunkRequest) =>
    workingTreeDiffs.hunk(request).then(() => {}, diffFailed);
  /** The graph's conflict banner marks a file resolved through the dispatch,
   *  as in VS Code; here it is asked about first, as the panel's is, when
   *  conflict markers remain. Declined, the dispatch never hears of it, and
   *  the graph is answered as for a mark that changed nothing. */
  const markResolvedAsked = async (
    message: Extract<RequestMessage, { command: "markResolved" }>,
    dispatch: (message: RequestMessage) => void | Promise<void>
  ): Promise<void> => {
    if (await conflicts.confirmResolve([message.filePath])) return dispatch(message);
    void page.postMessage({ command: "markResolved", status: null });
  };
  /** The merge editor's save (#707) is the graph's action (#703); here it is
   *  asked about first, as Mark Resolved is, when conflict markers are left
   *  in the text it writes — an unresolved conflict always leaves them.
   *  Declined, the dispatch never hears of it, and the merge editor is told,
   *  to stay open as it was. */
  const saveMergeAsked = async (
    message: Extract<RequestMessage, { command: "saveMergeResult" }>,
    dispatch: (message: RequestMessage) => void | Promise<void>
  ): Promise<void> => {
    const texts = new Map([[message.filePath, message.text]]);
    if (await conflicts.confirmResolve([message.filePath], texts)) return dispatch(message);
    postDiff({ command: "mergeSaveDeclined", path: message.filePath });
  };

  // A Tab is one repository, and a repository is open in at most one Tab
  // (GLOSSARY.md; `branchFilterStore` counts on it, with a working tree shown
  // by at most one Tab). So the graph is shown its own repository's worktrees
  // alone out of the known set — those the Worktrees view listed last that it
  // could switch to, its own first among them (#506) — no other repository to
  // boot on when its own leaves the set, as `pickBootRepo` would fall back
  // to; none in a repo dropdown; no other repository to switch to (#155) —
  // and the known set itself stays the app's. A worktree of its own not yet
  // known is shown with the state a repository starts with.
  /** The worktrees of its repository as last listed. */
  let listedWorktrees: readonly WorktreeEntry[] = [];
  /** Worktrees its page asked for that its Tab refused to switch to: not
   *  offered to the graph again, which would ask for them again (#506) —
   *  until the worktrees are listed anew, one of them repaired by then
   *  (#611). */
  const refused = new Set<string>();
  /** Worktrees its page asked for whose switch is still under way: a click
   *  posts its `selectRepo` twice, and the second would say a refusal, or ask
   *  a busy Tab, again (#611). */
  const switching = new Set<string>();
  const switchable = (folder: string) =>
    !refused.has(folder) &&
    listedWorktrees.some(
      (entry) => entry.path === folder && listedWorktreeUnusable(entry) === null
    );
  const own = (repos: GitRepoSet): GitRepoSet => {
    const shown: GitRepoSet = Object.hasOwn(repos, repo) ? { [repo]: repos[repo] } : {};
    if (shown[repo] === undefined) return shown;
    for (const entry of listedWorktrees) {
      if (entry.path === repo || !switchable(entry.path)) continue;
      shown[entry.path] = repos[entry.path] ?? { columnWidths: null };
    }
    return shown;
  };
  const known = () => Object.hasOwn(shared.repoSource.getRepos(), repo);
  // Its side views draw themselves from three fields of its repository's
  // state, and more than one thing writes them: their own toggles, and the
  // graph's Repository Settings drawer (#183) through `saveRepoState`.
  // Listening to the writes themselves keeps them current whichever it was,
  // as VS Code's `onDidWriteRepoState` does.
  const written = (target: string, write: () => void) => {
    const before = shared.repoSource.getRepos()[target];
    write();
    const after = shared.repoSource.getRepos()[target];
    if (target === repo && after !== undefined) sideViews.repoStateWritten(before, after);
  };
  const repoSource: RepoSource = {
    ...shared.repoSource,
    getRepos: () => own(shared.repoSource.getRepos()),
    getBootRepo: () => (known() ? repo : null),
    // Its own repository alone, as with the rest (#394): the app's check would
    // drop every known repository git cannot reach now — the recent list's
    // folders on a disk not mounted at the moment among them — when only this
    // Tab's graph failed to load. Its own goes only when git ran and said it
    // is no repository (#454, #523): a folder not there is kept, as the recent
    // list keeps one, since no look tells a folder deleted from a disk not
    // mounted; so is a linked worktree whose main repository is not there,
    // and one git could not be asked of. Looked at off the main thread: a
    // network share gone away would freeze the window.
    checkReposExist: async () => {
      if (!known()) return false;
      const presence = await repoPresence(repo, shared.gitPath());
      if (presence.kind === "unknown") {
        logger.log(`tabs: ${presence.why}, kept in the known set`);
        return false;
      }
      if (presence.kind === "repo") return false;
      logger.log(`tabs: ${repo} is no Git repository any more, dropped from the known set`);
      shared.repoSource.dropRepo(repo);
      return true;
    },
    setRepoState: (target, state) =>
      written(target, () => shared.repoSource.setRepoState(target, state)),
    updateRepoState: (target, patch) =>
      written(target, () => shared.repoSource.updateRepoState(target, patch))
  };
  /** Tell the graph its repository's worktrees, `leaving` out — which puts
   *  a graph that shows it as current back on its own worktree. */
  const postRepos = (repos: GitRepoSet, leaving: string | null = null) =>
    void bridge.post({
      command: "loadRepos",
      repos: Object.fromEntries(Object.entries(own(repos)).filter(([shown]) => shown !== leaving)),
      lastActiveRepo: repoSource.getBootRepo()
    });
  const reposChanged = shared.repoSource.onDidChangeRepos(postRepos);
  /** The page's graph asked for `folder`, a worktree of its own, having
   *  already shown it as current (`switchToRepo`): the Tab switches to it;
   *  or — refused, and said why — the graph is put back on its own worktree
   *  and offered `folder` no more; or — kept where it is, the user would not
   *  stop what it was doing — the graph is put back on its own worktree and
   *  offered `folder` again, for when it is free. */
  const switchAsked = async (folder: string): Promise<void> => {
    if (switching.has(folder)) {
      logger.log(`tabs: the page on ${repo} asked for ${folder} again while switching to it`);
      return;
    }
    switching.add(folder);
    try {
      const outcome = await sideViews.switchWorktree(folder);
      if (outcome === "switched") return;
      if (outcome === "refused") refused.add(folder);
      postRepos(shared.repoSource.getRepos(), folder);
      if (outcome === "kept") postRepos(shared.repoSource.getRepos());
    } finally {
      switching.delete(folder);
    }
  };
  /** A listing that landed: the worktrees refused are offered again, and the
   *  graph is told its repository's worktrees again when they changed. */
  const worktreesListed = (entries: readonly WorktreeEntry[]) => {
    const paths = (list: readonly WorktreeEntry[]) =>
      JSON.stringify(list.filter((e) => switchable(e.path)).map((e) => e.path));
    const before = paths(listedWorktrees);
    refused.clear();
    listedWorktrees = entries;
    tabWorktrees?.listed(entries);
    if (paths(entries) !== before) postRepos(shared.repoSource.getRepos());
  };

  // Its own, so what it says is said in this instance's window.
  const notifier = { prompts, l10n, logger };
  // Its diffs and files are shown in its own page, read from its Tab's
  // repository and no other.
  const viewerDeps = {
    gitPath: shared.gitPath,
    fileEncoding: config.fileEncoding,
    l10n,
    repoRoot: () => repo,
    post: postDiff
  };
  const showDiff = createShowDiff(viewerDeps);
  const showFile = createShowFile({
    ...viewerDeps,
    offerBlame: (file, shownPath, show) => fileBlame.offer(file, shownPath, show)
  });
  // Its conflicts, merged in its own page (#707), read in the encoding the
  // dispatch writes the result in.
  const showMerge = createShowMerge({
    git: () => gitClient.getInstance(),
    fileCodec: () => fileCodec(config.fileEncoding()),
    l10n,
    repoRoot: () => repo,
    post: postDiff
  });
  /** Its page asked for a file's merge editor (#707). One it cannot take is
   *  only logged; the ways into a conflict go through the opener's
   *  `openConflict` (#704), which says why and offers the merge tool. */
  const openMerge = (file: string) =>
    showMerge(repo, file).then(
      (shown) => {
        if (shown !== "shown") logger.log(`mergeEditor: ${file} not shown: ${shown}`);
      },
      (e: unknown) => {
        logger.logError(`mergeEditor: ${file}: ${e instanceof Error ? e.message : String(e)}`);
        void prompts.showError(l10n.t("desktop.merge.cannotRead", file));
      }
    );
  // What deciding how a conflicted file opens reads of git (#411).
  const conflictOpening = createConflictOpening({ git: () => gitClient.getInstance() });
  const opener = createDesktopOpener({
    ...notifier,
    os: shared.os,
    // Files and terminals are opened from its Tab's repository, and no other.
    repoRoot: () => repo,
    showDiff,
    showFile,
    platform: process.platform,
    env: process.env,
    // A conflicted file, opened by its rule (#411): the merge tool when one
    // is configured, the merge editor (#707) when the file is one it takes.
    conflicts: {
      configuredMergeTool: () => conflictOpening.configuredMergeTool(),
      showMerge: (filePath) => showMerge(repo, filePath),
      mergeTool: (filePath) => void conflicts.mergeTool(filePath)
    }
  });
  // Asked in this instance's page — Manage Pull Request Providers too, as the
  // failed Create Pull Request that offers it was.
  const appCommands = createAppCommands(shared, {
    prompts,
    currentRepo: () => repo,
    gitClientFor: gitClients.gitClientFor,
    revealSetting
  });
  const remoteCommands = createRemoteCommands({
    ...kitDeps,
    refreshGraph: () => void bridge.post({ command: "refresh" })
  });
  const reflog = createReflogCommand({ ...kitDeps, clipboard: shared.clipboard });
  // Adding, locking and unlocking worktrees (#509, #511), asked in
  // this page as the remote commands are. An add's gits are stopped once it
  // is disposed of, and none starts after (#615): a `git worktree add` left
  // running would answer a page that is gone — its error said in a window
  // that has moved on. What a kill leaves behind is ADR-0028's #615 note. A
  // lock or unlock the user confirmed runs to its end, as before.
  const worktreeCommands = createWorktreeCommands({
    ...kitDeps,
    addGitClientFor: createRepoGitClients({
      gitPath: shared.gitPath,
      gitEnv,
      signal: disposed.signal
    }).gitClientFor
  });
  const commands: InstanceCommands = {
    ...appCommands,
    fetch: () => fetchService.fetchCommand(),
    fetchRemote: () => fetchService.fetchRemoteCommand(),
    manageRemotes: () => remoteCommands.manageRemotes(),
    toggleRemoteVisibility: () => remoteCommands.toggleRemoteVisibility(),
    viewReflog: () => reflog.viewReflog(),
    openTerminal: () => {
      const name = repo.split("/").findLast((s) => s !== "") ?? repo;
      opener.openTerminal(repo, `GING: ${name}`);
    },
    fileHistory: () => fileHistory.pickAndShow(),
    blameFile: () => fileBlame.pickAndShow()
  };
  // The Remotes view's commands are those (#399), asked in this page as the
  // menu's are. The Stash view's are core's stash list's (#400), asked there
  // too; what they change is muted and refreshed around, as core's command
  // services' changes are.
  const sideViews = createSideViews({
    repo,
    post: postSideView,
    branchFacts,
    filterStore: shared.branchFilterStore,
    repoSource,
    config,
    l10n,
    prompts,
    clipboard: shared.clipboard,
    remoteCommands,
    fetchRemote: (target, remote) => fetchService.fetchOneCommand(target, remote),
    managePullRequestProviders: () => void appCommands.managePullRequestProviders(),
    // The application menu's View Reflog, on this instance (#459).
    viewReflog: () => commands.viewReflog(),
    layout: shared.sideViewLayout,
    setShowRemoteBranches: (value) => void bridge.post({ command: "setShowRemoteBranches", value }),
    stash: {
      git: gitClients.gitClientFor(repo),
      clipboard: shared.clipboard,
      prompts,
      l10n,
      mutate: (work) => runRepoMutation(repo, work),
      logger
    },
    stashWatch: {
      git: { gitPath: shared.gitPath, gitEnv: () => gitEnv },
      watch: watchOneOnDisk(logger.logError)
    },
    openCommitDiff: (request) => opener.openCommitDiff(request),
    // Its own repository's worktrees (#506): listed through core, and
    // switched to by its Tab, which opens another instance on the one chosen;
    // none in a standalone worktree Tab, which shows its own alone (#516) —
    // with nothing listed, its graph is offered no other worktree either.
    worktrees:
      tabWorktrees === null
        ? null
        : {
            list: () => loadWorktrees(gitClients.gitClientFor(repo)),
            switchTo: tabWorktrees.switchTo,
            openInNewTab,
            shownElsewhere: tabWorktrees.shownElsewhere,
            // Spelled as the system spells it by the view (#613).
            reveal: (folder) => shared.os.showItemInFolder(folder),
            listed: worktreesListed,
            remove: (folder, listed) => tabWorktrees.remove(folder, listed, disposed.signal),
            asking: tabWorktrees.asking,
            // The branch the page named, made a Checkout by the local
            // branches core reads (#616).
            add: (branch) => worktreeCommands.addNamed(repo, branch),
            addAtCommit: (commit) => worktreeCommands.addAtCommit(repo, commit),
            lock: (folder) => worktreeCommands.lock(repo, folder),
            unlock: (folder) => worktreeCommands.unlock(repo, folder),
            suggested: (listed) => shared.worktreeCleanup.suggested(repo, listed),
            cleanup: tabWorktrees.cleanup
          },
    // A standalone worktree Tab adds one from its branch menus all the same,
    // opened in a Tab of its own (ruling 592-1).
    standaloneAdd:
      tabWorktrees === null
        ? { add: (branch) => worktreeCommands.addNamed(repo, branch), openInNewTab }
        : null,
    formatDate: (unixSec) => new Date(unixSec * 1000).toLocaleString(),
    logger,
    nowMs: () => Date.now()
  });
  const dispatch = registerMessageHandlers(
    bridge,
    {
      config,
      prompts,
      opener,
      clipboard: shared.clipboard,
      watcher,
      l10n,
      repoSource,
      logger
    },
    {
      gitClient,
      gitClientFor: gitClients.gitClientFor,
      extensionState,
      avatarManager,
      branchFilterStore: shared.branchFilterStore,
      branchFacts,
      branchCleanup: shared.branchCleanup,
      sequenceEditor,
      fetchService,
      // The five hooks into the host's other surfaces (#391). VS Code's are
      // its side-views and commands.
      // Only ever its own repository (see the channel above), which its side
      // views already show: nothing to follow.
      onSelectRepo: () => {},
      // The side-view's branch actions are delegated to the graph in VS Code;
      // here the side view is in the same page and calls the graph itself
      // (#399, ADR-0033), so nothing is held for a reload.
      onDelegatedRan: () => {},
      // The side view's Show All (#399): the graph's filter chip, and a locate
      // a filter hides (#310), clear the filter through it as in VS Code.
      showAllBranches: async (requested) => sideViews.showAll(requested),
      // Core's own Manage Pull Request Providers (#398), asked in this page.
      configurePullRequestProvider: (host) => void appCommands.managePullRequestProviders(host),
      // The host's own source control view is the working tree panel, the
      // Changes view of the side views' column in the same page (#403): the
      // column shown first, in every Tab as its View menu's Side Views
      // shows it, then the view opened.
      openScmView: () => {
        shared.sideViewLayout.setShown(true);
        postPastType({ command: "workingTreeShow" });
      },
      // One setting for every repository here (`RESOURCE_SETTINGS_AS_GLOBAL`).
      fileCodec: () => fileCodec(config.fileEncoding())
    }
  );

  return {
    pageViewState: () =>
      buildGraphViewState({ config, repoSource, extensionState: shared.extensionState }),
    pageLoading: () => {
      firstGraph.pageLoading();
      dispatch.onPanelShown();
      sideViews.pageLoading();
    },
    settingChanged: (key) => {
      pushSettingChange(
        key,
        { restartAutoFetch: fetchService.restartAutoFetch, post: (msg) => void bridge.post(msg) },
        config
      );
      // What the side views list, mark and offer is read off the settings
      // too: the thresholds, "always show", the menus' visibility.
      sideViews.settingChanged();
    },
    showFile,
    showMerge,
    busy: () => networkRuns > 0,
    tabsChanged: () => sideViews.tabsChanged(),
    refresh,
    commands,
    sideView: (message) => sideViews.receive(message),
    dispose: () => {
      disposed.abort();
      // The folder's watchers first (#510): a recursive watch left on a
      // folder deleted under it sends events without end, and never closes.
      const steps = [
        () => watcher.stop(),
        () => sideViews.dispose(),
        () => fileHistory.dispose(),
        () => fileBlame.dispose(),
        () => dispatch.dispose(),
        () => reposChanged.dispose(),
        () => fetchService.dispose(),
        () => avatarManager.deregisterBridge(bridge.post),
        () => askpass.dispose(),
        () => sequenceEditor.dispose()
      ];
      const failures: unknown[] = [];
      for (const step of steps) {
        try {
          step();
        } catch (e: unknown) {
          failures.push(e);
        }
      }
      if (failures.length > 0) throw failures[0];
    }
  };
}
