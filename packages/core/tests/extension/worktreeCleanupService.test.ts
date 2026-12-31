import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { type SimpleGit, simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { createBranchFacts, createGitSnapshotReader } from "@ging/core/extension/branchFacts";
import { loadWorktrees } from "@ging/core/extension/repoWorktrees";
import {
  createWorktreeCleanup,
  nothingToClean,
  type WorktreeCleanupDeps
} from "@ging/core/extension/worktreeCleanupService";
import { isWorktreePreChecked } from "@ging/shared/backend/utils/worktreeCleanup";
import type { WorktreeCleanupCandidate } from "@ging/shared/types";

import {
  addNestedSubmodule,
  addSubmodule,
  git,
  initSubmodules,
  makeMergeAutostash,
  makeRepo,
  makeTempDir,
  out,
  rebaseWithTodo,
  rmrf,
  startUnborn
} from "@ging/core/tests/helpers";

// #757: the worktree cleanup payload, read from real repositories.

const DAY = 86_400;
const NOW_SEC = Math.floor(Date.now() / 1000);

/** Commit a new file `name` in `dir`, dated `daysAgo` days back. */
function commit(dir: string, name: string, daysAgo = 0): string {
  fs.writeFileSync(path.join(dir, name), name);
  git(["add", name], dir);
  const date = `@${NOW_SEC - daysAgo * DAY} +0000`;
  cp.execFileSync("git", ["commit", "-qm", name], {
    cwd: dir,
    stdio: "pipe",
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
  });
  return out(dir, "rev-parse", "HEAD");
}

function cleanupFor(over: Partial<WorktreeCleanupDeps> & { thresholdDays?: number } = {}) {
  const thresholdDays = over.thresholdDays ?? 30;
  const gitClientFor = over.gitClientFor ?? ((r: string) => simpleGit(r));
  const branchFacts = createBranchFacts({
    readSnapshot: createGitSnapshotReader({ gitClientFor, gitPath: () => "git" }),
    filterStore: { has: () => false, get: () => [], set: () => true },
    resolveShowRemote: () => false,
    resolveExemptPatterns: () => [],
    resolveInactiveThresholdDays: () => thresholdDays,
    resolveShowSpecificBranches: () => [],
    resolveShowCurrentBranchByDefault: () => false,
    nowMs: () => Date.now()
  });
  return createWorktreeCleanup({
    branchFacts,
    gitClientFor,
    resolveExemptPatterns: () => [],
    resolveInactiveThresholdDays: () => thresholdDays,
    nowMs: () => Date.now(),
    dateType: () => "Commit Date",
    ...over
  });
}

const noHooks = { isCancelled: () => false, onProgress: () => {} };

/** `names` in the order the Worktrees side view lists those worktrees — the
 *  order `loadWorktrees` gives, which is git's. */
async function inListedOrder(repo: string, names: string[]): Promise<string[]> {
  const listed = (await loadWorktrees(simpleGit(repo))).map((w) => path.basename(w.path));
  expect(listed).toEqual(expect.arrayContaining(names));
  return listed.filter((name) => names.includes(name));
}

/** Each candidate's facts (and changes), by its folder's name. */
function byName<T>(
  candidates: readonly WorktreeCleanupCandidate[],
  pick: (candidate: WorktreeCleanupCandidate) => T
): Record<string, T> {
  return Object.fromEntries(candidates.map((c) => [path.basename(c.path), pick(c)]));
}

describe("the worktree cleanup payload", () => {
  let repo: string;
  let trees: string;
  const at = (name: string) => path.join(trees, name);
  let detachedMergedHead: string;
  let squashedHead: string;
  let detachedSquashedHead: string;

  beforeAll(() => {
    repo = makeRepo();
    trees = makeTempDir("ngg-wtc-");
    // `done`: merged into main by a fast-forward. `wip`: a commit main lacks.
    // `squashed`: its content squash merged into main, so redundant only.
    git(["branch", "done"], repo);
    git(["checkout", "-q", "-b", "wip"], repo);
    commit(repo, "wip-file");
    git(["checkout", "-q", "-b", "squashed", "main"], repo);
    squashedHead = commit(repo, "squash-file");
    git(["checkout", "-q", "main"], repo);
    git(["merge", "-q", "--squash", "squashed"], repo);
    git(["commit", "-qm", "squash"], repo);
    detachedMergedHead = out(repo, "rev-parse", "HEAD~1");
    detachedSquashedHead = squashedHead;

    git(["worktree", "add", "-q", at("done"), "done"], repo);
    git(["worktree", "add", "-q", at("wip"), "wip"], repo);
    git(["worktree", "add", "-q", at("squashed"), "squashed"], repo);
    git(["worktree", "add", "-q", "--detach", at("detached-merged"), detachedMergedHead], repo);
    git(["worktree", "add", "-q", "--detach", at("detached-squashed"), detachedSquashedHead], repo);
    // `done` again, merged too, but with a change a removal would lose.
    git(["worktree", "add", "-q", "-b", "done-dirty", at("done-dirty"), "main"], repo);
    fs.writeFileSync(path.join(at("done-dirty"), "untracked"), "x");
    // Exempt whatever holds: locked.
    git(["worktree", "add", "-q", "-b", "done-locked", at("done-locked"), "main"], repo);
    git(["worktree", "lock", at("done-locked")], repo);
  });

  afterAll(() => {
    rmrf(repo);
    rmrf(trees);
  });

  it("lists merged worktrees, branch or detached, in the Worktrees view's order", async () => {
    const { payload, scannable } = await cleanupFor().build(repo);
    expect(payload.defaultBranch).toBe("main");
    expect(payload.defaultBranchDate).toBeGreaterThan(0);
    const names = payload.candidates.map((c) => path.basename(c.path));
    expect(names).toEqual(await inListedOrder(repo, ["done", "detached-merged", "done-dirty"]));
    const merged = { merged: true, redundant: false, inactive: false };
    expect(byName(payload.candidates, (c) => [c.facts, c.changes])).toEqual({
      done: [merged, "clean"],
      "detached-merged": [merged, "clean"],
      "done-dirty": [merged, "dirty"]
    });
    const detached = payload.candidates.find((c) => c.branch === null);
    expect(detached).toMatchObject({ head: detachedMergedHead });
    expect(path.basename(detached!.path)).toBe("detached-merged");
    expect(detached!.lastActivitySec).toBeGreaterThan(NOW_SEC - DAY);
    // Not merged, not exempt: what a deep check would ask about, the detached
    // HEAD by its hash.
    const order = await inListedOrder(repo, ["wip", "squashed", "detached-squashed"]);
    const keys: Record<string, string> = {
      wip: "wip",
      squashed: "squashed",
      "detached-squashed": detachedSquashedHead
    };
    expect(scannable).toEqual(order.map((name) => keys[name]));
    expect(payload.scannable).toBe(3);
  });

  it("tells which of the worktrees listed it would suggest, without reading any one's changes", async () => {
    const asked: string[] = [];
    const cleanup = cleanupFor({
      gitClientFor: (dir) => {
        asked.push(dir);
        return simpleGit(dir);
      }
    });
    const listed = await loadWorktrees(simpleGit(repo));
    const rows = await cleanup.suggested(repo, listed);
    expect(rows.map((row) => path.basename(row.path))).toEqual(
      await inListedOrder(repo, ["done", "detached-merged", "done-dirty"])
    );
    expect(rows[0]).not.toHaveProperty("changes");
    expect([...new Set(asked)]).toEqual([repo]);
    // Of those handed in only, and none of the main one alone.
    expect(await cleanup.suggested(repo, listed.slice(0, 1))).toEqual([]);
  });

  it("adds the squash-merged worktrees once the deep check has run, a detached HEAD too", async () => {
    const progress: number[] = [];
    const { payload, cancelled } = await cleanupFor().scan(repo, {
      isCancelled: () => false,
      onProgress: (done) => progress.push(done)
    });
    expect(cancelled).toBe(false);
    expect(progress).toEqual([1, 2, 3]);
    const all = ["done", "squashed", "detached-merged", "detached-squashed", "done-dirty"];
    expect(payload.candidates.map((c) => path.basename(c.path))).toEqual(
      await inListedOrder(repo, all)
    );
    expect(byName(payload.candidates, (c) => [c.facts.merged, c.facts.redundant])).toEqual({
      done: [true, false],
      squashed: [false, true],
      "detached-merged": [true, false],
      "detached-squashed": [false, true],
      "done-dirty": [true, false]
    });
  });

  // #781: git prefers a tag over a branch of the same name.
  it("does not take a tag named like the branch for it", async () => {
    git(["tag", "wip", "refs/heads/main"], repo);
    try {
      const { payload } = await cleanupFor().scan(repo, noHooks);
      const names = payload.candidates.map((c) => path.basename(c.path));
      expect(names).toContain("squashed");
      expect(names).not.toContain("wip");
    } finally {
      git(["tag", "-d", "wip"], repo);
    }
  });

  it("does not take a tag named like the default branch for the basis", async () => {
    // The tag has `wip` and the squashed branch's own commit in it.
    const tree = out(repo, "rev-parse", "refs/heads/main^{tree}");
    const parents = ["-p", "refs/heads/wip", "-p", squashedHead];
    git(["tag", "main", out(repo, "commit-tree", tree, ...parents, "-m", "tagged")], repo);
    try {
      const { payload } = await cleanupFor().scan(repo, noHooks);
      expect(payload.defaultBranch).toBe("main");
      expect(byName(payload.candidates, (c) => [c.facts.merged, c.facts.redundant])).toEqual({
        done: [true, false],
        squashed: [false, true],
        "detached-merged": [true, false],
        "detached-squashed": [false, true],
        "done-dirty": [true, false]
      });
    } finally {
      git(["tag", "-d", "main"], repo);
    }
  });

  it("measures a detached HEAD against a local default branch named like a remote one", async () => {
    const r = makeRepo();
    const place = makeTempDir("ngg-wtc-");
    try {
      git(["branch", "-m", "main", "remotes/foo/main"], r);
      git(["worktree", "add", "-q", "--detach", path.join(place, "merged")], r);
      const { payload } = await cleanupFor().build(r);
      expect(payload.defaultBranch).toBe("remotes/foo/main");
      expect(payload.defaultBranchDate).toBeGreaterThan(0);
      expect(byName(payload.candidates, (c) => c.facts.merged)).toEqual({ merged: true });
    } finally {
      rmrf(r);
      rmrf(place);
    }
  });

  it("says it cannot tell a worktree's changes when git status fails, never clean", async () => {
    const failing = (r: string): SimpleGit => {
      const real = simpleGit(r);
      return new Proxy(real, {
        get(target, key, receiver) {
          if (key !== "raw") return Reflect.get(target, key, receiver);
          return (args: string[]) =>
            args.includes("status") && args.some((arg) => path.basename(arg) === "done")
              ? Promise.reject(new Error("status failed"))
              : target.raw(args);
        }
      });
    };
    const { payload } = await cleanupFor({ gitClientFor: failing }).build(repo);
    const done = payload.candidates.find((c) => path.basename(c.path) === "done");
    expect(done?.changes).toBe("unknown");
  });

  it("says it cannot tell when git status prints nothing, as a run that failed silently does", async () => {
    // simple-git reports a run that exits non-zero, or is killed, without a
    // word on stderr as a success with empty output: that must not read clean.
    const silent = (r: string): SimpleGit => {
      const real = simpleGit(r);
      return new Proxy(real, {
        get(target, key, receiver) {
          if (key !== "raw") return Reflect.get(target, key, receiver);
          return (args: string[]) =>
            args.includes("status") ? Promise.resolve("") : target.raw(args);
        }
      });
    };
    const { payload } = await cleanupFor({ gitClientFor: silent }).build(repo);
    expect(payload.candidates.length).toBeGreaterThan(0);
    expect(payload.candidates.map((c) => c.changes)).toEqual(
      payload.candidates.map(() => "unknown")
    );
  });

  it("has something to clean", async () => {
    expect(nothingToClean((await cleanupFor().build(repo)).payload)).toBe(false);
  });
});

/** A payload of `candidates`, and `others` nothing suggests removing. */
function payloadOf(
  candidates: WorktreeCleanupCandidate[],
  others: WorktreeCleanupCandidate[] = []
) {
  return { candidates, others, scannable: 0, defaultBranch: "main", defaultBranchDate: 0 };
}

describe("nothingToClean", () => {
  const row: WorktreeCleanupCandidate = {
    path: "/wt/x",
    branch: "x",
    head: "a".repeat(40),
    facts: { merged: false, redundant: false, inactive: true },
    prunable: false,
    branchExempt: false,
    changes: "clean",
    inProgress: null,
    submodules: false
  };

  it("is false while there is a worktree to pick that nothing suggests removing", () => {
    expect(nothingToClean(payloadOf([], [row]))).toBe(false);
  });

  it("is false while there is a candidate", () => {
    expect(nothingToClean(payloadOf([row]))).toBe(false);
  });

  it("is true with neither", () => {
    expect(nothingToClean(payloadOf([]))).toBe(true);
  });
});

describe("a repository with nothing to clean", () => {
  let repo: string;
  beforeAll(() => {
    repo = makeRepo();
  });
  afterAll(() => rmrf(repo));

  it("says so, with no candidate and nothing to scan", async () => {
    const { payload } = await cleanupFor().build(repo);
    expect(payload.candidates).toEqual([]);
    expect(payload.scannable).toBe(0);
    expect(nothingToClean(payload)).toBe(true);
  });
});

describe("a repository with no default branch", () => {
  let repo: string;
  let trees: string;
  const at = (name: string) => path.join(trees, name);
  let oldHead: string;

  beforeAll(() => {
    // `line` is no name the default branch is detected by, and there is no
    // remote to ask.
    repo = makeRepo();
    trees = makeTempDir("ngg-wtc-");
    git(["branch", "-m", "main", "line"], repo);
    git(["checkout", "-q", "-b", "old"], repo);
    oldHead = commit(repo, "old-file", 90);
    git(["checkout", "-q", "-b", "fresh", "line"], repo);
    commit(repo, "fresh-file");
    git(["checkout", "-q", "line"], repo);
    git(["branch", "ancestor", "line"], repo);
    git(["worktree", "add", "-q", at("old"), "old"], repo);
    git(["worktree", "add", "-q", "--detach", at("old-detached"), oldHead], repo);
    git(["worktree", "add", "-q", at("fresh"), "fresh"], repo);
    git(["worktree", "add", "-q", at("ancestor"), "ancestor"], repo);
  });

  afterAll(() => {
    rmrf(repo);
    rmrf(trees);
  });

  it("marks nothing merged or redundant and scans nothing, but still marks inactive", async () => {
    const { payload, scannable } = await cleanupFor().build(repo);
    expect(payload.defaultBranch).toBeNull();
    expect(payload.defaultBranchDate).toBe(0);
    expect(scannable).toEqual([]);
    expect(payload.scannable).toBe(0);
    const inactive = { merged: false, redundant: false, inactive: true };
    expect(payload.candidates.map((c) => path.basename(c.path))).toEqual(
      await inListedOrder(repo, ["old", "old-detached"])
    );
    expect(byName(payload.candidates, (c) => c.facts)).toEqual({
      old: inactive,
      "old-detached": inactive
    });
  });

  it("finds nothing more in a deep check", async () => {
    const { payload } = await cleanupFor().scan(repo, noHooks);
    expect(payload.defaultBranch).toBeNull();
    expect(payload.candidates.map((c) => path.basename(c.path))).toEqual(
      await inListedOrder(repo, ["old", "old-detached"])
    );
  });
});

describe("a default branch lost between the facts read and the deep check", () => {
  let repo: string;
  let trees: string;
  const at = (name: string) => path.join(trees, name);

  beforeAll(() => {
    repo = makeRepo();
    trees = makeTempDir("ngg-wtc-");
    git(["branch", "done"], repo);
    git(["checkout", "-q", "-b", "wip"], repo);
    commit(repo, "wip-file");
    git(["checkout", "-q", "-b", "old", "main"], repo);
    commit(repo, "old-file", 90);
    git(["checkout", "-q", "main"], repo);
    git(["worktree", "add", "-q", at("done"), "done"], repo);
    git(["worktree", "add", "-q", at("wip"), "wip"], repo);
    git(["worktree", "add", "-q", at("old"), "old"], repo);
  });

  afterAll(() => {
    rmrf(repo);
    rmrf(trees);
  });

  it("drops merged and redundant, scans nothing more, and keeps inactive", async () => {
    const reader = createGitSnapshotReader({
      gitClientFor: (r: string) => simpleGit(r),
      gitPath: () => "git"
    });
    let renamed = false;
    const branchFacts = createBranchFacts({
      // The facts are read with `main` as the basis; then `main` becomes a
      // name no default branch is detected by, before the scan looks.
      readSnapshot: async (r, showRemote) => {
        const snapshot = await reader(r, showRemote);
        if (!renamed) {
          git(["branch", "-m", "main", "line"], repo);
          renamed = true;
        }
        return snapshot;
      },
      filterStore: { has: () => false, get: () => [], set: () => true },
      resolveShowRemote: () => false,
      resolveExemptPatterns: () => [],
      resolveInactiveThresholdDays: () => 30,
      resolveShowSpecificBranches: () => [],
      resolveShowCurrentBranchByDefault: () => false,
      nowMs: () => Date.now()
    });
    const { payload } = await cleanupFor({ branchFacts }).scan(repo, noHooks);
    expect(renamed).toBe(true);
    expect(payload.defaultBranch).toBeNull();
    expect(payload.scannable).toBe(0);
    expect(payload.candidates.map((c) => [path.basename(c.path), c.facts])).toEqual([
      ["old", { merged: false, redundant: false, inactive: true }]
    ]);
  });
});

describe("what a worktree is measured by", () => {
  let repo: string;
  let trees: string;
  const at = (name: string) => path.join(trees, name);
  let committerOld: number;

  /** Commit `name` on the current branch with its author and committer dates
   *  `authorDaysAgo` and `committerDaysAgo` days back. */
  function commitDated(name: string, authorDaysAgo: number, committerDaysAgo: number): string {
    fs.writeFileSync(path.join(repo, name), name);
    git(["add", name], repo);
    cp.execFileSync("git", ["commit", "-qm", name], {
      cwd: repo,
      stdio: "pipe",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `@${NOW_SEC - authorDaysAgo * DAY} +0000`,
        GIT_COMMITTER_DATE: `@${NOW_SEC - committerDaysAgo * DAY} +0000`
      }
    });
    return out(repo, "rev-parse", "HEAD");
  }

  beforeAll(() => {
    repo = makeRepo();
    trees = makeTempDir("ngg-wtc-");
    // Off main, so neither is merged: inactivity is their only possible fact.
    git(["checkout", "-q", "-b", "side"], repo);
    const committedLongAgo = commitDated("committed-long-ago", 0, 90);
    committerOld = NOW_SEC - 90 * DAY;
    const authoredLongAgo = commitDated("authored-long-ago", 90, 0);
    git(["checkout", "-q", "main"], repo);
    git(["branch", "-D", "side"], repo);
    git(["worktree", "add", "-q", "--detach", at("committed-long-ago"), committedLongAgo], repo);
    git(["worktree", "add", "-q", "--detach", at("authored-long-ago"), authoredLongAgo], repo);
    // Merged, with only an untracked file, in a repository whose `git status`
    // hides untracked files unless asked.
    git(["config", "status.showUntrackedFiles", "no"], repo);
    git(["worktree", "add", "-q", "-b", "untracked-only", at("untracked-only"), "main"], repo);
    fs.writeFileSync(path.join(at("untracked-only"), "untracked"), "x");
  });

  afterAll(() => {
    rmrf(repo);
    rmrf(trees);
  });

  it("judges a detached HEAD inactive by its committer date, as a branch is", async () => {
    const { payload } = await cleanupFor().build(repo);
    const detached = payload.candidates.filter((c) => c.branch === null);
    expect(detached.map((c) => [path.basename(c.path), c.facts])).toEqual([
      ["committed-long-ago", { merged: false, redundant: false, inactive: true }]
    ]);
    expect(detached[0].lastActivitySec).toBe(committerOld);
  });

  it("counts untracked files as changes, whatever status.showUntrackedFiles says", async () => {
    const { payload } = await cleanupFor().build(repo);
    const row = payload.candidates.find((c) => path.basename(c.path) === "untracked-only");
    expect(row?.facts.merged).toBe(true);
    expect(row?.changes).toBe("dirty");
  });
});

describe("a worktree with an operation in progress (#779)", () => {
  let repo: string;
  let trees: string;
  const at = (name: string) => path.join(trees, name);
  /** What each row says is in progress, and whether it opens ticked. */
  const said = (candidates: readonly WorktreeCleanupCandidate[]) =>
    byName(candidates, (c) => [c.inProgress, isWorktreePreChecked(c)]);

  beforeAll(() => {
    repo = makeRepo();
    trees = makeTempDir("ngg-wtc-");
    commit(repo, "one");
    commit(repo, "two");
    git(["worktree", "add", "-q", "-b", "done", at("done"), "main"], repo);
    // Paused before its first commit: HEAD is main's, nothing uncommitted is
    // left, and what was is in the autostash alone.
    git(["worktree", "add", "-q", "-b", "keep/rebased", at("rebasing"), "main~1"], repo);
    commit(at("rebasing"), "own");
    fs.writeFileSync(path.join(at("rebasing"), "f"), "not committed");
    rebaseWithTodo(at("rebasing"), "break\n", ["--autostash", "main"]);
    git(["worktree", "add", "-q", "-b", "keep/bisected", at("bisecting"), "main"], repo);
    git(["bisect", "start", "main", "main~2"], at("bisecting"));
    // Its commit is on main by content only: the deep check's to find.
    git(["worktree", "add", "-q", "-b", "picked", at("picked"), "main"], repo);
    commit(at("picked"), "three");
    git(["bisect", "start"], at("picked"));
    git(["merge", "-q", "--squash", "picked"], repo);
    git(["commit", "-qm", "squash"], repo);
  });

  afterAll(() => {
    rmrf(repo);
    rmrf(trees);
  });

  it("is listed as such, and not ticked for being merged and clean", async () => {
    const { payload } = await cleanupFor().build(repo);
    expect(byName(payload.candidates, (c) => [c.facts.merged, c.changes])).toEqual({
      done: [true, "clean"],
      rebasing: [true, "clean"],
      bisecting: [true, "clean"]
    });
    expect(said(payload.candidates)).toEqual({
      done: [null, true],
      rebasing: [{ operation: "rebase", autostash: true }, false],
      bisecting: [{ operation: "bisect", autostash: false }, false]
    });
  });

  it("is not ticked once the deep check has run either", async () => {
    const { payload } = await cleanupFor().scan(repo, noHooks);
    expect(byName(payload.candidates, (c) => c.facts.redundant)).toMatchObject({ picked: true });
    expect(said(payload.candidates)).toEqual({
      done: [null, true],
      rebasing: [{ operation: "rebase", autostash: true }, false],
      bisecting: [{ operation: "bisect", autostash: false }, false],
      picked: [{ operation: "bisect", autostash: false }, false]
    });
  });

  it("is not listed, nor scanned, when the branch it took HEAD off is always shown", async () => {
    const cleanup = cleanupFor({ resolveExemptPatterns: () => ["keep/*"] });
    const built = await cleanup.build(repo);
    expect(built.payload.candidates.map((c) => path.basename(c.path))).toEqual(["done"]);
    expect(built.scannable).toEqual(["picked"]);
    const { payload } = await cleanup.scan(repo, noHooks);
    expect(payload.candidates.map((c) => path.basename(c.path)).toSorted()).toEqual([
      "done",
      "picked"
    ]);
  });

  it("reads the same from a linked worktree of the repository", async () => {
    const { payload } = await cleanupFor().build(at("done"));
    expect(said(payload.candidates)).toMatchObject({
      rebasing: [{ operation: "rebase", autostash: true }, false]
    });
  });

  it("is not ticked for a squash merge that set changes aside, though git marks none", async () => {
    const { main, trees: folder } = makeMergeAutostash({ squash: true });
    onTestFinished(() => {
      rmrf(main);
      rmrf(folder);
    });
    const { payload } = await cleanupFor().build(main);
    expect(payload.candidates.map((c) => [c.facts.merged, c.changes])).toEqual([[true, "clean"]]);
    expect(said(payload.candidates)).toEqual({
      linked: [{ operation: "merge", autostash: true }, false]
    });
  });
});

describe("a worktree with submodules (#783)", () => {
  let repo: string;
  let trees: string;
  let library: string;
  const at = (name: string) => path.join(trees, name);

  beforeAll(() => {
    repo = makeRepo();
    trees = makeTempDir("ngg-wtc-");
    library = addSubmodule(repo);
    // What git would leave out of a worktree's changes: all that is in the
    // submodule, and the untracked files in it by its own config.
    git(["config", "submodule.sub.ignore", "all"], repo);
    for (const name of ["plain", "clean", "changed", "untracked"]) {
      git(["worktree", "add", "-q", "-b", name, at(name), "main"], repo);
      if (name !== "plain") initSubmodules(at(name));
    }
    fs.writeFileSync(path.join(at("changed"), "sub", "f"), "changed");
    git(["config", "status.showUntrackedFiles", "no"], path.join(at("untracked"), "sub"));
    fs.writeFileSync(path.join(at("untracked"), "sub", "new"), "x");
  });

  afterAll(() => {
    rmrf(repo);
    rmrf(trees);
    rmrf(library);
  });

  it("is told, and not ticked, once they are initialised, though merged and clean", async () => {
    const { payload } = await cleanupFor().build(repo);
    expect(
      byName(payload.candidates, (c) => [c.facts.merged, c.submodules, isWorktreePreChecked(c)])
    ).toEqual({
      plain: [true, false, true],
      clean: [true, true, false],
      changed: [true, true, false],
      untracked: [true, true, false]
    });
  });

  it("has the changes in them counted, though the submodule is set to `ignore = all`", async () => {
    const { payload } = await cleanupFor().build(repo);
    expect(byName(payload.candidates, (c) => c.changes)).toEqual({
      plain: "clean",
      clean: "clean",
      changed: "dirty",
      untracked: "dirty"
    });
  });

  it("is clean with its submodule on a branch with no commit yet and no file", async () => {
    const main = makeRepo();
    const folders = [main, makeTempDir("ngg-wtc-"), addSubmodule(main)];
    onTestFinished(() => folders.forEach(rmrf));
    const worktree = path.join(folders[1], "unborn");
    git(["worktree", "add", "-q", "-b", "unborn", worktree, "main"], main);
    initSubmodules(worktree);
    startUnborn(path.join(worktree, "sub"));

    const { payload } = await cleanupFor().build(main);

    expect(byName(payload.candidates, (c) => c.changes)).toEqual({ unborn: "clean" });
  });

  it("is clean with only links to folders in its submodule, not with a file, or staged content a link stands in for (#784)", async () => {
    const main = makeRepo();
    const outside = makeTempDir("ngg-wtc-outside-");
    const folders = [main, outside, makeTempDir("ngg-wtc-"), addSubmodule(main)];
    onTestFinished(() => folders.forEach(rmrf));
    // Not empty: on Windows git goes into a junction, and lists no empty folder.
    fs.writeFileSync(path.join(outside, "keep.txt"), "x");
    const inSubmodule = (name: string, file: string) => path.join(folders[2], name, "sub", file);
    const linkAt = (link: string) =>
      fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    for (const name of ["link", "link-and-file", "over-staged"]) {
      const worktree = path.join(folders[2], name);
      git(["worktree", "add", "-q", "-b", name, worktree, "main"], main);
      initSubmodules(worktree);
    }
    linkAt(inSubmodule("link", "shared"));
    linkAt(inSubmodule("link-and-file", "shared"));
    fs.writeFileSync(inSubmodule("link-and-file", "new"), "x");
    fs.writeFileSync(inSubmodule("over-staged", "f"), "staged only");
    git(["add", "f"], inSubmodule("over-staged", ""));
    fs.rmSync(inSubmodule("over-staged", "f"));
    linkAt(inSubmodule("over-staged", "f"));

    const { payload } = await cleanupFor().build(main);

    expect(byName(payload.candidates, (c) => [c.changes, isWorktreePreChecked(c)])).toEqual({
      link: ["clean", false],
      "link-and-file": ["dirty", false],
      "over-staged": ["dirty", false]
    });
  });

  it("has the changes counted in a submodule of a submodule, set to `ignore = all` there", async () => {
    const main = makeRepo();
    const folders = [main, makeTempDir("ngg-wtc-"), ...addNestedSubmodule(main)];
    onTestFinished(() => folders.forEach(rmrf));
    for (const name of ["clean", "changed"]) {
      const worktree = path.join(folders[1], name);
      git(["worktree", "add", "-q", "-b", name, worktree, "main"], main);
      initSubmodules(worktree);
    }
    fs.writeFileSync(path.join(folders[1], "changed", "sub", "nested", "f"), "changed");

    const { payload } = await cleanupFor().build(main);

    expect(byName(payload.candidates, (c) => c.changes)).toEqual({
      clean: "clean",
      changed: "dirty"
    });
  });
});

describe("a worktree whose only changes are links to folders (#784)", () => {
  let repo: string;
  let trees: string;
  let outside: string;
  const at = (name: string) => path.join(trees, name);
  /** A link at `link` to `target`: a junction on Windows, a symlink elsewhere. */
  const linkTo = (target: string, link: string) =>
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  /** What each row says of its changes, and whether it opens ticked. */
  const said = async (gitClientFor?: WorktreeCleanupDeps["gitClientFor"]) => {
    const { payload } = await cleanupFor(gitClientFor && { gitClientFor }).build(repo);
    return byName(payload.candidates, (c) => [c.changes, isWorktreePreChecked(c)]);
  };
  /** Clients whose `git status` answers what `answer` makes of its output. */
  const statusAs =
    (answer: (out: string, worktree: string) => string | Promise<string>) =>
    (r: string): SimpleGit =>
      new Proxy(simpleGit(r), {
        get(target, key, receiver) {
          if (key !== "raw") return Reflect.get(target, key, receiver);
          return async (args: string[]) => {
            const printed = await target.raw(args);
            if (!args.includes("status")) return printed;
            return answer(printed, path.basename(args[args.indexOf("-C") + 1]));
          };
        }
      });

  beforeAll(() => {
    repo = makeRepo();
    trees = makeTempDir("ngg-wtc-");
    outside = makeTempDir("ngg-wtc-outside-");
    // Not empty: on Windows git goes into a junction, and lists no empty folder.
    fs.writeFileSync(path.join(outside, "keep.txt"), "x");
    fs.mkdirSync(path.join(outside, "folder"));
    linkTo(path.join(outside, "folder"), path.join(outside, "inner"));
    // With the slash, git ignores a folder of the name, not a symlink.
    fs.writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
    git(["add", ".gitignore"], repo);
    // A tracked folder with a name `outside` has too, for a link to stand in for.
    fs.mkdirSync(path.join(repo, "dir"));
    fs.writeFileSync(path.join(repo, "dir", "inner"), "x");
    fs.writeFileSync(path.join(repo, "a.txt"), "x");
    git(["add", "dir", "a.txt"], repo);
    git(["commit", "-qm", "ignore"], repo);
    for (const name of [
      "links",
      "link-and-file",
      "link-in-folder",
      "replaced",
      "link-to-file",
      "over-staged-edit",
      "over-staged-new"
    ]) {
      git(["worktree", "add", "-q", "-b", name, at(name), "main"], repo);
    }
    linkTo(outside, path.join(at("links"), "node_modules"));
    linkTo(outside, path.join(at("links"), "資料 夾"));
    linkTo(outside, path.join(at("link-and-file"), "shared"));
    fs.writeFileSync(path.join(at("link-and-file"), "untracked"), "x");
    // Git names the folder alone: what else is in it, it does not say.
    fs.mkdirSync(path.join(at("link-in-folder"), "new"));
    linkTo(outside, path.join(at("link-in-folder"), "new", "shared"));
    fs.writeFileSync(path.join(at("link-in-folder"), "new", "untracked"), "x");
    // `dir/inner` is gone, though a link to a folder is found at its path, past the link.
    rmrf(path.join(at("replaced"), "dir"));
    linkTo(outside, path.join(at("replaced"), "dir"));
    // Staged content no commit has, a link now where its file was.
    for (const [name, file] of [
      ["over-staged-edit", "a.txt"],
      ["over-staged-new", "new.txt"]
    ]) {
      fs.writeFileSync(path.join(at(name), file), "staged only");
      git(["add", file], at(name));
      fs.rmSync(path.join(at(name), file));
      linkTo(outside, path.join(at(name), file));
    }
    // A symlink to a file needs a privilege on Windows: a plain file there.
    const toFile = path.join(at("link-to-file"), "to-file");
    if (process.platform === "win32") fs.writeFileSync(toFile, "x");
    else fs.symlinkSync(path.join(repo, ".gitignore"), toFile);
  });

  afterAll(() => [repo, trees, outside].forEach(rmrf));

  it("is clean and opens ticked; one with anything else changed is neither", async () => {
    expect(await said()).toEqual({
      links: ["clean", true],
      "link-and-file": ["dirty", false],
      "link-in-folder": ["dirty", false],
      replaced: ["dirty", false],
      "link-to-file": ["dirty", false],
      "over-staged-edit": ["dirty", false],
      "over-staged-new": ["dirty", false]
    });
  });

  it("is the same where git lists a junction as a folder, with a slash, as on Windows", async () => {
    const slashed = statusAs((printed, worktree) =>
      worktree === "links" || worktree === "link-and-file"
        ? printed
            .split("\0")
            .map((entry) =>
              /^\?\? (node_modules|資料 夾|shared)$/.test(entry) ? `${entry}/` : entry
            )
            .join("\0")
        : printed
    );
    expect(await said(slashed)).toMatchObject({
      links: ["clean", true],
      "link-and-file": ["dirty", false],
      "link-in-folder": ["dirty", false]
    });
  });

  it("cannot be told when git status fails or prints nothing, and is clean once it can", async () => {
    const failing = statusAs(() => Promise.reject(new Error("status failed")));
    expect((await said(failing)).links).toEqual(["unknown", false]);
    expect((await said(statusAs(() => ""))).links).toEqual(["unknown", false]);
    expect((await said()).links).toEqual(["clean", true]);
  });

  it("cannot be told when what a link points at never answers: every row is listed all the same, one with other changes as such", async () => {
    // A mount that answers nothing: a look through the link never returns.
    const real = fs.promises.stat;
    let asked = 0;
    const stat = vi.spyOn(fs.promises, "stat").mockImplementation(((entry, options) => {
      // Through the link, or at where it points.
      const looked = path.resolve(String(entry));
      if (looked !== dead && path.basename(looked) !== "a-link")
        return real(entry, options as never);
      asked++;
      return new Promise(() => {});
    }) as typeof fs.promises.stat);
    onTestFinished(() => stat.mockRestore());
    const dead = path.join(outside, "dead");
    fs.mkdirSync(dead);
    fs.writeFileSync(path.join(dead, "keep.txt"), "x");
    for (const name of ["dead-link", "dead-link-too", "dead-link-and-file"]) {
      git(["worktree", "add", "-q", "-b", name, at(name), "main"], repo);
      linkTo(dead, path.join(at(name), "a-link"));
      onTestFinished(() => {
        rmrf(at(name));
        git(["worktree", "prune"], repo);
      });
    }
    fs.writeFileSync(path.join(at("dead-link-and-file"), "untracked"), "x");

    const listed = {
      links: ["clean", true],
      "link-and-file": ["dirty", false],
      "dead-link": ["unknown", false],
      "dead-link-too": ["unknown", false],
      "dead-link-and-file": ["dirty", false]
    };
    expect(await said()).toMatchObject(listed);
    expect(await said()).toMatchObject(listed);
    // Each look left waiting holds a thread every other file read needs.
    expect(asked).toBe(1);
  });
});

describe("a worktree whose folder is not there", () => {
  it("is listed whatever its branch, with nothing to lose but what git keeps of it", async () => {
    const repo = makeRepo();
    const trees = makeTempDir("ngg-wtc-gone-");
    onTestFinished(() => {
      rmrf(repo);
      rmrf(trees);
    });
    git(["worktree", "add", "-q", "-b", "wip", path.join(trees, "wip")], repo);
    commit(path.join(trees, "wip"), "wip-file");
    git(["worktree", "add", "-q", "-b", "locked", path.join(trees, "locked")], repo);
    git(["worktree", "lock", path.join(trees, "locked")], repo);
    rmrf(path.join(trees, "wip"));
    rmrf(path.join(trees, "locked"));

    const { payload } = await cleanupFor().build(repo);

    expect(byName(payload.candidates, (c) => c)).toEqual({
      wip: expect.objectContaining({
        branch: "wip",
        facts: { merged: false, redundant: false, inactive: false },
        prunable: true,
        changes: "clean",
        inProgress: null,
        submodules: false
      })
    });
  });
});
