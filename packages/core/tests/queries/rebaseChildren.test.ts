import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { rebaseChildren } from "@ging/core/backend/queries/rebaseChildren";
import type { RebaseChild, RebaseChildren } from "@ging/shared/backend/types";

import { git, makeRepo, makeTempDir, rev, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// Which local branches move with a rebase of `<upstream>..<tip>` (#194, #701):
// those whose fork point (`merge-base <branch> <tip>`) lies in the range, read
// from real git. Every commit is empty: only the history's shape matters here.

function commit(repo: string, message: string): string {
  git(["commit", "-q", "--allow-empty", "-m", message], repo);
  return rev(repo, "HEAD");
}

function branchAt(repo: string, name: string, at: string): void {
  git(["checkout", "-q", "-b", name, at], repo);
}

/** The answer's children, by name, so a comparison does not hang on the
 *  order ties are broken in; the order itself is asserted on its own. */
function byName(children: RebaseChild[]): RebaseChild[] {
  return children.toSorted((a, b) => a.name.localeCompare(b.name));
}

async function answer(repo: string, upstream: string, tip: string): Promise<RebaseChildren> {
  const result = await rebaseChildren(simpleGit(repo), { upstream, tip });
  expect(result).not.toBeNull();
  return result!;
}

describe("rebaseChildren on a linear range (real git)", () => {
  // main:    M0 ──────────────────────── u1  (unrelated: from M0)
  //           └ P1 ─ P2 ─ P3                 feature (rebased: main..feature)
  //              │    │    └ g1 ─ g2          grow      (from the tip)
  //              │    │    └ e1 ─ e2          elsewhere at e1 (linked worktree), onElsewhere at e2
  //              │    ├ (stranded)            stranded  (points at P2, 0 commits)
  //              │    └ a1 ─ b1 ─ b2 ─ c1     A at a1, B at b2, C at c1 (nested)
  //              ├ m1                         mid       (from the middle)
  //              └ w1 ─ W (merge of s1)       withMerge (own commits hold a merge)
  let repo: string;
  let worktreeRoot: string;
  let linked: string;
  const c: Record<string, string> = {};

  beforeAll(() => {
    repo = makeRepo();
    c.M0 = rev(repo, "HEAD");

    branchAt(repo, "unrelated", "main");
    c.u1 = commit(repo, "u1");
    branchAt(repo, "side", "main");
    c.s1 = commit(repo, "s1");

    branchAt(repo, "feature", "main");
    c.P1 = commit(repo, "P1");
    c.P2 = commit(repo, "P2");
    c.P3 = commit(repo, "P3");

    branchAt(repo, "grow", c.P3);
    commit(repo, "g1");
    c.g2 = commit(repo, "g2");

    branchAt(repo, "elsewhere", c.P3);
    c.e1 = commit(repo, "e1");
    branchAt(repo, "onElsewhere", c.e1);
    c.e2 = commit(repo, "e2");

    git(["branch", "stranded", c.P2], repo);

    branchAt(repo, "A", c.P2);
    c.a1 = commit(repo, "a1");
    branchAt(repo, "B", c.a1);
    commit(repo, "b1");
    c.b2 = commit(repo, "b2");
    branchAt(repo, "C", c.b2);
    c.c1 = commit(repo, "c1");

    branchAt(repo, "mid", c.P1);
    c.m1 = commit(repo, "m1");

    branchAt(repo, "withMerge", c.P1);
    commit(repo, "w1");
    git(["merge", "-q", "--no-ff", "-m", "W", "side"], repo);
    c.W = rev(repo, "HEAD");

    git(["checkout", "-q", "feature"], repo);

    worktreeRoot = makeTempDir("ngg-wt-");
    linked = toRepoPath(path.join(worktreeRoot, "wt"));
    git(["worktree", "add", "-q", linked, "elsewhere"], repo);
  });

  afterAll(() => {
    git(["worktree", "remove", "--force", linked], repo);
    rmrf(worktreeRoot);
    rmrf(repo);
  });

  it("lists every branch that grew from the range, with its fork point, own commits and parent", async () => {
    const result = await answer(repo, "main", "feature");
    expect(byName(result.children)).toEqual([
      { name: "A", tip: c.a1, forkPoint: c.P2, ownCommits: 1, parent: null },
      { name: "B", tip: c.b2, forkPoint: c.P2, ownCommits: 2, parent: "A" },
      { name: "C", tip: c.c1, forkPoint: c.P2, ownCommits: 1, parent: "B" },
      { name: "grow", tip: c.g2, forkPoint: c.P3, ownCommits: 2, parent: null },
      { name: "mid", tip: c.m1, forkPoint: c.P1, ownCommits: 1, parent: null },
      // On a skipped branch: no parent, so it replays that branch's commit too.
      { name: "onElsewhere", tip: c.e2, forkPoint: c.P3, ownCommits: 2, parent: null },
      { name: "stranded", tip: c.P2, forkPoint: c.P2, ownCommits: 0, parent: null }
    ]);
  });

  it("puts a branch's parent before it", async () => {
    const names = (await answer(repo, "main", "feature")).children.map((child) => child.name);
    expect(names.indexOf("A")).toBeLessThan(names.indexOf("B"));
    expect(names.indexOf("B")).toBeLessThan(names.indexOf("C"));
  });

  it("skips the branch another worktree has checked out, and the one holding a merge", async () => {
    const result = await answer(repo, "main", "feature");
    expect(result.skipped).toEqual([
      { name: "elsewhere", tip: c.e1, reason: "checkedOutElsewhere" },
      { name: "withMerge", tip: c.W, reason: "containsMerge" }
    ]);
  });

  it("leaves out the rebased branch, the upstream and branches that forked before the range", async () => {
    const result = await answer(repo, "main", "feature");
    const named = [...result.children, ...result.skipped].map((entry) => entry.name);
    for (const outside of ["feature", "main", "unrelated", "side"]) {
      expect(named).not.toContain(outside);
    }
  });

  it("reads HEAD as the checked-out branch, which is left out of its own children", async () => {
    const result = await answer(repo, "main", "HEAD");
    expect(result.children.map((child) => child.name)).not.toContain("feature");
    expect(result.children).toHaveLength(7);
  });

  it("says this git supports the todo's update-ref (CI's gits are all 2.38+)", async () => {
    expect((await answer(repo, "main", "feature")).supported).toBe(true);
  });

  it("finds no children for a range that is empty", async () => {
    expect(await answer(repo, "feature", "feature")).toMatchObject({ children: [], skipped: [] });
  });

  it("answers null for a ref that does not resolve, or one read as an option", async () => {
    const client = simpleGit(repo);
    expect(await rebaseChildren(client, { upstream: "main", tip: "no-such-branch" })).toBeNull();
    expect(await rebaseChildren(client, { upstream: "--all", tip: "feature" })).toBeNull();
  });
});

describe("rebaseChildren on a range holding a merge (real git)", () => {
  // main:  M0
  //         └ Q1 ─ Q2 ─────── Q3 (merge of topic)   feature (rebased)
  //             │    └ n1                           onChain  (from the first-parent chain)
  //             └ t1 ─ t2 ┘                         topic    (the merge's second parent)
  //                └ k1                             sideKid  (from the flattened side)
  let repo: string;
  const c: Record<string, string> = {};

  beforeAll(() => {
    repo = makeRepo();
    branchAt(repo, "feature", "main");
    c.Q1 = commit(repo, "Q1");
    branchAt(repo, "topic", c.Q1);
    c.t1 = commit(repo, "t1");
    c.t2 = commit(repo, "t2");
    branchAt(repo, "sideKid", c.t1);
    c.k1 = commit(repo, "k1");
    git(["checkout", "-q", "feature"], repo);
    c.Q2 = commit(repo, "Q2");
    git(["merge", "-q", "--no-ff", "-m", "Q3", "topic"], repo);
    branchAt(repo, "onChain", c.Q2);
    c.n1 = commit(repo, "n1");
    git(["checkout", "-q", "feature"], repo);
  });

  afterAll(() => {
    rmrf(repo);
  });

  it("skips the branches whose fork point is on the merge's flattened side", async () => {
    const result = await answer(repo, "main", "feature");
    expect(result.skipped).toEqual([
      { name: "sideKid", tip: c.k1, reason: "squashedMergeSide" },
      { name: "topic", tip: c.t2, reason: "squashedMergeSide" }
    ]);
  });

  it("still moves a branch that forked from the first-parent chain", async () => {
    const result = await answer(repo, "main", "feature");
    expect(result.children).toEqual([
      { name: "onChain", tip: c.n1, forkPoint: c.Q2, ownCommits: 1, parent: null }
    ]);
  });
});
