import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { createBranchFacts, createGitSnapshotReader } from "@ging/core/extension/branchFacts";
import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import {
  identifyRepository,
  loadWorktrees,
  storedWorktreeUnusable,
  worktreeUnusableIn
} from "@ging/core/extension/repoWorktrees";
import { createWorktreeCleanup } from "@ging/core/extension/worktreeCleanupService";
import {
  createWorktreeRemoval,
  type WorktreeBatchOutcome
} from "@ging/core/extension/worktreeRemoval";
import { ExtensionState } from "@ging/core/extensionState";
import { TabStates } from "@ging/core/tabStates";
import { createDesktopL10n } from "@ging/desktop/ports/l10n";
import { createDesktopRepoSource } from "@ging/desktop/ports/repoSource";
import { openDesktopStorage } from "@ging/desktop/ports/storage";
import { createTabWindow, isRepoTab, type TabRepoIdentity } from "@ging/desktop/tabWindow";
import { createWorktreeCleanupTab } from "@ging/desktop/worktreeCleanupTab";
import { createWorktreeRemover, type WorktreeBatchRow } from "@ging/desktop/worktreeRemoval";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import { isWorktreePreChecked } from "@ging/shared/backend/utils/worktreeCleanup";
import type { WorktreeCleanupView } from "@ging/webview/desktop/worktreeCleanup/protocol";

import {
  addSubmodule,
  git,
  initSubmodules,
  makeRepo,
  makeTempDir,
  out,
  rebaseWithTodo,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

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
  /** The worktree each Tab told to read the repository again showed. */
  const refreshed: string[] = [];
  /** Run just before `git worktree remove` runs on a worktree. */
  let beforeGitRemove: (worktree: string) => void = nothing;
  /** Run while the user is asked about letting a busy Tab go. */
  let whileLeaveAsked: () => void = nothing;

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
      whileLeaveAsked();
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
    settingsPage: () => {
      throw new Error("the settings are not opened here");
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
        // Past any `-c <config>` before it.
        const at = args.indexOf("worktree");
        if (at !== -1 && args[at + 1] === "remove") beforeGitRemove(args.at(-1)!);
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
    refresh: (tab) => void refreshed.push(tab.content.page.shows),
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
      /** Read in place of git's listing, as each row starts. */
      list?: () => Promise<WorktreeEntry[]>;
    } = {}
  ) =>
    remover.removeMany(id, rows, options.list ?? (() => listing(main)), {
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
    refreshed,
    logged,
    shown,
    removeMany,
    beforeGitRemove: (run: (worktree: string) => void) => {
      beforeGitRemove = run;
    },
    whileLeaveAsked: (run: () => void) => {
      whileLeaveAsked = run;
    }
  };
}

/** `worktree` as ticked while listed as it is now. */
const rowOf = (
  worktree: string,
  told: Partial<Pick<WorktreeBatchRow, "force" | "loseAutostash" | "loseSubmodules">> = {}
): WorktreeBatchRow => ({
  worktree,
  force: false,
  loseAutostash: false,
  loseSubmodules: false,
  prunable: false,
  shown: {
    branch: out(worktree, "branch", "--show-current") || null,
    head: out(worktree, "rev-parse", "HEAD")
  },
  ...told
});
const rows = (...worktrees: string[]): WorktreeBatchRow[] =>
  worktrees.map((worktree) => rowOf(worktree));

/** Commit in `worktree`; the commit's hash. Its message names the worktree: two
 *  made on one commit in the same second are not the same commit. */
function commitIn(worktree: string): string {
  git(["commit", "-q", "--allow-empty", "-m", `in ${path.basename(worktree)}`], worktree);
  return out(worktree, "rev-parse", "HEAD");
}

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

    const outcomes = await removeMany(tab.id, [rowOf(inner), rowOf(a, { force: true })]);

    expect(outcomes).toEqual([{ kind: "removed" }, { kind: "removed" }]);
    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(logged.filter((line) => line.startsWith("tabs: switching the Tab"))).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  it("removes a worktree whose rebase set changes aside only when told to lose those: told to force is not (#779)", async () => {
    const { main, a, b, c, window, removeMany } = setUp();
    const tab = await window.openRepo(main);
    for (const worktree of [a, b]) {
      fs.writeFileSync(path.join(worktree, "f"), "set aside");
      rebaseWithTodo(worktree, "break\n", ["--autostash", "main"]);
    }

    const outcomes = await removeMany(tab.id, [
      rowOf(a, { force: true }),
      rowOf(b, { loseAutostash: true })
    ]);

    expect(outcomes).toEqual([
      { kind: "failed", reason: expect.stringContaining("worktree.remove.autostashPrompt") },
      { kind: "removed" }
    ]);
    expect(worktreePaths(main)).toEqual([main, a, c]);
    expect(fs.existsSync(a)).toBe(true);
  });

  it("removes a worktree with submodules only when told to delete those: told to force is not (#783)", async () => {
    const { main, a, b, c, window, removeMany } = setUp();
    const library = addSubmodule(main);
    onTestFinished(() => rmrf(library));
    const tab = await window.openRepo(main);
    for (const worktree of [a, b]) {
      git(["merge", "-q", "main"], worktree);
      initSubmodules(worktree);
    }

    const outcomes = await removeMany(tab.id, [
      rowOf(a, { force: true }),
      rowOf(b, { loseSubmodules: true })
    ]);

    expect(outcomes).toEqual([
      { kind: "failed", reason: expect.stringContaining("worktree.remove.submodulesPrompt") },
      { kind: "removed" }
    ]);
    expect(worktreePaths(main)).toEqual([main, a, c]);
    expect(fs.existsSync(path.join(a, "sub", "f"))).toBe(true);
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

  it("removes a worktree nested in a row before it, closing the Tab on it, and then goes on to that row, which git refuses", async () => {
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

  it("skips a row holding a worktree the batch skipped, leaving the Tab on that row open (#778)", async () => {
    const { main, b, window, asked, shown, removeMany } = setUp();
    const inner = `${b}/inner`;
    git(["worktree", "add", inner, "-b", "inner"], main);
    fs.writeFileSync(path.join(inner, "untracked.txt"), "work");
    git(["worktree", "lock", inner], main);
    const tab = await window.openRepo(main);
    await window.openStandalone(b, main);
    window.tabs.focus(tab.id);
    const before = shown();

    const outcomes = await removeMany(tab.id, [
      rowOf(b, { force: true }),
      rowOf(inner, { force: true })
    ]);
    await window.settled();

    expect(outcomes).toEqual([
      { kind: "skipped", reason: `worktree.remove.holdsWorktree|${b}|${inner}` },
      { kind: "skipped", reason: "desktop.worktree.cannotRemove.locked" }
    ]);
    expect(fs.existsSync(path.join(inner, "untracked.txt"))).toBe(true);
    expect(shown()).toEqual(before);
    expect(asked).toEqual([]);
  });

  describe("a Tab on a worktree a later row removes, opened meanwhile by someone else", () => {
    // Not one the user said yes to letting go of (#758, F3).

    /** Rows a, b, and `inner` nested in b, which goes before b; while git
     *  removes a, `meanwhile` puts a Tab on `inner`. */
    async function innerMeanwhile(
      meanwhile: (s: ReturnType<typeof setUp>, tab: number, inner: string) => Promise<unknown>
    ) {
      const s = setUp();
      const inner = `${s.b}/inner`;
      git(["worktree", "add", inner, "-b", "inner"], s.main);
      const tab = await s.window.openRepo(s.main);
      let opened: Promise<unknown> = Promise.resolve();
      s.beforeGitRemove((worktree) => {
        if (worktree === s.a) opened = meanwhile(s, tab.id, inner);
      });
      const outcomes = await s.removeMany(tab.id, rows(s.a, s.b, inner));
      await s.window.settled();
      await opened;
      return { ...s, inner, outcomes };
    }

    it("skips the row, leaving the Tab the user opened on it in a Tab of its own", async () => {
      const { b, inner, outcomes, shown, asked, main } = await innerMeanwhile((s, _tab, nestedIn) =>
        s.window.openStandalone(nestedIn, s.main)
      );

      expect(outcomes).toEqual([
        { kind: "removed" },
        { kind: "skipped", reason: `worktree.remove.holdsWorktree|${b}|${inner}` },
        { kind: "skipped", reason: `desktop.worktree.cannotRemove.openedMeanwhile|${inner}` }
      ]);
      expect(fs.existsSync(inner)).toBe(true);
      expect(shown()).toEqual([
        { shows: main, focused: false, standalone: false },
        { shows: inner, focused: true, standalone: true }
      ]);
      expect(asked).toEqual([]);
    });

    it("skips the row when the Tab that asked was switched to it", async () => {
      const { b, inner, outcomes, shown, asked } = await innerMeanwhile((s, tab, nestedIn) =>
        s.window.switchWorktree(tab, nestedIn)
      );

      expect(outcomes).toEqual([
        { kind: "removed" },
        { kind: "skipped", reason: `worktree.remove.holdsWorktree|${b}|${inner}` },
        { kind: "skipped", reason: `desktop.worktree.cannotRemove.openedMeanwhile|${inner}` }
      ]);
      expect(fs.existsSync(inner)).toBe(true);
      expect(shown()).toEqual([{ shows: inner, focused: true, standalone: false }]);
      expect(asked).toEqual([]);
    });

    it("skips a later row the Tab that asked is switched to, though the open again found that Tab", async () => {
      const s = setUp();
      const tab = await s.window.openRepo(s.main);
      await s.window.openStandalone(s.b, s.main);
      s.window.tabs.focus(tab.id);
      s.beforeGitRemove((worktree) => {
        if (worktree !== s.b) return;
        git(["worktree", "lock", s.b], s.main);
        void s.window.switchWorktree(tab.id, s.b);
      });

      const outcomes = await s.removeMany(tab.id, rows(s.a, s.b, s.c), {
        onProgress: (index, state) => {
          if (index === 1 && state.kind !== "running") void s.window.switchWorktree(tab.id, s.c);
        }
      });
      await s.window.settled();

      expect(outcomes).toEqual([
        { kind: "removed" },
        { kind: "failed", reason: expect.any(String) },
        { kind: "skipped", reason: `desktop.worktree.cannotRemove.openedMeanwhile|${s.c}` }
      ]);
      expect(fs.existsSync(s.c)).toBe(true);
      expect(s.asked).toEqual([]);
    });
  });

  it("skips a later row a Tab the batch opened again was moved onto since", async () => {
    const { main, a, b, c, window, asked, shown, removeMany, beforeGitRemove } = setUp();
    // A repository committed in b as a submodule, which b is told to lose; it
    // has a worktree of its own added in c.
    const nested = `${b}/nested`;
    fs.mkdirSync(nested);
    git(["init", "--template=", "-b", "main"], nested);
    git(
      ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "i"],
      nested
    );
    git(["-c", "advice.addEmbeddedRepo=false", "add", "nested"], b);
    git(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "-m", "nested"], b);
    const elsewhere = `${c}/elsewhere`;
    const tab = await window.openRepo(main);
    await window.openRepo(nested);
    window.tabs.focus(tab.id);
    beforeGitRemove((worktree) => {
      if (worktree === b) git(["worktree", "lock", b], main);
    });
    let started = -1;
    let moved: unknown = "not yet";

    const ticked = [rowOf(a), rowOf(b, { loseSubmodules: true }), rowOf(c)];
    const outcomes = await removeMany(tab.id, ticked, {
      onProgress: (index) => {
        started = index;
      },
      list: async () => {
        // The first listing row c reads before it is let go of, its folder
        // looked through: by then the Tab the batch opened again on the nested
        // repository is moved by the user onto a worktree of it added in c.
        if (started === 2 && moved === "not yet") {
          git(["worktree", "add", elsewhere, "-b", "elsewhere"], nested);
          await window.settled();
          const again = window.tabs
            .list()
            .find((t) => isRepoTab(t) && t.content.worktree === nested);
          moved = again === undefined ? "none" : await window.switchWorktree(again.id, elsewhere);
        }
        return listing(main);
      }
    });
    await window.settled();

    expect(moved).toBe("switched");
    expect(outcomes).toEqual([
      { kind: "removed" },
      { kind: "failed", reason: expect.any(String) },
      { kind: "skipped", reason: `desktop.worktree.cannotRemove.openedMeanwhile|${c}` }
    ]);
    expect(fs.existsSync(elsewhere)).toBe(true);
    expect(shown().map(({ shows }) => shows)).toEqual([main, elsewhere]);
    expect(asked).toEqual([]);
  });

  describe("a worktree with another commit checked out than when it was listed (#780)", () => {
    const moved = { kind: "skipped", reason: "desktop.worktree.cannotRemove.headMoved" };

    it("skips a detached one, whose new commit no ref has, before letting go of it, and removes one left as it was", async () => {
      const { main, a, b, window, leaveAsked, shown, removeMany } = setUp();
      for (const worktree of [a, b]) git(["checkout", "-q", "--detach"], worktree);
      const tab = await window.openRepo(a);
      const ticked = rows(a, b);
      const commit = commitIn(a);

      expect(await removeMany(tab.id, ticked)).toEqual([moved, { kind: "removed" }]);

      expect(out(main, "for-each-ref", "--contains", commit)).toBe("");
      expect(out(a, "rev-parse", "HEAD")).toBe(commit);
      expect(fs.existsSync(b)).toBe(false);
      expect(leaveAsked).toEqual([]);
      expect(shown()).toEqual([{ shows: a, focused: true, standalone: false }]);
    });

    it("skips the row holding a detached one it skipped too, whose new commit stays (#778)", async () => {
      const { main, a, window, removeMany } = setUp();
      const inner = `${a}/inner`;
      git(["worktree", "add", "--detach", inner], main);
      const tab = await window.openRepo(main);
      const ticked = [rowOf(a, { force: true }), rowOf(inner, { force: true })];
      const commit = commitIn(inner);

      expect(await removeMany(tab.id, ticked)).toEqual([
        { kind: "skipped", reason: `worktree.remove.holdsWorktree|${a}|${inner}` },
        moved
      ]);

      expect(out(inner, "rev-parse", "HEAD")).toBe(commit);
    });

    it("skips one listed on its branch and detached since", async () => {
      const { a, window, main, removeMany } = setUp();
      const tab = await window.openRepo(main);
      const ticked = rows(a);
      git(["checkout", "-q", "--detach"], a);
      const commit = commitIn(a);

      expect(await removeMany(tab.id, ticked)).toEqual([moved]);

      expect(out(a, "rev-parse", "HEAD")).toBe(commit);
    });

    it("skips one listed detached, committed in and then put on a branch without that commit", async () => {
      const { main, a, c, window, removeMany } = setUp();
      git(["checkout", "-q", "--detach"], a);
      const tab = await window.openRepo(main);
      const ticked = rows(a);
      const commit = commitIn(a);
      const other = commitIn(c);
      git(["branch", "other", other], main);
      git(["switch", "-q", "other"], a);

      expect(await removeMany(tab.id, ticked)).toEqual([moved]);

      expect(out(main, "for-each-ref", "--contains", commit)).toBe("");
      expect(worktreePaths(main)).toContain(a);
      expect(out(a, "rev-parse", "HEAD")).toBe(other);
    });

    it("skips a detached one committed in while the user was asked about its Tab, which is opened again", async () => {
      const { main, a, window, pages, leaveAsked, shown, removeMany, whileLeaveAsked } = setUp();
      git(["checkout", "-q", "--detach"], a);
      const tab = await window.openRepo(main);
      await window.openStandalone(a, main);
      pages.at(-1)!.busy = () => true;
      window.tabs.focus(tab.id);
      let commit = "";
      whileLeaveAsked(() => {
        commit = commitIn(a);
      });

      expect(await removeMany(tab.id, rows(a))).toEqual([moved]);
      await window.settled();

      expect(leaveAsked).toEqual([a]);
      expect(out(a, "rev-parse", "HEAD")).toBe(commit);
      expect(shown()).toEqual([
        { shows: main, focused: true, standalone: false },
        { shows: a, focused: false, standalone: true }
      ]);
    });

    it("removes one on its branch, which has the new commit", async () => {
      const { main, a, window, removeMany } = setUp();
      const tab = await window.openRepo(main);
      const ticked = rows(a);
      const commit = commitIn(a);

      expect(await removeMany(tab.id, ticked)).toEqual([{ kind: "removed" }]);

      expect(out(main, "rev-parse", "w0")).toBe(commit);
    });
  });

  it("tells the Tab that asked to read the repository again after each row git ran on", async () => {
    const { main, a, b, window, refreshed, removeMany } = setUp();
    const tab = await window.openRepo(main);

    expect(await removeMany(tab.id, rows(a, b))).toEqual([
      { kind: "removed" },
      { kind: "removed" }
    ]);

    expect(refreshed).toEqual([main, main]);
  });

  it("starts nothing for a Tab that is not a repository's", async () => {
    const { a, removeMany } = setUp();

    expect(await removeMany(12345, rows(a))).toBeNull();
  });
});

/** The worktree cleanup dialog of Tab `id` (#759), on core's own reading of
 *  the repository and this window's batch removal. */
function cleanupDialog(
  { main, window, remover }: Pick<ReturnType<typeof setUp>, "main" | "window" | "remover">,
  id: number,
  /** Told of each view as the page is. */
  onView: (view: WorktreeCleanupView) => void = nothing
) {
  const { gitClientFor } = listingClients;
  const branchFacts = createBranchFacts({
    readSnapshot: createGitSnapshotReader({ gitClientFor, gitPath: () => "git" }),
    filterStore: { has: () => false, get: () => [], set: () => true },
    resolveShowRemote: () => false,
    resolveExemptPatterns: () => [],
    resolveInactiveThresholdDays: () => 30,
    resolveShowSpecificBranches: () => [],
    resolveShowCurrentBranchByDefault: () => false,
    nowMs: () => Date.now()
  });
  const views: WorktreeCleanupView[] = [];
  const dialog = createWorktreeCleanupTab({
    cleanup: createWorktreeCleanup({
      branchFacts,
      gitClientFor,
      resolveExemptPatterns: () => [],
      resolveInactiveThresholdDays: () => 30,
      nowMs: () => Date.now(),
      dateType: () => "Commit Date"
    }),
    list: listing,
    tabs: { asking: () => false, shownElsewhere: () => false },
    removeMany: (ticked, list, options) => remover.removeMany(id, ticked, list, options),
    reveal: nothing,
    l10n: createDesktopL10n("en-US"),
    logger: { logError: nothing },
    nowMs: () => Date.now()
  });
  const showing = () => {
    const tab = window.tabs.list().find((one) => one.id === id)!;
    return isRepoTab(tab) ? tab.content.worktree : main;
  };
  dialog.attach({
    get repo() {
      return showing();
    },
    post: ({ view, strings }) => {
      views.push(view);
      // Filled in by the page, once it knows what came of each branch.
      expect([strings.branchDeleted, strings.branchKept]).toEqual([
        "Branch {0} deleted",
        "Branch {0} kept: {1}"
      ]);
      onView(view);
    },
    say: nothing,
    sayError: nothing
  });
  return { dialog, views };
}

describe("cleaning up worktrees through the dialog (#759)", () => {
  it("lists what git has merged, squash merged ones once checked, and removes what is ticked: the branches of those gone, and no other, are to be deleted", async () => {
    const made = setUp();
    const { main, a, b, c, window, asked, shown, beforeGitRemove } = made;
    // `a` merged and the Tab's own; `b` merged, with work to lose; `c` squash
    // merged, and refused by git as it goes.
    fs.writeFileSync(path.join(b, "untracked.txt"), "work");
    fs.writeFileSync(path.join(c, "squashed.txt"), "squashed");
    git(["add", "squashed.txt"], c);
    // Of 2023, so listed as idle before the deep check finds it squash merged.
    const old = "1700001100 +0000";
    cp.execFileSync("git", ["commit", "-qm", "squash me"], {
      cwd: c,
      stdio: "pipe",
      env: { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old }
    });
    git(["merge", "-q", "--squash", "w2"], main);
    git(["commit", "-qm", "squashed (#1)"], main);
    beforeGitRemove((worktree) => {
      if (worktree === c) git(["worktree", "lock", c], main);
    });
    const tab = await window.openRepo(a);
    const { dialog, views } = cleanupDialog(made, tab.id);

    await dialog.receive({ command: "sideViewCleanUpWorktrees" });
    const listedNow = (view: WorktreeCleanupView) =>
      view.phase === "choosing"
        ? view.rows.map((row) => [row.path, isWorktreePreChecked(row.candidate), row.loss])
        : null;
    const lost = "Its uncommitted changes and untracked files will be lost.";
    expect(listedNow(views[0])).toEqual([
      [a, true, null],
      [b, false, lost],
      [c, false, null]
    ]);
    expect(listedNow(views.at(-1)!)).toEqual([
      [a, true, null],
      [b, false, lost],
      [c, true, null]
    ]);

    await dialog.receive({
      command: "sideViewWorktreeCleanupRun",
      rows: [
        { path: a, force: false, loseAutostash: false, loseSubmodules: false },
        { path: b, force: true, loseAutostash: false, loseSubmodules: false },
        { path: c, force: false, loseAutostash: false, loseSubmodules: false }
      ],
      deleteBranches: true
    });

    expect(views.at(-1)).toMatchObject({
      phase: "done",
      repo: main,
      rows: [
        { outcome: { kind: "removed" } },
        { outcome: { kind: "removed" } },
        { outcome: { kind: "failed" } }
      ],
      branches: ["w0", "w1"]
    });
    expect(worktreePaths(main)).toEqual([main, c]);
    expect([a, b, c].map((dir) => fs.existsSync(dir))).toEqual([false, false, true]);
    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(asked).toEqual([]);
  });

  it("ticks a merged worktree whose only change is a link to a folder, warning of nothing, and leaves what the link points at whole once removed (#784)", async () => {
    const made = setUp();
    const { main, a, b, window, asked } = made;
    const kept = sentinel();
    for (const worktree of [a, b]) {
      const link = path.join(worktree, "node_modules");
      fs.symlinkSync(kept, link, process.platform === "win32" ? "junction" : "dir");
    }
    fs.writeFileSync(path.join(b, "untracked.txt"), "work");
    const tab = await window.openRepo(main);
    const { dialog, views } = cleanupDialog(made, tab.id);

    await dialog.receive({ command: "sideViewCleanUpWorktrees" });
    const choosing = views.at(-1)!;
    expect(
      choosing.phase === "choosing" &&
        choosing.rows
          .filter((row) => row.path === a || row.path === b)
          .map((row) => [row.path, isWorktreePreChecked(row.candidate), row.loss])
    ).toEqual([
      [a, true, null],
      [b, false, "Its uncommitted changes and untracked files will be lost."]
    ]);
    await dialog.receive({
      command: "sideViewWorktreeCleanupRun",
      rows: [{ path: a, force: false, loseAutostash: false, loseSubmodules: false }],
      deleteBranches: false
    });

    expect(views.at(-1)).toMatchObject({
      phase: "done",
      rows: [{ outcome: { kind: "removed" } }]
    });
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.readFileSync(path.join(kept, "keep.txt"), "utf8")).toBe("still here");
    expect(asked).toEqual([]);
  });

  it("removes a worktree listed clean for a link whose name the disk keeps decomposed, as macOS may, where git spells it composed (#784)", async () => {
    const made = setUp();
    const { main, a, window, asked } = made;
    const kept = sentinel();
    const link = path.join(a, "cafe\u0301");
    fs.symlinkSync(kept, link, process.platform === "win32" ? "junction" : "dir");
    const tab = await window.openRepo(main);
    const { dialog, views } = cleanupDialog(made, tab.id);

    await dialog.receive({ command: "sideViewCleanUpWorktrees" });
    const choosing = views.at(-1)!;
    expect(
      choosing.phase === "choosing" &&
        choosing.rows.find((row) => row.path === a)?.candidate.changes
    ).toBe("clean");
    await dialog.receive({
      command: "sideViewWorktreeCleanupRun",
      rows: [{ path: a, force: false, loseAutostash: false, loseSubmodules: false }],
      deleteBranches: false
    });

    expect(views.at(-1)).toMatchObject({
      phase: "done",
      rows: [{ outcome: { kind: "removed" } }]
    });
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.readFileSync(path.join(kept, "keep.txt"), "utf8")).toBe("still here");
    expect(asked).toEqual([]);
  });

  it("keeps a detached worktree committed in while the deep check ran, listed as merged and clean at the commit it had, and removes one left as it was (#780)", async () => {
    const made = setUp();
    const { main, a, b, c, window } = made;
    for (const worktree of [a, b]) git(["checkout", "-q", "--detach"], worktree);
    const listedHead = out(a, "rev-parse", "HEAD");
    // Something for the deep check to judge, and not suggest.
    fs.writeFileSync(path.join(c, "new.txt"), "new");
    git(["add", "new.txt"], c);
    commitIn(c);
    const tab = await window.openRepo(main);
    let commit = "";
    const { dialog, views } = cleanupDialog(made, tab.id, (view) => {
      // One judged: the HEADs were read before it.
      if (commit === "" && view.phase === "choosing" && view.scan?.includes("1 of 1")) {
        commit = commitIn(a);
      }
    });

    await dialog.receive({ command: "sideViewCleanUpWorktrees" });
    const choosing = views.at(-1)!;
    expect(commit).not.toBe("");
    expect(
      choosing.phase === "choosing" &&
        choosing.rows.map(({ path: at, candidate, suggested }) => [
          at,
          candidate.head,
          suggested,
          isWorktreePreChecked(candidate)
        ])
    ).toEqual([
      [a, listedHead, true, true],
      [b, listedHead, true, true],
      [c, out(c, "rev-parse", "HEAD"), false, false]
    ]);
    await dialog.receive({
      command: "sideViewWorktreeCleanupRun",
      rows: [a, b].map((at) => ({
        path: at,
        force: false,
        loseAutostash: false,
        loseSubmodules: false
      })),
      deleteBranches: false
    });

    expect(views.at(-1)).toMatchObject({
      phase: "done",
      rows: [
        {
          outcome: {
            kind: "skipped",
            reason: "desktop.worktree.cannotRemove.headMoved"
          }
        },
        { outcome: { kind: "removed" } }
      ]
    });
    expect(out(a, "rev-parse", "HEAD")).toBe(commit);
    expect(fs.existsSync(b)).toBe(false);
  });

  it("counts a worktree the user removed while asked about its Tab as removed, its branch to be deleted (#780)", async () => {
    const made = setUp();
    const { main, a, window, pages, leaveAsked, logged, shown, whileLeaveAsked } = made;
    const tab = await window.openRepo(main);
    await window.openStandalone(a, main);
    pages.at(-1)!.busy = () => true;
    window.tabs.focus(tab.id);
    whileLeaveAsked(() => git(["worktree", "remove", a], main));
    const { dialog, views } = cleanupDialog(made, tab.id);

    await dialog.receive({ command: "sideViewCleanUpWorktrees" });
    await dialog.receive({
      command: "sideViewWorktreeCleanupRun",
      rows: [{ path: a, force: false, loseAutostash: false, loseSubmodules: false }],
      deleteBranches: true
    });
    await window.settled();

    expect(leaveAsked).toEqual([a]);
    expect(views.at(-1)).toMatchObject({
      phase: "done",
      rows: [{ outcome: { kind: "removed" } }],
      branches: ["w0"]
    });
    expect(logged.filter((line) => line.startsWith("ERROR"))).toEqual([]);
    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
  });
});
