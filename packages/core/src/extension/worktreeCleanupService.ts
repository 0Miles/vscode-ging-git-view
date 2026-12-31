/**
 * Assembles the worktree cleanup dialog's payload (#757): the candidate rules
 * of `worktreeCleanup.ts` applied to the shared branch facts and the
 * repository's worktrees, plus what the rules cannot know by themselves — the
 * detached HEADs' ancestry and dates, each listed worktree's changes, the
 * operation in progress there and whether it has submodules, and how current
 * the basis is.
 *
 * The counterpart of `branchCleanupService.ts`, and built in the host for the
 * same reason (ADR-0017): the caller can learn there is nothing to clean
 * (`nothingToClean`) before it opens any UI to say so.
 *
 * Kept free of any `vscode` import, like its neighbours.
 */

import type { SimpleGit } from "simple-git";

import { basisDate } from "@ging/core/backend/queries/branchRedundancy";
import { branchRefname } from "@ging/core/backend/queries/defaultBranch";
import { scanBranchRedundancy } from "@ging/core/backend/queries/scanBranchRedundancy";
import { changesIn, stagedOnly } from "@ging/core/backend/queries/worktreeChanges";
import {
  detachedFromIn,
  inProgressIn,
  linkedGitDirs
} from "@ging/core/backend/queries/worktreeInProgress";
import { submodulesIn } from "@ging/core/backend/queries/worktreeSubmodules";
import type { DateType, WorktreeEntry } from "@ging/shared/backend/types";
import type { WorktreeChanges, WorktreeCleanupPayload } from "@ging/shared/types";

import type { BranchFacts, BranchFactsResult } from "./branchFacts";
import { loadWorktrees } from "./repoWorktrees";
import {
  detachedHeadsToJudge,
  resolveWorktreeCleanupCandidates,
  type WorktreeCleanupCandidates,
  type WorktreeCleanupInput,
  type WorktreeCleanupRow
} from "./worktreeCleanup";
import { onlyLinksToFolders } from "./worktreeRemoval";

export type WorktreeCleanupDeps = {
  branchFacts: BranchFacts;
  gitClientFor: (repo: string) => SimpleGit;
  resolveExemptPatterns: () => string[];
  /** The inactivity cutoff in days the branch facts were classified by; a
   *  detached HEAD is measured on it too. */
  resolveInactiveThresholdDays: () => number;
  nowMs: () => number;
  dateType: () => DateType;
};

export type WorktreeCleanup = ReturnType<typeof createWorktreeCleanup>;

/** The wire payload plus what its `scannable` count stands for — the branches
 *  and detached HEADs the deep check asks git about. */
export type WorktreeCleanupPayloadWithScannable = {
  payload: WorktreeCleanupPayload;
  scannable: string[];
};

/** Whether the dialog would have nothing to offer: no worktree that can be
 *  removed, suggested or not. */
export function nothingToClean(payload: WorktreeCleanupPayload): boolean {
  return payload.candidates.length === 0 && payload.others.length === 0;
}

/** Run a git command, reporting failure as null rather than throwing. */
async function tryRaw(git: SimpleGit, args: string[]): Promise<string | null> {
  try {
    return await git.raw(args);
  } catch {
    return null;
  }
}

/** Whether `head` is an ancestor of `basis`. `merge-base` rather than
 *  `merge-base --is-ancestor`: that one answers by exit code alone, which
 *  simple-git does not report for a run that printed nothing to stderr. A
 *  HEAD is an ancestor exactly when it is its own merge base with the basis;
 *  unrelated histories, and any failure, read as not. */
async function isAncestor(git: SimpleGit, head: string, basis: string): Promise<boolean> {
  const base = await tryRaw(git, ["merge-base", head, basis]);
  return base !== null && base.trim() === head;
}

/** What `resolveWorktreeCleanupCandidates` needs of the detached HEADs:
 *  their ancestry against the basis, and their commit dates — committer
 *  dates, the ones a branch's inactivity is measured by. */
async function readDetached(
  git: SimpleGit,
  heads: readonly string[],
  defaultBranch: string | null
): Promise<WorktreeCleanupInput["detached"]> {
  const basis = defaultBranch === null ? null : await branchRefname(git, defaultBranch);
  const merged = new Set<string>();
  const dates: Record<string, number> = {};
  await Promise.all(
    heads.map(async (head) => {
      const [ancestor, date] = await Promise.all([
        basis === null ? false : isAncestor(git, head, basis),
        tryRaw(git, ["log", "-1", "--format=%ct", head])
      ]);
      if (ancestor) merged.add(head);
      const sec = Number(date?.trim() ?? "");
      // `Number("") === 0`: an unreadable date is no date, not 1970.
      if (Number.isFinite(sec) && sec > 0) dates[head] = sec;
    })
  );
  return { merged, dates };
}

type GitDirOf = Awaited<ReturnType<typeof linkedGitDirs>>;

/** The branch a rebase or bisect in progress took HEAD off, for each of
 *  `worktrees` git lists as detached for one. */
async function readDetachedFrom(
  gitDirOf: GitDirOf,
  worktrees: readonly WorktreeEntry[]
): Promise<WorktreeCleanupInput["detachedFrom"]> {
  const from = new Map<string, string>();
  await Promise.all(
    worktrees.map(async (entry) => {
      const gitDir = entry.detached ? await gitDirOf(entry.path) : null;
      const branch = gitDir === null ? null : await detachedFromIn(gitDir);
      if (branch !== null) from.set(entry.path, branch);
    })
  );
  return from;
}

/** Whether the worktree has changes a forced removal loses, those in its
 *  submodules included. Links to folders are none, in a submodule or not: a
 *  removal takes them out and leaves what they point to (#784) — unless the
 *  index holds something else there, staged before the link came, which goes
 *  with the worktree. A failed read is `unknown`, never clean, and so is a
 *  link whose target does not answer. */
async function readChanges(git: SimpleGit, worktree: string): Promise<WorktreeChanges> {
  const changed = await changesIn(git, worktree);
  if (changed === null) return "unknown";
  if (changed.some(stagedOnly)) return "dirty";
  const onlyLinks = await onlyLinksToFolders(
    worktree,
    changed.flatMap((entry) => entry.paths)
  );
  if (onlyLinks === null) return "unknown";
  return onlyLinks ? "clean" : "dirty";
}

export function createWorktreeCleanup(deps: WorktreeCleanupDeps) {
  /** One read of everything the rules measure, served to both of a scan's
   *  payloads. */
  type Gathered = {
    facts: BranchFactsResult;
    worktrees: readonly WorktreeEntry[];
    detached: WorktreeCleanupInput["detached"];
    detachedFrom: WorktreeCleanupInput["detachedFrom"];
    gitDirOf: GitDirOf;
  };

  async function gather(
    repo: string,
    opts?: { hard?: boolean; listed?: readonly WorktreeEntry[] }
  ): Promise<Gathered> {
    const git = deps.gitClientFor(repo);
    const [facts, worktrees, gitDirOf] = await Promise.all([
      deps.branchFacts.facts(repo, { hard: opts?.hard }),
      opts?.listed ?? loadWorktrees(git),
      linkedGitDirs(git)
    ]);
    const [detached, detachedFrom] = await Promise.all([
      readDetached(git, detachedHeadsToJudge(worktrees), facts.defaultBranch),
      readDetachedFrom(gitDirOf, worktrees)
    ]);
    return { facts, worktrees, detached, detachedFrom, gitDirOf };
  }

  /** The candidate rules over `gathered`. `basis` overrides the facts'
   *  default branch: null when a scan could not resolve it again, which
   *  turns merged, redundant and the deep check off in the rules themselves. */
  function resolve(
    gathered: Gathered,
    opts?: { redundant?: ReadonlySet<string>; basis?: string | null }
  ): WorktreeCleanupCandidates {
    const { facts } = gathered;
    return resolveWorktreeCleanupCandidates({
      worktrees: gathered.worktrees,
      defaultBranch: opts?.basis === undefined ? facts.defaultBranch : opts.basis,
      merged: facts.merged,
      inactive: facts.inactive,
      dates: facts.dates,
      detached: gathered.detached,
      detachedFrom: gathered.detachedFrom,
      nowSec: Math.floor(deps.nowMs() / 1000),
      inactiveThresholdDays: deps.resolveInactiveThresholdDays(),
      redundant: opts?.redundant,
      patterns: deps.resolveExemptPatterns()
    });
  }

  /** The payload of `resolved`, each listed worktree's changes, what it has in
   *  progress and whether it has submodules, read now. */
  async function finish(
    repo: string,
    gitDirOf: GitDirOf,
    resolved: WorktreeCleanupCandidates
  ): Promise<WorktreeCleanupPayloadWithScannable> {
    const git = deps.gitClientFor(repo);
    const withState = (rows: readonly WorktreeCleanupRow[]) =>
      Promise.all(
        rows.map(async (row) => {
          const [read, gitDir] = await Promise.all([
            row.prunable ? null : readChanges(git, row.path),
            gitDirOf(row.path)
          ]);
          // A prunable one's folder is not there, and one left without its
          // `.git` is not touched: its removal loses no change.
          const changes = read ?? "clean";
          if (gitDir === null) return { ...row, changes, inProgress: null, submodules: false };
          const [inProgress, submodules] = await Promise.all([
            inProgressIn(git, gitDir),
            submodulesIn(git, gitDir, row.path)
          ]);
          return { ...row, changes, inProgress, submodules: submodules !== null };
        })
      );
    const [candidates, others, defaultBranchDate] = await Promise.all([
      withState(resolved.candidates),
      withState(resolved.others),
      resolved.defaultBranch === null ? 0 : basisDate(git, resolved.defaultBranch, deps.dateType())
    ]);
    return {
      payload: {
        candidates,
        others,
        defaultBranch: resolved.defaultBranch,
        defaultBranchDate,
        scannable: resolved.scannable.length
      },
      scannable: resolved.scannable
    };
  }

  return {
    /** Which of `listed`, the repository's worktrees as just listed, the
     *  dialog would suggest before its deep check, and why: the Worktrees
     *  view's to mark. No worktree's own state is read, one git run each. */
    async suggested(repo: string, listed: readonly WorktreeEntry[]): Promise<WorktreeCleanupRow[]> {
      // The main worktree alone is never suggested.
      if (listed.length < 2) return [];
      return resolve(await gather(repo, { listed })).candidates;
    },

    /** The payload as the facts stand, with a scan's verdicts if given.
     *  Throws when git cannot list the worktrees. */
    async build(
      repo: string,
      opts?: { hard?: boolean; redundant?: ReadonlySet<string> }
    ): Promise<WorktreeCleanupPayloadWithScannable> {
      const gathered = await gather(repo, { hard: opts?.hard });
      return finish(repo, gathered.gitDirOf, resolve(gathered, { redundant: opts?.redundant }));
    },

    /**
     * Judge every scannable branch and detached HEAD for redundancy, then
     * build the payload with the verdicts folded in — whole, as the branch
     * cleanup's scan does, since the scan can add rows.
     */
    async scan(
      repo: string,
      hooks: { isCancelled: () => boolean; onProgress: (done: number, total: number) => void }
    ): Promise<{ payload: WorktreeCleanupPayload; cancelled: boolean }> {
      const gathered = await gather(repo);
      const before = resolve(gathered);
      // A detached HEAD is handed to the scan as its full hash: `merge-tree`
      // takes any commit, as a branch name is only one way to name one.
      const scanned = await scanBranchRedundancy(deps.gitClientFor(repo), {
        branches: before.scannable,
        isCancelled: hooks.isCancelled,
        onProgress: hooks.onProgress
      });
      // A basis the scan could not resolve again — the default branch renamed
      // or gone since the facts were read — is said, not left to read as "the
      // scan found nothing", and the rules are applied again without one: no
      // row stays merged or redundant against a basis that is not there.
      const after = await finish(
        repo,
        gathered.gitDirOf,
        scanned.defaultBranch === null
          ? resolve(gathered, { basis: null })
          : resolve(gathered, { redundant: new Set(scanned.redundant) })
      );
      return { payload: after.payload, cancelled: scanned.cancelled };
    }
  };
}
