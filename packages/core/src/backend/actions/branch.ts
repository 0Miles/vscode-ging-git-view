import type { SimpleGit } from "simple-git";

import { resetToCommit } from "@ging/core/backend/actions/commit";
import { listWorktrees } from "@ging/core/backend/queries/listWorktrees";
import {
  attemptOnEachRemote,
  formatGitError,
  isNotFullyMergedError,
  isRemoteUpdatedSinceCheckoutError,
  isStaleLeaseInfoError,
  LabelledGitErrors
} from "@ging/core/backend/utils/gitError";
import type {
  ActionPayload,
  ActionResponseExtra,
  BatchActionPayload,
  BatchDeleteResult,
  BatchPushResult,
  BatchRefResult,
  BatchRefState,
  BranchCheckedOutElsewhereFacts
} from "@ging/shared/backend/types";
import { REMOTE_PREFIX, splitRemoteRef } from "@ging/shared/backend/utils/branchRef";

/** A checkout, move or delete git refused while another worktree has the
 *  branch checked out. Its message is git's, so `formatGitError` and the
 *  classifiers in `gitError` still read git's line in it. */
export class BranchCheckedOutElsewhereError extends Error {
  constructor(
    /** The other worktree's path, as `git worktree list` gives it. */
    readonly worktreePath: string,
    cause: unknown
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "BranchCheckedOutElsewhereError";
  }
}

/**
 * The path of the worktree other than this one that has `branchName` checked
 * out, or null when none does. A state read (ADR-0030): git's refusal is
 * worded differently from one version to the next (2.40 and 2.5x already
 * disagree), so it is never parsed. This worktree is told apart by its HEAD,
 * not by its path, which git and the file system may spell differently.
 */
export async function worktreeHolding(git: SimpleGit, branchName: string): Promise<string | null> {
  const [worktrees, head] = await Promise.all([
    listWorktrees(git),
    // `--symbolic-full-name` answers `HEAD` itself when detached, never failing.
    git.raw(["rev-parse", "--symbolic-full-name", "HEAD"]).then(
      (out) => out.trim(),
      () => null
    )
  ]);
  if (head === "refs/heads/" + branchName) return null;
  return worktrees.find((w) => w.branch === branchName)?.path ?? null;
}

/**
 * Run `attempt`, a git command on `branchName`; when it fails, read the
 * worktree list and, if another worktree has the branch checked out, fail with
 * {@link BranchCheckedOutElsewhereError} instead. Read only after a failure, so
 * a run that goes through spawns nothing more. When the list cannot be read,
 * the command's own failure stands.
 */
async function judgedByWorktrees(
  git: SimpleGit,
  branchName: string,
  attempt: () => Promise<unknown>
): Promise<void> {
  try {
    await attempt();
  } catch (e: unknown) {
    const worktreePath = await worktreeHolding(git, branchName).catch(() => null);
    throw worktreePath === null ? e : new BranchCheckedOutElsewhereError(worktreePath, e);
  }
}

/** What checkout, move, delete — single or batch — and a forced create
 *  report beside their status, read off the error they threw (null when they
 *  succeeded). */
export function checkedOutElsewhereFacts(error: unknown): BranchCheckedOutElsewhereFacts {
  return {
    checkedOutElsewhere:
      error instanceof BranchCheckedOutElsewhereError ? { worktreePath: error.worktreePath } : null
  };
}

/** Make `branchName` at the commit, checked out or not. With `force` an
 *  existing branch is reset to it instead, which git refuses for a branch
 *  another worktree has checked out: that refusal names the worktree, as a
 *  checkout's or a move's does. Without it, git fails only on a name already
 *  taken: whoever has that branch checked out is beside the point, and not
 *  judged. */
export async function createBranch(
  git: SimpleGit,
  input: ActionPayload<"createBranch">
): Promise<void> {
  const args = input.checkout
    ? // -B resets an existing branch to the commit (replace); -b fails if it exists.
      ["checkout", input.force ? "-B" : "-b", input.branchName, input.commitHash]
    : ["branch", ...(input.force ? ["-f"] : []), input.branchName, input.commitHash];
  if (input.force) await judgedByWorktrees(git, input.branchName, () => git.raw(args));
  else await git.raw(args);
}

/** Delete `branchName` on every one of `remotes` that actually carries it,
 *  reporting every remote that failed — see `attemptOnEachRemote`. */
async function deleteOnRemotes(
  git: SimpleGit,
  branchName: string,
  remotes: readonly string[]
): Promise<void> {
  await attemptOnEachRemote(remotes, async (remote) => {
    const refs = await git.raw(["ls-remote", "--heads", remote, branchName]);
    if (refs.trim() !== "") {
      await git.raw(["push", remote, "--delete", branchName]);
    }
  });
}

export async function deleteBranch(
  git: SimpleGit,
  input: ActionPayload<"deleteBranch">
): Promise<void> {
  await judgedByWorktrees(git, input.branchName, () =>
    git.deleteLocalBranch(input.branchName, input.forceDelete)
  );
  if (input.deleteOnRemotes) {
    const remotes = (await git.getRemotes()).map((r) => r.name);
    await deleteOnRemotes(git, input.branchName, remotes);
  }
}

/**
 * Run `attempt` over `refs` one at a time, reporting each ref's fate.
 *
 * Sequential on purpose: these all mutate refs in one repo, so running them
 * concurrently buys no wall-clock and only adds lock contention. Every ref is
 * attempted even after an earlier one fails — the operations are independent,
 * and stopping halfway would leave a partly-done job with no way to see where
 * it stopped.
 */
async function mapRefsSequentially(
  refs: readonly string[],
  attempt: (ref: string) => Promise<void>,
  onProgress?: BatchRefProgress
): Promise<BatchRefResult[]> {
  const results: BatchRefResult[] = [];
  for (const ref of refs) {
    onProgress?.(ref, "running");
    try {
      await attempt(ref); // eslint-disable-line no-await-in-loop -- see above
      results.push({ ref, status: null });
      onProgress?.(ref, "done");
    } catch (e: unknown) {
      results.push({ ref, status: formatGitError(e) });
      onProgress?.(ref, "failed");
    }
  }
  return results;
}

/** Hears how far a batch is: each ref as it is started, then what came of it. */
export type BatchRefProgress = (ref: string, state: BatchRefState) => void;

/** The two git operations a batch deletion splits into. */
export type BranchDeletionPlan = {
  /** Local branches, deleted with `git branch -d/-D`. */
  local: string[];
  /** Remote-tracking refs, deleted on their own remote. */
  remote: string[];
};

/** Split a batch of refs by which of the two deletions each one needs. */
export function planBranchDeletion(refs: readonly string[]): BranchDeletionPlan {
  const local: string[] = [];
  const remote: string[] = [];
  for (const ref of refs) (ref.startsWith(REMOTE_PREFIX) ? remote : local).push(ref);
  return { local, remote };
}

/**
 * Delete several branches, reporting each one's fate.
 *
 * With `deleteOnRemotes` a local deletion already pushes `--delete <name>` to
 * every remote carrying that name, so a remote-tracking ref for a name that was
 * *successfully* deleted locally is reported as done rather than pushed again —
 * the second attempt would fail with "remote ref does not exist" (survivable,
 * since {@link deleteRemoteBranch} turns that into a prune, but a wasted round
 * trip per remote). The skip is keyed on success, not on selection: when the
 * local delete fails, nothing covered the remote ref and it still needs its own
 * deletion.
 */
export async function deleteBranches(
  git: SimpleGit,
  input: BatchActionPayload<"deleteBranches">,
  onProgress?: BatchRefProgress
): Promise<BatchDeleteResult[]> {
  const plan = planBranchDeletion(input.refs);
  // One remote lookup for the whole batch. The single-branch path pays it per
  // call, which across N branches would be N extra git spawns before any of the
  // `ls-remote` round trips they gate.
  const remotes = input.deleteOnRemotes ? (await git.getRemotes()).map((r) => r.name) : [];
  const notFullyMerged = new Set<string>();
  const elsewhere = new Map<string, BranchCheckedOutElsewhereFacts["checkedOutElsewhere"]>();
  const localResults = await mapRefsSequentially(
    plan.local,
    async (branchName) => {
      try {
        await judgedByWorktrees(git, branchName, () =>
          git.deleteLocalBranch(branchName, input.forceDelete)
        );
      } catch (e: unknown) {
        if (isNotFullyMergedError(e)) notFullyMerged.add(branchName);
        elsewhere.set(branchName, checkedOutElsewhereFacts(e).checkedOutElsewhere);
        throw e;
      }
      await deleteOnRemotes(git, branchName, remotes);
    },
    onProgress
  );
  const deletedNames = new Set(localResults.filter((r) => r.status === null).map((r) => r.ref));
  const remoteResults = await mapRefsSequentially(
    plan.remote,
    async (ref) => {
      const parts = splitRemoteRef(ref);
      if (parts === null) {
        // Only reachable for a local branch literally named `remotes/x`, which the
        // branch-list format cannot tell apart from a remote-tracking ref (see
        // branchRef.ts). Statuses carry raw git output rather than localized copy,
        // so an English line here is consistent with the rest.
        throw new Error(`not a remote-tracking ref: ${ref}`);
      }
      if (input.deleteOnRemotes && deletedNames.has(parts.name)) return; // already gone
      await deleteRemoteBranch(git, { remote: parts.remote, branchName: parts.name });
    },
    onProgress
  );
  return [...localResults, ...remoteResults].map((r) => ({
    ref: r.ref,
    status: r.status,
    notFullyMerged: notFullyMerged.has(r.ref),
    // Only a local branch is ever checked out, so only one is ever held.
    checkedOutElsewhere: elsewhere.get(r.ref) ?? null
  }));
}

/** Push several branches to the same remotes with the same force mode. Each
 *  refusal keeps git's own line as its status; a refused lease is also
 *  classified, so the summary can explain it. */
export async function pushBranches(
  git: SimpleGit,
  input: BatchActionPayload<"pushBranches">
): Promise<BatchPushResult[]> {
  const refusals = new Map<string, PushRefusalFacts>();
  const results = await mapRefsSequentially(input.branchNames, async (branchName) => {
    try {
      await pushBranch(git, { branchName, remotes: input.remotes, forceMode: input.forceMode });
    } catch (e: unknown) {
      refusals.set(branchName, pushRefusalFacts(e));
      throw e;
    }
  });
  return results.map((r) => {
    const facts = refusals.get(r.ref) ?? pushRefusalFacts(null);
    return {
      ref: r.ref,
      status: r.status,
      remoteUpdatedSinceCheckout: facts.remoteUpdatedSinceCheckout,
      staleInfoRefs: facts.staleInfoRefs
    };
  });
}

/** Fast-forward several branches to their own upstreams. */
export function fastForwardBranches(
  git: SimpleGit,
  input: BatchActionPayload<"fastForwardBranches">
): Promise<BatchRefResult[]> {
  return mapRefsSequentially(input.branchNames, (branchName) =>
    fastForwardBranch(git, { branchName })
  );
}

export async function pullBranch(
  git: SimpleGit,
  input: ActionPayload<"pullBranch">
): Promise<void> {
  // `raw`, as every network command of the graph's; but a host never stops a
  // pull, whose merge or rebase a kill would leave half done (#450, see
  // `NETWORK_SUBCOMMANDS` in gitRun.ts).
  await git.raw(["pull", input.remote, input.branchName]);
}

/** The `git` arguments that push `branch` to `remote` in `forceMode`. Raw
 *  arguments rather than simple-git's `git.push`, which appends `--porcelain`
 *  and so turns a rejection into a line nobody can read.
 *
 *  `target` names a remote branch other than `branch` itself (#303). The
 *  refspec then spells the destination out in full, `refs/heads/<target>`: an
 *  unqualified dst that does not exist on the remote yet makes git guess what
 *  kind of ref it is from the source, and refuse when it cannot. Without a
 *  target the bare `branch` stays, so those arguments are what they always
 *  were. A bare lease protects the dst either way, and for a named target that
 *  is `<remote>/<target>`'s tracking ref (ADR-0025). */
function pushArgs(
  remote: string,
  branch: string,
  forceMode: ActionPayload<"pushBranch">["forceMode"],
  target: ActionPayload<"pushBranch">["targetBranch"]
): string[] {
  const refspec = target === undefined ? branch : `${branch}:refs/heads/${target}`;
  switch (forceMode) {
    case "normal":
      return ["push", remote, refspec];
    case "force":
      return ["push", "--force", remote, refspec];
    case "forceWithLease":
      // The lease only holds if the remote tip was integrated, not just fetched;
      // `-c`, not `--force-if-includes`, so git < 2.30 still pushes. See ADR-0025.
      return ["-c", "push.useForceIfIncludes=true", "push", "--force-with-lease", remote, refspec];
  }
}

/** A push one remote refused, tagged with the tracking ref it pushed against.
 *  git's own output names the remote only by URL ("To <url>"), and once
 *  several remotes are pushed in parallel nothing else says which one refused.
 *  The message is git's, unchanged, so `formatGitError` and the classifiers in
 *  `gitError` read it exactly as before. */
class RemotePushError extends Error {
  constructor(
    readonly trackingRef: string,
    /** The push named a target other than the branch's own name (#303). */
    readonly namedTarget: boolean,
    cause: unknown
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** Each remote's own refusal in what `pushBranch` threw: one per remote that
 *  refused when several were pushed to, else the error itself. */
function pushFailures(error: unknown): unknown[] {
  return error instanceof LabelledGitErrors ? error.failures.map((f) => f.error) : [error];
}

/** The tracking refs (`<remote>/<branch>`) a force-with-lease push was refused
 *  for with "(stale info)", one per remote that refused that way, in the order
 *  the remotes were given. Empty for any other failure. See
 *  `isStaleLeaseInfoError`. */
export function staleLeaseInfoRefs(error: unknown): string[] {
  return pushFailures(error).flatMap((e) =>
    e instanceof RemotePushError && isStaleLeaseInfoError(e) ? [e.trackingRef] : []
  );
}

/** Whether a force-with-lease push to a named target (#303) was refused as
 *  unintegrated, by any remote. git reads that check off the reflog of the
 *  *local* branch named like the target, which is usually not there, so no
 *  pull or rebase of the pushed branch can satisfy it: Force gets past
 *  (#311). See `isRemoteUpdatedSinceCheckoutError`. */
function leaseRefusedForNamedTarget(error: unknown): boolean {
  return pushFailures(error).some(
    (e) => e instanceof RemotePushError && e.namedTarget && isRemoteUpdatedSinceCheckoutError(e)
  );
}

type PushRefusalFacts = ActionResponseExtra<"pushBranch">;

/** What a push reports beside its status, read off the raw error `pushBranch`
 *  threw (null when it succeeded). The single push and each ref of a batch
 *  push report the same facts, so both read them here — except
 *  `leaseRefusedForNamedTarget`, which a batch never reports: it pushes every
 *  branch under its own name. */
export function pushRefusalFacts(error: unknown): PushRefusalFacts {
  return {
    remoteUpdatedSinceCheckout: isRemoteUpdatedSinceCheckoutError(error),
    leaseRefusedForNamedTarget: leaseRefusedForNamedTarget(error),
    staleInfoRefs: staleLeaseInfoRefs(error)
  };
}

/** Push to each selected remote; simple-git serialises them internally. Every
 *  remote's refusal is reported, after every remote has answered — see
 *  `attemptOnEachRemote` (#264). */
export async function pushBranch(
  git: SimpleGit,
  input: ActionPayload<"pushBranch">
): Promise<void> {
  // The tracking ref is the destination's, so a stale lease on a named target
  // is explained as `<remote>/<target>`: the ref the lease actually protected.
  const remoteBranch = input.targetBranch ?? input.branchName;
  const namedTarget = remoteBranch !== input.branchName;
  await attemptOnEachRemote(input.remotes, (remote) =>
    git
      .raw(pushArgs(remote, input.branchName, input.forceMode, input.targetBranch))
      .catch((e: unknown) => {
        throw new RemotePushError(`${remote}/${remoteBranch}`, namedTarget, e);
      })
  );
}

export async function deleteRemoteBranch(
  git: SimpleGit,
  input: ActionPayload<"deleteRemoteBranch">
): Promise<void> {
  try {
    await git.raw(["push", input.remote, "--delete", input.branchName]);
  } catch (e: unknown) {
    // The branch is already gone on the remote (e.g. deleted by a merged-PR
    // auto-delete or another client), but a stale local remote-tracking ref
    // still shows it in the graph — and `push --delete` fails with "remote ref
    // does not exist". The user's intent is to make the label disappear, so
    // prune that tracking ref instead of surfacing the error.
    const message = e instanceof Error ? e.message : String(e);
    if (/remote ref does not exist/i.test(message)) {
      await git.raw(["branch", "-d", "-r", `${input.remote}/${input.branchName}`]);
      return;
    }
    throw e;
  }
}

export async function fetchIntoLocalBranch(
  git: SimpleGit,
  input: ActionPayload<"fetchIntoLocalBranch">
): Promise<void> {
  const args = ["fetch"];
  if (input.force) args.push("--force");
  args.push(input.remote, `${input.remoteBranch}:${input.localBranch}`);
  await git.raw(args);
}

export async function renameBranch(
  git: SimpleGit,
  input: ActionPayload<"renameBranch">
): Promise<void> {
  await git.raw(["branch", "-m", input.oldName, input.newName]);
}

/** Point a local branch at another commit — what dropping its label on a
 *  commit row asks for (#208). Any branch but the checked-out one moves with
 *  `branch -f`, which git refuses for a branch checked out in another worktree.
 *
 *  The webview sends the checked-out branch to Reset instead, but HEAD is read
 *  again here, as the command runs: if it changed since the webview looked,
 *  the dragged branch is the checked-out one now, and it moves with
 *  `reset --keep`, which keeps uncommitted changes and refuses to overwrite
 *  one. Taking HEAD from the webview would instead reset whichever branch
 *  really is checked out — a different branch than the one the user dragged. */
export async function moveBranch(
  git: SimpleGit,
  input: ActionPayload<"moveBranch">
): Promise<void> {
  // `--symbolic-full-name` answers `HEAD` itself when detached, never failing.
  const head = (await git.raw(["rev-parse", "--symbolic-full-name", "HEAD"])).trim();
  if (head === "refs/heads/" + input.branchName) {
    await resetToCommit(git, { commitHash: input.commitHash, resetMode: "keep" });
  } else {
    await judgedByWorktrees(git, input.branchName, () =>
      git.raw(["branch", "-f", input.branchName, input.commitHash])
    );
  }
}

/** Fast-forward a (non-checked-out) local branch up to its configured upstream
 *  without switching to it. `git fetch .` refuses a non-fast-forward update, so
 *  this can never rewrite or lose history; it errors if the branch has no
 *  upstream or is the current branch (git won't fetch into a checked-out ref). */
export async function fastForwardBranch(
  git: SimpleGit,
  input: ActionPayload<"fastForwardBranch">
): Promise<void> {
  const upstream = (
    await git.raw([
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      `${input.branchName}@{upstream}`
    ])
  ).trim();
  await git.raw(["fetch", ".", `${upstream}:${input.branchName}`]);
}

export async function checkoutBranch(
  git: SimpleGit,
  input: ActionPayload<"checkoutBranch">
): Promise<void> {
  const { branchName, remoteBranch } = input;
  if (remoteBranch === null) {
    await judgedByWorktrees(git, branchName, () => git.checkout(branchName));
  } else if (input.force) {
    // -B resets an existing (divergent) local branch to the remote and checks it
    // out, discarding any local-only commits; it sets up tracking just like -b.
    await judgedByWorktrees(git, branchName, () =>
      git.raw(["checkout", "-B", branchName, remoteBranch])
    );
  } else {
    // -b makes a new branch, so it fails only on a name already taken: whoever
    // has that branch checked out is beside the point, and not judged.
    await git.checkoutBranch(branchName, remoteBranch);
  }
}

/** Check out an existing local branch and pull the remote branch into it. Unlike
 *  a `checkout -B` reset this keeps local-only commits: the pull merges or
 *  rebases them as the user's own git config says. One action rather than two
 *  messages so the pull cannot start before the checkout has finished. */
export async function checkoutAndPullBranch(
  git: SimpleGit,
  input: ActionPayload<"checkoutAndPullBranch">
): Promise<void> {
  await judgedByWorktrees(git, input.branchName, () => git.checkout(input.branchName));
  await pullBranch(git, { remote: input.remote, branchName: input.branchOnRemote });
}
