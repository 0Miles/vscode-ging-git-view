/* The desktop `RepoSource` (`@ging/core/host/ports`): the known repositories
 * (`GLOSSARY.md`; on the desktop host, the recently opened list) kept through
 * core's ExtensionState, as the VS Code host's RepoManager keeps them, and
 * broadcast to whatever shows them. */

import { applyExternalConfig, readExternalConfig } from "@ging/core/backend/utils/externalConfig";
import { evalPromises } from "@ging/core/backend/utils/promise";
import {
  pickBootRepo,
  REPO_EXISTENCE_CHECKS_AT_ONCE,
  sortRepos
} from "@ging/core/backend/utils/repoPath";
import { repoPresence } from "@ging/core/backend/utils/repoPresence";
import { createListeners } from "@ging/core/extension/listeners";
import type { ExtensionState } from "@ging/core/extensionState";
import type { RepoSource } from "@ging/core/host/ports";
import type { GitRepoSet, GitRepoState } from "@ging/shared/types";

export type DesktopRepoSource = RepoSource & {
  /** Know `repo` from now on — the user opened it — and broadcast the set. A
   *  repository already known keeps its state. A new one starts from the
   *  team's shared settings committed in it, if any. */
  addRepo(repo: string): void;
  /** Hear every broadcast of the set; what shows it registers here. */
  onDidChangeRepos(listener: (repos: GitRepoSet) => void): { dispose(): void };
};

export function createDesktopRepoSource(
  extensionState: Pick<ExtensionState, "getRepos" | "saveRepos" | "getLastActiveRepo">,
  {
    gitPath,
    log = () => {}
  }: {
    gitPath: () => string;
    /** Told of each known repository `checkReposExist` keeps because git
     *  could not say whether it still is one. */
    log?: (line: string) => void;
  }
): DesktopRepoSource {
  let repos = extensionState.getRepos();
  const listeners = createListeners<GitRepoSet>();

  const getRepos = () => sortRepos(repos);
  const write = (next: GitRepoSet) => {
    repos = next;
    extensionState.saveRepos(repos);
  };
  const broadcast = () => listeners.fire(getRepos());
  const without = (gone: readonly string[]) =>
    Object.fromEntries(Object.entries(repos).filter(([repo]) => !gone.includes(repo)));

  return {
    getRepos,
    getBootRepo: () => pickBootRepo(extensionState.getLastActiveRepo(), Object.keys(getRepos())),
    // The Tab's rule (#523): only a repository git ran on and said is no
    // repository goes. One whose folder is not there — a disk not mounted —
    // whose main repository is not there, or that git could not be asked of
    // is kept, and said so.
    checkReposExist: async () => {
      const known = Object.keys(repos);
      const presence = await evalPromises(known, REPO_EXISTENCE_CHECKS_AT_ONCE, (repo) =>
        repoPresence(repo, gitPath())
      );
      for (const found of presence) {
        if (found.kind === "unknown") log(`repos: ${found.why}, kept in the known set`);
      }
      const gone = known.filter((_, i) => presence[i].kind === "notRepo");
      if (gone.length === 0) return false;
      write(without(gone));
      broadcast();
      return true;
    },
    dropRepo: (repo) => {
      write(without([repo]));
      broadcast();
    },
    setRepoState: (repo, state) => write({ ...repos, [repo]: state }),
    updateRepoState: (repo, patch) => {
      const current = repos[repo];
      if (current === undefined) return;
      write({ ...repos, [repo]: { ...current, ...patch } });
      broadcast();
    },
    addRepo: (repo) => {
      if (Object.hasOwn(repos, repo)) return;
      const shared = readExternalConfig(repo);
      const fresh: GitRepoState = { columnWidths: null };
      write({ ...repos, [repo]: shared === null ? fresh : applyExternalConfig(shared, fresh) });
      broadcast();
    },
    onDidChangeRepos: (listener) => listeners.add(listener)
  };
}
