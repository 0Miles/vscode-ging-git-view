import type {
  BranchSearchEntry,
  BranchRedundancy,
  ChildRebaseProgress,
  CommitOrdering,
  GitCommitDetails,
  GitCommitNode,
  GitOperation,
  GitTagDetails,
  RepoIdentity,
  SelectionDiff
} from "./git.types";
import type { ConflictSides } from "./mergeEditor.types";

/** A child branch of a rebase (#194) that can move with it: a local branch,
 *  other than the one being rebased, whose fork point lies in the replayed
 *  range `<upstream>..<tip>`. */
export type RebaseChild = {
  /** Short branch name, without `refs/heads/`. */
  name: string;
  /** The commit the branch points at, as read — what the move compares
   *  against before it runs (ADR-0019). */
  tip: string;
  /** `git merge-base <name> <tip>`: the commit in the replayed range the
   *  branch grew from. On the range's first-parent chain. */
  forkPoint: string;
  /** How many commits the branch would replay itself: its commits outside
   *  `<tip>`, less those its `parent` already carries. 0 for a branch that
   *  points at a commit of the range or at its parent's tip. */
  ownCommits: number;
  /** The child branch this one grows from when nested (A ← B: B's parent is
   *  A); null when it grows straight from the rebased branch's commits. Only
   *  ever another entry of `children`: a skipped branch is no one's parent,
   *  so a branch on top of one carries its commits in `ownCommits`. */
  parent: string | null;
};

/** Why a child branch stays where it is:
 *  - `checkedOutElsewhere`: another worktree has it checked out, and git
 *    moves no branch checked out elsewhere.
 *  - `squashedMergeSide`: its fork point is reached only through a later
 *    parent of a merge in the range — a side the rebase flattens.
 *  - `containsMerge`: its own commits include a merge, which a rebase that
 *    does not keep merges cannot replay. */
export type RebaseChildSkipReason = "checkedOutElsewhere" | "squashedMergeSide" | "containsMerge";

/** A child branch that will not be moved, and why. When more than one reason
 *  holds, the first in `RebaseChildSkipReason`'s order is given. */
export type SkippedRebaseChild = {
  name: string;
  tip: string;
  reason: RebaseChildSkipReason;
};

/** The child branches of rebasing `<upstream>..<tip>`. */
export type RebaseChildren = {
  /** Whether this git can move them: git 2.38+, for the todo's `update-ref`.
   *  The branches are listed either way, so the dialog can say what an older
   *  git leaves behind. */
  supported: boolean;
  /** Ordered so that a branch's parent always comes before it. */
  children: RebaseChild[];
  /** By name. */
  skipped: SkippedRebaseChild[];
};

type QueryPayloads = {
  commitDetails: {
    request: { repo: string; commitHash: string; isStash?: boolean };
    response: { commitDetails: GitCommitDetails | null };
  };
  /** The in-progress git operation (merge/rebase/cherry-pick/revert) and its
   *  unresolved conflict files, for the conflict-resolution banner. A rebase
   *  whose todo moves child branches with `update-ref` also says how far it
   *  has got (#702); any other answer has no `childRebase`. */
  operationState: {
    request: { repo: string };
    response: {
      operation: GitOperation | null;
      conflictedFiles: string[];
      childRebase?: ChildRebaseProgress;
    };
  };
  /** An unmerged file as the merge editor reads it (#703): its sides, the
   *  working tree's file and the merge's blocks, or why the editor cannot
   *  take it. The answer echoes `filePath`; `result` is null when git failed. */
  conflictSides: {
    request: { repo: string; filePath: string };
    response: { filePath: string; result: ConflictSides | null };
  };
  /** The diff of a selection of commits (#553), in any order. The answer
   *  echoes the request's `hashes`, so the webview can tell whether it is still
   *  the selection on screen. `result` is null when git failed for any reason
   *  `SelectionDiff` has no answer of its own for. */
  compareCommits: {
    request: { repo: string; hashes: string[] };
    response: { hashes: string[]; result: SelectionDiff | null };
  };
  /** Files predicted to conflict if `theirs` is merged into `ours`. `token`
   *  correlates the response with the dialog that requested it (the messaging
   *  is command-keyed, not request-id'd). */
  predictConflicts: {
    request: { repo: string; ours: string; theirs: string; token: number };
    response: { ok: boolean; conflictFiles: string[]; token: number };
  };
  /** The child branches of rebasing `<upstream>..<tip>` (#194, #701), and
   *  whether this git can move them with it. `tip` is the rebased branch's
   *  name (or `HEAD`), which is how that branch is kept out of its own
   *  children; a raw hash leaves none out. `upstream` and `tip` are echoed
   *  back and `token` correlates the answer with the dialog that asked (the
   *  messaging is command-keyed, not request-id'd). `result` is null when git
   *  could not answer — a ref that does not resolve, or a failed read. */
  rebaseChildren: {
    request: { repo: string; upstream: string; tip: string; token: number };
    response: { upstream: string; tip: string; result: RebaseChildren | null; token: number };
  };
  /** Whether `branch` still has anything to contribute to the default branch.
   *  On-demand only — the always-on `dimmedBranches` signal is ancestry-only
   *  and deliberately blind to squash and rebase merges (ADR-0002, ADR-0006).
   *  The branch is echoed back so the dialog can name what it answered about,
   *  and `token` correlates the answer with the request that asked for it (the
   *  messaging is command-keyed, not request-id'd). */
  branchRedundancy: {
    request: { repo: string; branch: string; token: number };
    response: { branch: string; result: BranchRedundancy; token: number };
  };
  /** Full details for one commit expanded in the redundancy dialog. Its own
   *  command rather than a reuse of `commitDetails`: that response is bound to
   *  the graph's expanded row, which drops anything it didn't ask for. */
  redundancyCommitDetails: {
    request: { repo: string; commitHash: string };
    response: { commitHash: string; commitDetails: GitCommitDetails | null };
  };
  loadBranches: {
    /** No `showRemoteBranches`: the host resolves it per repo. The webview's
     *  copy is a one-way echo of that state and could only ever be staler,
     *  which is one of the two surfaces' disagreements ADR-0013 removes. */
    request: {
      hard: boolean;
      /** Which navigation this request belongs to. The host reads it exactly
       *  once, to copy it onto the response: it is the webview's own counter,
       *  bumped whenever the user changes *which* commits belong on screen
       *  (repo, remote-branch visibility, branch filter). A navigation
       *  abandons the loads already out rather than waiting for them, so two
       *  answers to two different questions can be in the air at once and the
       *  messaging is command-keyed, not request-id'd — without this the
       *  webview would draw the abandoned one over the repo it moved to (#84). */
      token: number;
    };
    response: {
      branches: string[];
      head: string | null;
      hard: boolean;
      isRepo: boolean;
      /** Verbatim echo of the request's `token`; carries no host knowledge. */
      token: number;
      /** Refs the graph should render dimmed, in branch-list format: merged
       *  into the default branch and not exempt — i.e. exactly the branches the
       *  side-view's "hide merged" toggle would remove. The exemptions are
       *  applied on the host so the two surfaces can't disagree (ADR-0003). The
       *  graph dims these; it never hides them. */
      dimmedBranches?: string[];
      /** Refs the cleanup dialog would propose, in branch-list format. A
       *  different set from `dimmedBranches` — the exemptions differ by the
       *  branch filter, and this one includes inactive branches, which the graph
       *  otherwise knows nothing about. It changes no rendering whatsoever: its
       *  only job is to decide which refs offer the cleanup menu item
       *  (ADR-0017). */
      cleanupCandidates?: string[];
      /** Local branch → the path of the other worktree that has it checked
       *  out; never this worktree's own head. The graph draws such a branch's
       *  chip with the worktree icon and names the path in its tooltip (#508). */
      checkedOutElsewhere?: Record<string, string>;
      /** The branch filter resolved by the host (the side-view's per-repo
       *  selection, or the configured default). Empty = show all. */
      filter: string[];
    };
  };
  loadRemotes: {
    request: Record<never, never>;
    response: { remotes: string[]; pushDefault: string | null };
  };
  branchSearch: {
    request: {
      repo: string;
      branchNames: string[];
      commitOrder?: CommitOrdering;
      hiddenRemotes?: string[];
      token: number;
    };
    response: { branches: BranchSearchEntry[]; token: number; status: string | null };
  };
  /** Where a commit asked to be located (#310) sits in the history the graph
   *  loads — the same walk as `branchSearch`, so its answer is on the ruler
   *  `maxCommits` is measured on. `logDepth` is null when that history leaves
   *  the commit out. `token` correlates the answer with the request (the
   *  messaging is command-keyed, not request-id'd). */
  commitLogDepth: {
    request: {
      repo: string;
      hash: string;
      branchNames: string[];
      commitOrder?: CommitOrdering;
      hiddenRemotes?: string[];
      token: number;
    };
    response: { hash: string; logDepth: number | null; token: number; status: string | null };
  };
  /** Who git records in `repo`'s new commits; null when it could not be read. */
  repoIdentity: {
    request: { repo: string };
    response: { repo: string; identity: RepoIdentity | null };
  };
  tagDetails: {
    request: { repo: string; tagName: string };
    response: { details: GitTagDetails | null };
  };
  loadCommits: {
    request: {
      repo: string;
      /** Branch refs to show commits from. A single `""` means all
       *  branches; entries may be branch names or `glob:<pattern>` markers. */
      branchNames: string[];
      maxCommits: number;
      /** The webview's own flag, and the host reads it exactly once — to copy
       *  it onto the response. It changes nothing about which commits are read,
       *  which is what separates it from the identically named field on
       *  `loadBranches`, where the host acts on it. Its only reader is the
       *  webview's "same content, skip the redraw" short-circuit, which a hard
       *  refresh has to defeat: same commits, but the user asked to see the
       *  reload happen. Messaging here is command-keyed rather than
       *  request-id'd, so a flag that has to stay pinned to its own response
       *  rides the round trip rather than being remembered locally. Only one
       *  commit load is ever in flight (ADR-0019), so remembering it locally
       *  would work too — the round trip is what the protocol already gives us,
       *  not the only thing that could pin it. */
      hard: boolean;
      /** Which navigation this request belongs to; see the `loadBranches`
       *  request field. */
      token: number;
      commitOrder?: CommitOrdering;
      /** Remote names whose branches are hidden. */
      hiddenRemotes?: string[];
    };
    response: {
      commits: GitCommitNode[];
      head: string | null;
      moreCommitsAvailable: boolean;
      /** Whether these commits came from a `--first-parent` walk — the repo's
       *  resolved `onlyFollowFirstParent`. Their `parentHashes` still list
       *  every parent, so only this says that a merge's later parents were
       *  not walked; when it is set the graph draws no line off the bottom
       *  edge for a later parent that was not loaded (#205). It rides with the commits, rather than the webview
       *  resolving the setting itself, so the drawing and the walk come from
       *  one resolution. Absent reads as false. */
      onlyFollowFirstParent?: boolean;
      /** Verbatim echo of the request's `hard`; carries no host knowledge. */
      hard: boolean;
      /** Verbatim echo of the request's `token`; carries no host knowledge. */
      token: number;
    };
  };
};

export type QueryRequest = {
  [K in keyof QueryPayloads]: { command: K } & QueryPayloads[K]["request"];
}[keyof QueryPayloads];

export type QueryResponse = {
  [K in keyof QueryPayloads]: { command: K } & QueryPayloads[K]["response"];
}[keyof QueryPayloads];

export type QueryResult<T extends keyof QueryPayloads> = QueryPayloads[T]["response"];
