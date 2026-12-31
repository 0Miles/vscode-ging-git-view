import * as fs from "node:fs";
import path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { storedWorktreeUnusable } from "@ging/core/extension/repoWorktrees";
import { ExtensionState } from "@ging/core/extensionState";
import { TabStates } from "@ging/core/tabStates";
import { handleLaterLaunches, type LaunchingApp, tabTook } from "@ging/desktop/laterLaunches";
import type { LaunchCommandLine, LaunchRuntime } from "@ging/desktop/launchArgs";
import { createDesktopRepoSource } from "@ging/desktop/ports/repoSource";
import { openDesktopStorage } from "@ging/desktop/ports/storage";
import { createTabWindow, isRepoTab, type TabRepoIdentity } from "@ging/desktop/tabWindow";

import { makeTempDir, rmrf } from "@ging/core/tests/helpers";

// The launches after this one as the main process takes them (#539, #595),
// with Electron's `app` faked: its `second-instance` and `activate` events are
// fired by the test, and what it is asked to `relaunch` with is recorded.

const EXE = path.resolve("/opt/ging/ging");
const HERE = path.resolve("/home/me/here");
/** The repository the quitting process itself was started on. */
const OWN_REPO = path.resolve("/home/me/here/own");
const ELSEWHERE = path.resolve("/home/me/elsewhere");
/** The repository a later launch names, from its own working directory. */
const OTHER_REPO = path.resolve("/home/me/elsewhere/other");

const PACKAGED: LaunchRuntime = { defaultApp: false };

/** A later launch, as it forwards its command line through the lock. */
const otherLaunch: LaunchCommandLine = {
  argv: [EXE, "--repo", "other"],
  workingDirectory: ELSEWHERE
};

type Relaunch = { args?: string[] } | undefined;

function fakeApp() {
  const secondInstance: ((...args: [unknown, string[], string, unknown]) => void)[] = [];
  const activate: (() => void)[] = [];
  const relaunches: Relaunch[] = [];
  const app: LaunchingApp = {
    on: (event: string, listener: (...args: never[]) => void) => {
      if (event === "second-instance") secondInstance.push(listener as never);
      if (event === "activate") activate.push(listener as never);
      return app;
    },
    relaunch: (options) => {
      relaunches.push(options);
    }
  };
  return {
    app,
    relaunches,
    /** A later launch hands its data to this one. */
    secondInstance: (data: unknown) => {
      for (const l of secondInstance) l({}, [EXE, "--something", "else"], HERE, data);
    },
    /** macOS: `open -a`, or a click on the Dock icon. */
    activate: () => {
      for (const l of activate) l();
    }
  };
}

/** A promise settled when the test says so. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const settle = () => new Promise<void>((r) => setImmediate(r));

function setUp({
  thisLaunch = { argv: [EXE, "--repo", OWN_REPO], workingDirectory: HERE },
  runtime = PACKAGED,
  open = () => Promise.resolve(true)
}: {
  thisLaunch?: LaunchCommandLine;
  runtime?: LaunchRuntime;
  open?: (data: unknown) => Promise<boolean>;
} = {}) {
  const fake = fakeApp();
  const opened: unknown[] = [];
  /** How often `activate` was handed on (`activated`). */
  const activations = { count: 0 };
  const launches = handleLaterLaunches({
    app: fake.app,
    runtime,
    thisLaunch,
    logger: { log: () => {} },
    open: (data) => {
      opened.push(data);
      return open(data);
    },
    activated: () => {
      activations.count++;
    }
  });
  return { ...fake, launches, opened, activations };
}

describe("a later launch while the app runs", () => {
  it("is opened, and not started again when the app quits", async () => {
    const t = setUp();
    t.secondInstance(otherLaunch);
    await settle();
    expect(t.opened).toEqual([otherLaunch]);
    t.launches.quitBegan();
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([]);
  });
});

describe("a later launch while the app is quitting (#539)", () => {
  it("is not opened, and is started again with its own command line once quit", () => {
    const t = setUp();
    t.launches.quitBegan();
    t.secondInstance(otherLaunch);
    expect(t.opened).toEqual([]);
    expect(t.relaunches).toEqual([]);
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: ["--repo", OTHER_REPO] }]);
  });

  it("is started again at once when it comes after everything is written out", () => {
    const t = setUp();
    t.launches.quitBegan();
    t.launches.quitEnded();
    t.secondInstance(otherLaunch);
    expect(t.relaunches).toEqual([{ args: ["--repo", OTHER_REPO] }]);
  });
});

// macOS: a launch of the running app (`open -a`, the Dock) is no second
// instance but an `activate` (#595).
describe("activate", () => {
  it("while quitting starts the app again once quit, naming no repository, once", () => {
    const t = setUp();
    t.launches.quitBegan();
    t.activate();
    expect(t.relaunches).toEqual([]);
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: [] }]);
    expect(t.activations.count).toBe(0);
  });

  it("after everything is written out starts the app again at once, naming no repository", () => {
    const t = setUp();
    t.launches.quitBegan();
    t.launches.quitEnded();
    t.activate();
    expect(t.relaunches).toEqual([{ args: [] }]);
  });

  it("while the app runs is handed on, and starts nothing again, then or when it quits", () => {
    const t = setUp();
    t.activate();
    expect(t.activations.count).toBe(1);
    expect(t.relaunches).toEqual([]);
    t.launches.quitBegan();
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([]);
  });
});

// A later launch that forwarded nothing readable has no command line of its
// own: started again as a launch naming nothing, never on the quitting
// process's own, which would open that one's repository again (#595).
describe("a later launch that forwarded nothing readable, while quitting", () => {
  it("is started again without the quitting process's --repo", () => {
    const t = setUp({ thisLaunch: { argv: [EXE, "--repo", OWN_REPO], workingDirectory: HERE } });
    t.launches.quitBegan();
    t.secondInstance(undefined);
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: [] }]);
  });

  it("is started again without the quitting process's repository given on its own, keeping its other switches", () => {
    const t = setUp({ thisLaunch: { argv: [EXE, "--frobnicate", "own"], workingDirectory: HERE } });
    t.launches.quitBegan();
    t.secondInstance({ argv: "not a command line" });
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: ["--frobnicate"] }]);
  });

  it("is started again without a --repo the quitting process was given with no path", () => {
    const t = setUp({ thisLaunch: { argv: [EXE, "--repo"], workingDirectory: HERE } });
    t.launches.quitBegan();
    t.secondInstance(undefined);
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: [] }]);
  });

  it("keeps the runtime's switches and the app's path in an unpackaged build", () => {
    const electron = path.resolve("/repo/node_modules/electron/dist/electron");
    const t = setUp({
      thisLaunch: {
        argv: [electron, "--no-sandbox", ".", "--user-data-dir=/u", "--repo", "own"],
        workingDirectory: HERE
      },
      runtime: { defaultApp: true }
    });
    t.launches.quitBegan();
    t.secondInstance(null);
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: ["--no-sandbox", HERE, "--user-data-dir=/u"] }]);
  });
});

// A launch that came before quitting began but was never opened in a Tab —
// its folder still being checked, or the window already gone — is owed too
// (#595).
describe("a later launch not yet opened when quitting begins", () => {
  it("is started again with its own command line once quit, when its folder is still being checked", async () => {
    const opening = deferred<boolean>();
    const t = setUp({ open: () => opening.promise });
    t.secondInstance(otherLaunch);
    t.launches.quitBegan();
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: ["--repo", OTHER_REPO] }]);
    // The check ends after the app has gone: nothing more is started.
    opening.resolve(false);
    await settle();
    expect(t.relaunches).toEqual([{ args: ["--repo", OTHER_REPO] }]);
  });

  it("is started again once when its check ends during the quit wait, with the window gone", async () => {
    const opening = deferred<boolean>();
    const t = setUp({ open: () => opening.promise });
    t.secondInstance(otherLaunch);
    t.launches.quitBegan();
    opening.resolve(false);
    await settle();
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: ["--repo", OTHER_REPO] }]);
  });

  it("is started again once quit when it found the window gone before quitting began", async () => {
    const t = setUp({ open: () => Promise.resolve(false) });
    t.secondInstance(otherLaunch);
    await settle();
    t.launches.quitBegan();
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([{ args: ["--repo", OTHER_REPO] }]);
  });

  it("is not started again when opening it failed of itself, and says so", async () => {
    const logged: string[] = [];
    const fake = fakeApp();
    const launches = handleLaterLaunches({
      app: fake.app,
      runtime: PACKAGED,
      thisLaunch: { argv: [EXE], workingDirectory: HERE },
      logger: { log: (line) => logged.push(line) },
      open: () => Promise.reject(new Error("git is not there")),
      activated: () => {}
    });
    fake.secondInstance(otherLaunch);
    await settle();
    launches.quitBegan();
    launches.quitEnded();
    expect(fake.relaunches).toEqual([]);
    expect(logged).toContain("launch: opening a later launch failed: Error: git is not there");
  });

  it("is not started again when it was opened in a Tab before quitting began", async () => {
    const opening = deferred<boolean>();
    const t = setUp({ open: () => opening.promise });
    t.secondInstance(otherLaunch);
    opening.resolve(true);
    await settle();
    t.launches.quitBegan();
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([]);
  });
});

/** A Tab's page, idle. */
type Page = { graph: boolean; busy(): boolean; dispose(): void };
const page = (): Page => ({ graph: true, busy: () => false, dispose: () => {} });

// The open as main.ts asks it of the window's real Tabs (tabWindow.ts): the Tab
// is placed only once git has said which repository the folder is, and the
// window may go before that (#595's review). Until a Tab has it, the launch
// is owed.
describe("a later launch whose Tab is not yet placed when quitting begins", () => {
  async function withTabs() {
    const userData = makeTempDir("ging-later-launches-");
    /** The folder as the launch's command line names it: as the OS spells
     *  it, backslashes on Windows. */
    const named = makeTempDir("ging-later-launches-repo-");
    /** As git spells it, which is what main.ts opens (`repoToOpen`). */
    const repo = named.replace(/\\/g, "/");
    onTestFinished(() => [userData, named].forEach(rmrf));
    /** Git's answer to which repository a folder is, held until given. */
    let answer!: () => void;
    const answered = new Promise<void>((r) => {
      answer = r;
    });
    const storage = openDesktopStorage(userData);
    const window = createTabWindow<object, Page>({
      tabStates: new TabStates(storage),
      repoSource: createDesktopRepoSource(new ExtensionState(storage), { gitPath: () => "git" }),
      logger: { log: () => {}, logError: () => {} },
      identify: async (folder): Promise<TabRepoIdentity> => {
        await answered;
        return { key: fs.realpathSync.native(folder), main: folder };
      },
      storedWorktreeUnusable: (entry, repository) =>
        storedWorktreeUnusable(entry, repository, "git"),
      // No Tab is switched to a worktree here.
      unusable: async () => null,
      confirmLeave: () => Promise.resolve(true),
      makeView: () => ({}),
      graphPage: page,
      noticePage: page,
      welcomePage: page,
      settingsPage: page,
      load: () => {},
      disposeView: () => {},
      reveal: () => {},
      onChange: () => {}
    });
    await window.restore();
    const failures: unknown[] = [];
    const t = setUp({
      open: () =>
        tabTook(window.ask().open(window.resolve(repo)), window.tabs, (e) => failures.push(e))
    });
    const launch: LaunchCommandLine = { argv: [EXE, "--repo", named], workingDirectory: HERE };
    return { ...t, window, named, repo, launch, answer, failures };
  }

  it("is started again with its own command line once quit, when the window went before git answered", async () => {
    const t = await withTabs();
    t.secondInstance(t.launch);
    await settle();
    // will-quit: quitting begins, the window goes with its Tabs, then git answers.
    t.launches.quitBegan();
    t.window.tabs.disposeAll();
    t.answer();
    await settle();
    await settle();
    t.launches.quitEnded();
    expect(t.failures).toHaveLength(1);
    // Its own command line, as it named the folder.
    expect(t.relaunches).toEqual([{ args: ["--repo", t.named] }]);
  });

  it("is not started again when its Tab was placed before quitting began", async () => {
    const t = await withTabs();
    t.secondInstance(t.launch);
    t.answer();
    await settle();
    await settle();
    expect(
      t.window.tabs
        .list()
        .filter(isRepoTab)
        .map((tab) => tab.content.worktree)
    ).toEqual([t.repo]);
    t.launches.quitBegan();
    t.window.tabs.disposeAll();
    t.launches.quitEnded();
    expect(t.relaunches).toEqual([]);
  });
});
