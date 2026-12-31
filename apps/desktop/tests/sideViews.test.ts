import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import type { WatchPath } from "@ging/core/backend/queries/gitDirs";
import { type Realpath, resolveToKnownRepo } from "@ging/core/backend/utils/repoMatch";
import type { BranchFactsResult } from "@ging/core/extension/branchFacts";
import { createBranchFilterStore } from "@ging/core/extension/branchFilterStore";
import type { CommitDiffRequest } from "@ging/core/extension/commitDiff";
import type { RemoteTarget } from "@ging/core/extension/remoteCommands";
import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import { loadWorktrees, type WorktreeUnusable } from "@ging/core/extension/repoWorktrees";
import type { ListedStashHost } from "@ging/core/extension/stashList";
import type { WorktreeCleanupRow } from "@ging/core/extension/worktreeCleanup";
import { createSideViewLayoutStore } from "@ging/desktop/sideViewLayout";
import { createSideViews, type SideViews } from "@ging/desktop/sideViews";
import { createTabsShowing } from "@ging/desktop/tabsShowing";
import type { TabWindow } from "@ging/desktop/tabWindow";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import type { GitRepoSet, GitRepoState } from "@ging/shared/types";
import {
  isSideViewRequest,
  type SideViewMessage,
  type SideViewStashFilesMessage,
  type SideViewStateMessage
} from "@ging/webview/desktop/sideViews/protocol";

import {
  fakePorts,
  fakeStorage,
  git,
  makeRepo,
  makeTempDir,
  pushTwoStashes,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

// The host half of a Tab's side views (#399), against fakes of what it reads
// through: the page's requests in, the state it sends out, and what it asked
// core's services to do.

const REPO = "/repos/alpha";
const DAY = 86_400;
const NOW_SEC = 1_000 * DAY;

function facts(
  filter: string[] = [],
  checkedOutElsewhere: Record<string, string> = {}
): BranchFactsResult {
  return {
    branches: ["main", "old", "done", "remotes/origin/main"],
    head: "main",
    isRepo: true,
    defaultBranch: "main",
    dates: { old: NOW_SEC - 40 * DAY },
    checkedOutElsewhere,
    filter,
    merged: { matched: new Set(["done"]), hidable: new Set(["done"]) },
    inactive: { matched: new Set(["old"]), hidable: new Set(["old"]) },
    hidable: new Set(["done", "old"])
  };
}

type SimpleGit = ListedStashHost["git"];

/** A worktree as git lists one, with nothing more said of it. */
const worktree = (folder: string, flags: Partial<WorktreeEntry> = {}): WorktreeEntry => ({
  path: folder,
  head: "0123456789abcdef0123456789abcdef01234567",
  branch: null,
  detached: false,
  bare: false,
  locked: false,
  lockedReason: null,
  prunable: false,
  prunableReason: null,
  ...flags
});

/** `entry` as the cleanup dialog would suggest it, for the facts of `held`. */
const suggestion = (
  { path: at, branch, head, prunable }: WorktreeEntry,
  held: Partial<WorktreeCleanupRow["facts"]> = {}
): WorktreeCleanupRow => ({
  path: at,
  branch,
  head: head!,
  facts: { merged: false, redundant: false, inactive: false, ...held },
  prunable,
  branchExempt: false
});

/** A git that lists no stash, and never runs: the tests on branches and
 *  remotes have no repository on disk. */
const NO_GIT = { raw: async () => "" } as unknown as SimpleGit;

/** The desktop host's own git client on `repo`, as an instance makes one
 *  (`simple-git` is core's dependency, not the app's). */
const simpleGit = (repo: string) =>
  createRepoGitClients({ gitPath: () => "git" }).gitClientFor(repo);

/** A `git stash list` held back: `reached` once it is asked, run once
 *  released. */
type HeldList = { reached: Promise<void>; release: () => void };

/** `repo`'s git, a way to wait for the next `git stash list` it answers, and
 *  a way to hold the next ones back. */
function stashGit(repo: string) {
  const real = simpleGit(repo);
  let listed: (() => void)[] = [];
  const holds: { reached: () => void; released: Promise<void> }[] = [];
  const client = new Proxy(real, {
    get: (target, name, receiver) => {
      if (name !== "raw") return Reflect.get(target, name, receiver);
      return async (args: string[]) => {
        // The view's own read (`listStashes`), not one an action makes.
        const isList =
          args[0] === "stash" && args[1] === "list" && args[2]?.startsWith("--format=%H%x09");
        const hold = isList ? holds.shift() : undefined;
        if (hold !== undefined) {
          hold.reached();
          await hold.released;
        }
        const out = await target.raw(args);
        if (isList) {
          const waiting = listed;
          listed = [];
          waiting.forEach((resolve) => resolve());
        }
        return out;
      };
    }
  });
  return {
    client,
    /** Settles once git has answered the next stash list read. */
    nextStashList: () => new Promise<void>((resolve) => listed.push(resolve)),
    /** Hold back the next stash list read, until released. */
    holdNextStashList: (): HeldList => {
      let reached!: () => void;
      let release!: () => void;
      const reachedP = new Promise<void>((resolve) => (reached = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      holds.push({ reached, released });
      return { reached: reachedP, release };
    }
  };
}

function setUp(
  state: Partial<GitRepoState> = {},
  {
    stashRepo,
    diffOpens = true,
    watchDebounceMs = 60_000,
    worktrees = [worktree(REPO, { branch: "main" })],
    list = async () => worktrees,
    unusable = {},
    elsewhere = new Set<string>(),
    asking = new Set<string>(),
    standalone = false,
    checkedOutElsewhere = {},
    adds = () => null,
    systemPath,
    shownElsewhere = (target) => elsewhere.has(target),
    askingOn = (target) => asking.has(target),
    onListed = () => {},
    suggested = async () => []
  }: {
    /** Which of the worktrees listed the cleanup dialog would suggest. */
    suggested?: (listed: readonly WorktreeEntry[]) => Promise<WorktreeCleanupRow[]>;
    /** Whether another Tab shows the worktree at a path (#516), in place of
     *  `elsewhere`. */
    shownElsewhere?: (path: string) => boolean;
    /** Whether a Tab on the worktree at a path waits for an answer (#510),
     *  in place of `asking`. */
    askingOn?: (path: string) => boolean;
    /** Told each listing that landed, as the Tab is. */
    onListed?: (entries: readonly WorktreeEntry[]) => void;
    /** The system's path module, for the spelling a path is handed to the
     *  system in (#613): the host's own by default. */
    systemPath?: Pick<typeof path, "normalize">;
    /** Branches another worktree has checked out, with its path. */
    checkedOutElsewhere?: Record<string, string>;
    /** What adding a worktree on a branch (null: one asked for) makes: the
     *  worktree listed from then on, or null for none — once git is done,
     *  when it answers a promise. */
    adds?: (branch: string | null) => WorktreeEntry | null | Promise<WorktreeEntry | null>;
    /** What listing the repository's worktrees answers. */
    worktrees?: WorktreeEntry[];
    /** How they are listed, in place of answering `worktrees`. */
    list?: () => Promise<WorktreeEntry[]>;
    /** The worktrees, by path, another Tab shows (#516). */
    elsewhere?: Set<string>;
    /** The worktrees, by path, whose Tab waits for an answer (#510). */
    asking?: Set<string>;
    /** A standalone worktree Tab's: no Worktrees view (#516). */
    standalone?: boolean;
    /** Why the Tab refuses a worktree, by path: not one to show now. */
    unusable?: Record<string, WorktreeUnusable>;
    /** A real repository whose stashes the Stash view lists. */
    stashRepo?: string;
    /** What opening a diff answers. */
    diffOpens?: boolean;
    /** How long the stash log's watch waits out quiet. Long enough by
     *  default that the read it starts once it is hung never comes during a
     *  test: a read of its own, landing between a test's steps, would list
     *  what the test changed outside the app before the step that is about
     *  it (the moved-stash refusal, say). The watch test itself sets it
     *  short. */
    watchDebounceMs?: number;
  } = {}
) {
  const { ports, calls: asked, answers } = fakePorts();
  const stashClient = stashRepo === undefined ? null : stashGit(stashRepo);
  let repos: GitRepoSet = { [REPO]: { columnWidths: null, ...state } };
  const filterStore = createBranchFilterStore();
  const posted: SideViewMessage[] = [];
  /** The states among what was posted. */
  const sent: SideViewStateMessage[] = [];
  /** The stash files among what was posted. */
  const filesSent: SideViewStashFilesMessage[] = [];
  const diffs: CommitDiffRequest[] = [];
  const mutations: string[] = [];
  /** The stash log's watch, once hung: fire it as the file system would. */
  const watched: { target: WatchPath; onEvent: () => void }[] = [];
  const told: string[] = [];
  const copied: string[] = [];
  const remoteCalls: [string, RemoteTarget | string][] = [];
  const showRemote: boolean[] = [];
  /** What the Worktrees view asked of the Tab and the system. */
  const switched: string[] = [];
  /** The worktrees it asked to open in a Tab of their own (#516). */
  const openedInNewTab: string[] = [];
  const revealed: string[] = [];
  /** The worktrees it asked to remove, each with where git runs (#510). */
  const removed: [string, string | null][] = [];
  const listings: (readonly WorktreeEntry[])[] = [];
  /** The branches each add was asked on (#509). */
  const addAsked: (string | null)[] = [];
  /** The locks and unlocks asked (#511), each with its path. */
  const worktreeChanges: string[] = [];
  /** What the Tab's worktree cleanup dialog was told (#759), and the pages it
   *  was shown in. */
  const cleanupHeard: string[] = [];
  const reads = vi.fn(async (_repo: string, _opts?: { hard?: boolean }) =>
    facts(filterStore.get(REPO), checkedOutElsewhere)
  );
  /** The app's column layout, over storage kept in memory. */
  const layoutStorage = fakeStorage();
  const layout = createSideViewLayoutStore(layoutStorage.open().global);
  /** Add a worktree on `branch` as git would: listed from then on. */
  const addOn = async (branch: string | null) => {
    addAsked.push(branch);
    const entry = await adds(branch);
    if (entry === null) return null;
    worktrees.push(entry);
    return entry.path;
  };
  const views = createSideViews({
    repo: stashRepo ?? REPO,
    post: (message) => {
      posted.push(message);
      if (message.command === "sideViewState") sent.push(message);
      else if (message.command === "sideViewStashFiles") filesSent.push(message);
    },
    branchFacts: { facts: reads },
    filterStore,
    repoSource: {
      getRepos: () => repos,
      updateRepoState: (repo, patch) => {
        const before = repos[repo];
        repos = { ...repos, [repo]: { ...before, ...patch } };
        views.repoStateWritten(before, repos[repo]);
      }
    },
    config: {
      ...ports.config,
      showRemoteBranches: () => true,
      repoSettingDefaults: () => ({
        ...ports.config.repoSettingDefaults(),
        showInactiveBranches: true,
        showMergedBranches: true
      })
    },
    l10n: { t: (key: string, ...args: unknown[]) => [key, ...args].join("|") },
    prompts: {
      showInformation: async (message: string) => {
        told.push(message);
        return undefined;
      },
      // Search Branch's: what it shows lands in `asked`, and it answers
      // `answers.pickMany` (labels checked; `undefined` dismisses).
      pickMany: ports.prompts.pickMany
    },
    clipboard: {
      writeText: async (text) => {
        copied.push(text);
      }
    },
    remoteCommands: {
      list: async () => [
        {
          name: "origin",
          fetchUrl: "https://example.com/a.git",
          pushUrl: "https://example.com/a.git"
        }
      ],
      add: async (repo) => void remoteCalls.push(["add", repo ?? ""]),
      editUrl: async (target) => void remoteCalls.push(["editUrl", target]),
      rename: async (target) => void remoteCalls.push(["rename", target]),
      remove: async (target) => void remoteCalls.push(["remove", target])
    },
    fetchRemote: async (repo, remote) => void remoteCalls.push(["fetch", `${repo} ${remote}`]),
    managePullRequestProviders: () => void remoteCalls.push(["managePullRequestProviders", ""]),
    viewReflog: async () => void remoteCalls.push(["viewReflog", ""]),
    layout,
    setShowRemoteBranches: (value) => void showRemote.push(value),
    stash: {
      git: stashClient?.client ?? NO_GIT,
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        }
      },
      prompts: ports.prompts,
      l10n: ports.l10n,
      mutate: async (work) => {
        mutations.push("start");
        try {
          await work();
        } finally {
          mutations.push("end");
        }
      }
    },
    stashWatch: {
      git: { gitPath: () => "git" },
      debounceMs: watchDebounceMs,
      // Where git would say it is, without asking: no repository on disk for
      // the branch tests, and nothing to wait out for the stash ones.
      findCommonDir: async (repo) => (stashRepo === undefined ? null : path.join(repo, ".git")),
      watch: (target, onEvent) => {
        watched.push({ target, onEvent });
        return { dispose: () => {} };
      }
    },
    openCommitDiff: async (request) => {
      diffs.push(request);
      return diffOpens;
    },
    worktrees: standalone
      ? null
      : {
          list,
          // The Tab refuses a worktree not to show now, by why (#610).
          switchTo: async (target) => {
            if (unusable[target] !== undefined) return { unusable: unusable[target] };
            switched.push(target);
            return "switched";
          },
          openInNewTab: async (target) => {
            if (unusable[target] !== undefined) return { unusable: unusable[target] };
            openedInNewTab.push(target);
            return null;
          },
          shownElsewhere,
          reveal: (target) => void revealed.push(target),
          listed: (entries) => {
            listings.push(entries);
            onListed(entries);
          },
          remove: async (target, listed) => void removed.push([target, listed[0]?.path ?? null]),
          asking: askingOn,
          add: addOn,
          addAtCommit: async (commit) => {
            addAsked.push(`commit ${commit}`);
            const entry = await adds(commit);
            if (entry === null) return null;
            worktrees.push(entry);
            return entry.path;
          },
          // As git would: what is listed from then on changes.
          lock: async (target) => {
            worktreeChanges.push(`lock ${target}`);
            const entry = worktrees.find((w) => w.path === target)!;
            entry.locked = true;
            entry.lockedReason = "asked";
            entry.prunable = false;
            return true;
          },
          unlock: async (target) => {
            worktreeChanges.push(`unlock ${target}`);
            const entry = worktrees.find((w) => w.path === target)!;
            entry.locked = false;
            entry.lockedReason = null;
            return true;
          },
          suggested,
          cleanup: {
            attach: (page) => void cleanupHeard.push(`attach ${page.repo}`),
            detach: (page) => void cleanupHeard.push(`detach ${page.repo}`),
            receive: async ({ command }) => void cleanupHeard.push(command),
            tabsChanged: () => void cleanupHeard.push("tabsChanged")
          }
        },
    // A standalone worktree Tab's add, opened in a Tab of its own (ruling
    // 592-1).
    standaloneAdd: standalone
      ? {
          add: addOn,
          openInNewTab: async (target) => {
            if (unusable[target] !== undefined) return { unusable: unusable[target] };
            openedInNewTab.push(target);
            return null;
          }
        }
      : null,
    formatDate: (unixSec) => `date ${unixSec}`,
    logger: { logError: (line) => told.push(`ERROR: ${line}`) },
    nowMs: () => NOW_SEC * 1000,
    ...(systemPath === undefined ? {} : { systemPath })
  });
  // Its watch's timer goes with it.
  onTestFinished(() => views.dispose());
  /** The state once both reads have landed. */
  const settled = async () => {
    await vi.waitFor(() => {
      const last = sent.at(-1);
      expect(last?.branches).not.toBeNull();
      expect(last?.remotes).not.toBeNull();
    });
    return sent.at(-1)!;
  };
  return {
    views,
    sent,
    posted,
    filesSent,
    told,
    copied,
    remoteCalls,
    showRemote,
    reads,
    filterStore,
    settled,
    asked,
    answers,
    diffs,
    mutations,
    watched,
    layout,
    layoutStorage,
    switched,
    openedInNewTab,
    revealed,
    removed,
    listings,
    addAsked,
    worktreeChanges,
    cleanupHeard,
    nextStashList: () => stashClient!.nextStashList(),
    holdNextStashList: () => stashClient!.holdNextStashList()
  };
}

/** The worktrees the page was sent last, as path, locked and badge. */
const lockedRows = (sent: SideViewStateMessage[]) =>
  sent.at(-1)?.worktrees?.map((w) => [w.path, w.locked, w.lockedLabel]);

/** Asked by the graph's dialog of a checkout, move or delete git refused
 *  while the worktree at `where` has the branch (#512). */
const askHoldingSwitch = (where: string) =>
  ({ command: "sideViewSwitchToHoldingWorktree", path: where }) as const;
const errorsShown = (asked: unknown[][]) => asked.filter((call) => call[0] === "showError");

const leafRefs = (message: SideViewStateMessage) => Object.keys(message.branches?.rows ?? {});

/** The rows Search Branch last showed, without their values. */
const searchRows = (asked: unknown[][]) =>
  asked.findLast((call) => call[0] === "pickMany")?.[1] as Record<string, unknown>[];

describe("the desktop side views' host half", () => {
  it("sends nothing until the page listens, then both views", async () => {
    const { views, sent, settled } = setUp();
    views.refresh();
    expect(sent).toEqual([]);

    views.receive({ command: "sideViewReady" });
    const state = await settled();

    expect(state).toMatchObject({
      command: "sideViewState",
      repo: REPO,
      remotes: [{ name: "origin", fetchUrl: "https://example.com/a.git" }],
      strings: { branches: "desktop.sideView.branches", groupRemote: "branchView.group.remote" }
    });
    expect(leafRefs(state).toSorted()).toEqual(["done", "main", "old", "remotes/origin/main"]);
  });

  it("words each branch as VS Code's TreeItem does", async () => {
    const { views, settled } = setUp();
    views.receive({ command: "sideViewReady" });
    const { rows } = (await settled()).branches!;

    expect(rows.main.description).toBe("branchView.current");
    expect(rows.old.description).toBe("branchView.age.month|1");
    expect(rows.done.tooltip).toBe("done\nbranchView.mergedInto|main");
    expect(rows["remotes/origin/main"]).toEqual({
      description: "",
      tooltip: "remotes/origin/main"
    });
  });

  it("names the other worktree that has a branch checked out in its tooltip and leaf (#508)", async () => {
    const { views, settled, reads, filterStore } = setUp();
    reads.mockImplementation(async () => ({
      ...facts(filterStore.get(REPO)),
      checkedOutElsewhere: { old: "/repos/alpha-old", done: "/repos/alpha-done" }
    }));
    views.receive({ command: "sideViewReady" });
    const { rows, roots } = (await settled()).branches!;

    expect(rows.old.tooltip).toBe("old\nbranchView.checkedOutElsewhere|/repos/alpha-old");
    expect(rows.done.tooltip).toBe(
      "done\nbranchView.mergedInto|main\nbranchView.checkedOutElsewhere|/repos/alpha-done"
    );
    expect(rows.main.tooltip).toBe("main");
    const leaf = (ref: string) =>
      roots
        .flatMap((n) => (n.type === "group" ? n.children : [n]))
        .find((n) => n.type === "leaf" && n.branch === ref);
    expect(leaf("old")).toMatchObject({ otherWorktreePath: "/repos/alpha-old" });
    expect(leaf("main")).toMatchObject({ isHead: true, otherWorktreePath: null });
  });

  it("stops sending while the page loads anew, until it listens again", async () => {
    const { views, sent, settled } = setUp();
    views.receive({ command: "sideViewReady" });
    await settled();
    const before = sent.length;

    views.pageLoading();
    views.refresh();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(sent).toHaveLength(before);
  });

  it("re-reads past the coalescing window when the user asks", async () => {
    const { views, reads, settled } = setUp();
    views.receive({ command: "sideViewReady" });
    await settled();

    views.receive({ command: "sideViewRefresh" });

    expect(reads).toHaveBeenLastCalledWith(REPO, { hard: true });
  });

  it("flips a toggle in the repository's state, and the view with it", async () => {
    const { views, settled, showRemote, sent } = setUp();
    views.receive({ command: "sideViewReady" });
    expect((await settled()).branches!.toggles.showMergedBranches).toBe(true);

    views.receive({ command: "sideViewToggle", field: "showMergedBranches" });

    await vi.waitFor(() => {
      expect(sent.at(-1)!.branches!.toggles.showMergedBranches).toBe(false);
      expect(leafRefs(sent.at(-1)!)).not.toContain("done");
    });
    // Only the remote branches are the graph's business.
    expect(showRemote).toEqual([]);
    views.receive({ command: "sideViewToggle", field: "showRemoteBranches" });
    expect(showRemote).toEqual([false]);
  });

  it("writes its own repository's filter, and follows a filter written anywhere", async () => {
    const { views, filterStore, settled, sent } = setUp();
    views.receive({ command: "sideViewReady" });
    await settled();

    void views.receive({
      command: "sideViewSetFilter",
      repo: "/repos/other",
      branches: ["main"],
      seq: 1
    });
    expect(filterStore.get(REPO)).toEqual([]);

    void views.receive({ command: "sideViewSetFilter", repo: REPO, branches: ["old"], seq: 2 });
    expect(filterStore.get(REPO)).toEqual(["old"]);
    // Sent with the number of the ask it follows.
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ branches: { filter: ["old"] }, filterSeq: 2 })
    );

    // An ask that moves nothing is still owed word that it was taken.
    const before = sent.length;
    void views.receive({ command: "sideViewSetFilter", repo: REPO, branches: ["old"], seq: 3 });
    expect(sent).toHaveLength(before + 1);
    expect(sent.at(-1)).toMatchObject({ filterSeq: 3 });

    // The graph's filter chip, through the dispatch's hook.
    views.showAll("/repos/other");
    expect(filterStore.get(REPO)).toEqual(["old"]);
    views.showAll(REPO);
    expect(filterStore.get(REPO)).toEqual([]);
    await vi.waitFor(() => expect(sent.at(-1)!.branches!.filter).toEqual([]));
  });

  // --- Search Branch (#459) -------------------------------------------------

  it("lists the tree's branches for Search Branch as VS Code's does: remote first, each group named, the filter checked", async () => {
    const { views, settled, filterStore, asked, answers } = setUp();
    filterStore.set(REPO, ["old"]);
    views.receive({ command: "sideViewReady" });
    await settled();
    answers.pickMany = undefined;

    await views.receive({ command: "sideViewSearch" });

    expect(searchRows(asked)).toEqual([
      { label: "origin/main", picked: false, separatorAbove: "branchView.group.remote" },
      {
        label: "main",
        description: "branchView.current",
        picked: false,
        separatorAbove: "branchView.group.local"
      },
      { label: "done", picked: false },
      { label: "old", picked: true }
    ]);
    expect(asked.find((call) => call[0] === "pickMany")?.[2]).toEqual({
      placeholder: "branchView.search.placeholder",
      matchOnDescription: true
    });
  });

  it("lists only what the toggles leave in the tree, and no group names with one group", async () => {
    const { views, settled, sent, asked, answers, reads, filterStore } = setUp();
    // What branch facts list with the remote branches not shown.
    reads.mockImplementation(async () => ({
      ...facts(filterStore.get(REPO)),
      branches: ["main", "old", "done"]
    }));
    views.receive({ command: "sideViewReady" });
    await settled();
    views.receive({ command: "sideViewToggle", field: "showMergedBranches" });
    await vi.waitFor(() => expect(leafRefs(sent.at(-1)!)).not.toContain("done"));
    answers.pickMany = undefined;

    await views.receive({ command: "sideViewSearch" });

    expect(searchRows(asked)).toEqual([
      { label: "main", description: "branchView.current", picked: false },
      { label: "old", picked: false }
    ]);
  });

  it("makes what Search Branch checked the filter, the graph reloaded once and the highlight with it", async () => {
    const { views, settled, sent, filterStore, answers } = setUp();
    views.receive({ command: "sideViewReady" });
    await settled();
    const changes: string[][] = [];
    filterStore.onDidChangeFilter((change) => changes.push(change.branches));
    answers.pickMany = ["origin/main", "old"];

    await views.receive({ command: "sideViewSearch" });

    expect(filterStore.get(REPO)).toEqual(["remotes/origin/main", "old"]);
    // One write, so one reload of the graph, which follows the store.
    expect(changes).toEqual([["remotes/origin/main", "old"]]);
    await vi.waitFor(() =>
      expect(sent.at(-1)!.branches!.filter).toEqual(["remotes/origin/main", "old"])
    );
  });

  it("shows all when Search Branch is answered with nothing checked, and writes nothing when dismissed", async () => {
    const { views, settled, filterStore, answers } = setUp();
    filterStore.set(REPO, ["old", "done"]);
    views.receive({ command: "sideViewReady" });
    await settled();
    const changes: string[][] = [];
    filterStore.onDidChangeFilter((change) => changes.push(change.branches));

    answers.pickMany = undefined;
    await views.receive({ command: "sideViewSearch" });
    expect(filterStore.get(REPO)).toEqual(["old", "done"]);
    expect(changes).toEqual([]);

    answers.pickMany = [];
    await views.receive({ command: "sideViewSearch" });
    expect(filterStore.get(REPO)).toEqual([]);
    expect(changes).toEqual([[]]);
  });

  it("runs the instance's View Reflog from the Branches view's More Actions", async () => {
    const { views, remoteCalls } = setUp();

    await views.receive({ command: "sideViewViewReflog" });

    expect(remoteCalls).toEqual([["viewReflog", ""]]);
  });

  // --- The column's layout (#459) -----------------------------------------

  it("tells the page the app's layout once it listens, and every change after, from anywhere", async () => {
    const { views, posted, layout, settled } = setUp();
    layout.setShown(false);
    expect(posted).toEqual([]);

    views.receive({ command: "sideViewReady" });
    await settled();
    expect(posted[0]).toEqual({
      command: "sideViewLayout",
      layout: { width: 260, shown: false },
      resizeSeq: 0
    });

    // The View menu's Side Views, and a width dragged in another Tab.
    layout.setShown(true);
    layout.setWidth(400);
    const layouts = posted.filter((m) => m.command === "sideViewLayout");
    expect(layouts.slice(1)).toEqual([
      { command: "sideViewLayout", layout: { width: 260, shown: true }, resizeSeq: 0 },
      { command: "sideViewLayout", layout: { width: 400, shown: true }, resizeSeq: 0 }
    ]);
  });

  it("says which of the page's own resizes each layout follows, counted afresh when the page loads again", async () => {
    const { views, posted, layout, settled } = setUp();
    views.receive({ command: "sideViewReady" });
    await settled();
    const layouts = () => posted.filter((m) => m.command === "sideViewLayout");

    await views.receive({ command: "sideViewResize", width: 270, seq: 1 });
    await views.receive({ command: "sideViewResize", width: 280, seq: 2 });
    expect(layouts().slice(1)).toEqual([
      { command: "sideViewLayout", layout: { width: 270, shown: true }, resizeSeq: 1 },
      { command: "sideViewLayout", layout: { width: 280, shown: true }, resizeSeq: 2 }
    ]);

    // Reloaded: its resizes count from 1 again, so the host's from 0.
    views.receive({ command: "sideViewReady" });
    await settled();
    layout.setShown(false);
    expect(layouts().at(-1)).toEqual({
      command: "sideViewLayout",
      layout: { width: 280, shown: false },
      resizeSeq: 0
    });
  });

  it("keeps the width the page's column was dragged to, held to its bounds", async () => {
    const { views, layout, layoutStorage } = setUp();

    await views.receive({ command: "sideViewResize", width: 333.4, seq: 1 });
    expect(layout.get().width).toBe(333);
    await views.receive({ command: "sideViewResize", width: 20, seq: 2 });
    expect(layout.get().width).toBe(160);
    await views.receive({ command: "sideViewResize", width: 5000, seq: 3 });
    expect(layout.get().width).toBe(600);

    // What a Tab opened later reads.
    expect(createSideViewLayoutStore(layoutStorage.open().global).get()).toEqual({
      width: 600,
      shown: true
    });
  });

  it("keeps the views the page's user opened or closed, for a Tab opened later, and tells no Tab", async () => {
    const { views, posted, layout, layoutStorage, settled } = setUp();
    views.receive({ command: "sideViewReady" });
    await settled();
    const layoutsBefore = posted.filter((m) => m.command === "sideViewLayout").length;

    await views.receive({ command: "sideViewSectionOpen", section: "remotes", open: true });
    await views.receive({ command: "sideViewSectionOpen", section: "stashes", open: false });
    await views.receive({ command: "sideViewSectionOpen", section: "changes", open: false });
    expect(layout.getSections()).toEqual({ remotes: true, stashes: false, changes: false });

    // A Tab already open keeps its views as its user left them.
    expect(posted.filter((m) => m.command === "sideViewLayout")).toHaveLength(layoutsBefore);
    // What a Tab opened later reads.
    expect(createSideViewLayoutStore(layoutStorage.open().global).getSections()).toEqual({
      remotes: true,
      stashes: false,
      changes: false
    });
  });

  it("keeps the order the page's user dragged the views into, and tells every Tab once it listens", async () => {
    const { views, posted, layout, layoutStorage, settled } = setUp();
    const orders = () => posted.filter((m) => m.command === "sideViewOrder");
    // Not before the page listens.
    layout.setOrder(["remotes", "changes", "branches", "stashes", "worktrees"]);
    expect(orders()).toEqual([]);
    views.receive({ command: "sideViewReady" });
    await settled();

    await views.receive({
      command: "sideViewSectionOrder",
      order: ["changes", "remotes", "branches", "stashes", "worktrees"]
    });
    expect(layout.getOrder()).toEqual(["changes", "remotes", "branches", "stashes", "worktrees"]);
    // Every Tab follows, the one that dragged it among them.
    expect(orders()).toEqual([
      {
        command: "sideViewOrder",
        order: ["changes", "remotes", "branches", "stashes", "worktrees"]
      }
    ]);
    // The same order again moves nothing, and tells nothing.
    await views.receive({
      command: "sideViewSectionOrder",
      order: ["changes", "remotes", "branches", "stashes", "worktrees"]
    });
    expect(orders()).toHaveLength(1);
    // What a Tab opened later reads.
    expect(createSideViewLayoutStore(layoutStorage.open().global).getOrder()).toEqual([
      "changes",
      "remotes",
      "branches",
      "stashes",
      "worktrees"
    ]);
  });

  it("says why a batch action had nothing left to act on", () => {
    const { views, told } = setUp();

    views.receive({
      command: "sideViewNoTargets",
      skipped: [{ ref: "remotes/origin/main", reason: "remote" }]
    });

    expect(told).toEqual(["branchView.batch.noTargets dialog.batch.skippedRemote|origin/main"]);
  });

  // Every selected branch held by another worktree (#507): the page's request
  // must pass the host's check, or the batch would end in silence.
  it("says why when every selected branch is checked out in another worktree", () => {
    const { views, told } = setUp();
    const request: unknown = {
      command: "sideViewNoTargets",
      skipped: [{ ref: "held", reason: "checkedOutElsewhere" }]
    };

    expect(isSideViewRequest(request), "the host takes the page's request").toBe(true);
    if (isSideViewRequest(request)) views.receive(request);

    expect(told).toEqual([
      "branchView.batch.noTargets dialog.batch.skippedCheckedOutElsewhere|held"
    ]);
  });

  it("runs a remote's commands in core on the remote as it was listed", async () => {
    const { views, settled, remoteCalls, copied } = setUp();
    views.receive({ command: "sideViewReady" });
    await settled();
    const origin = { repo: REPO, name: "origin", fetchUrl: "https://example.com/a.git" };

    views.receive({ command: "sideViewRemote", action: "editUrl", name: "origin" });
    views.receive({ command: "sideViewRemote", action: "rename", name: "origin" });
    views.receive({ command: "sideViewRemote", action: "remove", name: "origin" });
    views.receive({ command: "sideViewRemote", action: "fetch", name: "origin" });
    views.receive({ command: "sideViewRemote", action: "copyUrl", name: "origin" });
    // Not listed: nothing to act on.
    views.receive({ command: "sideViewRemote", action: "remove", name: "upstream" });
    views.receive({ command: "sideViewAddRemote" });
    views.receive({ command: "sideViewManagePullRequestProviders" });

    expect(remoteCalls).toEqual([
      ["editUrl", origin],
      ["rename", origin],
      ["remove", origin],
      ["fetch", `${REPO} origin`],
      ["add", REPO],
      ["managePullRequestProviders", ""]
    ]);
    expect(copied).toEqual(["https://example.com/a.git"]);
  });
});

// The Stash view (#400), on a real repository: what it lists and runs is
// core's stash list, as VS Code's Stash view's is.
// #506: the Worktrees view's host half.
describe("the desktop Worktrees view's host half", () => {
  const LINKED = "/repos/alpha-feature";
  const DETACHED = "/repos/alpha-detached";
  const GONE = "/repos/alpha-gone";
  const listed = () => [
    worktree(REPO, { branch: "main" }),
    worktree(LINKED, { branch: "feature/x", locked: true, lockedReason: "on a USB disk" }),
    worktree(DETACHED, { detached: true }),
    worktree(GONE, {
      branch: "old",
      prunable: true,
      prunableReason: "gitdir file points to non-existent location"
    })
  ];
  /** The state once the worktrees are listed. */
  const listedState = async (sent: SideViewStateMessage[]) => {
    await vi.waitFor(() => expect(sent.at(-1)?.worktrees).not.toBeNull());
    return sent.at(-1)!;
  };

  it("lists the worktrees, the main one first, worded, the Tab's own marked current", async () => {
    const { views, sent, listings } = setUp({}, { worktrees: listed() });
    await views.receive({ command: "sideViewReady" });
    const { worktrees, strings } = await listedState(sent);

    expect(strings).toMatchObject({ worktrees: "desktop.sideView.worktrees" });
    expect(worktrees).toEqual([
      {
        path: REPO,
        main: true,
        current: true,
        label: "alpha",
        description: `desktop.worktree.current · main · ${REPO}`,
        locked: false,
        lockedLabel: "",
        prunable: false,
        switchable: true,
        elsewhere: false,
        removeRefused: "desktop.worktree.cannotRemove.main",
        cleanupCandidate: false,
        tooltip: `${REPO}\ndesktop.worktree.main\nmain`
      },
      expect.objectContaining({
        path: LINKED,
        main: false,
        current: false,
        description: `feature/x · ${LINKED}`,
        locked: true,
        // Its badge, with the reason (#511).
        lockedLabel: "desktop.worktree.lockedBecause|on a USB disk",
        switchable: true,
        tooltip: `${LINKED}\ndesktop.worktree.linked\nfeature/x\ndesktop.worktree.lockedBecause|on a USB disk`
      }),
      // Detached: its commit's short SHA where a branch would be.
      expect.objectContaining({ path: DETACHED, description: `0123456 · ${DETACHED}` }),
      expect.objectContaining({
        path: GONE,
        prunable: true,
        switchable: false,
        tooltip: `${GONE}\ndesktop.worktree.linked\nold\ndesktop.worktree.prunable\ngitdir file points to non-existent location`
      })
    ]);
    // What the Tab may switch to, told to the instance.
    expect(listings.at(-1)?.map((entry) => entry.path)).toEqual([REPO, LINKED, DETACHED, GONE]);
  });

  it("lists a submodule Tab's own folder as its current worktree, not the git dir git lists in its place (#612)", async () => {
    const library = toRepoPath(makeRepo());
    const superproject = toRepoPath(makeRepo());
    onTestFinished(() => [superproject, library].forEach(rmrf));
    git(["-c", "protocol.file.allow=always", "submodule", "add", library, "sub"], superproject);
    const sub = `${superproject}/sub`;
    const { views, sent } = setUp(
      {},
      { stashRepo: sub, list: () => loadWorktrees(simpleGit(sub)) }
    );
    await views.receive({ command: "sideViewReady" });
    const { worktrees } = await listedState(sent);

    expect(worktrees!.map((row) => [row.path, row.current, row.switchable])).toEqual([
      [sub, true, true]
    ]);
  });

  it("switches the Tab to a listed worktree, and does nothing for its own", async () => {
    const { views, sent, switched, asked } = setUp({}, { worktrees: listed() });
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    await views.receive({ command: "sideViewWorktree", action: "switch", path: REPO });
    await views.receive({ command: "sideViewWorktree", action: "switch", path: LINKED });

    expect(switched).toEqual([LINKED]);
    expect(asked.filter((call) => call[0] === "showError")).toEqual([]);
  });

  it("says why a worktree cannot be switched to, and stays", async () => {
    const { views, sent, switched, asked } = setUp(
      {},
      {
        worktrees: listed(),
        unusable: { [DETACHED]: "notWorkingTree", [GONE]: "prunable", [LINKED]: "otherRepository" }
      }
    );
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    await views.receive({ command: "sideViewWorktree", action: "switch", path: DETACHED });
    await views.receive({ command: "sideViewWorktree", action: "switch", path: GONE });
    // A folder now another repository's: the graph's own ask is refused too.
    expect(await views.switchWorktree(LINKED)).toBe("refused");

    expect(switched).toEqual([]);
    expect(asked.filter((call) => call[0] === "showError")).toEqual([
      ["showError", `desktop.worktree.cannotSwitch.notWorkingTree|${DETACHED}`],
      ["showError", `desktop.worktree.cannotSwitch.prunable|${GONE}`],
      ["showError", `desktop.worktree.cannotSwitch.otherRepository|${LINKED}`]
    ]);
  });

  it.each([
    "bare",
    "prunable",
    "missing",
    "notWorkingTree",
    "otherRepository",
    "notListed"
  ] as const)(
    "says the Tab's refusal of a worktree %s alike: asked by the graph, switched to in the view, or opened in a Tab of its own (#610)",
    async (why) => {
      const { views, sent, switched, openedInNewTab, asked } = setUp(
        {},
        { worktrees: listed(), unusable: { [LINKED]: why } }
      );
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);

      expect(await views.switchWorktree(LINKED)).toBe("refused");
      await views.receive({ command: "sideViewWorktree", action: "switch", path: LINKED });
      await views.receive({ command: "sideViewWorktree", action: "openInNewTab", path: LINKED });

      expect([switched, openedInNewTab]).toEqual([[], []]);
      expect(asked.filter((call) => call[0] === "showError")).toEqual([
        ["showError", `desktop.worktree.cannotSwitch.${why}|${LINKED}`],
        ["showError", `desktop.worktree.cannotSwitch.${why}|${LINKED}`],
        ["showError", `desktop.worktree.cannotOpen.${why}|${LINKED}`]
      ]);
    }
  );

  it("does nothing at all for a path it did not list last", async () => {
    const { views, sent, switched, revealed, copied, asked } = setUp({}, { worktrees: listed() });
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    await Promise.all(
      (["switch", "reveal", "copyPath"] as const).flatMap((action) => [
        views.receive({ command: "sideViewWorktree", action, path: "/somewhere/else" }),
        // Another spelling of a listed one is not what was listed either.
        views.receive({ command: "sideViewWorktree", action, path: `${LINKED}/` })
      ])
    );
    expect(await views.switchWorktree("/somewhere/else")).toBe("refused");

    expect(switched).toEqual([]);
    expect(revealed).toEqual([]);
    expect(copied).toEqual([]);
    expect(asked.filter((call) => call[0] === "showError")).toEqual([]);
  });

  it("reveals a worktree's folder unless git says it is not there, and copies its path", async () => {
    const { views, sent, revealed, copied } = setUp({}, { worktrees: listed() });
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    await views.receive({ command: "sideViewWorktree", action: "reveal", path: LINKED });
    await views.receive({ command: "sideViewWorktree", action: "reveal", path: GONE });
    await views.receive({ command: "sideViewWorktree", action: "copyPath", path: GONE });

    // As the host's system spells them: backslashes on Windows (#613).
    expect(revealed).toEqual([path.normalize(LINKED)]);
    expect(copied).toEqual([path.normalize(GONE)]);
  });

  it("copies a worktree's path in the spelling Reveal hands the system: git's C:/x/y as C:\\x\\y (#613)", async () => {
    const listedAs = "C:/x/y";
    const { views, sent, revealed, copied } = setUp(
      {},
      {
        worktrees: [worktree("C:/x/main", { branch: "main" }), worktree(listedAs)],
        systemPath: path.win32
      }
    );
    await views.receive({ command: "sideViewReady" });
    await vi.waitFor(() => expect(sent.at(-1)?.worktrees).toHaveLength(2));

    await views.receive({ command: "sideViewWorktree", action: "copyPath", path: listedAs });
    await views.receive({ command: "sideViewWorktree", action: "reveal", path: listedAs });

    expect(copied).toEqual(["C:\\x\\y"]);
    expect(revealed).toEqual(["C:\\x\\y"]);
  });

  it("marks each worktree another Tab shows, told again whenever the Tabs change (#516)", async () => {
    const elsewhere = new Set([LINKED]);
    const { views, sent } = setUp({}, { worktrees: listed(), elsewhere });
    await views.receive({ command: "sideViewReady" });
    const { worktrees, strings } = await listedState(sent);

    expect(strings).toMatchObject({
      openWorktreeInNewTab: "desktop.sideView.openWorktreeInNewTab",
      alreadyInThisTab: "desktop.worktree.alreadyInThisTab"
    });
    expect(worktrees?.map((w) => [w.path, w.elsewhere])).toEqual([
      [REPO, false],
      [LINKED, true],
      [DETACHED, false],
      [GONE, false]
    ]);
    expect(worktrees?.[1].description).toBe(
      `desktop.worktree.openElsewhere · feature/x · ${LINKED}`
    );

    // Its Tab closed, another opened on the detached one.
    elsewhere.clear();
    elsewhere.add(DETACHED);
    const before = sent.length;
    views.tabsChanged();

    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1)?.worktrees?.map((w) => w.elsewhere)).toEqual([false, false, true, false]);
  });

  it("marks a worktree another Tab shows under a link's spelling, resolving no spelling on the main process's thread as it sends (#613)", async () => {
    const parent = makeTempDir("ging-side-views-showing-");
    onTestFinished(() => rmrf(parent));
    // As git lists it: the folder's own spelling.
    const linked = toRepoPath(fs.realpathSync.native(makeTempDir("ging-side-views-linked-")));
    onTestFinished(() => rmrf(linked));
    // The other Tab was opened on it through a link, and keeps that spelling.
    const alias = toRepoPath(path.join(parent, "alias"));
    fs.symlinkSync(linked, alias, "junction");
    /** The main process's own resolving of a spelling, on its thread: what
     *  the window's `resolve` asks. Never to run as the view sends. */
    let resolvedOnThread = 0;
    const onThread: Realpath = () => {
      resolvedOnThread += 1;
      throw new Error("a spelling resolved on the main process's thread");
    };
    type FakeTab = { id: number; repo: string; content: { worktree: string; page: object } };
    const own: FakeTab = { id: 1, repo: "own", content: { worktree: REPO, page: {} } };
    const other: FakeTab = { id: 2, repo: "other", content: { worktree: alias, page: {} } };
    const window = {
      tabs: { list: () => [own, other] },
      resolve: (folder: string) =>
        resolveToKnownRepo(
          folder,
          [own, other].map((tab) => tab.content.worktree),
          onThread
        ) ?? folder
    } as unknown as Pick<TabWindow<unknown, never, never>, "tabs" | "resolve">;
    let views: SideViews | undefined;
    const showing = createTabsShowing({
      window: () => window,
      known: () => [],
      onLearned: () => views?.tabsChanged()
    });
    const set = setUp(
      {},
      {
        worktrees: [worktree(REPO, { branch: "main" }), worktree(linked, { branch: "x" })],
        shownElsewhere: (target) =>
          showing.shownElsewhere(target, (tab) => tab === (own as unknown)),
        askingOn: (target) => showing.asking(target, () => false),
        onListed: (entries) => void showing.learn(entries.map((entry) => entry.path))
      }
    );
    views = set.views;

    await views.receive({ command: "sideViewReady" });

    await vi.waitFor(() =>
      expect(set.sent.at(-1)?.worktrees?.map((w) => [w.path, w.elsewhere])).toEqual([
        [REPO, false],
        [linked, true]
      ])
    );
    expect(resolvedOnThread).toBe(0);
  });

  it("marks the worktrees the cleanup would suggest once that is read, saying why, but none locked", async () => {
    const entries = listed();
    const { views, sent } = setUp(
      {},
      {
        worktrees: entries,
        suggested: async ([, linked, detached, gone]) => [
          suggestion(linked, { merged: true }),
          suggestion(detached, { merged: true, inactive: true }),
          suggestion(gone)
        ]
      }
    );
    await views.receive({ command: "sideViewReady" });

    const rows = sent.at(-1)!.worktrees!;
    expect(rows.map((w) => [w.path, w.cleanupCandidate])).toEqual([
      [REPO, false],
      [LINKED, false],
      [DETACHED, true],
      [GONE, true]
    ]);
    expect(rows[2].tooltip.split("\n").slice(-2)).toEqual([
      "dialog.cleanup.factMerged",
      "dialog.cleanup.factInactive"
    ]);
    // Prunable is said once.
    expect(rows[3].tooltip.split("desktop.worktree.prunable")).toHaveLength(2);
  });

  it("drops the mark once the worktree has moved to another commit, until it is read again", async () => {
    const entries = listed();
    /** What each read answers, in turn: the second is held back. */
    let answer!: (rows: WorktreeCleanupRow[]) => void;
    const second = new Promise<WorktreeCleanupRow[]>((resolve) => (answer = resolve));
    const answers = [Promise.resolve([suggestion(entries[2], { merged: true })]), second];
    const { views, sent } = setUp(
      {},
      { worktrees: entries, suggested: async () => answers.shift() ?? [] }
    );
    const marked = () => sent.at(-1)?.worktrees?.[2].cleanupCandidate;
    await views.receive({ command: "sideViewReady" });
    expect(marked()).toBe(true);

    entries[2] = { ...entries[2], head: "f".repeat(40) };
    const refreshed = views.receive({ command: "sideViewRefresh" });
    await vi.waitFor(() => expect(marked()).toBe(false));
    answer([suggestion(entries[2], { inactive: true })]);
    await refreshed;
    expect(marked()).toBe(true);
  });

  it("lists the worktrees all the same when it cannot tell which to clean up, and logs why", async () => {
    const { views, sent, told } = setUp(
      {},
      {
        worktrees: listed(),
        suggested: async () => {
          throw new Error("no git");
        }
      }
    );
    await views.receive({ command: "sideViewReady" });
    expect(sent.at(-1)?.worktrees?.map((w) => w.cleanupCandidate)).toEqual(
      listed().map(() => false)
    );
    expect(told.join()).toContain("no git");
  });

  it("never marks its own worktree as shown by another Tab, even when told so (#654)", async () => {
    // Asked of every Tab's worktree, its own included.
    const elsewhere = new Set([REPO, LINKED]);
    const { views, sent } = setUp({}, { worktrees: listed(), elsewhere });
    await views.receive({ command: "sideViewReady" });
    const { worktrees } = await listedState(sent);

    expect(worktrees?.map((w) => [w.path, w.current, w.elsewhere])).toEqual([
      [REPO, true, false],
      [LINKED, false, true],
      [DETACHED, false, false],
      [GONE, false, false]
    ]);
    expect(worktrees?.[0].description).toBe(`desktop.worktree.current · main · ${REPO}`);
    expect(worktrees?.[0].description).not.toContain("desktop.worktree.openElsewhere");
  });

  it("opens a listed worktree in a Tab of its own, not its own, and says why one cannot be (#516)", async () => {
    const { views, sent, openedInNewTab, switched, asked } = setUp(
      {},
      { worktrees: listed(), unusable: { [DETACHED]: "notWorkingTree" } }
    );
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    await views.receive({ command: "sideViewWorktree", action: "openInNewTab", path: LINKED });
    await views.receive({ command: "sideViewWorktree", action: "openInNewTab", path: REPO });
    await views.receive({ command: "sideViewWorktree", action: "openInNewTab", path: DETACHED });
    await views.receive({ command: "sideViewWorktree", action: "openInNewTab", path: "/else" });

    expect(openedInNewTab).toEqual([LINKED]);
    expect(switched).toEqual([]);
    expect(asked.filter((call) => call[0] === "showError")).toEqual([
      ["showError", `desktop.worktree.cannotOpen.notWorkingTree|${DETACHED}`]
    ]);
  });

  it("has no Worktrees view in a standalone worktree Tab, and switches nowhere (#516)", async () => {
    const { views, settled, sent, listings } = setUp({}, { standalone: true, worktrees: listed() });
    await views.receive({ command: "sideViewReady" });
    await settled();

    expect(sent.at(-1)).toMatchObject({ worktrees: null, worktreesShown: false });
    expect(listings).toEqual([]);
    expect(await views.switchWorktree(LINKED)).toBe("refused");
  });

  describe("locking, unlocking and pruning (#511)", () => {
    it("locks a linked worktree, then shows it locked with its reason; unlocks it, and the mark goes", async () => {
      const { views, sent, worktreeChanges } = setUp({}, { worktrees: listed() });
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);

      await views.receive({ command: "sideViewWorktree", action: "lock", path: DETACHED });
      expect(lockedRows(sent)?.[2]).toEqual([
        DETACHED,
        true,
        "desktop.worktree.lockedBecause|asked"
      ]);

      await views.receive({ command: "sideViewWorktree", action: "unlock", path: DETACHED });
      expect(lockedRows(sent)?.[2]).toEqual([DETACHED, false, ""]);
      expect(worktreeChanges).toEqual([`lock ${DETACHED}`, `unlock ${DETACHED}`]);
    });

    it("locks the Tab's own worktree when it is a linked one", async () => {
      const own = worktree(REPO, { branch: "main" });
      const { views, sent, worktreeChanges } = setUp(
        {},
        { worktrees: [worktree("/repos/main", { branch: "trunk" }), own] }
      );
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);

      await views.receive({ command: "sideViewWorktree", action: "lock", path: REPO });

      expect(worktreeChanges).toEqual([`lock ${REPO}`]);
      expect(sent.at(-1)?.worktrees?.[1]).toMatchObject({ current: true, locked: true });
    });

    it("neither locks nor unlocks the main worktree, nor locks a locked one or unlocks one not locked", async () => {
      const worktrees = listed();
      // The main one locked, as a page could claim: still never unlocked.
      worktrees[0].locked = true;
      const { views, sent, worktreeChanges } = setUp({}, { worktrees });
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);

      await views.receive({ command: "sideViewWorktree", action: "lock", path: REPO });
      await views.receive({ command: "sideViewWorktree", action: "unlock", path: REPO });
      await views.receive({ command: "sideViewWorktree", action: "lock", path: LINKED });
      await views.receive({ command: "sideViewWorktree", action: "unlock", path: DETACHED });
      await views.receive({ command: "sideViewWorktree", action: "lock", path: "/somewhere" });

      expect(worktreeChanges).toEqual([]);
    });

    it("does none of them in a standalone worktree Tab (#516)", async () => {
      const { views, settled, worktreeChanges } = setUp(
        {},
        { standalone: true, worktrees: listed() }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();

      await views.receive({ command: "sideViewWorktree", action: "unlock", path: LINKED });

      expect(worktreeChanges).toEqual([]);
    });

    it("hands the worktree cleanup dialog its page, its requests and the Tabs' changes (#759)", async () => {
      const { views, settled, cleanupHeard } = setUp({}, { worktrees: listed() });
      await views.receive({ command: "sideViewReady" });
      const { strings } = await settled();
      expect(strings.cleanUpWorktrees).toBe("desktop.sideView.cleanUpWorktrees");

      await views.receive({ command: "sideViewCleanUpWorktrees" });
      await views.receive({ command: "sideViewWorktreeCleanupClose" });
      views.tabsChanged();
      views.pageLoading();
      expect(cleanupHeard).toEqual([
        `attach ${REPO}`,
        "sideViewCleanUpWorktrees",
        "sideViewWorktreeCleanupClose",
        "tabsChanged",
        `detach ${REPO}`
      ]);
    });

    it("words Lock, Unlock and why the main worktree's are greyed out", async () => {
      const { views, settled } = setUp({}, { worktrees: listed() });
      await views.receive({ command: "sideViewReady" });
      const { strings } = await settled();

      expect(strings).toMatchObject({
        lockWorktree: "desktop.sideView.lockWorktree",
        unlockWorktree: "desktop.sideView.unlockWorktree",
        mainWorktreeNotLocked: "desktop.worktree.mainNotLocked"
      });
    });
  });

  it("offers Remove on a linked worktree, saying why not on the main one, a locked one and one whose Tab waits for an answer (#510)", async () => {
    const asking = new Set([DETACHED]);
    const { views, sent } = setUp({}, { worktrees: listed(), asking });
    await views.receive({ command: "sideViewReady" });
    const { strings } = await listedState(sent);

    expect(strings).toMatchObject({ removeWorktree: "desktop.sideView.removeWorktree" });
    expect(sent.at(-1)?.worktrees?.map((w) => [w.path, w.removeRefused])).toEqual([
      [REPO, "desktop.worktree.cannotRemove.main"],
      [LINKED, "desktop.worktree.cannotRemove.locked"],
      [DETACHED, "desktop.worktree.cannotRemove.asking"],
      // Its folder gone: git lets go of it all the same.
      [GONE, null]
    ]);

    // Answered: told again, as when the Tabs change.
    asking.clear();
    views.tabsChanged();
    expect(sent.at(-1)?.worktrees?.[2].removeRefused).toBeNull();
  });

  it("removes a listed worktree it offers to, git run in the main worktree, and none it does not (#510)", async () => {
    const { views, sent, removed } = setUp(
      {},
      { worktrees: listed(), asking: new Set([DETACHED]) }
    );
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    // A page is not to be taken at its word: none greyed out is removed.
    for (const target of [REPO, LINKED, DETACHED, "/else", `${GONE}/`]) {
      // eslint-disable-next-line no-await-in-loop -- each settled before the next is asked
      await views.receive({ command: "sideViewWorktree", action: "remove", path: target });
    }
    await views.receive({ command: "sideViewWorktree", action: "remove", path: GONE });

    expect(removed).toEqual([[GONE, REPO]]);
  });

  it("offers no Remove on the Tab's own worktree when there is no main working tree to go back to (#510)", async () => {
    const BARE = "/repos/alpha.git";
    const OTHER = "/repos/alpha-other";
    const { views, sent, removed } = setUp(
      {},
      {
        worktrees: [
          worktree(BARE, { bare: true }),
          worktree(REPO, { branch: "x" }),
          worktree(OTHER, { branch: "y" })
        ]
      }
    );
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    expect(sent.at(-1)?.worktrees?.map((w) => [w.path, w.removeRefused])).toEqual([
      [BARE, "desktop.worktree.cannotRemove.main"],
      [REPO, "desktop.worktree.cannotRemove.noMain"],
      [OTHER, null]
    ]);
    await views.receive({ command: "sideViewWorktree", action: "remove", path: REPO });
    await views.receive({ command: "sideViewWorktree", action: "remove", path: OTHER });
    // Git runs in the bare repository, which a worktree can be removed from.
    expect(removed).toEqual([[OTHER, BARE]]);
  });

  it("offers no Remove on the Tab's own worktree while the main worktree is open in another Tab (#510)", async () => {
    const MAIN = "/repos/alpha-main";
    const OTHER = "/repos/alpha-other";
    const { views, sent, removed } = setUp(
      {},
      {
        worktrees: [
          worktree(MAIN, { branch: "main" }),
          worktree(REPO, { branch: "x" }),
          worktree(OTHER, { branch: "y" })
        ],
        elsewhere: new Set([MAIN])
      }
    );
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    expect(sent.at(-1)?.worktrees?.map((w) => [w.path, w.removeRefused])).toEqual([
      [MAIN, "desktop.worktree.cannotRemove.main"],
      [REPO, "desktop.worktree.cannotRemove.mainElsewhere"],
      // Another worktree goes without this Tab leaving its own.
      [OTHER, null]
    ]);
    await views.receive({ command: "sideViewWorktree", action: "remove", path: REPO });
    await views.receive({ command: "sideViewWorktree", action: "remove", path: OTHER });
    expect(removed).toEqual([[OTHER, MAIN]]);
  });

  describe("adding a worktree (#509)", () => {
    const ADDED = "/repos/alpha-new";
    const added = (branch: string | null) => worktree(ADDED, { branch: branch ?? "picked" });

    it("adds one asked for, then switches the Tab to it once listed", async () => {
      const { views, sent, settled, switched, addAsked, listings } = setUp(
        {},
        { worktrees: listed(), adds: added }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();
      await listedState(sent);

      await views.receive({ command: "sideViewAddWorktree", branch: null });

      expect(addAsked).toEqual([null]);
      // Listed first, so it is one the Tab may switch to.
      expect(listings.at(-1)?.map((entry) => entry.path)).toContain(ADDED);
      expect(sent.at(-1)?.worktrees?.map((row) => row.path)).toContain(ADDED);
      expect(switched).toEqual([ADDED]);
    });

    it.each(["old", "remotes/origin/main"])(
      "adds one on %s, a branch listed, then switches to it",
      async (branch) => {
        const { views, settled, switched, addAsked } = setUp(
          {},
          { worktrees: listed(), adds: added }
        );
        await views.receive({ command: "sideViewReady" });
        await settled();

        await views.receive({ command: "sideViewAddWorktree", branch });

        expect(addAsked).toEqual([branch]);
        expect(switched).toEqual([ADDED]);
      }
    );

    it.each([
      ["HEAD", "main"],
      ["a branch another worktree has", "done"],
      ["a branch not listed", "nope"]
    ])("adds none on %s", async (_case, branch) => {
      const { views, settled, switched, addAsked } = setUp(
        {},
        { worktrees: listed(), adds: added, checkedOutElsewhere: { done: LINKED } }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();

      await views.receive({ command: "sideViewAddWorktree", branch });

      expect(addAsked).toEqual([]);
      expect(switched).toEqual([]);
    });

    it("reads the branches again before refusing one it has not read: the graph's Refresh may have (#513)", async () => {
      const { views, settled, switched, addAsked, reads } = setUp(
        {},
        { worktrees: listed(), adds: added }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();
      // Made after the side views last read the branches, as only the
      // graph's own Refresh saw.
      reads.mockImplementation(async () => {
        const now = facts();
        return { ...now, branches: [...now.branches, "fresh"] };
      });
      reads.mockClear();

      await views.receive({ command: "sideViewAddWorktree", branch: "fresh" });

      expect(reads.mock.calls).toEqual([[REPO, { hard: true }]]);
      expect(addAsked).toEqual(["fresh"]);
      expect(switched).toEqual([ADDED]);
    });

    it("adds one on a branch the tree's toggles hide: the graph's menu names it too (#513)", async () => {
      const { views, sent, settled, switched, addAsked } = setUp(
        { showInactiveBranches: false },
        { worktrees: listed(), adds: added }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();
      // Not in the tree the page was sent.
      expect(JSON.stringify(sent.at(-1)?.branches?.roots)).not.toContain('"old"');

      await views.receive({ command: "sideViewAddWorktree", branch: "old" });

      expect(addAsked).toEqual(["old"]);
      expect(switched).toEqual([ADDED]);
    });

    it("does not switch when none was added", async () => {
      const { views, settled, switched, addAsked } = setUp(
        {},
        { worktrees: listed(), adds: () => null }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();

      await views.receive({ command: "sideViewAddWorktree", branch: "old" });

      expect(addAsked).toEqual(["old"]);
      expect(switched).toEqual([]);
    });

    it.each([
      ["sideViewAddWorktree", { command: "sideViewAddWorktree", branch: null }],
      [
        "sideViewAddWorktreeAtCommit",
        { command: "sideViewAddWorktreeAtCommit", commit: "a".repeat(40) }
      ]
    ] as const)(
      "does not switch the Tab once disposed of while git added it (%s, #615)",
      async (_command, request) => {
        let gitDone!: () => void;
        const done = new Promise<void>((resolve) => (gitDone = resolve));
        const { views, settled, switched, addAsked } = setUp(
          {},
          {
            worktrees: listed(),
            adds: async (branch) => {
              await done;
              return added(branch);
            }
          }
        );
        await views.receive({ command: "sideViewReady" });
        await settled();
        const adding = views.receive(request);
        await vi.waitFor(() => expect(addAsked).toHaveLength(1));

        // The Tab switched to another worktree meanwhile: this view's
        // instance is disposed of.
        views.dispose();
        gitDone();
        await adding;

        expect(switched).toEqual([]);
      }
    );

    it.each([null, "old"])(
      "adds one on %s in a standalone worktree Tab, then opens it in a Tab of its own, this one kept on its own (ruling 592-1)",
      async (branch) => {
        const { views, settled, switched, addAsked, openedInNewTab, listings } = setUp(
          {},
          { standalone: true, worktrees: listed(), adds: added }
        );
        await views.receive({ command: "sideViewReady" });
        await settled();

        await views.receive({ command: "sideViewAddWorktree", branch });

        expect(addAsked).toEqual([branch]);
        expect(openedInNewTab).toEqual([ADDED]);
        // No Worktrees view to list it in, nor to switch this Tab with.
        expect(switched).toEqual([]);
        expect(listings).toEqual([]);
      }
    );

    it("says why the Tab refused to open the one a standalone worktree Tab added, as the Worktrees view's open says it (#610)", async () => {
      const { views, settled, asked, openedInNewTab } = setUp(
        {},
        {
          standalone: true,
          worktrees: listed(),
          adds: added,
          unusable: { [ADDED]: "otherRepository" }
        }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();

      await views.receive({ command: "sideViewAddWorktree", branch: "old" });

      expect(openedInNewTab).toEqual([]);
      expect(asked.filter((call) => call[0] === "showError")).toEqual([
        ["showError", `desktop.worktree.cannotOpen.otherRepository|${ADDED}`]
      ]);
    });

    it("adds none in a standalone worktree Tab on HEAD, nor opens a Tab, when none was added (ruling 592-1)", async () => {
      const { views, settled, addAsked, openedInNewTab } = setUp(
        {},
        { standalone: true, worktrees: listed(), adds: () => null }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();

      await views.receive({ command: "sideViewAddWorktree", branch: "main" });
      expect(addAsked).toEqual([]);
      await views.receive({ command: "sideViewAddWorktree", branch: "old" });

      expect(addAsked).toEqual(["old"]);
      expect(openedInNewTab).toEqual([]);
    });

    describe("from a commit (#513)", () => {
      const SHA1 = "0123456789abcdef0123456789abcdef01234567";
      const SHA256 = "0123456789abcdef".repeat(4);

      it.each([SHA1, SHA256])(
        "adds one on a new branch at %s, a full hash, then switches to it",
        async (commit) => {
          const { views, settled, switched, addAsked } = setUp(
            {},
            { worktrees: listed(), adds: added }
          );
          await views.receive({ command: "sideViewReady" });
          await settled();

          await views.receive({ command: "sideViewAddWorktreeAtCommit", commit });

          expect(addAsked).toEqual([`commit ${commit}`]);
          expect(switched).toEqual([ADDED]);
        }
      );

      it.each([
        ["an abbreviated hash", SHA1.slice(0, 7)],
        ["a ref", "main"],
        ["an option", "--orphan"],
        ["an upper-case hash", SHA1.toUpperCase()]
      ])("adds none from %s", async (_case, commit) => {
        const { views, settled, switched, addAsked } = setUp(
          {},
          { worktrees: listed(), adds: added }
        );
        await views.receive({ command: "sideViewReady" });
        await settled();

        await views.receive({ command: "sideViewAddWorktreeAtCommit", commit });

        expect(addAsked).toEqual([]);
        expect(switched).toEqual([]);
      });

      it("adds none in a standalone worktree Tab (#516)", async () => {
        const { views, settled, addAsked } = setUp(
          {},
          { standalone: true, worktrees: listed(), adds: added }
        );
        await views.receive({ command: "sideViewReady" });
        await settled();

        await views.receive({ command: "sideViewAddWorktreeAtCommit", commit: SHA1 });

        expect(addAsked).toEqual([]);
      });

      it("words the graph's commit menu's item", async () => {
        const { views, settled } = setUp({}, { worktrees: listed() });
        await views.receive({ command: "sideViewReady" });
        const { strings } = await settled();

        expect(strings.createWorktreeFromCommit).toBe("desktop.graph.createWorktreeFromCommit");
      });

      it("takes the page's ask only well formed", () => {
        expect(isSideViewRequest({ command: "sideViewAddWorktreeAtCommit", commit: SHA1 })).toBe(
          true
        );
        expect(isSideViewRequest({ command: "sideViewAddWorktreeAtCommit", commit: 1 })).toBe(
          false
        );
        expect(isSideViewRequest({ command: "sideViewAddWorktreeAtCommit" })).toBe(false);
      });
    });

    it("words both entries, and why the branch menu's is greyed out", async () => {
      const { views, settled } = setUp({}, { worktrees: listed() });
      await views.receive({ command: "sideViewReady" });
      const { strings } = await settled();

      expect(strings).toMatchObject({
        addWorktree: "desktop.sideView.addWorktree",
        checkoutInNewWorktree: "desktop.sideView.checkoutInNewWorktree",
        checkoutInNewWorktreeHead: "desktop.sideView.checkoutInNewWorktree.head",
        checkoutInNewWorktreeElsewhere: "desktop.sideView.checkoutInNewWorktree.elsewhere"
      });
    });

    it("takes the page's ask only well formed", () => {
      expect(isSideViewRequest({ command: "sideViewAddWorktree", branch: null })).toBe(true);
      expect(isSideViewRequest({ command: "sideViewAddWorktree", branch: "old" })).toBe(true);
      expect(isSideViewRequest({ command: "sideViewAddWorktree", branch: 1 })).toBe(false);
      expect(isSideViewRequest({ command: "sideViewAddWorktree" })).toBe(false);
    });
  });

  describe("switching to the worktree that has a branch checked out (#512)", () => {
    it("switches the Tab to it, as choosing it in the Worktrees view does", async () => {
      const { views, sent, switched, asked } = setUp({}, { worktrees: listed() });
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);

      await views.receive(askHoldingSwitch(LINKED));

      expect(switched).toEqual([LINKED]);
      expect(errorsShown(asked)).toEqual([]);
    });

    it("lists the worktrees again first: one added since the view last listed them is switched to", async () => {
      const ADDED = "/repos/alpha-added";
      const worktrees = listed();
      const { views, sent, switched } = setUp({}, { worktrees });
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);
      worktrees.push(worktree(ADDED, { branch: "late" }));

      await views.receive(askHoldingSwitch(ADDED));

      expect(switched).toEqual([ADDED]);
      expect(sent.at(-1)?.worktrees?.map((row) => row.path)).toContain(ADDED);
    });

    it("says why one whose folder cannot be used now is not switched to, and stays", async () => {
      const { views, sent, switched, asked } = setUp(
        {},
        { worktrees: listed(), unusable: { [GONE]: "prunable", [LINKED]: "missing" } }
      );
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);

      await views.receive(askHoldingSwitch(GONE));
      await views.receive(askHoldingSwitch(LINKED));

      expect(switched).toEqual([]);
      expect(errorsShown(asked)).toEqual([
        ["showError", `desktop.worktree.cannotSwitch.prunable|${GONE}`],
        ["showError", `desktop.worktree.cannotSwitch.missing|${LINKED}`]
      ]);
    });

    it("says one that is no worktree of the repository now is not switched to", async () => {
      const { views, sent, switched, asked } = setUp({}, { worktrees: listed() });
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);

      await views.receive(askHoldingSwitch("/repos/alpha-removed"));

      expect(switched).toEqual([]);
      expect(errorsShown(asked)).toEqual([
        ["showError", "desktop.worktree.cannotSwitch.notListed|/repos/alpha-removed"]
      ]);
    });

    it("says the worktrees could not be listed, with git's line, when listing them again fails (#612)", async () => {
      /** Whether git fails to list them, from now on. */
      const listing = { fails: false };
      const worktrees = listed();
      const { views, sent, switched, asked } = setUp(
        {},
        {
          worktrees,
          list: async () => {
            if (listing.fails) throw new Error("fatal: unable to read the worktrees\n");
            return worktrees;
          }
        }
      );
      await views.receive({ command: "sideViewReady" });
      await listedState(sent);
      listing.fails = true;

      await views.receive(askHoldingSwitch(LINKED));

      expect(switched).toEqual([]);
      expect(errorsShown(asked)).toEqual([
        [
          "showError",
          `desktop.worktree.cannotSwitch.notListable|${LINKED}|unable to read the worktrees`
        ]
      ]);
    });

    it("switches nowhere, and says nothing, in a standalone worktree Tab (#516)", async () => {
      const { views, settled, switched, asked } = setUp(
        {},
        { standalone: true, worktrees: listed() }
      );
      await views.receive({ command: "sideViewReady" });
      await settled();

      await views.receive(askHoldingSwitch(LINKED));

      expect(switched).toEqual([]);
      expect(errorsShown(asked)).toEqual([]);
    });

    it("words the dialog's button", async () => {
      const { views, settled } = setUp({}, { worktrees: listed() });
      await views.receive({ command: "sideViewReady" });
      const { strings } = await settled();

      expect(strings).toMatchObject({
        switchToHoldingWorktree: "desktop.sideView.switchToHoldingWorktree"
      });
    });

    it("takes the page's ask only well formed", () => {
      expect(isSideViewRequest(askHoldingSwitch(LINKED))).toBe(true);
      expect(isSideViewRequest({ command: "sideViewSwitchToHoldingWorktree", path: 1 })).toBe(
        false
      );
      expect(isSideViewRequest({ command: "sideViewSwitchToHoldingWorktree" })).toBe(false);
    });
  });

  it("switches for the graph's own ask, as for the view's", async () => {
    const { views, sent, switched } = setUp({}, { worktrees: listed() });
    await views.receive({ command: "sideViewReady" });
    await listedState(sent);

    expect(await views.switchWorktree(LINKED)).toBe("switched");

    expect(switched).toEqual([LINKED]);
  });
});

describe("the desktop Stash view's host half", () => {
  /** A repository with two stashes, `newer` on top. */
  function twoStashes() {
    const repo = toRepoPath(makeRepo());
    onTestFinished(() => rmrf(repo));
    return { repo, ...pushTwoStashes(repo) };
  }

  const stashList = (repo: string) =>
    cp.execFileSync("git", ["stash", "list", "--format=%H"], { cwd: repo }).toString().trim();

  /** The state once its stashes are `count`. */
  async function stashesListed(sent: SideViewStateMessage[], count: number) {
    await vi.waitFor(() => expect(sent.at(-1)?.stashes).toHaveLength(count));
    return sent.at(-1)!.stashes!;
  }

  it("lists the repository's stashes newest first, worded as VS Code's TreeItem is", async () => {
    const { repo, older, newer } = twoStashes();
    const { views, sent } = setUp({}, { stashRepo: repo });

    // Settles once the reads it started have been sent.
    await views.receive({ command: "sideViewReady" });

    const stashes = await stashesListed(sent, 2);
    expect(stashes).toEqual([
      {
        id: newer,
        selector: "stash@{0}",
        message: "On main: newer",
        tooltip: expect.stringMatching(/^stash@\{0\}\nOn main: newer\ndate \d+$/)
      },
      {
        id: older,
        selector: "stash@{1}",
        message: "On main: older",
        tooltip: expect.stringMatching(/^stash@\{1\}\nOn main: older\ndate \d+$/)
      }
    ]);
    expect(sent.at(-1)!.strings).toMatchObject({
      stashes: "desktop.sideView.stashes",
      noStashes: "desktop.sideView.noStashes"
    });
  });

  it("pops a listed stash through core, asking in the page, the git inside a repository mutation", async () => {
    const { repo, newer, older } = twoStashes();
    const { views, sent, asked, answers, mutations } = setUp({}, { stashRepo: repo });
    await views.receive({ command: "sideViewReady" });
    await stashesListed(sent, 2);
    answers.choose = "dialog.stash.pop";

    await views.receive({ command: "sideViewStash", action: "pop", id: newer });

    expect(asked[0]).toEqual([
      "choose",
      "dialog.stash.popConfirm|stash@{0}",
      {
        detail: "dialog.stash.reinstateIndexDetail",
        actions: ["dialog.stash.pop", "dialog.stash.popReinstateIndex"]
      }
    ]);
    expect(mutations).toEqual(["start", "end"]);
    expect(stashList(repo)).toBe(older);
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("newer");
    // And the list is read again.
    expect(await stashesListed(sent, 1)).toMatchObject([{ id: older, selector: "stash@{0}" }]);
  });

  it("settles a stash action only once the latest list is sent, its own re-read superseded or not", async () => {
    const { repo, newer, older } = twoStashes();
    const { views, sent, answers, holdNextStashList, nextStashList } = setUp(
      {},
      { stashRepo: repo }
    );
    await views.receive({ command: "sideViewReady" });
    await stashesListed(sent, 2);
    answers.choose = "dialog.stash.pop";
    // The action's own re-read, and a newer one started while it runs (a
    // watch event, a refresh): the newer is the one that is sent.
    const own = holdNextStashList();
    const newer_ = holdNextStashList();
    let settled = false;
    const done = views.receive({ command: "sideViewStash", action: "pop", id: newer }).then(() => {
      settled = true;
    });
    await own.reached;
    views.refresh();
    await newer_.reached;

    const ownAnswered = nextStashList();
    own.release();
    await ownAnswered;
    await new Promise((resolve) => setImmediate(resolve));
    // Superseded, it sent nothing; the request is still owed the list.
    expect(settled).toBe(false);
    expect(sent.at(-1)!.stashes).toHaveLength(2);

    newer_.release();
    await done;
    expect(sent.at(-1)!.stashes).toMatchObject([{ id: older, selector: "stash@{0}" }]);
  });

  it("runs nothing for a stash it did not list, nor on a dismissed question", async () => {
    const { repo, newer } = twoStashes();
    const { views, sent, asked, answers, mutations } = setUp({}, { stashRepo: repo });
    await views.receive({ command: "sideViewReady" });
    await stashesListed(sent, 2);

    await views.receive({ command: "sideViewStash", action: "drop", id: "not-listed" });
    expect(asked).toEqual([]);

    answers.choose = undefined;
    await views.receive({ command: "sideViewStash", action: "drop", id: newer });
    expect(asked.map(([kind]) => kind)).toEqual(["choose"]);
    expect(mutations).toEqual([]);
    expect(stashList(repo).split("\n")).toHaveLength(2);
  });

  it("copies a stash's name, and refuses one that moved since it was listed", async () => {
    const { repo, newer, older } = twoStashes();
    const { views, sent, asked, copied } = setUp({}, { stashRepo: repo });
    await views.receive({ command: "sideViewReady" });
    await stashesListed(sent, 2);

    await views.receive({ command: "sideViewStash", action: "copyName", id: older });
    expect(copied).toEqual(["stash@{1}"]);

    // Dropped outside the app: `older` is stash@{0} now, not the stash@{1}
    // the view listed.
    git(["stash", "drop", "stash@{0}"], repo);
    await views.receive({ command: "sideViewStash", action: "copyName", id: older });

    expect(copied).toEqual(["stash@{1}"]);
    expect(asked).toEqual([["showWarning", "stashView.stashMoved"]]);
    expect(await stashesListed(sent, 1)).toMatchObject([{ id: older }]);
    expect(newer).not.toBe(older);
  });

  it("reads an expanded stash's files, and opens the diff of one it read", async () => {
    const { repo, newer } = twoStashes();
    const { views, sent, filesSent, diffs } = setUp({}, { stashRepo: repo });
    await views.receive({ command: "sideViewReady" });
    await stashesListed(sent, 2);

    await views.receive({ command: "sideViewStashFiles", id: newer });

    expect(filesSent).toEqual([
      {
        command: "sideViewStashFiles",
        repo,
        id: newer,
        files: [{ path: "f", name: "f", dir: "", badge: "M", tooltip: "f" }]
      }
    ]);

    await views.receive({ command: "sideViewStashDiff", id: newer, path: "not-there" });
    await views.receive({ command: "sideViewStashDiff", id: newer, path: "f" });
    expect(diffs).toEqual([
      expect.objectContaining({ repo, commitHash: newer, oldFilePath: "f", newFilePath: "f" })
    ]);
  });

  it("says so when a stash file's diff cannot be opened", async () => {
    const { repo, newer } = twoStashes();
    const { views, sent, asked } = setUp({}, { stashRepo: repo, diffOpens: false });
    await views.receive({ command: "sideViewReady" });
    await stashesListed(sent, 2);

    await views.receive({ command: "sideViewStashDiff", id: newer, path: "f" });

    expect(asked).toEqual([["showError", "error.unableToViewDiff"]]);
  });

  it("watches the stash log while the page listens, and re-reads the list on its change", async () => {
    const { repo } = twoStashes();
    const { views, sent, watched, nextStashList } = setUp(
      {},
      { stashRepo: repo, watchDebounceMs: 10 }
    );
    await views.receive({ command: "sideViewReady" });
    await stashesListed(sent, 2);
    // Hung once git has said where the common dir is.
    await vi.waitFor(() => expect(watched).toHaveLength(1));
    expect(watched[0].target).toEqual({
      base: expect.stringMatching(/[\\/]\.git[\\/]logs[\\/]refs$/),
      glob: "stash"
    });

    // A stash pushed outside the app: the graph's watcher does not look at
    // the stash log, this one does.
    fs.writeFileSync(path.join(repo, "f"), "third");
    git(["stash", "push", "-m", "third"], repo);
    watched[0].onEvent();

    // The view re-reads once the log has been quiet for the debounce. A read
    // the watch's hanging started may land first; the event's comes after.
    const readsUntilThree = async (): Promise<void> => {
      if (sent.at(-1)!.stashes!.length === 3) return;
      await nextStashList();
      // What the read sends, it sends before the next task.
      await new Promise((resolve) => setImmediate(resolve));
      return readsUntilThree();
    };
    await readsUntilThree();
    expect(await stashesListed(sent, 3)).toMatchObject([{ message: "On main: third" }, {}, {}]);
  });
});
