import { beforeAll, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";

import {
  contextMenuEntries,
  createVscodeMock,
  DEFAULT_REPO,
  graphRow,
  hideMenu,
  makeViewState,
  openMenuOn,
  receive,
  rightClick,
  setupHtml
} from "./setup";

// The VS Code entry's graph menus on a branch, on HEAD, on a branch another
// worktree has checked out, on a remote branch and on a commit, as fixed
// lists: the desktop entry adds worktree items to them (#513,
// graphWorktreeMenu.test.ts); the VS Code entry adds none.

const commits: GitCommitNode[] = [
  {
    hash: "head1",
    parentHashes: ["base1"],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000100,
    message: "On main",
    refs: [
      { hash: "head1", name: "main", type: "head" },
      { hash: "head1", name: "feature", type: "head" },
      { hash: "head1", name: "held", type: "head" }
    ]
  },
  {
    hash: "base1",
    parentHashes: [],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "Base",
    refs: [{ hash: "base1", name: "origin/topic", type: "remote" }]
  }
];

let mock: ReturnType<typeof createVscodeMock>;

beforeAll(async () => {
  vi.resetModules();
  mock = createVscodeMock();
  setupHtml(makeViewState());
  await import("@ging/webview/main");
  receive({ command: "loadRemotes", remotes: ["origin"], pushDefault: null } as never);
  receive({
    command: "loadBranches",
    token: 0,
    branches: ["main", "feature", "held", "remotes/origin/topic"],
    head: "main",
    hard: true,
    isRepo: true,
    filter: [],
    checkedOutElsewhere: { held: "/wt/held" }
  });
  receive({
    command: "loadCommits",
    token: 0,
    commits,
    head: "head1",
    moreCommitsAvailable: false,
    hard: true
  });
});

/** Every entry of the menu `open` raises, dividers as "". */
function entriesOf(open: () => void): string[] {
  open();
  const entries = contextMenuEntries();
  hideMenu();
  return entries;
}

const chip = (kind: "head" | "remote", name: string) => () =>
  openMenuOn(`.gitRef.${kind}[data-name="${name}"]`);

// The lists as the VS Code entry drew them before #513, literally: the
// desktop entry's worktree items (`GraphMenuContributions`) never reach it.
const LOCAL = [
  "Checkout Branch",
  "Rename Branch…",
  "Push Branch…",
  "Create Archive…",
  "Delete Branch…",
  "Merge into current branch…",
  "Rebase current branch on this Branch…",
  "Fast-Forward to Upstream",
  "Check for Unmerged Changes",
  "Create Pull Request…",
  "",
  "Copy Branch Name to Clipboard"
];
const HEAD = [
  "Rename Branch…",
  "Push Branch…",
  "Create Archive…",
  "Check for Unmerged Changes",
  "Create Pull Request…",
  "",
  "Copy Branch Name to Clipboard"
];
const REMOTE = [
  "Checkout Branch…",
  "Merge into current branch…",
  "Pull into current branch…",
  "Fetch into local branch…",
  "Delete Remote Branch…",
  "Check for Unmerged Changes",
  "Create Pull Request…",
  "",
  "Copy Branch Name to Clipboard"
];
const COMMIT = [
  "Add Tag…",
  "Create Branch…",
  "",
  "Checkout…",
  "Cherry Pick…",
  "Revert…",
  "",
  "Merge into current branch…",
  "Reset current branch to this Commit…",
  "Rebase current branch on this Commit…",
  "Export Patch…",
  "",
  "Copy Commit Hash to Clipboard",
  "Copy Commit Subject to Clipboard"
];

function expectUnchanged() {
  expect(entriesOf(chip("head", "feature"))).toEqual(LOCAL);
  // Another worktree's branch: the same menu, no worktree item.
  expect(entriesOf(chip("head", "held"))).toEqual(LOCAL);
  expect(entriesOf(chip("head", "main"))).toEqual(HEAD);
  expect(entriesOf(chip("remote", "origin/topic"))).toEqual(REMOTE);
  expect(entriesOf(() => rightClick(graphRow("base1")))).toEqual(COMMIT);
}

describe("the graph's branch and commit menus in the VS Code entry (#513)", () => {
  it("are the lists they always were", () => {
    expectUnchanged();
  });

  it("stay so when a desktop side view's state reaches the page", () => {
    // What the desktop entry builds its worktree items from: the VS Code
    // entry has no listener for it, and its graph drops it.
    receive({
      command: "sideViewState",
      repo: "/repo",
      worktreesShown: true,
      strings: {
        checkoutInNewWorktree: "Checkout in New Worktree…",
        checkoutInNewWorktreeHead: "head",
        checkoutInNewWorktreeElsewhere: "elsewhere",
        createWorktreeFromCommit: "Create Worktree from This Commit…",
        openInMergeEditor: "Open in Merge Editor",
        openInMergeTool: "Open in Merge Tool"
      }
    } as never);
    expectUnchanged();
  });
});

// The conflict banner's files (#411): the desktop entry adds a menu of the
// ways to open one (conflictBannerMenu.test.ts); the VS Code entry adds none,
// and a file's name opens VS Code's merge editor as it always did.
describe("the conflict banner's files in the VS Code entry (#411)", () => {
  it("have no menu, a desktop side view's state or not, and open VS Code's merge editor", () => {
    receive({ command: "operationState", operation: "merge", conflictedFiles: ["src/a.txt"] });
    receive({
      command: "sideViewState",
      repo: "/repo",
      worktreesShown: true,
      strings: { openInMergeEditor: "Open in Merge Editor", openInMergeTool: "Open in Merge Tool" }
    } as never);
    const file = document.querySelector<HTMLElement>("#conflictBanner .conflictFile")!;
    expect(file.textContent).toBe("src/a.txt");
    mock.clearMessages();

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    file.dispatchEvent(event);
    expect(document.querySelector("#contextMenu.active")).toBeNull();
    expect(mock.sentMessages).toEqual([]);

    file.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(mock.sentMessages).toEqual([
      { command: "openMergeEditor", repo: DEFAULT_REPO, filePath: "src/a.txt" }
    ]);
  });
});
