/* The desktop host's Tabs as they persist (GLOSSARY.md's Tab): one
 * `ExtensionState` per Tab, each with a Current repository of its own — the
 * worktree it shows — over the one storage every Tab shares: the known
 * repositories, the dialog memory and the avatars stay the app's. What is kept
 * across sessions is the list of Tabs, in order, each with its repository (its
 * main worktree's path) and its current worktree's path string, whether it is
 * a standalone worktree Tab (#516), and which Tab was in front (#393, #506).
 * The VS Code host has no Tabs and never reads this. */

import { ExtensionState } from "@ging/core/extensionState";
import type { HostStorage } from "@ging/core/host/ports";

const OPEN_TABS = "openTabs";

/** One Tab as stored: its repository, and its current worktree as written —
 *  `null` where its write was refused (`setLastActiveRepo`); `standalone`
 *  only on a standalone worktree Tab (#516), so a repository Tab is stored as
 *  before it. */
type StoredTab = { repo: string | null; worktree: string | null; standalone?: true };

/** The list as stored, in order, and the index of the Tab in front, if any. */
type StoredTabs = { tabs: StoredTab[]; active: number | null };

const stringOrNull = (value: unknown) => (typeof value === "string" ? value : null);

/** What `storage` holds under the key, or no Tabs when it holds nothing this
 *  could have written. The list as versions before #506 wrote it — one path
 *  per Tab, `repos` — is read as Tabs each on that path, its own repository
 *  until the Tab is told otherwise (`setRepository`). */
function readStored(storage: HostStorage): StoredTabs {
  const stored = storage.workspace.get<unknown>(OPEN_TABS, null);
  if (typeof stored !== "object" || stored === null) return { tabs: [], active: null };
  const { tabs, repos, active } = stored as Record<string, unknown>;
  let kept: StoredTab[];
  if (Array.isArray(tabs)) {
    kept = tabs.map((tab) => {
      const { repo, worktree, standalone } = (
        typeof tab === "object" && tab !== null ? tab : {}
      ) as Record<string, unknown>;
      const one: StoredTab = { repo: stringOrNull(repo), worktree: stringOrNull(worktree) };
      if (standalone === true) one.standalone = true;
      return one;
    });
  } else if (Array.isArray(repos)) {
    kept = repos.map((repo) => ({ repo: stringOrNull(repo), worktree: stringOrNull(repo) }));
  } else {
    return { tabs: [], active: null };
  }
  return {
    tabs: kept,
    active:
      typeof active === "number" && Number.isInteger(active) && active >= 0 && active < kept.length
        ? active
        : null
  };
}

export class TabStates {
  private readonly storage: HostStorage;
  /** The list as last saved, which a Tab's own write saves again. */
  private order: readonly ExtensionState[] = [];
  private active: ExtensionState | null = null;
  /** Each Tab's repository: its main worktree's path. */
  private readonly repositories = new Map<ExtensionState, string | null>();
  /** The standalone worktree Tabs (#516): each shows one worktree, and only
   *  that one. */
  private readonly standalone = new Set<ExtensionState>();

  constructor(storage: HostStorage) {
    this.storage = storage;
  }

  /**
   * The Tabs the app was left with, in order, and the one that was in front.
   * Each one's Current repository — its worktree — is resolved as any stored
   * one is (`getLastActiveRepo`, null when its path no longer names a
   * folder), and its string is kept either way (`getPersistedRepoPath`): a
   * Tab whose disk is not mounted today is still listed, and still saved,
   * until it is closed. Its repository is `repositoryOf`'s.
   */
  restore(): { tabs: ExtensionState[]; active: ExtensionState | null } {
    const stored = readStored(this.storage);
    const tabs = stored.tabs.map(({ repo, worktree, standalone }) => {
      const state = this.stateOf(worktree, repo);
      if (standalone === true) this.standalone.add(state);
      return state;
    });
    this.order = tabs;
    this.active = stored.active === null ? null : tabs[stored.active];
    return { tabs, active: this.active };
  }

  /** The state of a new Tab on the worktree `worktree` of the repository
   *  `repository` (its main worktree's path; the worktree's own by default),
   *  written by `setLastActiveRepo`'s rule; a standalone worktree Tab's when
   *  `standalone` (#516). It joins the list when the list is next saved with
   *  it in. */
  newTab(
    worktree: string,
    repository: string = worktree,
    { standalone = false }: { standalone?: boolean } = {}
  ): ExtensionState {
    const state = this.stateOf(null, repository);
    if (standalone) this.standalone.add(state);
    state.setLastActiveRepo(worktree);
    return state;
  }

  /** Whether the Tab whose state is `state` is a standalone worktree Tab
   *  (#516), not its repository's Tab. */
  isStandalone(state: ExtensionState): boolean {
    return this.standalone.has(state);
  }

  /** The repository of the Tab whose state is `state`, as last told. */
  repositoryOf(state: ExtensionState): string | null {
    return this.repositories.get(state) ?? null;
  }

  /** The Tab whose state is `state` is on `repository` (its main worktree's
   *  path) now; saved with the list. */
  setRepository(state: ExtensionState, repository: string): void {
    if (this.repositories.get(state) === repository) return;
    this.repositories.set(state, repository);
    if (this.order.includes(state)) this.write();
  }

  /** Keep `tabs` as the list, in this order, with `active` in front. Tabs
   *  left out are forgotten. */
  save(tabs: readonly ExtensionState[], active: ExtensionState | null): void {
    this.order = [...tabs];
    this.active = active !== null && tabs.includes(active) ? active : null;
    this.write();
  }

  private stateOf(initial: string | null, repository: string | null): ExtensionState {
    let value = initial;
    const slot = {
      get: () => value,
      // Never called while `state` is being built: the constructor only reads.
      set: (next: string | null) => {
        value = next;
        if (this.order.includes(state)) this.write();
      }
    };
    const state = new ExtensionState(this.storage, slot);
    this.repositories.set(state, repository);
    return state;
  }

  private write(): void {
    const stored: StoredTabs = {
      // Each Tab's repository, and its worktree's path string as its slot
      // holds it now.
      tabs: this.order.map((state) => ({
        repo: this.repositoryOf(state),
        worktree: state.getPersistedRepoPath(),
        ...(this.standalone.has(state) ? { standalone: true as const } : {})
      })),
      active: this.active === null ? null : this.order.indexOf(this.active)
    };
    void this.storage.workspace.update(OPEN_TABS, stored);
  }
}
