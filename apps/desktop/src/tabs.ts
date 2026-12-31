/* The desktop host's Tabs (GLOSSARY.md), as a list apart from Electron: which
 * Tabs are open, in what order, which one is focused, the rule that a
 * repository is open in at most one of them (#393, #506), and that the window
 * is never without one: a new tab — a Tab on no repository yet, showing the
 * Welcome page — takes the place of the last one closed (#501). The settings
 * are in a Tab too, one at most, on no repository either. What a Tab
 * shows — its view, its webview instance, which of its repository's
 * worktrees — is the main process's, handed in as `C`. */

export type Tab<C> = {
  /** Unique for the life of the process; never reused. */
  readonly id: number;
  /** What tells its repository from any other (tabWindow.ts: its common dir,
   *  or a path where git could not say); `null` for a new tab, which is on no
   *  repository yet, and for the settings' Tab, which never is on one.
   *  Changed only by `rekey`. */
  repo: string | null;
  /** The settings' Tab: on no repository, and no new tab. */
  readonly settings: boolean;
  content: C;
};

export type Tabs<C> = {
  /** In the order the tab strip shows them. */
  list(): readonly Tab<C>[];
  /** The Tab in front — a new tab, or a repository's. Null only while there
   *  is no Tab at all: before the first opens, and once `disposeAll` ran. */
  focused(): Tab<C> | null;
  /** The Tab open on `repo`, spelled exactly so, if any: never a new tab. */
  find(repo: string): Tab<C> | null;
  /** Tab `id` is on `repo` from now on — a new tab becoming that repository's
   *  where it stands — unless another Tab already is, which would break the
   *  rule; false then, for an id no Tab has, and for the settings' Tab. */
  rekey(id: number, repo: string): boolean;
  /** Focus the Tab open on `repo`, or else open one after the others, with
   *  what `make` makes, and focus that. `opened` says which. In the
   *  `background`, no Tab is focused: the one in front stays there. Throws
   *  once `disposeAll` has run: the window is gone. */
  open(
    repo: string,
    make: () => C,
    options?: { background?: boolean }
  ): { tab: Tab<C>; opened: boolean };
  /** Open a new tab after the others, with what `newTab` makes, and focus
   *  it. Throws once `disposeAll` has run. */
  openNew(): Tab<C>;
  /** Focus the settings' Tab, or else open one after the others, with what
   *  `make` makes for the Tab `id` it will be, and focus that. Throws once
   *  `disposeAll` has run. */
  openSettings(make: (id: number) => C): Tab<C>;
  /** Bring Tab `id` to the front; an id no Tab has changes nothing. */
  focus(id: number): void;
  /** Bring the Tab `step` along the strip from the focused one to the front
   *  — the next (1) or the previous (-1), a new tab as any other — round
   *  from one end to the other (#626). With one Tab or none, nothing. */
  focusBeside(step: 1 | -1): void;
  /** Move Tab `id` to `index` along the strip — the user dragged it there —
   *  the others keeping their order; an index past either end is that end.
   *  The focus stays where it was. An id no Tab has, or a Tab already
   *  there, changes nothing. */
  move(id: number, index: number): void;
  /** Close Tab `id` and dispose of what it showed. Closing the focused Tab,
   *  of whatever kind, focuses the one that was in front before it, wherever
   *  on the strip; Tabs never in front come after all that were, the first
   *  opened of them first. Closing the last one opens a new tab in its place,
   *  focused (`ensureOne`). */
  close(id: number): void;
  /** The window is never without a Tab (#501): with none, a new tab opens,
   *  focused, and is returned. Null when there is a Tab already, or once
   *  `disposeAll` has run. The one place the rule is kept: `close` keeps it
   *  through this, and so does whatever else empties or fills the list. */
  ensureOne(): Tab<C> | null;
  /** Close every Tab without a word to `onChange`: the window is going, and
   *  the list as it stood is what the next session opens. No Tab opens after
   *  it (`open`). */
  disposeAll(): void;
  /** Whether `disposeAll` has run. */
  disposed(): boolean;
};

type TabsDeps<C> = {
  /** What a new tab shows, for the Tab `id` it will be. */
  newTab(id: number): C;
  /** Done with what a Tab showed. */
  dispose(content: C): void;
  /** Told after every change to the list, its order or its focus. */
  onChange(): void;
  /** Told when disposing of a Tab threw: the others are disposed of all the
   *  same, so one Tab's failure leaves no other's prompts, watcher or timers
   *  behind. */
  onDisposeError?(error: unknown): void;
};

export function createTabs<C>({
  newTab,
  dispose: disposeContent,
  onChange,
  onDisposeError = () => {}
}: TabsDeps<C>): Tabs<C> {
  const dispose = (content: C) => {
    try {
      disposeContent(content);
    } catch (e) {
      onDisposeError(e);
    }
  };
  let tabs: Tab<C>[] = [];
  /** The Tabs' ids, the last in front last: the focused one is the last, and
   *  the one before it is who comes forward once it closes. Those never in
   *  front stand first, the first opened of them nearest the others. */
  let used: number[] = [];
  let nextId = 0;
  let gone = false;

  const find = (repo: string) => tabs.find((tab) => tab.repo === repo) ?? null;
  const focusedId = () => used.at(-1) ?? null;
  const without = (id: number) => used.filter((one) => one !== id);
  const byId = (id: number | null) => tabs.find((tab) => tab.id === id) ?? null;
  const focus = (id: number) => {
    if (focusedId() === id || !tabs.some((tab) => tab.id === id)) return;
    used = [...without(id), id];
    onChange();
  };
  /** A new tab after the others, focused, with no word to `onChange` yet. */
  const addNew = (): Tab<C> => {
    const id = ++nextId;
    const tab: Tab<C> = { id, repo: null, settings: false, content: newTab(id) };
    tabs = [...tabs, tab];
    used = [...used, id];
    return tab;
  };
  /** Never a window with nothing in it: a new tab when there is no Tab and
   *  the window is there, with no word to `onChange` yet. */
  const fill = (): Tab<C> | null => (tabs.length === 0 && !gone ? addNew() : null);

  return {
    list: () => tabs,
    focused: () => byId(focusedId()),
    find,
    rekey(id, repo) {
      const tab = byId(id);
      const holder = find(repo);
      if (tab === null || tab.settings || (holder !== null && holder !== tab)) return false;
      tab.repo = repo;
      return true;
    },
    open(repo, make, { background = false } = {}) {
      if (gone) throw new Error(`tabs: the window is gone, no Tab opens on ${repo}`);
      const existing = find(repo);
      if (existing !== null) {
        if (!background) focus(existing.id);
        return { tab: existing, opened: false };
      }
      const tab: Tab<C> = { id: ++nextId, repo, settings: false, content: make() };
      tabs = [...tabs, tab];
      // Behind the one in front — in front only when there is none.
      used = background ? [tab.id, ...used] : [...used, tab.id];
      onChange();
      return { tab, opened: true };
    },
    openNew() {
      if (gone) throw new Error("tabs: the window is gone, no new tab opens");
      const tab = addNew();
      onChange();
      return tab;
    },
    openSettings(make) {
      if (gone) throw new Error("tabs: the window is gone, the settings do not open");
      const existing = tabs.find((tab) => tab.settings);
      if (existing !== undefined) {
        focus(existing.id);
        return existing;
      }
      const id = ++nextId;
      const tab: Tab<C> = { id, repo: null, settings: true, content: make(id) };
      tabs = [...tabs, tab];
      used = [...used, id];
      onChange();
      return tab;
    },
    focus,
    focusBeside(step) {
      const index = tabs.findIndex((tab) => tab.id === focusedId());
      if (index === -1) return;
      focus(tabs[(index + step + tabs.length) % tabs.length].id);
    },
    move(id, index) {
      const from = tabs.findIndex((tab) => tab.id === id);
      if (from === -1 || !Number.isFinite(index)) return;
      const to = Math.max(0, Math.min(tabs.length - 1, Math.trunc(index)));
      if (to === from) return;
      const rest = tabs.filter((tab) => tab.id !== id);
      tabs = [...rest.slice(0, to), tabs[from], ...rest.slice(to)];
      onChange();
    },
    close(id) {
      const index = tabs.findIndex((tab) => tab.id === id);
      if (index === -1) return;
      const [closed] = tabs.splice(index, 1);
      tabs = [...tabs];
      used = without(id);
      dispose(closed.content);
      // A new tab where the last one was.
      fill();
      onChange();
    },
    ensureOne() {
      const tab = fill();
      if (tab !== null) onChange();
      return tab;
    },
    disposeAll() {
      gone = true;
      const closing = tabs;
      tabs = [];
      used = [];
      closing.forEach((tab) => dispose(tab.content));
    },
    disposed: () => gone
  };
}
