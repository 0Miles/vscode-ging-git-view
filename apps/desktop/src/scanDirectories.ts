/* The scan directories (#765, ADR-0047): on the desktop host, the folders the
 * user named for the repositories in them to be among the recent changes
 * (recentChanges.ts), though none of them was opened. Which folders is kept in
 * `HostStorage`'s global tier; what each was last found to hold is kept here,
 * in memory only. Whatever has a folder scanned — it was added, a new tab's
 * page shows, the user asks — goes through `check` or `rescan`, which write
 * that one cache. Nothing found becomes a known repository (GLOSSARY.md). */

import * as fs from "node:fs";
import path from "node:path";

import { getPathFromStr } from "@ging/core/backend/utils/path";
import { answerBy } from "@ging/core/backend/utils/promise";
import { searchDirectoryForRepos } from "@ging/core/backend/utils/repoSearch";
import type { StateStore } from "@ging/core/host/ports";
import type { ScanDirectoryEntry } from "@ging/webview/desktop/welcome/protocol";

import { STANDS_FOR_MS } from "./recentChanges";
import { pathList } from "./recentRepos";

/** Its key in the global tier: the desktop host's own, beside core's. */
export const SCAN_DIRECTORIES_KEY = "desktopScanDirectories";

/** How many folders below a scan directory a repository is looked for. */
export const SCAN_DEPTH = 2;

/** How long a folder may take to say that it is there before it is marked as
 *  one that cannot be read. */
const FOLDER_TIMEOUT_MS = 5000;

export type ScanDirectories = {
  /** The folders, in the order they were added, one not there or not
   *  readable when last looked at marked. */
  list(): ScanDirectoryEntry[];
  /** The repositories last found in `directory`, or in every folder, each
   *  path once: none in one that cannot be read, or not scanned yet. */
  repos(directory?: string): string[];
  /** The folders the last scan of `directory` read, by path, itself too: no
   *  repository is one, nor a folder that could not be read (#766). */
  foldersRead(directory: string): FoldersRead;
  /** Whether `directory` said, when last looked at, what is in it or that it
   *  cannot be read: false while it does not answer, or was never looked at
   *  (#766). */
  answers(directory: string): boolean;
  /** A folder has not been scanned once yet: `repos` may be about to have
   *  more. */
  pending(): boolean;
  /** Add `directories`, as the system or git spells them, and scan them; one
   *  listed already is only scanned. */
  add(directories: readonly string[]): void;
  /** Take `directory` off the list, and what only it held out of `repos`. */
  remove(directory: string): void;
  /** Scan each folder last scanned `STANDS_FOR_MS` ago or more, or never,
   *  without holding the caller. */
  check(): void;
  /** Scan `directory`, or every folder, however lately it was: once more
   *  after the scan under way, which may be past what is new. Resolves once
   *  `repos` has what was found — while a disk does not answer, not at all. */
  rescan(directory?: string): Promise<void>;
  /** Have `directory` scanned once: by the scan under way or done already, or
   *  by one now (#766). Resolves as `rescan` does. */
  scanOnce(directory: string): Promise<void>;
  dispose(): void;
};

/** What was in a folder read, by name: which folder each was (core's
 *  `folderIdentity`). */
export type FoldersIn = ReadonlyMap<string, string>;

/** A folder as it was read: which one it was, and what was in it. */
export type FolderRead = { was: string; inside: FoldersIn };

export type FoldersRead = ReadonlyMap<string, FolderRead>;

type ScanDirectoriesDeps = {
  /** The global tier. */
  store: StateStore;
  /** Whether `directory` is a folder there now that can be read; never
   *  rejects. */
  isReadable: (directory: string) => Promise<boolean>;
  /** The repositories in `directory`; `onRead` is told each folder read for
   *  them. */
  search: (
    directory: string,
    onRead: (folder: string, read: FolderRead) => void
  ) => Promise<string[]>;
  /** The time it is, in epoch ms. */
  now?: () => number;
  /** What `list`, `repos` or `pending` says changed, or a folder that did not
   *  answer does. */
  onChange: () => void;
  /** A scan of `directory` ended, whoever asked for it and whatever it found:
   *  `repos` and `foldersRead` have it (#766). */
  onScanned: (directory: string) => void;
};

/** What a folder was last found to hold, by reading which folders, and when
 *  (epoch ms); `repos` null when it could not be read, or has not answered yet. */
type Scanned = { at: number; repos: string[] | null; read: FoldersRead; answers: boolean };

/** Whether `directory` is a folder there now that can be read: `isReadable`
 *  as the main process answers it. */
export async function isReadableDirectory(directory: string): Promise<boolean> {
  try {
    await (await fs.promises.opendir(directory)).close();
    return true;
  } catch {
    return false;
  }
}

/** `search` as the main process answers it: every repository, those known
 *  already too — which one the recent changes list it by is theirs to say —
 *  but not one whose working tree `directory` is only a folder of: with
 *  dotfiles in a repository at the home folder, `~/code` is still the
 *  repositories in it. */
export function searchScanDirectory(
  directory: string,
  gitPath: string,
  onRead?: (folder: string, read: FolderRead) => void
): Promise<string[]> {
  return searchDirectoryForRepos(directory, SCAN_DEPTH, gitPath, [], {
    onlyBelow: true,
    untrusted: true,
    onRead
  });
}

/** `directory` in the one spelling it is listed in: git's separators, and
 *  none at its end but a root's own. */
const spelled = (directory: string): string =>
  getPathFromStr(directory).replace(/(?<=[^/:])\/+$/, "");

const sameRepos = (a: string[] | null, b: string[] | null): boolean =>
  a === b ||
  (a !== null && b !== null && a.length === b.length && a.every((repo, i) => repo === b[i]));

export function createScanDirectories({
  store,
  isReadable,
  search,
  now = Date.now,
  onChange,
  onScanned
}: ScanDirectoriesDeps): ScanDirectories {
  let directories = pathList(store.get<unknown>(SCAN_DIRECTORIES_KEY, [])) ?? [];
  /** By folder: the cache. */
  const scanned = new Map<string, Scanned>();
  /** The scan under way in each folder, one at a time: a look at a disk that
   *  does not answer holds one of the few threads the app reads the disk
   *  with, so no other is started beside it. */
  const underWay = new Map<string, Promise<void>>();
  /** Folders to scan once more after the scan under way. */
  const again = new Set<string>();
  let disposed = false;

  const keep = (listed: string[]) => {
    directories = listed;
    void store.update(SCAN_DIRECTORIES_KEY, listed);
  };

  /** Write down what `directory` holds, and tell it if that is news. */
  const record = (
    directory: string,
    repos: string[] | null,
    read: FoldersRead = new Map(),
    answers = true
  ) => {
    if (disposed || !directories.includes(directory)) return;
    const before = scanned.get(directory);
    scanned.set(directory, { at: now(), repos, read, answers });
    // That it has nothing, once it says so itself, is news to whoever held on
    // to what it had while it did not answer (#766).
    const answered = answers && before?.answers === false;
    if (before === undefined || answered || !sameRepos(before.repos, repos)) onChange();
    if (answers) onScanned(directory);
  };

  const run = async (directory: string): Promise<void> => {
    again.delete(directory);
    const reading = isReadable(directory);
    // Marked while it does not answer, and scanned whenever it does.
    if ((await answerBy(Date.now() + FOLDER_TIMEOUT_MS, reading)) === null) {
      record(directory, null, undefined, false);
    }
    const read = new Map<string, FolderRead>();
    const searched = (await reading)
      ? search(directory, (folder, one) => read.set(folder, one))
      : null;
    record(directory, (await searched?.catch(() => null)) ?? null, read);
    if (again.has(directory) && !disposed && directories.includes(directory)) return run(directory);
    underWay.delete(directory);
  };

  const scan = (directory: string): Promise<void> => {
    const going = underWay.get(directory);
    if (going !== undefined) {
      again.add(directory);
      return going;
    }
    const started = run(directory);
    underWay.set(directory, started);
    return started;
  };

  const reposOf = (directory: string): string[] => scanned.get(directory)?.repos ?? [];

  return {
    list: () =>
      directories.map((directory) => ({
        path: directory,
        name: path.posix.basename(directory) || directory,
        unreadable: scanned.get(directory)?.repos === null
      })),
    repos: (directory) =>
      directory === undefined
        ? [...new Set(directories.flatMap(reposOf))]
        : [...reposOf(directory)],
    foldersRead: (directory) => scanned.get(directory)?.read ?? new Map(),
    answers: (directory) => scanned.get(directory)?.answers ?? false,
    pending: () => directories.some((directory) => !scanned.has(directory)),
    add: (added) => {
      const asked = [...new Set(added.map(spelled))];
      const fresh = asked.filter((directory) => !directories.includes(directory));
      if (fresh.length > 0) keep([...directories, ...fresh]);
      // Under way when it is told: whoever hears of it may `check`.
      for (const directory of asked) void scan(directory);
      if (fresh.length > 0) onChange();
    },
    remove: (directory) => {
      if (!directories.includes(directory)) return;
      keep(directories.filter((one) => one !== directory));
      scanned.delete(directory);
      onChange();
    },
    check: () => {
      if (disposed) return;
      for (const directory of directories) {
        const last = scanned.get(directory);
        const passed = last === undefined ? Infinity : now() - last.at;
        // Less than none: the clock was set back, and says nothing.
        if (passed >= 0 && passed < STANDS_FOR_MS) continue;
        if (!underWay.has(directory)) void scan(directory);
      }
    },
    rescan: async (directory) => {
      const asked = directories.filter((one) => directory === undefined || one === directory);
      if (!disposed) await Promise.all(asked.map(scan));
    },
    scanOnce: async (directory) => {
      if (disposed || !directories.includes(directory)) return;
      const going = underWay.get(directory);
      if (going !== undefined || !scanned.has(directory)) await (going ?? scan(directory));
    },
    dispose: () => {
      disposed = true;
    }
  };
}
