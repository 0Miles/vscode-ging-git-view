/* A repository's worktrees, as a host that opens a repository by one of them
 * asks for them (#506): which repository a working tree belongs to, every
 * worktree it has, and whether a listed one is a working tree to show now.
 * The desktop host's Tab is a repository, and its Current repository one of
 * these worktrees (GLOSSARY.md's Tab and Worktree). */

import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { type GitRunOptions, runWithin } from "@ging/core/backend/gitRun";
import { findGitDirs } from "@ging/core/backend/queries/gitDirs";
import { listWorktrees, parseWorktreeList } from "@ging/core/backend/queries/listWorktrees";
import {
  type WorktreeActivity,
  worktreeActivity
} from "@ging/core/backend/queries/worktreeActivity";
import { untrusted } from "@ging/core/backend/untrustedGit";
import {
  GIT_FOLDER_PLACE_ARGS,
  gitFolderPlaceFor,
  gitFolderPlaceFrom
} from "@ging/core/backend/utils/git";
import { isWorktreeRemovedMeanwhileError } from "@ging/core/backend/utils/gitError";
import { realpathInBackground } from "@ging/core/backend/utils/repoMatch";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import { repoPresence } from "@ging/core/backend/utils/repoPresence";
import type { WorktreeEntry } from "@ging/shared/backend/types";

/** How long finding a repository's identity may take: a folder on a network
 *  share gone away must not hold a Tab back for ever. */
const IDENTIFY_TIMEOUT_MS = 5000;

/** The repository a working tree belongs to. */
export type RepoIdentity = {
  /** What tells one repository from another: its common dir (`git rev-parse
   *  --git-common-dir`), resolved to the one spelling the OS gives it, so the
   *  main worktree and every linked one — however each is spelled — answer
   *  the same. */
  key: string;
  /** Its main worktree's folder, as git spells it; null when it has no main
   *  working tree: a bare repository, or a submodule, whose "main worktree"
   *  git lists as its git dir under the superproject's `.git/modules`. */
  main: string | null;
  /** Every worktree it has, the main one first, as git listed them — a
   *  submodule's own working tree in place of its git dir (#612), and so for
   *  a git dir apart from its working tree (`git init --separate-git-dir`),
   *  which is left out when the folder asked of does not tell where that
   *  working tree is (#763). */
  worktrees: WorktreeEntry[];
};

/** `dir` as the OS spells it, or as given when it cannot be resolved. */
function realpath(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    try {
      return fs.realpathSync(dir);
    } catch {
      return dir;
    }
  }
}

/** Every worktree git lists for `run` within `deadline`, the main one first;
 *  null when it cannot. Listed once more, within the same deadline, when one
 *  was removed meanwhile (#800). */
async function listWithin(run: GitRunOptions, deadline: number): Promise<WorktreeEntry[] | null> {
  const list = () => runWithin(run, deadline, ["worktree", "list", "--porcelain"]);
  let listed = await list();
  if (
    listed?.kind === "ok" &&
    listed.exitCode !== 0 &&
    isWorktreeRemovedMeanwhileError(listed.stderr)
  ) {
    listed = await list();
  }
  return listed?.kind === "ok" && listed.exitCode === 0
    ? parseWorktreeList(listed.stdout.toString())
    : null;
}

/** Run git `args` in the folder `folder`: what it printed on a clean exit,
 *  or null when it failed or did not answer in time. */
type AskGitIn = (folder: string, args: readonly string[]) => Promise<string | null>;

/** The worktrees git listed, with the main one as a Tab shows it, and the
 *  folder of the repository's main working tree — null when it has none.
 *
 *  A submodule's "main worktree", as git lists it, is its git dir under the
 *  superproject's `.git/modules`: no working tree to open, so no main one —
 *  and its working tree, the one that git dir's `core.worktree` points to,
 *  is listed in its place (#612). A main folder git cannot say anything of
 *  in time — a disk not mounted now — is still the repository's main
 *  worktree, as listed. `gitDirListed`: the first one listed is still a git
 *  dir, whose working tree nothing in it tells. */
async function withMainWorkingTree(
  worktrees: WorktreeEntry[],
  ask: AskGitIn
): Promise<{ worktrees: WorktreeEntry[]; main: string | null; gitDirListed: boolean }> {
  const [first, ...rest] = worktrees;
  if (first === undefined || first.bare) return { worktrees, main: null, gitDirListed: false };
  const place = await ask(first.path, GIT_FOLDER_PLACE_ARGS);
  if (place === null || gitFolderPlaceFrom(place) !== "noWorkTree") {
    return { worktrees, main: first.path, gitDirListed: false };
  }
  // git resolves the git dir's `core.worktree`, relative to the git dir, and
  // answers its top as it spells every path it lists. None (a git dir made
  // by `--separate-git-dir`, which has no `core.worktree`) leaves it listed
  // as it is.
  const top = (await ask(first.path, ["rev-parse", "--show-toplevel"]))?.trim() ?? "";
  return top === ""
    ? { worktrees, main: null, gitDirListed: true }
    : { worktrees: [{ ...first, path: top }, ...rest], main: null, gitDirListed: false };
}

/**
 * The repository the working tree at `folder` belongs to; null when git
 * cannot say within its deadline (not a repository, a folder not there, git
 * failing). `timeoutMs` is that deadline, every git run of it included.
 */
export async function identifyRepository(
  folder: string,
  gitPath: string,
  timeoutMs = IDENTIFY_TIMEOUT_MS
): Promise<RepoIdentity | null> {
  const deadline = Date.now() + timeoutMs;
  // It may be a folder a scan found, which the user never opened (#765).
  const run = untrusted({ gitPath, repoPath: folder, deadline });
  const dirs = await findGitDirs(run);
  if (dirs === null) return null;
  const listed = await listWithin(run, deadline);
  if (listed === null) return null;
  const ask: AskGitIn = async (at, args) => {
    // Past the deadline, or killed at it: no answer, as for a folder not
    // there (#612).
    const answer = await runWithin(run, deadline, ["-C", at, ...args]);
    return answer?.kind === "ok" && answer.exitCode === 0 ? answer.stdout.toString() : null;
  };
  const { worktrees, main, gitDirListed } = await withMainWorkingTree(listed, ask);
  const key = realpath(dirs.commonDir);
  if (!gitDirListed) return { key, main, worktrees };
  // The git dir is no worktree. Its working tree is the one `folder` is in,
  // unless that is a linked one, with a git dir of its own (#763).
  const [gitDir, ...linked] = worktrees;
  const top =
    realpath(dirs.gitDir) === key
      ? ((await ask(folder, ["rev-parse", "--show-toplevel"]))?.trim() ?? "")
      : "";
  return { key, main, worktrees: top === "" ? linked : [{ ...gitDir, path: top }, ...linked] };
}

/** Every worktree of the repository `git` is bound to, the main one first —
 *  a submodule's own working tree in place of the git dir git lists for it
 *  (#612). Throws when git cannot list them. */
export async function loadWorktrees(git: SimpleGit): Promise<WorktreeEntry[]> {
  const listed = await listWorktrees(git);
  const { worktrees } = await withMainWorkingTree(listed, (at, args) =>
    git.raw(["-C", at, ...args]).catch(() => null)
  );
  return worktrees;
}

/** When the worktree at `folder` last changed, and whether it has changes not
 *  committed (`worktreeActivity`, #763): what a host orders worktrees by. */
export function loadWorktreeActivity(folder: string, gitPath: string): Promise<WorktreeActivity> {
  return worktreeActivity({ gitPath, repoPath: folder });
}

/** Why a worktree is not one to switch to: it has no working tree (bare),
 *  git would prune it, its folder is not there now, the folder is there but
 *  is no longer the top of a working tree, it is the top of another
 *  repository's (the folder replaced since it was listed), or — a working
 *  tree of the repository all the same, moved or copied by hand — git does
 *  not list it among the repository's worktrees (#610). */
export type WorktreeUnusable =
  | "bare"
  | "prunable"
  | "missing"
  | "notWorkingTree"
  | "otherRepository"
  | "notListed";

/** What the disk and git tell of a folder without the repository's list:
 *  every reason but `notListed`. */
export type FolderUnusable = Exclude<WorktreeUnusable, "notListed">;

/** Why `entry`, as git listed it, is not one to switch to, by the listing
 *  alone: bare, or prunable; null when the listing lets it be. The one rule
 *  a listed worktree is offered by — to the graph, in the Worktrees view —
 *  and the first of the checks before a Tab shows it (`worktreeUnusable`,
 *  #610). */
export function listedWorktreeUnusable(entry: WorktreeEntry): "bare" | "prunable" | null {
  if (entry.bare) return "bare";
  if (entry.prunable) return "prunable";
  return null;
}

/** The common dir of the working tree at `folder`, as the OS spells it
 *  (`RepoIdentity.key`); null when git cannot say. */
async function commonDirOf(folder: string, gitPath: string): Promise<string | null> {
  const dirs = await findGitDirs({ gitPath, repoPath: folder });
  return dirs === null ? null : realpath(dirs.commonDir);
}

/** Whether `entry`, listed as a worktree of the repository `repository` —
 *  its key, the common dir `identifyRepository` answers — is a working tree
 *  of that repository to show now; asked of the disk and of git, off the
 *  caller's thread. Told by the repository's key, not by a folder of it: the
 *  one a Tab shows may have been deleted meanwhile (#610). */
export async function worktreeUnusable(
  entry: WorktreeEntry,
  repository: string,
  gitPath: string
): Promise<FolderUnusable | null> {
  return unusableOf(entry, repository, gitPath);
}

/** `worktreeUnusable`, `repository` null when git cannot say which
 *  repository it is: a folder that is a working tree's top is then taken as
 *  another repository's — after every check that tells it is none (#610). */
async function unusableOf(
  entry: WorktreeEntry,
  repository: string | null,
  gitPath: string
): Promise<FolderUnusable | null> {
  const listed = listedWorktreeUnusable(entry);
  if (listed !== null) return listed;
  if (!(await isUsableRepoPathAsync(entry.path))) return "missing";
  if ((await gitFolderPlaceFor(entry.path, gitPath)) !== "workTreeTop") return "notWorkingTree";
  if (repository === null) return "otherRepository";
  return (await commonDirOf(entry.path, gitPath)) === repository ? null : "otherRepository";
}

/** Not listed by git: neither bare nor prunable, as far as anything tells. */
const unlisted = (folder: string): WorktreeEntry => ({
  path: folder,
  branch: null,
  head: null,
  detached: false,
  bare: false,
  locked: false,
  lockedReason: null,
  prunable: false,
  prunableReason: null
});

/**
 * Why the folder `worktree` is not a worktree of the repository keyed
 * `repository` (`RepoIdentity.key`) to show now; null when it is: the
 * checks before a Tab shows it (#610). The repository's worktrees are listed
 * from its common dir — not from a folder of it, which may be gone — and
 * `worktree` is told by its entry there (`worktreeUnusable`). One git does
 * not list — spelled as listed or resolved to a listed folder — is refused:
 * as the disk and its common dir tell it, or, a working tree of the
 * repository all the same (moved or copied by hand), as `notListed`. Git
 * that cannot list them in time leaves the disk and the common dir alone
 * to tell.
 */
export async function worktreeUnusableIn(
  worktree: string,
  repository: string,
  gitPath: string
): Promise<WorktreeUnusable | null> {
  const run = {
    gitPath,
    repoPath: repository,
    deadline: Date.now() + IDENTIFY_TIMEOUT_MS
  };
  const listed = await listWithin(run, run.deadline);
  let entries: WorktreeEntry[] = [];
  if (listed !== null) {
    ({ worktrees: entries } = await withMainWorkingTree(listed, async (at, args) => {
      const answer = await runWithin(run, run.deadline, ["-C", at, ...args]);
      return answer?.kind === "ok" && answer.exitCode === 0 ? answer.stdout.toString() : null;
    }));
  }
  // As listed, or — spelled otherwise: a link, a short name — the folder the
  // OS resolves it to, or Node's own resolution where the OS's fails (some
  // network drives, RAM disks); asked off the caller's thread.
  const resolved = async (folder: string) => (await realpathInBackground(folder)) ?? folder;
  let entry = entries.find((one) => one.path === worktree);
  if (entry === undefined) {
    const spelled = await resolved(worktree);
    const each = await Promise.all(entries.map((one) => resolved(one.path)));
    entry = entries[each.indexOf(spelled)];
  }
  if (entry !== undefined) return worktreeUnusable(entry, repository, gitPath);
  const why = await worktreeUnusable(unlisted(worktree), repository, gitPath);
  return why === null && listed !== null ? "notListed" : why;
}

/** Whether the linked worktree at `folder` was pruned: its `.git` file names
 *  a Git folder in its repository's `worktrees` that is no longer there,
 *  while the repository is. A repository not there — its disk not mounted —
 *  tells nothing (#607). */
async function prunedWorktree(folder: string): Promise<boolean> {
  let gitFile: string;
  try {
    gitFile = await fs.promises.readFile(path.join(folder, ".git"), "utf8");
  } catch {
    // No `.git` file: a `.git` folder, or none.
    return false;
  }
  const named = /^gitdir:\s*(.+?)\s*$/m.exec(gitFile)?.[1];
  if (named === undefined) return false;
  const gitDir = path.resolve(folder, named);
  const worktrees = path.dirname(gitDir);
  if (path.basename(worktrees) !== "worktrees") return false;
  const there = (p: string) =>
    fs.promises.stat(p).then(
      () => true,
      () => false
    );
  if (await there(gitDir)) return false;
  return there(path.join(path.dirname(worktrees), "HEAD"));
}

/** Why `entry` — a worktree a host kept, not one git lists now, so neither
 *  bare nor prunable — is not one of `repository`'s (a working tree of it)
 *  to show now, as `worktreeUnusable` says — a working tree's top taken as
 *  another repository's while git cannot say which repository `repository`
 *  is; "unknown" when that cannot be told now: git that
 *  cannot run, refuses the folder for its owner or ends otherwise, or a Git
 *  folder it needs not reachable (`repoPresence`). A linked worktree git
 *  pruned while its folder stayed is no working tree (#607). */
export async function storedWorktreeUnusable(
  entry: WorktreeEntry,
  repository: string,
  gitPath: string
): Promise<FolderUnusable | "unknown" | null> {
  if (!(await isUsableRepoPathAsync(entry.path))) return "missing";
  if (await prunedWorktree(entry.path)) return "notWorkingTree";
  const presence = await repoPresence(entry.path, gitPath);
  if (presence.kind === "unknown") return "unknown";
  if (presence.kind === "notRepo") return "notWorkingTree";
  return unusableOf(entry, await commonDirOf(repository, gitPath), gitPath);
}
