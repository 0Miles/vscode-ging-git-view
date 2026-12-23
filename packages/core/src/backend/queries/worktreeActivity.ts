import * as fs from "node:fs";
import * as path from "node:path";

import { type GitRunOptions, runWithin } from "@ging/core/backend/gitRun";
import { findGitDirs } from "@ging/core/backend/queries/gitDirs";
import { parseWorkingTreeStatus } from "@ging/core/backend/queries/workingTreeStatus";
import { answerBy } from "@ging/core/backend/utils/promise";

/** How long the reads may take when the caller sets no deadline: as long as
 *  finding a repository's identity (repoWorktrees.ts). A status that takes
 *  longer — a large working tree not in the disk cache — is gone without. */
const ACTIVITY_TIMEOUT_MS = 5000;

/** How many changed files are looked at for their mtime: a working tree with
 *  thousands (a folder of build output not ignored) must not cost a look at
 *  each. */
const CHANGED_FILES_LOOKED_AT = 500;

/** When a worktree last changed, as the desktop host's recent changes sort by
 *  it (#763). */
export type WorktreeActivity = {
  /** Epoch ms of the later of when its HEAD last moved and its changed files'
   *  newest mtime; null when it has neither: no commit yet and no file, or
   *  git could not say. */
  changedAt: number | null;
  /** It has changes not committed: staged, unstaged, untracked or in
   *  conflict. Null when git could not say, or not in time (#764). */
  dirty: boolean | null;
};

/** What git `args` printed, or null when it failed or did not end in time. */
async function ask(git: GitRunOptions, deadline: number, args: string[]): Promise<string | null> {
  const result = await runWithin(git, deadline, args);
  return result?.kind === "ok" && result.exitCode === 0 ? result.stdout.toString() : null;
}

/** The mtime of `file` itself, a symbolic link not followed; null when there
 *  is none to read: a file deleted, or gone since git listed it. */
async function mtimeOf(file: string): Promise<number | null> {
  try {
    return (await fs.promises.lstat(file)).mtimeMs;
  } catch {
    return null;
  }
}

/** The time, in epoch seconds, of the last entry in the file of HEAD's own
 *  reflog (`logs/HEAD` in the worktree's git dir); null with no such file or
 *  entry. */
async function lastEntryInFile(git: GitRunOptions, deadline: number): Promise<string | null> {
  const dirs = await findGitDirs({ ...git, deadline });
  if (dirs === null) return null;
  const file = path.join(dirs.gitDir, "logs", "HEAD");
  const reflog = await answerBy(
    deadline,
    fs.promises.readFile(file, "utf8").catch(() => null)
  );
  // `<old> <new> <name> <<email>> <seconds> <zone>`, then a tab and the
  // message; git keeps `<` and `>` out of the name and the email.
  const last = reflog?.trimEnd().split("\n").at(-1) ?? "";
  return /^[^<>]*<[^<>]*> (\d+) [+-]\d+(?:\t|$)/.exec(last)?.[1] ?? null;
}

/** Epoch ms of when the HEAD of the worktree `git.repoPath` last moved: the
 *  time of the last entry of its own reflog, which a commit, checkout, reset,
 *  merge, rebase or pull adds to and a fetch does not (#764). Not the mtime
 *  of the file it is in: git rewrites that to expire old entries, in every
 *  worktree, as the gc a fetch may start does. Git reads no reflog of a HEAD
 *  on a branch with no commit yet (`git switch --orphan`), whose entries stay:
 *  that one is read from the file. With no entry (all expired, or
 *  `core.logAllRefUpdates` false), its commit's committer date; null when
 *  there is neither, or git could not say. */
async function headMovedAt(git: GitRunOptions, deadline: number): Promise<number | null> {
  // `HEAD@{1700000000}`, `--date` overruling `log.date`; nothing with no entry.
  const entry = await ask(git, deadline, [
    "log",
    "-g",
    "-1",
    "--format=%gd",
    "--date=unix",
    "HEAD",
    "--"
  ]);
  const moved =
    entry === null ? await lastEntryInFile(git, deadline) : (/@\{(\d+)\}/.exec(entry)?.[1] ?? null);
  const seconds =
    moved ?? (await ask(git, deadline, ["log", "-1", "--format=%ct", "HEAD", "--"])) ?? "";
  const at = Number.parseInt(seconds, 10);
  return Number.isNaN(at) ? null : at * 1000;
}

/**
 * When the working tree whose top is `git.repoPath` last changed. Each half
 * git cannot say — no commit yet, a run failed or past the deadline — is left
 * out rather than failing the other: HEAD's is asked first, being quick, so a
 * status that does not end in time leaves it. One git at a time, so that a
 * caller asking of so many worktrees at once runs no more gits than that
 * (#764). Of the changed files, the first `lookedAt` as git lists them are
 * looked at: tracked ones, then untracked.
 */
export async function worktreeActivity(
  git: GitRunOptions,
  lookedAt = CHANGED_FILES_LOOKED_AT
): Promise<WorktreeActivity> {
  const deadline = git.deadline ?? Date.now() + ACTIVITY_TIMEOUT_MS;
  const headMoved = await headMovedAt(git, deadline);
  // Every untracked file, not only its folder, whose mtime does not move with
  // a file already in it; and whatever `status.showUntrackedFiles` says.
  // Without `core.fsmonitor`, a program git would run: the repository may be
  // one the user never opened, found by a scan, its config not theirs (#765).
  const listed = await ask(git, deadline, [
    "-c",
    "core.fsmonitor=false",
    "--no-optional-locks",
    "status",
    "--porcelain=v2",
    "--untracked-files=all",
    "-z"
  ]);
  if (listed === null) return { changedAt: headMoved, dirty: null };
  const { staged, unstaged, conflicted } = parseWorkingTreeStatus(listed);
  // git lists the untracked files last, so they are the end of `unstaged`.
  const changed = new Set([...staged, ...conflicted, ...unstaged].map((file) => file.path));
  const mtimes = await answerBy(
    deadline,
    Promise.all(
      [...changed].slice(0, lookedAt).map((file) => mtimeOf(path.join(git.repoPath, file)))
    )
  );
  const times = [headMoved, ...(mtimes ?? [])].filter((time) => time !== null);
  return {
    changedAt: times.length === 0 ? null : Math.max(...times),
    dirty: changed.size > 0
  };
}
