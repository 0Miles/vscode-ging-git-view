import * as vscode from "vscode";

import { searchDirectoryForRepos as searchDirectoryForReposUtil } from "@ging/core/backend/utils/repoSearch";
import { getPathFromUri } from "@ging/vscode/backend/utils/uri";
import { Config } from "@ging/vscode/config";

import { RepoManager } from "./repoManager";

export function createRepoSearch(repoManager: RepoManager, config: Config) {
  let maxDepthOfRepoSearch = config.maxDepthOfRepoSearch();

  /** Add the repos found in `directory`; returns whether any was added, one
   *  already known under another spelling not counting (#521). */
  async function searchDirectoryForRepos(directory: string, maxDepth: number): Promise<boolean> {
    const found = await searchDirectoryForReposUtil(
      directory,
      maxDepth,
      config.gitPath(),
      Object.keys(repoManager.getRepos())
    );
    let added = false;
    for (const repo of found) {
      if (repoManager.addRepo(repo)) added = true;
    }
    return added;
  }

  async function searchWorkspaceForRepos() {
    const rootFolders = vscode.workspace.workspaceFolders;
    let changes = false;
    if (typeof rootFolders !== "undefined") {
      for (let i = 0; i < rootFolders.length; i++) {
        const path = getPathFromUri(rootFolders[i].uri);
        if (await searchDirectoryForRepos(path, maxDepthOfRepoSearch)) changes = true;
      }
    }
    if (changes) repoManager.sendRepos();
  }

  return {
    searchDirectoryForRepos,
    searchWorkspaceForRepos,
    maxDepthChanged() {
      const newDepth = config.maxDepthOfRepoSearch();
      if (newDepth > maxDepthOfRepoSearch) {
        maxDepthOfRepoSearch = newDepth;
        searchWorkspaceForRepos();
      } else {
        maxDepthOfRepoSearch = newDepth;
      }
    }
  };
}

export type RepoSearch = ReturnType<typeof createRepoSearch>;
