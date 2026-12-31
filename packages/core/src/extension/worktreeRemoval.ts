/**
 * Removing a linked worktree (#510), asked through the host's `Prompts` as
 * the other worktree commands are. The worktree's folder is scanned first for
 * links to folders — a junction on Windows, a symlink elsewhere — since
 * `git worktree remove` has been seen to follow a junction and delete what it
 * points to: each one is taken out before git runs, and put back if the
 * worktree stays. The host lets go of the worktree in between (`release`):
 * a Tab on it goes back to the main worktree, one showing it alone is closed,
 * and with it every watcher on the folder.
 *
 * Whether it went through is read off the repository and the disk afterwards
 * (ADR-0030), not off git's output: whether git still lists the worktree,
 * and whether its folder is still there.
 *
 * A worktree whose folder holds another one git lists — in a folder git
 * ignores, say, so that git sees nothing to lose — is not removed: git would
 * delete that one with it, whatever is not committed there included (#778).
 * Nor is it while the disk does not say in time where one of them is.
 *
 * One git does not list there — another repository's worktree or clone, or a
 * worktree listed where it was before the outer one was moved — is told by its
 * `.git`, on the same walk over the folder that finds the links: it is lost
 * only once the user said so, told which folder it is; a batch skips the row.
 * With a locked one in it, or one that may be, the worktree is not removed
 * (#793).
 *
 * Changes an operation in progress set aside (`--autostash`) go with the
 * worktree too, and git neither lists nor refuses over them: they are looked
 * for here, and lost only once the user said so (#779).
 *
 * Submodules initialised in the worktree make git refuse it, clean or not:
 * they are looked for here too, and deleted, by `--force`, only once the user
 * said so (#783). That is no word on its changes, which are asked for still.
 *
 * A batch (`removeMany`, #758) takes the rows the user asked for at once,
 * each told what of what it would lose goes too: one at a time, each
 * scanned, let go of and judged as above, nothing asked or said — what came
 * of each row is returned, for the caller to say at once. A row inside
 * another goes before it.
 *
 * A row git listed as prunable — its folder is not there — has only git's
 * record of it to go: nothing on the disk is scanned or deleted for it.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { listWorktrees } from "@ging/core/backend/queries/listWorktrees";
import {
  lockOf,
  NotInTime,
  type RealpathInTime,
  withoutSubmodules
} from "@ging/core/backend/queries/nestedRepos";
import {
  type ChangedEntry,
  changesIn,
  SHOW_UNTRACKED,
  stagedOnly
} from "@ging/core/backend/queries/worktreeChanges";
import { inProgressIn, linkedGitDirs } from "@ging/core/backend/queries/worktreeInProgress";
import { submodulesIn } from "@ging/core/backend/queries/worktreeSubmodules";
import { formatGitError } from "@ging/core/backend/utils/gitError";
import {
  type RealpathInBackground,
  realpathInBackground,
  repoContainingPath
} from "@ging/core/backend/utils/repoMatch";
import type { HostLogger, L10n, Prompts } from "@ging/core/host/ports";
import type { WorktreeEntry } from "@ging/shared/backend/types";

/** A link to a folder inside the worktree: where it is, and what it points
 *  to, as the link itself spells it. */
export type WorktreeLink = { path: string; target: string };

/** What a walk over a worktree's folder found: its links to folders, and the
 *  folders in it that hold a `.git`, a repository each. */
export type WorktreeScan = { links: WorktreeLink[]; repos: string[] };

/** What the removal does on disk, apart from git: a seam the tests take. */
export type WorktreeRemovalDisk = {
  /** Every link to a folder and every repository under `root`, `root` itself
   *  left out, however deep, ignored folders included; no link is followed.
   *  Rejects once `signal` aborts. The one walk a removal makes. */
  scan(root: string, signal: AbortSignal): Promise<WorktreeScan>;
  /** Take the link at `link` out, leaving what it points to. */
  unlink(link: string): Promise<void>;
  /** Make `link` again, pointing at its target. */
  relink(link: WorktreeLink): Promise<void>;
  /** Whether anything is at `folder`. */
  exists(folder: string): Promise<boolean>;
  /** The path the disk has `folder` at; null when it cannot be resolved. May
   *  never settle, on a mount that answers nothing. */
  realpath: RealpathInBackground;
};

/** How many folders a scan reads at once. */
const SCAN_WIDTH = 16;

/** What a scan reads of the disk: a seam the tests take. */
export type ScanFs = {
  /** The entries of `dir`, each typed. */
  readdir(dir: string): Promise<Pick<fs.Dirent, "name" | "isDirectory" | "isSymbolicLink">[]>;
  lstat(entry: string): Promise<Pick<fs.Stats, "isDirectory" | "isSymbolicLink">>;
  stat(entry: string): Promise<Pick<fs.Stats, "isDirectory">>;
  readlink(link: string): Promise<string>;
};

/** The disk as it is, for a scan. */
const nodeScanFs: ScanFs = {
  readdir: (dir) => fs.promises.readdir(dir, { withFileTypes: true }),
  lstat: (entry) => fs.promises.lstat(entry),
  stat: (entry) => fs.promises.stat(entry),
  readlink: (link) => fs.promises.readlink(link)
};

/** Whether `entry` is a link to a folder: by `lstat`, not by how the folder
 *  listing typed it — a platform may type a junction as a folder. */
async function linkToFolder(scanFs: ScanFs, entry: string): Promise<"link" | "folder" | null> {
  const stat = await scanFs.lstat(entry).catch(() => null);
  if (stat === null) return null;
  if (stat.isSymbolicLink()) {
    const to = await scanFs.stat(entry).catch(() => null);
    return to?.isDirectory() === true ? "link" : null;
  }
  return stat.isDirectory() ? "folder" : null;
}

/**
 * Every link to a folder under `root` — a junction or a symlink to a folder —
 * and every folder under it that holds a `.git`, a folder or a file, however
 * deep, in ignored folders too, no link followed: each folder is read once for
 * both. A folder that cannot be read is passed over: git cannot go into it
 * either. `root` not there has none. Either way no folder is read from then on,
 * it rejects: with the signal's reason as soon as `signal` aborts — a read that
 * never returns, on a mount that answers nothing, holds nothing up; or with
 * what failed — a link whose target cannot be read — once no folder is being
 * read, so a scan started after it never runs alongside it.
 */
export async function scanFolder(
  root: string,
  signal: AbortSignal,
  scanFs: ScanFs = nodeScanFs
): Promise<WorktreeScan> {
  const links: WorktreeLink[] = [];
  const repos: string[] = [];
  const pending: string[] = [root];
  let reading = 0;
  /** Why the scan stopped: no folder is read once it is set. */
  let stopped: { reason: unknown } | null = null;
  /** Gone: stopped, and rejected at once, whatever is still being read. */
  let onAbort: (() => void) | undefined;
  await new Promise<void>((resolve, reject) => {
    onAbort = () => {
      stopped ??= { reason: signal.reason };
      reject(signal.reason);
    };
    const next = () => {
      if (signal.aborted) {
        onAbort?.();
        return;
      }
      if (stopped !== null) {
        // Rejected once the folders being read are: nothing reads on after.
        if (reading === 0) reject(stopped.reason);
        return;
      }
      while (reading < SCAN_WIDTH && pending.length > 0) {
        const dir = pending.pop()!;
        reading++;
        void readOne(dir).then(
          () => {
            reading--;
            next();
          },
          (e: unknown) => {
            reading--;
            stopped ??= { reason: e };
            next();
          }
        );
      }
      if (reading === 0 && pending.length === 0) resolve();
    };
    const readOne = async (dir: string) => {
      let entries: Awaited<ReturnType<ScanFs["readdir"]>>;
      try {
        entries = await scanFs.readdir(dir);
      } catch {
        return;
      }
      if (dir !== root && entries.some((entry) => entry.name === ".git")) repos.push(dir);
      // Every entry looked at before it settles, one failing or not: none is
      // still being read once it has.
      const looked = await Promise.allSettled(
        entries
          .filter((entry) => entry.isSymbolicLink() || entry.isDirectory())
          .map(async (entry) => {
            const full = path.join(dir, entry.name);
            const kind = await linkToFolder(scanFs, full);
            if (kind === "folder") pending.push(full);
            else if (kind === "link") {
              links.push({ path: full, target: await scanFs.readlink(full) });
            }
          })
      );
      const failed = looked.find((result) => result.status === "rejected");
      if (failed !== undefined) throw failed.reason;
    };
    signal.addEventListener("abort", onAbort, { once: true });
    next();
  }).finally(() => {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  });
  return {
    links: links.toSorted((a, b) => a.path.localeCompare(b.path)),
    repos: repos.toSorted()
  };
}

/** The disk as it is. */
export const nodeWorktreeDisk: WorktreeRemovalDisk = {
  scan: scanFolder,
  unlink: async (link) => {
    try {
      await fs.promises.unlink(link);
    } catch (e: unknown) {
      // A junction Windows will not unlink is a folder to it: `rmdir` takes
      // the junction out, and refuses a real folder that holds anything.
      if (process.platform !== "win32") throw e;
      await fs.promises.rmdir(link);
    }
  },
  // A junction on Windows, which needs no privilege a symlink to a folder
  // does; its target is made absolute, from the link's own folder.
  relink: ({ path: link, target }) =>
    fs.promises.symlink(target, link, process.platform === "win32" ? "junction" : "dir"),
  exists: (folder) =>
    fs.promises.lstat(folder).then(
      () => true,
      () => false
    ),
  realpath: realpathInBackground
};

export type WorktreeRemovalDeps = {
  l10n: L10n;
  /** A client bound to the working tree `repo`. */
  gitClientFor: (repo: string) => SimpleGit;
  logger?: Pick<HostLogger, "log">;
  /** The disk; `nodeWorktreeDisk` unless a test says otherwise. */
  disk?: Partial<WorktreeRemovalDisk>;
};

/** What letting go of the worktree does, as the first question says it. */
export type WorktreeLeaving = {
  /** The Tab asking shows it: it goes back to the main worktree first. */
  switchBack: boolean;
  /** Another Tab shows it — a standalone worktree Tab — or a folder in it
   *  — a repository nested there: those Tabs are closed first. */
  closeTab: boolean;
};

export type WorktreeRemovalRequest = {
  /** A working tree of the same repository that stays — its main worktree —
   *  where git runs. */
  repo: string;
  /** The worktree to remove, as git lists it. */
  worktree: string;
  /** Where to ask and say: the page that asked, or the one its Tab shows
   *  once it has gone back to the main worktree. */
  prompts: Pick<Prompts, "choose" | "showError">;
  leaving: WorktreeLeaving;
  /** Aborted once the page that asked is gone: the scan stops, and nothing
   *  is removed. Looked at up to `release` only — that may close the page. */
  signal: AbortSignal;
  /** Let go of the worktree (`WorktreeLeaving`), every watcher on it stopped
   *  when this settles. False when it did not: a busy Tab the user kept. */
  release(): Promise<boolean>;
  /** The worktree stayed after `release`: open again, behind the others,
   *  the Tab it closed. */
  reopen(): void;
  /** Show `folder` in the system's file manager. */
  reveal(folder: string): void;
  /** Git ran: whatever lists the worktrees reads them again. */
  refresh(): void;
};

/** What came of a removal: removed; removed but its folder left; still there,
 *  which was said; or nothing done — dismissed, or the page gone — or not
 *  started, another one running. */
export type WorktreeRemovalOutcome = "removed" | "folderLeft" | "failed" | "cancelled" | "busy";

/** One worktree of a batch (`removeMany`), the user having asked for it
 *  already, with what it would lose or not. */
export type WorktreeBatchItem = Pick<
  WorktreeRemovalRequest,
  "repo" | "worktree" | "reopen" | "refresh"
> & {
  /** What it would lose — changes not committed, files git does not track —
   *  goes too (`--force`): the user ticked it so. Not: the row fails if git
   *  refuses it for them, nothing asked. */
  force: boolean;
  /** The changes its rebase or merge set aside (`--autostash`) go too: the
   *  user ticked it told so, which `force` does not say (#779). Not: the row
   *  fails if there are any, nothing asked. */
  loseAutostash: boolean;
  /** Its submodules go too, with what is only in them: the user ticked it told
   *  so, which `force` does not say (#783). Not: the row fails if it has any
   *  initialised, nothing asked. */
  loseSubmodules: boolean;
  /** The user was shown it as prunable: only git's record of it goes, and the
   *  row is skipped if its folder is there again. */
  prunable: boolean;
  /** Let go of the worktree, right before it is removed (as
   *  `WorktreeRemovalRequest.release`): null once it is; else why it cannot
   *  be now, which skips the row, nothing removed. */
  release(): Promise<string | null>;
};

/** What came of one row of a batch: removed; removed but its folder left;
 *  still there; skipped, as another worktree or a clone is in it, or may be,
 *  or it could not be let go of; or not run, the batch stopped before it. Each
 *  with what to say of it. */
export type WorktreeBatchOutcome =
  | { kind: "removed" }
  | { kind: "folderLeft"; reason: string }
  | { kind: "failed"; reason: string }
  | { kind: "skipped"; reason: string }
  | { kind: "notRun" };

/** The repositories in a worktree's folder that git does not list there. */
type InnerRepos = {
  /** Why the worktree cannot go for one that is a locked worktree, or whose
   *  disk does not say in time; null when none is. */
  kept: string | null;
  /** Why it cannot go for one that may be locked, its repository not found to
   *  ask: one of `others`; null when none is. */
  unsure: string | null;
  /** Either, as it is by now: one may have been locked since. */
  keptNow: () => Promise<string | null>;
  /** The ones that go only once the user said so: its submodules are not among
   *  them, asked about by themselves (#783). None told when it is kept. */
  others: string[];
};

/** The worktree being removed, as git runs and its result is judged. */
type RemovalTarget = Pick<WorktreeRemovalRequest, "repo" | "worktree" | "reopen" | "refresh">;

/** What a removal loses, each asked for by itself: changes not committed and
 *  files git does not track, what an operation in progress set aside, or the
 *  submodules initialised in it. */
type Loss = "changes" | "autostash" | "submodules";

/** The question each loss is asked in, which also says why a batch's row not
 *  told to lose it stays. */
const LOSS_PROMPT: Record<Loss, { prompt: string; detail: string }> = {
  changes: { prompt: "worktree.remove.forcePrompt", detail: "worktree.remove.forceDetail" },
  autostash: {
    prompt: "worktree.remove.autostashPrompt",
    detail: "worktree.remove.autostashDetail"
  },
  submodules: {
    prompt: "worktree.remove.submodulesPrompt",
    detail: "worktree.remove.submodulesDetail"
  }
};

/** What git's run came to, read off the repository and the disk, and what to
 *  say of it. */
type Judged = Extract<WorktreeBatchOutcome, { kind: "removed" | "folderLeft" | "failed" }>;

export type WorktreeRemoval = ReturnType<typeof createWorktreeRemoval>;

/** `file`, under `root`, as git spells it from there. */
const toGitPath = (root: string, file: string) => path.relative(root, file).replace(/\\/g, "/");

/** `changed`, a path git lists, as the link it may be: Git for Windows lists an
 *  untracked junction as the folder it reaches, `?? shared/`, with the slash a
 *  folder takes. */
const asLinkPath = (changed: string) => (changed.endsWith("/") ? changed.slice(0, -1) : changed);

/** `gitPath` in the one spelling a name has here: macOS takes composed and
 *  decomposed letters for the same name, and git spells it composed whichever
 *  the disk keeps. Elsewhere they are two names. */
const sameName = (gitPath: string) =>
  process.platform === "darwin" ? gitPath.normalize("NFC") : gitPath;

/** How long links are looked through for `onlyLinksToFolders`, in all. */
const LOOK_MS = 2_000;

/** What each look through a link under way will come to, by where it goes. One
 *  that never returns holds a thread every other file read needs, so asking
 *  again waits for it instead of taking another. */
const looking = new Map<string, Promise<boolean>>();

/** Whether `link` leads to a folder. */
async function leadsToFolder(link: string): Promise<boolean> {
  const target = await nodeScanFs.readlink(link).catch(() => "");
  const to = path.isAbsolute(target) ? target : link;
  const already = looking.get(to);
  if (already !== undefined) return already;
  const look = nodeScanFs
    .stat(to)
    .then(
      (stat) => stat.isDirectory(),
      () => false
    )
    .finally(() => looking.delete(to));
  looking.set(to, look);
  return look;
}

/**
 * Whether every one of `changed` — paths git lists in `worktree` — is a link to
 * a folder, which a removal takes for no loss. The answer the removal gets from
 * its scan for links, without the scan: only the paths listed are looked at. A
 * path past a link is not one, as the scan follows none. Null when what a link
 * points to does not answer in time, a mount that is gone: that every path is a
 * link at all is told first, without following any.
 */
export async function onlyLinksToFolders(
  worktree: string,
  changed: readonly string[]
): Promise<boolean | null> {
  const links: string[] = [];
  for (const listed of changed) {
    const parts = asLinkPath(listed).split("/");
    let at = worktree;
    for (const [i, part] of parts.entries()) {
      at = path.join(at, part);
      // eslint-disable-next-line no-await-in-loop -- in turn: none after the first that is not one
      const stat = await nodeScanFs.lstat(at).catch(() => null);
      const fits = i === parts.length - 1 ? stat?.isSymbolicLink() : stat?.isDirectory();
      if (fits !== true) return false;
    }
    links.push(at);
  }
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LOOK_MS);
  });
  const all = Promise.all(links.map(leadsToFolder)).then((folders) => folders.every(Boolean));
  return Promise.race([all, late]).finally(() => clearTimeout(timer));
}

/** `folder` with "/" between folders. Elsewhere than on Windows `\` is a
 *  letter of a name like any other: `foo\bar` is beside `foo`, not in it. */
const slashed = (folder: string) => (path.sep === "\\" ? folder.replace(/\\/g, "/") : folder);

/** Each way a folder is spelled, with "/": as given, and as the disk has it. */
type Spellings = readonly string[];

/** A folder's spellings; `late` when its real path did not come in time, so
 *  that it may be elsewhere than they say. */
type Place = { spelled: Spellings; late: boolean };

/** Reads where a folder is. */
type ReadPlace = (folder: string) => Promise<Place>;

/** How long a real path is waited for: a listed worktree may be on a mount
 *  that answers nothing, which must not hold the removal up. */
const REALPATH_WAIT_MS = 2_000;

/** How long one that did not come in that time is waited for when it is asked
 *  for again: long enough for a disk that has woken up since. */
const REALPATH_WAIT_AGAIN_MS = 100;

/** Reads places for one removal, or one batch, waiting in full for a real
 *  path only once. */
function placeReader(realpath: RealpathInBackground): ReadPlace {
  const silent = new Set<string>();
  return async (folder) => {
    let timer: NodeJS.Timeout | undefined;
    const timeUp = new Promise<undefined>((resolve) => {
      timer = setTimeout(
        () => resolve(undefined),
        silent.has(folder) ? REALPATH_WAIT_AGAIN_MS : REALPATH_WAIT_MS
      );
    });
    const real = await Promise.race([realpath(folder), timeUp]);
    clearTimeout(timer);
    const late = real === undefined;
    if (late) silent.add(folder);
    else silent.delete(folder);
    return {
      spelled: [folder, ...(typeof real === "string" ? [real] : [])].map(slashed),
      late
    };
  };
}

/** What `work` comes to, or null as soon as `signal` aborts: `work` only
 *  reads, and may go on unheard. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<{ value: T } | null> {
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(null);
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work
      .then((value) => resolve({ value }), reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Where the folder at `inner` is by the one at `outer`: that one, in it, or
 *  neither; "unknown" when neither by what is known, a real path being late. */
function placeBy(inner: Place, outer: Place): "same" | "inside" | "outside" | "unknown" {
  if (inner.spelled.some((spelled) => outer.spelled.includes(spelled))) return "same";
  if (inner.spelled.some((spelled) => repoContainingPath(spelled, [...outer.spelled]) !== null)) {
    return "inside";
  }
  return inner.late || outer.late ? "unknown" : "outside";
}

/** The indexes of `folders`, in order but for one known to be inside another,
 *  which comes before it. Two may each be inside the other, by one of their
 *  spellings each: those come in either order, each keeping the other. */
async function innerFirst(folders: readonly string[], placeOf: ReadPlace): Promise<number[]> {
  const places = await Promise.all(folders.map(placeOf));
  const order: number[] = [];
  const visited = new Set<number>();
  const visit = (at: number) => {
    if (visited.has(at)) return;
    visited.add(at);
    places.forEach((inner, index) => {
      if (placeBy(inner, places[at]) === "inside") visit(index);
    });
    order.push(at);
  };
  folders.forEach((_, index) => visit(index));
  return order;
}

/** `link` as a list line: its place in `root`, and what it points to. */
const linkLine = (root: string, link: WorktreeLink) =>
  `${toGitPath(root, link.path)} → ${link.target}`;

export function createWorktreeRemoval(deps: WorktreeRemovalDeps) {
  const { l10n } = deps;
  const disk: WorktreeRemovalDisk = { ...nodeWorktreeDisk, ...deps.disk };
  /** A removal under way: a second is not started meanwhile. */
  let running = false;

  /** What `worktree`, of `repo`'s, has to lose, its submodules' changes
   *  included; null when git cannot say. */
  const changes = (repo: string, worktree: string) => changesIn(deps.gitClientFor(repo), worktree);

  /** Whether `worktree` has anything to lose; null when git cannot say. */
  const dirty = async (repo: string, worktree: string): Promise<boolean | null> => {
    const changed = await changes(repo, worktree);
    return changed === null ? null : changed.length > 0;
  };

  /** What `worktree` has to lose besides its changes: whether an operation in
   *  progress set any aside, and the submodules initialised in it. Neither,
   *  when its git dir is not found: git, run in the same repository to remove
   *  it, does not find it either, and says so. */
  const alsoLost = async (
    repo: string,
    worktree: string
  ): Promise<{ autostash: boolean; submodules: string[] | null }> => {
    const client = deps.gitClientFor(repo);
    const gitDir = await (await linkedGitDirs(client))(worktree);
    if (gitDir === null) return { autostash: false, submodules: null };
    const [inProgress, submodules] = await Promise.all([
      inProgressIn(client, gitDir),
      submodulesIn(client, gitDir, worktree)
    ]);
    return { autostash: inProgress?.autostash === true, submodules };
  };

  /** Whether git lists `worktree` among `repo`'s; null when it cannot say. */
  const registered = async (repo: string, worktree: string): Promise<boolean | null> => {
    try {
      const listed = await listWorktrees(deps.gitClientFor(repo));
      return listed.some((entry) => entry.path === worktree);
    } catch {
      return null;
    }
  };

  /** Why `worktree` cannot go for what is in its folder: another worktree git
   *  lists for `repo`, the main one included, or one of `stayed` — the rows
   *  of its batch not removed — which `git worktree remove` would delete with
   *  it (#778); or git cannot list them, or the disk does not say in time
   *  where one is, which may then be in it. Null when none is there. One
   *  whose folder is gone has nothing to delete — but a locked one's may be on
   *  a disk not mounted now. */
  const heldBy = async (
    { repo, worktree }: Pick<RemovalTarget, "repo" | "worktree">,
    placeOf: ReadPlace,
    stayed: readonly string[] = []
  ): Promise<string | null> => {
    const locked = new Map(stayed.map((folder) => [folder, false]));
    try {
      const listed = await listWorktrees(deps.gitClientFor(repo));
      for (const entry of listed) locked.set(entry.path, entry.locked);
    } catch (e: unknown) {
      return l10n.t("worktree.remove.failed", worktree) + ": " + formatGitError(e);
    }
    const outer = await placeOf(worktree);
    const held: string[] = [];
    const unplaced: string[] = [];
    await Promise.all(
      [...locked].map(async ([folder, isLocked]) => {
        const inner = await placeOf(folder);
        const by = placeBy(inner, outer);
        if (by === "unknown") unplaced.push(folder);
        // A late one's folder is not asked for: that may never come either.
        else if (by === "inside" && (isLocked || inner.late || (await disk.exists(folder)))) {
          held.push(folder);
        }
      })
    );
    if (held.length > 0) {
      return l10n.t("worktree.remove.holdsWorktree", worktree, held.toSorted().join(", "));
    }
    if (unplaced.length === 0) return null;
    // Its own place not known, that is why none of the others' is.
    const late = outer.late ? [worktree] : unplaced.toSorted();
    return l10n.t("worktree.remove.placeUnknown", worktree, late.join(", "));
  };

  /** The repositories among `found`, the folders in `worktree` that hold a
   *  `.git`. `left`: the ones of the rows of its batch whose folder stayed,
   *  and those rows themselves: gone, all but what git could not delete, their
   *  `.git` maybe, each asked about with its row. */
  const innerRepos = async (
    { repo, worktree }: Pick<RemovalTarget, "repo" | "worktree">,
    found: readonly string[],
    placeOf: ReadPlace,
    left: readonly string[] = []
  ): Promise<InnerRepos> => {
    if (found.length === 0)
      return { kept: null, unsure: null, keptNow: async () => null, others: [] };
    const leftAt = await Promise.all(left.map(placeOf));
    const repos: string[] = [];
    for (const folder of found) {
      // eslint-disable-next-line no-await-in-loop -- none is read unless a row's folder stayed
      const at = leftAt.length === 0 ? null : await placeOf(folder);
      if (at === null || !leftAt.some((one) => placeBy(at, one) === "same")) repos.push(folder);
    }
    // Waited for as `placeOf` does: what is read in there is so only after it.
    const realpath: RealpathInTime = async (folder) => {
      const { spelled, late } = await placeOf(folder);
      if (late) throw new NotInTime(folder);
      return spelled[1] ?? null;
    };
    const saying = (key: string, folders: readonly string[]) =>
      folders.length === 0
        ? null
        : l10n.t(key, worktree, folders.map(slashed).toSorted().join(", "));
    const client = deps.gitClientFor(repo);
    const read = async (gitDir: string | null) => {
      const held: string[] = [];
      const unknown: string[] = [];
      const late = new Set<string>();
      await Promise.all(
        repos.map(async (folder) => {
          try {
            const lock = await lockOf(folder, worktree, gitDir, realpath);
            if (lock === "locked") held.push(folder);
            else if (lock === "unknown") unknown.push(folder);
          } catch (e: unknown) {
            if (!(e instanceof NotInTime)) throw e;
            late.add(e.folder);
          }
        })
      );
      return {
        kept:
          saying("worktree.remove.holdsLocked", held) ??
          saying("worktree.remove.placeUnknown", [...late]),
        unsure: saying("worktree.remove.lockUnknown", unknown)
      };
    };
    try {
      const gitDir = await (await linkedGitDirs(client, realpath))(worktree);
      const { kept, unsure } = await read(gitDir);
      return {
        kept,
        unsure,
        keptNow: async () => {
          const now = await read(gitDir);
          return now.kept ?? now.unsure;
        },
        // Kept, none is asked about: git is not run where no disk answers.
        others:
          kept === null ? await withoutSubmodules(client, gitDir, worktree, repos, realpath) : []
      };
    } catch (e: unknown) {
      if (!(e instanceof NotInTime)) throw e;
      const kept = saying("worktree.remove.placeUnknown", [e.folder]);
      return { kept, unsure: null, keptNow: async () => kept, others: [] };
    }
  };

  /** Run git in `repo`; what it threw, or null. */
  const runGit = async (repo: string, args: string[]) => {
    try {
      await deps.gitClientFor(repo).raw(args);
      return null;
    } catch (e: unknown) {
      return e;
    }
  };

  /** `git worktree remove`; what it threw, or null. */
  const runRemove = (repo: string, worktree: string, force: boolean) =>
    runGit(repo, [
      ...SHOW_UNTRACKED,
      "worktree",
      "remove",
      ...(force ? ["--force"] : []),
      worktree
    ]);

  /** Asked whether to remove `worktree` with the `loss` it would take. */
  const askLoss = async (
    prompts: WorktreeRemovalRequest["prompts"],
    worktree: string,
    loss: Loss
  ) =>
    (await prompts.choose(l10n.t(LOSS_PROMPT[loss].prompt, worktree), {
      detail: l10n.t(LOSS_PROMPT[loss].detail),
      actions: [{ label: l10n.t("worktree.remove.forceAction"), value: true }]
    })) === true;

  /** Asked whether to remove `worktree` with the repositories `repos` in it. */
  const askRepos = async (
    prompts: WorktreeRemovalRequest["prompts"],
    worktree: string,
    repos: readonly string[]
  ) =>
    (await prompts.choose(l10n.t("worktree.remove.reposPrompt", worktree), {
      detail: [
        l10n.t("worktree.remove.reposDetail"),
        ...repos.map((folder) => toGitPath(worktree, folder))
      ].join("\n"),
      actions: [{ label: l10n.t("worktree.remove.forceAction"), value: true }]
    })) === true;

  /** The first question: what goes, and what happens before it does. */
  const askRemove = async (request: WorktreeRemovalRequest, links: readonly WorktreeLink[]) => {
    const { worktree, leaving } = request;
    const detail = [
      l10n.t("worktree.remove.confirmDetail"),
      ...(leaving.switchBack ? [l10n.t("worktree.remove.switchBack")] : []),
      ...(leaving.closeTab ? [l10n.t("worktree.remove.closeTab")] : []),
      ...(links.length === 0
        ? []
        : [l10n.t("worktree.remove.links"), ...links.map((link) => linkLine(worktree, link))])
    ].join("\n");
    return (
      (await request.prompts.choose(l10n.t("worktree.remove.confirm", worktree), {
        detail,
        actions: [{ label: l10n.t("worktree.remove.action"), value: true }]
      })) === true
    );
  };

  /** Put back each of `links` taken out; the ones that could not be. */
  const relinkAll = async (links: readonly WorktreeLink[]): Promise<WorktreeLink[]> => {
    const failed: WorktreeLink[] = [];
    for (const link of links) {
      try {
        // eslint-disable-next-line no-await-in-loop -- one at a time, each failure its own
        await disk.relink(link);
      } catch (e: unknown) {
        deps.logger?.log(`worktree.remove: cannot put back ${link.path}: ${String(e)}`);
        failed.push(link);
      }
    }
    return failed;
  };

  /** Read what came of git's run off the repository and the disk, and put
   *  things back as they were when the worktree stayed; what to say of it
   *  is returned, not said. */
  const judge = async (
    target: RemovalTarget,
    failure: unknown,
    unlinked: readonly WorktreeLink[],
    /** Clean but for its links before they were taken out, and changed
     *  past them after: why git, run without `--force`, refuses. */
    changedOnceUnlinked = false
  ): Promise<Judged> => {
    const { repo, worktree } = target;
    target.refresh();
    const listed = await registered(repo, worktree);
    const there = await disk.exists(worktree);
    // Git cannot list them: what the command itself said (ADR-0030).
    const stays = listed ?? failure !== null;
    if (!stays && !there) return { kind: "removed" };
    if (!stays) {
      // Git let go of it, but not of its folder: something holds it open.
      // Its links stay out: they would stand in a folder no worktree has.
      return { kind: "folderLeft", reason: l10n.t("worktree.remove.folderLeft", worktree) };
    }
    const gitLine = failure === null ? "" : formatGitError(failure);
    const said =
      there && changedOnceUnlinked
        ? l10n.t("worktree.remove.unlinkNeedsForce", worktree)
        : l10n.t("worktree.remove.failed", worktree);
    let why = said + (gitLine === "" ? "" : ": " + gitLine);
    if (there) {
      const notBack = await relinkAll(unlinked);
      if (notBack.length > 0) {
        why +=
          "\n" +
          [
            l10n.t("worktree.remove.notRelinked"),
            ...notBack.map((l) => linkLine(worktree, l))
          ].join("\n");
      }
      target.reopen();
    }
    return { kind: "failed", reason: why };
  };

  /** From `release` on: the worktree let go of, git run. `mayLose` says
   *  whether a loss `worktree` would take may be taken — asked, or told up
   *  front; not, nothing is removed and the worktree is let go of no more.
   *  `held` is `heldBy`, and whether one inside is locked, looked at again
   *  once git is to delete anything: a worktree may have been added inside, or
   *  locked, while the user was asked. "kept" for that. */
  const removeReleased = async (
    target: RemovalTarget,
    links: readonly WorktreeLink[],
    mayLose: (loss: Loss) => Promise<boolean>,
    held: () => Promise<string | null>
  ): Promise<Judged | { kind: "declined"; loss: Loss } | { kind: "kept"; reason: string }> => {
    const { repo, worktree } = target;
    const keptFor = (reason: string) => {
      target.reopen();
      return { kind: "kept" as const, reason };
    };
    const { autostash, submodules } = await alsoLost(repo, worktree);
    if (autostash && !(await mayLose("autostash"))) {
      target.reopen();
      return { kind: "declined", loss: "autostash" };
    }
    if (submodules !== null && !(await mayLose("submodules"))) {
      target.reopen();
      return { kind: "declined", loss: "submodules" };
    }
    if (links.length === 0) {
      const before = await held();
      if (before !== null) return keptFor(before);
      // With submodules only `--force` removes it, and git then checks
      // nothing: whether it has changes to lose is looked at here, before.
      const changed = submodules === null ? null : await dirty(repo, worktree);
      if (changed === true) {
        if (!(await mayLose("changes"))) {
          target.reopen();
          return { kind: "declined", loss: "changes" };
        }
        const since = await held();
        if (since !== null) return keptFor(since);
      }
      if (changed !== null) return judge(target, await runRemove(repo, worktree, true), []);
      let failure = await runRemove(repo, worktree, false);
      // Refused: with something to lose, asked whether to lose it.
      if (
        failure !== null &&
        (await registered(repo, worktree)) === true &&
        (await disk.exists(worktree)) &&
        (await dirty(repo, worktree)) === true
      ) {
        if (!(await mayLose("changes"))) {
          target.reopen();
          return { kind: "declined", loss: "changes" };
        }
        const since = await held();
        if (since !== null) return keptFor(since);
        failure = await runRemove(repo, worktree, true);
      }
      return judge(target, failure, []);
    }
    // Judged as it is before any link is taken out (#617): a link is no loss
    // — what it points to stays — so what lists only links is clean.
    const linkPaths = new Set(links.map((link) => sameName(toGitPath(worktree, link.path))));
    const onlyLinks = (changed: readonly ChangedEntry[]) =>
      changed.every(({ paths }) => paths.every((p) => linkPaths.has(sameName(asLinkPath(p)))));
    /** Content staged in a submodule, which a link may stand in for: a yes to
     *  deleting the submodules does not say it goes. */
    const stagedInSubmodule = (entry: ChangedEntry) =>
      stagedOnly(entry) &&
      submodules?.some((at) => entry.paths.some((p) => p.startsWith(`${at}/`))) === true;
    const before = await changes(repo, worktree);
    // Asked before any link is taken out: dismissed, the worktree is as it was.
    let force = false;
    if (before !== null && (!onlyLinks(before) || before.some(stagedInSubmodule))) {
      if (!(await mayLose("changes"))) {
        target.reopen();
        return { kind: "declined", loss: "changes" };
      }
      force = true;
    }
    const why = await held();
    if (why !== null) return keptFor(why);
    const unlinked: WorktreeLink[] = [];
    for (const link of links) {
      try {
        // eslint-disable-next-line no-await-in-loop -- in turn: none after one that failed
        await disk.unlink(link.path);
        unlinked.push(link);
      } catch (e: unknown) {
        // Git is not run with a link still in: it may follow it.
        return judge(target, e, unlinked);
      }
    }
    // Clean before: a tracked link taken out is a deletion git will not
    // remove without `--force`, so it is added — unasked, as nothing but the
    // links goes. Changed past the links meanwhile, in a submodule or not, it
    // is not: git refuses, and that is said as such. With submodules, whose
    // going was said yes to, git needs it anyway.
    let changedOnceUnlinked = false;
    if (!force && before !== null) {
      const after = await changes(repo, worktree);
      if (after !== null) {
        if (onlyLinks(after)) force = after.length > 0 || submodules !== null;
        else changedOnceUnlinked = true;
      }
    }
    return judge(target, await runRemove(repo, worktree, force), unlinked, changedOnceUnlinked);
  };

  /** One row of a batch the user was shown as prunable: let go of, and git's
   *  record of it cleared. `git worktree prune` does that whatever stands in
   *  the folder's place, and never deletes a folder, but clears every
   *  prunable one: it is run only when `asked`, the prunable rows of the
   *  batch, names them all. Otherwise `git worktree remove` clears this one
   *  alone, which git refuses while something without a `.git` is there. */
  const clearRecord = async (
    item: WorktreeBatchItem,
    asked: ReadonlySet<string>
  ): Promise<WorktreeBatchOutcome> => {
    const { repo, worktree } = item;
    const judged = async (failure: unknown): Promise<WorktreeBatchOutcome> => {
      const result = await judge(item, failure, []);
      // What stands in its place was never to be deleted.
      return result.kind === "folderLeft"
        ? { ...result, reason: l10n.t("worktree.remove.recordCleared", worktree) }
        : result;
    };
    // An earlier row's prune cleared it.
    if ((await registered(repo, worktree)) === false) return judged(null);
    const kept = await item.release();
    if (kept !== null) return { kind: "skipped", reason: kept };
    let listed: WorktreeEntry[];
    try {
      listed = await listWorktrees(deps.gitClientFor(repo));
    } catch (e: unknown) {
      item.reopen();
      return {
        kind: "failed",
        reason: l10n.t("worktree.remove.failed", worktree) + ": " + formatGitError(e)
      };
    }
    // Its disk mounted again, say: not what the user said yes to.
    if (listed.some((entry) => entry.path === worktree && !entry.prunable)) {
      item.reopen();
      return { kind: "skipped", reason: l10n.t("worktree.remove.folderBack", worktree) };
    }
    const all = listed.every((entry) => !entry.prunable || asked.has(entry.path));
    return judged(
      all ? await runGit(repo, ["worktree", "prune"]) : await runRemove(repo, worktree, false)
    );
  };

  /** One row of a batch, already asked for: scanned, let go of, git run,
   *  nothing asked or said. `stayed`: the rows before it not removed; `left`:
   *  the ones removed whose folder was not, and the repositories that were in
   *  it, which this row adds to. */
  const removeConfirmed = async (
    item: WorktreeBatchItem,
    placeOf: ReadPlace,
    { stayed, left }: { stayed: readonly string[]; left: string[] },
    signal: AbortSignal
  ): Promise<WorktreeBatchOutcome> => {
    const listedIn = () => heldBy(item, placeOf, stayed);
    const holding = await unlessAborted(listedIn(), signal);
    if (holding === null || signal.aborted) return { kind: "notRun" };
    if (holding.value !== null) return { kind: "skipped", reason: holding.value };
    let found: WorktreeScan;
    try {
      found = await disk.scan(item.worktree, signal);
    } catch (e: unknown) {
      if (signal.aborted) return { kind: "notRun" };
      return {
        kind: "failed",
        reason: l10n.t("worktree.remove.failed", item.worktree) + ": " + String(e)
      };
    }
    const inside = await unlessAborted(innerRepos(item, found.repos, placeOf, left), signal);
    // Stopped while it scanned: nothing done to it yet.
    if (inside === null || signal.aborted) return { kind: "notRun" };
    const { kept: keptFor, unsure, keptNow, others } = inside.value;
    if (keptFor !== null) return { kind: "skipped", reason: keptFor };
    if (others.length > 0) {
      const named = others.map(slashed).join(", ");
      return {
        kind: "skipped",
        reason: l10n.t("worktree.remove.holdsRepos", item.worktree, named)
      };
    }
    // Not one of the others: a submodule's folder.
    if (unsure !== null) return { kind: "skipped", reason: unsure };
    const kept = await item.release();
    if (kept !== null) return { kind: "skipped", reason: kept };
    const told: Record<Loss, boolean> = {
      changes: item.force,
      autostash: item.loseAutostash,
      submodules: item.loseSubmodules
    };
    const judged = await removeReleased(
      item,
      found.links,
      async (loss) => told[loss],
      async () => (await listedIn()) ?? keptNow()
    );
    if (judged.kind === "kept") return { kind: "skipped", reason: judged.reason };
    if (judged.kind === "folderLeft") left.push(item.worktree, ...found.repos);
    if (judged.kind !== "declined") return judged;
    // Not ticked to lose what it has: refused as git refuses its changes.
    return {
      kind: "failed",
      reason:
        l10n.t("worktree.remove.failed", item.worktree) +
        ": " +
        l10n.t(LOSS_PROMPT[judged.loss].prompt, item.worktree)
    };
  };

  return {
    /** A removal is under way: the scan included. */
    busy: () => running,

    /**
     * Remove the linked worktree `request.worktree`: its links to folders and
     * the repositories in it found, the user asked — of those repositories by
     * themselves — the worktree let go of, then git run. Resolves to what came
     * of it, which was said where `request.prompts` asks — except a removal
     * that went through, which says nothing. With another worktree git lists
     * in its folder, or one that is locked or may be, or one whose place the
     * disk does not say in time, it fails, nothing asked. While one runs,
     * another does nothing but say so where it was asked.
     */
    async remove(request: WorktreeRemovalRequest): Promise<WorktreeRemovalOutcome> {
      if (running) {
        void request.prompts.showError(l10n.t("worktree.remove.busy"));
        return "busy";
      }
      running = true;
      try {
        const placeOf = placeReader(disk.realpath);
        const listedIn = () => heldBy(request, placeOf);
        const holding = await unlessAborted(listedIn(), request.signal);
        if (holding === null || request.signal.aborted) return "cancelled";
        if (holding.value !== null) {
          void request.prompts.showError(holding.value);
          return "failed";
        }
        let found: WorktreeScan;
        try {
          found = await disk.scan(request.worktree, request.signal);
        } catch (e: unknown) {
          if (request.signal.aborted) return "cancelled";
          void request.prompts.showError(
            l10n.t("worktree.remove.failed", request.worktree) + ": " + String(e)
          );
          return "failed";
        }
        const { links } = found;
        const inside = await unlessAborted(
          innerRepos(request, found.repos, placeOf),
          request.signal
        );
        if (inside === null || request.signal.aborted) return "cancelled";
        const { keptNow, others } = inside.value;
        const kept = inside.value.kept ?? inside.value.unsure;
        if (kept !== null) {
          void request.prompts.showError(kept);
          return "failed";
        }
        if (!(await askRemove(request, links))) return "cancelled";
        if (
          others.length > 0 &&
          (request.signal.aborted || !(await askRepos(request.prompts, request.worktree, others)))
        ) {
          return "cancelled";
        }
        if (request.signal.aborted || !(await request.release())) return "cancelled";
        const judged = await removeReleased(
          request,
          links,
          (loss) => askLoss(request.prompts, request.worktree, loss),
          async () => (await listedIn()) ?? keptNow()
        );
        switch (judged.kind) {
          case "declined":
            return "cancelled";
          case "removed":
            return "removed";
          case "folderLeft": {
            const reveal = l10n.t("worktree.remove.reveal");
            const answer = await request.prompts.showError(judged.reason, reveal);
            if (answer === reveal) request.reveal(request.worktree);
            return "folderLeft";
          }
          case "kept":
          case "failed":
            void request.prompts.showError(judged.reason);
            return "failed";
        }
      } finally {
        running = false;
      }
    },

    /**
     * Remove each of `items` in turn, each already asked for — nothing is
     * asked, nor said: what came of each row is returned, for the caller to
     * say at once. A row is scanned, let go of and judged as `remove` does
     * it (ADR-0030), one at a time, as git's list of worktrees is changed
     * one entry at a time. In their order, but for one inside another, which
     * goes first; one that stays keeps the ones it is in, skipped (#778). One
     * with a repository in it that git does not list there is skipped (#793).
     * What came of each is in the order of `items`. Once `signal` aborts,
     * the rows not yet started are not run; the ones done stay done.
     * `onProgress` is told as each row starts and as it ends. While another
     * removal runs, nothing is started: "busy".
     */
    async removeMany(
      items: readonly WorktreeBatchItem[],
      options: {
        signal: AbortSignal;
        onProgress?: (index: number, state: WorktreeBatchOutcome | { kind: "running" }) => void;
      }
    ): Promise<WorktreeBatchOutcome[] | "busy"> {
      if (running) return "busy";
      running = true;
      try {
        const outcomes = items.map((): WorktreeBatchOutcome => ({ kind: "notRun" }));
        /** The rows not removed, so far. */
        const stayed: string[] = [];
        /** The rows removed whose folder was left, and what was in it. */
        const left: string[] = [];
        const prunable = new Set(
          items.filter((item) => item.prunable).map((item) => item.worktree)
        );
        const placeOf = placeReader(disk.realpath);
        const order = await unlessAborted(
          innerFirst(
            items.map((item) => item.worktree),
            placeOf
          ),
          options.signal
        );
        // Stopped before the order is known: no row is run, in any.
        for (const index of order?.value ?? items.keys()) {
          const item = items[index];
          let outcome: WorktreeBatchOutcome;
          // Cleared with an earlier row's before the stop: said so, not "not run".
          const cleared =
            options.signal.aborted &&
            item.prunable &&
            // eslint-disable-next-line no-await-in-loop -- one at a time, as below
            (await registered(item.repo, item.worktree)) === false;
          if (options.signal.aborted && !cleared) outcome = { kind: "notRun" };
          else {
            options.onProgress?.(index, { kind: "running" });
            try {
              // eslint-disable-next-line no-await-in-loop -- one at a time: git's list changes one entry at a time
              outcome = await (item.prunable
                ? clearRecord(item, prunable)
                : removeConfirmed(item, placeOf, { stayed, left }, options.signal));
            } catch (e: unknown) {
              deps.logger?.log(`worktree.remove: ${item.worktree} failed: ${String(e)}`);
              outcome = {
                kind: "failed",
                reason: l10n.t("worktree.remove.failed", item.worktree) + ": " + String(e)
              };
            }
          }
          outcomes[index] = outcome;
          if (outcome.kind !== "removed" && outcome.kind !== "folderLeft") {
            stayed.push(item.worktree);
          }
          options.onProgress?.(index, outcome);
        }
        return outcomes;
      } finally {
        running = false;
      }
    }
  };
}
