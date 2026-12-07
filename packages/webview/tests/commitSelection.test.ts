import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";

import {
  commitDetails,
  createVscodeMock,
  graphRow,
  makeViewState,
  receive,
  setupHtml
} from "./setup";

// The selection is a set of commit rows (#552, ADR-0037), and four mouse
// gestures change it: a click, CTRL/CMD + click, Shift + click and
// CTRL/CMD + Shift + click. Which rows are in it is read off the graph's
// `commitDetailsOpen` class: every selected row carries it and no other row
// does (ruling 2 of #552's expansion).
//
// Rows, top to bottom (`data-id` in brackets):
//   [0] uncommitted changes
//   [1]–[10] c1 … c10, one straight line
//   [11] side — another branch, interleaved between c10 and root
//   [12] stash — a stash, which is never selected
//   [13] root
//
// One webview is booted for the whole file, so the scenarios run in order; the
// first one is the only one that sees a fresh load with no anchor.

function node(
  hash: string,
  parentHashes: string[],
  refs: GitCommitNode["refs"] = []
): GitCommitNode {
  return {
    hash,
    parentHashes,
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "message " + hash,
    refs
  };
}

const commits: GitCommitNode[] = [
  { ...node("*", ["c1"]), author: "*", email: "", message: "Uncommitted Changes (1)" },
  node("c1", ["c2"], [{ hash: "c1", name: "main", type: "head" }]),
  node("c2", ["c3"]),
  node("c3", ["c4"]),
  node("c4", ["c5"]),
  node("c5", ["c6"]),
  node("c6", ["c7"]),
  node("c7", ["c8"]),
  node("c8", ["c9"]),
  node("c9", ["c10"]),
  node("c10", ["root"]),
  node("side", ["root"], [{ hash: "side", name: "side", type: "head" }]),
  node("stash", ["root"], [{ hash: "stash", name: "stash@{0}", type: "stash" }]),
  node("root", [])
];

let mock: ReturnType<typeof createVscodeMock>;

type Modifiers = { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };

function click(hash: string, modifiers: Modifiers = {}) {
  graphRow(hash).dispatchEvent(new MouseEvent("click", { bubbles: true, ...modifiers }));
}

/** The selection's members, in screen order, read off the class every selected
 *  row — and only a selected row — carries. Uncommitted-changes rows are
 *  included in the read so that one wearing the class would show up. */
function selected(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "#commitTable tr.commitDetailsOpen, #commitTable tr.unsavedChanges.commitDetailsOpen"
    )
  ).map((row) => row.dataset.hash ?? "uncommitted");
}

/** Start a scenario from a selection of exactly `hash`. A click on a row that is
 *  already the whole selection, and the main row, closes the view instead
 *  (ruling 1), so a second click may be needed. */
function start(hash: string) {
  click(hash);
  if (selected().join() !== hash) click(hash);
  expect(selected()).toEqual([hash]);
  answer();
}

/** Answer whatever the view asked the host for since the last clear: the
 *  details of one commit, or the diff of the selected commits. The selection
 *  is echoed back rather than restated, so a guess cannot be dropped as stale. */
function answer() {
  for (const msg of mock.sentMessages.splice(0)) {
    if (msg.command === "commitDetails") {
      receive({ command: "commitDetails", commitDetails: commitDetails(msg.commitHash) });
    } else if (msg.command === "compareCommits") {
      receive({
        command: "compareCommits",
        hashes: msg.hashes,
        result: { kind: "range", base: "base", tip: msg.hashes[0], fileChanges: [] }
      });
    }
  }
}

/** The graph row the inline Commit Details View sits right after, or null when
 *  there is no panel. */
function panelRow(): string | null {
  const panel = document.getElementById("commitDetails");
  if (panel === null) return null;
  return (panel.previousElementSibling as HTMLElement | null)?.dataset.hash ?? "?";
}

beforeAll(async () => {
  vi.resetModules();
  mock = createVscodeMock();
  setupHtml(makeViewState({ autoCenterCommitDetailsView: false }));
  await import("@ging/webview/main");
  receive({
    command: "loadBranches",
    token: 0,
    branches: ["main", "side"],
    head: "main",
    hard: true,
    isRepo: true,
    filter: []
  });
  receive({
    command: "loadCommits",
    token: 0,
    commits,
    head: "c1",
    moreCommitsAvailable: false,
    hard: true
  });
});

beforeEach(() => {
  mock.clearMessages();
});

/** Redraw the graph from `list`, as a soft refresh that the host answered with
 *  it would. */
function reload(list: GitCommitNode[]) {
  receive({
    command: "loadCommits",
    token: 0,
    commits: list,
    head: "c1",
    moreCommitsAvailable: false,
    hard: false
  });
}

describe("with no anchor", () => {
  it("opens a stash Shift-clicked after a fresh load, as a click does", () => {
    click("stash", { shiftKey: true });
    expect(selected()).toEqual([]);
    expect(
      mock.sentMessages.some((m) => m.command === "commitDetails" && m.commitHash === "stash")
    ).toBe(true);
    answer();
    expect(panelRow()).toBe("stash");
  });

  it("treats a Shift + click as a click once the anchor left the loaded rows, and anchors there", () => {
    // The anchor is the stash now; drop it from the loaded rows.
    reload(commits.filter((c) => c.hash !== "stash"));
    click("c4", { shiftKey: true });
    expect(selected()).toEqual(["c4"]);
    answer();
    reload(commits);
    answer();
    click("c6", { shiftKey: true });
    expect(selected()).toEqual(["c4", "c5", "c6"]);
  });
});

describe("a click", () => {
  it("leaves only the clicked row selected", () => {
    start("c3");
    click("c5", { shiftKey: true });
    expect(selected()).toEqual(["c3", "c4", "c5"]);
    click("c7");
    expect(selected()).toEqual(["c7"]);
  });

  it("on the main row of a multi-row selection narrows it to that row", () => {
    start("c3");
    click("c5", { ctrlKey: true });
    expect(selected()).toEqual(["c3", "c5"]);
    mock.clearMessages();
    click("c3");
    expect(selected()).toEqual(["c3"]);
    expect(mock.sentMessages.some((m) => m.command === "commitDetails")).toBe(true);
  });

  it("on the row that is the whole selection but not the main row keeps it open", () => {
    start("c2");
    click("c4", { ctrlKey: true });
    answer();
    click("c2", { ctrlKey: true });
    answer();
    click("c4");
    answer();
    expect(selected()).toEqual(["c4"]);
    expect(panelRow()).toBe("c4");
  });

  it("on the row that is the whole selection closes the view (ruling 1)", () => {
    start("c3");
    click("c3");
    expect(selected()).toEqual([]);
    expect(document.getElementById("commitDetails")).toBeNull();
  });
});

describe("CTRL/CMD + click", () => {
  it("with CTRL adds a row that is not selected and removes one that is", () => {
    start("c2");
    click("c6", { ctrlKey: true });
    expect(selected()).toEqual(["c2", "c6"]);
    click("c4", { ctrlKey: true });
    expect(selected()).toEqual(["c2", "c4", "c6"]);
    click("c6", { ctrlKey: true });
    expect(selected()).toEqual(["c2", "c4"]);
  });

  it("with CMD adds a row that is not selected and removes one that is", () => {
    start("c2");
    click("c6", { metaKey: true });
    expect(selected()).toEqual(["c2", "c6"]);
    click("c4", { metaKey: true });
    expect(selected()).toEqual(["c2", "c4", "c6"]);
    click("c6", { metaKey: true });
    expect(selected()).toEqual(["c2", "c4"]);
  });
});

describe("Shift + click", () => {
  it("selects every row from the anchor to the clicked one, in either direction", () => {
    start("c3");
    click("c6", { shiftKey: true });
    expect(selected()).toEqual(["c3", "c4", "c5", "c6"]);
    // The anchor stays on c3: a second Shift + click ranges from there again.
    click("c1", { shiftKey: true });
    expect(selected()).toEqual(["c1", "c2", "c3"]);
  });

  it("takes in another branch's rows that sit between, and skips the stash", () => {
    start("c9");
    click("root", { shiftKey: true });
    expect(selected()).toEqual(["c9", "c10", "side", "root"]);
  });

  it("ranges from a CTRL + click's row, which moves the anchor", () => {
    start("c2");
    click("c5", { ctrlKey: true });
    click("c7", { shiftKey: true });
    expect(selected()).toEqual(["c5", "c6", "c7"]);
  });

  it("moves focus to the Shift-clicked row", () => {
    start("c2");
    graphRow("c2").focus();
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey: true });
    graphRow("c6").dispatchEvent(down);
    click("c6", { shiftKey: true });
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(graphRow("c6"));
    expect(graphRow("c6").tabIndex).toBe(0);
  });

  it("prevents the browser's text selection on mousedown, and only then", () => {
    const shifted = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      shiftKey: true
    });
    graphRow("c4").dispatchEvent(shifted);
    expect(shifted.defaultPrevented).toBe(true);
    const plain = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    graphRow("c4").dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
  });
});

describe("CTRL/CMD + Shift + click", () => {
  it("adds the whole range when the anchor is selected, leaving the rest as it was", () => {
    start("c1");
    click("c4", { ctrlKey: true });
    click("c6", { ctrlKey: true, shiftKey: true });
    expect(selected()).toEqual(["c1", "c4", "c5", "c6"]);
  });

  it("gives {2,3,4} for: click 2, Shift 8, CTRL 5, CTRL + Shift 10", () => {
    start("c2");
    click("c8", { shiftKey: true });
    click("c5", { ctrlKey: true });
    click("c10", { ctrlKey: true, shiftKey: true });
    expect(selected()).toEqual(["c2", "c3", "c4"]);
  });

  it("with CMD removes the whole range when the anchor is not selected", () => {
    start("c3");
    click("c9", { shiftKey: true });
    click("c6", { metaKey: true });
    click("c4", { metaKey: true, shiftKey: true });
    expect(selected()).toEqual(["c3", "c7", "c8", "c9"]);
  });
});

describe("the uncommitted-changes and stash rows", () => {
  it("are never selected, whatever the gesture", () => {
    start("c10");
    click("stash", { ctrlKey: true });
    expect(selected()).toEqual(["c10"]);
    click("stash", { shiftKey: true });
    expect(selected()).toEqual(["c10", "side"]);
    click("root", { ctrlKey: true, shiftKey: true });
    expect(selected()).toEqual(["c10", "side", "root"]);
    click("stash");
    expect(selected()).toEqual([]);
    // A plain click still opens the stash's own details (ruling 3).
    expect(
      mock.sentMessages.some((m) => m.command === "commitDetails" && m.commitHash === "stash")
    ).toBe(true);
    answer();
    expect(panelRow()).toBe("stash");
    expect(graphRow("stash").classList.contains("commitDetailsOpen")).toBe(false);
  });
});

describe("where the Commit Details View hangs (inline)", () => {
  it("stays under row 2 through click 2, Shift 8, CTRL 5, CTRL + Shift 10", () => {
    start("c2");
    expect(panelRow()).toBe("c2");
    click("c8", { shiftKey: true });
    answer();
    expect(panelRow()).toBe("c2");
    click("c5", { ctrlKey: true });
    answer();
    expect(panelRow()).toBe("c2");
    click("c10", { ctrlKey: true, shiftKey: true });
    answer();
    expect(panelRow()).toBe("c2");
  });

  it("moves to the topmost selected row once the main row is CTRL-removed", () => {
    start("c5");
    click("c2", { shiftKey: true });
    answer();
    expect(panelRow()).toBe("c5");
    click("c5", { ctrlKey: true });
    answer();
    expect(selected()).toEqual(["c2", "c3", "c4"]);
    expect(panelRow()).toBe("c2");
  });

  it("moves to the topmost selected row once a main row in the middle is CTRL-removed", () => {
    start("c3");
    click("c2", { ctrlKey: true });
    click("c4", { ctrlKey: true });
    answer();
    expect(panelRow()).toBe("c3");
    click("c3", { ctrlKey: true });
    answer();
    expect(selected()).toEqual(["c2", "c4"]);
    expect(panelRow()).toBe("c2");
  });

  it("shows the one commit's details when one row is left, and closes when none is", () => {
    start("c3");
    click("c4", { ctrlKey: true });
    answer();
    click("c3", { ctrlKey: true });
    expect(
      mock.sentMessages.some((m) => m.command === "commitDetails" && m.commitHash === "c4")
    ).toBe(true);
    answer();
    expect(selected()).toEqual(["c4"]);
    expect(panelRow()).toBe("c4");
    expect(document.getElementById("commitDetailsSummary")!.textContent).toContain("c4");
    click("c4", { ctrlKey: true });
    expect(selected()).toEqual([]);
    expect(document.getElementById("commitDetails")).toBeNull();
  });
});
