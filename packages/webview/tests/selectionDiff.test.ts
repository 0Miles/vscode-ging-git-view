import { beforeAll, describe, expect, it, vi } from "vitest";

import type { GitCommitNode, GitFileChange, SelectionDiff } from "@ging/shared/backend/types";
import type * as GG from "@ging/shared/types";
import type { FileHistoryStrings } from "@ging/webview/desktop/fileHistory/protocol";

import {
  commitDetails,
  createVscodeMock,
  graphRow,
  hideMenu,
  makeViewState,
  menuItemLabels,
  receive,
  rightClick,
  setupHtml
} from "./setup";
import { startDesktop } from "./startDesktop";

// What the Commit Details View shows for a selection of two or more commits
// (#553): the diff of the selection itself, as the host answers it — a whole
// range, a selection with holes, or a notice that there is no diff to show.
//
// Booted through the desktop entry, which adds an item of its own to a file's
// context menu (View File History), so that "the host's items" can be seen to
// come and go. One webview for the whole file; the scenarios run in order.
//
// Rows, top to bottom: c1 … c5, one straight line, c5 the root.

function node(hash: string, parentHashes: string[]): GitCommitNode {
  return {
    hash,
    parentHashes,
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "subject of " + hash,
    refs: hash === "c1" ? [{ hash, name: "main", type: "head" }] : []
  };
}

const commits = [
  node("c1", ["c2"]),
  node("c2", ["c3"]),
  node("c3", ["c4"]),
  node("c4", ["c5"]),
  node("c5", [])
];

const FILE_HISTORY: FileHistoryStrings = {
  menuItem: "View File History",
  title: "History of {0}",
  upTo: "up to {0}",
  close: "Close File History",
  loadMore: "Load More",
  empty: "No commit changed this file.",
  renamedFrom: "Renamed from {0}",
  copiedFrom: "Copied from {0}",
  asPath: "As {0}",
  added: "Added",
  deleted: "Deleted",
  merge: "Merge",
  submodule: "Submodule {0} → {1}"
};

const changed: GitFileChange = {
  oldFilePath: "src/g.ts",
  newFilePath: "src/g.ts",
  type: "M",
  additions: 2,
  deletions: 1
};

/** The file-row actions that need the file's revision to be a real commit,
 *  as the context menu labels them (English bundle). */
const REVISION_ITEMS = [
  "View File at this Revision",
  "View Diff with Working File",
  "Open File",
  "Reset File to this Revision…"
];

let mock: ReturnType<typeof createVscodeMock>;

type CompareRequest = Extract<GG.RequestMessage, { command: "compareCommits" }>;
type ViewDiffRequest = Extract<GG.RequestMessage, { command: "viewDiff" }>;

function click(hash: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}) {
  graphRow(hash).dispatchEvent(new MouseEvent("click", { bubbles: true, ...modifiers }));
}

/** Select exactly `hashes` — a click on the first, CTRL + click on the rest —
 *  and return the diff the view asked the host for. Whatever the view asked
 *  before is answered as a plain commit's details and forgotten. */
function select(first: string, ...rest: string[]): CompareRequest {
  click(first);
  if (document.querySelectorAll("#commitTable tr.commitDetailsOpen").length !== 1) click(first);
  for (const hash of rest) click(hash, { ctrlKey: true });
  const asked = mock.sentMessages.filter((m) => m.command === "compareCommits");
  mock.clearMessages();
  return asked[asked.length - 1] as CompareRequest;
}

function answer(request: CompareRequest, result: SelectionDiff) {
  receive({ command: "compareCommits", hashes: request.hashes, result });
}

const panel = () => document.getElementById("commitDetails");
const title = () => panel()?.querySelector(".cdvSelectionTitle")?.textContent ?? null;
const notice = () => panel()?.querySelector(".cdvSelectionNotice")?.textContent ?? null;
const fileRow = () => panel()!.querySelector<HTMLElement>(".gitFile")!;
const hoverButtons = () =>
  ["gitFileDiffWorking", "gitFileViewRev", "gitFileOpen", "gitFileCopyPath"].filter(
    (cls) => fileRow().querySelector("." + cls) !== null
  );

function fileMenu(): string[] {
  rightClick(fileRow());
  const labels = menuItemLabels();
  hideMenu();
  return labels;
}

beforeAll(async () => {
  vi.resetModules();
  mock = createVscodeMock();
  setupHtml(makeViewState({ autoCenterCommitDetailsView: false }));
  document.documentElement.dataset.gingPage = "graph";
  await startDesktop();
  receive({ command: "fileHistoryStrings", strings: FILE_HISTORY } as never);
  receive({
    command: "loadBranches",
    token: 0,
    branches: ["main"],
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

describe("one selected commit", () => {
  it("is the commit's own details, as before", () => {
    click("c3");
    expect(mock.sentMessages.filter((m) => m.command === "compareCommits")).toEqual([]);
    expect(mock.sentMessages.filter((m) => m.command === "commitDetails")).toMatchObject([
      { commitHash: "c3" }
    ]);
    receive({ command: "commitDetails", commitDetails: commitDetails("c3") });
    expect(title()).toBeNull();
    expect(panel()!.querySelector("#commitDetailsSummary")!.textContent).toContain("c3");
    mock.clearMessages();
  });
});

describe("a selection that is a whole range", () => {
  let request: CompareRequest;

  beforeAll(() => {
    click("c2");
    click("c4", { shiftKey: true });
    const asked = mock.sentMessages.filter((m) => m.command === "compareCommits");
    request = asked[asked.length - 1] as CompareRequest;
    mock.clearMessages();
    answer(request, { kind: "range", base: "c5", tip: "c2", fileChanges: [changed] });
  });

  it("asks for the diff of every selected commit", () => {
    expect(request.hashes.toSorted()).toEqual(["c2", "c3", "c4"]);
  });

  it("is titled with how many commits are selected", () => {
    expect(title()).toBe("3 selected commits");
  });

  it("offers every file action, on T", () => {
    expect(hoverButtons()).toEqual([
      "gitFileDiffWorking",
      "gitFileViewRev",
      "gitFileOpen",
      "gitFileCopyPath"
    ]);
    const menu = fileMenu();
    for (const item of REVISION_ITEMS) expect(menu).toContain(item);
    expect(menu).toContain(FILE_HISTORY.menuItem);

    fileRow().querySelector<HTMLElement>(".gitFileOpen")!.click();
    expect(mock.sentMessages).toEqual([
      { command: "openFile", repo: expect.any(String), filePath: "src/g.ts", commitHash: "c2" }
    ]);
    mock.clearMessages();
  });

  it("diffs a file from L^ to T", () => {
    fileRow().click();
    expect(mock.sentMessages).toMatchObject([
      { command: "viewDiff", fromHash: "c5", commitHash: "c2", newFilePath: "src/g.ts" }
    ]);
    mock.clearMessages();
  });
});

describe("a selection with holes", () => {
  let request: CompareRequest;

  beforeAll(() => {
    request = select("c2", "c4");
    answer(request, {
      kind: "holes",
      base: "c5",
      tip: "tmp999",
      fileChanges: [changed],
      conflicts: [
        {
          path: "src/f.ts",
          commits: [
            { hash: "c4", oldFilePath: "src/f.ts", newFilePath: "src/f.ts", type: "M" },
            { hash: "c2", oldFilePath: "src/f.ts", newFilePath: "src/f.ts", type: "M" }
          ]
        }
      ]
    });
  });

  it("asks for the diff of the selected commits only", () => {
    expect(request.hashes.toSorted()).toEqual(["c2", "c4"]);
  });

  it("is titled with how many commits are selected", () => {
    expect(title()).toBe("2 selected commits");
  });

  it("offers nothing on a file that needs a real commit, the host's items included", () => {
    expect(hoverButtons()).toEqual(["gitFileCopyPath"]);
    // View File History, the host's, is gone with the rest.
    expect(fileMenu()).toEqual(["View Diff", "Copy File Path to Clipboard"]);
  });

  it("diffs a net file from L^ to the last temporary commit", () => {
    fileRow().click();
    expect(mock.sentMessages).toMatchObject([
      { command: "viewDiff", fromHash: "c5", commitHash: "tmp999", newFilePath: "src/g.ts" }
    ]);
    mock.clearMessages();
  });

  it("groups the files that depend on unselected commits, each with the commits that changed it", () => {
    const group = panel()!.querySelector(".cdvSelectionConflicts")!;
    expect(group.querySelector(".cdvSelectionConflictsTitle")!.textContent).toBe(
      "Depend on unselected commits"
    );
    const files = Array.from(group.querySelectorAll<HTMLElement>(".cdvSelectionConflict"));
    expect(files.map((f) => decodeURIComponent(f.dataset.path!))).toEqual(["src/f.ts"]);
    const listed = Array.from(
      files[0].querySelectorAll<HTMLElement>(".cdvSelectionConflictCommit")
    ).map((b) => b.dataset.hash);
    expect(listed).toEqual(["c4", "c2"]);
    // Not among the net diff's files.
    expect(
      Array.from(panel()!.querySelectorAll<HTMLElement>(".gitFile")).map((f) =>
        decodeURIComponent(f.dataset.newfilepath!)
      )
    ).toEqual(["src/g.ts"]);
  });

  it("opens one commit's own change to a conflicting file", () => {
    panel()!.querySelectorAll<HTMLElement>(".cdvSelectionConflictCommit")[1].click();
    expect(mock.sentMessages).toHaveLength(1);
    const sent = mock.sentMessages[0] as ViewDiffRequest;
    expect(sent).toMatchObject({
      command: "viewDiff",
      commitHash: "c2",
      oldFilePath: "src/f.ts",
      newFilePath: "src/f.ts",
      type: "M"
    });
    expect("fromHash" in sent && sent.fromHash !== undefined).toBe(false);
    mock.clearMessages();
  });
});

describe("a selection with holes, while the diff of a changed selection is on its way", () => {
  beforeAll(() => {
    // Still drawn: {c2, c4}'s holes. CTRL adds c3, and the panel stays up until
    // {c2, c3, c4}'s answer comes.
    click("c3", { ctrlKey: true });
    expect(mock.sentMessages).toMatchObject([{ command: "compareCommits" }]);
    mock.clearMessages();
  });

  it("still offers only what the panel on screen can do", () => {
    expect(fileRow()).not.toBeNull();
    expect(hoverButtons()).toEqual(["gitFileCopyPath"]);
    expect(fileMenu()).toEqual(["View Diff", "Copy File Path to Clipboard"]);
  });

  it("still diffs a file of the panel on screen, not the main row's own commit", () => {
    fileRow().click();
    expect(mock.sentMessages).toMatchObject([
      { command: "viewDiff", fromHash: "c5", commitHash: "tmp999", newFilePath: "src/g.ts" }
    ]);
    mock.clearMessages();
  });
});

describe("a selection with no single outer commit", () => {
  beforeAll(() => {
    const request = select("c1", "c3");
    answer(request, { kind: "noOuter" });
  });

  it("says the selection is not on one line of history, and lists no files", () => {
    expect(title()).toBe("2 selected commits");
    expect(notice()).toBe(
      "The selected commits are not on one line of history, so there is no diff of them to show."
    );
    expect(panel()!.querySelectorAll(".gitFile, .cdvSelectionConflict")).toHaveLength(0);
  });

  it("asks the host for no diff of the two ends instead", () => {
    expect(mock.sentMessages).toEqual([]);
  });
});

describe("a selection with holes on a git older than 2.40", () => {
  beforeAll(() => {
    const request = select("c2", "c5");
    answer(request, { kind: "unsupported" });
  });

  it("says it needs git 2.40, and lists no files", () => {
    expect(title()).toBe("2 selected commits");
    expect(notice()).toBe(
      "The selection skips commits in between, and showing its diff needs Git 2.40 or later."
    );
    expect(panel()!.querySelectorAll(".gitFile")).toHaveLength(0);
    expect(mock.sentMessages).toEqual([]);
  });
});

describe("an answer for a selection no longer on screen", () => {
  it("is dropped", () => {
    const request = select("c1", "c2");
    answer({ ...request, hashes: ["c1", "c3"] }, { kind: "noOuter" });
    expect(panel()).toBeNull();
    answer(request, { kind: "range", base: "c3", tip: "c1", fileChanges: [changed] });
    expect(title()).toBe("2 selected commits");
    expect(notice()).toBeNull();
  });
});
