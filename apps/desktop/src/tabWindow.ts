/* The desktop window's Tabs as the main process runs them (#393, #506), apart
 * from Electron: a Tab is a repository, told from any other by its common dir,
 * and shows one of its worktrees at a time — its Current repository — or, a
 * standalone worktree Tab (#516), one worktree and only that one; or it is a
 * new tab (#501), on no repository yet, showing the Welcome page in a view of
 * its own until a repository opened from it takes its place; or it is the
 * settings', one at most. A working tree
 * is shown by one Tab at a time (`branchFilterStore` counts on it). Which
 * repository a request names among the Tabs and the known repositories,
 * opening it in a Tab — a new tab's, where it stands — or focusing the one it
 * is open in, switching a Tab to another of its worktrees, bringing back the
 * Tabs a session was left with (never its new tabs, nor the settings'), and where each Tab's
 * view goes in the window. The views and what they show are made by the
 * factories handed in — Electron's in main.ts, fakes in the tests. */

import { resolveToKnownRepo } from "@ging/core/backend/utils/repoMatch";
import type { FolderUnusable, WorktreeUnusable } from "@ging/core/extension/repoWorktrees";
import type { ExtensionState } from "@ging/core/extensionState";
import type { HostLogger, L10n } from "@ging/core/host/ports";
import type { TabStates } from "@ging/core/tabStates";
import type { DesktopRepoSource } from "@ging/desktop/ports/repoSource";
import type { WorktreeEntry } from "@ging/shared/backend/types";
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
  view: V;
  state: ExtensionState;
  page: P;
  /** Its current worktree's path: what its graph shows, or — for a notice —
   *  the path it could not show. */
  worktree: string;
  /** Its repository, as the recent list names it: the main worktree's path,
   *  or the worktree's own when there is no main working tree (a bare
   *  repository) or git could not say. Read from `TabStates`, which keeps
   *  it for the next session: set there (`TabStates.setRepository`), never
   *  here (#590). */
  readonly repository: string;
  /** Whether git told which repository it is: a Tab that could not show its
   *  folder is keyed by the folder's path until it does. */
  identified: boolean;
  /** What git last said tells its repository from any other — its common
   *  dir, the key of its repository's Tab — whatever this Tab is keyed by: a
   *  standalone worktree Tab's own key is apart from it (#516). What the
   *  recent list is told of an open (#608); null until git has said. */
  repositoryKey: string | null;
  /** A standalone worktree Tab (#516): it shows `worktree` alone, never
   *  switched to another, beside its repository's Tab. Read from
   *  `TabStates`, which keeps it for the next session (#590). */
  readonly standalone: boolean;
};

/** What a new tab holds (#501): its view and the Welcome page in it. It is
 *  on no repository and worktree, and keeps no state across sessions. */
export type NewTabContent<V, W extends TabPageLike> = {
  view: V;
  page: W;
};

/** What the settings' Tab holds: its view and the settings page in it. As a
 *  new tab, it is on no repository and is not kept across sessions. */
export type SettingsTabContent<V, P extends TabPageLike> = {
  view: V;
  page: P;
};

/** What a Tab holds: a repository's, a new tab's or the settings' — which one
 *  is the Tab's to say (`isRepoTab`, `isNewTab`), not its content's. */
export type TabContent<V, P extends TabPageLike, W extends TabPageLike = P> =
  | RepoTabContent<V, P>
  | NewTabContent<V, W>
  | SettingsTabContent<V, P>;

/** A repository's Tab, as `isRepoTab` tells it from a new tab. */
export type RepoTab<V, P extends TabPageLike> = Tab<RepoTabContent<V, P>> & { repo: string };

/** A new tab (#501), as `isNewTab` tells it from a repository's Tab. */
export type NewTab<V, W extends TabPageLike> = Tab<NewTabContent<V, W>> & { repo: null };

/** The settings' Tab (`Tab.settings`). */
export type SettingsTab<V, P extends TabPageLike> = Tab<SettingsTabContent<V, P>> & {
  repo: null;
  settings: true;
};

/** A Tab of the window: a repository's, a new tab, or the settings'. Its
 *  `repo` and `settings` tell which (ADR-0036), and nothing else does (#590). */
export type WindowTab<V, P extends TabPageLike, W extends TabPageLike = P> =
  | RepoTab<V, P>
  | NewTab<V, W>
  | SettingsTab<V, P>;

/** Whether `tab` is a repository's Tab, not a new tab nor the settings': it is on a
 *  repository (`Tab.repo`, ADR-0036). */
export function isRepoTab<V, P extends TabPageLike, W extends TabPageLike = P>(
  tab: Tab<TabContent<V, P, W>>
): tab is RepoTab<V, P> {
  return tab.repo !== null;
}

/** Whether `tab` is a new tab (#501): on no repository yet (`Tab.repo`), and
 *  not the settings'. */
export function isNewTab<V, P extends TabPageLike, W extends TabPageLike = P>(
  tab: Tab<TabContent<V, P, W>>
): tab is NewTab<V, W> {
  return tab.repo === null && !tab.settings;
}

/** A worktree refused before any Tab shows it (`TabWindowDeps.unusable`,
 *  #610): why it is not one of the Tab's repository's to show now. Said by
 *  the side view that asked, by its reason. */
export type WorktreeRefusal = { unusable: WorktreeUnusable };

/** Whether `outcome` is a worktree refused (`WorktreeRefusal`). */
export const isRefusal = (outcome: unknown): outcome is WorktreeRefusal =>
  typeof outcome === "object" && outcome !== null && "unusable" in outcome;

/** What came of switching a Tab to a worktree (`TabWindow.switchWorktree`). */
export type TabSwitch =
  /** It shows the worktree now, on a new page. */
  | "switched"
  /** It showed that worktree's graph already: nothing changed. */
  | "shown"
  /** It was busy, and the user kept it where it was (`confirmLeave`). */
  | "kept"
  /** No such repository's Tab, or it closed while the user was asked. */
  | "gone"
  /** A standalone worktree Tab, which shows its own worktree alone (#516). */
  | "standalone"
  /** Another Tab shows the worktree: that one was brought to the front. */
  | "elsewhere"
  /** Not one of the Tab's repository's worktrees to show now (#610): the
   *  Tab stays where it was. */
  | WorktreeRefusal;

/** Which repository a working tree belongs to (core's `identifyRepository`):
 *  what tells it from any other, and its main worktree's path — null when
 *  there is no main working tree. */
export type TabRepoIdentity = { key: string; main: string | null };

export type TabWindowDeps<V, P extends TabPageLike, W extends TabPageLike = P> = {
  tabStates: Pick<
    TabStates,
    "restore" | "newTab" | "save" | "repositoryOf" | "setRepository" | "isStandalone"
  >;
  repoSource: Pick<DesktopRepoSource, "getRepos" | "addRepo">;
  logger: Pick<HostLogger, "log" | "logError">;
  /** The repository the working tree at `worktree` belongs to; null when git
   *  cannot say. */
  identify(worktree: string): Promise<TabRepoIdentity | null>;
  /** Why the folder `worktree` is not a worktree of the repository keyed
   *  `repository` (its common dir, `identify`'s key) to show now — listed
   *  by it, neither bare nor prunable, there, the top of a working tree,
   *  and that repository's; null when it is (core's `worktreeUnusableIn`).
   *  Asked before a Tab is switched to it, or opens on it standalone (#610). */
  unusable(worktree: string, repository: string): Promise<WorktreeUnusable | null>;
  /** Why the worktree `entry` names, kept as one of the repository at
   *  `repository` (a working tree of it), is not one to show now; null when
   *  it is, "unknown" when git cannot tell now (core's
   *  `storedWorktreeUnusable`). */
  storedWorktreeUnusable(
    entry: WorktreeEntry,
    repository: string
  ): Promise<FolderUnusable | "unknown" | null>;
  /** Whether to let `tab`, busy (`TabPageLike.busy`), go all the same —
   *  switched to `worktree` (#506), or closed (`null`, #589): what is under
   *  way there stops (`leaveQuestion`). */
  confirmLeave(tab: WindowTab<V, P, W>, worktree: string | null): Promise<boolean>;
  /** A view for a Tab, not yet loaded. */
  makeView(): V;
  /** A graph on `worktree` in `view`, its Current repository kept in
   *  `state`; a standalone worktree Tab's (#516) when `standalone`. */
  graphPage(view: V, worktree: string, state: ExtensionState, standalone: boolean): P;
  /** In place of a graph, why `persisted` cannot be shown. */
  noticePage(persisted: string, view: V): P;
  /** A new tab's page in `view` (#501): the Welcome page. */
  welcomePage(view: V): W;
  /** The settings' page in `view`. */
  settingsPage(view: V): P;
  /** Load Tab `id`'s page in `view`, the first time or anew. */
  load(view: V, id: number): void;
  /** Done with a Tab's view, once its page is disposed of. */
  disposeView(view: V): void;
  /** The user asked for `tab` (`emptyNewTab`, `openSettings`): the window comes
   *  to the front, from behind the statistics window too, and the keyboard goes
   *  into the Tab's view — also when it was in front already, the keyboard
   *  then on the strip's + button (#588). */
  reveal(tab: NewTab<V, W> | SettingsTab<V, P>): void;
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

export type TabWindow<V, P extends TabPageLike, W extends TabPageLike = P> = {
  tabs: Tabs<TabContent<V, P, W>>;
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
   *  restore asked before, in a Tab that is open: one closed while the user
   *  was asked about leaving it (`confirmLeave`) leaves it to open as though
   *  it had none. In the `background` (#619), nothing is brought forward:
   *  the Tab in front stays, as for an open asked from a new tab behind. */
  openRepo(
    worktree: string,
    options?: { into?: number; background?: boolean }
  ): Promise<RepoTab<V, P>>;
  /** An open asked for now — from new tab `into`, or with no new tab — whose
   *  repository is known only later: once a folder is chosen in a dialog, or
   *  checked (#502). From now until it is opened and has settled, or dropped,
   *  `into` is no empty new tab for `emptyNewTab`, and the Tab in front now
   *  is what tells whether the user has moved on, as `openRepo` asked now
   *  would. */
  ask(into?: number, options?: { background?: boolean }): AskedOpen<V, P>;
  /** A new tab with nothing under way in it (`TabPageLike.busy`) and no
   *  repository asked to open into it (`ask`, `openRepo`'s `into`, #502), focused:
   *  the focused Tab when it is one, else the first such along the strip,
   *  else a new tab opened after the others (#501). The user asked for it:
   *  it is revealed (`TabWindowDeps.reveal`), in front already or not (#588). */
  emptyNewTab(): NewTab<V, W>;
  /** The settings in their Tab, one at most, focused: the one open, else one
   *  opened after the others. The user asked for it: it is revealed, as
   *  `emptyNewTab` is. */
  openSettings(): SettingsTab<V, P>;
  /** The focused Tab when it is an empty new tab as `emptyNewTab` tells one
   *  — nothing under way in it, no repository asked to open into it — else
   *  null: what a repository opened from the menu or by a launch takes the
   *  place of (#501, #502). */
  focusedEmptyNewTab(): NewTab<V, W> | null;
  /** `emptyNewTab`, for the menu's Clone or Init to ask in, and a way back
   *  once the user cancels what it asks before anything runs (#588):
   *  `cancelled()` brings the Tab that was in front back to the front, and
   *  closes the new tab if it was opened for this. Nothing changes when the
   *  new tab was the one in front, when the user has gone to another Tab
   *  since, when something is under way in it or a repository is asked to
   *  open into it, or when the Tab that was in front has closed. */
  askInEmptyNewTab(): { tab: NewTab<V, W>; cancelled(): void };
  /** Close Tab `id` as the user asked — its close button on the strip, or a
   *  middle click: busy (`TabPageLike.busy`), only once the user says to let
   *  it go (`confirmLeave`), as switching it away asks (#589). True once it
   *  is closed; false when it stays — the user kept it, or it was asked
   *  about already — or it closed otherwise meanwhile. */
  close(id: number): Promise<boolean>;
  /** Close the Tabs the strip's context menu on Tab `id` names (`TabsToClose`),
   *  one after another, each as `close` closes it: a busy one only once the
   *  user says to let it go. Closing the others or those to its right brings
   *  Tab `id` to the front first, as a browser's tab strip does. Settles once
   *  every one has been closed or kept. */
  closeMany(id: number, which: TabsToClose): Promise<void>;
  /** Switch Tab `id` to `worktree`, another of its repository's worktrees,
   *  in the same Tab — once it is told one of them to show now
   *  (`TabWindowDeps.unusable`, #610): one that is not is refused, the Tab
   *  left where it was. Settles on what came of it (`TabSwitch`); rejects
   *  when the page on `worktree` cannot be made, the Tab left as it was. */
  switchWorktree(id: number, worktree: string): Promise<TabSwitch>;
  /** Show `worktree`, a worktree of `repository` (its main worktree's path),
   *  in a standalone worktree Tab of its own (#516), opened after the others
   *  and focused — or, a Tab showing it already, that one, focused: a working
   *  tree is in one Tab at a time. Refused, nothing opened, unless it is told
   *  one of the repository's worktrees to show now, as `switchWorktree` tells
   *  it (#610). In the `background` (#510), nothing is focused: the Tab in
   *  front stays. Opened `into` an empty new tab, that one becomes its Tab
   *  where it stands, or — a Tab showing it already — is closed, as for
   *  `openRepo`; it is not brought forward once the user has left it. */
  openStandalone(
    worktree: string,
    repository: string,
    options?: { background?: boolean; into?: number }
  ): Promise<RepoTab<V, P> | WorktreeRefusal>;
  /** Open `worktree`, one of `repository`'s as a list names both: a linked
   *  worktree in a standalone worktree Tab (`openStandalone`), its repository's
   *  Tab left on what it shows; the repository's own in its repository's Tab
   *  (`openRepo`). */
  openListed(
    worktree: string,
    repository: string,
    options?: { into?: number }
  ): Promise<RepoTab<V, P> | WorktreeRefusal>;
  /** Settles once every open, switch and restore asked before it has
   *  (#619): the Tabs as they leave them, nothing changed of its own. */
  settled(): Promise<void>;
  /** Whether a repository's Tab — standalone or not — is on `repository`,
   *  as the recent list names it (`RepoTabContent.repository`), once every
   *  open, switch and restore asked before has settled (`settled`): a Tab
   *  being brought back is told by the repository git names, not the one
   *  stored. What the Welcome page's Forget leaves on the list (#607). */
  holds(repository: string): Promise<boolean>;
  /** Bring back the Tabs the app was left with, in their order, the one in
   *  front again in front: each on its current worktree, or — that one not
   *  there now — on its repository's main worktree, if that is. No two on one
   *  repository or one working tree, and no linked worktree's Tab lost to its
   *  repository's (#606). With none to bring back, a new tab (#501): the
   *  window is never empty, a restore that failed included. */
  restore(): Promise<void>;
};

/** Which Tabs a close from the strip's context menu on one Tab takes: the
 *  others, those after it along the strip, or all of them. */
export type TabsToClose = "others" | "right" | "all";

/** The ids of the Tabs in `list`, in its order, that closing `which` from
 *  Tab `id`'s context menu closes; none when no Tab is `id`. */
export function tabsToClose(
  list: readonly { id: number }[],
  id: number,
  which: TabsToClose
): number[] {
  const index = list.findIndex((tab) => tab.id === id);
  if (index === -1) return [];
  const ids = list.map((tab) => tab.id);
  if (which === "all") return ids;
  if (which === "right") return ids.slice(index + 1);
  return ids.filter((other) => other !== id);
}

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
 *  standalone worktree Tab (#516), a new tab (#501) and the settings' told
 *  apart, the focused one marked, and one `asking` only behind another, since the one in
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
    newTab: tab.repo === null && !tab.settings,
    settings: tab.settings
  }));
}

/** The tooltips of the repositories' Tabs on the strip (`tabStripEntries`). */
export type TabTooltips = {
  /** A repository's Tab's tooltip: the worktree it shows. A standalone
   *  worktree Tab's (#516) names its repository too: a bare repository by its
   *  own folder, as git lists it first, once its worktrees are listed — not
   *  `repository`, which names the worktree it was opened from for want of a
   *  main worktree (#613). Only what is shown: `repository` stays, as the
   *  recent list names it. */
  tooltip(
    l10n: Pick<L10n, "t">,
    content: Pick<RepoTabContent<unknown, TabPageLike>, "worktree" | "repository" | "standalone">
  ): string;
};

/** The strip's tooltips, a standalone worktree Tab's repository listed once
 *  for each worktree such a Tab shows, off the caller's thread. */
export function createTabTooltips(deps: {
  /** Every worktree of the repository the working tree at `worktree`
   *  belongs to, the main one first, as git lists them; throws or rejects
   *  when git cannot. */
  list(worktree: string): Promise<readonly WorktreeEntry[]>;
  /** A standalone worktree Tab's repository was listed: the strip is told
   *  its tooltips again. */
  onLearned(): void;
}): TabTooltips {
  /** By worktree: its bare repository's folder, or null when its repository
   *  has a main worktree — or git could not list it, `repository` then named
   *  as before. */
  const bareOf = new Map<string, string | null>();
  const listing = new Set<string>();
  const learn = (worktree: string) => {
    listing.add(worktree);
    // A list that throws at once — simple-git's client made on a folder not
    // there — fails as one that rejects: the strip is drawn all the same.
    void Promise.resolve()
      .then(() => deps.list(worktree))
      .then(
        ([first]) => (first?.bare === true ? first.path : null),
        () => null
      )
      .then((bare) => {
        listing.delete(worktree);
        bareOf.set(worktree, bare);
        deps.onLearned();
      });
  };
  return {
    tooltip: (l10n, { worktree, repository, standalone }) => {
      if (!standalone) return worktree;
      const bare = bareOf.get(worktree);
      if (bare === undefined && !listing.has(worktree)) learn(worktree);
      return l10n.t("desktop.tab.worktreeTooltip", worktree, bare ?? repository);
    }
  };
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

/** How long a restore waits to be told whether a stored worktree can be
 *  shown, as long as `identify` may take: a git that never answers leaves
 *  it as stored (#607). As long, too, as a Tab waits to be told whether a
 *  worktree is one to switch to or open: untold, it is taken as one, as it
 *  was before it was asked (#610). */
const STORED_CHECK_MS = 5000;

/** What `asking` answers within `STORED_CHECK_MS`; `untold` when it does
 *  not, or fails: a share gone away must not hold the Tabs' turn back. */
async function toldInTime<T, U>(asking: Promise<T>, untold: U): Promise<T | U> {
  let late: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<U>((answer) => {
    late = setTimeout(() => answer(untold), STORED_CHECK_MS);
  });
  return Promise.race([asking, timeUp])
    .catch(() => untold)
    .finally(() => clearTimeout(late));
}

/** A stored worktree as `TabWindowDeps.storedWorktreeUnusable` is asked of it:
 *  no git list says it is bare or prunable — the Worktrees view's does, of
 *  the worktrees it lists (#607). */
const storedWorktree = (path: string): WorktreeEntry => ({
  path,
  branch: null,
  head: null,
  detached: false,
  bare: false,
  locked: false,
  lockedReason: null,
  prunable: false,
  prunableReason: null
});

/** What the log says of a stored worktree that cannot be shown, and why. */
const UNUSABLE_SAID: Record<Exclude<FolderUnusable, "bare" | "prunable">, string> = {
  missing: "is not there",
  notWorkingTree: "is no longer a working tree",
  otherRepository: "is another repository's working tree now"
};
type StoredUnusable = keyof typeof UNUSABLE_SAID;

/** Whether `a` and `b` are one folder, spelled alike or not — a link, a
 *  short name, another letter case — as `resolve` matches spellings. */
const sameFolder = (a: string, b: string) => a === b || resolveToKnownRepo(a, [b]) !== null;

export function createTabWindow<V, P extends TabPageLike, W extends TabPageLike = P>(
  deps: TabWindowDeps<V, P, W>
): TabWindow<V, P, W> {
  const { tabStates, repoSource, logger } = deps;
  type OpenTab = RepoTab<V, P>;
  type Blank = NewTab<V, W>;
  type AnyTab = Tab<TabContent<V, P, W>>;

  /** The repository's Tab last in front: what the next session brings to the
   *  front while a new tab is in front, as the Tab behind the Welcome page was
   *  before #501. */
  let repoFront: OpenTab | null = null;

  /** While set, a change is told to the window but not saved: the list as
   *  stored stays for the next session (a restore that failed, #590). */
  let keepStored = false;

  /** Save the list — its repositories' Tabs: a new tab is never kept (#501)
   *  — and the one in front, or with a new tab there the repository's Tab
   *  last in front; then tell the window. */
  const changed = () => {
    const focused = tabs.focused();
    if (focused !== null && isRepoTab(focused)) repoFront = focused;
    const listed = repoTabs();
    const front = repoFront !== null && listed.includes(repoFront) ? repoFront : null;
    if (!keepStored) {
      tabStates.save(
        listed.map((tab) => tab.content.state),
        front?.content.state ?? null
      );
    }
    deps.onChange();
  };

  /** A new tab's content, its Welcome page loaded for the Tab `id`. */
  const newTabContent = (id: number): NewTabContent<V, W> => {
    const view = deps.makeView();
    const content: NewTabContent<V, W> = { view, page: deps.welcomePage(view) };
    deps.load(view, id);
    return content;
  };

  /** A repository's Tab's content: its repository, and whether it is a
   *  standalone worktree Tab, read from `state` as `TabStates` keeps them —
   *  the one place each is kept (#590). */
  const repoContent = (
    view: V,
    state: ExtensionState,
    page: P,
    worktree: string,
    identified: boolean,
    repositoryKey: string | null
  ): RepoTabContent<V, P> => {
    const content: RepoTabContent<V, P> = {
      view,
      state,
      page,
      worktree,
      identified,
      repositoryKey,
      // Told it whenever the Tab is made (`TabStates.newTab`, `bringBack`):
      // the path it shows stands in for it only should it never have been.
      get repository() {
        return tabStates.repositoryOf(state) ?? content.worktree;
      },
      get standalone() {
        return tabStates.isStandalone(state);
      }
    };
    return content;
  };

  const tabs: Tabs<TabContent<V, P, W>> = createTabs<TabContent<V, P, W>>({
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
  const newTabOf = (id: number | undefined): Blank | null => {
    const tab = tabs.list().find((t) => t.id === id);
    return tab !== undefined && isNewTab(tab) ? tab : null;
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

  /** `tab` while it is an empty new tab: nothing under way in it (#501) and
   *  no repository asked to open into it (#502). The one rule for which new
   *  tab a menu's Clone or Init, or a repository opened from the menu or by a
   *  launch, may take (#590). */
  const emptyNewTabOf = (tab: AnyTab | null): Blank | null =>
    tab !== null && isNewTab(tab) && !tab.content.page.busy() && !openingInto.has(tab.id)
      ? tab
      : null;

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
    return {
      key: identity?.key ?? worktree,
      repository,
      identified: identity !== null,
      /** Git says it is a linked worktree: its repository has a main
       *  worktree, and that is another folder. */
      linked: identity !== null && identity.main !== null && !sameFolder(identity.main, worktree)
    };
  };

  /** The key of the repository `tab` is on: its own, git having said which
   *  repository it is when it opened; else what git says now of the folder
   *  it shows, or of its repository's; null when git cannot say. */
  const repositoryKeyOf = async (tab: OpenTab): Promise<string | null> => {
    if (tab.content.identified && !tab.content.standalone) return tab.repo;
    for (const folder of [tab.content.worktree, tab.content.repository]) {
      const identity = await deps.identify(folder); // eslint-disable-line no-await-in-loop -- the second only when the first says nothing
      if (identity !== null) return identity.key;
    }
    return null;
  };

  /** Why `worktree` is not one of the repository keyed `key`'s worktrees to
   *  show now (`TabWindowDeps.unusable`), said in the log; null when it is.
   *  A repository git cannot say which it is has none to tell it by: the
   *  folder is taken as another's. The disk or git not telling within
   *  `STORED_CHECK_MS` — a share gone away, or a slow git — or failing to,
   *  nothing tells it is not one: it is shown, as a stored one is (#607) —
   *  in turn with every open and switch, the check must not hold them back,
   *  nor refuse a worktree for what it could not tell. The one check before
   *  a Tab is switched to a worktree or opened standalone on it (#610). */
  const refusedFor = async (
    key: string | null,
    worktree: string
  ): Promise<WorktreeRefusal | null> => {
    const why =
      key === null
        ? ("otherRepository" as const)
        : await toldInTime(deps.unusable(worktree, key), "untold" as const);
    if (why === "untold") {
      logger.log(
        `tabs: git cannot tell now whether ${worktree} is a worktree to show, taken as one`
      );
      return null;
    }
    if (why === null) return null;
    logger.log(`tabs: ${worktree} is not a worktree to show now: ${why}`);
    return { unusable: why };
  };

  /** Whether `shown`, a Tab showing a folder, is of a repository other than
   *  the one keyed `key` and named `repository`: git says now that the folder
   *  is that one's working tree, and the Tab that showed it keeps its own
   *  (#610). A standalone Tab is keyed by its folder, not by its repository:
   *  its repository is told apart by name, or else by git. A Tab git could
   *  not say the repository of is not told apart. */
  const apartFrom = async (
    shown: OpenTab,
    { key, repository }: { key: string; repository: string }
  ): Promise<boolean> => {
    if (!shown.content.identified) return false;
    if (!shown.content.standalone) return shown.repo !== key;
    if (sameFolder(shown.content.repository, repository)) return false;
    return deps.identify(shown.content.repository).then(
      (its) => its !== null && its.key !== key,
      () => false
    );
  };

  /** The Tab other than `except` that shows `worktree` as a Tab of the
   *  repository keyed `key`, named `repository` — so that one working tree
   *  is in one Tab of a repository only; a Tab of another repository on that
   *  folder (`apartFrom`) does not hold it. */
  const holderOf = async (
    worktree: string,
    of: { key: string; repository: string },
    except: OpenTab | null = null
  ): Promise<OpenTab | undefined> => {
    for (const shown of repoTabs()) {
      if (shown === except || shown.content.worktree !== worktree) continue;
      if (!(await apartFrom(shown, of))) return shown; // eslint-disable-line no-await-in-loop -- the first that holds it, in the strip's order
    }
    return undefined;
  };

  /** Whether the user lets `tab` go — switched to `worktree`, or closed
   *  (`null`): one rule for both (#589), asked only while it is busy. */
  const mayLeave = async (tab: AnyTab, worktree: string | null): Promise<boolean> =>
    !tab.content.page.busy() || deps.confirmLeave(tab as WindowTab<V, P, W>, worktree);

  /** Dispose of `page`, gone from its Tab: what fails of it is said in the
   *  log, and the Tab goes on with what took its place. */
  const letGoOf = (page: TabPageLike, what: string) => {
    try {
      page.dispose();
    } catch (e: unknown) {
      logger.logError(`tabs: disposing of ${what} failed: ${String(e)}`);
    }
  };

  /** Show `worktree` in `tab`, in place of what it shows — unless it shows
   *  that graph already, or it is busy and the user would rather it went
   *  on (`confirmLeave`), or it closed while the user was asked. The page on
   *  `worktree` is made before anything of the Tab changes: one that cannot
   *  be made throws, the Tab left as it was (#590). */
  const show = async (
    tab: OpenTab,
    worktree: string
  ): Promise<"switched" | "shown" | "kept" | "gone"> => {
    const { content } = tab;
    if (content.page.graph && content.worktree === worktree) return "shown";
    if (!(await mayLeave(tab, worktree))) {
      logger.log(`tabs: the Tab on ${content.worktree} is busy, kept there, not ${worktree}`);
      return "kept";
    }
    // Closed while the user was asked.
    if (!repoTabs().includes(tab)) return "gone";
    repoSource.addRepo(worktree);
    const page = deps.graphPage(content.view, worktree, content.state, content.standalone);
    const leaving = content.page;
    const left = content.worktree;
    content.state.setLastActiveRepo(worktree);
    content.worktree = worktree;
    content.page = page;
    // A part of the page that failed to let go leaves the Tab on the next
    // worktree all the same: its watchers stop first (graphInstance.ts), and
    // a worktree being removed is let go of by this switch (#510).
    letGoOf(leaving, `the page on ${left}`);
    deps.load(content.view, tab.id);
    return "switched";
  };

  /** `tab` names `repository` as its repository from now on. */
  const setRepository = (tab: OpenTab, repository: string) =>
    tabStates.setRepository(tab.content.state, repository);

  /** New tab `blank` becomes the Tab of `worktree` where it stands (#501),
   *  its repository's or a `standalone` one: its Welcome page gives way to the graph, in the same view. All or
   *  nothing (#590): the graph's page is made first, and only then is the
   *  new tab keyed by its repository and given it — a page that cannot be
   *  made throws, the new tab left as it was. */
  const becomeRepoTab = (
    blank: Blank,
    worktree: string,
    {
      key,
      repository,
      repositoryKey,
      standalone = false
    }: { key: string; repository: string; repositoryKey: string | null; standalone?: boolean },
    movedOn: boolean
  ): OpenTab => {
    const { view, page: welcome } = blank.content;
    const state = tabStates.newTab(worktree, repository, { standalone });
    const content = repoContent(
      view,
      state,
      deps.graphPage(view, worktree, state, standalone),
      worktree,
      standalone || repositoryKey !== null,
      repositoryKey
    );
    if (!tabs.rekey(blank.id, key)) {
      letGoOf(content.page, `the page made for ${worktree}`);
      throw new Error(`tabs: ${key} has a Tab already, not opening ${worktree} in a new tab`);
    }
    const tab = blank as AnyTab as OpenTab;
    tab.content = content;
    letGoOf(welcome, "a new tab's page");
    deps.load(view, tab.id);
    logger.log(`tabs: opening ${worktree} in the new tab it was asked from`);
    // Not brought forward once the user has gone to another Tab since it was
    // asked for (#502), nor asked from behind the one in front (#588): that
    // one stays in front.
    if (movedOn || tabs.focused() === tab) changed();
    else tabs.focus(tab.id);
    return tab;
  };

  const ask = (into?: number, background = false): AskedOpen<V, P> => {
    if (into !== undefined) claim(into);
    /** The Tab in front when it was asked for, as earlier steps in turn left
     *  it: another there once it settles, the user has moved on (#502). A new
     *  tab behind it asking — a clone finished there — leaves it there (#588),
     *  as an open asked in the background does (#619). */
    const asked: Asked = {
      inFront: focusedId(),
      behind: background || (newTabOf(into) !== null && focusedId() !== into)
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
        if (!held) return ask(into, background).open(worktree);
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
      const identity = await identityOf(worktree);
      // The window went while git was asked (a launch forwarded as the app
      // quits): no Tab opens, and the list stays as the next session gets it.
      if (tabs.disposed()) throw new Error(`tabs: the window is gone, not opening ${worktree}`);
      repoSource.addRepo(identity.repository);
      repoSource.addRepo(worktree);
      return place(worktree, identity, into, asked);
    });

  /** Show `worktree`, of the repository `identity` names, in the Tab it
   *  goes to as the Tabs stand now (`openRepo`). */
  const place = async (
    worktree: string,
    { key, repository, identified }: { key: string; repository: string; identified: boolean },
    into: number | undefined,
    asked: Asked
  ): Promise<OpenTab> => {
    // A Tab on this very folder — its repository's, or one keyed by its
    // path: it could not show it when the app started, or git could not
    // say which repository it is when it opened — so that one working tree
    // is in one Tab only; or its repository's Tab; or, git saying nothing,
    // a Tab whose repository's main worktree this folder is.
    const shownIn = repoTabs().find((tab) => tab.content.worktree === worktree);
    /** The Tab that showed it while it was its repository's — the
     *  repository's Tab, or a standalone one beside it (`apartFrom`, #610). */
    const before =
      shownIn !== undefined && identified && (await apartFrom(shownIn, { key, repository }));
    const keyed = tabs.find(key);
    if (before) {
      logger.log(`tabs: ${worktree} is ${key}'s now, not the repository of the Tab that shows it`);
    }
    const existing =
      (before ? undefined : shownIn) ??
      (keyed !== null && isRepoTab(keyed) ? keyed : null) ??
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
      if (identified) {
        setRepository(existing, repository);
        existing.content.repositoryKey = key;
      }
      const shown = await show(existing, worktree);
      if (shown === "switched") logger.log(`tabs: showing ${worktree} in the Tab of ${key}`);
      // Closed while the user was asked about leaving it: it opens as though
      // it had no Tab, as the Tabs stand now (#590).
      if (shown === "gone") return place(worktree, { key, repository, identified }, into, asked);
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
          logger.log(`tabs: ${worktree} has a Tab already, closing the new tab it was asked from`);
          tabs.close(closing.id);
        }
      });
      return existing;
    }
    if (blank !== null) {
      return byStep(() =>
        becomeRepoTab(
          blank,
          worktree,
          { key, repository, repositoryKey: identified ? key : null },
          stayBehind()
        )
      );
    }
    const { tab } = byStep(() =>
      tabs.open(
        key,
        () => {
          const view = deps.makeView();
          const state = tabStates.newTab(worktree, repository);
          return repoContent(
            view,
            state,
            deps.graphPage(view, worktree, state, false),
            worktree,
            identified,
            identified ? key : null
          );
        },
        // Asked from a new tab behind, now busy or closed (#588).
        { background: asked.behind }
      )
    );
    deps.load(tab.content.view, tab.id);
    return tab as OpenTab;
  };

  const openRepo = (
    worktree: string,
    { into, background = false }: { into?: number; background?: boolean } = {}
  ) => ask(into, background).open(worktree);

  const emptyNewTab = (): Blank => {
    const tab =
      emptyNewTabOf(tabs.focused()) ??
      tabs.list().find((t): t is Blank => emptyNewTabOf(t) !== null) ??
      (tabs.openNew() as Blank);
    tabs.focus(tab.id);
    // In front already, the focus did not move and the keyboard would stay
    // where it was; and the window may be behind another of the app's.
    deps.reveal(tab);
    return tab;
  };

  const openSettings = (): SettingsTab<V, P> => {
    const tab = tabs.openSettings((id) => {
      const view = deps.makeView();
      const content: SettingsTabContent<V, P> = { view, page: deps.settingsPage(view) };
      deps.load(view, id);
      return content;
    }) as SettingsTab<V, P>;
    deps.reveal(tab);
    return tab;
  };

  const focusedEmptyNewTab = () => emptyNewTabOf(tabs.focused());

  const askInEmptyNewTab = () => {
    const from = tabs.focused();
    const had = new Set(tabs.list());
    const tab = emptyNewTab();
    const opened = !had.has(tab);
    const cancelled = () => {
      if (from === null || from === tab || !tabs.list().includes(from)) return;
      if (focusedEmptyNewTab() !== tab) return;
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
      const on = isRepoTab(tab) ? tab.content.worktree : "no repository";
      logger.log(`tabs: the Tab on ${on} is busy, kept open`);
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

  const closeMany = async (id: number, which: TabsToClose): Promise<void> => {
    const closing = tabsToClose(tabs.list(), id, which);
    if (closing.length === 0) return;
    const front = focusedId();
    if (which !== "all" && (which === "others" || (front !== null && closing.includes(front)))) {
      tabs.focus(id);
    }
    // One by one, each asked about as the strip's x asks: a busy Tab the user
    // keeps stays, and the rest go all the same.
    for (const next of closing) await close(next); // eslint-disable-line no-await-in-loop -- one question at a time
  };

  const switchWorktree = (id: number, worktree: string) =>
    inTurn(async (): Promise<TabSwitch> => {
      const tab = repoTabs().find((t) => t.id === id);
      if (tab === undefined) return "gone";
      // A standalone worktree Tab shows its own worktree and no other (#516).
      if (tab.content.standalone) return "standalone";
      if (tab.content.page.graph && tab.content.worktree === worktree) return "shown";
      // One of its repository's worktrees to show now, or it stays (#610).
      const key = await repositoryKeyOf(tab);
      const refused = await refusedFor(key, worktree);
      if (refused !== null) return refused;
      // Closed while git was asked.
      if (key === null || !repoTabs().includes(tab)) return "gone";
      // Another Tab of its repository on it already — one keyed by its path,
      // git having said nothing when it opened — stays the only one: brought
      // to the front, its graph shown there if it could not show it before.
      // One of another repository's on that folder now does not (#610).
      const holder = await holderOf(worktree, { key, repository: tab.content.repository }, tab);
      // Closed while git was asked.
      if (!repoTabs().includes(tab)) return "gone";
      if (holder !== undefined) {
        logger.log(`tabs: ${worktree} is shown in another Tab, focusing it`);
        if (!holder.content.page.graph) await show(holder, worktree);
        byStep(() => (tabs.focused() === holder ? changed() : tabs.focus(holder.id)));
        return "elsewhere";
      }
      const shown = await show(tab, worktree);
      if (shown !== "switched") return shown;
      logger.log(`tabs: switching the Tab of ${tab.content.repository} to ${worktree}`);
      changed();
      return "switched";
    });

  /** New tab `id` while it is one with nothing under way in it. */
  const idleNewTab = (id: number | undefined): Blank | null => {
    const tab = newTabOf(id);
    return tab !== null && !tab.content.page.busy() ? tab : null;
  };
  /** Whether the user has left new tab `id`, which something is opening into. */
  const movedFrom = (id: number | undefined) => id !== undefined && focusedId() !== id;

  /** The key of `repository`, a worktree is opened standalone of (#610):
   *  told by its repository's Tab; else by git, of the folder it is named
   *  by; else — that folder gone, as a bare repository's first worktree a
   *  standalone Tab names it by may be — by git, of the folder a standalone
   *  Tab of it shows. Null when nothing tells. */
  const standaloneKeyFor = async (repository: string): Promise<string | null> => {
    const ofIt = repoTabs().filter((tab) => sameFolder(tab.content.repository, repository));
    const repositoryTab = ofIt.find((tab) => !tab.content.standalone);
    if (repositoryTab !== undefined) return repositoryKeyOf(repositoryTab);
    const named = await deps.identify(repository);
    if (named !== null) return named.key;
    for (const tab of ofIt) {
      const identity = await deps.identify(tab.content.worktree); // eslint-disable-line no-await-in-loop -- the next only when this one says nothing
      if (identity !== null) return identity.key;
    }
    return null;
  };

  const openStandalone = (
    worktree: string,
    repository: string,
    { background = false, into }: { background?: boolean; into?: number } = {}
  ) => {
    if (into !== undefined) claim(into);
    const opening = inTurn(async (): Promise<OpenTab | WorktreeRefusal> => {
      const key = await standaloneKeyFor(repository);
      const refused = await refusedFor(key, worktree);
      if (refused !== null) return refused;
      // The window went while git was asked: nothing opens, nothing is known.
      if (tabs.disposed()) throw new Error(`tabs: the window is gone, not opening ${worktree}`);
      // A Tab of the repository on it already; one of another repository's
      // on that folder now does not hold it (#610).
      const shownIn = key === null ? undefined : await holderOf(worktree, { key, repository });
      if (tabs.disposed()) throw new Error(`tabs: the window is gone, not opening ${worktree}`);
      if (shownIn !== undefined) {
        logger.log(`tabs: ${worktree} is shown in a Tab already, focusing it`);
        if (!shownIn.content.page.graph) await show(shownIn, worktree);
        const blank = idleNewTab(into);
        const stay = background || movedFrom(into);
        byStep(() => {
          if (tabs.focused() === shownIn || stay) changed();
          else tabs.focus(shownIn.id);
          // The new tab it was asked from goes, as `place` closes it.
          if (blank !== null) tabs.close(blank.id);
        });
        return shownIn;
      }
      repoSource.addRepo(worktree);
      const blank = idleNewTab(into);
      if (blank !== null) {
        const as = {
          key: standaloneKey(worktree),
          repository,
          repositoryKey: key,
          standalone: true
        };
        return byStep(() => becomeRepoTab(blank, worktree, as, background || movedFrom(into)));
      }
      logger.log(
        `tabs: opening ${worktree} of ${repository} in a Tab of its own${background ? ", behind the others" : ""}`
      );
      const { tab } = byStep(() =>
        tabs.open(
          standaloneKey(worktree),
          () => {
            const view = deps.makeView();
            const state = tabStates.newTab(worktree, repository, { standalone: true });
            return repoContent(
              view,
              state,
              deps.graphPage(view, worktree, state, true),
              worktree,
              true,
              key
            );
          },
          { background }
        )
      );
      deps.load(tab.content.view, tab.id);
      return tab as OpenTab;
    });
    return into === undefined ? opening : opening.finally(() => unclaim(into));
  };

  const openListed = (
    worktree: string,
    repository: string,
    { into }: { into?: number } = {}
  ): Promise<OpenTab | WorktreeRefusal> =>
    sameFolder(worktree, repository)
      ? openRepo(worktree, { into })
      : openStandalone(worktree, repository, { into });

  const settled = () => inTurn(async () => {});

  const holds = (repository: string) =>
    inTurn(async () => repoTabs().some((tab) => tab.content.repository === repository));

  /** Why the stored worktree `worktree`, one of `repository`'s, cannot be
   *  shown now; null when it can, "unknown" when git cannot tell — it
   *  failed, refused it, or did not answer in `STORED_CHECK_MS` (#607). */
  const storedUnusable = async (
    worktree: string,
    repository: string
  ): Promise<StoredUnusable | "unknown" | null> => {
    const why = await toldInTime(
      deps.storedWorktreeUnusable(storedWorktree(worktree), repository),
      "unknown" as const
    );
    if (why === "unknown") {
      logger.log(`tabs: git cannot tell now whether ${worktree} is a working tree, taken as one`);
    }
    // Never said of an entry no git listed (`storedWorktree`).
    return why === "bare" || why === "prunable" ? null : why;
  };

  /** What a stored Tab shows now: its worktree, or — a repository's Tab —
   *  its repository's main worktree when the worktree cannot be shown (its
   *  folder is not there, or is no working tree now: pruned, #607) and the
   *  main one can. A standalone worktree Tab shows its own — while it is a
   *  working tree of its repository (#607) — or none. With none, why. */
  const restoredWorktree = async (
    state: ExtensionState
  ): Promise<{ worktree: string; why: null } | { worktree: null; why: StoredUnusable }> => {
    const stored = state.getLastActiveRepo();
    const repository = tabStates.repositoryOf(state);
    const standalone = tabStates.isStandalone(state);
    let why: StoredUnusable = "missing";
    if (stored !== null) {
      const found = await storedUnusable(stored, repository ?? stored);
      // What git cannot tell now leaves it as stored. A repository's Tab on
      // another repository's working tree now goes to that one's Tab, as git
      // tells (`identityOf`) — and its own repository not there now would
      // say the same of it.
      if (found === null || found === "unknown" || (!standalone && found === "otherRepository")) {
        return { worktree: stored, why: null };
      }
      why = found;
    }
    const cannot = { worktree: null, why } as const;
    const persisted = state.getPersistedRepoPath();
    if (standalone || repository === null || repository === persisted) return cannot;
    // The main worktree, unless it is certainly no working tree now.
    const main = await storedUnusable(repository, repository);
    if (main === "missing" || main === "notWorkingTree") return cannot;
    logger.log(
      `tabs: ${persisted ?? "a Tab's worktree"} ${UNUSABLE_SAID[cannot.why]}, back to ${repository}`
    );
    state.setLastActiveRepo(repository);
    const back = state.getLastActiveRepo();
    return back === null ? cannot : { worktree: back, why: null };
  };

  /** A Tab for a stored one: its graph on `worktree`, or — with none — a
   *  notice that `persisted` cannot be shown, `why` said in the log. Whether
   *  it is a standalone worktree Tab is its state's, as `TabStates` brought
   *  it back. */
  const bringBack = (
    state: ExtensionState,
    persisted: string,
    worktree: string | null,
    why: StoredUnusable | null,
    { key, repository, identified }: { key: string; repository: string; identified: boolean }
  ): OpenTab => {
    if (worktree === null) {
      // Kept, saying why, until it is closed: its disk may only be
      // unmounted (GLOSSARY.md's Current repository).
      logger.log(
        `tabs: cannot restore ${persisted}, its folder ${UNUSABLE_SAID[why ?? "missing"]}`
      );
    } else {
      logger.log(`tabs: restoring ${worktree}`);
      repoSource.addRepo(repository);
      repoSource.addRepo(worktree);
    }
    tabStates.setRepository(state, repository);
    const { tab } = tabs.open(key, () => {
      const view = deps.makeView();
      const page =
        worktree === null
          ? deps.noticePage(persisted, view)
          : deps.graphPage(view, worktree, state, tabStates.isStandalone(state));
      // A standalone worktree Tab's key is its own (#516), not its repository's.
      const repositoryKey = identified && !tabStates.isStandalone(state) ? key : null;
      return repoContent(view, state, page, worktree ?? persisted, identified, repositoryKey);
    });
    deps.load(tab.content.view, tab.id);
    return tab as OpenTab;
  };

  /** A stored Tab as `restore` plans to bring it back. */
  type Restoring = {
    /** Its state as stored: what tells whether it was in front. */
    readonly stored: ExtensionState;
    /** The state it comes back with: the stored one, or a standalone worktree
     *  Tab's made for it (`arrange`). */
    state: ExtensionState;
    readonly persisted: string;
    /** What it shows now (`restoredWorktree`); null for a notice. */
    readonly worktree: string | null;
    /** Why it shows a notice (`restoredWorktree`); null when it does not. */
    readonly why: StoredUnusable | null;
    identity: { key: string; repository: string; identified: boolean };
    /** Its repository's Tab, git having said which repository it is now. */
    readonly told: boolean;
    /** Stored as its own repository — keyed by its path, git having said
     *  nothing when it opened, or listed as before #506 — while git says
     *  now it is a linked worktree of another's. */
    readonly ownRepositoryLinked: boolean;
  };

  /** Which of the stored Tabs come back, in their order, and where each of
   *  the others goes instead (#606): no two Tabs on one repository, and none
   *  on a working tree another shows, with no linked worktree's Tab lost.
   *  - One git could not say of this time, stored with a repository another
   *    is told the Tab of, is keyed as that one is: the same repository's.
   *  - Of a repository's entries, the first stored as its own repository, not
   *    a linked worktree's (else the first of them), is its repository's Tab;
   *    a linked worktree's stored as its own repository comes back as a
   *    standalone worktree Tab (#516) beside it, any other goes to it: two
   *    worktrees of a repository merge, the first kept (ADR-0034).
   *  - Two on one working tree, its folder spelled alike or not: the
   *    repository's Tab stays, else the first; a standalone one goes. */
  const arrange = (plans: Restoring[]) => {
    const standalone = (plan: Restoring) => tabStates.isStandalone(plan.state);
    for (const plan of plans) {
      if (plan.told || plan.worktree === null || standalone(plan)) continue;
      const told = plans.find(
        (other) =>
          other.told &&
          !standalone(other) &&
          sameFolder(other.identity.repository, plan.identity.repository)
      );
      if (told !== undefined) plan.identity = { ...plan.identity, key: told.identity.key };
    }
    const byKey = new Map<string, Restoring[]>();
    for (const plan of plans) {
      if (standalone(plan)) continue;
      byKey.set(plan.identity.key, [...(byKey.get(plan.identity.key) ?? []), plan]);
    }
    for (const entries of byKey.values()) {
      const head = entries.find((plan) => !plan.ownRepositoryLinked) ?? entries[0];
      for (const plan of entries) {
        if (plan === head || !plan.ownRepositoryLinked || plan.worktree === null) continue;
        const { repository } = plan.identity;
        logger.log(`tabs: restoring ${plan.worktree} of ${repository} in a Tab of its own`);
        plan.state = tabStates.newTab(plan.worktree, repository, { standalone: true });
        plan.identity = { key: standaloneKey(plan.worktree), repository, identified: true };
      }
    }
    const kept: Restoring[] = [];
    const goesTo = new Map<Restoring, Restoring>();
    for (const plan of plans) {
      const sameKey = kept.find((one) => one.identity.key === plan.identity.key);
      const { worktree } = plan;
      const sameTree =
        sameKey ??
        (worktree === null
          ? undefined
          : kept.find((one) => one.worktree !== null && sameFolder(one.worktree, worktree)));
      if (sameTree === undefined) {
        kept.push(plan);
      } else if (sameKey === undefined && standalone(sameTree) && !standalone(plan)) {
        logger.log(`tabs: ${worktree} is its repository's Tab's, not restoring a Tab of its own`);
        kept.splice(kept.indexOf(sameTree), 1);
        kept.push(plan);
        goesTo.set(sameTree, plan);
      } else {
        if (sameKey === undefined) {
          logger.log(`tabs: ${worktree} is shown in another Tab, not restoring it twice`);
        }
        goesTo.set(plan, sameTree);
      }
    }
    /** Where `plan` comes back: its own Tab, or the one it goes to. */
    const cameTo = (plan: Restoring): Restoring => {
      const to = goesTo.get(plan);
      return to === undefined ? plan : cameTo(to);
    };
    return { kept, cameTo };
  };

  const restore = () =>
    inTurn(async () => {
      try {
        const { tabs: states, active } = tabStates.restore();
        // Every Tab asked about at once: git for each, not one after another.
        const planned = await Promise.all(
          states.map(async (state): Promise<Restoring | null> => {
            const persisted = state.getPersistedRepoPath() ?? tabStates.repositoryOf(state);
            // A write refused (`setLastActiveRepo`) left nothing to show.
            if (persisted === null) return null;
            const { worktree, why } = await restoredWorktree(state);
            const stored = tabStates.repositoryOf(state);
            const repository = stored ?? persisted;
            let identity: Restoring["identity"];
            let told = false;
            let ownRepositoryLinked = false;
            if (tabStates.isStandalone(state)) {
              // Keyed by its worktree, and its repository as stored: nothing
              // to ask git (#516).
              identity = { key: standaloneKey(persisted), repository, identified: true };
            } else if (worktree === null) {
              identity = { key: persisted, repository, identified: false };
            } else {
              const { linked, ...asked } = await identityOf(worktree, stored);
              identity = asked;
              told = asked.identified;
              ownRepositoryLinked = linked && (stored === null || sameFolder(stored, persisted));
            }
            return {
              stored: state,
              state,
              persisted,
              worktree,
              why,
              identity,
              told,
              ownRepositoryLinked
            };
          })
        );
        // The window went while git was asked: the list stays as it was.
        if (tabs.disposed()) return;
        const plans = planned.filter((plan) => plan !== null);
        const { kept, cameTo } = arrange(plans);
        byStep(() => {
          const shownBy = new Map<Restoring, OpenTab>();
          for (const plan of kept) {
            const { state, persisted, worktree, why, identity } = plan;
            // A Tab on its repository open already is the same Tab.
            const keyed = tabs.find(identity.key);
            shownBy.set(
              plan,
              keyed !== null && isRepoTab(keyed)
                ? keyed
                : bringBack(state, persisted, worktree, why, identity)
            );
          }
          const inFront = plans.find((plan) => plan.stored === active);
          const front = inFront === undefined ? undefined : shownBy.get(cameTo(inFront));
          if (front !== undefined) tabs.focus(front.id);
        });
      } catch (e: unknown) {
        // Failed on the way: the window is never empty (`Tabs.ensureOne`), but
        // the list as stored is not overwritten by the empty one it has —
        // the next session brings it back. What failed is what is thrown.
        keepStored = true;
        try {
          byStep(() => tabs.ensureOne());
        } catch (fill: unknown) {
          logger.logError(`tabs: opening a new tab after a failed restore failed: ${String(fill)}`);
        } finally {
          keepStored = false;
        }
        throw e;
      }
      // Nothing to bring back: the Welcome page, in a new tab of its own.
      byStep(() => tabs.ensureOne());
    });

  return {
    tabs,
    resolve,
    openRepo,
    ask: (into?: number, options?: { background?: boolean }) =>
      ask(into, options?.background ?? false),
    emptyNewTab,
    openSettings,
    focusedEmptyNewTab,
    askInEmptyNewTab,
    close,
    closeMany,
    switchWorktree,
    openStandalone,
    openListed,
    settled,
    holds,
    restore
  };
}
