/* What the desktop host and a new tab's page say to each other (#501). A new
 * tab — a Tab on no repository yet — shows the Welcome page (GLOSSARY.md) in
 * a view of its own, below the tab strip: why a launch opened nothing, if it
 * did not, Open Folder, Clone Repository, Initialize Repository and the
 * recently opened list (#394, #395), the worktrees that changed last (#763),
 * and the clone it started, running. Its questions come up in the host prompt
 * overlay, as a graph's do.
 * Desktop-only, so declared under desktop/ and never part of
 * `RequestMessage` / `ResponseMessage` (ADR-0031). */

import type { RequestMessage, ResponseMessage } from "@ging/shared/types";
import { isRecord, type NoCommandShared } from "@ging/webview/desktop/protocolGuards";

/** Why the Welcome page shows no repository: a heading and a line under it. */
export type WelcomeNotice = { title: string; detail: string };

/** One repository of the recently opened list (#394): the desktop host's
 *  known repositories (GLOSSARY.md), most recently opened first. */
export type RecentRepoEntry = {
  /** As the app knows it: what the page hands back to open or forget it. */
  path: string;
  /** Its custom name, or its folder's. */
  name: string;
  /** Its folder is not there (`resolveCurrentRepo`): deleted, or a disk not
   *  mounted now. Listed all the same, since nothing tells the two apart. */
  missing: boolean;
};

/** One scan directory (#765): a folder whose repositories are among the
 *  recent changes, though the app never opened them. */
export type ScanDirectoryEntry = {
  /** What the page hands back to remove it. */
  path: string;
  /** Its folder's name. */
  name: string;
  /** It could not be read when last looked at: deleted, on a disk not mounted
   *  now, or not the user's to read. */
  unreadable: boolean;
};

/** One worktree of the recent changes (#763): of the repositories on the
 *  recently opened list, and of those in the scan directories (#765), each
 *  worktree they have, opened in the app or not. */
export type RecentChangeEntry = {
  /** The worktree's folder, as git lists it: what the page hands back to open
   *  it. */
  path: string;
  /** Its repository, by its path on the recently opened list; one only a scan
   *  found, by its main worktree's. */
  repo: string;
  /** Its repository's name, as that list shows it; one only a scan found, its
   *  custom name or its folder's. */
  name: string;
  /** The branch checked out there, or a detached HEAD's short hash. */
  branch: string;
  /** Epoch ms of its last change (core's `worktreeActivity`); null when
   *  nothing tells. */
  changedAt: number | null;
  /** It has changes not committed; null when the host could not tell in time
   *  (#764). */
  dirty: boolean | null;
};

/** What the Welcome page offers (#394): its entries, the scan directories
 *  (#765), the recent list, and the worktrees that changed last (#763). */
export type WelcomeContent = {
  recent: RecentRepoEntry[];
  /** In the order they were added. */
  scanDirectories: ScanDirectoryEntry[];
  /** The worktree changed last first; null while the host is still working
   *  them out for the first time. */
  changed: RecentChangeEntry[] | null;
  /** The app's language, which its times are said in: a BCP 47 tag. */
  locale: string;
  strings: {
    openFolder: string;
    cloneRepo: string;
    initRepo: string;
    recent: string;
    noRecent: string;
    missing: string;
    forget: string;
    changed: string;
    /** In place of the list: still being worked out, or with none in it. */
    changedComputing: string;
    noChanged: string;
    /** What the mark of a worktree with changes not committed says. */
    dirty: string;
    scanDirectories: string;
    /** In place of the scan directories, with none added. */
    noScanDirectories: string;
    addScanDirectory: string;
    removeScanDirectory: string;
    /** Of a scan directory that could not be read. */
    unreadable: string;
    /** Scan them again now, and work the recent changes out anew. */
    rescan: string;
  };
};

/** A clone running (#395), as the Welcome page shows it over its entries:
 *  every word the host's, the page only lays them out. */
export type ClonePanel = {
  /** What is cloned: its URL, without any credentials in it. */
  title: string;
  /** Where to. */
  folder: string;
  /** Where it has got to: git's own progress line, or the host's words
   *  before git has said anything, while it is being cancelled, or once it
   *  has made the repository and is being finished (#589). */
  stage: string;
  /** How far through that stage, 0 to 100; `null` when not known. */
  percent: number | null;
  /** Cancel can stop nothing any more — it was asked for, or the clone is
   *  being finished (#589): the button stays, disabled, until it is done. */
  cancelling: boolean;
  /** The Cancel button's label. */
  cancel: string;
};

/** Host → page: what the new tab's Welcome page says, whole each time. */
export type WelcomeStateMessage = {
  command: "welcomeState";
  notice: WelcomeNotice | null;
  welcome: WelcomeContent;
  /** The clone this new tab started, running or being finished (#589);
   *  `null` with none (#395). */
  clone: ClonePanel | null;
};

/** Page → host. */
export type WelcomeRequest =
  /** The page listens: until it says so after each load, the host holds the
   *  state back rather than send it into nothing. */
  | { command: "welcomeReady" }
  /** The Welcome page's entries (#394): the host asks for the folder. */
  | { command: "openFolder" }
  | { command: "initRepo" }
  /** Clone Repository (#395), and the Cancel of the clone it shows running. */
  | { command: "cloneRepo" }
  | { command: "cancelClone" }
  /** A repository of the recent list, by its `path`. */
  | { command: "openRecent"; path: string }
  | { command: "forgetRecent"; path: string }
  /** A worktree of the recent changes (#763), by its `path`: the host opens
   *  only one of the list it sent this page last. */
  | { command: "openChangedWorktree"; path: string }
  /** Add a scan directory (#765): the host asks for the folder. */
  | { command: "addScanDirectory" }
  /** Take one off the list, by its `path`. */
  | { command: "removeScanDirectory"; path: string }
  /** Scan every one again now, and work the recent changes out anew. */
  | { command: "rescan" };

/** Checked by the compiler: the Welcome page's messages share the page's
 *  `message` event and the host's channel with the graph's (ADR-0031). */
export const WELCOME_COMMANDS_STAY_APART: NoCommandShared<
  WelcomeStateMessage["command"],
  ResponseMessage["command"]
> &
  NoCommandShared<WelcomeRequest["command"], RequestMessage["command"]> = true;

/** Whether `data`, heard on the page's `message` channel, is the Welcome
 *  page's state. */
export function isWelcomeStateMessage(data: unknown): data is WelcomeStateMessage {
  return isRecord(data) && data.command === "welcomeState" && isRecord(data.welcome);
}

/** Whether `data`, posted by a new tab's page, is one of its requests. */
export function isWelcomeRequest(data: unknown): data is WelcomeRequest {
  if (!isRecord(data)) return false;
  switch (data.command) {
    case "welcomeReady":
    case "openFolder":
    case "initRepo":
    case "cloneRepo":
    case "cancelClone":
    case "addScanDirectory":
    case "rescan":
      return true;
    case "openRecent":
    case "forgetRecent":
    case "openChangedWorktree":
    case "removeScanDirectory":
      return typeof data.path === "string";
    default:
      return false;
  }
}
