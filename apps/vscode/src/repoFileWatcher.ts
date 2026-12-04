import * as vscode from "vscode";

import {
  isWatchedRepoPath,
  REPO_CHANGE_DEBOUNCE_MS,
  REPO_RESUME_GRACE_MS
} from "@ging/core/backend/utils/repoWatchPaths";

import { getPathFromUri } from "./backend/utils/uri";

export class RepoFileWatcher {
  private repo: string | null = null;
  private readonly repoChangeCallback: () => void;
  private fsWatcher: vscode.FileSystemWatcher | null = null;
  private refreshTimeout: NodeJS.Timeout | null = null;
  private muted: boolean = false;
  private resumeAt: number = 0;

  constructor(repoChangeCallback: () => void) {
    this.repoChangeCallback = repoChangeCallback;
  }

  public start(repo: string) {
    if (this.fsWatcher !== null) {
      this.stop();
    }

    this.repo = repo;
    this.fsWatcher = vscode.workspace.createFileSystemWatcher(repo + "/**");
    this.fsWatcher.onDidCreate((uri) => this.refresh(uri));
    this.fsWatcher.onDidChange((uri) => this.refresh(uri));
    this.fsWatcher.onDidDelete((uri) => this.refresh(uri));
  }

  public isWatching(repo: string) {
    // VS Code's own watcher follows a folder that goes and comes back.
    return Promise.resolve(this.fsWatcher !== null && this.repo === repo);
  }

  public stop() {
    if (this.fsWatcher !== null) {
      this.fsWatcher.dispose();
      this.fsWatcher = null;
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

  private async refresh(uri: vscode.Uri) {
    if (this.muted) return;
    if (!isWatchedRepoPath(getPathFromUri(uri).replace(this.repo + "/", ""))) return;
    if (new Date().getTime() < this.resumeAt) return;

    if (this.refreshTimeout !== null) {
      clearTimeout(this.refreshTimeout);
    }
    this.refreshTimeout = setTimeout(() => {
      this.repoChangeCallback();
    }, REPO_CHANGE_DEBOUNCE_MS);
  }
}
