import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitCommitNode, RebaseChildren } from "@ging/shared/backend/types";

import {
  clickId,
  clickItem,
  compareRows,
  createVscodeMock,
  DEFAULT_REPO,
  englishStrings,
  graphRow,
  makeViewState,
  openDetailsOn,
  receive,
  rightClick,
  setupHtml
} from "./setup";

// 「一併搬動子分支」 on the rebase dialogs (#194, #706): the dialog asks the
// backend which 子分支 the rebase has (#701), offers to carry them along, and
// sends the rebaseWithChildren action (#705) for the ones still ticked. What
// this suite pins above all is that the dialog nobody touched still sends the
// message it always sent (ADR-0023), and that the printed command and the
// action are one reading (ADR-0022).

const L = englishStrings();
const E = "…"; // the rendered form of the ELLIPSIS entity
const REBASE_ON = L.rebaseOnCommit + E;
const rebaseSelection = (n: number) => L.rebaseSelectionHere.replace("{0}", String(n)) + E;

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

// In graph order (newest first):
//   topic (HEAD): base ← keep ← w1 ← w2
//   twin / twin2: base ← x1 ← x2, two branches on the one tip
//   main:         base ← target
//   stray:        stray0 ← stray, hanging off a commit outside the loaded window
// The 子分支 themselves are the backend's answer, below: the webview never
// needs their commits (ADR-0038).
const commits: GitCommitNode[] = [
  node("stray", ["stray0"], "past the loaded window", [
    { hash: "stray", name: "stray", type: "head" }
  ]),
  node("stray0", ["ancient"], "on the window's edge"),
  node("x2", ["x1"], "twin two", [
    { hash: "x2", name: "twin", type: "head" },
    { hash: "x2", name: "twin2", type: "head" }
  ]),
  node("x1", ["base"], "twin one"),
  node("w2", ["w1"], "wanted 2", [{ hash: "w2", name: "topic", type: "head" }]),
  node("w1", ["keep"], "wanted 1"),
  node("keep", ["base"], "keep"),
  node("target", ["base"], "target", [{ hash: "target", name: "main", type: "head" }]),
  node("base", ["init"], "base"),
  node("init", [], "init")
];

/** child-a grows from w1 with two commits, child-b is nested on child-a,
 *  stranded points at a commit of the range, and one of each skip reason. */
const ANSWER: RebaseChildren = {
  supported: true,
  children: [
    { name: "child-a", tip: "ca2", forkPoint: "w1", ownCommits: 2, parent: null },
    { name: "child-b", tip: "cb1", forkPoint: "w1", ownCommits: 1, parent: "child-a" },
    { name: "stranded", tip: "keep", forkPoint: "keep", ownCommits: 0, parent: null }
  ],
  skipped: [
    { name: "elsewhere", tip: "e1", reason: "checkedOutElsewhere" },
    { name: "flattened", tip: "f1", reason: "squashedMergeSide" },
    { name: "merged", tip: "m1", reason: "containsMerge" }
  ]
};
const NONE: RebaseChildren = { supported: true, children: [], skipped: [] };

/** The `git rebase <target>` dialog's own message, field for field. */
const REBASE_ON_TARGET = { command: "rebaseOn", repo: DEFAULT_REPO, obj: "target" };

function moveBox() {
  return document.querySelector<HTMLInputElement>("#dialog #rebaseChildrenMove");
}

function tick(box: HTMLInputElement | null, checked: boolean) {
  expect(box).not.toBeNull();
  box!.checked = checked;
  box!.dispatchEvent(new Event("change"));
}

function childBox(name: string) {
  return document.querySelector<HTMLInputElement>(
    `#dialog .rebaseChildRow input[data-name="${name}"]`
  );
}

/** The child-branch rows, top first. */
function childRows() {
  return Array.from(document.querySelectorAll<HTMLElement>("#dialog .rebaseChildRow"));
}

function rowName(row: HTMLElement) {
  return row.querySelector("label span")!.textContent;
}

/** The main command line the dialog prints. */
function printedCommand() {
  return document.querySelector("#dialog .commandPreview:not(.rebaseUpdateRef)")!.textContent;
}

/** The `update-ref` lines printed under it. */
function printedUpdateRefs() {
  return Array.from(document.querySelectorAll("#dialog .rebaseUpdateRef")).map(
    (line) => line.textContent
  );
}

describe("「一併搬動子分支」 on the rebase dialogs", () => {
  let mock: ReturnType<typeof createVscodeMock>;

  /** The rebaseChildren queries sent since the last clear. */
  function childQueries() {
    return mock.sentMessages.filter((m) => m.command === "rebaseChildren");
  }

  /** Answer the latest query as the backend would. */
  function answer(result: RebaseChildren | null) {
    const query = childQueries().at(-1);
    expect(query, "the dialog asked for its 子分支").toBeDefined();
    receive({
      command: "rebaseChildren",
      upstream: query!.upstream,
      tip: query!.tip,
      token: query!.token,
      result
    });
  }

  /** Open `git rebase target` on the current branch and answer its query. */
  function openRebaseOn(result: RebaseChildren | null) {
    openDetailsOn("base"); // no comparison: the plain rebase is on offer
    rightClick(graphRow("target"));
    clickItem(REBASE_ON);
    answer(result);
  }

  function sentRebases() {
    return mock.sentMessages.filter(
      (m) => m.command.startsWith("rebase") && m.command !== "rebaseChildren"
    );
  }

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(makeViewState());
    await import("@ging/webview/main");
    receive({
      command: "loadBranches",
      token: 0,
      branches: ["main", "topic", "twin", "twin2", "stray"],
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
  });

  beforeEach(() => {
    mock.clearMessages();
  });

  it("asks for the 子分支 of the range it lists, for the branch git moves", () => {
    openDetailsOn("base");
    rightClick(graphRow("target"));
    clickItem(REBASE_ON);

    expect(childQueries()).toEqual([
      {
        command: "rebaseChildren",
        repo: DEFAULT_REPO,
        upstream: "target",
        tip: "topic",
        token: expect.any(Number)
      }
    ]);
  });

  it("offers nothing when the rebase has no 子分支", () => {
    openRebaseOn(NONE);

    expect(moveBox()).toBeNull();
    expect(document.querySelector("#dialog #rebaseChildren")!.innerHTML).toBe("");

    clickId("dialogAction");
    expect(sentRebases()).toEqual([REBASE_ON_TARGET]);
  });

  it("offers nothing when git could not say", () => {
    openRebaseOn(null);

    expect(moveBox()).toBeNull();
    clickId("dialogAction");
    expect(sentRebases()).toEqual([REBASE_ON_TARGET]);
  });

  it("offers the option unticked, listing no branch until it is ticked", () => {
    openRebaseOn(ANSWER);

    expect(moveBox()).not.toBeNull();
    expect(moveBox()!.checked).toBe(false);
    expect(childRows()).toEqual([]);
    expect(printedCommand()).toBe("git rebase target");
    expect(printedUpdateRefs()).toEqual([]);
  });

  it("sends the message it always sent while the option is unticked", () => {
    openRebaseOn(ANSWER);
    clickId("dialogAction");

    // Field for field the message `git rebase <obj>` always sent: 子分支 the
    // user did not ask to move change nothing (ADR-0023).
    expect(sentRebases()).toEqual([REBASE_ON_TARGET]);
  });

  it("lists every child branch once ticked, nested ones indented, with their own commits", () => {
    openRebaseOn(ANSWER);
    tick(moveBox(), true);

    expect(childRows().map(rowName)).toEqual([
      "child-a",
      "child-b",
      "stranded",
      "elsewhere",
      "flattened",
      "merged"
    ]);
    // Every movable one starts ticked: ticking the option is choosing them.
    expect(["child-a", "child-b", "stranded"].map((name) => childBox(name)!.checked)).toEqual([
      true,
      true,
      true
    ]);
    const indent = (name: string) =>
      parseFloat(childBox(name)!.closest("label")!.style.paddingLeft || "0");
    expect(indent("child-a")).toBe(0);
    expect(indent("child-b")).toBeGreaterThan(0);
    expect(indent("stranded")).toBe(0);
    const counts = childRows()
      .slice(0, 3)
      .map((row) => row.querySelector(".rebaseChildCommits")!.textContent);
    expect(counts).toEqual(["2 own commit(s)", "1 own commit(s)", "0 own commit(s)"]);
  });

  it("lists the skipped ones with why, and none of them can be ticked", () => {
    openRebaseOn(ANSWER);
    tick(moveBox(), true);

    const skipped = childRows().filter((row) => row.classList.contains("rebaseChildSkipped"));
    expect(skipped.map(rowName)).toEqual(["elsewhere", "flattened", "merged"]);
    expect(skipped.map((row) => row.querySelector(".rebaseChildSkipReason")!.textContent)).toEqual([
      L.dialogRebaseChildrenSkippedCheckedOutElsewhere,
      L.dialogRebaseChildrenSkippedSquashedMergeSide,
      L.dialogRebaseChildrenSkippedContainsMerge
    ]);
    for (const row of skipped) {
      const box = row.querySelector<HTMLInputElement>("input")!;
      expect(box.disabled, rowName(row)!).toBe(true);
      expect(box.checked, rowName(row)!).toBe(false);
    }
  });

  it("moves the ticked children in one interactive rebase, and prints that", () => {
    openRebaseOn(ANSWER);
    tick(moveBox(), true);

    expect(printedCommand()).toBe("git rebase --interactive --onto target target topic");
    expect(printedUpdateRefs()).toEqual([
      "update-ref refs/heads/child-a",
      "update-ref refs/heads/child-b",
      "update-ref refs/heads/stranded"
    ]);

    clickId("dialogAction");
    expect(sentRebases()).toEqual([
      {
        command: "rebaseWithChildren",
        repo: DEFAULT_REPO,
        newBase: "target",
        upstream: "target",
        tip: "topic",
        picks: [
          { hash: "keep", message: "keep", keep: true },
          { hash: "w1", message: "wanted 1", keep: true },
          { hash: "w2", message: "wanted 2", keep: true }
        ],
        // Each at the tip the dialog was opened on, for the backend to hold
        // the move to (ADR-0019, ADR-0038).
        children: [
          { name: "child-a", expectedTip: "ca2" },
          { name: "child-b", expectedTip: "cb1" },
          { name: "stranded", expectedTip: "keep" }
        ]
      }
    ]);
  });

  it("leaves an unticked child out of both the printed todo and the action", () => {
    openRebaseOn(ANSWER);
    tick(moveBox(), true);
    tick(childBox("child-b"), false);

    const printed = printedUpdateRefs();
    expect(printed).toEqual(["update-ref refs/heads/child-a", "update-ref refs/heads/stranded"]);

    clickId("dialogAction");
    const sent = sentRebases();
    expect(sent).toHaveLength(1);
    const action = sent[0] as Extract<(typeof sent)[0], { command: "rebaseWithChildren" }>;
    expect(action.command).toBe("rebaseWithChildren");
    expect(action.children.map((child) => child.name)).not.toContain("child-b");
    // One reading: the branches printed are exactly the branches sent.
    expect(action.children.map((child) => "update-ref refs/heads/" + child.name)).toEqual(printed);
  });

  it("carries the replay list's ticks into the action", () => {
    openRebaseOn(ANSWER);
    tick(moveBox(), true);
    tick(
      document.querySelector<HTMLInputElement>('#dialog .rebasePickRow input[data-hash="w1"]'),
      false
    );
    clickId("dialogAction");

    expect(sentRebases()).toMatchObject([
      {
        command: "rebaseWithChildren",
        picks: [
          { hash: "keep", message: "keep", keep: true },
          { hash: "w1", message: "wanted 1", keep: false },
          { hash: "w2", message: "wanted 2", keep: true }
        ]
      }
    ]);
  });

  it("sends the message it always sent when every child is unticked", () => {
    openRebaseOn(ANSWER);
    tick(moveBox(), true);
    for (const name of ["child-a", "child-b", "stranded"]) tick(childBox(name), false);

    expect(printedCommand()).toBe("git rebase target");
    expect(printedUpdateRefs()).toEqual([]);
    clickId("dialogAction");
    expect(sentRebases()).toEqual([REBASE_ON_TARGET]);
  });

  it("says git 2.38+ is needed, and offers nothing to tick, when this git cannot move them", () => {
    openRebaseOn({ ...ANSWER, supported: false });

    expect(document.querySelector("#dialog .rebaseChildrenUnsupported")!.textContent).toBe(
      L.dialogRebaseChildrenUnsupported
    );
    expect(L.dialogRebaseChildrenUnsupported).toContain("2.38");
    expect(moveBox()).toBeNull();
    expect(document.querySelectorAll("#dialog #rebaseChildren input")).toHaveLength(0);

    clickId("dialogAction");
    expect(sentRebases()).toEqual([REBASE_ON_TARGET]);
  });

  it("ignores an answer meant for a dialog since reopened", () => {
    openDetailsOn("base");
    rightClick(graphRow("target"));
    clickItem(REBASE_ON);
    const stale = childQueries().at(-1)!;
    rightClick(graphRow("target"));
    clickItem(REBASE_ON);

    receive({
      command: "rebaseChildren",
      upstream: stale.upstream,
      tip: stale.tip,
      token: stale.token,
      result: ANSWER
    });
    expect(moveBox()).toBeNull();

    answer(ANSWER);
    expect(moveBox()).not.toBeNull();
  });

  it("offers the option over skipped 子分支 alone, listing each with why and untickable", () => {
    openRebaseOn({ supported: true, children: [], skipped: ANSWER.skipped });

    expect(moveBox()).not.toBeNull();
    expect(moveBox()!.checked).toBe(false);
    tick(moveBox(), true);

    const rows = childRows();
    expect(rows.map(rowName)).toEqual(["elsewhere", "flattened", "merged"]);
    expect(rows.every((row) => row.classList.contains("rebaseChildSkipped"))).toBe(true);
    expect(rows.map((row) => row.querySelector(".rebaseChildSkipReason")!.textContent)).toEqual([
      L.dialogRebaseChildrenSkippedCheckedOutElsewhere,
      L.dialogRebaseChildrenSkippedSquashedMergeSide,
      L.dialogRebaseChildrenSkippedContainsMerge
    ]);
    for (const row of rows) {
      const box = row.querySelector<HTMLInputElement>("input")!;
      expect(box.disabled, rowName(row)!).toBe(true);
      expect(box.checked, rowName(row)!).toBe(false);
    }

    // Nothing can be moved, so nothing changes what runs.
    expect(printedCommand()).toBe("git rebase target");
    clickId("dialogAction");
    expect(sentRebases()).toEqual([REBASE_ON_TARGET]);
  });

  describe("on the range dialog", () => {
    it("neither asks nor offers over a list that may be short", () => {
      // `stray0`'s parent was never loaded, so how far the range runs is
      // unknown. The move writes the parent's picks into one todo with the
      // children, and a short list there would drop commits nobody was shown
      // (ADR-0023), so the option is not offered at all.
      compareRows("base", "stray");
      rightClick(graphRow("target"));
      clickItem(rebaseSelection(2));

      expect(document.querySelectorAll("#dialog .rebasePickRow").length).toBeGreaterThan(0);
      expect(childQueries()).toEqual([]);
      expect(document.querySelector("#dialog #rebaseChildren")).toBeNull();
      expect(moveBox()).toBeNull();

      clickId("dialogAction");
      expect(sentRebases()).toEqual([
        {
          command: "rebaseOnto",
          repo: DEFAULT_REPO,
          newBase: "target",
          upstream: "init",
          tip: "stray"
        }
      ]);
    });

    it("asks for the range it moves, and sends its children along", () => {
      // `keep` and `w2` selected, `w1` not: the list opens with a hole, so
      // the command is already interactive.
      compareRows("keep", "w2");
      rightClick(graphRow("target"));
      clickItem(rebaseSelection(2));

      expect(childQueries()).toEqual([
        {
          command: "rebaseChildren",
          repo: DEFAULT_REPO,
          upstream: "base",
          tip: "topic",
          token: expect.any(Number)
        }
      ]);
      answer(ANSWER);
      tick(moveBox(), true);
      tick(childBox("stranded"), false);

      expect(printedCommand()).toBe("git rebase --interactive --onto target base topic");
      expect(printedUpdateRefs()).toEqual([
        "update-ref refs/heads/child-a",
        "update-ref refs/heads/child-b"
      ]);
      clickId("dialogAction");
      expect(sentRebases()).toEqual([
        {
          command: "rebaseWithChildren",
          repo: DEFAULT_REPO,
          newBase: "target",
          upstream: "base",
          tip: "topic",
          picks: [
            { hash: "keep", message: "keep", keep: true },
            { hash: "w1", message: "wanted 1", keep: false },
            { hash: "w2", message: "wanted 2", keep: true }
          ],
          children: [
            { name: "child-a", expectedTip: "ca2" },
            { name: "child-b", expectedTip: "cb1" }
          ]
        }
      ]);
    });

    it("asks again when another branch is picked to move", () => {
      // Two branches on the tip: the select picks the one git moves, and the
      // 子分支 are the branches other than that one.
      compareRows("x1", "x2");
      rightClick(graphRow("target"));
      clickItem(rebaseSelection(2));
      expect(childQueries().map((query) => query.tip)).toEqual(["twin"]);
      const first = childQueries()[0];

      const select = document.getElementById("dialogInput0") as HTMLSelectElement;
      select.value = "twin2";
      select.dispatchEvent(new Event("change"));
      expect(childQueries().map((query) => query.tip)).toEqual(["twin", "twin2"]);

      // The answer about `twin` no longer holds, and is not drawn.
      receive({
        command: "rebaseChildren",
        upstream: first.upstream,
        tip: first.tip,
        token: first.token,
        result: ANSWER
      });
      expect(moveBox()).toBeNull();

      answer({
        supported: true,
        children: [{ name: "twin", tip: "x2", forkPoint: "x2", ownCommits: 0, parent: null }],
        skipped: []
      });
      tick(moveBox(), true);
      clickId("dialogAction");
      expect(sentRebases()).toMatchObject([
        {
          command: "rebaseWithChildren",
          upstream: "base",
          tip: "twin2",
          children: [{ name: "twin", expectedTip: "x2" }]
        }
      ]);
    });
  });

  // Last, since it leaves a choice remembered for any dialog after it.
  it("remembers the last choice when asked to, as the merge dialog does", () => {
    openRebaseOn(ANSWER);
    tick(moveBox(), true);
    tick(document.querySelector<HTMLInputElement>("#dialog #rebaseChildrenRemember"), true);
    clickId("dialogAction");

    expect(mock.sentMessages).toContainEqual({
      command: "saveDialogMemory",
      dialogKey: "rebaseChildren",
      values: { moveChildren: "checked" }
    });

    // The next rebase opens with the option ticked and its branches listed.
    openRebaseOn(ANSWER);
    expect(moveBox()!.checked).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>("#dialog #rebaseChildrenRemember")!.checked
    ).toBe(true);
    expect(childRows().map(rowName)).toContain("child-a");

    // Unticking "Remember my choice" forgets it again.
    tick(document.querySelector<HTMLInputElement>("#dialog #rebaseChildrenRemember"), false);
    mock.clearMessages();
    clickId("dialogAction");
    expect(mock.sentMessages).toContainEqual({
      command: "saveDialogMemory",
      dialogKey: "rebaseChildren",
      values: null
    });
    openRebaseOn(ANSWER);
    expect(moveBox()!.checked).toBe(false);
  });
});
