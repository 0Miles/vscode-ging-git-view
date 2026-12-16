import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";

import {
  clickId,
  clickItem,
  compareRows,
  createVscodeMock,
  DEFAULT_REPO,
  englishStrings,
  graphRow,
  makeViewState,
  menuItemLabels,
  openDetailsOn,
  receive,
  setupHtml
} from "./setup";

/** A message that runs a rebase. The dialogs also send the read-only
 *  `rebaseChildren` query as they open (#706); asking is not running. */
const isRebaseRun = (m: { command: string }) =>
  m.command.startsWith("rebase") && m.command !== "rebaseChildren";

// `rebase --onto` from the graph, end to end. There is no separate menu entry
// for it (#173): while the commit selection bounds a range, the rebase entry
// the commit and ref menus already carry changes label and moves the selection
// instead of the current branch (#554). The range it sends is resolved from
// ancestry rather than from the order the commits were clicked.

const L = englishStrings();
const E = "…"; // the rendered form of the ELLIPSIS entity
const REBASE_ON = L.rebaseOnCommit + E;
const REBASE_ON_BRANCH = L.rebaseOnBranch + E;
/** The one label the commit and ref menus' rebase entry wears while the
 *  selection's `n` commits are what it moves. */
const rebaseSelection = (n: number) => L.rebaseSelectionHere.replace("{0}", String(n)) + E;
const REBASE_ONTO = rebaseSelection(2);
const OTHER_REPO = "/workspace/other";

function node(
  hash: string,
  parentHashes: string[],
  message: string,
  refs: GitCommitNode["refs"] = []
): GitCommitNode {
  return {
    hash,
    parentHashes,
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message,
    refs
  };
}

// topic: base ← keep ← w1 ← w2, main: base ← target, and `dup` hanging off keep
// with two branches on it. Graph order is newest first — the array order below.
// `fix&bug` shares `target` with `main`: a legal branch name whose HTML and raw
// spellings differ, which is what tells single escaping from double.
const commits: GitCommitNode[] = [
  node("w2", ["w1"], "wanted 2", [{ hash: "w2", name: "topic", type: "head" }]),
  node("w1", ["keep"], "wanted 1"),
  node("dup", ["keep"], "two branches here", [
    { hash: "dup", name: "dup-a", type: "head" },
    { hash: "dup", name: "dup-b", type: "head" }
  ]),
  node("target", ["base"], "target", [
    { hash: "target", name: "main", type: "head" },
    { hash: "target", name: "fix&bug", type: "head" }
  ]),
  node("keep", ["base"], "keep"),
  node("base", [], "base")
];

function menuEntries(hash: string) {
  graphRow(hash).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  return menuItemLabels();
}

/** The same, for the ref chip carrying `name`. The chip writes the name
 *  HTML-escaped and the parser decodes it straight back, so `data-name` holds
 *  the branch's own spelling — matched by reading the property rather than
 *  through an attribute selector, which cannot carry every legal branch name. */
function refMenuEntries(name: string) {
  const chip = Array.from(document.querySelectorAll<HTMLElement>(".gitRef")).find(
    (elem) => elem.dataset.name === name
  );
  expect(chip, name).toBeDefined();
  chip!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  return menuItemLabels();
}

/** How many of the open menu's entries are a rebase — one, always: the range
 *  rebase replaces the plain one rather than joining it (#173). */
function rebaseEntryCount(entries: string[]) {
  const labels = new Set([REBASE_ON, REBASE_ON_BRANCH, ...[2, 3, 4, 5, 6].map(rebaseSelection)]);
  return entries.filter((title) => labels.has(title)).length;
}

/** Select exactly `hashes`: a click on the first, CTRL + click on the rest. */
function selectRows(first: string, ...rest: string[]) {
  openDetailsOn(first);
  for (const hash of rest) {
    graphRow(hash).dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
  }
}

/** Shift + click: the selection becomes every row from the anchor to `hash`. */
function shiftClick(hash: string) {
  graphRow(hash).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
}

/** Tick a row of the open dialog's replay list the way a click on it would. */
function tick(hash: string) {
  const box = document.querySelector<HTMLInputElement>(
    `#dialog .rebasePickRow input[data-hash="${hash}"]`
  );
  expect(box, hash).not.toBeNull();
  box!.checked = true;
  box!.dispatchEvent(new Event("change"));
}

/** The question the range dialog asks, naming where the range starts (`from`),
 *  its tip and the new base. */
function rangeQuestion(from: string, tip: string, newBase: string) {
  return L.dialogRebaseOntoConfirm.replace("{0}", from).replace("{1}", tip).replace("{2}", newBase);
}

describe("rebase --onto from the commit context menu", () => {
  let mock: ReturnType<typeof createVscodeMock>;

  function loadView() {
    receive({
      command: "loadBranches",
      token: 0,
      branches: ["main", "topic", "dup-a", "dup-b", "fix&bug"],
      head: "topic",
      hard: true,
      isRepo: true,
      filter: []
    });
    receive({
      command: "loadCommits",
      token: 0,
      commits,
      head: "w2",
      moreCommitsAvailable: false,
      hard: true
    });
  }

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    // A second repo, so the host can move the view under an open dialog.
    setupHtml(
      makeViewState({
        repos: { [DEFAULT_REPO]: { columnWidths: null }, [OTHER_REPO]: { columnWidths: null } }
      })
    );
    await import("@ging/webview/main");
    loadView();
  });

  beforeEach(() => {
    mock.clearMessages();
  });

  it("leaves both menus reading as the plain rebase while a single commit is expanded", () => {
    graphRow("keep").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const commitMenu = menuEntries("target");
    expect(commitMenu).toContain(REBASE_ON);
    expect(commitMenu).not.toContain(REBASE_ONTO);
    expect(rebaseEntryCount(commitMenu)).toBe(1);

    const refMenu = refMenuEntries("main");
    expect(refMenu).toContain(REBASE_ON_BRANCH);
    expect(refMenu).not.toContain(REBASE_ONTO);
    expect(rebaseEntryCount(refMenu)).toBe(1);
  });

  it("runs the plain rebase from a menu that reads as the plain rebase", () => {
    graphRow("keep").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    menuEntries("target");
    clickItem(REBASE_ON);
    clickId("dialogAction");

    expect(mock.sentMessages).toContainEqual({
      command: "rebaseOn",
      repo: DEFAULT_REPO,
      obj: "target"
    });
  });

  it("replaces the plain entry rather than adding a second one, counting the selection", () => {
    // One label on both menus — "here" is a commit and a branch alike — and
    // the count is how many commits are selected (#554).
    for (const [select, n] of [
      [() => compareRows("keep", "w2"), 2],
      [() => selectRows("keep", "w1", "w2"), 3]
    ] as const) {
      select();
      const commitMenu = menuEntries("target");
      expect(commitMenu).toContain(rebaseSelection(n));
      expect(commitMenu).not.toContain(REBASE_ON);
      expect(rebaseEntryCount(commitMenu)).toBe(1);

      const refMenu = refMenuEntries("main");
      expect(refMenu).toContain(rebaseSelection(n));
      expect(refMenu).not.toContain(REBASE_ON_BRANCH);
      expect(rebaseEntryCount(refMenu)).toBe(1);
    }
  });

  it("stays the plain rebase on the two commits that form the range", () => {
    // `--onto` aimed at an end of its own range is a no-op or a self-copy
    // (ADR-0022), so these two keep the entry they always had rather than
    // losing it.
    compareRows("keep", "w2");
    expect(menuEntries("keep")).toContain(REBASE_ON);
    compareRows("keep", "w2");
    expect(menuEntries("w2")).toContain(REBASE_ON);
    // Same rule read off a branch: `dup-a` sits on an end of the range.
    compareRows("keep", "dup");
    expect(refMenuEntries("dup-a")).toContain(REBASE_ON_BRANCH);
  });

  // The printed command is the whole of what is agreed to (ADR-0022), so it has
  // to be the string git will actually receive. A branch name is raw text all
  // the way to `rebasePickCommandHtml`, which escapes the line it built once;
  // handing that line a name already escaped for HTML printed `fix&amp;bug` for
  // a branch called `fix&bug` — a command that would not run.
  it("prints a branch name that needs escaping exactly once, plain rebase", () => {
    graphRow("keep").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    refMenuEntries("fix&bug");
    clickItem(REBASE_ON_BRANCH);

    expect(document.querySelector("#dialog .commandPreview")!.textContent).toBe(
      "git rebase fix&bug"
    );
    // The confirmation names it once too, and as text rather than as markup.
    expect(document.getElementById("dialog")!.textContent).toContain("fix&bug");
    expect(document.getElementById("dialog")!.innerHTML).not.toContain("&amp;amp;");
  });

  it("prints a branch name that needs escaping exactly once, range rebase", () => {
    selectRows("keep", "w1", "w2");
    refMenuEntries("fix&bug");
    clickItem(rebaseSelection(3));

    expect(document.querySelector("#dialog .commandPreview")!.textContent).toBe(
      "git rebase --onto fix&bug base topic"
    );
    expect(document.getElementById("dialog")!.innerHTML).not.toContain("&amp;amp;");
  });

  it("replays the range onto a branch, naming the branch in both command and message", () => {
    selectRows("keep", "w1", "w2");
    refMenuEntries("main");
    clickItem(rebaseSelection(3));

    // The new base is the branch the user clicked, not the hash under it: git
    // resolves the name, and the printed line is what will run (ADR-0022).
    expect(document.querySelector("#dialog .commandPreview")!.textContent).toBe(
      "git rebase --onto main base topic"
    );

    clickId("dialogAction");
    expect(mock.sentMessages).toContainEqual({
      command: "rebaseOnto",
      repo: DEFAULT_REPO,
      newBase: "main",
      upstream: "base",
      tip: "topic"
    });
  });

  it("sends the ancestor as upstream regardless of which commit was clicked first", () => {
    // CTRL-clicked newest-first (the anchored row is the descendant), then
    // oldest-first: the two are handed to rebaseOntoRange as they are (#554).
    for (const [first, second] of [
      ["w2", "keep"],
      ["keep", "w2"]
    ]) {
      mock.clearMessages();
      compareRows(first, second);
      menuEntries("target");
      clickItem(REBASE_ONTO);
      expect(document.getElementById("dialog")!.textContent).toContain(
        rangeQuestion("keep", "topic", "target")
      );
      // `w1` lies between the two and was not selected, so it opens unticked;
      // ticked back, the range is whole and the command is the one it was.
      tick("w1");
      clickId("dialogAction");

      expect(mock.sentMessages).toContainEqual({
        command: "rebaseOnto",
        repo: DEFAULT_REPO,
        newBase: "target",
        upstream: "base",
        tip: "topic" // the local branch on the tip commit, so the branch moves
      });
    }
  });

  it("falls back to the graph's order for two selected commits on divergent branches", () => {
    // `w1` and `dup` both sit on `keep`, and neither reaches the other, so the
    // one further down the graph is the older — what a CTRL-compared pair has
    // always sent, and what rebaseOntoRange still answers for two (#554).
    compareRows("w1", "dup");
    const commitMenu = menuEntries("target");
    expect(commitMenu).toContain(REBASE_ONTO);
    expect(rebaseEntryCount(commitMenu)).toBe(1);
    clickItem(REBASE_ONTO);

    const dialog = document.getElementById("dialog")!;
    expect(dialog.querySelector(".commandPreview")!.textContent).toBe(
      "git rebase --onto target keep w1"
    );
    expect(dialog.textContent).toContain(rangeQuestion("dup", "w1", "target"));
    clickId("dialogAction");
    expect(mock.sentMessages).toContainEqual({
      command: "rebaseOnto",
      repo: DEFAULT_REPO,
      newBase: "target",
      upstream: "keep",
      tip: "w1"
    });
  });

  it("moves three selected commits on one line, bounded by the oldest and the newest", () => {
    // base ← keep ← w1 ← w2 (topic), all three selected and clicked in no
    // particular order: the range is keep^..w2 and the question starts at keep.
    selectRows("w1", "w2", "keep");
    const refMenu = refMenuEntries("main");
    expect(refMenu).toContain(rebaseSelection(3));
    expect(rebaseEntryCount(refMenu)).toBe(1);
    menuEntries("target");
    clickItem(rebaseSelection(3));

    expect(document.querySelector("#dialog .commandPreview")!.textContent).toBe(
      "git rebase --onto target base topic"
    );
    expect(document.getElementById("dialog")!.textContent).toContain(
      rangeQuestion("keep", "topic", "target")
    );
    clickId("dialogAction");
    expect(mock.sentMessages).toContainEqual({
      command: "rebaseOnto",
      repo: DEFAULT_REPO,
      newBase: "target",
      upstream: "base",
      tip: "topic"
    });
  });

  it("shows the exact command and falls back to the tip's hash when no branch is on it", () => {
    compareRows("keep", "w1"); // nothing points at w1
    menuEntries("target");
    clickItem(REBASE_ONTO);

    const dialog = document.getElementById("dialog")!;
    expect(dialog.querySelector(".commandPreview")!.textContent).toBe(
      "git rebase --onto target base w1"
    );
    // The detached-HEAD consequence is spelled out rather than left to be found.
    expect(dialog.querySelector(".dialogNote")!.textContent).toContain("detached");

    clickId("dialogAction");
    expect(mock.sentMessages).toContainEqual({
      command: "rebaseOnto",
      repo: DEFAULT_REPO,
      newBase: "target",
      upstream: "base",
      tip: "w1"
    });
  });

  it("shows the command while the branch is still being picked", () => {
    // Two local branches sit on the tip, so which one git moves is still open.
    compareRows("keep", "dup");
    menuEntries("target");
    clickItem(REBASE_ONTO);

    // git's own placeholder stands in for the branch the select below supplies.
    expect(document.querySelector("#dialog .commandPreview")!.textContent).toBe(
      "git rebase --onto target base <branch>"
    );
    const options = Array.from(
      document.querySelectorAll<HTMLOptionElement>("#dialog select option")
    ).map((o) => o.value);
    expect(options).toEqual(["dup-a", "dup-b", ""]); // "" = leave HEAD detached
  });

  // Last, because it moves a branch out from under the fixture the tests above
  // share.
  //
  // The dialog prints the literal `git rebase --onto …` it is about to run, and
  // the branch name in that line is a snapshot of the tip's refs taken when the
  // dialog opened. git resolves the name when the command runs, not when it was
  // printed, so a branch that moved while the user was reading would replay a
  // different range than the one they agreed to. ADR-0019: when the change is
  // deferred into a callback the guard is deferred with it and the reading is
  // re-taken there — and here the only honest answer is to refuse, since the
  // printed command is the whole of what was consented to.
  it("refuses when the branch it printed no longer points at the tip", () => {
    selectRows("keep", "w1", "w2"); // tip is w2, and `topic` is on it
    menuEntries("target");
    clickItem(rebaseSelection(3));
    expect(document.querySelector("#dialog .commandPreview")!.textContent).toBe(
      "git rebase --onto target base topic"
    );

    // `git reset --hard w1` on topic, reaching the webview through the file
    // watcher: the name in the printed command now covers one commit fewer.
    receive({
      command: "loadCommits",
      token: 0,
      commits: commits.map((c) =>
        c.hash === "w2"
          ? node("w2", ["w1"], "wanted 2")
          : c.hash === "w1"
            ? node("w1", ["keep"], "wanted 1", [{ hash: "w1", name: "topic", type: "head" }])
            : c
      ),
      head: "w1",
      moreCommitsAvailable: false,
      hard: true
    });
    expect(document.getElementById("dialogAction"), "the dialog was dismissed").not.toBeNull();

    mock.clearMessages();
    clickId("dialogAction");

    expect(mock.sentMessages.filter((m) => m.command === "rebaseOnto")).toEqual([]);
    expect(document.getElementById("dialog")!.textContent).toContain(
      L.dialogRebaseOntoTipMoved.replace("{0}", "topic")
    );
  });

  // The same premise when several branches share the tip and the select picks
  // one: the name the user picks goes into the command verbatim, and git
  // resolves it when the command runs. A pick read off the tip's refs when the
  // dialog opened is a snapshot like the printed one above.
  describe("when the branch is picked from several on the tip", () => {
    /** Two branches on `dup`, the tip of the compared range, with `dup-a` moved
     *  off it or left where it was. */
    function loadDup(dupAMoved: boolean) {
      receive({
        command: "loadCommits",
        token: 0,
        commits: commits.map((c) =>
          c.hash === "dup" && dupAMoved
            ? node("dup", ["keep"], "two branches here", [
                { hash: "dup", name: "dup-b", type: "head" }
              ])
            : c.hash === "keep" && dupAMoved
              ? node("keep", ["base"], "keep", [{ hash: "keep", name: "dup-a", type: "head" }])
              : c
        ),
        head: "w2",
        moreCommitsAvailable: false,
        hard: true
      });
    }

    function pick(branch: string) {
      const select = document.querySelector<HTMLSelectElement>("#dialog select");
      expect(select, "the branch select").not.toBeNull();
      select!.value = branch;
    }

    beforeEach(() => {
      loadDup(false);
      compareRows("keep", "dup");
      menuEntries("target");
      clickItem(REBASE_ONTO);
    });

    it("sends the branch picked when it still points at the tip", () => {
      pick("dup-b");
      mock.clearMessages();
      clickId("dialogAction");

      expect(mock.sentMessages.filter((m) => m.command === "rebaseOnto")).toEqual([
        {
          command: "rebaseOnto",
          repo: DEFAULT_REPO,
          newBase: "target",
          upstream: "base",
          tip: "dup-b"
        }
      ]);
    });

    it("refuses when the branch picked no longer points at the tip", () => {
      loadDup(true);
      expect(document.getElementById("dialogAction"), "the dialog was dismissed").not.toBeNull();

      pick("dup-a");
      mock.clearMessages();
      clickId("dialogAction");

      expect(mock.sentMessages.filter((m) => m.command === "rebaseOnto")).toEqual([]);
      expect(document.getElementById("dialog")!.textContent).toContain(
        L.dialogRebaseOntoTipMoved.replace("{0}", "dup-a")
      );
    });
  });

  // Last, because each scenario leaves the view on the other repo.
  //
  // `branchPointsAt` reads the loaded commits, and once the host has moved the
  // view those are another repository's. Here the other repo has the same
  // shape, so the branch "still" points at the tip — by coincidence, having
  // verified nothing about the repo the command would be sent to.
  describe("once the repo moved under the dialog", () => {
    let other = OTHER_REPO;

    /** The host moving the view to the other repo, whose branches and commits
     *  happen to match this one's. */
    function hostMovesToLookalikeRepo() {
      receive({ command: "setRepo", repo: other });
      other = other === OTHER_REPO ? DEFAULT_REPO : OTHER_REPO;
      loadView();
      expect(document.getElementById("dialogAction"), "the dialog was dismissed").not.toBeNull();
    }

    function submitAndExpectRefusal(branch: string) {
      mock.clearMessages();
      clickId("dialogAction");

      expect(mock.sentMessages.filter((m) => m.command === "rebaseOnto")).toEqual([]);
      expect(document.getElementById("dialog")!.textContent).toContain(
        L.dialogRebaseOntoTipMoved.replace("{0}", branch)
      );
    }

    it("refuses the branch the command printed", () => {
      selectRows("keep", "w1", "w2"); // tip is w2, and `topic` is on it
      menuEntries("target");
      clickItem(rebaseSelection(3));
      expect(document.querySelector("#dialog .commandPreview")!.textContent).toBe(
        "git rebase --onto target base topic"
      );

      hostMovesToLookalikeRepo();
      submitAndExpectRefusal("topic");
    });

    it("refuses the branch picked from several on the tip", () => {
      compareRows("keep", "dup");
      menuEntries("target");
      clickItem(REBASE_ONTO);
      expect(document.querySelector("#dialog select"), "the branch select").not.toBeNull();

      hostMovesToLookalikeRepo();
      document.querySelector<HTMLSelectElement>("#dialog select")!.value = "dup-a";
      submitAndExpectRefusal("dup-a");
    });
  });
});

// When the selection moves nothing (#554): the entry goes back to the plain
// rebase, label and message alike, whenever the selection bounds no range or
// the new base lies inside the one it bounds.
describe("the rebase entry falling back to the plain rebase", () => {
  let mock: ReturnType<typeof createVscodeMock>;

  // topic (HEAD): base ← a ← b (`mid`) ← c, side: base ← s, main: base ← m.
  // Graph order newest first, which puts `s` between `c` and `b` on screen.
  const lines: GitCommitNode[] = [
    node("c", ["b"], "c", [{ hash: "c", name: "topic", type: "head" }]),
    node("s", ["base"], "s", [{ hash: "s", name: "side", type: "head" }]),
    node("b", ["a"], "b", [{ hash: "b", name: "mid", type: "head" }]),
    node("m", ["base"], "m", [{ hash: "m", name: "main", type: "head" }]),
    node("a", ["base"], "a"),
    node("base", [], "base")
  ];

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(makeViewState());
    await import("@ging/webview/main");
    receive({
      command: "loadBranches",
      token: 0,
      branches: ["main", "topic", "side", "mid"],
      head: "topic",
      hard: true,
      isRepo: true,
      filter: []
    });
    receive({
      command: "loadCommits",
      token: 0,
      commits: lines,
      head: "c",
      moreCommitsAvailable: false,
      hard: true
    });
  });

  beforeEach(() => {
    mock.clearMessages();
  });

  /** The commit menu on `hash` reads as the plain rebase, and runs it. */
  function expectPlainCommitRebase(hash: string) {
    const entries = menuEntries(hash);
    expect(entries, hash).toContain(REBASE_ON);
    expect(rebaseEntryCount(entries), hash).toBe(1);
    clickItem(REBASE_ON);
    clickId("dialogAction");
    expect(mock.sentMessages.filter(isRebaseRun)).toEqual([
      { command: "rebaseOn", repo: DEFAULT_REPO, obj: hash }
    ]);
    mock.clearMessages();
  }

  /** The ref menu on branch `name` reads as the plain rebase, and runs it. */
  function expectPlainBranchRebase(name: string) {
    const entries = refMenuEntries(name);
    expect(entries, name).toContain(REBASE_ON_BRANCH);
    expect(rebaseEntryCount(entries), name).toBe(1);
    clickItem(REBASE_ON_BRANCH);
    clickId("dialogAction");
    expect(mock.sentMessages.filter(isRebaseRun)).toEqual([
      { command: "rebaseOn", repo: DEFAULT_REPO, obj: name }
    ]);
    mock.clearMessages();
  }

  describe("when no one oldest and newest bound the selection", () => {
    it("is the plain rebase for commits on sibling branches", () => {
      // `c` and `s` are on sibling branches: neither reaches the other, so no
      // selected commit is the newest.
      selectRows("a", "c", "s");
      expectPlainCommitRebase("m");
      selectRows("a", "c", "s");
      expectPlainBranchRebase("main");
    });

    it("is the plain rebase for a Shift range that takes in another branch's row", () => {
      // Shift counts screen rows, so `c` to `b` takes `s` along with them.
      openDetailsOn("c");
      shiftClick("b");
      expectPlainCommitRebase("m");
      openDetailsOn("c");
      shiftClick("b");
      expectPlainBranchRebase("main");
    });
  });

  describe("when the new base lies inside the range", () => {
    // {a, c}: the range is base..c, and `b` is inside it without being selected.
    it("is the plain rebase on an unselected commit inside the range", () => {
      selectRows("a", "c");
      expectPlainCommitRebase("b");
    });

    it("is the plain rebase on either end of the range, as it always was", () => {
      selectRows("a", "c");
      expectPlainCommitRebase("a");
      selectRows("a", "c");
      expectPlainCommitRebase("c");
    });

    it("is the plain rebase on a branch pointing inside the range", () => {
      selectRows("a", "c");
      expectPlainBranchRebase("mid");
    });

    it("still moves the selection onto a commit or branch outside it", () => {
      selectRows("a", "c");
      expect(menuEntries("m")).toContain(rebaseSelection(2));
      expect(refMenuEntries("main")).toContain(rebaseSelection(2));
    });
  });
});
