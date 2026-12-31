import type { GitFileChangeOrigin, GitResetMode } from "./git.types";
import type { ConflictStages, SaveMergeFailure } from "./mergeEditor.types";

export type GitCommandStatus = string | null;

/**
 * The stash a stash action is about. `selector` (`stash@{n}`) is what git
 * takes, but it is a position on the stack, not a name: every `git stash push`
 * — the terminal, the SCM view, a `pull --autostash` — renumbers what is below
 * the top, so the number a caller read can name another stash by the time git
 * runs. The request therefore also carries `expectedHash`, the commit SHA the
 * caller saw at that position, in full — `%H`, the form `rev-parse` prints.
 * Required, so no caller can send a selector alone.
 *
 * The two play different roles. The SHA is the stash's identity: what git
 * acts on and what is compared. The number is the scope of consent: once
 * `selector` no longer resolves to `expectedHash`, the action is refused.
 *
 * Two checks stand on it. The graph re-reads its loaded stash at consent
 * (`forStash`), answering with no round trip; the host re-resolves the
 * selector just before git runs and refuses with `StashMovedError`, touching
 * nothing, which covers what the graph has not reloaded for and callers with
 * no graph at all. Both refuse rather than redirect to wherever the hash sits
 * now: the number is what the user was shown and agreed to. How much of the
 * window between the host check and git is left differs per action — see
 * `verifyStashSelector`.
 */
type StashTarget = { selector: string; expectedHash: string };

type ActionPayloads = {
  addTag: {
    tagName: string;
    commitHash: string;
    lightweight: boolean;
    message: string;
    pushToRemote: string | null;
    force: boolean;
  };
  checkoutBranch: { branchName: string; remoteBranch: string | null; force: boolean };
  /** Check out an existing local branch, then `git pull <remote> <branchOnRemote>`
   *  into it — merging or rebasing as the user's `pull.rebase` decides. */
  checkoutAndPullBranch: { branchName: string; remote: string; branchOnRemote: string };
  checkoutCommit: { commitHash: string };
  cherrypickCommit: {
    commitHash: string;
    parentIndex: number;
    noCommit: boolean;
    recordOrigin: boolean;
  };
  createBranch: { commitHash: string; branchName: string; checkout: boolean; force: boolean };
  dropCommit: { commitHash: string };
  resetFileToRevision: {
    commitHash: string;
    filePath: string;
    /** The CDV file change's `origin`, handed back as the CDV got it: where in
     *  the stash the file is restored from (see `fileChangeRevision`). */
    origin?: GitFileChangeOrigin;
  };
  applyStash: StashTarget & { reinstateIndex: boolean };
  popStash: StashTarget & { reinstateIndex: boolean };
  dropStash: StashTarget;
  renameStash: StashTarget & { message: string };
  fastForwardBranch: { branchName: string };
  resetUncommittedChanges: Record<never, never>;
  cleanUntrackedFiles: Record<never, never>;
  continueOperation: Record<never, never>;
  abortOperation: Record<never, never>;
  markResolved: { filePath: string };
  /** The merge editor's save (#703): write `text` as the unmerged `filePath`,
   *  repository-relative, and mark it resolved — unless it is no longer
   *  unmerged, or a stage is no longer the blob in `expectedStages`, the ones
   *  the editor read (`conflictSides`). Then nothing is written. */
  saveMergeResult: { filePath: string; text: string; expectedStages: ConflictStages };
  deleteBranch: { branchName: string; forceDelete: boolean; deleteOnRemotes: boolean };
  deleteRemoteBranch: { branchName: string; remote: string };
  deleteTag: { tagName: string; deleteOnRemote: string | null };
  fetchIntoLocalBranch: {
    remote: string;
    remoteBranch: string;
    localBranch: string;
    force: boolean;
  };
  mergeBranch: { branchName: string; createNewCommit: boolean; squash: boolean; noCommit: boolean };
  /** Which git command moves it is decided by the host, off HEAD — see `moveBranch`. */
  moveBranch: { branchName: string; commitHash: string };
  mergeCommit: { commitHash: string; createNewCommit: boolean; squash: boolean; noCommit: boolean };
  pullBranch: { branchName: string; remote: string };
  pushBranch: {
    branchName: string;
    /** One or more remotes to push to. */
    remotes: string[];
    forceMode: "normal" | "force" | "forceWithLease";
    /** The branch to create or update on the remote, when it is not
     *  `branchName` itself: the Push dialog's advanced options (#303). Absent,
     *  the push is `git push <remote> <branchName>` exactly as before. Only ever
     *  given with a single remote, and never by the batch push. */
    targetBranch?: string;
  };
  pushTag: { tagName: string; remotes: string[] };
  rebaseOn: { obj: string };
  rebaseOnto: { newBase: string; upstream: string; tip: string };
  /** A chosen subset of `upstream..tip`, replayed via an interactive rebase
   *  whose todo the extension writes. `tip` is null when the range ends at the
   *  checked-out HEAD, which is git's own default for the argument. */
  rebaseInteractive: { newBase: string; upstream: string; tip: string | null; todo: string };
  /**
   * `upstream..tip` replayed onto `newBase` as the user ticked it, carrying the
   * chosen **子分支** along in the same interactive rebase (ADR-0038). The
   * backend writes the todo: the child branches' commits are usually outside
   * the loaded commit window.
   *
   * `picks` is the parent's replay list, oldest first. Each child names the
   * commit the user saw it at; the backend asks again just before running and
   * refuses, touching nothing, when any of them moved or can no longer be
   * carried (ADR-0019).
   */
  rebaseWithChildren: {
    newBase: string;
    upstream: string;
    /** As in `rebaseInteractive`: null when the range ends at a detached HEAD. */
    tip: string | null;
    picks: { hash: string; message: string; keep: boolean }[];
    children: { name: string; expectedTip: string }[];
  };
  renameBranch: { oldName: string; newName: string };
  resetToCommit: { commitHash: string; resetMode: GitResetMode };
  revertCommit: { commitHash: string; parentIndex: number };
};

/** What became of one ref in a batch action. `status` is null on success and a
 *  formatted git error otherwise — the same shape a single action reports, just
 *  one per ref. */
export type BatchRefResult = { ref: string; status: GitCommandStatus };

/** How far one ref of a batch under way is: started, or over and how. */
export type BatchRefState = "running" | "done" | "failed";

/** A batch delete result, plus the classifications the host can make more
 *  reliably than the webview: `notFullyMerged` is read off the *raw* git error,
 *  before `formatGitError` narrows it to its first line, and
 *  `checkedOutElsewhere` off the worktree list read after the refusal — what a
 *  single delete reports beside its status, one per ref. */
export type BatchDeleteResult = BatchRefResult &
  BranchCheckedOutElsewhereFacts & { notFullyMerged: boolean };

/** A batch push result, plus the facts a single push reports alongside its
 *  status (`ActionResponseExtras["pushBranch"]`), read off the raw git error
 *  the same way. A batch pushes each branch under its own name, so it never
 *  reports a refusal for a target of another name (#311). */
export type BatchPushResult = BatchRefResult &
  Omit<ActionResponseExtras["pushBranch"], "leaseRefusedForNamedTarget">;

/**
 * Batch actions. Unlike the actions above, each ref succeeds or fails on its
 * own, so the response carries one result per ref instead of a single status —
 * a batch that stopped at the first failure would leave the user with a
 * half-done job and no way to tell where it stopped.
 */
type BatchActionPayloads = {
  deleteBranches: {
    request: {
      /** Branch-list-format refs (`main`, `remotes/origin/main`). Local and
       *  remote-tracking refs arrive mixed and are split by the action, which
       *  is also where the `deleteOnRemotes` overlap is de-duplicated. */
      refs: string[];
      forceDelete: boolean;
      deleteOnRemotes: boolean;
    };
    response: { results: BatchDeleteResult[] };
  };
  pushBranches: {
    request: {
      branchNames: string[];
      remotes: string[];
      forceMode: "normal" | "force" | "forceWithLease";
    };
    response: { results: BatchPushResult[] };
  };
  fastForwardBranches: {
    request: { branchNames: string[] };
    response: { results: BatchRefResult[] };
  };
};

export type BatchActionRequest = {
  [K in keyof BatchActionPayloads]: {
    command: K;
    repo: string;
  } & BatchActionPayloads[K]["request"];
}[keyof BatchActionPayloads];

export type BatchActionResponse = {
  [K in keyof BatchActionPayloads]: { command: K } & BatchActionPayloads[K]["response"];
}[keyof BatchActionPayloads];

export type BatchActionPayload<T extends keyof BatchActionPayloads> =
  BatchActionPayloads[T]["request"];

/** What one ref of batch action `T` reports — `BatchDeleteResult` for a delete,
 *  and so on — read off the response above rather than restated, so a flag an
 *  action's results carry is a flag its readers see. */
export type BatchResultOf<T extends keyof BatchActionPayloads> =
  BatchActionPayloads[T]["response"]["results"][number];

/**
 * Fields an action's response carries on top of `status`. Reserved for facts
 * the host can establish and the webview cannot: `status` has been narrowed to
 * a single line by `formatGitError` before it crosses the bridge, so anything
 * that has to be read off git's full output must be classified host-side and
 * sent as its own field.
 */
type ActionResponseExtras = {
  applyStash: StashApplyFacts;
  popStash: StashApplyFacts;
  dropStash: StashRefusalFacts;
  renameStash: StashRefusalFacts;
  createBranch: BranchCheckedOutElsewhereFacts;
  checkoutBranch: BranchCheckedOutElsewhereFacts;
  checkoutAndPullBranch: BranchCheckedOutElsewhereFacts;
  moveBranch: BranchCheckedOutElsewhereFacts;
  saveMergeResult: {
    /** Why the save did not go through, judged by the unmerged paths before
     *  and after it (ADR-0030), or null when it did — or failed in a way that
     *  judgement could not read, which `status` then says. */
    saveMergeFailure: SaveMergeFailure | null;
  };
  deleteBranch: BranchCheckedOutElsewhereFacts & {
    /** git refused the delete only because the branch is not fully merged, so
     *  the webview can offer a force delete. See `isNotFullyMergedError`. */
    notFullyMerged: boolean;
  };
  pushBranch: {
    /** git refused a force-with-lease push because the remote tip is not
     *  integrated into the local branch. A fact, not a claim that the remote
     *  has new commits — see `isRemoteUpdatedSinceCheckoutError`. */
    remoteUpdatedSinceCheckout: boolean;
    /** That refusal was for a named target: a remote branch other than the
     *  pushed branch's own name (#303). git's integration check then reads
     *  the reflog of a local branch named like the target, usually absent, so
     *  no pull or rebase of the pushed branch can clear it: Force overwrites
     *  (#311). Implies `remoteUpdatedSinceCheckout` — see
     *  `leaseRefusedForNamedTarget`. */
    leaseRefusedForNamedTarget: boolean;
    /** The tracking refs (`<remote>/<branch>`) git refused a force-with-lease
     *  push for with "(stale info)": missing locally, or out of date. One per
     *  remote refused that way, and empty for any other outcome — see
     *  `staleLeaseInfoRefs`. */
    staleInfoRefs: string[];
  };
};

/** A branch action git refused while another worktree has the branch checked
 *  out. Judged from the worktree list read after the failure, not from git's
 *  words (ADR-0030), and only then: a run that went through reads nothing. */
export type BranchCheckedOutElsewhere = {
  /** The other worktree's path, as git lists it. */
  worktreePath: string;
};

/** What checkout, move, delete and a forced create report beside their
 *  status. */
export type BranchCheckedOutElsewhereFacts = {
  /** The failure came while another worktree has the branch checked out, or
   *  null for any other outcome. */
  checkedOutElsewhere: BranchCheckedOutElsewhere | null;
};

/** What a stash action reports beside its status. */
export type StashRefusalFacts = {
  /** The selector refused because it no longer resolved to `expectedHash`
   *  (`StashMovedError`), or null for any other outcome. Carried so the
   *  refusal can name the selector the user agreed to. */
  movedSelector: string | null;
};

/**
 * Why an apply or pop did not go through, judged from the unmerged paths
 * before and after it (ADR-0030):
 *
 * - `unmergedBefore`: some were there already, so no stash command ran; read
 *   afterwards, they would pass for a conflict the stash caused.
 * - `conflicted`: the run left some. git keeps the stash then, pop included;
 *   `keptAs` is where it is listed now, or null when it no longer is.
 * - `unchanged`: the run failed and left none, read as "nothing changed". A
 *   pop whose apply landed but whose drop failed reads this way too.
 */
export type StashApplyFailure =
  | { kind: "unmergedBefore" }
  | { kind: "conflicted"; keptAs: string | null }
  | { kind: "unchanged" };

/** What an apply or pop reports beside its status. */
export type StashApplyFacts = StashRefusalFacts & {
  /** Why it did not go through, or null when it did — or was refused as
   *  moved, or failed in a way the judgement could not read. */
  applyFailure: StashApplyFailure | null;
};

/** The extra response fields action `T` carries — `never` for the actions that
 *  report nothing beyond `status`, which is most of them. */
export type ActionResponseExtra<T> = T extends keyof ActionResponseExtras
  ? ActionResponseExtras[T]
  : never;

export type ActionRequest = {
  [K in keyof ActionPayloads]: { command: K; repo: string } & ActionPayloads[K];
}[keyof ActionPayloads];

export type ActionResponse = {
  [K in keyof ActionPayloads]: {
    command: K;
    status: GitCommandStatus;
  } & (K extends keyof ActionResponseExtras ? ActionResponseExtras[K] : unknown);
}[keyof ActionPayloads];

export type ActionPayload<T extends keyof ActionPayloads> = ActionPayloads[T];
