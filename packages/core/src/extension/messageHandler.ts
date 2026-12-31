import * as fs from "node:fs";

import type { SimpleGit } from "simple-git";

import type { AvatarManager } from "@ging/core/avatarManager";
import { createArchive } from "@ging/core/backend/actions/archive";
import {
  checkedOutElsewhereFacts,
  checkoutAndPullBranch,
  checkoutBranch,
  createBranch,
  deleteBranch,
  deleteBranches,
  deleteRemoteBranch,
  fastForwardBranch,
  fastForwardBranches,
  fetchIntoLocalBranch,
  moveBranch,
  pullBranch,
  pushBranch,
  pushBranches,
  pushRefusalFacts,
  renameBranch
} from "@ging/core/backend/actions/branch";
import {
  checkoutCommit,
  cherrypickCommit,
  dropCommit,
  resetFileToRevision,
  resetToCommit,
  revertCommit
} from "@ging/core/backend/actions/commit";
import { mergeBranch, mergeCommit } from "@ging/core/backend/actions/merge";
import { saveMergeFacts, saveMergeResult } from "@ging/core/backend/actions/mergeResult";
import {
  abortOperation,
  continueOperation,
  markResolved
} from "@ging/core/backend/actions/operation";
import { exportPatch } from "@ging/core/backend/actions/patch";
import {
  rebaseInteractive,
  rebaseOn,
  rebaseOnto,
  rebaseWithChildren,
  type RebaseTodoStager
} from "@ging/core/backend/actions/rebase";
import { getRemoteUrl } from "@ging/core/backend/actions/remote";
import { setRepoIdentity } from "@ging/core/backend/actions/repoIdentity";
import {
  applyStash,
  dropStash,
  popStash,
  renameStash,
  stashApplyFacts,
  stashRefusalFacts
} from "@ging/core/backend/actions/stash";
import { addTag, deleteTag, pushTag } from "@ging/core/backend/actions/tag";
import {
  cleanUntrackedFiles,
  resetUncommittedChanges
} from "@ging/core/backend/actions/workingTree";
import { GitClient } from "@ging/core/backend/gitClient";
import { checkBranchRedundancy } from "@ging/core/backend/queries/branchRedundancy";
import { findCommitLogDepth, loadBranchSearchIndex } from "@ging/core/backend/queries/branchSearch";
import { commitDetails } from "@ging/core/backend/queries/commitDetails";
import { compareCommits } from "@ging/core/backend/queries/compareCommits";
import { conflictSides } from "@ging/core/backend/queries/conflictSides";
import { loadCommits } from "@ging/core/backend/queries/loadCommits";
import { loadRemotes } from "@ging/core/backend/queries/loadRemotes";
import { operationState } from "@ging/core/backend/queries/operationState";
import { predictConflicts } from "@ging/core/backend/queries/predictConflicts";
import { rebaseChildren } from "@ging/core/backend/queries/rebaseChildren";
import { getNewPathOfRenamedFile } from "@ging/core/backend/queries/renamedFilePath";
import { repoIdentity } from "@ging/core/backend/queries/repoIdentity";
import { tagDetails } from "@ging/core/backend/queries/tagDetails";
import { fileChangeRevision } from "@ging/core/backend/utils/fileChangeRevision";
import { FILE_TEXT_LIMIT, type FileCodec } from "@ging/core/backend/utils/fileText";
import { formatGitError, isNotFullyMergedError } from "@ging/core/backend/utils/gitError";
import { parseRemoteUrl, pullRequestCreateUrl } from "@ging/core/backend/utils/pullRequest";
import { abbrevCommit, isCommitHash } from "@ging/core/backend/utils/string";
import { acknowledgeShowAll } from "@ging/core/extension/blameLocate";
import { resolveCleanupCandidates } from "@ging/core/extension/branchCleanup";
import { type BranchCleanup } from "@ging/core/extension/branchCleanupService";
import { type BranchFacts } from "@ging/core/extension/branchFacts";
import { type BranchFilterStore } from "@ging/core/extension/branchFilterStore";
import { reportMovedChildBranches } from "@ging/core/extension/childRebaseReport";
import { type FetchService } from "@ging/core/extension/fetchService";
import { resolveRepoScope, resolveShowRemoteBranches } from "@ging/core/extension/repoSettings";
import { type WebviewBridge } from "@ging/core/extension/webviewBridge";
import { createWebviewErrorSink } from "@ging/core/extension/webviewErrorSink";
import type { ExtensionState } from "@ging/core/extensionState";
import type { HostPorts } from "@ging/core/host/ports";
import type {
  ActionResponseExtra,
  BatchActionRequest,
  BatchResultOf,
  BranchSearchEntry,
  CommitOrdering,
  ConflictSides,
  RepoIdentity
} from "@ging/shared/backend/types";
import { RequestMessage, ResponseMessage } from "@ging/shared/types";

/** What the dispatch needs besides the host ports: the core services it shares
 *  with the rest of the host, and the hooks back into the host's other
 *  surfaces (the side-views, its commands). */
export type MessageHandlerDeps = {
  gitClient: GitClient;
  /** Git bound to the repo a request names, for one that must not follow the
   *  panel to another repo. */
  gitClientFor: (repo: string) => SimpleGit;
  /** Where the current repository and dialog memory persist. */
  extensionState: Pick<ExtensionState, "setLastActiveRepo" | "saveDialogMemory">;
  avatarManager: Pick<AvatarManager, "fetchAvatarImage">;
  /** The per-repo branch filters the side-view writes; the graph showing a
   *  repo follows its filter. */
  branchFilterStore: Pick<BranchFilterStore, "onDidChangeFilter">;
  /** The shared classification facts, consumed by `loadBranches` and by the
   *  Branches side-view alike. */
  branchFacts: BranchFacts;
  /** Stages the todo an interactive rebase runs with, and reports whether git
   *  actually took it. */
  sequenceEditor: RebaseTodoStager;
  /** Builds the cleanup dialog's payload. Shared with the side-view command,
   *  which opens the same dialog from the other direction (ADR-0017). */
  branchCleanup: BranchCleanup;
  /** The fetch, prune flags and all. The git call alone: these handlers are
   *  already `mutatesRepo` (why not both:
   *  `createRunRepoMutation`). */
  fetchService: Pick<FetchService, "fetchAll">;
  /** Called when the webview switches repo, so the Branches side-view can
   *  follow the same repo. */
  onSelectRepo: (repo: string) => void;
  /** Called when the webview takes a delegated message off its queue to run
   *  it, so the host stops holding it for a reload. */
  onDelegatedRan: (seq: number) => void;
  /** The side-view's Show All for `repo` — the very thing its title button
   *  runs. Settles once it has run, or failed to. */
  showAllBranches: (repo: string) => PromiseLike<unknown>;
  /** Offer to configure the pull request provider of `host`. */
  configurePullRequestProvider: (host: string) => void;
  /** The host's own source-control view. */
  openScmView: () => void;
  /** The codec of the `defaultFileEncoding` setting as it applies to
   *  `repo`: what the merge editor's sides are read in and its result
   *  written in (#703). A host builds it with `fileCodec`, so that the
   *  dispatch itself never loads the decoder. */
  fileCodec: (repo: string) => FileCodec;
};

/**
 * The graph panel's message dispatch: every request the webview sends, what
 * git runs for it and what is posted back. Host-neutral — whatever it needs
 * from the editor hosting it comes through `ports`, so a host provides those
 * and gets the same dispatch.
 */
export function registerMessageHandlers(
  bridge: WebviewBridge,
  ports: HostPorts,
  deps: MessageHandlerDeps
) {
  const { config, prompts, opener, clipboard, watcher, l10n, repoSource, logger } = ports;
  const {
    gitClient,
    gitClientFor,
    extensionState,
    avatarManager,
    branchFilterStore,
    branchFacts,
    branchCleanup,
    fetchService,
    onSelectRepo,
    onDelegatedRan,
    showAllBranches,
    configurePullRequestProvider,
    openScmView,
    fileCodec
  } = deps;

  let currentRepo: string | null = null;
  /** Whether the host hid the panel and stopped its watcher (`onPanelHidden`). */
  let panelHidden = false;

  /** The repo's "show remote branches" state. The webview no longer sends its
   *  own copy: it was a one-way echo of this and could only be staler. */
  const resolveShowRemote = (repo: string) =>
    resolveShowRemoteBranches(repoSource.getRepos()[repo], config.showRemoteBranches());
  /** The repo's load scope — first-parent, reflog, stashes, tag-only commits,
   *  remote heads — with its per-repo overrides applied. Resolved here rather
   *  than sent by the webview, for the same reason as `resolveShowRemote`. */
  const resolveScope = (repo: string) =>
    resolveRepoScope(repoSource.getRepos()[repo], config.repoSettingDefaults());

  // Push filter changes (from the side-view / "Show All") into the graph, but
  // only those for the repo this panel is showing.
  const filterSub = branchFilterStore.onDidChangeFilter(({ repo, branches }) => {
    if (repo === currentRepo) bridge.post({ command: "setBranchFilter", branches });
  });

  function registerAction<T extends RequestMessage["command"]>(
    command: T,
    handler: (msg: Extract<RequestMessage, { command: T }>) => Promise<void>,
    /** Response fields beyond `status`, derived from the raw error the handler
     *  threw (null when it succeeded). Classification that needs git's full
     *  output belongs here: `status` is only the one line `formatGitError`
     *  picked out, so markers on any other line are gone by the time the
     *  webview sees it. Required for the actions that declare extras, absent
     *  for the rest — the response is posted through a cast, so this parameter
     *  is what keeps a declared field from being silently dropped. */
    ...classify: [ActionResponseExtra<T>] extends [never]
      ? []
      : [(error: unknown) => ActionResponseExtra<T>]
  ) {
    const [classifyError] = classify as [((error: unknown) => object) | undefined];
    bridge.onMessage(
      command,
      async (msg) => {
        let status: string | null = null;
        let error: unknown = null;
        try {
          await handler(msg);
        } catch (e: unknown) {
          error = e;
          status = formatGitError(e);
        }
        bridge.post({ command, status, ...classifyError?.(error) } as ResponseMessage);
      },
      { mutatesRepo: true }
    );
  }

  /** The batch counterpart of `registerAction`. It cannot reuse that wrapper:
   *  that one collapses the outcome into a single `status`, whereas a batch's
   *  whole point is that each ref succeeds or fails on its own. The batch
   *  actions therefore never throw — they report per ref. */
  function registerBatchAction<T extends BatchActionRequest["command"]>(
    command: T,
    handler: (msg: Extract<RequestMessage, { command: T }>) => Promise<BatchResultOf<T>[]>
  ) {
    bridge.onMessage(
      command,
      async (msg) => {
        const results = await handler(msg);
        bridge.post({ command, results } as ResponseMessage);
      },
      { mutatesRepo: true }
    );
  }

  // --- Action handlers ---

  registerAction("addTag", (msg) => addTag(gitClient.getInstance(), msg, config.signTags()));
  registerAction("deleteTag", (msg) => deleteTag(gitClient.getInstance(), msg));
  registerAction("pushTag", (msg) => pushTag(gitClient.getInstance(), msg));
  registerAction(
    "createBranch",
    (msg) => createBranch(gitClient.getInstance(), msg),
    checkedOutElsewhereFacts
  );
  registerAction(
    "deleteBranch",
    (msg) => deleteBranch(gitClient.getInstance(), msg),
    (error) => ({
      notFullyMerged: isNotFullyMergedError(error),
      ...checkedOutElsewhereFacts(error)
    })
  );
  registerAction("deleteRemoteBranch", (msg) => deleteRemoteBranch(gitClient.getInstance(), msg));

  registerBatchAction("deleteBranches", (msg) =>
    deleteBranches(gitClient.getInstance(), msg, (ref, state) =>
      bridge.post({ command: "deleteBranchesProgress", ref, state })
    )
  );
  registerBatchAction("pushBranches", (msg) => pushBranches(gitClient.getInstance(), msg));
  registerBatchAction("fastForwardBranches", (msg) =>
    fastForwardBranches(gitClient.getInstance(), msg)
  );
  registerAction("fetchIntoLocalBranch", (msg) =>
    fetchIntoLocalBranch(gitClient.getInstance(), msg)
  );
  registerAction("pushBranch", (msg) => pushBranch(gitClient.getInstance(), msg), pushRefusalFacts);
  registerAction("pullBranch", (msg) => pullBranch(gitClient.getInstance(), msg));
  registerAction("renameBranch", (msg) => renameBranch(gitClient.getInstance(), msg));
  registerAction(
    "moveBranch",
    (msg) => moveBranch(gitClient.getInstance(), msg),
    checkedOutElsewhereFacts
  );
  registerAction(
    "checkoutBranch",
    (msg) => checkoutBranch(gitClient.getInstance(), msg),
    checkedOutElsewhereFacts
  );
  registerAction(
    "checkoutAndPullBranch",
    (msg) => checkoutAndPullBranch(gitClient.getInstance(), msg),
    checkedOutElsewhereFacts
  );
  registerAction("checkoutCommit", (msg) => checkoutCommit(gitClient.getInstance(), msg));
  registerAction("cherrypickCommit", (msg) =>
    cherrypickCommit(gitClient.getInstance(), msg, config.signCommits())
  );
  registerAction("dropCommit", (msg) => dropCommit(gitClient.getInstance(), msg));
  registerAction("resetFileToRevision", (msg) => resetFileToRevision(gitClient.getInstance(), msg));
  registerAction("revertCommit", (msg) =>
    revertCommit(gitClient.getInstance(), msg, config.signCommits())
  );
  registerAction("resetToCommit", (msg) => resetToCommit(gitClient.getInstance(), msg));
  registerAction("mergeBranch", (msg) =>
    mergeBranch(
      gitClient.getInstance(),
      msg,
      config.squashMergeMessageFormat(),
      config.signCommits()
    )
  );
  registerAction("mergeCommit", (msg) =>
    mergeCommit(
      gitClient.getInstance(),
      msg,
      config.squashMergeMessageFormat(),
      config.signCommits()
    )
  );
  registerAction("rebaseOn", (msg) => rebaseOn(gitClient.getInstance(), msg, config.signCommits()));
  registerAction("rebaseOnto", (msg) =>
    rebaseOnto(gitClient.getInstance(), msg, config.signCommits())
  );
  registerAction("rebaseInteractive", (msg) =>
    rebaseInteractive(gitClient.getInstance(), msg, {
      signCommits: config.signCommits(),
      stager: deps.sequenceEditor
    })
  );
  registerAction("rebaseWithChildren", async (msg) =>
    reportMovedChildBranches(
      prompts,
      l10n,
      await rebaseWithChildren(gitClient.getInstance(), msg, {
        signCommits: config.signCommits(),
        stager: deps.sequenceEditor,
        findChildren: rebaseChildren
      })
    )
  );
  registerAction("applyStash", (msg) => applyStash(gitClient.getInstance(), msg), stashApplyFacts);
  registerAction("popStash", (msg) => popStash(gitClient.getInstance(), msg), stashApplyFacts);
  registerAction("dropStash", (msg) => dropStash(gitClient.getInstance(), msg), stashRefusalFacts);
  registerAction(
    "renameStash",
    (msg) => renameStash(gitClient.getInstance(), msg),
    stashRefusalFacts
  );
  registerAction("fastForwardBranch", (msg) => fastForwardBranch(gitClient.getInstance(), msg));
  registerAction("resetUncommittedChanges", () => resetUncommittedChanges(gitClient.getInstance()));
  registerAction("cleanUntrackedFiles", () => cleanUntrackedFiles(gitClient.getInstance()));
  registerAction("continueOperation", async () =>
    reportMovedChildBranches(prompts, l10n, await continueOperation(gitClient.getInstance()))
  );
  registerAction("abortOperation", () => abortOperation(gitClient.getInstance()));
  registerAction("markResolved", (msg) => markResolved(gitClient.getInstance(), msg));
  registerAction(
    "saveMergeResult",
    (msg) => saveMergeResult(gitClient.getInstance(), msg, fileCodec(msg.repo)),
    saveMergeFacts
  );

  // --- Query handlers ---

  /** The history the graph was loaded from, as a request names it and the
   *  repo's settings scope it — what Find's branch index and a locate's depth
   *  must walk, or they would answer about commits the graph cannot reach. */
  function graphHistory(msg: {
    branchNames: string[];
    commitOrder?: CommitOrdering;
    hiddenRemotes?: string[];
  }) {
    const scope = resolveScope(currentRepo!);
    return {
      branchNames: msg.branchNames,
      showRemoteBranches: resolveShowRemote(currentRepo!),
      commitOrder: msg.commitOrder ?? config.commitOrder(),
      onlyFollowFirstParent: scope.onlyFollowFirstParent,
      showCommitsOnlyReferencedByTags: scope.showTagOnlyCommits,
      includeCommitsMentionedByReflogs: scope.includeReflogCommits,
      showUpstreamOfFiltered: scope.showUpstreamOfFiltered,
      hiddenRemotes: msg.hiddenRemotes ?? []
    };
  }

  bridge.onMessage(
    "branchSearch",
    async (msg) => {
      let branches: BranchSearchEntry[] = [];
      let status: string | null = null;
      try {
        ({ branches } = await loadBranchSearchIndex(gitClient.getInstance(), graphHistory(msg)));
      } catch (error: unknown) {
        status = formatGitError(error);
      }
      bridge.post({
        command: "branchSearch",
        branches,
        token: msg.token,
        status
      });
    },
    { mutatesRepo: false }
  );

  // Where a commit the blame hover asked to locate sits in the graph's history
  // (#310). The same walk as the branch index above, for the same reason.
  bridge.onMessage(
    "commitLogDepth",
    async (msg) => {
      let logDepth: number | null = null;
      let status: string | null = null;
      try {
        logDepth = await findCommitLogDepth(gitClient.getInstance(), {
          ...graphHistory(msg),
          hash: msg.hash
        });
      } catch (error: unknown) {
        status = formatGitError(error);
      }
      bridge.post({
        command: "commitLogDepth",
        hash: msg.hash,
        logDepth,
        token: msg.token,
        status
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage("delegatedRan", (msg) => onDelegatedRan(msg.seq), { mutatesRepo: false });

  // A located commit the graph does not show (#310): said quietly, in a message
  // the user can ignore. The history leaving it out is no fault; a branch
  // filter Show All could not clear is something they can still act on.
  bridge.onMessage(
    "locateCommitNotInGraph",
    (msg) => {
      if (!isCommitHash(msg.hash)) return;
      const sha = abbrevCommit(msg.hash);
      if (msg.reason === "filterNotCleared") {
        prompts.showWarning(l10n.t("blame.locate.filterNotCleared", sha));
      } else {
        prompts.showInformation(l10n.t("blame.locate.notInGraph", sha));
      }
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "loadCommits",
    async (msg) => {
      // Read before the first await, as everything else here is: a
      // `saveRepoState` the webview sent ahead of this request has been
      // applied by now, and one it sends after must not leak into it.
      const scope = resolveScope(currentRepo!);
      bridge.post({
        command: "loadCommits",
        ...(await loadCommits(gitClient.getInstance(), {
          branchNames: msg.branchNames,
          maxCommits: msg.maxCommits,
          showRemoteBranches: resolveShowRemote(currentRepo!),
          dateType: config.dateType(),
          showUncommittedChanges: config.showUncommittedChanges(),
          // A per-repo override (from the column-header menu) wins over the setting.
          commitOrder: msg.commitOrder ?? config.commitOrder(),
          onlyFollowFirstParent: scope.onlyFollowFirstParent,
          showCommitsOnlyReferencedByTags: scope.showTagOnlyCommits,
          showRemoteHeads: scope.showRemoteHeads,
          includeCommitsMentionedByReflogs: scope.includeReflogCommits,
          showSignatureStatus: config.showSignatureStatus(),
          showStashes: scope.showStashes,
          useMailmap: config.useMailmap(),
          showUpstreamOfFiltered: scope.showUpstreamOfFiltered,
          hiddenRemotes: msg.hiddenRemotes ?? []
        })),
        // The walk the commits came from, read off the same resolved scope the
        // query was given (see the response type, #205).
        onlyFollowFirstParent: scope.onlyFollowFirstParent,
        // Echoed back, and this line is as deep as it ever goes — the query
        // above is not given it and would have nothing to do with it. Unlike
        // `loadBranches`, where `hard` bypasses the branch-facts coalescing
        // window and so is real work for the host, nothing about a commit load
        // changes with it: it is the webview's own flag riding home so the
        // response it belongs to can be told apart from the ones it does not
        // (see the request type). Deliberately after the spread, so a future
        // query that starts returning `hard` cannot quietly overwrite the echo.
        hard: msg.hard,
        // The other pure echo, and the one the webview drops stale answers by
        // (#84). Same placement, for the same reason.
        token: msg.token
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "loadBranches",
    async (msg) => {
      // The side-view reads the very same facts, so the two surfaces cannot
      // reach different verdicts — the filter resolution and seeding, the
      // exemptions and the merged classification all live in one place now
      // (ADR-0013). `hard` is the user asking for a real read, so it bypasses
      // the coalescing window.
      const facts = await branchFacts.facts(currentRepo!, { hard: msg.hard });
      bridge.post({
        command: "loadBranches",
        branches: [...facts.branches],
        head: facts.head,
        hard: msg.hard,
        // Echoed, not acted on: it names the navigation the webview was on when
        // it asked, which is how it recognises an answer it has moved on from
        // (#84).
        token: msg.token,
        isRepo: facts.isRepo,
        filter: facts.filter,
        // Only the merged half of `hidable` reaches the graph: inactivity is a
        // side-view noise-reduction concept, and the graph hides nothing.
        dimmedBranches: [...facts.merged.hidable],
        // Which other worktree holds a branch: its chip wears the worktree icon
        // (#508). A copy, so the facts snapshot is never what is sent away.
        checkedOutElsewhere: { ...facts.checkedOutElsewhere },
        // The candidate set does carry inactive branches, but purely to gate one
        // context-menu item — the graph still neither dims nor hides them
        // (ADR-0017).
        cleanupCandidates: resolveCleanupCandidates({
          branches: facts.branches,
          head: facts.head,
          defaultBranch: facts.defaultBranch,
          dates: facts.dates,
          merged: facts.merged,
          inactive: facts.inactive,
          checkedOutElsewhere: facts.checkedOutElsewhere,
          patterns: config.inactiveBranchAlwaysShow()
        }).candidates.map((c) => c.ref)
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "loadRemotes",
    async () => {
      bridge.post({
        command: "loadRemotes",
        ...(await loadRemotes(gitClient.getInstance()))
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "operationState",
    async () => {
      // Like loadBranches/loadCommits, this reads the gitClient's current repo
      // (switched by the selectRepo message), so msg.repo is unused here.
      bridge.post({
        command: "operationState",
        ...(await operationState(gitClient.getInstance()))
      });
    },
    { mutatesRepo: false }
  );

  // The merge editor's read of one conflicted file (#703). Like
  // operationState, it reads the gitClient's current repo; `msg.repo` scopes
  // the encoding setting.
  bridge.onMessage(
    "conflictSides",
    async (msg) => {
      let result: ConflictSides | null = null;
      try {
        result = await conflictSides(gitClient.getInstance(), msg.filePath, {
          codec: fileCodec(msg.repo),
          limit: FILE_TEXT_LIMIT
        });
      } catch (error: unknown) {
        logger.logError(`conflictSides ${msg.filePath}: ${formatGitError(error)}`);
      }
      bridge.post({ command: "conflictSides", filePath: msg.filePath, result });
    },
    { mutatesRepo: false }
  );

  // Writes the archive file — often into the watched working tree.
  bridge.onMessage(
    "createArchive",
    async (msg) => {
      let success = true;
      try {
        const safeRef = msg.ref.replace(/[^a-zA-Z0-9-_.]/g, "-");
        const outputPath = await prompts.pickSaveLocation({
          saveLabel: l10n.t("action.createArchive"),
          filters: { Archives: ["zip", "tar"] },
          defaultPath: `${msg.repo}/${safeRef}.zip`
        });
        // No path means the user cancelled — not an error.
        if (outputPath !== undefined) {
          await createArchive(gitClient.getInstance(), { ref: msg.ref, outputPath });
        }
      } catch {
        success = false;
      }
      bridge.post({ command: "createArchive", success });
    },
    { mutatesRepo: true }
  );

  // Writes the patch file — often into the watched working tree.
  bridge.onMessage(
    "exportPatch",
    async (msg) => {
      let success = true;
      try {
        const outputPath = await prompts.pickSaveLocation({
          saveLabel: l10n.t("action.exportPatch"),
          filters: { Patches: ["patch"] },
          defaultPath: `${msg.repo}/${abbrevCommit(msg.commitHash)}.patch`
        });
        // No path means the user cancelled — not an error.
        if (outputPath !== undefined) {
          await exportPatch(gitClient.getInstance(), { commitHash: msg.commitHash, outputPath });
        }
      } catch {
        success = false;
      }
      bridge.post({ command: "exportPatch", success });
    },
    { mutatesRepo: true }
  );

  /** Answers `null` rather than fail: the drawer then shows no author. */
  const postRepoIdentity = async (repo: string) => {
    let identity: RepoIdentity | null = null;
    try {
      identity = await repoIdentity(gitClientFor(repo));
    } catch (error: unknown) {
      logger.logError(`repoIdentity ${repo}: ${formatGitError(error)}`);
    }
    bridge.post({ command: "repoIdentity", repo, identity });
  };

  bridge.onMessage("repoIdentity", (msg) => postRepoIdentity(msg.repo), { mutatesRepo: false });

  // Bound to the repo the dialog was opened on, not the panel's current one.
  // It writes the config alone, which nothing on screen but the drawer shows.
  bridge.onMessage(
    "setRepoIdentity",
    async (msg) => {
      try {
        await setRepoIdentity(gitClientFor(msg.repo), msg.identity);
        void prompts.showInformation(l10n.t("userDetails.updated"));
      } catch (error: unknown) {
        void prompts.showError(`${l10n.t("userDetails.unableToSet")}: ${formatGitError(error)}`);
      }
      await postRepoIdentity(msg.repo);
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "tagDetails",
    async (msg) => {
      bridge.post({
        command: "tagDetails",
        ...(await tagDetails(gitClient.getInstance(), { tagName: msg.tagName }))
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "commitDetails",
    async (msg) => {
      bridge.post({
        command: "commitDetails",
        ...(await commitDetails(gitClient.getInstance(), {
          commitHash: msg.commitHash,
          useMailmap: config.useMailmap(),
          isStash: msg.isStash
        }))
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "compareCommits",
    async (msg) => {
      bridge.post({
        command: "compareCommits",
        hashes: msg.hashes,
        ...(await compareCommits(gitClient.getInstance(), { hashes: msg.hashes }))
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "branchRedundancy",
    async (msg) => {
      bridge.post({
        command: "branchRedundancy",
        branch: msg.branch,
        token: msg.token,
        result: await checkBranchRedundancy(gitClient.getInstance(), {
          branch: msg.branch,
          useMailmap: config.useMailmap(),
          dateType: config.dateType()
        })
      });
    },
    { mutatesRepo: false }
  );

  // Bumped by every cancel, and read between a scan's branches so the dialog's
  // Stop button lands without waiting for the whole scan. A generation rather
  // than a boolean so a cancel that arrives with no scan running cannot go on to
  // kill the next one.
  let cleanupScanGeneration = 0;

  bridge.onMessage(
    "branchCleanupOpen",
    async (msg) => {
      let fetchFailed = false;
      if (msg.fetch) {
        try {
          await fetchService.fetchAll(gitClient.getInstance());
        } catch {
          // Report it and answer anyway: a pre-fetch list the user knows is
          // pre-fetch beats an error dialog that leaves them with nothing.
          fetchFailed = true;
        }
      }
      // `hard` after a fetch because the refs just moved; also on a plain open,
      // where the user asked for this answer now.
      const built = await branchCleanup.build(msg.repo, { hard: true });
      bridge.post({
        command: "branchCleanupOpen",
        token: msg.token,
        payload: built.payload,
        fetchFailed
      });
    },
    { mutatesRepo: true }
  );

  bridge.onMessage(
    "branchCleanupScan",
    async (msg) => {
      const startedAt = cleanupScanGeneration;
      try {
        const { payload, cancelled } = await branchCleanup.scan(msg.repo, {
          isCancelled: () => cleanupScanGeneration !== startedAt,
          onProgress: (done, total) =>
            bridge.post({ command: "branchCleanupScanProgress", token: msg.token, done, total })
        });
        bridge.post({ command: "branchCleanupScan", token: msg.token, payload, cancelled });
      } catch (error: unknown) {
        // The dialog starts this by itself: it says so, rather than go on
        // showing a check that is no longer running.
        bridge.post({
          command: "branchCleanupScan",
          token: msg.token,
          payload: null,
          cancelled: false
        });
        throw error;
      }
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "branchCleanupScanCancel",
    () => {
      cleanupScanGeneration++;
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "redundancyCommitDetails",
    async (msg) => {
      bridge.post({
        command: "redundancyCommitDetails",
        commitHash: msg.commitHash,
        ...(await commitDetails(gitClient.getInstance(), {
          commitHash: msg.commitHash,
          useMailmap: config.useMailmap()
        }))
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "predictConflicts",
    async (msg) => {
      bridge.post({
        command: "predictConflicts",
        token: msg.token,
        ...(await predictConflicts(gitClient.getInstance(), {
          ours: msg.ours,
          theirs: msg.theirs
        }))
      });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "rebaseChildren",
    async (msg) => {
      bridge.post({
        command: "rebaseChildren",
        upstream: msg.upstream,
        tip: msg.tip,
        token: msg.token,
        result: await rebaseChildren(gitClient.getInstance(), {
          upstream: msg.upstream,
          tip: msg.tip
        })
      });
    },
    { mutatesRepo: false }
  );

  // --- Infrastructure handlers ---

  /** The looks at whether a repo is still watched, by repo, while one is
   *  under way: the graph's reloads of that repo meanwhile wait on it rather
   *  than each starting the watcher again. By repo, so a look that does not
   *  end for one repo neither holds up nor stands in for another's (#625). */
  const rewatching = new Map<string, Promise<void>>();
  bridge.onMessage(
    "selectRepo",
    (msg) => {
      if (msg.repo === currentRepo) {
        // A hidden panel's watcher was stopped on purpose, and stays stopped
        // until the panel is shown (#625): a refresh reaching a webview VS Code
        // keeps alive while hidden still reloads it, and sends this.
        if (panelHidden) return;
        // Its folder went away and came back, or the watch failed: watched
        // again, or changes made outside GING would refresh nothing (#523).
        // A watcher still watching it is left as it is. The graph sends this
        // before every reload: nothing here touches the disk on this thread.
        const repo = msg.repo;
        let look = rewatching.get(repo);
        if (look === undefined) {
          look = (async () => {
            try {
              if (!(await watcher.isWatching(repo)) && repo === currentRepo && !panelHidden) {
                await watcher.start(repo);
              }
            } finally {
              rewatching.delete(repo);
            }
          })();
          rewatching.set(repo, look);
        }
        return look;
      }
      // A falsy path is not a selection, and it is the one input that fails
      // *quietly*: simple-git treats an empty `baseDir` as absent and falls
      // back to `process.cwd()`, which reads as a repository whenever VS Code
      // was started from one (`code .`). Bound to it, the panel would draw an
      // unrelated repository's branches and history under an empty title, with
      // `isRepo: true` keeping every self-healing path from firing. Refused
      // here rather than at each sender, because this is the boundary the path
      // crosses into git.
      if (!msg.repo) return;
      // Bind the client first: it is the only step here that can fail, and it
      // fails synchronously — simple-git validates baseDir at construction, so
      // a repo deleted since it was last seen throws. Ordered the other way,
      // that throw left `currentRepo` already pointing at the dead repo while
      // `git` still pointed at the old one, and `loadBranches` reads
      // `currentRepo!` — so every later branch load aimed at the dead repo and
      // threw again, unhandled, with the webview's spinner never cleared.
      // Once setRepo returns, none of the remaining four steps can fail.
      try {
        gitClient.setRepo(msg.repo);
      } catch {
        // Ordering alone only moves the damage, it does not end it. Unhandled,
        // the throw leaves the host on the repo it already had while the
        // webview has committed to the new one — and the host then answers
        // `loadBranches` and `loadCommits` for the *old* repo, with a
        // navigation token that matches, so the guard passes and the old
        // repo's branches and history render under the new repo's title. Every
        // action dispatched from that graph runs against the old repo too. The
        // token cannot catch it: it counts navigations, and this is a
        // disagreement about which repository, which no counter encodes.
        //
        // So end it here. Drop the repo that is gone and re-seed the panel:
        // the webview finds it missing from the set and moves off it on its
        // own, which is the same route `checkReposExist` would have taken
        // later. Saying it out loud matters as much as the pruning — this line
        // is the only record that a repo the user picked was not there.
        logger.log(`Cannot open a repository that is gone, dropping it: ${msg.repo}`);
        repoSource.dropRepo(msg.repo);
        return;
      }
      currentRepo = msg.repo;
      extensionState.setLastActiveRepo(msg.repo);
      // Watched once the panel is shown, which reloads the graph (#625).
      if (!panelHidden) watcher.start(msg.repo);
      onSelectRepo(msg.repo);
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "loadRepos",
    async (msg) => {
      if (!msg.check || !(await repoSource.checkReposExist())) {
        bridge.post({
          command: "loadRepos",
          repos: repoSource.getRepos(),
          lastActiveRepo: repoSource.getBootRepo()
        });
      }
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "fetchAvatar",
    (msg) => {
      avatarManager.fetchAvatarImage(msg.email, msg.repo, msg.commits);
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "saveRepoState",
    (msg) => {
      repoSource.setRepoState(msg.repo, msg.state);
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "saveDialogMemory",
    (msg) => {
      extensionState.saveDialogMemory(msg.dialogKey, msg.values);
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "copyToClipboard",
    async (msg) => {
      bridge.post({
        command: "copyToClipboard",
        type: msg.type,
        success: await clipboard.writeText(msg.data).then(
          () => true,
          () => false
        )
      });
    },
    { mutatesRepo: false }
  );

  // Updates remote refs (and prunes) in .git.
  bridge.onMessage(
    "fetch",
    async () => {
      let status: string | null = null;
      try {
        await fetchService.fetchAll(gitClient.getInstance());
      } catch (e: unknown) {
        status = formatGitError(e);
      }
      bridge.post({ command: "fetch", status });
    },
    { mutatesRepo: true }
  );

  bridge.onMessage(
    "openTerminal",
    (msg) => {
      const name = msg.repo.split("/").findLast((s) => s !== "") ?? msg.repo;
      opener.openTerminal(msg.repo, `GING: ${name}`);
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "openExternalUrl",
    (msg) => {
      opener.openExternalUrl(msg.url);
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "createPullRequest",
    async (msg) => {
      // Build the provider's pre-filled PR-create URL from the remote and open it
      // externally. With no provider for the remote's host, the error offers the
      // one thing that fixes it — configuring that very host — rather than
      // leaving the user to find the setting.
      const remoteUrl = await getRemoteUrl(gitClient.getInstance(), msg.remote);
      const remote = remoteUrl === "" ? null : remoteUrl;
      const url = pullRequestCreateUrl(remote, msg.branchName, config.pullRequestProviders());
      if (url !== null) {
        opener.openExternalUrl(url);
        return;
      }
      const host = parseRemoteUrl(remote)?.host ?? null;
      const configure = l10n.t("pullRequest.configureProvider");
      const message =
        host !== null
          ? l10n.t("pullRequest.noProviderForHost", host)
          : l10n.t("pullRequest.unsupported");
      const choice = await prompts.showError(message, ...(host !== null ? [configure] : []));
      if (host !== null && choice === configure) configurePullRequestProvider(host);
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "openScmView",
    () => {
      openScmView();
    },
    { mutatesRepo: false }
  );

  // The graph's filter chip clears the filter through the host's Show All, the
  // very thing the Branches side-view's title button runs. Writing the filter
  // instead would only do half the job — the tree's visual selection would stay
  // highlighted while the graph showed everything.
  // Acknowledged once Show All has run, or failed to (see `acknowledgeShowAll`):
  // a locate waiting on it (#310) can then tell "Show All moved nothing" from
  // "its filter is on the way".
  bridge.onMessage(
    "clearBranchFilter",
    ({ repo }) =>
      acknowledgeShowAll(
        () => showAllBranches(repo),
        (msg) => bridge.post(msg)
      ),
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "openMergeEditor",
    (msg) => {
      opener.openMergeEditor(msg.repo, msg.filePath);
    },
    { mutatesRepo: false }
  );

  // Resolve a file's current working-tree path: if it no longer exists at
  // `filePath` and was renamed since `commitHash`, follow the rename.
  async function resolveWorkingFilePath(
    repo: string,
    filePath: string,
    commitHash: string | undefined
  ): Promise<string> {
    if (commitHash === undefined || fs.existsSync(`${repo}/${filePath}`)) return filePath;
    const renamed = await getNewPathOfRenamedFile(gitClient.getInstance(), commitHash, filePath);
    return renamed ?? filePath;
  }

  bridge.onMessage(
    "openFile",
    async (msg) => {
      let success = true;
      try {
        const filePath = await resolveWorkingFilePath(msg.repo, msg.filePath, msg.commitHash);
        await opener.openFile(`${msg.repo}/${filePath}`);
      } catch {
        success = false;
      }
      bridge.post({ command: "openFile", success });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "viewDiffWithWorking",
    async (msg) => {
      let success = true;
      try {
        const workingFilePath = await resolveWorkingFilePath(
          msg.repo,
          msg.filePath,
          msg.commitHash
        );
        const components = workingFilePath.split("/");
        const title =
          components[components.length - 1] +
          " (" +
          abbrevCommit(msg.commitHash) +
          l10n.t("diff.workingTreeSep") +
          ")";
        await opener.diffWithWorking(
          {
            repo: msg.repo,
            filePath: msg.filePath,
            commit: fileChangeRevision(msg.commitHash, msg.origin)
          },
          `${msg.repo}/${workingFilePath}`,
          title
        );
      } catch {
        success = false;
      }
      bridge.post({ command: "viewDiffWithWorking", success });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "viewFileAtRevision",
    async (msg) => {
      let success = true;
      try {
        // The file's content as of the given commit, read-only.
        await opener.openFileAtRevision({
          repo: msg.repo,
          filePath: msg.filePath,
          commit: fileChangeRevision(msg.commitHash, msg.origin)
        });
      } catch {
        success = false;
      }
      bridge.post({ command: "viewFileAtRevision", success });
    },
    { mutatesRepo: false }
  );

  bridge.onMessage(
    "viewDiff",
    async (msg) => {
      bridge.post({
        command: "viewDiff",
        success: await opener.openCommitDiff({
          repo: msg.repo,
          commitHash: msg.commitHash,
          oldFilePath: msg.oldFilePath,
          newFilePath: msg.newFilePath,
          type: msg.type,
          fromHash: msg.fromHash,
          origin: msg.origin
        })
      });
    },
    { mutatesRepo: false }
  );

  // The webview's failures have nowhere else to go: it has no log of its own
  // (the host's is the Output Channel, in VS Code), and its console is behind
  // "Developer: Open Webview Developer Tools", which no bug report ever comes
  // from (ADR-0016).
  const reportWebviewError = createWebviewErrorSink({
    log: (line) => logger.logError(line),
    notify: async () => {
      const choice = await prompts.showError(
        l10n.t("error.webviewFailed"),
        l10n.t("error.showLog")
      );
      if (choice !== undefined) logger.reveal();
    }
  });
  bridge.onMessage("reportError", (msg) => reportWebviewError(msg.report), { mutatesRepo: false });

  return {
    onPanelShown: () => {
      panelHidden = false;
      currentRepo = null;
    },
    /** The host hid the panel and stopped its watcher (VS Code, a panel kept
     *  alive while hidden): nothing here starts it again until `onPanelShown`
     *  (#625). */
    onPanelHidden: () => {
      panelHidden = true;
    },
    dispose: () => filterSub.dispose()
  };
}
