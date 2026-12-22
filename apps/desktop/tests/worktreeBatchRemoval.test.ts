import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import {
  identifyRepository,
  loadWorktrees,
  storedWorktreeUnusable,
  worktreeUnusableIn
} from "@ging/core/extension/repoWorktrees";
import {
  createWorktreeRemoval,
  type WorktreeBatchOutcome
} from "@ging/core/extension/worktreeRemoval";
import { ExtensionState } from "@ging/core/extensionState";
import { TabStates } from "@ging/core/tabStates";
import { createDesktopRepoSource } from "@ging/desktop/ports/repoSource";
import { openDesktopStorage } from "@ging/desktop/ports/storage";
import { createTabWindow, isRepoTab, type TabRepoIdentity } from "@ging/desktop/tabWindow";
import { createWorktreeRemover, type WorktreeBatchRow } from "@ging/desktop/worktreeRemoval";
import type { WorktreeEntry } from "@ging/shared/backend/types";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// Removing the worktrees the user ticked at once (#758): the window's Tabs as
// the main process runs them, with the views and pages faked; core's batch
// removal, real git and the disk real. Nothing is asked or said of a row:
// what each page was asked or told is recorded, and must stay empty.

type FakeView = { loads: number[] };
type FakePage = {
  graph: boolean;
  shows: string;
  watching: boolean;
  disposed: boolean;
  /** A prompt of its waits for an answer, as a test sets it. */
  asking: boolean;
  busy(): boolean;
  dispose(): void;
};

/** Does nothing. */
const nothing = () => {};

const gitIdentity = async (folder: string): Promise<TabRepoIdentity | null> => {
  const identity = await identifyRepository(folder, "git");
  return identity === null ? null : { key: identity.key, main: identity.main };
};

const listingClients = createRepoGitClients({ gitPath: () => "git" });

/** The worktrees git lists for `main`, as a Worktrees view lists them. */
const listing = (main: string): Promise<WorktreeEntry[]> =>
  loadWorktrees(listingClients.gitClientFor(main));

/** The worktree paths git lists for `main`, in its order. */
function worktreePaths(main: string): string[] {
  return cp
    .execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: main, stdio: "pipe" })
    .toString()
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

/** The Tabs and a repository `main` with three linked worktrees beside it,
 *  `a`, `b` and `c`, each on a branch of its own. */
function setUp() {
  const userData = makeTempDir("ging-worktree-batch-");
  const main = toRepoPath(makeRepo());
  const [a, b, c] = ["a", "b", "c"].map((name) => `${main}-${name}`);
  for (const [i, linked] of [a, b, c].entries()) {
    git(["worktree", "add", linked, "-b", `w${i}`], main);
  }
  onTestFinished(() => [userData, a, b, c, main].forEach(rmrf));

  const storage = openDesktopStorage(userData);
  const repoSource = createDesktopRepoSource(new ExtensionState(storage), { gitPath: () => "git" });
  const logged: string[] = [];
  const pages: FakePage[] = [];
  /** What any page was asked or told. */
  const asked: { page: string; kind: string; message: string }[] = [];
  /** The worktree of each busy Tab the user was asked about letting go. */
  const leaveAsked: (string | null)[] = [];
  /** Run just before `git worktree remove` runs on a worktree. */
  let beforeGitRemove: (worktree: string) => void = nothing;

  const window = createTabWindow<FakeView, FakePage>({
    tabStates: new TabStates(storage),
    repoSource,
    logger: {
      log: (line) => logged.push(line),
      logError: (line) => logged.push(`ERROR ${line}`)
    },
    identify: gitIdentity,
    storedWorktreeUnusable: (entry, repository) => storedWorktreeUnusable(entry, repository, "git"),
    unusable: (worktree, repository) => worktreeUnusableIn(worktree, repository, "git"),
    confirmLeave: async (tab) => {
      leaveAsked.push(isRepoTab(tab) ? tab.content.worktree : null);
      return true;
    },
    makeView: () => ({ loads: [] }),
    graphPage: (_view, shows) => {
      const page: FakePage = {
        graph: true,
        shows,
        watching: true,
        disposed: false,
        asking: false,
        busy: () => page.asking,
        dispose: () => {
          page.watching = false;
          page.disposed = true;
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

  const clients = createRepoGitClients({ gitPath: () => "git" });
  const l10n = { t: (key: string, ...args: unknown[]) => [key, ...args].join("|") };
  const removal = createWorktreeRemoval({
    l10n,
    gitClientFor: (repo) => {
      const client = clients.gitClientFor(repo);
      const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
      (client as unknown as { raw: (args: string[]) => Promise<string> }).raw = (args) => {
        if (args[0] === "worktree" && args[1] === "remove") beforeGitRemove(args.at(-1)!);
        return raw(args);
      };
      return client;
    }
  });
  const remover = createWorktreeRemover<FakeView, FakePage>({
    window: () => window,
    removal,
    promptsOf: (tab) => ({
      choose: async (message) => {
        asked.push({ page: tab.content.page.shows, kind: "choose", message });
        return undefined;
      },
      showError: async (message) => {
        asked.push({ page: tab.content.page.shows, kind: "showError", message });
        return undefined;
      }
    }),
    asking: (tab) => tab.content.page.asking,
    refresh: () => {},
    reveal: () => {},
    l10n,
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
  /** Run the batch from Tab `id`. */
  const removeMany = (
    id: number,
    rows: WorktreeBatchRow[],
    options: {
      signal?: AbortSignal;
      onProgress?: (index: number, state: WorktreeBatchOutcome | { kind: "running" }) => void;
    } = {}
  ) =>
    remover.removeMany(id, rows, () => listing(main), {
      signal: options.signal ?? new AbortController().signal,
      onProgress: options.onProgress
    });
  return {
    main,
    a,
    b,
    c,
    window,
    remover,
    pages,
    asked,
    leaveAsked,
    logged,
    shown,
    removeMany,
    beforeGitRemove: (run: (worktree: string) => void) => {
      beforeGitRemove = run;
    }
  };
}

const rows = (...worktrees: string[]): WorktreeBatchRow[] =>
  worktrees.map((worktree) => ({ worktree, force: false }));

/** A folder outside every worktree holding one file: what a link points at,
 *  and what must outlive the removal. */
function sentinel(): string {
  const dir = path.join(makeTempDir("ging-sentinel-"), "kept");
  onTestFinished(() => rmrf(path.dirname(dir)));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "keep.txt"), "still here");
  return dir;
}

describe("removing the worktrees the user ticked, from a repository's Tab", () => {
  it("removes three in turn, the Tab going back to the main worktree once, for the one it showed, and a standalone Tab on another closed", async () => {
    const { main, a, b, c, window, asked, shown, logged, pages, removeMany } = setUp();
    const tab = await window.openRepo(a);
    await window.openStandalone(c, main);
    window.tabs.focus(tab.id);

    const outcomes = await removeMany(tab.id, rows(a, b, c));

    expect(outcomes).toEqual([{ kind: "removed" }, { kind: "removed" }, { kind: "removed" }]);
    expect(worktreePaths(main)).toEqual([main]);
    expect([a, b, c].map((dir) => fs.existsSync(dir))).toEqual([false, false, false]);
    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(logged.filter((line) => line.startsWith("tabs: switching the Tab"))).toHaveLength(1);
    expect(pages.filter((page) => page.shows !== main && page.watching)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("goes back to the main worktree once when the Tab shows a worktree nested in another the batch removes", async () => {
    const { main, a, window, asked, shown, logged, removeMany } = setUp();
    const inner = `${a}/inner`;
    git(["worktree", "add", inner, "-b", "inner"], main);
    const tab = await window.openRepo(inner);

    const outcomes = await removeMany(tab.id, [
      { worktree: inner, force: false },
      { worktree: a, force: true }
    ]);

    expect(outcomes).toEqual([{ kind: "removed" }, { kind: "removed" }]);
    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(logged.filter((line) => line.startsWith("tabs: switching the Tab"))).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  it("goes on past one git refuses: its link put back and the Tab closed for it opened again in the background, the others removed", async () => {
    const { main, a, b, c, window, asked, shown, removeMany, beforeGitRemove } = setUp();
    const kept = sentinel();
    const link = path.join(b, "shared");
    fs.symlinkSync(kept, link, process.platform === "win32" ? "junction" : "dir");
    const before = fs.readlinkSync(link);
    const tab = await window.openRepo(main);
    await window.openStandalone(b, main);
    window.tabs.focus(tab.id);
    // Locked once let go of, as git runs: git refuses it, `--force` or not.
    beforeGitRemove((worktree) => {
      if (worktree === b) git(["worktree", "lock", b], main);
    });

    const outcomes = await removeMany(tab.id, rows(a, b, c));
    await window.settled();

    expect(outcomes).toEqual([
      { kind: "removed" },
      { kind: "failed", reason: expect.stringMatching(`^worktree.remove.failed\\|${b}: .+`) },
      { kind: "removed" }
    ]);
    expect(worktreePaths(main)).toEqual([main, b]);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(link)).toBe(before);
    expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: b, focused: false, standalone: true }
    ]);
    expect(asked).toEqual([]);
  });

  it("runs none of the rows left once cancelled, the first staying removed", async () => {
    const { main, a, b, c, window, removeMany } = setUp();
    const tab = await window.openRepo(main);
    const stop = new AbortController();

    const outcomes = await removeMany(tab.id, rows(a, b, c), {
      signal: stop.signal,
      onProgress: (index, state) => {
        if (index === 0 && state.kind !== "running") stop.abort(new Error("cancelled"));
      }
    });

    expect(outcomes).toEqual([{ kind: "removed" }, { kind: "notRun" }, { kind: "notRun" }]);
    expect(fs.existsSync(a)).toBe(false);
    expect(worktreePaths(main).toSorted()).toEqual([main, b, c].toSorted());
  });

  it("fails a row with something to lose that was not ticked to lose it, asking nothing", async () => {
    const { main, a, window, asked, removeMany } = setUp();
    fs.writeFileSync(path.join(a, "untracked.txt"), "work");
    const tab = await window.openRepo(main);

    const outcomes = await removeMany(tab.id, rows(a));

    expect(outcomes).toEqual([
      {
        kind: "failed",
        reason: `worktree.remove.failed|${a}: worktree.remove.forcePrompt|${a}`
      }
    ]);
    expect(asked).toEqual([]);
    expect(fs.readFileSync(path.join(a, "untracked.txt"), "utf8")).toBe("work");
    expect(worktreePaths(main)).toContain(a);
  });

  it("skips a row locked by the time it runs, and one whose Tab waits for an answer by then, saying why of each", async () => {
    const { main, a, b, c, window, pages, asked, shown, removeMany } = setUp();
    const tab = await window.openRepo(main);
    await window.openStandalone(c, main);
    const holder = pages.at(-1)!;
    window.tabs.focus(tab.id);

    const outcomes = await removeMany(tab.id, rows(a, b, c), {
      onProgress: (index, state) => {
        if (index !== 0 || state.kind === "running") return;
        git(["worktree", "lock", b], main);
        holder.asking = true;
      }
    });

    expect(outcomes).toEqual([
      { kind: "removed" },
      { kind: "skipped", reason: "desktop.worktree.cannotRemove.locked" },
      { kind: "skipped", reason: "desktop.worktree.cannotRemove.asking" }
    ]);
    expect(worktreePaths(main).toSorted()).toEqual([main, b, c].toSorted());
    expect(holder.disposed).toBe(false);
    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: c, focused: false, standalone: true }
    ]);
    expect(asked).toEqual([]);
  });

  it("refuses a single removal asked while the batch runs, saying another is under way", async () => {
    const { main, a, b, window, asked, remover, removeMany } = setUp();
    const tab = await window.openRepo(main);
    const listed = await listing(main);
    let single: Promise<unknown> = Promise.resolve();

    const outcomes = await removeMany(tab.id, rows(a), {
      onProgress: (_index, state) => {
        if (state.kind === "running") {
          single = remover.remove(tab.id, b, listed, new AbortController().signal);
        }
      }
    });

    expect(await single).toBe("busy");
    expect(outcomes).toEqual([{ kind: "removed" }]);
    expect(asked).toEqual([{ page: main, kind: "showError", message: "worktree.remove.busy" }]);
    expect(worktreePaths(main)).toContain(b);
  });

  it("skips the row the Tab that asked shows while that Tab waits for an answer, asking nothing about leaving it", async () => {
    const { main, a, window, pages, asked, leaveAsked, shown, removeMany } = setUp();
    const tab = await window.openRepo(a);
    pages.at(-1)!.asking = true;

    const outcomes = await removeMany(tab.id, rows(a));

    expect(outcomes).toEqual([{ kind: "skipped", reason: "desktop.worktree.cannotRemove.asking" }]);
    expect(leaveAsked).toEqual([]);
    expect(shown()).toEqual([{ shows: a, focused: true, standalone: false }]);
    expect(fs.existsSync(a)).toBe(true);
    expect(worktreePaths(main)).toContain(a);
    expect(asked).toEqual([]);
  });

  it("removes a worktree nested in one git refused, closing the Tab on it the batch opened again for that one", async () => {
    const { main, a, b, c, window, asked, shown, removeMany, beforeGitRemove } = setUp();
    const inner = `${b}/inner`;
    git(["worktree", "add", inner, "-b", "inner"], main);
    const tab = await window.openRepo(main);
    await window.openStandalone(inner, main);
    window.tabs.focus(tab.id);
    beforeGitRemove((worktree) => {
      if (worktree === b) git(["worktree", "lock", b], main);
    });

    const outcomes = await removeMany(tab.id, rows(a, b, inner));
    await window.settled();

    expect(outcomes).toEqual([
      { kind: "removed" },
      { kind: "failed", reason: expect.stringMatching(`^worktree.remove.failed\\|${b}: .+`) },
      { kind: "removed" }
    ]);
    expect(fs.existsSync(inner)).toBe(false);
    expect(worktreePaths(main).toSorted()).toEqual([main, b, c].toSorted());
    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(asked).toEqual([]);
  });

  it("starts nothing for a Tab that is not a repository's", async () => {
    const { a, removeMany } = setUp();

    expect(await removeMany(12345, rows(a))).toBeNull();
  });
});
