/* The desktop window's Tabs as the main process runs them (#393, #506), apart
 * from Electron: a Tab is a repository, told from any other by its common dir,
 * and shows one of its worktrees at a time — its Current repository — or, a
 * standalone worktree Tab (#516), one worktree and only that one. A working
 * tree is shown by one Tab at a time (`branchFilterStore` counts on it). Which
 * repository a request names among the Tabs and the known repositories,
 * opening it in a Tab or focusing the one it is open in, switching a Tab to
 * another of its worktrees, bringing back the Tabs a session was left with,
 * and where each Tab's view goes in the window. The views and what they show
 * are made by the factories handed in — Electron's in main.ts, fakes in the
 * tests. */

import { resolveToKnownRepo } from "@ging/core/backend/utils/repoMatch";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import type { ExtensionState } from "@ging/core/extensionState";
import type { HostLogger } from "@ging/core/host/ports";
import type { TabStates } from "@ging/core/tabStates";
import type { DesktopRepoSource } from "@ging/desktop/ports/repoSource";
import type { TabStripEntry } from "@ging/webview/desktop/window/protocol";

import { createTabs, type Tab, type Tabs } from "./tabs";

/** What a Tab's view shows: a graph, or a notice where it cannot show one. */
export type TabPageLike = {
  /** It shows a graph: false for a notice in its place. */
  readonly graph: boolean;
  /** Disposing of it now would stop something under way: a git out on the
   *  network, or a prompt waiting for an answer (#506). */
  busy(): boolean;
  dispose(): void;
};

/** What a Tab holds: its view, its persisted state, what its view shows, and
 *  which repository and worktree that is. */
export type TabContent<V, P extends TabPageLike> = {
  view: V;
  state: ExtensionState;
  page: P;
  /** Its current worktree's path: what its graph shows, or — for a notice —
   *  the path it could not show. */
  worktree: string;
  /** Its repository, as the recent list names it: the main worktree's path,
   *  or the worktree's own when there is no main working tree (a bare
   *  repository) or git could not say. */
  repository: string;
  /** Whether git told which repository it is: a Tab that could not show its
   *  folder is keyed by the folder's path until it does. */
  identified: boolean;
  /** A standalone worktree Tab (#516): it shows `worktree` alone, never
   *  switched to another, beside its repository's Tab. */
  standalone: boolean;
};

/** Which repository a working tree belongs to (core's `identifyRepository`):
 *  what tells it from any other, and its main worktree's path — null when
 *  there is no main working tree. */
export type TabRepoIdentity = { key: string; main: string | null };

export type TabWindowDeps<V, P extends TabPageLike> = {
  tabStates: Pick<
    TabStates,
    "restore" | "newTab" | "save" | "repositoryOf" | "setRepository" | "isStandalone"
  >;
  repoSource: Pick<DesktopRepoSource, "getRepos" | "addRepo">;
  logger: Pick<HostLogger, "log" | "logError">;
  /** The repository the working tree at `worktree` belongs to; null when git
   *  cannot say. */
  identify(worktree: string): Promise<TabRepoIdentity | null>;
  /** Whether to switch `tab`, busy (`TabPageLike.busy`), to `worktree`
   *  all the same: what is under way there stops. */
  confirmLeave(tab: Tab<TabContent<V, P>>, worktree: string): Promise<boolean>;
  /** A view for a Tab, not yet loaded. */
  makeView(): V;
  /** A graph on `worktree` in `view`, its Current repository kept in
   *  `state`; a standalone worktree Tab's (#516) when `standalone`. */
  graphPage(view: V, worktree: string, state: ExtensionState, standalone: boolean): P;
  /** In place of a graph, why `persisted` cannot be shown. */
  noticePage(persisted: string): P;
  /** Load Tab `id`'s page in `view`, the first time or anew. */
  load(view: V, id: number): void;
  /** Done with a Tab's view, once its page is disposed of. */
  disposeView(view: V): void;
  /** After every change to the Tabs, their order or focus, or the worktree
   *  one shows, once it is saved. */
  onChange(): void;
};

export type TabWindow<V, P extends TabPageLike> = {
  tabs: Tabs<TabContent<V, P>>;
  /** `repo` — a working tree, checked — as an open Tab or the known set
   *  spells it, if it is open or known under another spelling (a symlink,
   *  say); otherwise as given. */
  resolve(repo: string): string;
  /** Show `worktree`, as `resolve` spells it, in the Tab of its repository —
   *  focused, switched to it — or in a Tab of its own when its repository has
   *  none. A Tab that could not show it when the app started shows it now.
   *  Settles once it shows, after any open, switch or restore asked before. */
  openRepo(worktree: string): Promise<Tab<TabContent<V, P>>>;
  /** Switch Tab `id` to `worktree`, another of its repository's worktrees —
   *  checked by the caller — in the same Tab. Showing it already, or no such
   *  Tab, changes nothing. True once it shows `worktree` on a new page; false
   *  when it did not switch — a busy Tab the user kept where it was among
   *  them (`confirmLeave`). */
  switchWorktree(id: number, worktree: string): Promise<boolean>;
  /** Show `worktree`, a worktree of `repository` (its main worktree's path)
   *  checked by the caller, in a standalone worktree Tab of its own (#516),
   *  opened after the others and focused — or, a Tab showing it already,
   *  that one, focused: a working tree is in one Tab at a time. In the
   *  `background` (#510), nothing is focused: the Tab in front stays. */
  openStandalone(
    worktree: string,
    repository: string,
    options?: { background?: boolean }
  ): Promise<Tab<TabContent<V, P>>>;
  /** Bring back the Tabs the app was left with, in their order, the one in
   *  front again in front: each on its current worktree, or — that one not
   *  there now — on its repository's main worktree, if that is. */
  restore(): Promise<void>;
};

/** Where Tab views go in a window whose content is `width` × `height`: below
 *  the strip, the focused one alone in the window (the others are taken out
 *  of it, not hidden in it: nothing draws a view that is in no window), and
 *  every one at the window's size, since a graph sizes what it loads by its
 *  viewport. */
export function layoutTabViews<T>(
  tabs: readonly T[],
  focused: T | null,
  [width, height]: readonly [number, number],
  stripHeight: number
): {
  tab: T;
  bounds: { x: number; y: number; width: number; height: number };
  inWindow: boolean;
}[] {
  const bounds = { x: 0, y: stripHeight, width, height: Math.max(0, height - stripHeight) };
  return tabs.map((tab) => ({ tab, bounds, inWindow: tab === focused }));
}

/** The Tabs as the strip shows them: each by `title`, with `tooltip`, a
 *  standalone worktree Tab told apart (#516), the focused one marked — none while the Welcome page is in front (#461) — and
 *  one `asking` only behind another, since the one in front shows its prompt
 *  itself. */
export function tabStripEntries<C>(
  tabs: Pick<Tabs<C>, "list" | "focused">,
  title: (tab: Tab<C>) => string,
  asking: (tab: Tab<C>) => boolean,
  tooltip: (tab: Tab<C>) => string = (tab) => tab.repo,
  standalone: (tab: Tab<C>) => boolean = () => false
): TabStripEntry[] {
  const focused = tabs.focused();
  return tabs.list().map((tab) => ({
    id: tab.id,
    title: title(tab),
    tooltip: tooltip(tab),
    focused: tab === focused,
    asking: tab !== focused && asking(tab),
    standalone: standalone(tab)
  }));
}

/** A standalone worktree Tab's key (#516): apart from every repository's. */
const standaloneKey = (worktree: string) => `standalone:${worktree}`;

export function createTabWindow<V, P extends TabPageLike>(
  deps: TabWindowDeps<V, P>
): TabWindow<V, P> {
  const { tabStates, repoSource, logger } = deps;
  type OpenTab = Tab<TabContent<V, P>>;

  /** Save the list, then tell the window. */
  const changed = () => {
    // With the Welcome page in front over them (#461), the Tab behind it.
    tabStates.save(
      tabs.list().map((tab) => tab.content.state),
      (tabs.focused() ?? tabs.returnTo())?.content.state ?? null
    );
    deps.onChange();
  };

  const tabs: Tabs<TabContent<V, P>> = createTabs<TabContent<V, P>>({
    dispose: ({ view, page }) => {
      try {
        page.dispose();
      } finally {
        deps.disposeView(view);
      }
    },
    onChange: changed,
    onDisposeError: (e) => logger.logError(`tabs: closing a Tab failed: ${String(e)}`)
  });

  /** Opens, switches and restores, one after another: each decides on the
   *  Tabs as the one before it left them. */
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };

  const resolve = (repo: string) =>
    resolveToKnownRepo(repo, [
      ...tabs.list().map((tab) => tab.content.worktree),
      ...Object.keys(repoSource.getRepos())
    ]) ?? repo;

  /** What a Tab on `worktree` is keyed by and names as its repository. When
   *  git cannot say, the repository is `known` — what was stored of it —
   *  rather than the worktree itself, which would lose its main worktree. */
  const identityOf = async (worktree: string, known: string | null = null) => {
    const identity = await deps.identify(worktree);
    let repository: string;
    if (identity === null) repository = known ?? worktree;
    else if (identity.main === null) repository = worktree;
    // The main worktree as the known set spells it, when it is known.
    else repository = resolve(identity.main);
    return { key: identity?.key ?? worktree, repository, identified: identity !== null };
  };

  /** Show `worktree` in `tab`, in place of what it shows — unless it shows
   *  that graph already, or it is busy and the user would rather it went
   *  on (`confirmLeave`). */
  const show = async (tab: OpenTab, worktree: string): Promise<boolean> => {
    const { content } = tab;
    if (content.page.graph && content.worktree === worktree) return false;
    if (content.page.busy() && !(await deps.confirmLeave(tab, worktree))) {
      logger.log(`tabs: the Tab on ${content.worktree} is busy, kept there, not ${worktree}`);
      return false;
    }
    // Closed while the user was asked.
    if (!tabs.list().includes(tab)) return false;
    repoSource.addRepo(worktree);
    // A part of the page that failed to let go leaves the Tab on the next
    // worktree all the same: its watchers stop first (graphInstance.ts), and
    // a worktree being removed is let go of by this switch (#510).
    try {
      content.page.dispose();
    } catch (e: unknown) {
      logger.logError(`tabs: disposing of the page on ${content.worktree} failed: ${String(e)}`);
    }
    content.state.setLastActiveRepo(worktree);
    content.worktree = worktree;
    content.page = deps.graphPage(content.view, worktree, content.state, content.standalone);
    deps.load(content.view, tab.id);
    return true;
  };

  /** `tab` names `repository` as its repository from now on. */
  const setRepository = (tab: OpenTab, repository: string) => {
    tab.content.repository = repository;
    tabStates.setRepository(tab.content.state, repository);
  };

  const openRepo = (worktree: string) =>
    inTurn(async () => {
      const { key, repository, identified } = await identityOf(worktree);
      // The window went while git was asked (a launch forwarded as the app
      // quits): no Tab opens, and the list stays as the next session gets it.
      if (tabs.disposed()) throw new Error(`tabs: the window is gone, not opening ${worktree}`);
      repoSource.addRepo(repository);
      repoSource.addRepo(worktree);
      // A Tab on this very folder — its repository's, or one keyed by its
      // path: it could not show it when the app started, or git could not
      // say which repository it is when it opened — so that one working tree
      // is in one Tab only; or its repository's Tab; or, git saying nothing,
      // a Tab whose repository's main worktree this folder is.
      const existing =
        tabs.list().find((tab) => tab.content.worktree === worktree) ??
        tabs.find(key) ??
        (identified
          ? null
          : tabs
              .list()
              .find((tab) => !tab.content.standalone && tab.content.repository === worktree)) ??
        null;
      if (existing !== null) {
        if (identified && !existing.content.identified && tabs.rekey(existing.id, key)) {
          existing.content.identified = true;
        }
        // What git did not say leaves what the Tab knew of its repository.
        if (identified) setRepository(existing, repository);
        if (await show(existing, worktree)) {
          logger.log(`tabs: showing ${worktree} in the Tab of ${key}`);
        }
        // Saved and told, focused or not: what it shows may have changed.
        if (tabs.focused() === existing) changed();
        else tabs.focus(existing.id);
        return existing;
      }
      const { tab } = tabs.open(key, () => {
        const view = deps.makeView();
        const state = tabStates.newTab(worktree, repository);
        return {
          view,
          state,
          page: deps.graphPage(view, worktree, state, false),
          worktree,
          repository,
          identified,
          standalone: false
        };
      });
      deps.load(tab.content.view, tab.id);
      return tab;
    });

  const switchWorktree = (id: number, worktree: string) =>
    inTurn(async () => {
      const tab = tabs.list().find((t) => t.id === id);
      // A standalone worktree Tab shows its own worktree and no other (#516).
      if (tab === undefined || tab.content.standalone) return false;
      // Another Tab on it already — one keyed by its path, git having said
      // nothing when it opened — stays the only one: brought to the front,
      // its graph shown there if it could not show it before.
      const holder = tabs.list().find((t) => t !== tab && t.content.worktree === worktree);
      if (holder !== undefined) {
        logger.log(`tabs: ${worktree} is shown in another Tab, focusing it`);
        if (!holder.content.page.graph) await show(holder, worktree);
        if (tabs.focused() === holder) changed();
        else tabs.focus(holder.id);
        return false;
      }
      if (!(await show(tab, worktree))) return false;
      logger.log(`tabs: switching the Tab of ${tab.content.repository} to ${worktree}`);
      changed();
      return true;
    });

  const openStandalone = (
    worktree: string,
    repository: string,
    { background = false }: { background?: boolean } = {}
  ) =>
    inTurn(async () => {
      const shownIn = tabs.list().find((tab) => tab.content.worktree === worktree);
      if (shownIn !== undefined) {
        logger.log(`tabs: ${worktree} is shown in a Tab already, focusing it`);
        if (!shownIn.content.page.graph) await show(shownIn, worktree);
        if (tabs.focused() === shownIn || background) changed();
        else tabs.focus(shownIn.id);
        return shownIn;
      }
      repoSource.addRepo(worktree);
      logger.log(
        `tabs: opening ${worktree} of ${repository} in a Tab of its own${background ? ", behind the others" : ""}`
      );
      const { tab } = tabs.open(
        standaloneKey(worktree),
        () => {
          const view = deps.makeView();
          const state = tabStates.newTab(worktree, repository, { standalone: true });
          return {
            view,
            state,
            page: deps.graphPage(view, worktree, state, true),
            worktree,
            repository,
            identified: true,
            standalone: true
          };
        },
        { background }
      );
      deps.load(tab.content.view, tab.id);
      return tab;
    });

  /** What a stored Tab shows now: its worktree, or — a repository's Tab —
   *  its repository's main worktree when the worktree's folder is not there
   *  and the main's is. A standalone worktree Tab shows its own or none. */
  const restoredWorktree = async (state: ExtensionState): Promise<string | null> => {
    const worktree = state.getLastActiveRepo();
    if (worktree !== null || tabStates.isStandalone(state)) return worktree;
    const repository = tabStates.repositoryOf(state);
    const persisted = state.getPersistedRepoPath();
    if (repository === null || repository === persisted) return null;
    if (!(await isUsableRepoPathAsync(repository))) return null;
    logger.log(`tabs: ${persisted ?? "a Tab's worktree"} is not there, back to ${repository}`);
    state.setLastActiveRepo(repository);
    return state.getLastActiveRepo();
  };

  /** A Tab for a stored one: its graph on `worktree`, or — with none — why
   *  `persisted` cannot be shown. */
  const bringBack = (
    state: ExtensionState,
    persisted: string,
    worktree: string | null,
    {
      key,
      repository,
      identified,
      standalone
    }: { key: string; repository: string; identified: boolean; standalone: boolean }
  ): OpenTab => {
    if (worktree === null) {
      // Kept, saying why, until it is closed: its disk may only be
      // unmounted (GLOSSARY.md's Current repository).
      logger.log(`tabs: cannot restore ${persisted}, its folder is not there`);
    } else {
      logger.log(`tabs: restoring ${worktree}`);
      repoSource.addRepo(repository);
      repoSource.addRepo(worktree);
      tabStates.setRepository(state, repository);
    }
    const { tab } = tabs.open(key, () => {
      const view = deps.makeView();
      const page =
        worktree === null
          ? deps.noticePage(persisted)
          : deps.graphPage(view, worktree, state, standalone);
      return {
        view,
        state,
        page,
        worktree: worktree ?? persisted,
        repository,
        identified,
        standalone
      };
    });
    deps.load(tab.content.view, tab.id);
    return tab;
  };

  const restore = () =>
    inTurn(async () => {
      const { tabs: states, active } = tabStates.restore();
      // Every Tab asked about at once: git for each, not one after another.
      const plans = await Promise.all(
        states.map(async (state) => {
          const persisted = state.getPersistedRepoPath() ?? tabStates.repositoryOf(state);
          // A write refused (`setLastActiveRepo`) left nothing to show.
          if (persisted === null) return null;
          const worktree = await restoredWorktree(state);
          const stored = tabStates.repositoryOf(state);
          // Keyed by its worktree, and its repository as stored: nothing to
          // ask git (#516).
          const standalone = tabStates.isStandalone(state);
          const identity = standalone
            ? {
                key: standaloneKey(persisted),
                repository: stored ?? persisted,
                identified: true,
                standalone
              }
            : worktree === null
              ? { key: persisted, repository: stored ?? persisted, identified: false, standalone }
              : { ...(await identityOf(worktree, stored)), standalone };
          return { state, persisted, worktree, identity };
        })
      );
      // The window went while git was asked: the list stays as it was.
      if (tabs.disposed()) return;
      let front: OpenTab | null = null;
      for (const plan of plans) {
        if (plan === null) continue;
        const { state, persisted, worktree, identity } = plan;
        // A second entry for a repository already brought back is the same
        // Tab — two worktrees of it, as Tabs before #506 could hold them.
        const shown = tabs.find(identity.key) ?? bringBack(state, persisted, worktree, identity);
        if (state === active) front = shown;
      }
      if (front !== null) tabs.focus(front.id);
    });

  return { tabs, resolve, openRepo, switchWorktree, openStandalone, restore };
}
