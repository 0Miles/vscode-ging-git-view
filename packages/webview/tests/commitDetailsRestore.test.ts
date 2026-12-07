import { beforeAll, describe, expect, it, vi } from "vitest";

import type { GitCommitDetails, GitCommitNode, GitFileChange } from "@ging/shared/backend/types";
import { generateGitFileTree, serializeGitFileTree } from "@ging/webview/utils/fileTree";

import { DEFAULT_REPO, createVscodeMock, makeViewState, receive, setupHtml } from "./setup";

// Regression test: the webview state is persisted with vscode.setState, which
// JSON-serializes it. The Commit Details View file tree used Map for folder
// children, which JSON turns into {}. Restoring the webview (tab switch back,
// e.g. after opening another extension's tab over it) then threw
// "folder.children.values is not a function" inside renderTable, which also
// aborted renderGraph — the graph vanished and every refresh kept throwing.

const REPO = DEFAULT_REPO;

const defaultViewState = makeViewState({
  autoCenterCommitDetailsView: false,
  lastActiveRepo: REPO
});

const commits: GitCommitNode[] = [
  {
    hash: "abc123",
    parentHashes: [],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "Initial commit",
    refs: [{ hash: "abc123", name: "main", type: "head" }]
  }
];

const fileChanges: GitFileChange[] = [
  { oldFilePath: "src/a.ts", newFilePath: "src/a.ts", type: "M", additions: 1, deletions: 0 },
  {
    oldFilePath: "src/sub/b.ts",
    newFilePath: "src/sub/b.ts",
    type: "M",
    additions: 2,
    deletions: 1
  }
];

const commitDetails: GitCommitDetails = {
  hash: "abc123",
  parents: [],
  author: "Alice",
  email: "alice@example.com",
  committer: "Alice",
  committerEmail: "alice@example.com",
  authorDate: 1700000000,
  commitDate: 1700000000,
  body: "Initial commit",
  fileChanges
};

function savedState(
  expandedCommit: unknown,
  extra: { commits?: GitCommitNode[]; selection?: CommitSelection } = {}
): WebViewState {
  return {
    gitRepos: { [REPO]: { columnWidths: null } },
    gitBranches: ["main"],
    gitBranchHead: "main",
    remotes: [],
    pushDefault: null,
    commits: extra.commits ?? commits,
    commitHead: "abc123",
    avatars: {},
    currentBranches: [],
    currentRepo: REPO,
    moreCommitsAvailable: false,
    maxCommits: 300,
    showRemoteBranches: true,
    expandedCommit: expandedCommit as WebViewState["expandedCommit"],
    columnVisibility: { date: true, author: true, commit: true },
    alwaysAcceptCheckoutCommit: false,
    ...(extra.selection !== undefined ? { selection: extra.selection } : {})
  };
}

const expandedCommitBase = {
  id: 0,
  hash: "abc123",
  srcElem: null,
  commitDetails,
  compareWithHash: null,
  compareWithSrcElem: null,
  compareHashes: null,
  comparison: null
};

describe("restoring an expanded Commit Details View from saved state", () => {
  let mock: ReturnType<typeof createVscodeMock>;

  beforeAll(async () => {
    vi.resetModules();
    // State as saved by the current code: the file tree in its serialized,
    // JSON-safe form (the mock round-trips it through JSON like VS Code does).
    mock = createVscodeMock(
      savedState({
        ...expandedCommitBase,
        fileTree: serializeGitFileTree(generateGitFileTree(fileChanges))
      })
    );
    setupHtml(defaultViewState);
    await import("@ging/webview/main");
  });

  it("renders the graph", () => {
    expect(document.querySelectorAll("#commitGraph svg *").length).toBeGreaterThan(0);
  });

  it("restores the Commit Details View, including the file tree, without re-requesting it", () => {
    expect(document.getElementById("commitDetailsFiles")).not.toBeNull();
    const folders = Array.from(document.querySelectorAll(".gitFolderName")).map(
      (e) => e.textContent
    );
    expect(folders).toContain("src");
    expect(document.querySelectorAll("#commitDetailsFiles .gitFile").length).toBe(2);
    expect(mock.sentMessages.some((m) => m.command === "commitDetails")).toBe(false);
  });
});

describe("restoring from a legacy saved state (file tree Maps lost to JSON)", () => {
  let mock: ReturnType<typeof createVscodeMock>;

  beforeAll(async () => {
    vi.resetModules();
    // States saved before the serialized form: children was a Map, which
    // vscode.setState's JSON serialization collapsed to {}.
    mock = createVscodeMock(
      savedState({
        ...expandedCommitBase,
        fileTree: generateGitFileTree(fileChanges)
      })
    );
    setupHtml(defaultViewState);
    await import("@ging/webview/main");
  });

  it("still renders the graph instead of crashing", () => {
    expect(document.querySelectorAll("#commitGraph svg *").length).toBeGreaterThan(0);
  });

  it("drops the corrupt file tree and re-requests the commit details", () => {
    expect(mock.sentMessages.some((m) => m.command === "commitDetails")).toBe(true);
  });
});

// The selection is a set of commits (#552), and it is saved as one. A state
// saved before that holds a CTRL-compared pair as the expanded commit plus
// `compareWithHash`; it restores as the selection of both.
//
// B sits above A on screen, so "the panel hangs under A" cannot be the topmost
// selected row standing in for the main row.
const A = "aaa111";
const B = "bbb222";
const C = "ccc333";
const D = "ddd444";

function chainNode(hash: string, parent: string | null): GitCommitNode {
  return {
    hash,
    parentHashes: parent === null ? [] : [parent],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000000,
    message: "commit " + hash,
    refs: []
  };
}

const chain: GitCommitNode[] = [
  chainNode(B, A),
  chainNode(A, C),
  chainNode(C, D),
  chainNode(D, null)
];

/** The selection's members in screen order, read off the class every selected
 *  row — and only a selected row — carries. */
function selectedRows(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("#commitTable tr.commitDetailsOpen")
  ).map((row) => row.dataset.hash!);
}

/** The graph row the inline Commit Details View sits right after. */
function panelRow(): string | null {
  const panel = document.getElementById("commitDetails");
  return panel === null
    ? null
    : ((panel.previousElementSibling as HTMLElement).dataset.hash ?? null);
}

/** Answer the diff of the selection the restored view asked the host for
 *  again: a state saved before the selection's own diff (#553) holds a
 *  comparison of its two ends, which is not what it shows now. Returns the
 *  selection asked about, top to bottom on screen. */
function answerSelectionDiff(mock: ReturnType<typeof createVscodeMock>): string[] {
  const asked = mock.sentMessages.filter((m) => m.command === "compareCommits");
  const last = asked[asked.length - 1] as { hashes: string[] };
  receive({
    command: "compareCommits",
    hashes: last.hashes,
    result: { kind: "range", base: "base", tip: last.hashes[0], fileChanges }
  });
  return last.hashes;
}

const comparisonBase = {
  id: 1,
  hash: A,
  srcElem: null,
  commitDetails: null,
  compareFileChanges: fileChanges,
  fileTree: serializeGitFileTree(generateGitFileTree(fileChanges))
};

describe("restoring a two-commit comparison saved before the selection was a set", () => {
  let mock: ReturnType<typeof createVscodeMock>;

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock(
      savedState(
        {
          ...comparisonBase,
          compareWithHash: B,
          compareWithSrcElem: null,
          compareFromHash: A,
          compareToHash: B
        },
        { commits: chain }
      )
    );
    setupHtml(defaultViewState);
    await import("@ging/webview/main");
    asked = answerSelectionDiff(mock);
  });
  let asked: string[] = [];

  it("asks again for the diff of the two", () => {
    expect(asked).toEqual([B, A]);
  });

  it("selects exactly the expanded commit and the one compared with it", () => {
    expect(selectedRows()).toEqual([B, A]);
  });

  it("hangs the panel under the expanded commit", () => {
    expect(panelRow()).toBe(A);
  });

  it("saves the selection in its new form", () => {
    expect(mock.getState()?.selection).toEqual({ hashes: [A, B], anchor: A, primary: A });
  });
});

describe("restoring a selection of more than two commits", () => {
  let asked: string[] = [];

  beforeAll(async () => {
    vi.resetModules();
    const mock = createVscodeMock(
      savedState(
        { ...comparisonBase, compareFromHash: D, compareToHash: B },
        { commits: chain, selection: { hashes: [A, D, B], anchor: D, primary: A } }
      )
    );
    setupHtml(defaultViewState);
    await import("@ging/webview/main");
    asked = answerSelectionDiff(mock);
  });

  it("asks for the diff of every selected commit", () => {
    expect(asked).toEqual([B, A, D]);
  });

  it("keeps every member of the selection", () => {
    expect(selectedRows()).toEqual([B, A, D]);
  });

  it("hangs the panel under the main row", () => {
    expect(panelRow()).toBe(A);
  });
});
