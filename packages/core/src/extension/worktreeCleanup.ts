/**
 * Pure (vscode-free) derivation of a repo's **worktree cleanup candidates** —
 * the linked worktrees the worktree cleanup dialog proposes removing
 * (GLOSSARY.md, "Worktree cleanup candidate"; #756).
 *
 * The counterpart of `branchCleanup.ts`, measured on what each worktree has
 * checked out: its branch, or its HEAD when detached. The same three facts,
 * with the same wildly different strengths, so each row carries which of them
 * put it there; a candidate is a proposal, never a claim that removing the
 * worktree is safe. Whether a row opens pre-checked is decided apart from
 * this, by `isWorktreePreChecked` (`@ging/shared/backend/utils/worktreeCleanup`).
 *
 * A prunable worktree — its folder is not there — is listed with none of the
 * facts too, even on a branch that keeps any other off the list: what goes is
 * git's record of it, not the branch.
 *
 * The worktrees nothing suggests removing are answered apart (`others`), for
 * the user to pick from all the same. Only the main one and the locked ones
 * are in neither list.
 *
 * A branch's facts are read from the classifications `branchFacts` produces —
 * their *fact* sets, never the hidable subsets. A detached HEAD has none there,
 * so the caller judges it the same way and hands the answers in: whether it is
 * an ancestor of the default branch, and its commit date, measured here on the
 * same inactivity threshold.
 *
 * Kept free of any `vscode` import so it runs in the fast backend test project.
 */

import type { WorktreeEntry } from "@ging/shared/backend/types";
import type { CleanupCandidateFacts, WorktreeCleanupCandidate } from "@ging/shared/types";

import { classifyInactive } from "./branchActivity";
import { type BranchClassification, defaultBranchAliases, isAlwaysShown } from "./branchExempt";

/** A row before its worktree's own state is read: that read costs a git run
 *  per worktree, so it is made for the rows that are listed only. */
export type WorktreeCleanupRow = Omit<
  WorktreeCleanupCandidate,
  "changes" | "inProgress" | "submodules"
>;

export type WorktreeCleanupInput = {
  /** Every worktree, the main one first, as `loadWorktrees` lists them — the
   *  order the Worktrees side view shows. */
  worktrees: readonly WorktreeEntry[];
  defaultBranch: string | null;
  /** The merged classification, as `branchFacts` produces it. */
  merged: BranchClassification;
  /** The inactive classification, as `branchFacts` produces it. */
  inactive: BranchClassification;
  /** Branch → last commit time (unix seconds), as `branchFacts` reads it. */
  dates: Readonly<Record<string, number>>;
  /** What the caller read of the HEADs `detachedHeadsToJudge` named. */
  detached: {
    /** The HEADs that are ancestors of the default branch. */
    merged: ReadonlySet<string>;
    /** HEAD → its commit time (unix seconds), the date a branch is measured by. */
    dates: Readonly<Record<string, number>>;
  };
  /** Worktree path → the branch a rebase or bisect in progress there took
   *  HEAD off, which git lists as detached (#779). */
  detachedFrom: ReadonlyMap<string, string>;
  nowSec: number;
  /** The inactivity cutoff in days the branches were classified by (`<= 0`
   *  disables the rule). */
  inactiveThresholdDays: number;
  /** Branches and detached HEADs a deep check has judged redundant. */
  redundant?: ReadonlySet<string>;
  /** "Always show" name/glob patterns. */
  patterns: readonly string[];
};

export type WorktreeCleanupCandidates = {
  candidates: WorktreeCleanupRow[];
  /** The rest of the worktrees that can be removed: no fact holds, or their
   *  branch is exempt. */
  others: WorktreeCleanupRow[];
  /** The basis merged and redundant were measured against; null disables both. */
  defaultBranch: string | null;
  /** What a deep check would ask git about — the branch, or the HEAD when
   *  detached, of every non-exempt worktree not already known merged, once
   *  each, in list order. Empty with no default branch to compare against. */
  scannable: string[];
};

/** Whether a worktree is never proposed, whatever is checked out there: the
 *  main worktree (bare or not) has the repository in it, and a locked one was
 *  locked to be kept. */
function isWorktreeExempt(entry: WorktreeEntry, index: number): boolean {
  return index === 0 || entry.bare || entry.locked;
}

/** Whether a branch checked out in a worktree — or that a rebase or bisect
 *  there took HEAD off — keeps it off the list: the default branch every
 *  verdict is measured against (or its local twin), or one the user always
 *  wants to see. */
function isBranchExempt(branch: string, input: WorktreeCleanupInput): boolean {
  if (input.defaultBranch !== null && defaultBranchAliases(input.defaultBranch).has(branch)) {
    return true;
  }
  return isAlwaysShown(branch, input.patterns);
}

/** The worktrees that can be listed at all — not exempt, and with a commit
 *  checked out — each with what its facts are measured on. `branchExempt`:
 *  its branch is, so it has no facts. */
function listable(input: WorktreeCleanupInput) {
  const found: { entry: WorktreeEntry; head: string; key: string; branchExempt: boolean }[] = [];
  input.worktrees.forEach((entry, index) => {
    if (isWorktreeExempt(entry, index) || entry.head === null) return;
    // Mid-rebase, the branch is as much that worktree's as when checked out.
    const branch = entry.branch ?? input.detachedFrom.get(entry.path);
    const branchExempt = branch !== undefined && isBranchExempt(branch, input);
    found.push({ entry, head: entry.head, key: entry.branch ?? entry.head, branchExempt });
  });
  return found;
}

/** The detached HEADs whose ancestry and date the caller has to read for
 *  `resolveWorktreeCleanupCandidates`, once each. Exempt worktrees are not
 *  asked about. */
export function detachedHeadsToJudge(worktrees: readonly WorktreeEntry[]): string[] {
  const heads = worktrees.flatMap((entry, index) =>
    entry.branch === null && entry.head !== null && !isWorktreeExempt(entry, index)
      ? [entry.head]
      : []
  );
  return [...new Set(heads)];
}

export function resolveWorktreeCleanupCandidates(
  input: WorktreeCleanupInput
): WorktreeCleanupCandidates {
  const redundant = input.redundant ?? new Set<string>();
  const hasBasis = input.defaultBranch !== null;
  const listed = listable(input);
  // A detached HEAD is judged inactive by the very rule a branch is, on its
  // own commit date.
  const detachedHeads = listed.filter(({ entry }) => entry.branch === null).map((l) => l.head);
  const inactiveHeads = classifyInactive({
    branches: detachedHeads,
    dates: input.detached.dates,
    nowSec: input.nowSec,
    thresholdDays: input.inactiveThresholdDays,
    exemptions: { head: null, selected: [], patterns: [] }
  }).matched;

  const candidates: WorktreeCleanupRow[] = [];
  const others: WorktreeCleanupRow[] = [];
  const scannable = new Set<string>();
  for (const { entry, head, key, branchExempt } of listed) {
    const { branch, prunable } = entry;
    const facts: CleanupCandidateFacts = {
      // With no default branch there is nothing to have merged into, whatever
      // the inputs say.
      merged:
        !branchExempt &&
        hasBasis &&
        (branch === null ? input.detached.merged.has(head) : input.merged.matched.has(branch)),
      redundant: !branchExempt && hasBasis && redundant.has(key),
      inactive:
        !branchExempt &&
        (branch === null ? inactiveHeads.has(head) : input.inactive.matched.has(branch))
    };
    // A merged one is redundant by definition: asking git again would spend a
    // full in-memory merge on an answer already in hand.
    if (!branchExempt && !facts.merged && hasBasis) scannable.add(key);
    const suggested = prunable || facts.merged || facts.redundant || facts.inactive;
    // Own keys only: a branch named `constructor` has no date on the prototype.
    const dates = branch === null ? input.detached.dates : input.dates;
    const name = branch ?? head;
    const lastActivitySec = Object.hasOwn(dates, name) ? dates[name] : undefined;
    (suggested ? candidates : others).push({
      path: entry.path,
      branch,
      head,
      facts,
      prunable,
      branchExempt,
      ...(lastActivitySec === undefined ? {} : { lastActivitySec })
    });
  }
  return { candidates, others, defaultBranch: input.defaultBranch, scannable: [...scannable] };
}
