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
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { listWorktrees } from "@ging/core/backend/queries/listWorktrees";
import { formatGitError } from "@ging/core/backend/utils/gitError";
import type { HostLogger, L10n, Prompts } from "@ging/core/host/ports";

/** A link to a folder inside the worktree: where it is, and what it points
 *  to, as the link itself spells it. */
export type WorktreeLink = { path: string; target: string };

/** What the removal does on disk, apart from git: a seam the tests take. */
export type WorktreeRemovalDisk = {
  /** Every link to a folder under `root`, however deep, ignored folders
   *  included; none is followed. Rejects once `signal` aborts. */
  findLinks(root: string, signal: AbortSignal): Promise<WorktreeLink[]>;
  /** Take the link at `link` out, leaving what it points to. */
  unlink(link: string): Promise<void>;
  /** Make `link` again, pointing at its target. */
  relink(link: WorktreeLink): Promise<void>;
  /** Whether anything is at `folder`. */
  exists(folder: string): Promise<boolean>;
};

/** How many folders a scan reads at once. */
const SCAN_WIDTH = 16;

/** What a scan reads of the disk: a seam the tests take. */
export type LinkScanFs = {
  /** The entries of `dir`, each typed. */
  readdir(dir: string): Promise<Pick<fs.Dirent, "name" | "isDirectory" | "isSymbolicLink">[]>;
  lstat(entry: string): Promise<Pick<fs.Stats, "isDirectory" | "isSymbolicLink">>;
  stat(entry: string): Promise<Pick<fs.Stats, "isDirectory">>;
  readlink(link: string): Promise<string>;
};

/** The disk as it is, for a scan. */
const nodeScanFs: LinkScanFs = {
  readdir: (dir) => fs.promises.readdir(dir, { withFileTypes: true }),
  lstat: (entry) => fs.promises.lstat(entry),
  stat: (entry) => fs.promises.stat(entry),
  readlink: (link) => fs.promises.readlink(link)
};

/** Whether `entry` is a link to a folder: by `lstat`, not by how the folder
 *  listing typed it — a platform may type a junction as a folder. */
async function linkToFolder(scanFs: LinkScanFs, entry: string): Promise<"link" | "folder" | null> {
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
 * however deep, in ignored folders too, none of them followed. A folder that
 * cannot be read is passed over: git cannot go into it either. `root` not
 * there has none. Either way no folder is read from then on, it rejects:
 * with the signal's reason as soon as `signal` aborts — a read that never
 * returns, on a mount that answers nothing, holds nothing up; or with what
 * failed — a link whose target cannot be read — once no folder is being read,
 * so a scan started after it never runs alongside it.
 */
export async function findDirectoryLinks(
  root: string,
  signal: AbortSignal,
  scanFs: LinkScanFs = nodeScanFs
): Promise<WorktreeLink[]> {
  const found: WorktreeLink[] = [];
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
      let entries: Awaited<ReturnType<LinkScanFs["readdir"]>>;
      try {
        entries = await scanFs.readdir(dir);
      } catch {
        return;
      }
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
              found.push({ path: full, target: await scanFs.readlink(full) });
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
  return found.toSorted((a, b) => a.path.localeCompare(b.path));
}

/** The disk as it is. */
export const nodeWorktreeDisk: WorktreeRemovalDisk = {
  findLinks: findDirectoryLinks,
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
    )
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

export type WorktreeRemoval = ReturnType<typeof createWorktreeRemoval>;

/** `file`, under `root`, as git spells it from there. */
const toGitPath = (root: string, file: string) => path.relative(root, file).replace(/\\/g, "/");

/** Each path `git status --porcelain -z` lists: a renamed or copied entry's
 *  both. */
function changedPaths(out: string): string[] {
  const fields = out.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") paths.push(fields[++i] ?? "");
  }
  return paths;
}

/** `link` as a list line: its place in `root`, and what it points to. */
const linkLine = (root: string, link: WorktreeLink) =>
  `${toGitPath(root, link.path)} → ${link.target}`;

export function createWorktreeRemoval(deps: WorktreeRemovalDeps) {
  const { l10n } = deps;
  const disk: WorktreeRemovalDisk = { ...nodeWorktreeDisk, ...deps.disk };
  /** A removal under way: a second is not started meanwhile. */
  let running = false;

  /** What `worktree` has to lose: each path changed or untracked — what
   *  `git worktree remove` itself refuses to delete without `--force` — as
   *  git spells it from the worktree's root. Null when git cannot say. */
  const changes = async (worktree: string): Promise<string[] | null> => {
    try {
      // A client is not made for a folder no longer there: git cannot say.
      const out = await deps
        .gitClientFor(worktree)
        .raw(["status", "--porcelain", "-z", "--ignore-submodules=none"]);
      return changedPaths(out);
    } catch {
      return null;
    }
  };

  /** Whether `worktree` has anything to lose; null when git cannot say. */
  const dirty = async (worktree: string): Promise<boolean | null> => {
    const changed = await changes(worktree);
    return changed === null ? null : changed.length > 0;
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

  /** `git worktree remove`; what it threw, or null. */
  const runRemove = async (repo: string, worktree: string, force: boolean) => {
    try {
      await deps
        .gitClientFor(repo)
        .raw(["worktree", "remove", ...(force ? ["--force"] : []), worktree]);
      return null;
    } catch (e: unknown) {
      return e;
    }
  };

  /** Asked whether to remove `worktree` with what it would lose. */
  const askForce = async (prompts: WorktreeRemovalRequest["prompts"], worktree: string) =>
    (await prompts.choose(l10n.t("worktree.remove.forcePrompt", worktree), {
      detail: l10n.t("worktree.remove.forceDetail"),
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

  /** Say what came of git's run, read off the repository and the disk. */
  const judge = async (
    request: WorktreeRemovalRequest,
    failure: unknown,
    unlinked: readonly WorktreeLink[],
    /** Clean but for its links before they were taken out, and changed
     *  past them after: why git, run without `--force`, refuses. */
    changedOnceUnlinked = false
  ): Promise<WorktreeRemovalOutcome> => {
    const { repo, worktree, prompts } = request;
    request.refresh();
    const listed = await registered(repo, worktree);
    const there = await disk.exists(worktree);
    // Git cannot list them: what the command itself said (ADR-0030).
    const stays = listed ?? failure !== null;
    if (!stays && !there) return "removed";
    if (!stays) {
      // Git let go of it, but not of its folder: something holds it open.
      // Its links stay out: they would stand in a folder no worktree has.
      const reveal = l10n.t("worktree.remove.reveal");
      const answer = await prompts.showError(
        l10n.t("worktree.remove.folderLeft", worktree),
        reveal
      );
      if (answer === reveal) request.reveal(worktree);
      return "folderLeft";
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
      request.reopen();
    }
    void prompts.showError(why);
    return "failed";
  };

  /** From `release` on: the worktree let go of, git run. */
  const removeReleased = async (
    request: WorktreeRemovalRequest,
    links: readonly WorktreeLink[]
  ): Promise<WorktreeRemovalOutcome> => {
    const { repo, worktree, prompts } = request;
    if (links.length === 0) {
      let failure = await runRemove(repo, worktree, false);
      // Refused: with something to lose, asked whether to lose it.
      if (
        failure !== null &&
        (await registered(repo, worktree)) === true &&
        (await disk.exists(worktree)) &&
        (await dirty(worktree)) === true
      ) {
        if (!(await askForce(prompts, worktree))) {
          request.reopen();
          return "cancelled";
        }
        failure = await runRemove(repo, worktree, true);
      }
      return judge(request, failure, []);
    }
    // Judged as it is before any link is taken out (#617): a link is no loss
    // — what it points to stays — so what lists only links is clean.
    const linkPaths = new Set(links.map((link) => toGitPath(worktree, link.path)));
    // Git for Windows lists an untracked junction as the folder it reaches:
    // `?? shared/`, with the slash a folder takes.
    const onlyLinks = (changed: readonly string[]) =>
      changed.every((p) => linkPaths.has(p.endsWith("/") ? p.slice(0, -1) : p));
    const before = await changes(worktree);
    // Asked before any link is taken out: dismissed, the worktree is as it was.
    let force = false;
    if (before !== null && !onlyLinks(before)) {
      if (!(await askForce(prompts, worktree))) {
        request.reopen();
        return "cancelled";
      }
      force = true;
    }
    const unlinked: WorktreeLink[] = [];
    for (const link of links) {
      try {
        // eslint-disable-next-line no-await-in-loop -- in turn: none after one that failed
        await disk.unlink(link.path);
        unlinked.push(link);
      } catch (e: unknown) {
        // Git is not run with a link still in: it may follow it.
        return judge(request, e, unlinked);
      }
    }
    // Clean before: a tracked link taken out is a deletion git will not
    // remove without `--force`, so it is added — unasked, as nothing but the
    // links goes. Changed past the links meanwhile, it is not: git refuses,
    // and that is said as such.
    let changedOnceUnlinked = false;
    if (!force && before !== null) {
      const after = await changes(worktree);
      if (after !== null && after.length > 0) {
        if (onlyLinks(after)) force = true;
        else changedOnceUnlinked = true;
      }
    }
    return judge(request, await runRemove(repo, worktree, force), unlinked, changedOnceUnlinked);
  };

  return {
    /** A removal is under way: the scan included. */
    busy: () => running,

    /**
     * Remove the linked worktree `request.worktree`: its links to folders
     * found, the user asked, the worktree let go of, then git run. Resolves
     * to what came of it, which was said where `request.prompts` asks —
     * except a removal that went through, which says nothing. While one
     * runs, another does nothing but say so where it was asked.
     */
    async remove(request: WorktreeRemovalRequest): Promise<WorktreeRemovalOutcome> {
      if (running) {
        void request.prompts.showError(l10n.t("worktree.remove.busy"));
        return "busy";
      }
      running = true;
      try {
        let links: WorktreeLink[];
        try {
          links = await disk.findLinks(request.worktree, request.signal);
        } catch (e: unknown) {
          if (request.signal.aborted) return "cancelled";
          void request.prompts.showError(
            l10n.t("worktree.remove.failed", request.worktree) + ": " + String(e)
          );
          return "failed";
        }
        if (request.signal.aborted || !(await askRemove(request, links))) return "cancelled";
        if (request.signal.aborted || !(await request.release())) return "cancelled";
        return await removeReleased(request, links);
      } finally {
        running = false;
      }
    }
  };
}
