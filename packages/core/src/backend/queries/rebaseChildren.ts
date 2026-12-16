import type { SimpleGit } from "simple-git";

import { readGitVersionLine, supportsTodoUpdateRef } from "@ging/core/backend/utils/gitVersion";
import { isCommitHash, readsAsOption } from "@ging/core/backend/utils/string";
import type { RebaseChild, RebaseChildren, SkippedRebaseChild } from "@ging/shared/backend/types";

import { listWorktrees } from "./listWorktrees";

const eolRegex = /\r?\n/;
const headsPrefix = "refs/heads/";

type RebaseChildrenInput = {
  /** The range's exclusive lower bound. */
  upstream: string;
  /** The rebased branch's name, `HEAD`, or a commit. */
  tip: string;
};

/** A local branch whose fork point lies in the range, before it is judged. */
type Found = {
  name: string;
  tip: string;
  forkPoint: string;
  /** Its commits outside `<tip>` (`git rev-list <branch> ^<tip>`). */
  offChain: Set<string>;
  hasMerge: boolean;
};

/** The commit `revision` names. Throws when it names none: `--verify` without
 *  `--quiet` writes git's refusal to stderr, which is what makes simple-git
 *  reject rather than resolve with empty output. */
async function resolveCommit(git: SimpleGit, revision: string): Promise<string> {
  const hash = (await git.raw(["rev-parse", "--verify", revision + "^{commit}"])).trim();
  if (!isCommitHash(hash)) throw new Error(`not a commit: ${revision}`);
  return hash;
}

/** The local branch `revision` spells (`feature`, `refs/heads/feature`, or
 *  `HEAD` while on it), or null for a commit or anything else. */
async function branchNamed(git: SimpleGit, revision: string): Promise<string | null> {
  const full = (await git.raw(["rev-parse", "--symbolic-full-name", revision])).trim();
  return full.startsWith(headsPrefix) ? full.slice(headsPrefix.length) : null;
}

/** `git rev-list --parents` output: each commit → its parents. */
function parseParents(raw: string): Map<string, string[]> {
  const commits = new Map<string, string[]>();
  for (const line of raw.split(eolRegex)) {
    const [hash, ...parents] = line.trim().split(" ");
    if (hash) commits.set(hash, parents);
  }
  return commits;
}

/** Local branches holding `commits` (any of them), name → tip. */
async function branchesContaining(git: SimpleGit, commits: string[]): Promise<Map<string, string>> {
  const raw = await git.raw([
    "for-each-ref",
    "--format=%(refname)%09%(objectname)",
    ...commits.map((commit) => "--contains=" + commit),
    "refs/heads"
  ]);
  const branches = new Map<string, string>();
  for (const line of raw.split(eolRegex)) {
    const tab = line.indexOf("\t");
    if (tab === -1 || !line.startsWith(headsPrefix)) continue;
    branches.set(line.slice(headsPrefix.length, tab), line.slice(tab + 1).trim());
  }
  return branches;
}

/** Local branch → the other worktree that has it checked out, leaving out
 *  this worktree's own branch — told apart by its HEAD, as `worktreeHolding`
 *  does, never by a path git and the file system may spell differently. */
async function checkedOutElsewhere(git: SimpleGit): Promise<Map<string, string>> {
  const [worktrees, head] = await Promise.all([
    listWorktrees(git),
    git.raw(["rev-parse", "--symbolic-full-name", "HEAD"]).then((out) => out.trim())
  ]);
  const held = new Map<string, string>();
  for (const worktree of worktrees) {
    if (worktree.branch !== null && headsPrefix + worktree.branch !== head) {
      held.set(worktree.branch, worktree.path);
    }
  }
  return held;
}

function sharedCount(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const commit of a) if (b.has(commit)) shared++;
  return shared;
}

/**
 * The child branches of rebasing `<upstream>..<tip>` (#194): every local
 * branch, other than the rebased one, whose fork point —
 * `git merge-base <branch> <tip>` — lies in the replayed range. Children of
 * children fall out of the same rule, and a branch pointing at a commit of the
 * range is one with no commits of its own.
 *
 * Each is either movable or skipped, checked in this order:
 * - checked out in another worktree;
 * - its fork point is off the range's first-parent chain from `<tip>`: it can
 *   only be reached through a later parent of a merge in the range, a side the
 *   rebase flattens, so there is no single commit to put it back on;
 * - its commits outside `<tip>` hold a merge.
 *
 * Among the movable ones, a branch's `parent` is the earlier movable branch it
 * shares the most commits outside `<tip>` with — earlier by how many such
 * commits it has, then by name, which puts a stacked branch's base first and
 * keeps two branches from being each other's parent. Its `ownCommits` are the
 * ones its parent does not carry.
 *
 * The branches are looked for with one `for-each-ref --contains` of the
 * range's roots — a branch whose merge-base with `<tip>` lies in the range
 * holds that commit, and so a root of the range — before the per-branch reads,
 * so a repository with hundreds of branches spawns per branch only for the
 * few that can be children.
 *
 * Null when git could not answer: a ref that does not resolve, one git would
 * read as an option, or a failed read.
 */
export async function rebaseChildren(
  git: SimpleGit,
  input: RebaseChildrenInput
): Promise<RebaseChildren | null> {
  if (readsAsOption(input.upstream) || readsAsOption(input.tip)) return null;
  try {
    const [versionLine, upstream, tip, rebased] = await Promise.all([
      readGitVersionLine(git),
      resolveCommit(git, input.upstream),
      resolveCommit(git, input.tip),
      branchNamed(git, input.tip)
    ]);
    const supported = supportsTodoUpdateRef(versionLine ?? "");

    const [inRange, firstParentRaw] = await Promise.all([
      git.raw(["rev-list", "--parents", tip, "^" + upstream]).then(parseParents),
      git.raw(["rev-list", "--first-parent", tip, "^" + upstream])
    ]);
    if (inRange.size === 0) return { supported, children: [], skipped: [] };

    // Oldest first, so a fork point's index says how far up the chain it is.
    const firstParent = firstParentRaw.split(eolRegex).filter(Boolean).toReversed();
    const chainIndex = new Map(firstParent.map((commit, index) => [commit, index]));
    const roots = [...inRange].flatMap(([commit, parents]) =>
      parents.some((parent) => inRange.has(parent)) ? [] : [commit]
    );

    const [candidates, held] = await Promise.all([
      branchesContaining(git, roots),
      checkedOutElsewhere(git)
    ]);
    candidates.delete(rebased ?? "");

    const found = (
      await Promise.all(
        [...candidates].map(async ([name, branchTip]): Promise<Found | null> => {
          const forkPoint = (await git.raw(["merge-base", branchTip, tip])).trim();
          if (!inRange.has(forkPoint)) return null;
          const own = parseParents(await git.raw(["rev-list", "--parents", branchTip, "^" + tip]));
          return {
            name,
            tip: branchTip,
            forkPoint,
            offChain: new Set(own.keys()),
            hasMerge: [...own.values()].some((parents) => parents.length > 1)
          };
        })
      )
    ).filter((entry) => entry !== null);

    const skipped: SkippedRebaseChild[] = [];
    const movable: Found[] = [];
    for (const entry of found) {
      const reason = held.has(entry.name)
        ? "checkedOutElsewhere"
        : !chainIndex.has(entry.forkPoint)
          ? "squashedMergeSide"
          : entry.hasMerge
            ? "containsMerge"
            : null;
      if (reason === null) movable.push(entry);
      else skipped.push({ name: entry.name, tip: entry.tip, reason });
    }
    skipped.sort((a, b) => compareNames(a.name, b.name));

    // Earlier = fewer commits outside `<tip>`, then by name: a branch stacked
    // on another always has more than the one beneath it.
    movable.sort((a, b) => a.offChain.size - b.offChain.size || compareNames(a.name, b.name));
    const children = movable.map((entry, index): RebaseChild & { order: number } => {
      let parent: Found | null = null;
      let parentShare = 0;
      for (const earlier of movable.slice(0, index)) {
        const share = sharedCount(entry.offChain, earlier.offChain);
        // `>=`: of two equally deep candidates, the later one, which is the
        // one stacked on the other.
        if (share > 0 && share >= parentShare) {
          parent = earlier;
          parentShare = share;
        }
      }
      return {
        name: entry.name,
        tip: entry.tip,
        forkPoint: entry.forkPoint,
        ownCommits: entry.offChain.size - parentShare,
        parent: parent?.name ?? null,
        order: index
      };
    });
    // Up the chain, then in the order above, which keeps a parent before its
    // children: they share commits outside `<tip>`, and none of them holds a
    // merge, so they share a fork point too.
    children.sort(
      (a, b) => chainIndex.get(a.forkPoint)! - chainIndex.get(b.forkPoint)! || a.order - b.order
    );
    return {
      supported,
      children: children.map(({ order: _order, ...child }) => child),
      skipped
    };
  } catch {
    return null;
  }
}

/** Code-unit order: the same on every machine, unlike `localeCompare`. */
function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
