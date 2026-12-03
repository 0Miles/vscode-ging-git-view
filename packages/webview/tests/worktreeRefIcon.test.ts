import { beforeAll, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";

import { createVscodeMock, makeViewState, receive, setupHtml } from "./setup";

// A branch another worktree has checked out (#508): its chip in the graph
// wears VS Code's worktree codicon in place of the branch icon, and says in
// its tooltip which worktree holds it. The head's own marking is unchanged.

const viewState = makeViewState({
  // Off, so the remote branch renders as its own chip and can be asserted
  // apart from the local head of the same name.
  combineLocalAndRemoteBranchLabels: false,
  muteMergeCommits: false
});

const commits: GitCommitNode[] = [
  {
    hash: "aaa111",
    parentHashes: ["ccc333"],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "Checked out here",
    refs: [{ hash: "aaa111", name: "main", type: "head" }]
  },
  {
    hash: "bbb222",
    parentHashes: ["ccc333"],
    author: "Bob",
    email: "bob@example.com",
    date: 1699500000,
    message: "Held by another worktree",
    refs: [
      { hash: "bbb222", name: "wip", type: "head" },
      { hash: "bbb222", name: "origin/wip", type: "remote" }
    ]
  },
  {
    hash: "ccc333",
    parentHashes: [],
    author: "Carol",
    email: "carol@example.com",
    date: 1699000000,
    message: "Held by no worktree",
    refs: [{ hash: "ccc333", name: "topic", type: "head" }]
  }
];

const BRANCHES = ["main", "wip", "topic", "remotes/origin/wip"];

/** The codicon `worktree` glyph's opening, verbatim from @vscode/codicons
 *  src/icons/worktree.svg; and the Octicons `git-branch` glyph's. */
const WORKTREE_GLYPH = /^M12\.854 14\.8542L14\.854 12\.8542/;
const BRANCH_GLYPH = /^M9\.5 3\.25a2\.25 2\.25 0 1 1 3 2\.122V6/;

const chip = (name: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.gitRef[data-name="${name}"]`)!;
/** The glyph the chip opens with: its own icon, not a nested badge's. */
const glyph = (name: string) =>
  chip(name).querySelector(":scope > svg path")!.getAttribute("d") ?? "";

/** A load of the same branches and commits, the map as given. `hard: false`
 *  is a watcher's refresh: the commits come back unchanged, so the redraw
 *  they would bring does not come. */
function load(checkedOutElsewhere?: Record<string, string>, hard = true) {
  receive({
    command: "loadBranches",
    token: 0,
    branches: BRANCHES,
    head: "main",
    hard,
    isRepo: true,
    filter: [],
    ...(checkedOutElsewhere === undefined ? {} : { checkedOutElsewhere })
  });
  receive({
    command: "loadCommits",
    token: 0,
    commits,
    head: "aaa111",
    moreCommitsAvailable: false,
    hard
  });
}

describe("branch chips of branches other worktrees have checked out", () => {
  beforeAll(async () => {
    vi.resetModules();
    createVscodeMock();
    setupHtml(viewState);
    await import("@ging/webview/main");
    receive({ command: "loadRemotes", remotes: ["origin"], pushDefault: null });
    // As the host sends it: local branch → the other worktree's path, never
    // this worktree's own head.
    load({ wip: "/repos/alpha-wip" });
  });

  it("draws the worktree icon on the chip, and names the worktree in its tooltip", () => {
    expect(glyph("wip")).toMatch(WORKTREE_GLYPH);
    expect(chip("wip").title).toBe("Checked out in another worktree: /repos/alpha-wip");
  });

  it("leaves the head's marking as it was: active, the branch icon, no worktree tooltip", () => {
    expect(chip("main").classList.contains("active")).toBe(true);
    expect(glyph("main")).toMatch(BRANCH_GLYPH);
    expect(chip("main").hasAttribute("title")).toBe(false);
  });

  it("does not give the held branch the head's active styling", () => {
    expect(chip("wip").classList.contains("active")).toBe(false);
  });

  it("leaves a branch no worktree holds, and the remote of the held one, as they were", () => {
    expect(glyph("topic")).toMatch(BRANCH_GLYPH);
    expect(chip("topic").hasAttribute("title")).toBe(false);
    expect(glyph("origin/wip")).toMatch(BRANCH_GLYPH);
    expect(chip("origin/wip").hasAttribute("title")).toBe(false);
  });

  it("redraws the chip as a plain branch once no other worktree holds it", () => {
    load();
    expect(glyph("wip")).toMatch(BRANCH_GLYPH);
    expect(chip("wip").hasAttribute("title")).toBe(false);
    load({ wip: "/repos/alpha-wip" });
    expect(glyph("wip")).toMatch(WORKTREE_GLYPH);
  });

  // A worktree added or removed elsewhere changes only the map: git's
  // watcher refreshes softly, and the commits it reloads are the same.
  it("redraws the chip on a soft refresh that only marks a branch as held elsewhere", () => {
    load({});
    expect(glyph("wip")).toMatch(BRANCH_GLYPH);
    load({ wip: "/repos/alpha-wip" }, false);
    expect(glyph("wip")).toMatch(WORKTREE_GLYPH);
    expect(chip("wip").title).toBe("Checked out in another worktree: /repos/alpha-wip");
  });

  it("redraws the chip on a soft refresh that only frees a branch another worktree held", () => {
    load({ wip: "/repos/alpha-wip" });
    expect(glyph("wip")).toMatch(WORKTREE_GLYPH);
    load({}, false);
    expect(glyph("wip")).toMatch(BRANCH_GLYPH);
    expect(chip("wip").hasAttribute("title")).toBe(false);
  });

  it("redraws the chip on a soft refresh that only moves the branch to another worktree", () => {
    load({ wip: "/repos/alpha-wip" });
    load({ wip: "/repos/alpha-other" }, false);
    expect(chip("wip").title).toBe("Checked out in another worktree: /repos/alpha-other");
  });
});
