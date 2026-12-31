import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import {
  identifyRepository,
  loadWorktrees,
  storedWorktreeUnusable,
  worktreeUnusableIn
} from "@ging/core/extension/repoWorktrees";
import { ExtensionState } from "@ging/core/extensionState";
import { TabStates } from "@ging/core/tabStates";
import { createDesktopRepoSource } from "@ging/desktop/ports/repoSource";
import { openDesktopStorage } from "@ging/desktop/ports/storage";
import { createRecentRepos, forgetUnlessHeld, recentIdentity } from "@ging/desktop/recentRepos";
import {
  createTabTooltips,
  createTabWindow,
  isRefusal,
  isRepoTab,
  layoutTabViews,
  leaveQuestion,
  type TabRepoIdentity,
  type TabWindowDeps,
  tabStripEntries,
  tabsToClose,
  type WorktreeRefusal
} from "@ging/desktop/tabWindow";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// The desktop window's Tabs as the main process runs them (#393, #506), with
// the views and pages faked and the rest real: the Tabs' persisted list, the
// known repositories, and the folders on disk. A plain folder stands for a
// repository of its own (`folderIdentity`); the worktree cases ask real git.

type FakeView = { loads: number[]; disposed: boolean };
type FakePage = {
  graph: boolean;
  shows: string;
  /** A standalone worktree Tab's graph (#516): no Worktrees view, no switch. */
  standalone: boolean;
  disposed: boolean;
  /** A git out on the network, or a prompt waiting, as a test sets it. */
  working: boolean;
  busy(): boolean;
  dispose(): void;
};

function fakePage(graph: boolean, shows: string, standalone = false): FakePage {
  const page: FakePage = {
    graph,
    shows,
    standalone,
    disposed: false,
    working: false,
    busy: () => page.working,
    dispose: () => {
      page.disposed = true;
    }
  };
  return page;
}

/** What a new tab's page shows (#501). */
const WELCOME = "the Welcome page";
/** What the settings' Tab's page shows. */
const SETTINGS = "the settings";

/** A plain folder as a repository of its own: the identity git would give a
 *  repository with no linked worktree, keyed by the folder's real path. */
const folderIdentity = async (folder: string): Promise<TabRepoIdentity | null> => ({
  key: fs.realpathSync.native(folder),
  main: folder
});

/** Real git's answer, for repositories with worktrees. */
const gitIdentity = async (folder: string): Promise<TabRepoIdentity | null> => {
  const identity = await identifyRepository(folder, "git");
  return identity === null ? null : { key: identity.key, main: identity.main };
};

type StoredUnusable = TabWindowDeps<FakeView, FakePage>["storedWorktreeUnusable"];

/** Whether a stored worktree is one to show: real git's answer for a
 *  folder git made (a `.git` in it), and a plain folder — a repository of its
 *  own (`folderIdentity`) — one while it is there. */
const diskUnusable: StoredUnusable = (entry, repository) =>
  fs.existsSync(path.join(entry.path, ".git"))
    ? storedWorktreeUnusable(entry, repository, "git")
    : fs.promises.stat(entry.path).then(
        (stat) => (stat.isDirectory() ? null : "missing"),
        () => "missing"
      );

/** Whether a worktree is one of a Tab's repository's to show now (#610):
 *  real git's answer for a repository keyed by its Git folder, and — keyed by
 *  a plain folder, a repository of its own (`folderIdentity`) — one while it
 *  is there. */
const diskWorktreeUnusable: TabWindowDeps<FakeView, FakePage>["unusable"] = (
  worktree,
  repository
) =>
  fs.existsSync(path.join(repository, "HEAD"))
    ? worktreeUnusableIn(worktree, repository, "git")
    : fs.promises.stat(worktree).then(
        (stat) => (stat.isDirectory() ? null : "missing"),
        () => "missing"
      );

/** The Tab a standalone open settled on: never refused where it is used. */
async function standaloneTab<T>(opening: Promise<T | WorktreeRefusal>): Promise<T> {
  const tab = await opening;
  if (isRefusal(tab)) throw new Error(`refused: ${tab.unusable}`);
  return tab;
}

/** A user data folder, and the Tabs of one session of the app over it. */
function setUp(
  identify: (folder: string) => Promise<TabRepoIdentity | null> = folderIdentity,
  unusable: StoredUnusable = diskUnusable,
  worktreeUnusable: TabWindowDeps<FakeView, FakePage>["unusable"] = diskWorktreeUnusable
) {
  const userData = makeTempDir("ging-tab-window-");
  const folders: string[] = [userData];
  /** Git cannot say which repository any folder is, while set. */
  let gitSilent = false;
  /** What asking to leave a busy Tab answers, and what was asked: the
   *  worktree it would switch to, or `null` to close it (#589). */
  let leave = false;
  const leaveAsked: (string | null)[] = [];
  /** Answers held until the test gives them (`holdLeave`), in order. */
  let holding = false;
  const heldAnswers: ((answer: boolean) => void)[] = [];
  onTestFinished(() => folders.forEach(rmrf));
  /** A folder that is there, as a repository's top would be. */
  const folder = () => {
    const dir = makeTempDir("ging-tab-window-repo-").replace(/\\/g, "/");
    folders.push(dir);
    return dir;
  };

  const session = () => {
    const storage = openDesktopStorage(userData);
    const appState = new ExtensionState(storage);
    const repoSource = createDesktopRepoSource(appState, { gitPath: () => "git" });
    const logged: string[] = [];
    const views: FakeView[] = [];
    /** The Tabs the window was brought forward for, the keyboard in each. */
    const revealed: number[] = [];
    /** No graph's page can be made, while set. */
    let pagesFail = false;
    const tabStates = new TabStates(storage);
    const window = createTabWindow<FakeView, FakePage>({
      tabStates,
      repoSource,
      logger: {
        log: (line) => logged.push(line),
        logError: (line) => logged.push(`ERROR ${line}`)
      },
      identify: (target) => (gitSilent ? Promise.resolve(null) : identify(target)),
      storedWorktreeUnusable: unusable,
      unusable: worktreeUnusable,
      confirmLeave: (_tab, target) => {
        leaveAsked.push(target);
        if (holding) return new Promise<boolean>((answer) => heldAnswers.push(answer));
        return Promise.resolve(leave);
      },
      makeView: () => {
        const view = { loads: [], disposed: false };
        views.push(view);
        return view;
      },
      graphPage: (_view, repo, _state, standalone) => {
        if (pagesFail) throw new Error(`cannot make the page on ${repo}`);
        return fakePage(true, repo, standalone);
      },
      noticePage: (persisted) => fakePage(false, persisted),
      welcomePage: () => fakePage(false, WELCOME),
      settingsPage: () => fakePage(false, SETTINGS),
      load: (view, id) => view.loads.push(id),
      disposeView: (view) => {
        view.disposed = true;
      },
      reveal: (tab) => revealed.push(tab.id),
      onChange: () => {}
    });
    const shown = () =>
      window.tabs.list().map((tab) => {
        const repoTab = isRepoTab(tab) ? tab : null;
        const one: { repo: string | null; page: string; focused: boolean; standalone?: true } = {
          repo: repoTab?.content.worktree ?? null,
          page: tab.settings
            ? "settings"
            : repoTab === null
              ? "new tab"
              : repoTab.content.page.graph
                ? "graph"
                : "notice",
          focused: tab === window.tabs.focused()
        };
        if (repoTab?.content.standalone) one.standalone = true;
        return one;
      });
    /** The repositories' Tabs, in the strip's order. */
    const repoTabs = () => window.tabs.list().filter(isRepoTab);
    /** The Tab showing `worktree`. Not `tabs.find`: a Tab is keyed by its
     *  repository — its common dir as the OS spells it, backslashes on
     *  Windows — not by the folder as opened (#506). */
    const tabOn = (worktree: string) =>
      window.tabs.list().find((tab) => isRepoTab(tab) && tab.content.worktree === worktree) ?? null;
    return {
      window,
      repoSource,
      logged,
      views,
      shown,
      storage,
      tabStates,
      tabOn,
      repoTabs,
      revealed,
      /** No graph's page can be made from now on, or again. */
      failPages: (fail: boolean) => {
        pagesFail = fail;
      }
    };
  };
  /** A repository with a linked worktree beside it, as git spells both. */
  const repoWithWorktree = () => {
    const main = toRepoPath(makeRepo());
    const linked = `${main}-linked`;
    git(["worktree", "add", linked, "-b", "linked"], main);
    folders.push(linked, main);
    return { main, linked };
  };
  return {
    userData,
    folder,
    session,
    repoWithWorktree,
    /** Git says nothing of any folder from now on, or again. */
    silenceGit: (silent: boolean) => {
      gitSilent = silent;
    },
    /** What asking to leave a busy Tab answers from now on. */
    answerLeave: (answer: boolean) => {
      leave = answer;
    },
    /** From now on the user is asked and has not answered, until the test
     *  answers with `heldAnswers`. */
    holdLeave: () => {
      holding = true;
    },
    heldAnswers,
    leaveAsked
  };
}

describe("the desktop window's Tabs", () => {
  it("come back in their order, the one that was in front in front", async () => {
    const { folder, session } = setUp();
    const [a, b, c] = [folder(), folder(), folder()];
    const first = session();
    for (const repo of [a, b, c]) await first.window.openRepo(repo); // eslint-disable-line no-await-in-loop -- in order: the order is what is kept
    first.window.tabs.focus(first.tabOn(b)!.id);
    // The state file as the Tabs left it, before the next session reads it.
    await first.storage.flush();

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true },
      { repo: c, page: "graph", focused: false }
    ]);
    // Each loaded once, its own Tab's page.
    expect(second.views.map((view) => view.loads)).toEqual(
      second.window.tabs.list().map((tab) => [tab.id])
    );
    expect(second.logged).toEqual([a, b, c].map((repo) => `tabs: restoring ${repo}`));
  });

  it("bring back a Tab whose folder has gone saying so, and show its graph once it is back", async () => {
    const { folder, session } = setUp();
    const [kept, gone] = [folder(), folder()];
    const first = session();
    await first.window.openRepo(kept);
    await first.window.openRepo(gone);
    // The state file as the Tabs left it, before the next session reads it.
    await first.storage.flush();
    const parked = `${gone}-parked`;
    fs.renameSync(gone, parked);

    const second = session();
    await second.window.restore();
    expect(second.shown()).toEqual([
      { repo: kept, page: "graph", focused: false },
      { repo: gone, page: "notice", focused: true }
    ]);
    expect(second.logged).toContain(`tabs: cannot restore ${gone}, its folder is not there`);

    // The disk mounted again: opening it shows its graph in the same Tab.
    fs.renameSync(parked, gone);
    const tab = second.window.tabs.list()[1];
    const notice = tab.content.page;
    second.window.tabs.focus(second.window.tabs.list()[0].id);
    expect(await second.window.openRepo(gone)).toBe(tab);
    expect(notice.disposed).toBe(true);
    expect(tab.content.page).toMatchObject({ graph: true, shows: gone });
    expect(tab.content.view.loads).toEqual([tab.id, tab.id]);
    expect(second.window.tabs.focused()).toBe(tab);
    expect(second.window.tabs.list()).toHaveLength(2);
  });

  it("bring back one Tab for a repository listed twice, and none for an entry with no path", async () => {
    const { userData, folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    // As a hand-edited state file might hold it: the list as TabStates keeps
    // it, in the desktop storage's file.
    fs.writeFileSync(
      path.join(userData, "state.json"),
      JSON.stringify({ "workspace:openTabs": { repos: [a, null, a, b], active: 0 } })
    );

    const { window, shown } = session();
    await window.restore();

    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: true },
      { repo: b, page: "graph", focused: false }
    ]);
  });

  it("open a repository named by another spelling in the Tab it is open in", async () => {
    const { folder, session } = setUp();
    const a = folder();
    const link = `${a}-link`;
    fs.symlinkSync(a, link, "junction");
    // The link alone: never a removal that could follow it into the folder.
    onTestFinished(() => fs.unlinkSync(link));
    const { window, shown } = session();
    const tab = await window.openRepo(window.resolve(a));
    await window.openRepo(window.resolve(folder()));

    expect(window.resolve(link)).toBe(a);
    expect(await window.openRepo(window.resolve(link))).toBe(tab);
    expect(shown().map(({ repo, focused }) => ({ repo, focused }))).toEqual([
      { repo: a, focused: true },
      { repo: expect.any(String), focused: false }
    ]);
  });

  it("open a repository in the background behind the Tab in front, and settle once every open asked before has (#619)", async () => {
    const { folder, session } = setUp();
    const [a, b, c] = [folder(), folder(), folder()];
    const { window, shown } = session();
    const first = await window.openRepo(a);
    void window.openRepo(b);
    void window.openRepo(c, { background: true });
    // The opens asked before it are in the Tabs once it settles.
    await window.settled();

    expect(shown().map(({ repo, focused }) => ({ repo, focused }))).toEqual([
      { repo: a, focused: false },
      { repo: b, focused: true },
      { repo: c, focused: false }
    ]);
    // Its Tab there already, that one is not brought forward either.
    expect(await window.openRepo(a, { background: true })).toBe(first);
    expect(shown().map(({ focused }) => focused)).toEqual([false, true, false]);
  });

  it("open no Tab for a folder asked for just before the window went, leaving it the Tabs it had (#506)", async () => {
    /** What git's answers wait for. */
    const gate = { answered: Promise.resolve() };
    const { folder, session } = setUp(async (target) => {
      await gate.answered;
      return folderIdentity(target);
    });
    const [a, b, c] = [folder(), folder(), folder()];
    const first = session();
    await first.window.openRepo(a);
    await first.window.openRepo(b);
    let answer!: () => void;
    gate.answered = new Promise((resolve) => {
      answer = resolve;
    });

    // A launch forwarded as the app quits: git answers once the Tabs are gone.
    const opening = first.window.openRepo(c);
    first.window.tabs.disposeAll();
    answer();
    await expect(opening).rejects.toThrow();
    await first.storage.flush();

    expect(first.window.tabs.list()).toEqual([]);
    const second = session();
    await second.window.restore();
    expect(second.shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true }
    ]);
  });

  it("dispose of a closed Tab's page and view", async () => {
    const { folder, session } = setUp();
    const { window, views } = session();
    const tab = await window.openRepo(folder());
    const page = tab.content.page;

    window.tabs.close(tab.id);

    expect(page.disposed).toBe(true);
    expect(views[0].disposed).toBe(true);
  });
});

// #589: closing a busy Tab asks as switching one away does.
describe("closing a Tab as the user asks", () => {
  it("closes a Tab with nothing under way at once, asking nothing", async () => {
    const { folder, session, leaveAsked } = setUp();
    const { window, shown } = session();
    const tab = await window.openRepo(folder());
    const blank = window.tabs.openNew();

    expect(await window.close(blank.id)).toBe(true);
    expect(await window.close(tab.id)).toBe(true);

    expect(leaveAsked).toEqual([]);
    expect(tab.content.page.disposed).toBe(true);
    expect(shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);
  });

  it("asks before closing a busy repository's Tab, as before switching it away, and keeps it when the user says no", async () => {
    const { folder, session, answerLeave, leaveAsked } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    const tabA = await window.openRepo(a);
    await window.openRepo(b);
    const busy = tabA.content.page;
    busy.working = true;

    expect(await window.close(tabA.id)).toBe(false);
    expect(leaveAsked).toEqual([null]);
    expect(busy.disposed).toBe(false);
    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true }
    ]);

    answerLeave(true);
    expect(await window.close(tabA.id)).toBe(true);
    expect(leaveAsked).toEqual([null, null]);
    expect(busy.disposed).toBe(true);
    expect(shown()).toEqual([{ repo: b, page: "graph", focused: true }]);
  });

  it("asks before closing a new tab with a clone under way in it, and keeps it, its clone going on, when the user says no", async () => {
    const { session, answerLeave, leaveAsked } = setUp();
    const { window, shown } = session();
    await window.restore();
    const [blank] = window.tabs.list();
    const welcome = blank.content.page;
    welcome.working = true;

    expect(await window.close(blank.id)).toBe(false);
    expect(welcome.disposed).toBe(false);
    expect(window.tabs.list()).toEqual([blank]);

    answerLeave(true);
    expect(await window.close(blank.id)).toBe(true);
    expect(leaveAsked).toEqual([null, null]);
    // Its clone cancelled with it, and a new tab in its place.
    expect(welcome.disposed).toBe(true);
    expect(window.tabs.list()).not.toContain(blank);
    expect(shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);
  });

  it("asks once for a Tab closed again while the user is asked, and closes nothing once it closed meanwhile", async () => {
    const { folder, session, holdLeave, heldAnswers, leaveAsked } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    const tabA = await window.openRepo(a);
    await window.openRepo(b);
    tabA.content.page.working = true;
    holdLeave();

    const closing = window.close(tabA.id);
    expect(await window.close(tabA.id)).toBe(false);
    expect(leaveAsked).toEqual([null]);
    // Closed meanwhile, by what let go of its worktree (#510).
    window.tabs.close(tabA.id);
    heldAnswers[0](true);

    expect(await closing).toBe(false);
    expect(shown()).toEqual([{ repo: b, page: "graph", focused: true }]);
  });

  it("closes the repository's Tab a new tab became while the user was asked about it, its clone having ended", async () => {
    const { folder, session, holdLeave, heldAnswers } = setUp();
    const repo = folder();
    const { window, shown } = session();
    await window.restore();
    const [blank] = window.tabs.list();
    blank.content.page.working = true;
    holdLeave();

    const closing = window.close(blank.id);
    await expect.poll(() => heldAnswers.length).toBe(1);
    // The clone ends, and its repository opens where the new tab stands.
    blank.content.page.working = false;
    const opened = await window.openRepo(repo, { into: blank.id });
    expect(opened.id).toBe(blank.id);
    heldAnswers[0](true);

    // What the user agreed to close is that Tab, idle now.
    expect(await closing).toBe(true);
    expect(shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);
  });
});

describe("closing several Tabs from a Tab's context menu", () => {
  /** Tabs on four repositories, the last in front. */
  const four = async () => {
    const h = setUp();
    const repos = [h.folder(), h.folder(), h.folder(), h.folder()];
    const { window, shown } = h.session();
    const tabs = [];
    // eslint-disable-next-line no-await-in-loop -- opened in order
    for (const repo of repos) tabs.push(await window.openRepo(repo));
    return { ...h, repos, window, shown, tabs };
  };

  it("closes the others, the Tab it was opened on brought to the front", async () => {
    const { window, shown, tabs, repos } = await four();

    await window.closeMany(tabs[1].id, "others");

    expect(shown()).toEqual([{ repo: repos[1], page: "graph", focused: true }]);
    expect(tabs.filter((_, i) => i !== 1).every((tab) => tab.content.page.disposed)).toBe(true);
  });

  it("closes those to its right, and brings it to the front only when the one in front goes", async () => {
    const { window, shown, tabs, repos } = await four();
    window.tabs.focus(tabs[0].id);

    await window.closeMany(tabs[2].id, "right");
    expect(shown()).toEqual([
      { repo: repos[0], page: "graph", focused: true },
      { repo: repos[1], page: "graph", focused: false },
      { repo: repos[2], page: "graph", focused: false }
    ]);

    window.tabs.focus(tabs[2].id);
    await window.closeMany(tabs[0].id, "right");
    expect(shown()).toEqual([{ repo: repos[0], page: "graph", focused: true }]);
  });

  it("closes all of them, a new tab taking their place", async () => {
    const { window, shown, tabs } = await four();

    await window.closeMany(tabs[2].id, "all");

    expect(shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);
  });

  it("asks about each busy one as its x would, keeps the ones the user keeps, and closes the rest", async () => {
    const { window, shown, tabs, repos, leaveAsked } = await four();
    tabs[0].content.page.working = true;

    await window.closeMany(tabs[3].id, "others");

    expect(leaveAsked).toEqual([null]);
    expect(shown()).toEqual([
      { repo: repos[0], page: "graph", focused: false },
      { repo: repos[3], page: "graph", focused: true }
    ]);
  });

  it("closes nothing for a Tab that is not there", async () => {
    const { window, tabs } = await four();
    const before = window.tabs.list();

    await window.closeMany(tabs[3].id + 100, "others");

    expect(window.tabs.list()).toEqual(before);
  });
});

describe("tabsToClose", () => {
  const list = [{ id: 1 }, { id: 2 }, { id: 3 }];

  it("names the others, those to the right, or all, in the strip's order", () => {
    expect(tabsToClose(list, 2, "others")).toEqual([1, 3]);
    expect(tabsToClose(list, 2, "right")).toEqual([3]);
    expect(tabsToClose(list, 3, "right")).toEqual([]);
    expect(tabsToClose(list, 2, "all")).toEqual([1, 2, 3]);
  });

  it("names none for a Tab not on the strip", () => {
    expect(tabsToClose(list, 9, "all")).toEqual([]);
  });
});

describe("leaveQuestion", () => {
  const l10n = { t: (key: string, ...args: unknown[]) => [key, ...args].join("|") };

  it("asks about switching a busy Tab to another worktree, as before (#506)", () => {
    expect(leaveQuestion(l10n, "/repo-linked", null)).toEqual({
      message: "desktop.worktree.busy",
      detail: "desktop.worktree.busyDetail|/repo-linked",
      buttons: ["desktop.worktree.busySwitch", "dialog.cancel"]
    });
  });

  it("asks about closing a busy Tab in the same words, closing in place of switching (#589)", () => {
    expect(leaveQuestion(l10n, null, null)).toEqual({
      message: "desktop.worktree.busy",
      detail: "desktop.tab.busyCloseDetail",
      buttons: ["desktop.tab.close", "dialog.cancel"]
    });
  });

  it("asks whether to cancel the clone and delete its folder before closing the new tab it runs in (#589)", () => {
    expect(
      leaveQuestion(l10n, null, { url: "https://example.com/app.git", folder: "/work/app" })
    ).toEqual({
      message: "desktop.clone.closeMessage",
      detail: "desktop.clone.closeDetail|https://example.com/app.git|/work/app",
      buttons: ["desktop.clone.closeConfirm", "desktop.clone.keepCloning"]
    });
  });
});

// #506: a Tab is a repository, and shows one of its worktrees at a time.
describe("a repository's Tab and its worktrees", () => {
  it("switches in place to a linked worktree and back, the Tabs as many as before", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const tab = await window.openRepo(main);
    const first = tab.content.page;

    await window.switchWorktree(tab.id, linked);

    expect(first.disposed).toBe(true);
    expect(window.tabs.list()).toEqual([tab]);
    expect(tab.content.page).toMatchObject({ graph: true, shows: linked });
    expect(tab.content.view.loads).toEqual([tab.id, tab.id]);
    expect(tab.content.state.getLastActiveRepo()).toBe(linked);
    expect(tab.content.repository).toBe(main);

    await window.switchWorktree(tab.id, main);
    expect(shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
    // Shown already: nothing loads again.
    expect(await window.switchWorktree(tab.id, main)).toBe("shown");
    expect(tab.content.view.loads).toHaveLength(3);
  });

  it("switches a Tab all the same when its page throws as it is disposed of (#510)", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, logged } = session();
    const tab = await window.openRepo(linked);
    const leaving = tab.content.page;
    leaving.dispose = () => {
      leaving.disposed = true;
      throw new Error("a part of it failed");
    };

    expect(await window.switchWorktree(tab.id, main)).toBe("switched");

    expect(leaving.disposed).toBe(true);
    expect(tab.content.page).toMatchObject({ shows: main, disposed: false });
    expect(tab.content.worktree).toBe(main);
    expect(logged).toContainEqual(expect.stringMatching(/^ERROR tabs: .*a part of it failed/));
  });

  it("opens a linked worktree's folder in its repository's Tab, switched to it", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const other = toRepoPath(makeRepo());
    onTestFinished(() => rmrf(other));
    const { window, shown } = session();
    const tab = await window.openRepo(main);
    await window.openRepo(other);

    expect(await window.openRepo(linked)).toBe(tab);

    expect(shown()).toEqual([
      { repo: linked, page: "graph", focused: true },
      { repo: other, page: "graph", focused: false }
    ]);
  });

  it("opens a linked worktree's folder in a repository Tab of its own when its repository has none", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, repoSource } = session();

    const tab = await window.openRepo(linked);

    expect(tab.content).toMatchObject({ worktree: linked, repository: main });
    // Both known: the repository for the recent list, the worktree for its graph's state.
    expect(Object.keys(repoSource.getRepos()).toSorted()).toEqual([linked, main].toSorted());
    // Its main worktree, opened later, is the same repository's.
    expect(await window.openRepo(main)).toBe(tab);
    expect(window.tabs.list()).toHaveLength(1);
  });

  it("come back each on its worktree, or on the main worktree once its worktree has gone", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const kept = repoWithWorktree();
    const gone = repoWithWorktree();
    const first = session();
    const keptTab = await first.window.openRepo(kept.main);
    await first.window.switchWorktree(keptTab.id, kept.linked);
    await first.window.openRepo(gone.linked);
    await first.storage.flush();
    rmrf(gone.linked);

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([
      { repo: kept.linked, page: "graph", focused: false },
      { repo: gone.main, page: "graph", focused: true }
    ]);
    expect(second.logged).toContain(`tabs: ${gone.linked} is not there, back to ${gone.main}`);
  });

  it("come back on the main worktree when the worktree's folder is there but git pruned it (#607)", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    const tab = await first.window.openRepo(main);
    await first.window.switchWorktree(tab.id, linked);
    await first.storage.flush();
    // Moved away, pruned by git, moved back: the folder is there, no working tree.
    const parked = `${linked}-parked`;
    fs.renameSync(linked, parked);
    git(["worktree", "prune"], main);
    fs.renameSync(parked, linked);

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
    expect(second.logged).toContain(`tabs: ${linked} is no longer a working tree, back to ${main}`);
    expect(second.logged).not.toContain(`tabs: restoring ${linked}`);
  });

  it("come back as stored when git does not tell in time whether the worktree is one (#607)", async () => {
    let asked!: () => void;
    const askedOnce = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const { folder, session } = setUp(folderIdentity, () => {
      asked();
      // Git that never answers: a Git folder on a network share gone away.
      return new Promise(() => {});
    });
    const repo = folder();
    const first = session();
    await first.window.openRepo(repo);
    await first.storage.flush();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const second = session();
    const restoring = second.window.restore();
    await askedOnce;
    await vi.advanceTimersByTimeAsync(5000);
    await restoring;

    expect(second.shown()).toEqual([{ repo, page: "graph", focused: true }]);
    expect(second.logged).toContain(
      `tabs: git cannot tell now whether ${repo} is a working tree, taken as one`
    );
  });

  for (const on of ["main", "linked"] as const) {
    it(`come back as stored on the ${on} worktree when git refuses it for its owner (#607)`, async () => {
      const { userData, session, repoWithWorktree } = setUp(gitIdentity);
      const { main, linked } = repoWithWorktree();
      const worktree = on === "main" ? main : linked;
      writeOpenTabs(userData, [{ repo: main, worktree }], 0);
      const before = process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
      process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = "1";
      onTestFinished(() => {
        if (before === undefined) delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
        else process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = before;
      });

      const { window, shown, storage } = session();
      await window.restore();
      await storage.flush();

      expect(shown()).toEqual([{ repo: worktree, page: "graph", focused: true }]);
      const kept = JSON.parse(fs.readFileSync(path.join(userData, "state.json"), "utf8"));
      expect(kept["workspace:openTabs"].tabs).toEqual([{ repo: main, worktree }]);
    });
  }

  it("come back as stored on a linked worktree whose repository's disk is not there (#607)", async () => {
    const { userData, session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    writeOpenTabs(userData, [{ repo: main, worktree: linked }], 0);
    // Its disk not mounted: the main repository not there, the Git folder
    // the linked worktree names with it.
    const parked = `${main}-parked`;
    fs.renameSync(main, parked);
    onTestFinished(() => fs.renameSync(parked, main));

    const { window, shown } = session();
    await window.restore();

    expect(shown()).toEqual([{ repo: linked, page: "graph", focused: true }]);
  });

  it("finds the Tab a folder already shows when git cannot say which repository it is", async () => {
    const { session, repoWithWorktree, silenceGit } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window } = session();
    const tab = await window.openRepo(main);
    await window.switchWorktree(tab.id, linked);

    silenceGit(true);
    expect(await window.openRepo(linked)).toBe(tab);
    expect(await window.openRepo(main)).toBe(tab);

    expect(window.tabs.list()).toHaveLength(1);
    // What git did not say leaves the repository the Tab knew.
    expect(tab.content.repository).toBe(main);
  });

  it("shows a working tree in one Tab only, after git could not say once which repository it is", async () => {
    const { session, repoWithWorktree, silenceGit } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const tab = await window.openRepo(main);
    silenceGit(true);
    // Keyed by its path: nothing tells it is the same repository's.
    const byPath = await window.openRepo(linked);
    silenceGit(false);

    // Opened again, git answering: the Tab that shows it.
    expect(await window.openRepo(linked)).toBe(byPath);
    // Chosen in the repository's Tab: the Tab that shows it comes to the front.
    window.tabs.focus(tab.id);
    expect(await window.switchWorktree(tab.id, linked)).toBe("elsewhere");

    expect(shown()).toEqual([
      { repo: main, page: "graph", focused: false },
      { repo: linked, page: "graph", focused: true }
    ]);
  });

  it("asks before switching a busy Tab away, and leaves it be when the user says no", async () => {
    const { session, repoWithWorktree, answerLeave, leaveAsked } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const tab = await window.openRepo(main);
    const busy = tab.content.page;
    busy.working = true;

    await window.openRepo(linked);
    // Kept where it was: what the graph that asked is told (#506 F9).
    expect(await window.switchWorktree(tab.id, linked)).toBe("kept");

    expect(leaveAsked).toEqual([linked, linked]);
    expect(busy.disposed).toBe(false);
    expect(shown()).toEqual([{ repo: main, page: "graph", focused: true }]);

    answerLeave(true);
    expect(await window.switchWorktree(tab.id, linked)).toBe("switched");
    expect(busy.disposed).toBe(true);
    expect(shown()).toEqual([{ repo: linked, page: "graph", focused: true }]);
  });

  it("keeps the new tab it was asked from once that got busy while the user was asked about leaving the Tab it goes to (#589)", async () => {
    const { session, repoWithWorktree, answerLeave, holdLeave, heldAnswers, leaveAsked } =
      setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const tab = await window.openRepo(main);
    tab.content.page.working = true;
    const blank = window.tabs.openNew();
    const welcome = blank.content.page;
    holdLeave();

    const opening = window.openRepo(linked, { into: blank.id });
    await expect.poll(() => heldAnswers.length).toBe(1);
    // A clone started in the new tab while the user was asked.
    welcome.working = true;
    answerLeave(true);
    heldAnswers[0](true);

    expect(await opening).toBe(tab);
    expect(leaveAsked).toEqual([linked]);
    expect(welcome.disposed).toBe(false);
    expect(shown()).toEqual([
      { repo: linked, page: "graph", focused: true },
      { repo: null, page: "new tab", focused: false }
    ]);
  });

  it("keeps the repository it stored when git cannot say at a restore, and goes back to the main worktree later", async () => {
    const { session, repoWithWorktree, silenceGit } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    await first.window.openRepo(linked);
    await first.storage.flush();

    silenceGit(true);
    const second = session();
    await second.window.restore();
    expect(second.repoTabs()[0].content.repository).toBe(main);
    await second.storage.flush();
    second.window.tabs.disposeAll();

    silenceGit(false);
    const parked = `${linked}-parked`;
    fs.renameSync(linked, parked);
    onTestFinished(() => rmrf(parked));
    const third = session();
    await third.window.restore();
    expect(third.shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
  });

  it("brings back a Tab whose worktree and main worktree have both gone as a notice, its worktree kept for when they are back", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    await first.window.openRepo(linked);
    await first.storage.flush();
    // The disk they are on not mounted, say.
    const [parkedMain, parkedLinked] = [`${main}-parked`, `${linked}-parked`];
    fs.renameSync(main, parkedMain);
    fs.renameSync(linked, parkedLinked);

    const second = session();
    await second.window.restore();
    expect(second.shown()).toEqual([{ repo: linked, page: "notice", focused: true }]);
    expect(second.repoTabs()[0].content.state.getPersistedRepoPath()).toBe(linked);
    await second.storage.flush();
    second.window.tabs.disposeAll();

    fs.renameSync(parkedMain, main);
    fs.renameSync(parkedLinked, linked);
    const third = session();
    await third.window.restore();
    expect(third.shown()).toEqual([{ repo: linked, page: "graph", focused: true }]);
  });

  it("bring back two worktrees of a repository listed as before #506 as its Tab and a standalone one (#606)", async () => {
    const { userData, session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    fs.writeFileSync(
      path.join(userData, "state.json"),
      JSON.stringify({ "workspace:openTabs": { repos: [linked, main], active: 1 } })
    );

    const { window, shown, repoTabs } = session();
    await window.restore();

    // Stored each as its own repository, as a Tab git could not say of is:
    // the linked worktree's comes back on its own, not merged (#606).
    expect(shown()).toEqual([
      { repo: linked, page: "graph", focused: false, standalone: true },
      { repo: main, page: "graph", focused: true }
    ]);
    expect(repoTabs().map((tab) => tab.content.repository)).toEqual([main, main]);
  });
});

// #461: a clone brings the Welcome page forward over the Tabs.
// #516: a worktree opened in a Tab of its own, beside its repository's Tab.
describe("a standalone worktree Tab", () => {
  it("opens a linked worktree in a new Tab in front, its repository's Tab left as it was", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const repositoryTab = await window.openRepo(main);

    const tab = await standaloneTab(window.openStandalone(linked, main));

    expect(shown()).toEqual([
      { repo: main, page: "graph", focused: false },
      { repo: linked, page: "graph", focused: true, standalone: true }
    ]);
    expect(tab.content).toMatchObject({ standalone: true, repository: main });
    expect(tab.content.page.standalone).toBe(true);
    expect(repositoryTab.content.page.standalone).toBe(false);
    // Asked again: the Tab it is in, in front.
    window.tabs.focus(repositoryTab.id);
    expect(await window.openStandalone(linked, main)).toBe(tab);
    expect(window.tabs.list()).toHaveLength(2);
    expect(window.tabs.focused()).toBe(tab);
  });

  it("brings the Tab a worktree is in to the front, rather than switch another Tab to it", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const repositoryTab = await window.openRepo(main);
    const standalone = await standaloneTab(window.openStandalone(linked, main));
    window.tabs.focus(repositoryTab.id);

    // Chosen in the repository's Tab's Worktrees view.
    expect(await window.switchWorktree(repositoryTab.id, linked)).toBe("elsewhere");
    expect(window.tabs.focused()).toBe(standalone);
    // Opened from Open Folder or the recent list.
    window.tabs.focus(repositoryTab.id);
    expect(await window.openRepo(linked)).toBe(standalone);
    // Opened in a new Tab while its repository's Tab shows it.
    expect(await window.openStandalone(main, main)).toBe(repositoryTab);

    expect(shown()).toEqual([
      { repo: main, page: "graph", focused: true },
      { repo: linked, page: "graph", focused: false, standalone: true }
    ]);
  });

  it("opens one again in the background, after the others, the Tab in front left there (#510)", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const other = repoWithWorktree();
    const { window, shown } = session();
    const repositoryTab = await window.openRepo(main);
    const closed = await standaloneTab(window.openStandalone(linked, main));
    await window.openRepo(other.main);
    window.tabs.close(closed.id);
    window.tabs.focus(repositoryTab.id);

    const tab = await standaloneTab(window.openStandalone(linked, main, { background: true }));

    expect(shown()).toEqual([
      { repo: main, page: "graph", focused: true },
      { repo: other.main, page: "graph", focused: false },
      { repo: linked, page: "graph", focused: false, standalone: true }
    ]);
    expect(tab.content.view.loads).toEqual([tab.id]);
  });

  it("never switches to another worktree", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window } = session();
    const tab = await standaloneTab(window.openStandalone(linked, main));

    expect(await window.switchWorktree(tab.id, main)).toBe("standalone");

    expect(tab.content.page).toMatchObject({ shows: linked, disposed: false });
  });

  it("is not switched to its repository's main worktree opened while git cannot say which repository that is (#654)", async () => {
    const { session, repoWithWorktree, silenceGit } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const standalone = await standaloneTab(window.openStandalone(linked, main));

    silenceGit(true);
    const opened = await window.openRepo(main);

    expect(opened).not.toBe(standalone);
    expect(standalone.content).toMatchObject({ worktree: linked, standalone: true });
    expect(standalone.content.page).toMatchObject({ shows: linked, disposed: false });
    expect(shown()).toEqual([
      { repo: linked, page: "graph", focused: false, standalone: true },
      { repo: main, page: "graph", focused: true }
    ]);
  });

  it("comes back standalone, or — its folder gone — saying so, not on its repository's main worktree", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const kept = repoWithWorktree();
    const gone = repoWithWorktree();
    const first = session();
    await first.window.openRepo(kept.main);
    await first.window.openStandalone(kept.linked, kept.main);
    await first.window.openStandalone(gone.linked, gone.main);
    await first.storage.flush();
    rmrf(gone.linked);

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([
      { repo: kept.main, page: "graph", focused: false },
      { repo: kept.linked, page: "graph", focused: false, standalone: true },
      { repo: gone.linked, page: "notice", focused: true, standalone: true }
    ]);
    expect(second.window.tabs.list()[1].content.page.standalone).toBe(true);
  });

  for (const [how, said, change] of [
    [
      "git pruned it",
      "is no longer a working tree",
      (main: string, linked: string) => {
        const parked = `${linked}-parked`;
        fs.renameSync(linked, parked);
        git(["worktree", "prune"], main);
        fs.renameSync(parked, linked);
      }
    ],
    [
      "it is another repository's",
      "is another repository's working tree now",
      (_main: string, linked: string) => {
        rmrf(linked);
        fs.mkdirSync(linked);
        git(["init", "--template=", "-b", "main"], linked);
      }
    ]
  ] as const) {
    it(`comes back saying so, with no graph, when its folder is there but ${how} (#607)`, async () => {
      const { session, repoWithWorktree } = setUp(gitIdentity);
      const { main, linked } = repoWithWorktree();
      const first = session();
      await first.window.openStandalone(linked, main);
      await first.storage.flush();
      change(main, linked);

      const second = session();
      await second.window.restore();

      expect(second.shown()).toEqual([
        { repo: linked, page: "notice", focused: true, standalone: true }
      ]);
      expect(second.logged).toContain(`tabs: cannot restore ${linked}, its folder ${said}`);
      // Kept, saying so, until it is closed.
      await second.window.settled();
      expect(second.window.tabs.list()).toHaveLength(1);
    });
  }
});

/** The Tabs a session left, written as `TabStates` writes them. */
function writeOpenTabs(
  userData: string,
  tabs: { repo: string; worktree: string; standalone?: true }[],
  active: number
) {
  fs.writeFileSync(
    path.join(userData, "state.json"),
    JSON.stringify({ "workspace:openTabs": { tabs, active } })
  );
}

// #606: a restore brings back no two Tabs on one repository, and no two on one
// working tree, and loses no linked worktree's Tab to its repository's.
describe("bringing back the Tabs of a repository and its worktrees", () => {
  /** Git as it answers, but nothing of `failing` while it is set. */
  const failingOn = () => {
    let failing: string | null = null;
    return {
      identify: (folder: string) =>
        folder === failing ? Promise.resolve(null) : gitIdentity(folder),
      fail: (folder: string) => {
        failing = folder;
      }
    };
  };

  for (const order of ["main first", "linked first"] as const) {
    it(`brings back one Tab, keyed by git, when git cannot say this time of a linked worktree stored with its repository (${order})`, async () => {
      const answers = failingOn();
      const { userData, session, repoWithWorktree } = setUp(answers.identify);
      const { main, linked } = repoWithWorktree();
      const key = (await gitIdentity(main))?.key;
      const entries = [
        { repo: main, worktree: main },
        { repo: main, worktree: linked }
      ];
      writeOpenTabs(userData, order === "main first" ? entries : entries.toReversed(), 1);
      answers.fail(linked);

      const { window, shown } = session();
      await window.restore();

      // The one listed first, as two worktrees of a repository merge (ADR-0034).
      const first = order === "main first" ? main : linked;
      expect(shown()).toEqual([{ repo: first, page: "graph", focused: true }]);
      expect(window.tabs.list().map((tab) => tab.repo)).toEqual([key]);
      expect(window.tabs.find(linked)).toBeNull();
    });
  }

  it("brings a linked worktree's Tab keyed by its path back standalone beside its repository's Tab", async () => {
    const { session, repoWithWorktree, silenceGit } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    await first.window.openRepo(main);
    // Git could not say: keyed by its path, its own repository.
    silenceGit(true);
    await first.window.openRepo(linked);
    silenceGit(false);
    await first.storage.flush();

    const second = session();
    await second.window.restore();

    const both = [
      { repo: main, page: "graph", focused: false },
      { repo: linked, page: "graph", focused: true, standalone: true }
    ];
    expect(second.shown()).toEqual(both);
    const [repositoryTab, standalone] = second.repoTabs();
    expect(standalone.repo).toBe(`standalone:${linked}`);
    expect(standalone.content.repository).toBe(main);
    expect(standalone.content.page.standalone).toBe(true);
    expect(repositoryTab.content.repository).toBe(main);
    // Kept standalone for the session after.
    await second.storage.flush();
    second.window.tabs.disposeAll();
    const third = session();
    await third.window.restore();
    expect(third.shown()).toEqual(both);
  });

  it("brings a linked worktree's Tab keyed by its path back standalone when it is listed before its repository's Tab", async () => {
    const { session, repoWithWorktree, silenceGit } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    silenceGit(true);
    await first.window.openRepo(linked);
    silenceGit(false);
    await first.window.openRepo(main);
    await first.storage.flush();

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([
      { repo: linked, page: "graph", focused: false, standalone: true },
      { repo: main, page: "graph", focused: true }
    ]);
    expect(second.repoTabs()[0].repo).toBe(`standalone:${linked}`);
    expect(second.repoTabs()[0].content.repository).toBe(main);
  });

  it("brings back no standalone Tab on the main worktree its repository's Tab goes back to, focusing that one instead", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    const repositoryTab = await first.window.openRepo(main);
    await first.window.switchWorktree(repositoryTab.id, linked);
    // In front when the session ended.
    await first.window.openStandalone(main, main);
    await first.storage.flush();
    rmrf(linked);

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
    expect(second.repoTabs()[0].content.standalone).toBe(false);
  });

  it("brings back no standalone Tab on the main worktree listed before its repository's Tab going back to it", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    await first.window.openStandalone(main, main);
    await first.window.openRepo(linked);
    await first.storage.flush();
    rmrf(linked);

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
    expect(second.repoTabs()[0].content.standalone).toBe(false);
  });

  it("brings back no standalone Tab on the main worktree under another spelling, focusing its repository's Tab", async () => {
    const { userData, session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const alias = `${main}-alias`;
    fs.symlinkSync(main, alias, "junction");
    // The link alone: never a removal that could follow it into the folder.
    onTestFinished(() => fs.unlinkSync(alias));
    writeOpenTabs(
      userData,
      [
        { repo: main, worktree: linked },
        { repo: main, worktree: alias, standalone: true }
      ],
      1
    );
    rmrf(linked);

    const { window, shown } = session();
    await window.restore();

    expect(shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
  });

  it("focuses the repository's Tab, not the Tab brought back last, when the standalone one in front does not come back", async () => {
    const { userData, session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const other = repoWithWorktree().main;
    writeOpenTabs(
      userData,
      [
        { repo: main, worktree: linked },
        { repo: other, worktree: other },
        { repo: main, worktree: main, standalone: true }
      ],
      2
    );
    rmrf(linked);

    const { window, shown } = session();
    await window.restore();

    expect(shown()).toEqual([
      { repo: main, page: "graph", focused: true },
      { repo: other, page: "graph", focused: false }
    ]);
  });
});

// #501: the Welcome page is a new tab's, in a view of its own, and the window
// is never without a Tab.
describe("new tabs", () => {
  it("open one, its Welcome page loaded in its own view, when there is nothing to bring back", async () => {
    const { session } = setUp();
    const { window, shown, views } = session();

    await window.restore();

    expect(shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);
    const [tab] = window.tabs.list();
    expect(tab.repo).toBeNull();
    expect(tab.content.page.shows).toBe(WELCOME);
    expect(views.map((view) => view.loads)).toEqual([[tab.id]]);
  });

  it("give each new tab a view and a Welcome page of its own", async () => {
    const { session } = setUp();
    const { window, views } = session();
    await window.restore();

    const second = window.tabs.openNew();

    const [first] = window.tabs.list();
    expect(views).toHaveLength(2);
    expect(first.content.view).not.toBe(second.content.view);
    expect(first.content.page).not.toBe(second.content.page);
    expect(views.map((view) => view.loads)).toEqual([[first.id], [second.id]]);
    expect(window.tabs.focused()).toBe(second);
  });

  it("make a new tab the Tab of the repository opened from it, where it stands", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    await window.openRepo(a);
    const blank = window.tabs.openNew();
    await window.openRepo(folder());
    const welcome = blank.content.page;
    const view = blank.content.view;

    const tab = await window.openRepo(b, { into: blank.id });

    expect(tab.id).toBe(blank.id);
    expect(tab.repo).toBe(fs.realpathSync.native(b));
    expect(tab.content.view).toBe(view);
    expect(welcome.disposed).toBe(true);
    expect(tab.content.page).toMatchObject({ graph: true, shows: b });
    expect(view.loads).toEqual([tab.id, tab.id]);
    // Asked from behind the Tab in front, as a clone finishing there is: that
    // Tab stays in front (#588).
    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: false },
      { repo: expect.any(String), page: "graph", focused: true }
    ]);
    expect(window.tabs.find(fs.realpathSync.native(b))).toBe(tab);
  });

  it("focus the Tab a repository opened from a new tab is open in already, and close the new tab", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown, views } = session();
    const tabA = await window.openRepo(a);
    await window.openRepo(b);
    const blank = window.tabs.openNew();
    const welcome = blank.content.page;

    expect(await window.openRepo(a, { into: blank.id })).toBe(tabA);

    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: true },
      { repo: b, page: "graph", focused: false }
    ]);
    expect(welcome.disposed).toBe(true);
    expect(views[2].disposed).toBe(true);
  });

  it("hand out no new tab a repository is being opened into, and leave the new tab handed out in front once it opens (#502)", async () => {
    // Git held from answering which repository it is, as a slow one would.
    let answer!: () => void;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { folder, session } = setUp(async (target) => {
      await held;
      return folderIdentity(target);
    });
    const repo = folder();
    const { window, shown } = session();
    const blank = window.tabs.openNew();

    // A launch's --repo, Open Folder or Open Recent from the new tab in front.
    const opening = window.openRepo(repo, { into: blank.id });
    // New Tab (+, CmdOrCtrl+T) meanwhile: not the tab being opened into.
    const handed = window.emptyNewTab();

    expect(handed).not.toBe(blank);
    expect(window.tabs.focused()).toBe(handed);
    answer();
    const tab = await opening;

    expect(tab.id).toBe(blank.id);
    expect(shown()).toEqual([
      { repo, page: "graph", focused: false },
      { repo: null, page: "new tab", focused: true }
    ]);
    // Settled, the repository's Tab is no new tab to hand out; this one is.
    expect(window.emptyNewTab()).toBe(handed);
  });

  it("leave another Tab in front when the repository opened from a new tab has a Tab already (#502)", async () => {
    let answer!: () => void;
    /** Git held from answering, once set. */
    const gate = { holding: false };
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { folder, session } = setUp(async (target) => {
      if (gate.holding) await held;
      return folderIdentity(target);
    });
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    await window.openRepo(a);
    const tabB = await window.openRepo(b);
    const blank = window.tabs.openNew();

    gate.holding = true;
    const opening = window.openRepo(a, { into: blank.id });
    // The user goes back to b's Tab while git is asked.
    window.tabs.focus(tabB.id);
    answer();
    await opening;

    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true }
    ]);
  });

  it("bring forward the repository opened from a new tab when only an earlier open moved the focus meanwhile (#502)", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const gate = { holding: false };
    const { folder, session } = setUp(async (target) => {
      if (gate.holding) await held;
      return folderIdentity(target);
    });
    const [x, a, b] = [folder(), folder(), folder()];
    const { window, shown } = session();
    await window.openRepo(x);

    gate.holding = true;
    // Open Recent a with x's Tab in front: no new tab to open it into.
    const openingA = window.openRepo(a);
    // New Tab, then Open Recent b from it, while git is still asked about a.
    const blank = window.emptyNewTab();
    const openingB = window.openRepo(b, { into: blank.id });
    answer();
    await Promise.all([openingA, openingB]);

    // a's open moved the focus, not the user: b, asked last, is in front.
    expect(shown()).toEqual([
      { repo: x, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true },
      { repo: a, page: "graph", focused: false }
    ]);
  });

  /** x's Tab, then a opened from a new tab and b from another, git held on
   *  a while the user does `moveOn`; what the strip shows once both settle. */
  async function moveOnWhileOpensWait(
    moveOn: (window: ReturnType<ReturnType<typeof setUp>["session"]>["window"], x: number) => void
  ) {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const gate = { holding: false };
    const { folder, session } = setUp(async (target) => {
      if (gate.holding) await held;
      return folderIdentity(target);
    });
    const [x, a, b] = [folder(), folder(), folder()];
    const { window, shown } = session();
    const tabX = await window.openRepo(x);

    gate.holding = true;
    // New Tab, Open Recent a from it: a's open waits on git.
    const openingA = window.openRepo(a, { into: window.emptyNewTab().id });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // New Tab, Open Recent b from it: b's open waits its turn behind a's.
    const openingB = window.openRepo(b, { into: window.emptyNewTab().id });
    await new Promise((resolve) => setTimeout(resolve, 0));
    moveOn(window, tabX.id);
    answer();
    await Promise.all([openingA, openingB]);
    return { x, a, b, strip: shown() };
  }

  it("leave a new tab the user asked for in front while earlier opens waited on git (#502)", async () => {
    const { x, a, b, strip } = await moveOnWhileOpensWait((window) => window.emptyNewTab());

    // The user moved on to a third new tab, not a's or b's open.
    expect(strip).toEqual([
      { repo: x, page: "graph", focused: false },
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: false },
      { repo: null, page: "new tab", focused: true }
    ]);
  });

  it("leave the Tab the user went back to in front while earlier opens waited on git (#502)", async () => {
    const { x, a, b, strip } = await moveOnWhileOpensWait((window, tabX) =>
      window.tabs.focus(tabX)
    );

    expect(strip).toEqual([
      { repo: x, page: "graph", focused: true },
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: false }
    ]);
  });

  it("hand out no new tab an open is asked from while what it opens is not known yet, and leave the one handed out in front (#502)", async () => {
    const { folder, session } = setUp();
    const repo = folder();
    const { window, shown } = session();
    const blank = window.tabs.openNew();

    // The Welcome page's Open Recent / Open Folder, its folder still checked.
    const asked = window.ask(blank.id);
    // New Tab (+, CmdOrCtrl+T) meanwhile: not the tab asked from.
    const handed = window.emptyNewTab();
    expect(handed).not.toBe(blank);
    expect(window.tabs.focused()).toBe(handed);

    const tab = await asked.open(repo);
    expect(tab.id).toBe(blank.id);
    expect(shown()).toEqual([
      { repo, page: "graph", focused: false },
      { repo: null, page: "new tab", focused: true }
    ]);
  });

  it("hand out again a new tab whose open was dropped (#502)", async () => {
    const { session } = setUp();
    const { window } = session();
    const blank = window.tabs.openNew();

    const asked = window.ask(blank.id);
    // The folder checked was no repository: nothing opens.
    asked.drop();
    expect(window.emptyNewTab()).toBe(blank);
  });

  it("leave the menu's open asked with no new tab in front to a Tab of its own, the new tab opened meanwhile kept (#502)", async () => {
    const { folder, session } = setUp();
    const [x, a] = [folder(), folder()];
    const { window, shown } = session();
    await window.openRepo(x);

    // File > Open Recent with x's Tab in front, its folder still checked.
    const asked = window.ask(undefined);
    window.emptyNewTab();
    await asked.open(a);

    expect(shown()).toEqual([
      { repo: x, page: "graph", focused: false },
      { repo: null, page: "new tab", focused: false },
      { repo: a, page: "graph", focused: true }
    ]);
  });

  it("bring forward the repository's Tab when the user went back to the new tab it was asked from, which goes (#502)", async () => {
    /** Git held from answering about a folder, while it is here. */
    const holds = new Map<string, Promise<void>>();
    const answers = new Map<string, () => void>();
    const hold = (target: string) =>
      holds.set(
        target,
        new Promise<void>((resolve) => {
          answers.set(target, resolve);
        })
      );
    const { folder, session } = setUp(async (target) => {
      await holds.get(target);
      return folderIdentity(target);
    });
    const [x, a, b] = [folder(), folder(), folder()];
    const { window, shown } = session();
    await window.openRepo(x);
    await window.openRepo(b);
    window.tabs.focus(window.tabs.list()[0].id);

    hold(a);
    hold(b);
    // Open Recent a with x's Tab in front: git is asked about a.
    const openingA = window.openRepo(a);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // New Tab N, Open Recent b from it: b has a Tab already.
    const blank = window.emptyNewTab();
    const openingB = window.openRepo(b, { into: blank.id });
    answers.get(a)!();
    await openingA;
    // a's open took the focus; the user goes back to N while git is asked about b.
    expect(shown().find((one) => one.focused)?.repo).toBe(a);
    window.tabs.focus(blank.id);
    answers.get(b)!();
    await openingB;

    expect(shown()).toEqual([
      { repo: x, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true },
      { repo: a, page: "graph", focused: false }
    ]);
  });

  it("leave the Tab in front there when a clone finishes in a new tab behind it, which becomes the repository's Tab where it stands (#588)", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    const tabA = await window.openRepo(a);
    // The menu's Clone: a new tab, where it is asked and runs.
    const blank = window.emptyNewTab();
    // The user goes back to a's Tab while it clones.
    window.tabs.focus(tabA.id);

    // The clone done, its repository opened from that new tab.
    const tab = await window.openRepo(b, { into: blank.id });

    expect(tab.id).toBe(blank.id);
    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: true },
      { repo: b, page: "graph", focused: false }
    ]);
  });

  it("leave the Tab in front there when a clone finishes in a new tab behind it on a repository with a Tab already, the new tab closed (#588)", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    const tabA = await window.openRepo(a);
    await window.openRepo(b);
    const blank = window.emptyNewTab();
    window.tabs.focus(tabA.id);

    await window.openRepo(b, { into: blank.id });

    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: true },
      { repo: b, page: "graph", focused: false }
    ]);
    expect(blank.content.page.disposed).toBe(true);
  });

  it("bring forward the repository's Tab of a clone finished behind, when the user went back to its new tab while git was asked (#588)", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const gate = { holding: false };
    const { folder, session } = setUp(async (target) => {
      if (gate.holding) await held;
      return folderIdentity(target);
    });
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    const tabA = await window.openRepo(a);
    await window.openRepo(b);
    const blank = window.emptyNewTab();
    window.tabs.focus(tabA.id);

    gate.holding = true;
    const opening = window.openRepo(b, { into: blank.id });
    window.tabs.focus(blank.id);
    answer();
    await opening;

    // The new tab the user is on goes: b's Tab takes its place in front.
    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true }
    ]);
  });

  it("bring the window forward with the keyboard in the new tab it hands out, one in front already included (#588)", async () => {
    const { folder, session } = setUp();
    const { window, revealed } = session();
    await window.openRepo(folder());

    // New Tab (+, CmdOrCtrl+T, from any window): one opened.
    const blank = window.emptyNewTab();
    expect(revealed).toEqual([blank.id]);
    // Again with it in front: nothing changes on the strip, yet the keyboard
    // goes into it, off the + button, and the window comes forward.
    expect(window.emptyNewTab()).toBe(blank);
    expect(revealed).toEqual([blank.id, blank.id]);
  });

  it("put the Tab in front back, and close the new tab opened for it, once the menu's Clone or Init is cancelled (#588)", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown, revealed } = session();
    await window.openRepo(a);
    const tabB = await window.openRepo(b);

    const { tab, cancelled } = window.askInEmptyNewTab();
    expect(tab.repo).toBeNull();
    expect(window.tabs.focused()).toBe(tab);
    expect(revealed).toEqual([tab.id]);
    cancelled();

    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true }
    ]);
    expect(window.tabs.focused()).toBe(tabB);
    expect(tab.content.page.disposed).toBe(true);
  });

  it("put the Tab in front back once the menu's Clone or Init is cancelled, keeping the new tab it was asked in that was there already (#588)", async () => {
    const { folder, session } = setUp();
    const { window, shown } = session();
    const tabA = await window.openRepo(folder());
    const blank = window.tabs.openNew();
    window.tabs.focus(tabA.id);

    const { tab, cancelled } = window.askInEmptyNewTab();
    expect(tab).toBe(blank);
    cancelled();

    expect(shown()).toEqual([
      { repo: tabA.content.worktree, page: "graph", focused: true },
      { repo: null, page: "new tab", focused: false }
    ]);
    expect(blank.content.page.disposed).toBe(false);
  });

  it("leave the Tabs be once the menu's Clone or Init is cancelled, when it was asked in the new tab in front (#588)", async () => {
    const { folder, session } = setUp();
    const { window, shown } = session();
    await window.openRepo(folder());
    const blank = window.tabs.openNew();
    const before = shown();

    const { tab, cancelled } = window.askInEmptyNewTab();
    expect(tab).toBe(blank);
    cancelled();

    expect(shown()).toEqual(before);
  });

  it("leave the Tabs be once the menu's Clone or Init is cancelled after the user moved on, or with something under way in its new tab (#588)", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    const tabA = await window.openRepo(a);
    await window.openRepo(b);

    // The user went to a's Tab while asked.
    const first = window.askInEmptyNewTab();
    window.tabs.focus(tabA.id);
    const movedOn = shown();
    first.cancelled();
    expect(shown()).toEqual(movedOn);

    // Something under way in the new tab: a question of its waiting.
    const second = window.askInEmptyNewTab();
    expect(second.tab).toBe(first.tab);
    second.tab.content.page.working = true;
    const busy = shown();
    second.cancelled();
    expect(shown()).toEqual(busy);
  });

  it("leave the new tab in front once the menu's Clone or Init is cancelled after the Tab it was asked from closed (#588)", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    await window.openRepo(a);
    const tabB = await window.openRepo(b);

    const { tab, cancelled } = window.askInEmptyNewTab();
    window.tabs.close(tabB.id);
    cancelled();

    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: null, page: "new tab", focused: true }
    ]);
    expect(window.tabs.focused()).toBe(tab);
  });

  it("open a repository in a Tab of its own when the new tab it was asked from has closed", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    await window.openRepo(a);
    const blank = window.tabs.openNew();
    window.tabs.close(blank.id);

    const tab = await window.openRepo(b, { into: blank.id });

    expect(tab.id).not.toBe(blank.id);
    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true }
    ]);
  });

  it("open a repository in a Tab of its own when the new tab it was asked from got busy meanwhile, and leave that new tab be", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    await window.openRepo(a);
    const blank = window.tabs.openNew();
    const welcome = blank.content.page;

    // Asked while it was empty; a clone started in it before git answered.
    const opening = window.openRepo(b, { into: blank.id });
    welcome.working = true;
    const tab = await opening;

    expect(tab.id).not.toBe(blank.id);
    expect(welcome.disposed).toBe(false);
    expect(blank.content.page).toBe(welcome);
    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: null, page: "new tab", focused: false },
      { repo: b, page: "graph", focused: true }
    ]);
  });

  it("keep a new tab that got busy meanwhile when the repository opened from it has a Tab already", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window, shown } = session();
    const tabA = await window.openRepo(a);
    await window.openRepo(b);
    const blank = window.tabs.openNew();
    const welcome = blank.content.page;

    const opening = window.openRepo(a, { into: blank.id });
    welcome.working = true;

    expect(await opening).toBe(tabA);
    expect(welcome.disposed).toBe(false);
    expect(shown()).toEqual([
      { repo: a, page: "graph", focused: true },
      { repo: b, page: "graph", focused: false },
      { repo: null, page: "new tab", focused: false }
    ]);
  });

  it("keep the repository's Tab last in front as the one to bring back in front while a new tab is", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const first = session();
    const tabA = await first.window.openRepo(a);
    await first.window.openRepo(b);
    first.window.tabs.focus(tabA.id);
    // The menu's Clone with A in front: a new tab in front of it.
    first.window.emptyNewTab();
    await first.storage.flush();

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([
      { repo: a, page: "graph", focused: true },
      { repo: b, page: "graph", focused: false }
    ]);
  });

  it("save no Tab closed since as the one to bring back in front while a new tab is (#655)", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const first = session();
    const tabA = await first.window.openRepo(a);
    const tabB = await first.window.openRepo(b);
    first.window.tabs.focus(tabA.id);
    first.window.emptyNewTab();
    const save = vi.spyOn(first.tabStates, "save");

    // A, the repository's Tab last in front, closed with the new tab in front.
    first.window.tabs.close(tabA.id);

    // What the window hands its Tab States: B's Tab alone, none in front.
    expect(save).toHaveBeenLastCalledWith([tabB.content.state], null);
    await first.storage.flush();
    const second = session();
    await second.window.restore();
    expect(second.shown()).toEqual([{ repo: b, page: "graph", focused: true }]);
  });

  it("open one in place of the last Tab closed", async () => {
    const { folder, session } = setUp();
    const { window, shown } = session();
    const tab = await window.openRepo(folder());

    window.tabs.close(tab.id);

    expect(shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);
    expect(window.tabs.list()[0].content.page.shows).toBe(WELCOME);
  });

  it("are left out of what the next session brings back", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const first = session();
    await first.window.openRepo(a);
    first.window.tabs.openNew();
    await first.window.openRepo(b);
    first.window.tabs.openNew();
    await first.storage.flush();

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([
      { repo: a, page: "graph", focused: false },
      { repo: b, page: "graph", focused: true }
    ]);
  });

  it("hand out an empty one: the focused one, else the first idle one, else one opened", async () => {
    const { folder, session } = setUp();
    const { window } = session();
    const repoTab = await window.openRepo(folder());
    const blank = window.tabs.openNew();

    expect(window.emptyNewTab()).toBe(blank);

    // In front of a repository's Tab: the idle new tab comes forward.
    window.tabs.focus(repoTab.id);
    expect(window.emptyNewTab()).toBe(blank);
    expect(window.tabs.focused()).toBe(blank);

    // A clone under way in it: another, opened after the others.
    blank.content.page.working = true;
    const opened = window.emptyNewTab();
    expect(opened).not.toBe(blank);
    expect(window.tabs.list().map((tab) => tab.id)).toEqual([repoTab.id, blank.id, opened.id]);
    expect(window.tabs.focused()).toBe(opened);
  });
});

/** A bare repository (`git clone --bare`) and two worktrees of it. */
const bareWithWorktrees = () => {
  const source = toRepoPath(makeRepo());
  const bare = `${source}-bare.git`;
  git(["clone", "--bare", source, bare], source);
  const [w1, w2] = [`${source}-w1`, `${source}-w2`];
  git(["worktree", "add", w1, "-b", "w1"], bare);
  git(["worktree", "add", w2, "-b", "w2"], bare);
  onTestFinished(() => [w1, w2, bare, source].forEach(rmrf));
  return { bare, w1, w2 };
};

describe("a standalone worktree Tab's tooltip (#516, #613)", () => {
  const l10n = { t: (key: string, ...args: unknown[]) => [key, ...args].join("|") };
  /** The worktrees as the main process lists them: real git. */
  const list = (worktree: string) =>
    loadWorktrees(createRepoGitClients({ gitPath: () => "git" }).gitClientFor(worktree));

  it("names a bare repository by its own folder, as git lists it first, not the worktree it was opened from", async () => {
    const { session } = setUp(gitIdentity);
    const { bare, w1, w2 } = bareWithWorktrees();
    const { window } = session();
    const first = await window.openRepo(window.resolve(w1));
    const alone = await standaloneTab(
      window.openStandalone(window.resolve(w2), first.content.repository)
    );
    let learned = 0;
    const tooltips = createTabTooltips({ list, onLearned: () => (learned += 1) });

    tooltips.tooltip(l10n, alone.content);
    await vi.waitFor(() => expect(learned).toBe(1), { timeout: 10_000 });

    expect(tooltips.tooltip(l10n, alone.content)).toBe(`desktop.tab.worktreeTooltip|${w2}|${bare}`);
    // Only what is shown (the #613 expansion's ruling 1): the Tab's
    // repository, as the recent list names it, stays.
    expect(alone.content.repository).toBe(w1);
    // A repository's Tab's is its worktree alone.
    expect(tooltips.tooltip(l10n, first.content)).toBe(w1);
  });

  it("names its repository as before when listing its worktrees throws at once: a folder gone (#613)", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window } = session();
    const first = await window.openRepo(window.resolve(main));
    const alone = await standaloneTab(
      window.openStandalone(window.resolve(linked), first.content.repository)
    );
    let learned = 0;
    let listed = 0;
    const tooltips = createTabTooltips({
      // As simple-git's client throws when made on a folder not there.
      list: () => {
        listed += 1;
        throw new Error(`cannot use simple-git on a directory that does not exist`);
      },
      onLearned: () => (learned += 1)
    });

    expect(tooltips.tooltip(l10n, alone.content)).toBe(
      `desktop.tab.worktreeTooltip|${linked}|${main}`
    );
    await vi.waitFor(() => expect(learned).toBe(1));

    expect(tooltips.tooltip(l10n, alone.content)).toBe(
      `desktop.tab.worktreeTooltip|${linked}|${main}`
    );
    expect(listed).toBe(1);
  });

  it("names a repository with a main worktree by it, as before", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window } = session();
    const first = await window.openRepo(window.resolve(main));
    const alone = await standaloneTab(
      window.openStandalone(window.resolve(linked), first.content.repository)
    );
    let learned = 0;
    const tooltips = createTabTooltips({ list, onLearned: () => (learned += 1) });

    tooltips.tooltip(l10n, alone.content);
    await vi.waitFor(() => expect(learned).toBe(1), { timeout: 10_000 });

    expect(tooltips.tooltip(l10n, alone.content)).toBe(
      `desktop.tab.worktreeTooltip|${linked}|${main}`
    );
  });
});

describe("the recent list, told of the Tabs as the main process tells it (#608)", () => {
  /** One session's window and recent list; `open` opens a folder as the
   *  main process does (`openAsked`): its Tab's repository goes first. */
  const withRecent = (session: ReturnType<typeof setUp>["session"]) => {
    const { window, repoSource, storage } = session();
    const recent = createRecentRepos({ store: storage.workspace, repoSource });
    onTestFinished(() => recent.dispose());
    const open = async (worktree: string) => {
      const tab = await window.openRepo(window.resolve(worktree));
      recent.opened(tab.content.repository, tab.content.repositoryKey ?? undefined);
      return tab;
    };
    const listed = () => recent.list().map((entry) => entry.path);
    return { window, open, listed, storage };
  };

  it("lists a bare repository once: the worktree of it opened last, across a restart", async () => {
    const { folder, session } = setUp(gitIdentity);
    const { w1, w2 } = bareWithWorktrees();
    const other = folder();

    const first = withRecent(session);
    await first.open(w1);
    await first.open(other);
    await first.open(w2);
    expect(first.listed()).toEqual([w2, other]);
    await first.open(w1);
    expect(first.listed()).toEqual([w1, other]);
    await first.storage.flush();

    const second = withRecent(session);
    await second.open(w2);
    expect(second.listed()).toEqual([w2, other]);
  });

  it("lists a bare repository once when the worktree opened is shown in a standalone Tab", async () => {
    const { session } = setUp(gitIdentity);
    const { w1, w2 } = bareWithWorktrees();
    const { window, open, listed } = withRecent(session);
    const first = await open(w1);
    // Keyed apart from its repository's Tab (#516).
    await window.openStandalone(window.resolve(w2), first.content.repository);

    await open(w2);

    expect(listed()).toEqual([w2]);
  });

  it("is told an earlier version's linked worktree stands for its main worktree as the window spells it", async () => {
    const { folder, session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    // Known under a link's spelling; git spells it by its real path.
    const alias = `${folder()}/main`;
    fs.symlinkSync(main, alias, "junction");
    const { window, repoSource } = session();
    repoSource.addRepo(alias);

    // What the main process asks for it (main.ts's `createRecentRepos`).
    const identity = await recentIdentity(linked, "git", window.resolve);

    expect(identity?.main).toBe(alias);
    expect(identity?.worktrees).toEqual([main, linked]);
  });
});

describe("tabStripEntries", () => {
  it("marks the focused Tab, and a Tab asking only behind another", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const { window } = session();
    for (const repo of [a, b]) await window.openRepo(repo); // eslint-disable-line no-await-in-loop -- in order: the order is what is shown

    const entries = tabStripEntries(
      window.tabs,
      (tab) => `name of ${isRepoTab(tab) ? tab.content.worktree : null}`,
      () => true
    );

    expect(entries.map(({ title, focused, asking }) => ({ title, focused, asking }))).toEqual([
      { title: `name of ${a}`, focused: false, asking: true },
      { title: `name of ${b}`, focused: true, asking: false }
    ]);
  });

  it("tells a new tab apart, and marks it asking behind another (#501)", async () => {
    const { folder, session } = setUp();
    const { window } = session();
    const repoTab = await window.openRepo(folder());
    const blank = window.tabs.openNew();
    window.tabs.focus(repoTab.id);

    const entries = tabStripEntries(
      window.tabs,
      (tab) => (isRepoTab(tab) ? "repo" : "New Tab"),
      (tab) => tab === blank,
      (tab) => (isRepoTab(tab) ? "repo" : "New Tab")
    );

    expect(entries).toEqual([
      {
        id: repoTab.id,
        title: "repo",
        tooltip: "repo",
        focused: true,
        asking: false,
        standalone: false,
        newTab: false,
        settings: false
      },
      {
        id: blank.id,
        title: "New Tab",
        tooltip: "New Tab",
        focused: false,
        asking: true,
        standalone: false,
        newTab: true,
        settings: false
      }
    ]);
  });

  it("tells the settings' Tab apart from a new tab", () => {
    const { session } = setUp();
    const { window } = session();
    window.openSettings();

    const [entry] = tabStripEntries(
      window.tabs,
      () => "Settings",
      () => false
    );

    expect(entry).toMatchObject({ settings: true, newTab: false, standalone: false });
  });
});

// The settings in a Tab of the window, not in a window of their own.
describe("the settings' Tab", () => {
  it("opens after the others, in front, and comes forward rather than open twice", async () => {
    const { folder, session } = setUp();
    const repo = folder();
    const { window, shown, views, revealed } = session();
    const repoTab = await window.openRepo(repo);

    const tab = window.openSettings();
    expect(shown()).toEqual([
      { repo, page: "graph", focused: false },
      { repo: null, page: "settings", focused: true }
    ]);
    expect(views[1].loads).toEqual([tab.id]);

    window.tabs.focus(repoTab.id);
    expect(window.openSettings()).toBe(tab);
    expect(window.tabs.focused()).toBe(tab);
    expect(window.tabs.list()).toHaveLength(2);
    // The window too, from behind another of the app's, each time.
    expect(revealed).toEqual([tab.id, tab.id]);
  });

  it("is no new tab: no repository opens in its place, and New Tab opens another", async () => {
    const { folder, session } = setUp();
    const { window, shown } = session();
    const tab = window.openSettings();
    expect(window.focusedEmptyNewTab()).toBeNull();

    const repo = folder();
    await window.openRepo(repo, { into: tab.id });
    window.emptyNewTab();

    expect(shown()).toEqual([
      { repo: null, page: "settings", focused: false },
      { repo, page: "graph", focused: false },
      { repo: null, page: "new tab", focused: true }
    ]);
  });

  it("does not come back in the next session, the repository's Tab last in front then in front", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder(), folder()];
    const first = session();
    const tabA = await first.window.openRepo(a);
    await first.window.openRepo(b);
    first.window.tabs.focus(tabA.id);
    first.window.openSettings();
    await first.storage.flush();

    const second = session();
    await second.window.restore();

    expect(second.shown()).toEqual([
      { repo: a, page: "graph", focused: true },
      { repo: b, page: "graph", focused: false }
    ]);
  });

  it("gives way to a new tab when it was the last one, its page disposed of", () => {
    const { session } = setUp();
    const { window, shown } = session();
    const tab = window.openSettings();
    const { page } = tab.content;

    window.tabs.close(tab.id);

    expect(page.disposed).toBe(true);
    expect(shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);
  });
});

// A worktree chosen from the menu bar icon's menu.
describe("a worktree opened from a list", () => {
  it("opens a linked one in a standalone worktree Tab, its repository's Tab left as it was, once", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const repositoryTab = await window.openRepo(main);

    const tab = await standaloneTab(window.openListed(linked, main));
    window.tabs.focus(repositoryTab.id);
    const again = [window.openListed(linked, main), window.openListed(linked, main)];

    expect(await Promise.all(again)).toEqual([tab, tab]);
    expect(shown()).toEqual([
      { repo: main, page: "graph", focused: false },
      { repo: linked, page: "graph", focused: true, standalone: true }
    ]);
    // What the recent list is told of it.
    expect(tab.content).toMatchObject({
      repository: main,
      repositoryKey: (await gitIdentity(main))!.key
    });
  });

  it("opens the main one in its repository's Tab, beside a linked one's", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();

    await window.openListed(linked, main);
    await window.openListed(main, main);
    await window.openListed(linked, main);

    expect(shown()).toEqual([
      { repo: linked, page: "graph", focused: true, standalone: true },
      { repo: main, page: "graph", focused: false }
    ]);
  });

  it("brings its repository's Tab forward when that one shows it", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const repositoryTab = await window.openRepo(main);
    await window.switchWorktree(repositoryTab.id, linked);
    window.emptyNewTab();

    expect(await window.openListed(linked, main)).toBe(repositoryTab);

    expect(shown()).toEqual([
      { repo: linked, page: "graph", focused: true },
      { repo: null, page: "new tab", focused: false }
    ]);
  });

  it("takes the place of the empty new tab in front, and is kept as standalone", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    await first.window.restore();
    const [blank] = first.window.tabs.list();

    const opening = first.window.openListed(linked, main, { into: blank.id });
    // Asked to open into it: not empty meanwhile (#502).
    expect(first.window.focusedEmptyNewTab()).toBeNull();
    const tab = await standaloneTab(opening);

    expect(tab.id).toBe(blank.id);
    expect(tab.content.page).toMatchObject({ shows: linked, standalone: true });
    const kept = [{ repo: linked, page: "graph", focused: true, standalone: true }];
    expect(first.shown()).toEqual(kept);
    // Its repository opens beside it, not in it.
    await first.window.openRepo(main);
    expect(first.window.tabs.list()).toHaveLength(2);
    await first.storage.flush();

    const second = session();
    await second.window.restore();
    expect(second.shown()).toEqual([
      { ...kept[0], focused: false },
      { repo: main, page: "graph", focused: true }
    ]);
  });

  it("closes the empty new tab in front when a Tab shows it already", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const tab = await standaloneTab(window.openListed(linked, main));
    const blank = window.emptyNewTab();

    expect(await window.openListed(linked, main, { into: blank.id })).toBe(tab);

    expect(shown()).toEqual([{ repo: linked, page: "graph", focused: true, standalone: true }]);
  });

  it("stays behind once the user has left the new tab it opens into", async () => {
    const { folder, session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const other = folder();
    const otherTab = await window.openRepo(other);
    const blank = window.emptyNewTab();

    const opening = window.openListed(linked, main, { into: blank.id });
    window.tabs.focus(otherTab.id);
    await opening;

    expect(shown()).toEqual([
      { repo: other, page: "graph", focused: true },
      { repo: linked, page: "graph", focused: false, standalone: true }
    ]);
  });
});

// #590: what a Tab is, and what it is on, kept in one place each; and a Tab
// changed all at once or not at all.
describe("a Tab changed all or nothing", () => {
  it("leaves a new tab as it was when the graph of the repository opened from it cannot be made, and opens it there later", async () => {
    const { folder, session } = setUp();
    const repo = folder();
    const { window, shown, failPages } = session();
    await window.restore();
    const [blank] = window.tabs.list();
    const welcome = blank.content.page;

    failPages(true);
    await expect(window.openRepo(repo, { into: blank.id })).rejects.toThrow(/cannot make/);

    expect(blank.repo).toBeNull();
    expect(blank.content.page).toBe(welcome);
    expect(welcome.disposed).toBe(false);
    expect(shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);

    failPages(false);
    expect(await window.openRepo(repo, { into: blank.id })).toBe(blank);
    expect(welcome.disposed).toBe(true);
    expect(shown()).toEqual([{ repo, page: "graph", focused: true }]);
  });

  it("leaves a Tab on its worktree when the graph of the one it switches to cannot be made, and switches later", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown, failPages } = session();
    const tab = await window.openRepo(main);
    const page = tab.content.page;

    failPages(true);
    await expect(window.switchWorktree(tab.id, linked)).rejects.toThrow(/cannot make/);

    expect(tab.content.page).toBe(page);
    expect(page.disposed).toBe(false);
    expect(tab.content.worktree).toBe(main);
    expect(tab.content.state.getLastActiveRepo()).toBe(main);
    expect(tab.content.view.loads).toEqual([tab.id]);

    failPages(false);
    expect(await window.switchWorktree(tab.id, linked)).toBe("switched");
    expect(page.disposed).toBe(true);
    expect(shown()).toEqual([{ repo: linked, page: "graph", focused: true }]);
  });

  it("opens a new tab when bringing the Tabs back fails on the way, the stored list kept for the next session", async () => {
    /** Git fails, while set. */
    const failing = { git: false };
    const { folder, session } = setUp((target) =>
      failing.git ? Promise.reject(new Error("git broke")) : folderIdentity(target)
    );
    const repo = folder();
    const first = session();
    await first.window.openRepo(repo);
    await first.storage.flush();

    failing.git = true;
    const second = session();
    await expect(second.window.restore()).rejects.toThrow(/git broke/);

    // The window is never empty…
    expect(second.shown()).toEqual([{ repo: null, page: "new tab", focused: true }]);
    await second.storage.flush();
    second.window.tabs.disposeAll();

    // …and what it could not bring back is not forgotten.
    failing.git = false;
    const third = session();
    await third.window.restore();
    expect(third.shown()).toEqual([{ repo, page: "graph", focused: true }]);
  });

  it("opens a repository in a Tab of its own when the Tab it would switch closed while the user was asked, never handing back a closed Tab", async () => {
    const { session, repoWithWorktree, holdLeave, heldAnswers } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const tab = await window.openRepo(main);
    tab.content.page.working = true;
    holdLeave();

    const opening = window.openRepo(linked);
    await expect.poll(() => heldAnswers.length).toBe(1);
    // Closed meanwhile, as removing a worktree closes a Tab (#510).
    window.tabs.close(tab.id);
    heldAnswers[0](true);
    const opened = await opening;

    expect(opened).not.toBe(tab);
    expect(window.tabs.list()).toContain(opened);
    expect(opened.content.page).toMatchObject({ graph: true, shows: linked, disposed: false });
    expect(shown()).toEqual([
      { repo: null, page: "new tab", focused: false },
      { repo: linked, page: "graph", focused: true }
    ]);
  });

  it("says why a Tab did not switch: no such Tab, or a new tab, is gone", async () => {
    const { folder, session } = setUp();
    const { window } = session();
    const tab = await window.openRepo(folder());
    const blank = window.tabs.openNew();

    expect(await window.switchWorktree(blank.id, folder())).toBe("gone");
    window.tabs.close(tab.id);
    expect(await window.switchWorktree(tab.id, folder())).toBe("gone");
  });

  it("tells the focused new tab empty only while nothing is under way in it and no repository is asked to open into it", async () => {
    const { folder, session } = setUp();
    const { window } = session();
    await window.restore();
    const [blank] = window.tabs.list();
    expect(window.focusedEmptyNewTab()).toBe(blank);

    const asked = window.ask(blank.id);
    expect(window.focusedEmptyNewTab()).toBeNull();
    asked.drop();
    expect(window.focusedEmptyNewTab()).toBe(blank);

    blank.content.page.working = true;
    expect(window.focusedEmptyNewTab()).toBeNull();
    blank.content.page.working = false;

    await window.openRepo(folder());
    expect(window.focusedEmptyNewTab()).toBeNull();
  });

  it("keeps a Tab's repository and whether it is standalone where they persist, for the next session alike", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const first = session();
    const tab = await first.window.openRepo(main);
    const standalone = await standaloneTab(first.window.openStandalone(linked, main));
    await first.storage.flush();

    const second = session();
    await second.window.restore();
    const [back, backStandalone] = second.repoTabs();

    expect([tab.content.standalone, standalone.content.standalone]).toEqual([false, true]);
    expect([back.content.standalone, backStandalone.content.standalone]).toEqual([false, true]);
    expect([back.content.repository, backStandalone.content.repository]).toEqual([main, main]);
  });
});

// #607: what the Welcome page's Forget leaves on the recent list — the
// repository of a Tab open, or of one a restore is bringing back.
// #610: a Tab is told whether a worktree is one of its repository's to show
// now — listed by it, neither bare nor prunable, there, the top of a working
// tree, and its repository's — before it shows it, whoever asks.
describe("the checks before a Tab shows a worktree", () => {
  /** `folder` replaced by another repository, its working tree's top there. */
  const replaceWithRepository = (folder: string) => {
    const other = toRepoPath(makeRepo());
    rmrf(folder);
    fs.renameSync(other, folder);
  };

  it("refuses to switch a Tab to a worktree that is another repository's now, no working tree, or gone, the Tab left where it was", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, shown } = session();
    const tab = await window.openRepo(main);
    const page = tab.content.page;

    replaceWithRepository(linked);
    expect(await window.switchWorktree(tab.id, linked)).toEqual({ unusable: "otherRepository" });
    // Locked, git never marks it prunable: a plain folder in its place, then none.
    rmrf(linked);
    git(["worktree", "lock", linked], main);
    fs.mkdirSync(linked);
    expect(await window.switchWorktree(tab.id, linked)).toEqual({ unusable: "notWorkingTree" });
    rmrf(linked);
    expect(await window.switchWorktree(tab.id, linked)).toEqual({ unusable: "missing" });

    expect(shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
    expect(tab.content.page).toBe(page);
    expect(page.disposed).toBe(false);
    expect(tab.content.state.getLastActiveRepo()).toBe(main);
  });

  it("opens a folder git says is another repository's now in that repository's Tab, the Tab that showed it keeping its own", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window } = session();
    const tab = await window.openRepo(main);
    await window.switchWorktree(tab.id, linked);
    const key = tab.repo;

    replaceWithRepository(linked);
    const opened = await window.openRepo(linked);

    expect(opened).not.toBe(tab);
    expect(opened.repo).toBe((await identifyRepository(linked, "git"))!.key);
    expect(opened.content).toMatchObject({ worktree: linked, repository: linked });
    expect(tab.repo).toBe(key);
    expect(tab.content.repository).toBe(main);
    expect(window.tabs.list()).toHaveLength(2);
  });

  it("switches a Tab to another worktree of its repository once the one it shows was deleted", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window, logged } = session();
    const tab = await window.openRepo(linked);

    rmrf(linked);

    expect(await window.switchWorktree(tab.id, main)).toBe("switched");
    expect(tab.content.worktree).toBe(main);
    expect(logged.filter((line) => line.includes("not a worktree to show"))).toEqual([]);
  });

  it("refuses to switch a Tab to a working tree of its repository moved by hand, which git does not list", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const moved = `${linked}-moved`;
    onTestFinished(() => rmrf(moved));
    const { window, shown } = session();
    const tab = await window.openRepo(main);

    fs.renameSync(linked, moved);

    expect(await window.switchWorktree(tab.id, moved)).toEqual({ unusable: "notListed" });
    expect(await window.openStandalone(moved, main)).toEqual({ unusable: "notListed" });
    expect(shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
  });

  it("opens a folder git says is another repository's now apart from the standalone Tab that showed it, which keeps its key and repository", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window } = session();
    const repositoryTab = await window.openRepo(main);
    const standalone = await standaloneTab(window.openStandalone(linked, main));
    // Still its repository's: the standalone Tab showing it is the one.
    expect(await window.openRepo(linked)).toBe(standalone);

    replaceWithRepository(linked);
    const opened = await window.openRepo(linked);

    expect([opened === standalone, opened === repositoryTab]).toEqual([false, false]);
    expect(opened.repo).toBe((await identifyRepository(linked, "git"))!.key);
    expect(standalone.repo).toBe(`standalone:${linked}`);
    expect(standalone.content).toMatchObject({ repository: main, standalone: true });
    expect(repositoryTab.content).toMatchObject({ worktree: main, repository: main });
  });

  it.each([
    // A folder on a share gone away, or a git that slow: nothing answers in time.
    ["never tells", () => new Promise<never>(() => {})],
    ["fails to tell", () => Promise.reject(new Error("git failed"))]
  ] as const)(
    "switches a Tab, and settles the opens after it, when the disk or git %s whether the worktree is one to show: nothing tells it is not one",
    async (_how, check) => {
      let asked!: () => void;
      const askedOnce = new Promise<void>((resolve) => {
        asked = resolve;
      });
      const { folder, session } = setUp(folderIdentity, diskUnusable, () => {
        asked();
        return check();
      });
      const [repo, slow, other] = [folder(), folder(), folder()];
      const { window, shown, logged } = session();
      const tab = await window.openRepo(repo);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });

      const switching = window.switchWorktree(tab.id, slow);
      const opening = window.openRepo(other);
      await askedOnce;
      await vi.advanceTimersByTimeAsync(5000);

      expect(await switching).toBe("switched");
      expect(tab.content.worktree).toBe(slow);
      expect((await opening).content.worktree).toBe(other);
      expect(shown().map((one) => one.repo)).toEqual([slow, other]);
      expect(logged).toContain(
        `tabs: git cannot tell now whether ${slow} is a worktree to show, taken as one`
      );
      expect(logged.filter((line) => line.includes("is not a worktree to show now"))).toEqual([]);
    }
  );

  it("refuses to switch a Tab to a worktree of the repository a folder it shows belongs to now, by its own repository's key, and switches it to its own", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window } = session();
    const tab = await window.openRepo(main);
    await window.switchWorktree(tab.id, linked);

    // What the Tab shows is another repository's now, with a worktree of its own.
    replaceWithRepository(linked);
    const otherLinked = `${linked}-2`;
    git(["worktree", "add", otherLinked, "-b", "two"], linked);
    onTestFinished(() => rmrf(otherLinked));

    expect(await window.switchWorktree(tab.id, otherLinked)).toEqual({
      unusable: "otherRepository"
    });
    expect(tab.content.worktree).toBe(linked);
    expect(await window.switchWorktree(tab.id, main)).toBe("switched");
    expect(tab.content.worktree).toBe(main);
  });

  it("switches the Tab of the repository a folder is now back to it, and opens it standalone, apart from the Tab of another repository still showing it", async () => {
    const { session, repoWithWorktree } = setUp(gitIdentity);
    const { main, linked } = repoWithWorktree();
    const { window } = session();
    const tab = await window.openRepo(main);
    await window.switchWorktree(tab.id, linked);
    replaceWithRepository(linked);
    const otherLinked = `${linked}-2`;
    git(["worktree", "add", otherLinked, "-b", "two"], linked);
    onTestFinished(() => rmrf(otherLinked));
    const itsTab = await window.openRepo(linked);
    expect(itsTab).not.toBe(tab);

    expect(await window.switchWorktree(itsTab.id, otherLinked)).toBe("switched");
    expect(await window.switchWorktree(itsTab.id, linked)).toBe("switched");
    expect(itsTab.content.worktree).toBe(linked);
    await window.switchWorktree(itsTab.id, otherLinked);
    const alone = await window.openStandalone(linked, itsTab.content.repository);

    expect(alone).not.toBe(tab);
    expect(alone).toMatchObject({ content: { worktree: linked, standalone: true } });
    // The Tab of the repository it was keeps showing it, as it was.
    expect(tab.content).toMatchObject({ worktree: linked, repository: main });
  });

  it("opens a bare repository's new worktree standalone once the worktree its Tabs name the repository by was removed", async () => {
    const { session } = setUp(gitIdentity);
    const { bare, w1, w2 } = bareWithWorktrees();
    const { window, shown } = session();
    const first = await window.openRepo(window.resolve(w1));
    const repository = first.content.repository;
    await standaloneTab(window.openStandalone(window.resolve(w2), repository));
    expect(await window.close(first.id)).toBe(true);

    git(["worktree", "remove", w1], bare);
    const w3 = `${w1}-3`;
    git(["worktree", "add", w3, "-b", "w3"], bare);
    onTestFinished(() => rmrf(w3));
    const opened = await window.openStandalone(window.resolve(w3), repository);

    expect(isRefusal(opened)).toBe(false);
    expect(shown().map((one) => one.repo)).toEqual([window.resolve(w2), window.resolve(w3)]);
  });

  /** A worktree of `main` that is not one to show now, for `why`. */
  const spoiled = {
    prunable: (_main: string, linked: string) => rmrf(linked),
    missing: (main: string, linked: string) => {
      git(["worktree", "lock", linked], main);
      rmrf(linked);
    },
    notWorkingTree: (main: string, linked: string) => {
      git(["worktree", "lock", linked], main);
      rmrf(linked);
      fs.mkdirSync(linked);
    },
    otherRepository: (_main: string, linked: string) => replaceWithRepository(linked)
  } as const;

  for (const why of Object.keys(spoiled) as (keyof typeof spoiled)[]) {
    it(`refuses a worktree that is ${why} alike, switched to or opened in a Tab of its own`, async () => {
      const { session, repoWithWorktree } = setUp(gitIdentity);
      const { main, linked } = repoWithWorktree();
      const { window, shown } = session();
      const tab = await window.openRepo(main);

      spoiled[why](main, linked);

      expect(await window.switchWorktree(tab.id, linked)).toEqual({ unusable: why });
      expect(await window.openStandalone(linked, main)).toEqual({ unusable: why });
      expect(shown()).toEqual([{ repo: main, page: "graph", focused: true }]);
    });
  }

  it("refuses a bare repository's folder alike, switched to or opened in a Tab of its own", async () => {
    const { session, folder } = setUp(gitIdentity);
    const seed = toRepoPath(makeRepo());
    const bare = `${folder()}/project.git`;
    git(["clone", "-q", "--bare", seed, bare], seed);
    const linked = `${bare}-linked`;
    git(["--git-dir", bare, "worktree", "add", "-q", linked, "main"], seed);
    onTestFinished(() => [linked, seed].forEach(rmrf));
    const { window, shown } = session();
    const tab = await window.openRepo(linked);

    expect(await window.switchWorktree(tab.id, bare)).toEqual({ unusable: "bare" });
    expect(await window.openStandalone(bare, tab.content.repository)).toEqual({ unusable: "bare" });
    expect(shown()).toEqual([{ repo: linked, page: "graph", focused: true }]);
  });
});

describe("forgetting a repository a Tab is on", () => {
  it("keeps one a Tab is being brought back on while git is asked, and shows its graph after", async () => {
    /** Git's answers, held while set until `answer`. */
    const answers = { holding: false };
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let asked!: () => void;
    const askedOnce = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const { folder, session } = setUp(async (target) => {
      if (answers.holding) {
        asked();
        await answered;
      }
      return folderIdentity(target);
    });
    const repo = folder();
    const first = session();
    await first.window.openRepo(repo);
    const firstRecent = createRecentRepos({
      store: first.storage.workspace,
      repoSource: first.repoSource
    });
    firstRecent.opened(repo);
    firstRecent.dispose();
    await first.storage.flush();

    answers.holding = true;
    const second = session();
    const recent = createRecentRepos({
      store: second.storage.workspace,
      repoSource: second.repoSource
    });
    onTestFinished(() => recent.dispose());
    const restoring = second.window.restore();
    await askedOnce;

    // Forget, from a Welcome page, while the Tab waits on git.
    const forgetting = forgetUnlessHeld(recent, repo, second.window.holds, {
      log: (line) => second.logged.push(line)
    });
    expect(recent.list().map((entry) => entry.path)).toEqual([repo]);
    answer();
    await restoring;
    await forgetting;

    expect(Object.keys(second.repoSource.getRepos())).toContain(repo);
    expect(recent.list().map((entry) => entry.path)).toEqual([repo]);
    expect(second.logged).toContain(`recent: ${repo} is open in a Tab, kept on the list`);
    expect(second.shown()).toEqual([{ repo, page: "graph", focused: true }]);
  });

  for (const [how, stored] of [
    [
      "stored by its path",
      (linked: string) => ({ tabs: [{ repo: linked, worktree: linked }], active: 0 })
    ],
    ["listed as before #506", (linked: string) => ({ repos: [linked], active: 0 })]
  ] as const) {
    it(`keeps the repository git names for a linked worktree's Tab ${how}, forgotten while git is asked`, async () => {
      const gate = { holding: false };
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      let asked!: () => void;
      const askedOnce = new Promise<void>((resolve) => {
        asked = resolve;
      });
      const { userData, session, repoWithWorktree } = setUp(async (target) => {
        if (gate.holding) {
          asked();
          await answered;
        }
        return gitIdentity(target);
      });
      const { main, linked } = repoWithWorktree();
      fs.writeFileSync(
        path.join(userData, "state.json"),
        JSON.stringify({ "workspace:openTabs": stored(linked) })
      );
      gate.holding = true;
      const { window, repoSource, storage, logged, repoTabs } = session();
      // The recent list names its repository: opened before, or the list of
      // a version before #506 mapped to it.
      repoSource.addRepo(main);
      const recent = createRecentRepos({ store: storage.workspace, repoSource });
      onTestFinished(() => recent.dispose());
      recent.opened(main);
      const restoring = window.restore();
      await askedOnce;

      const forgetting = forgetUnlessHeld(recent, main, window.holds, {
        log: (line) => logged.push(line)
      });
      answer();
      await restoring;
      await forgetting;

      expect(repoTabs().map((tab) => tab.content.repository)).toEqual([main]);
      expect(recent.list().map((entry) => entry.path)).toEqual([main]);
      expect(Object.keys(repoSource.getRepos())).toContain(main);
      expect(logged).toContain(`recent: ${main} is open in a Tab, kept on the list`);
    });
  }

  it("keeps one a Tab is open on, and forgets one no Tab is on", async () => {
    const { folder, session } = setUp();
    const [open, closed] = [folder(), folder()];
    const { window, repoSource, storage, logged } = session();
    await window.openRepo(open);
    repoSource.addRepo(closed);
    const recent = createRecentRepos({ store: storage.workspace, repoSource });
    onTestFinished(() => recent.dispose());
    recent.opened(closed);
    recent.opened(open);
    const logger = { log: (line: string) => logged.push(line) };

    await forgetUnlessHeld(recent, open, window.holds, logger);
    await forgetUnlessHeld(recent, closed, window.holds, logger);

    expect(recent.list().map((entry) => entry.path)).toEqual([open]);
    expect(Object.keys(repoSource.getRepos())).toEqual([open]);
    expect(logged).toContain(`recent: forgetting ${closed}`);
  });
});

describe("layoutTabViews", () => {
  it("puts every view below the strip at the window's size, the focused one alone in the window", () => {
    expect(layoutTabViews(["a", "b"], "b", [800, 600], 35)).toEqual([
      { tab: "a", bounds: { x: 0, y: 35, width: 800, height: 565 }, inWindow: false },
      { tab: "b", bounds: { x: 0, y: 35, width: 800, height: 565 }, inWindow: true }
    ]);
    expect(layoutTabViews(["a"], null, [800, 20], 35)[0]).toMatchObject({
      bounds: { height: 0 },
      inWindow: false
    });
  });
});
