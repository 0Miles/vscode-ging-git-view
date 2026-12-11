import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { GitCommitNode } from "@ging/shared/backend/types";

import {
  clickId,
  createVscodeMock,
  DEFAULT_REPO,
  dialogText,
  englishStrings,
  makeViewState,
  receive,
  setupHtml
} from "./setup";

// A branch another worktree has checked out (#507). The host judges that from
// the worktree list after git refuses a checkout, move or delete, and reports
// the worktree's path; the graph names it under the failure header, in both
// hosts' shared words. A batch leaves such a branch out and says why.
//
// The status lines below are stand-ins, not git's wording: what the dialog says
// about the worktree must come from the reported path, never from that line.

const L = englishStrings();
const PATH = "/work/elsewhere";
const LINE = "git refused it";

const commits: GitCommitNode[] = [
  {
    hash: "head1",
    parentHashes: [],
    author: "Alice",
    email: "alice@example.com",
    date: 1700000100,
    message: "On main",
    refs: [
      { hash: "head1", name: "main", type: "head" },
      { hash: "head1", name: "feature", type: "head" }
    ]
  }
];

function dismiss() {
  document.getElementById("dialogDismiss")?.dispatchEvent(new MouseEvent("click"));
}

beforeAll(async () => {
  vi.resetModules();
  createVscodeMock();
  setupHtml(makeViewState());
  await import("@ging/webview/main");
  receive({
    command: "loadBranches",
    token: 0,
    branches: ["main", "feature", "held"],
    head: "main",
    hard: true,
    isRepo: true,
    filter: []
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

afterEach(dismiss);

describe("a batch delete with a branch another worktree has checked out", () => {
  // First: each refusal below refreshes the graph once dismissed, and a
  // delegated batch waits for that load to finish.
  it("names it among the skipped, under its own reason", () => {
    receive({
      command: "runRefBatchAction",
      repo: DEFAULT_REPO,
      action: "delete",
      targets: ["feature"],
      skipped: [{ ref: "held", reason: "checkedOutElsewhere" }],
      seq: 1
    });

    const text = dialogText();
    expect(text).toContain("feature");
    expect(text).toContain("Skipped, checked out in another worktree: held");
    clickId("dialogDismiss");
  });
});

describe("a checkout, move or delete refused while another worktree has the branch", () => {
  const cases = [
    { command: "checkoutBranch", header: () => L.unableToCheckoutBranch },
    { command: "checkoutAndPullBranch", header: () => L.unableToCheckoutAndPullBranch },
    { command: "moveBranch", header: () => L.unableToMoveBranch },
    { command: "createBranch", header: () => L.unableToCreateBranch }
  ] as const;

  for (const { command, header } of cases) {
    it(`${command} names that worktree's path under the failure header`, () => {
      receive({ command, status: LINE, checkedOutElsewhere: { worktreePath: PATH } });

      const text = dialogText();
      expect(text).toContain(header());
      // An English literal, not the template: rebuilding the expectation from
      // the string the code uses could never disagree with it.
      expect(text).toContain(`The branch is checked out in another worktree: ${PATH}`);
      // VS Code's dialog offers no switch to that worktree: the desktop's
      // alone does (#512).
      expect(document.getElementById("dialogAction")).toBeNull();
    });

    it(`${command} shows any other failure the way it always has`, () => {
      receive({ command, status: LINE, checkedOutElsewhere: null });

      const text = dialogText();
      expect(text).toContain(header());
      expect(text).toContain(LINE);
      expect(text).not.toContain("another worktree");
    });
  }

  it("delete names that worktree's path, and offers no force delete", () => {
    receive({
      command: "deleteBranch",
      status: LINE,
      notFullyMerged: false,
      checkedOutElsewhere: { worktreePath: PATH }
    });

    const text = dialogText();
    expect(text).toContain(L.unableToDeleteBranch);
    expect(text).toContain(`The branch is checked out in another worktree: ${PATH}`);
    expect(document.getElementById("dialogAction")).toBeNull();
  });

  it("delete shows any other failure the way it always has", () => {
    receive({
      command: "deleteBranch",
      status: LINE,
      notFullyMerged: false,
      checkedOutElsewhere: null
    });

    const text = dialogText();
    expect(text).toContain(L.unableToDeleteBranch);
    expect(text).toContain(LINE);
    expect(text).not.toContain("another worktree");
  });

  it("escapes the path, which is the file system's and not markup", () => {
    receive({
      command: "moveBranch",
      status: LINE,
      checkedOutElsewhere: { worktreePath: "/work/<b>x</b>" }
    });

    expect(dialogText()).toContain("/work/<b>x</b>");
  });
});
