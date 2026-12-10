import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";
import type * as GG from "@ging/shared/types";

import { createVscodeMock, makeViewState, receive, setupHtml } from "./setup";

// What a soft refresh redraws (#629). A soft refresh — the file watcher's — asks
// for the branches, then for the commits, and the commits that come back the
// same are not redrawn. So a change only the branch half can see has to bring
// its own redraw: the dimmed branches did not, and their chips kept the look of
// the previous load. And a change both halves see is one redraw, not two: the
// branch half's own redraw ran before the commit half's, and the commit half
// drew the whole table again.
//
// One webview is booted for the whole file and the scenarios run in order.

const viewState = makeViewState({
  // Off, so the remote branch is a chip of its own whose dimming is asserted
  // apart from the local head's.
  combineLocalAndRemoteBranchLabels: false,
  muteMergeCommits: false
});

const commits: GitCommitNode[] = [
  {
    hash: "aaa111",
    parentHashes: ["bbb222"],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "Checked out here",
    refs: [{ hash: "aaa111", name: "main", type: "head" }]
  },
  {
    hash: "bbb222",
    parentHashes: [],
    author: "Bob",
    email: "bob@example.com",
    date: 1699500000,
    message: "Merged work",
    refs: [
      { hash: "bbb222", name: "done", type: "head" },
      { hash: "bbb222", name: "origin/done", type: "remote" }
    ]
  }
];
/** The same commits with a tag on the base commit: a change the branch list
 *  cannot see. */
const commitsWithTag: GitCommitNode[] = [
  commits[0],
  { ...commits[1], refs: [...commits[1].refs, { hash: "bbb222", name: "v1", type: "tag" }] }
];

function branches(
  hard: boolean,
  extra: { dimmedBranches?: string[]; checkedOutElsewhere?: Record<string, string> } = {}
): GG.ResponseMessage {
  return {
    command: "loadBranches",
    token: 0,
    branches: ["main", "done", "remotes/origin/done"],
    head: "main",
    hard,
    isRepo: true,
    filter: [],
    ...extra
  };
}
function commitsAnswer(hard: boolean, answer: GitCommitNode[] = commits): GG.ResponseMessage {
  return {
    command: "loadCommits",
    token: 0,
    commits: answer,
    head: "aaa111",
    moreCommitsAvailable: false,
    hard
  };
}

const chip = (name: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.gitRef[data-name="${name}"]`)!;
const dimmed = (name: string) => chip(name).classList.contains("dimmedRef");

/** Counts the redraws of the commit table: each one replaces the table's
 *  contents whole, which is one child-list record on its container. */
let tableWrites: MutationObserver;
function redrawsSince(): number {
  return tableWrites.takeRecords().filter((r) => r.addedNodes.length > 0).length;
}

/** The file watcher's refresh, answered with `branchAnswer` and then
 *  `commitAnswer`, returning how many times the table was drawn meanwhile. */
function softRefresh(branchAnswer: GG.ResponseMessage, commitAnswer: GG.ResponseMessage) {
  redrawsSince();
  receive({ command: "refresh" });
  receive(branchAnswer);
  receive(commitAnswer);
  return redrawsSince();
}

describe("a soft refresh", () => {
  beforeAll(async () => {
    vi.resetModules();
    createVscodeMock();
    setupHtml(viewState);
    await import("@ging/webview/main");
    receive({ command: "loadRemotes", remotes: ["origin"], pushDefault: null });
    receive(branches(true));
    receive(commitsAnswer(true));
    tableWrites = new MutationObserver(() => {});
    tableWrites.observe(document.getElementById("commitTable")!, { childList: true });
  });
  afterAll(() => tableWrites.disconnect());

  it("starts with no branch dimmed", () => {
    expect(dimmed("done")).toBe(false);
    expect(dimmed("origin/done")).toBe(false);
  });

  it("dims the branches it newly reports dimmed, when nothing else changed", () => {
    softRefresh(
      branches(false, { dimmedBranches: ["done", "remotes/origin/done"] }),
      commitsAnswer(false)
    );
    expect(dimmed("done")).toBe(true);
    expect(dimmed("origin/done")).toBe(true);
    expect(dimmed("main")).toBe(false);
  });

  it("brings back the branches it no longer reports dimmed, when nothing else changed", () => {
    softRefresh(branches(false, { dimmedBranches: ["done"] }), commitsAnswer(false));
    expect(dimmed("done")).toBe(true);
    expect(dimmed("origin/done")).toBe(false);
    softRefresh(branches(false, { dimmedBranches: [] }), commitsAnswer(false));
    expect(dimmed("done")).toBe(false);
  });

  it("draws the table once when only the commits changed", () => {
    expect(softRefresh(branches(false), commitsAnswer(false, commitsWithTag))).toBe(1);
  });

  it("draws the table once when the worktree map and the commits both changed", () => {
    const redraws = softRefresh(
      branches(false, { checkedOutElsewhere: { done: "/repos/alpha-done" } }),
      commitsAnswer(false, commits)
    );
    expect(redraws).toBe(1);
    expect(chip("done").title).toBe("Checked out in another worktree: /repos/alpha-done");
  });

  it("still draws the table once when only the worktree map changed", () => {
    expect(softRefresh(branches(false), commitsAnswer(false, commits))).toBe(1);
    expect(chip("done").hasAttribute("title")).toBe(false);
  });
});
