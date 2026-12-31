import { describe, expect, it } from "vitest";

import type { WorktreeBatchOutcome } from "@ging/core/extension/worktreeRemoval";
import {
  createWorktreeCleanupTab,
  type WorktreeCleanupPage,
  type WorktreeCleanupTabDeps
} from "@ging/desktop/worktreeCleanupTab";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import type { WorktreeCleanupCandidate, WorktreeCleanupPayload } from "@ging/shared/types";
import type {
  WorktreeCleanupMessage,
  WorktreeCleanupView
} from "@ging/webview/desktop/worktreeCleanup/protocol";

// A Tab's worktree cleanup dialog (#759), as the pages it is shown in see it:
// core's candidates and the batch removal are faked at their interfaces, each
// having its own tests (#757, #758).

const MAIN = "/repos/alpha";
const wt = (name: string) => `/repos/alpha-${name}`;
/** 2026-01-11T00:00:00Z. */
const NOW_SEC = 1_768_089_600;
const DAY = 86_400;
const HEAD = "0123456789abcdef0123456789abcdef01234567";

const entry = (path: string, extra: Partial<WorktreeEntry> = {}): WorktreeEntry => ({
  path,
  head: HEAD,
  branch: path.slice("/repos/alpha-".length) || "main",
  detached: false,
  bare: false,
  locked: false,
  lockedReason: null,
  prunable: false,
  prunableReason: null,
  ...extra
});

function candidate(
  name: string,
  facts: Partial<WorktreeCleanupCandidate["facts"]>,
  extra: Partial<WorktreeCleanupCandidate> = {}
): WorktreeCleanupCandidate {
  return {
    path: wt(name),
    branch: name,
    head: HEAD,
    facts: { merged: false, redundant: false, inactive: false, ...facts },
    prunable: false,
    branchExempt: false,
    changes: "clean",
    inProgress: null,
    submodules: false,
    ...extra
  };
}

const payloadOf = (
  candidates: WorktreeCleanupCandidate[],
  scannable = 0,
  others: WorktreeCleanupCandidate[] = []
): WorktreeCleanupPayload => ({
  candidates,
  others,
  defaultBranch: "main",
  defaultBranchDate: NOW_SEC,
  scannable
});

/** A promise settled from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

type Scan = Awaited<ReturnType<WorktreeCleanupTabDeps["cleanup"]["scan"]>>;
type Batch = {
  rows: Parameters<WorktreeCleanupTabDeps["removeMany"]>[0][number][];
  list: () => Promise<WorktreeEntry[]>;
  signal: AbortSignal;
  onProgress: (index: number, outcome: WorktreeBatchOutcome | { kind: "running" }) => void;
  end: (outcomes: WorktreeBatchOutcome[] | "busy" | null) => void;
};

function setUp(
  candidates: WorktreeCleanupCandidate[],
  { scannable = 0, repo = MAIN }: { scannable?: number; repo?: string } = {}
) {
  const listed = [entry(MAIN, { branch: "main" }), ...candidates.map((c) => entry(c.path))];
  const asking = new Set<string>();
  const elsewhere = new Set<string>();
  const said: string[] = [];
  const errors: string[] = [];
  const revealed: string[] = [];
  const listedAt: string[] = [];
  const scans: {
    end: (scan: Scan) => void;
    fail: () => void;
    isCancelled: () => boolean;
    progress: (done: number, total: number) => void;
  }[] = [];
  const batches: Batch[] = [];
  let build = async () => ({ payload: payloadOf(candidates, scannable), scannable: [] });

  const pageAt = (at: string) => {
    const views: WorktreeCleanupView[] = [];
    const made: WorktreeCleanupPage = {
      repo: at,
      post: (message: WorktreeCleanupMessage) => void views.push(message.view),
      say: (message) => void said.push(message),
      sayError: (message) => void errors.push(message)
    };
    return { page: made, views };
  };
  const tab = createWorktreeCleanupTab({
    cleanup: {
      build: () => build() as ReturnType<WorktreeCleanupTabDeps["cleanup"]["build"]>,
      scan: (_repo, { isCancelled, onProgress }) => {
        const { promise, resolve, reject } = deferred<Scan>();
        scans.push({
          end: resolve,
          fail: () => reject(new Error("git broke")),
          isCancelled,
          progress: onProgress
        });
        return promise;
      }
    },
    list: async (at) => {
      listedAt.push(at);
      return listed;
    },
    tabs: { asking: (at) => asking.has(at), shownElsewhere: (at) => elsewhere.has(at) },
    removeMany: (rows, list, { signal, onProgress }) => {
      const { promise, resolve } = deferred<WorktreeBatchOutcome[] | "busy" | null>();
      batches.push({
        rows: [...rows],
        list,
        signal,
        onProgress,
        end: resolve
      } as Batch);
      return promise;
    },
    reveal: (folder) => void revealed.push(folder),
    l10n: { t: (key, ...args) => [key, ...args].join("|") },
    logger: { logError: () => {} },
    nowMs: () => NOW_SEC * 1000
  });
  const first = pageAt(repo);
  tab.attach(first.page);
  return {
    tab,
    listed,
    asking,
    elsewhere,
    said,
    errors,
    revealed,
    listedAt,
    scans,
    batches,
    pageAt,
    views: first.views,
    setBuild: (next: typeof build) => {
      build = next;
    },
    open: () => tab.receive({ command: "sideViewCleanUpWorktrees" }),
    run: (names: string[], deleteBranches = false, force = false) =>
      tab.receive({
        command: "sideViewWorktreeCleanupRun",
        rows: names.map((name) => ({
          path: wt(name),
          force,
          loseAutostash: false,
          loseSubmodules: false
        })),
        deleteBranches
      })
  };
}

function choosingRows(view: WorktreeCleanupView | undefined) {
  if (view?.phase !== "choosing") throw new Error(`not choosing: ${view?.phase}`);
  return view.rows;
}
function doneView(view: WorktreeCleanupView | undefined) {
  if (view?.phase !== "done") throw new Error(`not done: ${view?.phase}`);
  return view;
}

describe("opening the worktree cleanup dialog", () => {
  it("says there is nothing to clean up, and opens no dialog", async () => {
    const { open, said, views } = setUp([]);
    await open();
    expect(said).toEqual(["desktop.worktreeCleanup.none"]);
    expect(views).toEqual([]);
  });

  it("says it could not check when git cannot list the worktrees", async () => {
    const { open, errors, views, setBuild } = setUp([]);
    setBuild(async () => {
      throw new Error("not a repository");
    });
    await open();
    expect(errors).toEqual(["desktop.worktreeCleanup.failed"]);
    expect(views).toEqual([]);
  });

  it("lists each candidate with its branch or commit, facts, state and what it loses", async () => {
    const { open, views, elsewhere } = setUp(
      [
        candidate("merged", { merged: true }),
        candidate("squashed", { redundant: true }, { branch: null }),
        candidate("idle", { inactive: true }, { lastActivitySec: NOW_SEC - 95.5 * DAY }),
        candidate("dirty", { merged: true, inactive: true }, { changes: "dirty" })
      ],
      { repo: wt("merged") }
    );
    elsewhere.add(wt("squashed"));
    await open();
    expect(
      choosingRows(views.at(-1)).map(({ label, at, facts, marks, loss, refused }) => ({
        label,
        at,
        facts,
        marks,
        loss,
        refused
      }))
    ).toEqual([
      {
        label: "alpha-merged",
        at: "merged",
        facts: ["dialog.cleanup.factMerged"],
        marks: ["desktop.worktreeCleanup.current"],
        loss: null,
        refused: null
      },
      {
        label: "alpha-squashed",
        at: "0123456",
        facts: ["dialog.cleanup.factRedundant"],
        marks: ["desktop.worktreeCleanup.openElsewhere"],
        loss: null,
        refused: null
      },
      {
        label: "alpha-idle",
        at: "idle",
        facts: ["dialog.cleanup.idleDays|95"],
        marks: [],
        loss: null,
        refused: null
      },
      {
        label: "alpha-dirty",
        at: "dirty",
        facts: ["dialog.cleanup.factMerged", "dialog.cleanup.factInactive"],
        marks: ["desktop.worktreeCleanup.dirty"],
        loss: "desktop.worktreeCleanup.dirtyLoss",
        refused: null
      }
    ]);
  });

  it("says a worktree's submodules are deleted with it, besides its changes (#783)", async () => {
    const { open, views } = setUp([
      candidate("clean", { merged: true }, { submodules: true }),
      candidate("dirty", { merged: true }, { submodules: true, changes: "dirty" })
    ]);
    await open();
    expect(choosingRows(views.at(-1)).map(({ loss }) => loss)).toEqual([
      "desktop.worktreeCleanup.submodulesLoss",
      "desktop.worktreeCleanup.submodulesLoss\ndesktop.worktreeCleanup.dirtyLoss"
    ]);
  });

  it("marks an operation in progress, and says removing abandons it and loses its autostash (#779)", async () => {
    const { open, views } = setUp([
      candidate(
        "rebasing",
        { merged: true },
        { branch: null, inProgress: { operation: "rebase", autostash: true } }
      ),
      candidate(
        "bisecting",
        { merged: true },
        { branch: null, inProgress: { operation: "bisect", autostash: false } }
      ),
      candidate(
        "merging",
        { inactive: true },
        { changes: "dirty", inProgress: { operation: "merge", autostash: false } }
      )
    ]);
    await open();
    expect(choosingRows(views.at(-1)).map(({ marks, loss }) => ({ marks, loss }))).toEqual([
      {
        marks: ["desktop.worktreeCleanup.inProgress|conflict.op.rebase"],
        loss: "desktop.worktreeCleanup.abandonLoss\ndesktop.worktreeCleanup.autostashLoss"
      },
      {
        marks: ["desktop.worktreeCleanup.inProgress|desktop.worktreeCleanup.bisect"],
        loss: "desktop.worktreeCleanup.abandonLoss"
      },
      {
        marks: [
          "desktop.worktreeCleanup.inProgress|conflict.op.merge",
          "desktop.worktreeCleanup.dirty"
        ],
        loss: "desktop.worktreeCleanup.abandonLoss\ndesktop.worktreeCleanup.dirtyLoss"
      }
    ]);
  });

  it("lists a worktree that cannot be removed now with why, and says so again as the Tabs change", async () => {
    const { tab, open, views, asking, elsewhere } = setUp(
      [candidate("own", { merged: true }), candidate("other", { merged: true })],
      { repo: wt("own") }
    );
    elsewhere.add(MAIN);
    await open();
    expect(choosingRows(views.at(-1)).map((r) => r.refused)).toEqual([
      "desktop.worktree.cannotRemove.mainElsewhere",
      null
    ]);
    elsewhere.clear();
    asking.add(wt("other"));
    tab.tabsChanged();
    expect(choosingRows(views.at(-1)).map((r) => r.refused)).toEqual([
      null,
      "desktop.worktree.cannotRemove.asking"
    ]);
  });

  it("opens one dialog however often it is asked", async () => {
    const { open, views } = setUp([candidate("a", { merged: true })]);
    await Promise.all([open(), open()]);
    await open();
    expect(new Set(views.map((v) => (v.phase === "choosing" ? v.dialog : -1))).size).toBe(1);
  });
});

describe("the deep check", () => {
  it("starts as the dialog opens, says how far it is, and adds what it finds", async () => {
    const merged = candidate("merged", { merged: true });
    const squashed = candidate("squashed", { redundant: true });
    const { open, views, scans, listed } = setUp([merged], { scannable: 2 });
    listed.push(entry(squashed.path));
    const opened = open();
    await settle();
    expect(views.at(-1)).toMatchObject({ scan: "dialog.cleanup.scanning|0|2" });
    scans[0].progress(1, 2);
    expect(views.at(-1)).toMatchObject({ scan: "dialog.cleanup.scanning|1|2" });

    scans[0].end({ payload: payloadOf([merged, squashed]), cancelled: false });
    await opened;
    expect(views.at(-1)).toMatchObject({ scan: null, notices: [] });
    expect(choosingRows(views.at(-1)).map((r) => r.path)).toEqual([wt("merged"), wt("squashed")]);
  });

  it("stops when asked, keeping what is listed and saying the check is not whole", async () => {
    const merged = candidate("merged", { merged: true });
    const { tab, open, views, scans } = setUp([merged], { scannable: 2 });
    const opened = open();
    await settle();
    await tab.receive({ command: "sideViewWorktreeCleanupStopScan" });
    expect(scans[0].isCancelled()).toBe(true);
    scans[0].end({ payload: payloadOf([merged], 2), cancelled: true });
    await opened;
    expect(choosingRows(views.at(-1)).map((r) => r.path)).toEqual([wt("merged")]);
    expect(views.at(-1)).toMatchObject({
      scan: null,
      notices: ["desktop.worktreeCleanup.scanCancelled"]
    });
  });

  it("keeps the list when it fails, saying so", async () => {
    const { open, views, scans } = setUp([candidate("merged", { merged: true })], {
      scannable: 1
    });
    const opened = open();
    await settle();
    scans[0].fail();
    await opened;
    expect(choosingRows(views.at(-1))).toHaveLength(1);
    expect(views.at(-1)).toMatchObject({ notices: ["desktop.worktreeCleanup.scanFailed"] });
  });

  it("is dropped with the dialog: closed, or its page gone", async () => {
    const { tab, open, pageAt, views, scans } = setUp([candidate("a", { merged: true })], {
      scannable: 1
    });
    const opened = open();
    await settle();
    await tab.receive({ command: "sideViewWorktreeCleanupClose" });
    expect(scans[0].isCancelled()).toBe(true);
    const before = views.length;
    scans[0].end({ payload: payloadOf([]), cancelled: true });
    await opened;
    expect(views).toHaveLength(before);
    const next = pageAt(MAIN);
    tab.attach(next.page);
    expect(next.views).toEqual([]);
  });
});

describe("removing the worktrees ticked", () => {
  const three = () => [
    candidate("a", { merged: true }),
    candidate("b", { merged: true }),
    candidate("c", { inactive: true }, { branch: null })
  ];

  it("hands over the listed, removable ones in the list's order, listing from the main worktree", async () => {
    const { tab, open, asking, batches, listedAt } = setUp(three(), { repo: wt("a") });
    await open();
    asking.add(wt("b"));
    listedAt.length = 0;
    const ran = tab.receive({
      command: "sideViewWorktreeCleanupRun",
      rows: [
        { path: wt("c"), force: true, loseAutostash: true, loseSubmodules: false },
        { path: wt("b"), force: false, loseAutostash: false, loseSubmodules: false },
        { path: "/etc", force: true, loseAutostash: false, loseSubmodules: false },
        { path: wt("a"), force: false, loseAutostash: false, loseSubmodules: false }
      ],
      deleteBranches: false
    });
    expect(batches[0].rows).toEqual([
      {
        worktree: wt("a"),
        force: false,
        loseAutostash: false,
        loseSubmodules: false,
        prunable: false,
        shown: { branch: "a", head: HEAD }
      },
      {
        worktree: wt("c"),
        force: true,
        loseAutostash: true,
        loseSubmodules: false,
        prunable: false,
        shown: { branch: null, head: HEAD }
      }
    ]);
    await batches[0].list();
    expect(listedAt).toEqual([MAIN]);
    batches[0].end([{ kind: "removed" }, { kind: "removed" }]);
    await ran;
  });

  it("hands over each row's consent to force, to lose its autostash and its submodules, by itself (#779, #783)", async () => {
    const { tab, open, batches } = setUp(three());
    await open();
    const ran = tab.receive({
      command: "sideViewWorktreeCleanupRun",
      rows: [
        { path: wt("a"), force: true, loseAutostash: false, loseSubmodules: false },
        { path: wt("b"), force: false, loseAutostash: true, loseSubmodules: false },
        { path: wt("c"), force: false, loseAutostash: false, loseSubmodules: true }
      ],
      deleteBranches: false
    });
    expect(batches[0].rows).toMatchObject([
      { worktree: wt("a"), force: true, loseAutostash: false, loseSubmodules: false },
      { worktree: wt("b"), force: false, loseAutostash: true, loseSubmodules: false },
      { worktree: wt("c"), force: false, loseAutostash: false, loseSubmodules: true }
    ]);
    batches[0].end([{ kind: "removed" }, { kind: "removed" }, { kind: "removed" }]);
    await ran;
  });

  it("goes on in the page that takes the first one's place, the Tab back on its main worktree", async () => {
    const { tab, open, run, pageAt, views, batches } = setUp(three(), { repo: wt("a") });
    await open();
    const ran = run(["a", "b"], true);
    batches[0].onProgress(0, { kind: "running" });
    expect(views.at(-1)).toMatchObject({
      phase: "running",
      rows: [{ outcome: { kind: "running" } }, { outcome: { kind: "waiting" } }]
    });

    const next = pageAt(MAIN);
    tab.attach(next.page);
    expect(next.views.at(-1)).toMatchObject({ phase: "running" });
    batches[0].onProgress(0, { kind: "removed" });
    batches[0].end([{ kind: "removed" }, { kind: "failed", reason: "git said no" }]);
    await ran;

    const done = doneView(next.views.at(-1));
    expect(done.repo).toBe(MAIN);
    expect(done.rows.map((r) => r.outcome)).toEqual([
      { kind: "removed" },
      { kind: "failed", reason: "git said no" }
    ]);
    // Only the branch of the worktree removed is to go.
    expect(done.branches).toEqual(["a"]);
    expect(views.some((v) => v.phase === "done")).toBe(false);
  });

  it("keeps the summary for the page to come when it ends between two, and shows it once", async () => {
    const { tab, open, run, pageAt, batches } = setUp(three(), { repo: wt("a") });
    await open();
    const ran = run(["a"], true);
    const gone = pageAt(wt("a"));
    tab.attach(gone.page);
    tab.detach(gone.page);
    batches[0].end([{ kind: "removed" }]);
    await ran;

    const next = pageAt(MAIN);
    tab.attach(next.page);
    expect(doneView(next.views.at(-1)).branches).toEqual(["a"]);
    // A reload of that page: the branches are not deleted twice.
    tab.detach(next.page);
    const reloaded = pageAt(MAIN);
    tab.attach(reloaded.page);
    expect(reloaded.views).toEqual([]);
  });

  it("names no branch for a detached worktree, and none at all unless asked", async () => {
    const asked = setUp(three());
    await asked.open();
    const ran = asked.run(["b", "c"], true);
    asked.batches[0].end([{ kind: "folderLeft", reason: "in use" }, { kind: "removed" }]);
    await ran;
    // Its folder stayed, but git let go of the worktree: its branch is free.
    expect(doneView(asked.views.at(-1)).branches).toEqual(["b"]);

    const unasked = setUp(three());
    await unasked.open();
    const ranToo = unasked.run(["a"]);
    unasked.batches[0].end([{ kind: "removed" }]);
    await ranToo;
    expect(doneView(unasked.views.at(-1)).branches).toBeNull();
  });

  it("lists the worktrees nothing suggests removing after the suggested, counts them not, and removes one ticked", async () => {
    const { listed, open, run, views, batches, setBuild } = setUp([
      candidate("wip", {}),
      candidate("merged", { merged: true })
    ]);
    setBuild(async () => ({
      payload: payloadOf([candidate("merged", { merged: true })], 0, [candidate("wip", {})]),
      scannable: []
    }));
    expect(listed.map((w) => w.path)).toEqual([MAIN, wt("wip"), wt("merged")]);
    await open();
    const view = views.at(-1);
    expect(choosingRows(view).map((r) => [r.path, r.suggested])).toEqual([
      [wt("merged"), true],
      [wt("wip"), false]
    ]);
    expect(view).toMatchObject({ intro: "desktop.worktreeCleanup.intro|1" });

    const ran = run(["wip"], true);
    expect(batches[0].rows.map((r) => r.worktree)).toEqual([wt("wip")]);
    batches[0].end([{ kind: "removed" }]);
    await ran;
    expect(doneView(views.at(-1)).branches).toEqual(["wip"]);
  });

  it("opens with only others, saying nothing is suggested", async () => {
    const { open, said, views, setBuild } = setUp([candidate("wip", {})]);
    setBuild(async () => ({
      payload: payloadOf([], 0, [candidate("wip", {})]),
      scannable: []
    }));
    await open();
    expect(said).toEqual([]);
    expect(views.at(-1)).toMatchObject({ intro: "desktop.worktreeCleanup.noneSuggested" });
  });

  it("says a folder is missing, hands that on, and never deletes an exempt branch", async () => {
    const { open, run, views, batches } = setUp([
      candidate("gone", {}, { prunable: true, branchExempt: true }),
      candidate("goneMerged", { merged: true }, { prunable: true })
    ]);
    await open();
    expect(choosingRows(views.at(-1)).map((r) => [r.facts, r.marks, r.loss])).toEqual([
      [["desktop.worktreeCleanup.prunable"], [], null],
      [["desktop.worktreeCleanup.prunable", "dialog.cleanup.factMerged"], [], null]
    ]);

    const ran = run(["gone", "goneMerged"], true);
    expect(batches[0].rows.map((r) => r.prunable)).toEqual([true, true]);
    batches[0].end([{ kind: "removed" }, { kind: "removed" }]);
    await ran;

    expect(doneView(views.at(-1)).branches).toEqual(["goneMerged"]);
  });

  it("stops after the worktree being removed, and says it is stopping", async () => {
    const { tab, open, run, views, batches } = setUp(three());
    await open();
    const ran = run(["a", "b"]);
    await tab.receive({ command: "sideViewWorktreeCleanupStop" });
    expect(batches[0].signal.aborted).toBe(true);
    expect(views.at(-1)).toMatchObject({ phase: "running", stopping: true });
    batches[0].end([{ kind: "removed" }, { kind: "notRun" }]);
    await ran;
    expect(doneView(views.at(-1)).rows.map((r) => r.outcome.kind)).toEqual(["removed", "notRun"]);
  });

  it("says why nothing ran when the Tab is removing already", async () => {
    const { open, run, views, batches } = setUp(three());
    await open();
    const ran = run(["a"], true);
    batches[0].end("busy");
    await ran;
    expect(doneView(views.at(-1))).toMatchObject({
      notices: ["worktree.remove.busy"],
      rows: [{ outcome: { kind: "notRun" } }],
      branches: []
    });
  });

  it("stops the deep check, whose answer no longer matters", async () => {
    const { open, run, views, batches, scans } = setUp(three(), { scannable: 1 });
    const opened = open();
    await settle();
    const ran = run(["a"]);
    expect(scans[0].isCancelled()).toBe(true);
    scans[0].end({ payload: payloadOf([]), cancelled: true });
    await opened;
    expect(views.at(-1)).toMatchObject({ phase: "running" });
    batches[0].end([{ kind: "removed" }]);
    await ran;
  });

  it("reveals only a folder the batch left behind", async () => {
    const { tab, open, run, revealed, batches } = setUp(three());
    await open();
    const ran = run(["a", "b"]);
    batches[0].end([{ kind: "folderLeft", reason: "in use" }, { kind: "removed" }]);
    await ran;
    await Promise.all(
      [wt("a"), wt("b"), "/etc"].map((path) =>
        tab.receive({ command: "sideViewWorktreeCleanupReveal", path })
      )
    );
    expect(revealed).toEqual([wt("a")]);
  });

  it("stops the batch when the Tab is closed", async () => {
    const { tab, open, run, batches } = setUp(three());
    await open();
    const ran = run(["a", "b"]);
    tab.dispose();
    expect(batches[0].signal.aborted).toBe(true);
    batches[0].end(null);
    await ran;
  });
});
