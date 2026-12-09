import * as cp from "node:child_process";
import * as fs from "node:fs";

import { describe, expect, it, onTestFinished } from "vitest";

import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import { identifyRepository } from "@ging/core/extension/repoWorktrees";
import { createWorktreeRemoval } from "@ging/core/extension/worktreeRemoval";
import { ExtensionState } from "@ging/core/extensionState";
import type { Prompts } from "@ging/core/host/ports";
import { TabStates } from "@ging/core/tabStates";
import { createDesktopRepoSource } from "@ging/desktop/ports/repoSource";
import { openDesktopStorage } from "@ging/desktop/ports/storage";
import { createTabWindow, isRepoTab, type TabRepoIdentity } from "@ging/desktop/tabWindow";
import { createWorktreeRemover } from "@ging/desktop/worktreeRemoval";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// Removing a worktree from a repository's Tab (#510): the window's Tabs as the
// main process runs them, with the views and pages faked; core's removal, real
// git and the disk real. What a page was asked, and whether it still watched
// its folder when git ran, is what each fake page records.

type FakeView = { loads: number[] };
type FakePage = {
  graph: boolean;
  shows: string;
  /** Its folder is watched: until it is disposed of. */
  watching: boolean;
  disposed: boolean;
  /** A prompt of its waits for an answer, as a test sets it. */
  asking: boolean;
  /** Its graph and side views were told to read the repository again. */
  refreshes: number;
  /** Throws once disposed of, as a part of an instance's disposal may. */
  throwsOnDispose: boolean;
  busy(): boolean;
  dispose(): void;
};

/** Does nothing. */
const nothing = () => {};

const gitIdentity = async (folder: string): Promise<TabRepoIdentity | null> => {
  const identity = await identifyRepository(folder, "git");
  return identity === null ? null : { key: identity.key, main: identity.main };
};

/** The worktree paths git lists for `main`. */
function worktreePaths(main: string): string[] {
  return cp
    .execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: main, stdio: "pipe" })
    .toString()
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

function setUp() {
  const userData = makeTempDir("ging-worktree-removal-");
  const main = toRepoPath(makeRepo());
  const linked = `${main}-linked`;
  git(["worktree", "add", linked, "-b", "linked"], main);
  onTestFinished(() => [userData, linked, main].forEach(rmrf));

  const storage = openDesktopStorage(userData);
  const repoSource = createDesktopRepoSource(new ExtensionState(storage), { gitPath: () => "git" });
  const logged: string[] = [];
  /** Every page made, in order. */
  const pages: FakePage[] = [];
  /** What each page was asked or told: by the worktree it shows. */
  const asked: { page: string; kind: "choose" | "showError"; message: string; detail?: string }[] =
    [];
  /** The labels the questions are answered with, in order; undefined
   *  dismisses. */
  const replies: (string | undefined)[] = [];
  /** Whether the page that showed the worktree still watched it, each time
   *  `git worktree remove` ran. */
  const watchedWhenGitRan: boolean[] = [];
  /** Run as each question is asked, before it is answered. */
  let onAsk: () => void = nothing;

  const window = createTabWindow<FakeView, FakePage>({
    tabStates: new TabStates(storage),
    repoSource,
    logger: {
      log: (line) => logged.push(line),
      logError: (line) => logged.push(`ERROR ${line}`)
    },
    identify: gitIdentity,
    confirmLeave: async () => true,
    makeView: () => ({ loads: [] }),
    graphPage: (_view, shows) => {
      const page: FakePage = {
        graph: true,
        shows,
        watching: true,
        disposed: false,
        asking: false,
        refreshes: 0,
        throwsOnDispose: false,
        busy: () => page.asking,
        dispose: () => {
          page.watching = false;
          page.disposed = true;
          if (page.throwsOnDispose) throw new Error("a part of it failed");
        }
      };
      pages.push(page);
      return page;
    },
    noticePage: () => {
      throw new Error("no notice is shown here");
    },
    welcomePage: () => {
      throw new Error("no new tab is opened here");
    },
    load: (view, id) => view.loads.push(id),
    disposeView: () => {},
    reveal: () => {},
    onChange: () => {}
  });

  const promptsOf = (page: FakePage): Pick<Prompts, "choose" | "showError"> => ({
    choose: async (message, { detail, actions }) => {
      asked.push({ page: page.shows, kind: "choose", message, detail });
      onAsk();
      const label = replies.shift();
      return actions.find((action) => action.label === label)?.value;
    },
    showError: async (message) => {
      asked.push({ page: page.shows, kind: "showError", message });
      return undefined;
    }
  });

  const clients = createRepoGitClients({ gitPath: () => "git" });
  const removal = createWorktreeRemoval({
    l10n: { t: (key: string, ...args: unknown[]) => [key, ...args].join("|") },
    gitClientFor: (repo) => {
      const client = clients.gitClientFor(repo);
      const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
      (client as unknown as { raw: (args: string[]) => Promise<string> }).raw = (args) => {
        if (args[0] === "worktree" && args[1] === "remove") {
          watchedWhenGitRan.push(pages.some((page) => page.shows === linked && page.watching));
        }
        return raw(args);
      };
      return client;
    }
  });
  const remover = createWorktreeRemover<FakeView, FakePage>({
    window: () => window,
    removal,
    promptsOf: (tab) => promptsOf(tab.content.page),
    asking: (tab) => tab.content.page.asking,
    refresh: (tab) => void tab.content.page.refreshes++,
    reveal: () => {},
    l10n: { t: (key: string, ...args: unknown[]) => [key, ...args].join("|") },
    logger: {
      log: (line) => logged.push(line),
      logError: (line) => logged.push(`ERROR ${line}`)
    }
  });
  const shown = () =>
    window.tabs.list().map((tab) => ({
      shows: isRepoTab(tab) ? tab.content.worktree : null,
      focused: tab === window.tabs.focused(),
      standalone: isRepoTab(tab) && tab.content.standalone
    }));
  return {
    main,
    linked,
    window,
    remover,
    pages,
    asked,
    logged,
    shown,
    watchedWhenGitRan,
    answer: (...labels: (string | undefined)[]) => replies.push(...labels),
    onAsk: (run: () => void) => {
      onAsk = run;
    }
  };
}

const signal = () => new AbortController().signal;

describe("removing a worktree from a repository's Tab", () => {
  it("removes the Tab's own linked worktree, going back to the main worktree first", async () => {
    const { main, linked, window, remover, asked, shown, pages, watchedWhenGitRan, answer } =
      setUp();
    const tab = await window.openRepo(linked);
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, main, signal())).toBe("removed");

    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.existsSync(linked)).toBe(false);
    expect(asked).toEqual([
      {
        page: linked,
        kind: "choose",
        message: `worktree.remove.confirm|${linked}`,
        detail: ["worktree.remove.confirmDetail", "worktree.remove.switchBack"].join("\n")
      }
    ]);
    expect(watchedWhenGitRan).toEqual([false]);
    // The main worktree's page lists the worktrees again.
    expect(pages.find((page) => page.shows === main)?.refreshes).toBeGreaterThan(0);
  });

  it("removes a clean worktree open in a standalone Tab, closing that Tab first, as the question says", async () => {
    const { main, linked, window, remover, asked, shown, watchedWhenGitRan, answer } = setUp();
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, main, signal())).toBe("removed");

    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.existsSync(linked)).toBe(false);
    expect(asked).toEqual([
      expect.objectContaining({
        page: main,
        detail: ["worktree.remove.confirmDetail", "worktree.remove.closeTab"].join("\n")
      })
    ]);
    expect(watchedWhenGitRan).toEqual([false]);
  });

  it("opens the standalone Tab it closed again in the background, after the others, when the worktree stays, saying why where it was asked", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const other = toRepoPath(makeRepo());
    onTestFinished(() => rmrf(other));
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    await window.openRepo(other);
    window.tabs.focus(tab.id);
    // Locked once asked: git refuses it, and the worktree stays.
    onAsk(() => git(["worktree", "lock", linked], main));
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, main, signal())).toBe("failed");
    // Opened in turn, as the Tabs' opens are: settled once this one is,
    // which — the Tab already there — focuses nothing either.
    await window.openStandalone(linked, main, { background: true });

    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: other, focused: false, standalone: false },
      { shows: linked, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
    expect(asked.at(-1)).toMatchObject({
      page: main,
      kind: "showError",
      message: expect.stringMatching(`^worktree.remove.failed\\|${linked}`)
    });
  });

  it("keeps the repository's Tab on the main worktree when the worktree it left stays, saying why there", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const tab = await window.openRepo(linked);
    onAsk(() => git(["worktree", "lock", linked], main));
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, main, signal())).toBe("failed");

    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(asked.at(-1)).toMatchObject({ page: main, kind: "showError" });
  });

  it("removes nothing, saying why in the Tab that asked, while the main worktree it would go back to is open in another Tab", async () => {
    const { main, linked, window, remover, asked, shown } = setUp();
    const tab = await window.openRepo(linked);
    await window.openStandalone(main, main);
    window.tabs.focus(tab.id);

    expect(await remover.remove(tab.id, linked, main, signal())).toBeNull();

    expect(asked).toEqual([
      {
        page: linked,
        kind: "showError",
        message: "desktop.worktree.cannotRemove.mainElsewhere"
      }
    ]);
    expect(shown()).toEqual([
      { shows: linked, focused: true, standalone: false },
      { shows: main, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
    expect(fs.existsSync(linked)).toBe(true);
  });

  it("removes nothing, saying why, when the main worktree is opened in another Tab while the user is asked", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const tab = await window.openRepo(linked);
    onAsk(() => void window.openStandalone(main, main, { background: true }));
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, main, signal())).toBe("cancelled");

    expect(asked.map(({ kind, message }) => [kind, message])).toEqual([
      ["choose", `worktree.remove.confirm|${linked}`],
      ["showError", "desktop.worktree.cannotRemove.mainElsewhere"]
    ]);
    expect(shown()).toEqual([
      { shows: linked, focused: true, standalone: false },
      { shows: main, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("stops what watched the worktree before git runs, even when disposing of what showed it throws", async () => {
    const { main, linked, window, remover, pages, logged, watchedWhenGitRan, answer } = setUp();
    // Its own worktree, and — once it is back — one in a standalone Tab.
    const tab = await window.openRepo(linked);
    pages.at(-1)!.throwsOnDispose = true;
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, main, signal())).toBe("removed");
    expect(watchedWhenGitRan).toEqual([false]);

    git(["worktree", "add", linked, "linked"], main);
    await window.openStandalone(linked, main);
    pages.at(-1)!.throwsOnDispose = true;
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, main, signal())).toBe("removed");
    expect(watchedWhenGitRan).toEqual([false, false]);
    expect(worktreePaths(main)).toEqual([main]);
    expect(logged.filter((line) => line.includes("a part of it failed"))).toHaveLength(2);
  });

  it("removes nothing, asking nothing, while the Tab showing the worktree waits for an answer", async () => {
    const { main, linked, window, remover, asked, pages } = setUp();
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    pages.at(-1)!.asking = true;

    expect(await remover.remove(tab.id, linked, main, signal())).toBeNull();

    expect(asked).toEqual([]);
    expect(window.tabs.list()).toHaveLength(2);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });
});
