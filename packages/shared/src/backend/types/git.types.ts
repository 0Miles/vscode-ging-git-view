/* Git Data Model Types */

export type GitRef = {
  hash: string;
  name: string;
  type: "head" | "tag" | "remote" | "stash";
};

export type GitRefData = {
  head: string | null;
  refs: GitRef[];
};

export type GitCommitNode = {
  hash: string;
  parentHashes: string[];
  author: string;
  email: string;
  date: number;
  message: string;
  refs: GitRef[];
  /** git's `%G?` signature status (G/B/U/X/Y/R/E); "" or omitted when not requested. */
  signatureStatus?: string;
  /** Set on a row `loadCommits` spliced in that is not a `git log` entry — a
   *  stash placed by date. Absent on every `git log` entry, including a stash
   *  that `--reflog` already brought in as one: that row wears the stash ref
   *  but still counts on the `git log` ruler (see `buildFindMatches`, #105). */
  spliced?: true;
};

/** A branch head placed in the unbounded commit history for Find navigation. */
export type BranchSearchEntry = {
  /** Canonical ref used as branch identity across refreshes. */
  ref: string;
  /** Display ref (`main`, `origin/main`). */
  name: string;
  hash: string;
  /** Zero-based position in `git log` — counted straight off the bare
   *  `git log --format=%H` this index is built from, which has no working-tree
   *  entry and no stash rows spliced in. It is deliberately **not** a graph
   *  row: the graph splices stash rows in among the commits, so a row index
   *  runs ahead of this by the stash rows sitting above it, and
   *  `buildFindMatches` converts between the two (see
   *  `packages/webview/tests/find.test.ts`).
   *
   *  "No stash rows spliced in" is about the splice, not about the commits:
   *  with `includeCommitsMentionedByReflogs` on, `--reflog` reaches
   *  `refs/stash`'s own reflog, so a stash's commit can appear in this log as
   *  an ordinary entry. `loadCommits` then labels that entry instead of
   *  splicing a second row, and marks only the rows it does splice
   *  ({@link GitCommitNode.spliced}), so the conversion counts each stash once
   *  (#105).
   *
   *  What makes that conversion sound is that this log is scoped and ordered by
   *  the same two helpers as the graph's own (`gitLogScopeArgs` /
   *  `gitLogTraversalArgs`), so both walk the same entries in the same order —
   *  and this is the ruler `--max-count` is measured on, which is why
   *  `planFindLoad` sizes its window off it. Naming rule across Find: `depth`
   *  is a graph row, `logDepth` is this. */
  logDepth: number;
};

export type GitLogEntry = {
  hash: string;
  parentHashes: string[];
  author: string;
  email: string;
  date: number;
  message: string;
  signatureStatus?: string;
};

export type GitFileChange = {
  oldFilePath: string;
  newFilePath: string;
  type: GitFileChangeType;
  additions: number | null;
  deletions: number | null;
  /** Where in the stash the file's contents are kept, when not in the commit
   *  itself (see `GitFileChangeOrigin`). */
  origin?: GitFileChangeOrigin;
};

/** Where a file change's contents are kept within a stash, when not in its
 *  commit's tree — nothing to do with a git remote such as `origin`, despite
 *  the field's name. `untracked`: a stash's untracked file, which `git stash
 *  push --include-untracked` keeps in a commit of its own beside the stash.
 *  Which revision that is, is the host's to say (`fileChangeRevision`); the
 *  webview only hands this back. */
export type GitFileChangeOrigin = "untracked";

export type GitCommitDetails = {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  committer: string;
  committerEmail: string;
  authorDate: number;
  commitDate: number;
  body: string;
  fileChanges: GitFileChange[];
};

/** What the Commit Details View shows for a selection of two or more commits
 *  (#553, ADR-0037): the diff of the selection itself, not of the two ends.
 *
 *  The selection's outer commits are read off ancestry: `L`, the one every
 *  other selected commit descends from, and `T`, the one every other selected
 *  commit is an ancestor of. `base` is `L^` — `L`'s first parent, or the empty
 *  tree when `L` is a root commit — so both ends are in the diff.
 *
 *  - `range`: the selection is exactly what `L^..T` lists, and the diff is
 *    `diff-tree base T`; `tip` is `T`, a real commit.
 *  - `holes`: there are outer commits but the selection skips some of what lies
 *    between them. Each selected commit is applied onto `L^` in ancestry
 *    order, and the diff is from `base` to the result; `tip` is the last of the
 *    temporary commits the application wrote, which no ref points at.
 *    `fileChanges` leaves out every file in `conflicts`: a file a selected
 *    commit could not be applied to without a skipped one, listed with the
 *    selected commits that changed it, to be shown one commit at a time.
 *  - `noOuter`: no single `L` or `T` — commits on two unrelated lines of
 *    history, say — so there is no diff to show.
 *  - `unsupported`: a selection with holes needs `merge-tree --merge-base`,
 *    git 2.40 or later, and this git could not run it. */
export type SelectionDiff =
  | { kind: "range"; base: string; tip: string; fileChanges: GitFileChange[] }
  | {
      kind: "holes";
      base: string;
      tip: string;
      fileChanges: GitFileChange[];
      conflicts: SelectionConflict[];
    }
  | { kind: "noOuter" }
  | { kind: "unsupported" };

/** A file of a selection with holes that depends on a commit the selection
 *  skips, and the selected commits that changed it, in ancestry order (parent
 *  before child), each with its own change to the file. */
export type SelectionConflict = {
  path: string;
  commits: { hash: string; oldFilePath: string; newFilePath: string; type: GitFileChangeType }[];
};

export type GitTagDetails = {
  tagHash: string;
  commitHash: string;
  name: string;
  email: string;
  date: number | null;
  message: string;
  /** git's `%(signature:grade)` for the tag (G/B/U/X/Y/R/E); "" when unsigned
   *  or unsupported by the git version. */
  signatureStatus: string;
};

export type GitFileChangeType = "A" | "M" | "D" | "R";
export type DateType = "Author Date" | "Commit Date";
export type CommitOrdering = "date" | "author-date" | "topo";
export type GitResetMode = "soft" | "mixed" | "hard" | "keep";
/** An in-progress git operation that can be continued or aborted. */
export type GitOperation = "merge" | "rebase" | "cherrypick" | "revert";

/** What a linked worktree has in progress, which removing the worktree
 *  abandons (#779). `autostash`: a rebase's or merge's `--autostash` set
 *  changes not committed aside, in a commit nothing but the operation's own
 *  files points to — neither the stash list nor any ref. */
export type WorktreeInProgress = { operation: GitOperation | "bisect"; autostash: boolean };

/** How far a rebase that moves child branches along with it (#194, #702) has
 *  got, read from its todo's `update-ref` lines. `branch` is the branch whose
 *  commit the rebase stopped on, or `null` when that is the rebased branch on
 *  a detached HEAD; `remaining` counts the `update-ref` lines still in the
 *  todo, so it includes `branch`'s own when that is a child's. */
export type ChildRebaseProgress = { branch: string | null; remaining: number };

/** One of the branch's own commits, as listed in the redundancy dialog. */
export type RedundancyCommit = {
  hash: string;
  subject: string;
  author: string;
  email: string;
  /** Author date, unix seconds. */
  date: number;
  /** The default branch already carries a commit with an identical patch. */
  covered: boolean;
};

/** Whether a branch still has anything to contribute to the default branch —
 *  the answer to the on-demand check (ADR-0006), never a stored fact. */
export type BranchRedundancy =
  /** Merging the branch into the default branch would change nothing. */
  | { kind: "redundant"; defaultBranch: string; defaultBranchDate: number }
  /** Merging would still change something. `commits` are the branch's own
   *  commits, newest first, each marked by patch-id with whether the default
   *  branch already carries it. Evidence shown alongside the verdict, never the
   *  verdict itself — a commit can be `covered` on a branch that is still
   *  unmerged (the change was applied there and later reverted). */
  | {
      kind: "unmerged";
      defaultBranch: string;
      defaultBranchDate: number;
      commits: RedundancyCommit[];
      /** The branch has more commits than `commits` lists. */
      truncated: boolean;
    }
  | { kind: "unknown"; reason: "noDefaultBranch" | "noMergeBase" | "unsupported" };

/** A name and an email; an empty one is not set. */
export type GitIdentity = { name: string; email: string };

/** The two people git records in a commit. */
export type CommitIdentities = { author: GitIdentity; committer: GitIdentity };

/** Who git records in a repository's new commits, as its config has it. A
 *  value in force is the repository's own, or else the inherited one. */
export type RepoIdentity = {
  /** What the repository itself overrides; an empty value is not overridden. */
  own: CommitIdentities;
  /** What git uses with nothing overridden: the global config, or the system's. */
  inherited: CommitIdentities;
  /** Whether a committer value that is not overridden follows the author's
   *  override, as it does unless the global config names a committer. */
  committerFollowsAuthor: { name: boolean; email: boolean };
};
