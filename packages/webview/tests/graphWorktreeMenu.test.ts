import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";

import {
  clickElem,
  contextMenuEntries,
  createVscodeMock,
  graphRow,
  hear,
  hideMenu,
  makeViewState,
  receive,
  rightClick,
  setupHtml
} from "./setup";
import { startDesktop } from "./startDesktop";

// The desktop entry's worktree items in the graph's own branch and commit
// menus (#513), added as it starts the graph (`GraphMenuContributions`,
// ADR-0035): Checkout in New Worktree… on a branch, as the Branches view has
// it (#509), and a worktree from a commit. Their words come with the side
// views' state. The VS Code entry's menus: graphMenusVscode.test.ts.

/** Full hashes: the commit item names the commit by its whole hash. */
const TIP = "1111111111111111111111111111111111111111";
const BASE = "2222222222222222222222222222222222222222";

const commits: GitCommitNode[] = [
  {
    hash: TIP,
    parentHashes: [BASE],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000100,
    message: "On main",
    refs: [
      { hash: TIP, name: "main", type: "head" },
      { hash: TIP, name: "feature", type: "head" },
      { hash: TIP, name: "held", type: "head" }
    ]
  },
  {
    hash: BASE,
    parentHashes: [],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "Base",
    refs: [{ hash: BASE, name: "origin/topic", type: "remote" }]
  }
];

const WORDS = {
  checkoutInNewWorktree: "Checkout in New Worktree…",
  checkoutInNewWorktreeHead: "This branch is checked out here already.",
  checkoutInNewWorktreeElsewhere: "This branch is checked out in another worktree:",
  createWorktreeFromCommit: "Create Worktree from This Commit…"
};

/** The side views' state as the host sends it: the side views' other words
 *  as stand-ins. */
function sideViewState(worktreesShown: boolean) {
  return {
    command: "sideViewState",
    repo: "/repo",
    filterSeq: 0,
    branches: null,
    remotes: null,
    stashes: null,
    worktrees: null,
    worktreesShown,
    cmv: {},
    strings: new Proxy(WORDS, {
      get: (words, key: string) => (key in words ? words[key as keyof typeof words] : `<${key}>`)
    })
  };
}

const chip = (kind: "head" | "remote", name: string) => {
  const elem = document.querySelector<HTMLElement>(
    `#commitTable .gitRef.${kind}[data-name="${name}"]`
  );
  expect(elem, name).not.toBeNull();
  return elem!;
};

/** Every entry of the menu raised on `elem`, dividers as "". */
function entriesOn(elem: HTMLElement): string[] {
  rightClick(elem);
  const entries = contextMenuEntries();
  hideMenu();
  return entries;
}

/** The open menu's item labelled `label`. */
const item = (label: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("#contextMenu .contextMenuItem")).find(
    (li) => (li.textContent ?? "").trim() === label
  );

/** `list` with `added` after `after`. */
const withAfter = (list: string[], after: string, added: string) => {
  const at = list.indexOf(after);
  expect(at, after).toBeGreaterThanOrEqual(0);
  return [...list.slice(0, at + 1), added, ...list.slice(at + 1)];
};

describe("the graph's worktree items in the desktop entry", () => {
  let mock: ReturnType<typeof createVscodeMock>;
  /** The graph's own menus, before the side views' state brought the words. */
  const own: Record<string, string[]> = {};
  const posted = () => mock.sentMessages.map((m) => m as unknown as Record<string, unknown>);

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(makeViewState());
    document.documentElement.dataset.gingPage = "graph";
    await startDesktop();
    receive({ command: "loadRemotes", remotes: ["origin"], pushDefault: null });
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
      head: TIP,
      moreCommitsAvailable: false,
      hard: true
    });
    own.feature = entriesOn(chip("head", "feature"));
    own.main = entriesOn(chip("head", "main"));
    own.remote = entriesOn(chip("remote", "origin/topic"));
    own.commit = entriesOn(graphRow(BASE));
  });

  beforeEach(() => {
    hideMenu();
    hear(sideViewState(true));
    mock.clearMessages();
  });

  it("are not there before the side views' state brings their words", () => {
    for (const menu of Object.values(own)) {
      expect(menu).not.toContain(WORDS.checkoutInNewWorktree);
      expect(menu).not.toContain(WORDS.createWorktreeFromCommit);
    }
    expect(own.feature[0]).toBe("Checkout Branch");
    expect(own.commit).toContain("Create Branch…");
  });

  it("put Checkout in New Worktree… beside a branch's checkout, adding a worktree on it as the Branches view does", () => {
    expect(entriesOn(chip("head", "feature"))).toEqual(
      withAfter(own.feature, "Checkout Branch", WORDS.checkoutInNewWorktree)
    );
    rightClick(chip("head", "feature"));
    expect(item(WORDS.checkoutInNewWorktree)!.getAttribute("aria-disabled")).toBeNull();
    clickElem(item(WORDS.checkoutInNewWorktree)!);

    // The Branches view's request, to the host: never the graph's own.
    expect(posted()).toEqual([{ command: "sideViewAddWorktree", branch: "feature" }]);
  });

  it("name a remote branch by its canonical ref", () => {
    expect(entriesOn(chip("remote", "origin/topic"))).toEqual(
      withAfter(own.remote, "Checkout Branch…", WORDS.checkoutInNewWorktree)
    );
    rightClick(chip("remote", "origin/topic"));
    clickElem(item(WORDS.checkoutInNewWorktree)!);

    expect(posted()).toEqual([{ command: "sideViewAddWorktree", branch: "remotes/origin/topic" }]);
  });

  it("grey Checkout in New Worktree… out on HEAD and on a branch another worktree has, saying why", () => {
    // HEAD has no checkout: the item leads.
    expect(entriesOn(chip("head", "main"))).toEqual([WORDS.checkoutInNewWorktree, ...own.main]);
    rightClick(chip("head", "main"));
    expect(item(WORDS.checkoutInNewWorktree)!.getAttribute("aria-disabled")).toBe("true");
    expect(item(WORDS.checkoutInNewWorktree)!.title).toBe(WORDS.checkoutInNewWorktreeHead);
    clickElem(item(WORDS.checkoutInNewWorktree)!);
    hideMenu();

    rightClick(chip("head", "held"));
    expect(item(WORDS.checkoutInNewWorktree)!.getAttribute("aria-disabled")).toBe("true");
    expect(item(WORDS.checkoutInNewWorktree)!.title).toBe(
      WORDS.checkoutInNewWorktreeElsewhere + "\n/wt/held"
    );
    clickElem(item(WORDS.checkoutInNewWorktree)!);

    expect(posted()).toEqual([]);
  });

  it("put the worktree from a commit beside Create Branch…, naming the commit by its full hash", () => {
    expect(entriesOn(graphRow(BASE))).toEqual(
      withAfter(own.commit, "Create Branch…", WORDS.createWorktreeFromCommit)
    );
    rightClick(graphRow(BASE));
    clickElem(item(WORDS.createWorktreeFromCommit)!);

    expect(posted()).toEqual([{ command: "sideViewAddWorktreeAtCommit", commit: BASE }]);
  });

  it("put Checkout in New Worktree… in a standalone worktree Tab too, adding as the Branches view does (ruling 592-1)", () => {
    hear(sideViewState(false));
    expect(entriesOn(chip("head", "feature"))).toEqual(
      withAfter(own.feature, "Checkout Branch", WORDS.checkoutInNewWorktree)
    );
    expect(entriesOn(chip("remote", "origin/topic"))).toEqual(
      withAfter(own.remote, "Checkout Branch…", WORDS.checkoutInNewWorktree)
    );
    rightClick(chip("head", "feature"));
    clickElem(item(WORDS.checkoutInNewWorktree)!);

    expect(posted()).toEqual([{ command: "sideViewAddWorktree", branch: "feature" }]);
  });

  it("leave the worktree from a commit out of a standalone worktree Tab (#516)", () => {
    hear(sideViewState(false));
    expect(entriesOn(graphRow(BASE))).toEqual(own.commit);
  });
});
