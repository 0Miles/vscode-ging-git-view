import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { type SimpleGit, simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBranchFacts, createGitSnapshotReader } from "@ging/core/extension/branchFacts";
import { loadWorktrees } from "@ging/core/extension/repoWorktrees";
import {
  createWorktreeCleanup,
  nothingToClean,
  type WorktreeCleanupDeps
} from "@ging/core/extension/worktreeCleanupService";
import type { WorktreeCleanupCandidate } from "@ging/shared/types";

import { git, makeRepo, makeTempDir, out, rmrf } from "@ging/core/tests/helpers";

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

  it("has something to clean", async () => {
    expect(nothingToClean((await cleanupFor().build(repo)).payload)).toBe(false);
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
