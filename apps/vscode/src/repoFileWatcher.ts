import * as vscode from "vscode";

import type { WatchPath } from "@ging/core/backend/queries/gitDirs";
import {
  isWatchedRepoPath,
  REPO_CHANGE_DEBOUNCE_MS,
  REPO_RESUME_GRACE_MS
} from "@ging/core/backend/utils/repoWatchPaths";

import { getPathFromUri } from "./backend/utils/uri";
import { watchPaths } from "./extension/watchPaths";

export type RepoFileWatcherOptions = {
  /** What of `repo`'s git dirs lies outside its folder, watched too: a linked
   *  worktree's HEAD and reflog, the branches it shares, the other worktrees
   *  and their HEADs (core's `findWatchPathsOutside`, #514, #625). Left out,
   *  the folder alone is watched. */
  outside?: (repo: string) => PromiseLike<WatchPath[]>;
};

export class RepoFileWatcher {
  private repo: string | null = null;
  private readonly repoChangeCallback: () => void;
  private readonly outside: RepoFileWatcherOptions["outside"];
  private fsWatcher: vscode.FileSystemWatcher | null = null;
  /** The watches of the git dirs outside the folder, once git said where. */
  private outsideWatch: vscode.Disposable | null = null;
  /** Bumped by every start and stop: git's answer for a repo left since it
   *  was asked watches nothing. */
  private generation = 0;
  /** When (`performance.now()`) it began watching `repo`. */
  private startedAt = 0;
  private refreshTimeout: NodeJS.Timeout | null = null;
  private muted: boolean = false;
  private resumeAt: number = 0;

  constructor(repoChangeCallback: () => void, options: RepoFileWatcherOptions = {}) {
    this.repoChangeCallback = repoChangeCallback;
    this.outside = options.outside;
  }

  public start(repo: string) {
    if (this.fsWatcher !== null) {
      this.stop();
    }

    this.repo = repo;
    this.startedAt = performance.now();
    const started = ++this.generation;
    this.fsWatcher = vscode.workspace.createFileSystemWatcher(repo + "/**");
    this.fsWatcher.onDidCreate((uri) => this.refresh(uri));
    this.fsWatcher.onDidChange((uri) => this.refresh(uri));
    this.fsWatcher.onDidDelete((uri) => this.refresh(uri));
    if (this.outside === undefined) return;
    // A linked worktree keeps its git dirs outside its folder: VS Code's watch
    // on the folder hears nothing of a checkout there, nor of another
    // worktree's (#625).
    void Promise.resolve(this.outside(repo)).then(
      (paths) => {
        if (started !== this.generation) return;
        this.outsideWatch = watchPaths(paths, () => this.changed());
      },
      () => {}
    );
  }

  /** Since when (`performance.now()`) it has watched `repo`, or null when it
   *  does not: what it heard of only covers changes made since (#625). */
  public watchedSince(repo: string): number | null {
    return this.fsWatcher !== null && this.repo === repo ? this.startedAt : null;
  }

  public isWatching(repo: string) {
    // VS Code's own watcher follows a folder that goes and comes back.
    return Promise.resolve(this.fsWatcher !== null && this.repo === repo);
  }

  public stop() {
    this.generation++;
    if (this.fsWatcher !== null) {
      this.fsWatcher.dispose();
      this.fsWatcher = null;
    }
    if (this.outsideWatch !== null) {
      this.outsideWatch.dispose();
      this.outsideWatch = null;
    }
    // A pending debounce would otherwise fire repoChangeCallback after the
    // owning panel is disposed.
    if (this.refreshTimeout !== null) {
      clearTimeout(this.refreshTimeout);
      this.refreshTimeout = null;
    }
  }

  public mute() {
    this.muted = true;
  }

  public unmute() {
    this.muted = false;
    this.resumeAt = new Date().getTime() + REPO_RESUME_GRACE_MS;
  }

  /** A change in the repository's folder: one the graph shows, or none. */
  private refresh(uri: vscode.Uri) {
    if (!isWatchedRepoPath(getPathFromUri(uri).replace(this.repo + "/", ""))) return;
    this.changed();
  }

  /** A change to something watched. */
  private changed() {
    if (this.muted) return;
    if (new Date().getTime() < this.resumeAt) return;

    if (this.refreshTimeout !== null) {
      clearTimeout(this.refreshTimeout);
    }
    this.refreshTimeout = setTimeout(() => {
      this.repoChangeCallback();
    }, REPO_CHANGE_DEBOUNCE_MS);
  }
}
