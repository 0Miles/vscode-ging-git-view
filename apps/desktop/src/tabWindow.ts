/* The desktop window's Tabs as the main process runs them (#393, #506), apart
 * from Electron: a Tab is a repository, told from any other by its common dir,
 * and shows one of its worktrees at a time — its Current repository — or, a
 * standalone worktree Tab (#516), one worktree and only that one; or it is a
 * new tab (#501), on no repository yet, showing the Welcome page in a view of
 * its own until a repository opened from it takes its place. A working tree
 * is shown by one Tab at a time (`branchFilterStore` counts on it). Which
 * repository a request names among the Tabs and the known repositories,
 * opening it in a Tab — a new tab's, where it stands — or focusing the one it
 * is open in, switching a Tab to another of its worktrees, bringing back the
 * Tabs a session was left with (never its new tabs), and where each Tab's
 * view goes in the window. The views and what they show are made by the
 * factories handed in — Electron's in main.ts, fakes in the tests. */

import { resolveToKnownRepo } from "@ging/core/backend/utils/repoMatch";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";
import type { ExtensionState } from "@ging/core/extensionState";
import type { HostLogger, L10n } from "@ging/core/host/ports";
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

/** What a repository's Tab holds: its view, its persisted state, what its
 *  view shows, and which repository and worktree that is. */
export type RepoTabContent<V, P extends TabPageLike> = {
  /** Not a new tab. */
  newTab: false;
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

/** What a new tab holds (#501): its view and the Welcome page in it. It is
 *  on no repository and worktree, and keeps no state across sessions. */
export type NewTabContent<V, P extends TabPageLike> = {
  newTab: true;
  view: V;
  page: P;
  state: null;
  worktree: null;
  repository: null;
  identified: false;
  standalone: false;
};

/** What a Tab holds: a repository's, or a new tab's. */
export type TabContent<V, P extends TabPageLike> = RepoTabContent<V, P> | NewTabContent<V, P>;

/** A repository's Tab, as `isRepoTab` tells it from a new tab. */
export type RepoTab<V, P extends TabPageLike> = Tab<RepoTabContent<V, P>>;

/** Whether `tab` is a repository's Tab, not a new tab. */
export function isRepoTab<V, P extends TabPageLike>(
  tab: Tab<TabContent<V, P>>
): tab is RepoTab<V, P> {
  return !tab.content.newTab;
}

/** Whether `tab` is a new tab with nothing under way in it (#501): one a
 *  menu's Clone or Init can run in. */
function isEmptyNewTab<V, P extends TabPageLike>(tab: Tab<TabContent<V, P>>): boolean {
  return tab.content.newTab && !tab.content.page.busy();
}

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
  /** Whether to let `tab`, busy (`TabPageLike.busy`), go all the same —
   *  switched to `worktree` (#506), or closed (`null`, #589): what is under
   *  way there stops (`leaveQuestion`). */
  confirmLeave(tab: Tab<TabContent<V, P>>, worktree: string | null): Promise<boolean>;
  /** A view for a Tab, not yet loaded. */
  makeView(): V;
  /** A graph on `worktree` in `view`, its Current repository kept in
   *  `state`; a standalone worktree Tab's (#516) when `standalone`. */
  graphPage(view: V, worktree: string, state: ExtensionState, standalone: boolean): P;
  /** In place of a graph, why `persisted` cannot be shown. */
  noticePage(persisted: string): P;
  /** A new tab's page in `view` (#501): the Welcome page. */
  welcomePage(view: V): P;
  /** Load Tab `id`'s page in `view`, the first time or anew. */
  load(view: V, id: number): void;
  /** Done with a Tab's view, once its page is disposed of. */
  disposeView(view: V): void;
  /** The user asked for `tab` (`emptyNewTab`): the window comes to the front,
   *  from behind the settings or statistics window too, and the keyboard goes
   *  into the Tab's view — also when it was in front already, the keyboard
   *  then on the strip's + button (#588). */
  reveal(tab: Tab<TabContent<V, P>>): void;
  /** After every change to the Tabs, their order or focus, or the worktree
   *  one shows, once it is saved. */
  onChange(): void;
};

/** An open asked for before its repository is known (`TabWindow.ask`). */
export type AskedOpen<V, P extends TabPageLike> = {
  /** Open `worktree` as `TabWindow.openRepo` does, as asked. */
  open(worktree: string): Promise<RepoTab<V, P>>;
  /** Nothing is opened after all. Once `open` is called, nothing to drop;
   *  `open` after `drop`, or a second `open`, is asked anew. */
  drop(): void;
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
   *  Opened `into` a new tab still open (#501) with nothing under way in it
   *  (`TabPageLike.busy`, asked when it is opened), its repository having no Tab
   *  yet, that new tab becomes its Tab where it stands; its repository's Tab
   *  there already, that one is focused and the new tab closed. Asked from a
   *  new tab not in front — a clone finished behind the Tab the user is on —
   *  nothing is brought forward, unless the user goes to that new tab before
   *  it settles (#588). Settles once it shows, after any open, switch or
   *  restore asked before. */
  openRepo(worktree: string, options?: { into?: number }): Promise<RepoTab<V, P>>;
  /** An open asked for now — from new tab `into`, or with no new tab — whose
   *  repository is known only later: once a folder is chosen in a dialog, or
   *  checked (#502). From now until it is opened and has settled, or dropped,
   *  `into` is no empty new tab for `emptyNewTab`, and the Tab in front now
   *  is what tells whether the user has moved on, as `openRepo` asked now
   *  would. */
  ask(into?: number): AskedOpen<V, P>;
  /** A new tab with nothing under way in it (`TabPageLike.busy`) and no
   *  repository asked to open into it (`ask`, `openRepo`'s `into`, #502), focused:
   *  the focused Tab when it is one, else the first such along the strip,
   *  else a new tab opened after the others (#501). The user asked for it:
   *  it is revealed (`TabWindowDeps.reveal`), in front already or not (#588). */
  emptyNewTab(): Tab<NewTabContent<V, P>>;
  /** `emptyNewTab`, for the menu's Clone or Init to ask in, and a way back
   *  once the user cancels what it asks before anything runs (#588):
   *  `cancelled()` brings the Tab that was in front back to the front, and
   *  closes the new tab if it was opened for this. Nothing changes when the
   *  new tab was the one in front, when the user has gone to another Tab
   *  since, when something is under way in it or a repository is asked to
   *  open into it, or when the Tab that was in front has closed. */
  askInEmptyNewTab(): { tab: Tab<NewTabContent<V, P>>; cancelled(): void };
  /** Close Tab `id` as the user asked — its close button on the strip, or a
   *  middle click: busy (`TabPageLike.busy`), only once the user says to let
   *  it go (`confirmLeave`), as switching it away asks (#589). True once it
   *  is closed; false when it stays — the user kept it, or it was asked
   *  about already — or it closed otherwise meanwhile. */
  close(id: number): Promise<boolean>;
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
  ): Promise<RepoTab<V, P>>;
  /** Bring back the Tabs the app was left with, in their order, the one in
   *  front again in front: each on its current worktree, or — that one not
   *  there now — on its repository's main worktree, if that is. With none to
   *  bring back, a new tab (#501): the window is never empty. */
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
 *  standalone worktree Tab (#516) and a new tab (#501) told apart, the
 *  focused one marked, and one `asking` only behind another, since the one in
 *  front shows its prompt itself. */
export function tabStripEntries<C>(
  tabs: Pick<Tabs<C>, "list" | "focused">,
  title: (tab: Tab<C>) => string,
  asking: (tab: Tab<C>) => boolean,
  tooltip: (tab: Tab<C>) => string = (tab) => tab.repo ?? "",
  standalone: (tab: Tab<C>) => boolean = () => false
): TabStripEntry[] {
  const focused = tabs.focused();
  return tabs.list().map((tab) => ({
    id: tab.id,
    title: title(tab),
    tooltip: tooltip(tab),
    focused: tab === focused,
    asking: tab !== focused && asking(tab),
    standalone: standalone(tab),
    newTab: tab.repo === null
  }));
}

/** What the user is asked before a busy Tab is let go of
 *  (`TabWindowDeps.confirmLeave`): switched to `worktree` (#506), or closed
 *  (`null`, #589) — a new tab's `clone` running (`RepoCloning.cloneRunning`)
 *  cancelled then, and the folder it made deleted. The first button lets it
 *  go; the second, the default, keeps it. */
export function leaveQuestion(
  l10n: Pick<L10n, "t">,
  worktree: string | null,
  clone: { url: string; folder: string } | null
): { message: string; detail: string; buttons: [string, string] } {
  if (worktree !== null) {
    return {
      message: l10n.t("desktop.worktree.busy"),
      detail: l10n.t("desktop.worktree.busyDetail", worktree),
      buttons: [l10n.t("desktop.worktree.busySwitch"), l10n.t("dialog.cancel")]
    };
  }
  if (clone !== null) {
    return {
      message: l10n.t("desktop.clone.closeMessage"),
      detail: l10n.t("desktop.clone.closeDetail", clone.url, clone.folder),
      // Not Cancel: it would read as cancelling the clone.
      buttons: [l10n.t("desktop.clone.closeConfirm"), l10n.t("desktop.clone.keepCloning")]
    };
  }
  return {
    message: l10n.t("desktop.worktree.busy"),
    detail: l10n.t("desktop.tab.busyCloseDetail"),
    buttons: [l10n.t("desktop.tab.close"), l10n.t("dialog.cancel")]
  };
}

/** A standalone worktree Tab's key (#516): apart from every repository's. */
const standaloneKey = (worktree: string) => `standalone:${worktree}`;

export function createTabWindow<V, P extends TabPageLike>(
  deps: TabWindowDeps<V, P>
): TabWindow<V, P> {
  const { tabStates, repoSource, logger } = deps;
  type OpenTab = RepoTab<V, P>;
  type NewTab = Tab<NewTabContent<V, P>>;

  /** The repository's Tab last in front: what the next session brings to the
   *  front while a new tab is in front, as the Tab behind the Welcome page was
   *  before #501. */
  let repoFront: OpenTab | null = null;

  /** Save the list — its repositories' Tabs: a new tab is never kept (#501)
   *  — and the one in front, or with a new tab there the repository's Tab
   *  last in front; then tell the window. */
  const changed = () => {
    const focused = tabs.focused();
    if (focused !== null && isRepoTab(focused)) repoFront = focused;
    const listed = repoTabs();
    const front = repoFront !== null && listed.includes(repoFront) ? repoFront : null;
    tabStates.save(
      listed.map((tab) => tab.content.state),
      front?.content.state ?? null
    );
    deps.onChange();
  };

  /** A new tab's content, its Welcome page loaded for the Tab `id`. */
  const newTabContent = (id: number): NewTabContent<V, P> => {
    const view = deps.makeView();
    const content: NewTabContent<V, P> = {
      newTab: true,
      view,
      page: deps.welcomePage(view),
      state: null,
      worktree: null,
      repository: null,
      identified: false,
      standalone: false
    };
    deps.load(view, id);
    return content;
  };

  const tabs: Tabs<TabContent<V, P>> = createTabs<TabContent<V, P>>({
    newTab: newTabContent,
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
  /** For each open waiting its turn, the Tab in front as things stand for
   *  it: the one in front when it was asked, or where an earlier step in turn
   *  moved the focus since (#502). */
  const waitingOpens = new Set<Asked>();
  const focusedId = () => tabs.focused()?.id ?? null;
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };
  /** A step's own change to the Tabs, made at once (#502): the focus it moves
   *  it moves for the opens waiting after it, not the user, so they go by
   *  where it left it. Only what `change` itself does counts — the user
   *  moving the focus while a step waits on git is the user moving on. */
  const byStep = <T>(change: () => T): T => {
    const before = focusedId();
    const result = change();
    const after = focusedId();
    if (after !== before) for (const open of waitingOpens) open.inFront = after;
    return result;
  };

  /** An open as it was asked (`ask`): the Tab in front then, as earlier
   *  steps in turn left it (#502), and whether it was asked from a new tab
   *  behind that one (#588). */
  type Asked = { inFront: number | null; behind: boolean };

  /** The repositories' Tabs, in the strip's order: no new tab. */
  const repoTabs = (): OpenTab[] => tabs.list().filter(isRepoTab);
  /** Tab `id`, while it is a new tab. */
  const newTabOf = (id: number | undefined): NewTab | null => {
    const tab = tabs.list().find((t) => t.id === id);
    return tab !== undefined && tab.content.newTab ? (tab as NewTab) : null;
  };

  const resolve = (repo: string) =>
    resolveToKnownRepo(repo, [
      ...repoTabs().map((tab) => tab.content.worktree),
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

  /** Whether the user lets `tab` go — switched to `worktree`, or closed
   *  (`null`): one rule for both (#589), asked only while it is busy. */
  const mayLeave = async (tab: Tab<TabContent<V, P>>, worktree: string | null): Promise<boolean> =>
    !tab.content.page.busy() || deps.confirmLeave(tab, worktree);

  /** Show `worktree` in `tab`, in place of what it shows — unless it shows
   *  that graph already, or it is busy and the user would rather it went
   *  on (`confirmLeave`). */
  const show = async (tab: OpenTab, worktree: string): Promise<boolean> => {
    const { content } = tab;
    if (content.page.graph && content.worktree === worktree) return false;
    if (!(await mayLeave(tab, worktree))) {
      logger.log(`tabs: the Tab on ${content.worktree} is busy, kept there, not ${worktree}`);
      return false;
    }
    // Closed while the user was asked.
    if (!repoTabs().includes(tab)) return false;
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

  /** New tab `blank` becomes the Tab of `worktree` where it stands (#501):
   *  its Welcome page gives way to the graph, in the same view. */
  const becomeRepoTab = (
    blank: NewTab,
    worktree: string,
    { key, repository, identified }: { key: string; repository: string; identified: boolean },
    movedOn: boolean
  ): OpenTab => {
    tabs.rekey(blank.id, key);
    try {
      blank.content.page.dispose();
    } catch (e: unknown) {
      logger.logError(`tabs: disposing of a new tab's page failed: ${String(e)}`);
    }
    const { view } = blank.content;
    const state = tabStates.newTab(worktree, repository);
    const tab = blank as unknown as OpenTab;
    tab.content = {
      newTab: false,
      view,
      state,
      page: deps.graphPage(view, worktree, state, false),
      worktree,
      repository,
      identified,
      standalone: false
    };
    deps.load(view, tab.id);
    logger.log(`tabs: opening ${worktree} in the new tab it was asked from`);
    // Not brought forward once the user has gone to another Tab since it was
    // asked for (#502), nor asked from behind the one in front (#588): that
    // one stays in front.
    if (movedOn || tabs.focused() === tab) changed();
    else tabs.focus(tab.id);
    return tab;
  };

  /** The new tabs a repository is asked to open into (`ask`), by how many
   *  opens, until each settles or is dropped: none is empty for
   *  `emptyNewTab` (#502). */
  const openingInto = new Map<number, number>();
  const claim = (id: number) => openingInto.set(id, (openingInto.get(id) ?? 0) + 1);
  const unclaim = (id: number) => {
    const left = (openingInto.get(id) ?? 0) - 1;
    if (left > 0) openingInto.set(id, left);
    else openingInto.delete(id);
  };

  const ask = (into?: number): AskedOpen<V, P> => {
    if (into !== undefined) claim(into);
    /** The Tab in front when it was asked for, as earlier steps in turn left
     *  it: another there once it settles, the user has moved on (#502). A new
     *  tab behind it asking — a clone finished there — leaves it there (#588). */
    const asked: Asked = {
      inFront: focusedId(),
      behind: newTabOf(into) !== null && focusedId() !== into
    };
    waitingOpens.add(asked);
    let held = true;
    const letGo = () => {
      if (!held) return;
      held = false;
      waitingOpens.delete(asked);
      if (into !== undefined) unclaim(into);
    };
    return {
      open: (worktree) => {
        // Dropped, or opened already: asked again, as things stand now.
        if (!held) return ask(into).open(worktree);
        // From now on it is the open's to let go, once it settles.
        held = false;
        const opening = openAsked(worktree, into, asked);
        return into === undefined ? opening : opening.finally(() => unclaim(into));
      },
      drop: letGo
    };
  };

  const openAsked = (worktree: string, into: number | undefined, asked: Asked): Promise<OpenTab> =>
    inTurn(async () => {
      waitingOpens.delete(asked);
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
        repoTabs().find((tab) => tab.content.worktree === worktree) ??
        (tabs.find(key) as OpenTab | null) ??
        (identified
          ? null
          : repoTabs().find(
              (tab) => !tab.content.standalone && tab.content.repository === worktree
            )) ??
        null;
      /** The new tab it was asked from, while it is still one with nothing
       *  under way: a clone or a question started in it since it was asked
       *  goes on there, and the repository opens in a Tab of its own. */
      const from = newTabOf(into);
      const blank = from !== null && !from.content.page.busy() ? from : null;
      if (from !== null && blank === null) {
        logger.log(`tabs: the new tab ${worktree} was asked from is busy, left as it is`);
      }
      /** What it opens stays behind the Tab in front: the user has moved on
       *  since it was asked (#502), or it was asked from behind (#588) —
       *  unless the user is on the new tab it was asked from, which goes. */
      const stayBehind = () =>
        tabs.focused() !== blank &&
        (asked.behind || (blank !== null && focusedId() !== asked.inFront));
      if (existing !== null) {
        if (identified && !existing.content.identified && tabs.rekey(existing.id, key)) {
          existing.content.identified = true;
        }
        // What git did not say leaves what the Tab knew of its repository.
        if (identified) setRepository(existing, repository);
        if (await show(existing, worktree)) {
          logger.log(`tabs: showing ${worktree} in the Tab of ${key}`);
        }
        // A clone or a question started in the new tab while the user was
        // asked about leaving the Tab it goes to (`show`): it stays (#589).
        const closing = blank !== null && !blank.content.page.busy() ? blank : null;
        if (blank !== null && closing === null) {
          logger.log(`tabs: the new tab ${worktree} was asked from got busy, left as it is`);
        }
        // Saved and told, focused or not: what it shows may have changed.
        // Asked from a new tab, it is not brought forward once the user has
        // gone to another Tab meanwhile (#502), nor asked from a new tab
        // behind (#588) — unless the user is on that new tab, which goes: its
        // repository's Tab takes its place.
        byStep(() => {
          if (stayBehind() || tabs.focused() === existing) changed();
          else tabs.focus(existing.id);
          // At most one Tab on a repository: the new tab it was asked from goes.
          if (closing !== null) {
            logger.log(
              `tabs: ${worktree} has a Tab already, closing the new tab it was asked from`
            );
            tabs.close(closing.id);
          }
        });
        return existing;
      }
      if (blank !== null) {
        return byStep(() =>
          becomeRepoTab(blank, worktree, { key, repository, identified }, stayBehind())
        );
      }
      const { tab } = byStep(() =>
        tabs.open(
          key,
          () => {
            const view = deps.makeView();
            const state = tabStates.newTab(worktree, repository);
            return {
              newTab: false,
              view,
              state,
              page: deps.graphPage(view, worktree, state, false),
              worktree,
              repository,
              identified,
              standalone: false
            };
          },
          // Asked from a new tab behind, now busy or closed (#588).
          { background: asked.behind }
        )
      );
      deps.load(tab.content.view, tab.id);
      return tab as OpenTab;
    });

  const openRepo = (worktree: string, { into }: { into?: number } = {}) => ask(into).open(worktree);

  const emptyNewTab = (): NewTab => {
    const empty = (tab: Tab<TabContent<V, P>>) => isEmptyNewTab(tab) && !openingInto.has(tab.id);
    const focused = tabs.focused();
    const tab =
      focused !== null && empty(focused) ? focused : (tabs.list().find(empty) ?? tabs.openNew());
    tabs.focus(tab.id);
    // In front already, the focus did not move and the keyboard would stay
    // where it was; and the window may be behind another of the app's.
    deps.reveal(tab);
    return tab as NewTab;
  };

  const askInEmptyNewTab = () => {
    const from = tabs.focused();
    const had = new Set(tabs.list());
    const tab = emptyNewTab();
    const opened = !had.has(tab);
    const cancelled = () => {
      if (from === null || from === tab || !tabs.list().includes(from)) return;
      if (tabs.focused() !== tab || !isEmptyNewTab(tab) || openingInto.has(tab.id)) return;
      logger.log(`tabs: cancelled in a new tab, back to the Tab it was asked from`);
      tabs.focus(from.id);
      if (opened) tabs.close(tab.id);
    };
    return { tab, cancelled };
  };

  /** The Tabs the user is being asked whether to close. */
  const closeAsked = new Set<number>();

  const close = async (id: number): Promise<boolean> => {
    const tab = tabs.list().find((t) => t.id === id);
    if (tab === undefined || closeAsked.has(id)) return false;
    const { page } = tab.content;
    closeAsked.add(id);
    let leave: boolean;
    try {
      leave = await mayLeave(tab, null);
    } finally {
      closeAsked.delete(id);
    }
    if (!leave) {
      logger.log(`tabs: the Tab on ${tab.content.worktree ?? "no repository"} is busy, kept open`);
      return false;
    }
    // Closed while the user was asked.
    if (!tabs.list().includes(tab)) return false;
    // It shows another page since — a clone ended and its new tab became the
    // repository's Tab: what the user said yes to is gone, and that page is
    // asked about anew if it is busy.
    if (tab.content.page !== page) return close(id);
    tabs.close(id);
    return true;
  };

  const switchWorktree = (id: number, worktree: string) =>
    inTurn(async () => {
      const tab = repoTabs().find((t) => t.id === id);
      // A standalone worktree Tab shows its own worktree and no other (#516).
      if (tab === undefined || tab.content.standalone) return false;
      // Another Tab on it already — one keyed by its path, git having said
      // nothing when it opened — stays the only one: brought to the front,
      // its graph shown there if it could not show it before.
      const holder = repoTabs().find((t) => t !== tab && t.content.worktree === worktree);
      if (holder !== undefined) {
        logger.log(`tabs: ${worktree} is shown in another Tab, focusing it`);
        if (!holder.content.page.graph) await show(holder, worktree);
        byStep(() => (tabs.focused() === holder ? changed() : tabs.focus(holder.id)));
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
      const shownIn = repoTabs().find((tab) => tab.content.worktree === worktree);
      if (shownIn !== undefined) {
        logger.log(`tabs: ${worktree} is shown in a Tab already, focusing it`);
        if (!shownIn.content.page.graph) await show(shownIn, worktree);
        byStep(() =>
          tabs.focused() === shownIn || background ? changed() : tabs.focus(shownIn.id)
        );
        return shownIn;
      }
      repoSource.addRepo(worktree);
      logger.log(
        `tabs: opening ${worktree} of ${repository} in a Tab of its own${background ? ", behind the others" : ""}`
      );
      const { tab } = byStep(() =>
        tabs.open(
          standaloneKey(worktree),
          () => {
            const view = deps.makeView();
            const state = tabStates.newTab(worktree, repository, { standalone: true });
            return {
              newTab: false,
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
        )
      );
      deps.load(tab.content.view, tab.id);
      return tab as OpenTab;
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
        newTab: false,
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
    return tab as OpenTab;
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
      byStep(() => {
        let front: OpenTab | null = null;
        for (const plan of plans) {
          if (plan === null) continue;
          const { state, persisted, worktree, identity } = plan;
          // A second entry for a repository already brought back is the same
          // Tab — two worktrees of it, as Tabs before #506 could hold them.
          const shown =
            (tabs.find(identity.key) as OpenTab | null) ??
            bringBack(state, persisted, worktree, identity);
          if (state === active) front = shown;
        }
        if (front !== null) tabs.focus(front.id);
        // Nothing to bring back: the Welcome page, in a new tab of its own.
        if (tabs.list().length === 0) tabs.openNew();
      });
    });

  return {
    tabs,
    resolve,
    openRepo,
    ask,
    emptyNewTab,
    askInEmptyNewTab,
    close,
    switchWorktree,
    openStandalone,
    restore
  };
}
