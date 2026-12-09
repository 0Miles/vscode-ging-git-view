import { beforeAll, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";

import { createVscodeMock, makeViewState, receive, setupHtml } from "./setup";

// With local and remote labels combined, a remote branch is drawn as a badge
// nested inside its local head's chip. A tooltip comes from the nearest element
// that has a title, so a badge with none showed its head's — and a head another
// worktree holds says "Checked out in another worktree: <path>", which is not
// true of the remote branch (#629).

const viewState = makeViewState({
  combineLocalAndRemoteBranchLabels: true,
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
    message: "Held by another worktree",
    refs: [
      { hash: "bbb222", name: "wip", type: "head" },
      { hash: "bbb222", name: "origin/wip", type: "remote" }
    ]
  }
];

const chip = (name: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.gitRef[data-name="${name}"]`)!;
/** The tooltip hovering `elem` shows: the title of the nearest element, itself
 *  included, that has one. */
const tooltipOf = (elem: HTMLElement): string | null =>
  elem.closest<HTMLElement>("[title]")?.getAttribute("title") ?? null;

describe("the remote badge folded into a local branch chip", () => {
  beforeAll(async () => {
    vi.resetModules();
    createVscodeMock();
    setupHtml(viewState);
    await import("@ging/webview/main");
    receive({ command: "loadRemotes", remotes: ["origin"], pushDefault: null });
    receive({
      command: "loadBranches",
      token: 0,
      branches: ["main", "wip", "remotes/origin/wip"],
      head: "main",
      hard: true,
      isRepo: true,
      filter: [],
      checkedOutElsewhere: { wip: "/repos/alpha-wip" }
    });
    receive({
      command: "loadCommits",
      token: 0,
      commits,
      head: "aaa111",
      moreCommitsAvailable: false,
      hard: true
    });
  });

  it("is folded into the head's chip", () => {
    const badge = chip("origin/wip");
    expect(badge.classList.contains("gitRefCombined")).toBe(true);
    expect(badge.parentElement).toBe(chip("wip"));
  });

  it("names its own remote branch as its tooltip", () => {
    expect(tooltipOf(chip("origin/wip"))).toBe("origin/wip");
  });

  it("does not show the local branch's worktree tooltip", () => {
    expect(tooltipOf(chip("origin/wip"))).not.toContain("Checked out in another worktree");
  });

  it("leaves the local branch's own worktree tooltip as it was", () => {
    expect(chip("wip").title).toBe("Checked out in another worktree: /repos/alpha-wip");
  });
});
