import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { BatchDeleteResult, GitCommitNode } from "@ging/shared/backend/types";
import type { GraphInPage } from "@ging/webview/gitGraphView";

import {
  clickId,
  createVscodeMock,
  DEFAULT_REPO,
  dialogText,
  makeViewState,
  receive,
  setupHtml
} from "./setup";

// The batch delete another dialog of the page has confirmed (#759): the
// graph's own run, force round and all, minus the question in front of it and
// the summary behind it.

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
      { hash: "head1", name: "feature-a", type: "head" },
      { hash: "head1", name: "feature-b", type: "head" }
    ]
  }
];

const deleted = (ref: string): BatchDeleteResult => ({
  ref,
  status: null,
  notFullyMerged: false,
  checkedOutElsewhere: null
});
const refused = (ref: string): BatchDeleteResult => ({
  ref,
  status: `error: the branch '${ref}' is not fully merged`,
  notFullyMerged: true,
  checkedOutElsewhere: null
});

const dialogActive = () => document.getElementById("dialog")!.classList.contains("active");

describe("deleting branches another dialog confirmed", () => {
  let mock: ReturnType<typeof createVscodeMock>;
  let graph: GraphInPage;
  const ended = vi.fn<(results: BatchDeleteResult[] | null) => void>();

  const requests = () => mock.sentOf("deleteBranches");
  const load = () => {
    receive({
      command: "loadBranches",
      token: 0,
      branches: ["main", "feature-a", "feature-b"],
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
  };

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(makeViewState({ combineLocalAndRemoteBranchLabels: false }));
    const { startGitGraphView } = await import("@ging/webview/gitGraphView");
    graph = startGitGraphView();
    load();
  });

  beforeEach(() => {
    load();
    mock.clearMessages();
    ended.mockReset();
  });

  it("deletes at once, unforced, and hands the results over instead of summing them up", () => {
    graph.deleteConfirmedBranches(["feature-a", "feature-b"], DEFAULT_REPO, ended);
    expect(requests()).toEqual([
      {
        command: "deleteBranches",
        repo: DEFAULT_REPO,
        refs: ["feature-a", "feature-b"],
        forceDelete: false,
        deleteOnRemotes: false
      }
    ]);

    const results = [
      deleted("feature-a"),
      { ...deleted("feature-b"), status: "error: cannot lock ref" }
    ];
    receive({ command: "deleteBranches", results });
    expect(ended.mock.calls).toEqual([[results]]);
    expect(dialogActive()).toBe(false);
  });

  it("offers the force round for the not fully merged, and hands over both rounds as one", () => {
    graph.deleteConfirmedBranches(["feature-a", "feature-b"], DEFAULT_REPO, ended);
    receive({
      command: "deleteBranches",
      results: [deleted("feature-a"), refused("feature-b")]
    });
    expect(ended).not.toHaveBeenCalled();
    expect(dialogText()).toContain("feature-b");

    clickId("dialogAction");
    expect(requests().at(-1)).toMatchObject({ refs: ["feature-b"], forceDelete: true });
    receive({ command: "deleteBranches", results: [deleted("feature-b")] });
    expect(ended.mock.calls).toEqual([[[deleted("feature-a"), deleted("feature-b")]]]);
  });

  it("hands over the first round when the force round is declined", () => {
    graph.deleteConfirmedBranches(["feature-b"], DEFAULT_REPO, ended);
    receive({ command: "deleteBranches", results: [refused("feature-b")] });
    clickId("dialogDismiss");
    expect(ended.mock.calls).toEqual([[[refused("feature-b")]]]);
    expect(dialogActive()).toBe(false);
  });

  it("ends an earlier batch whose force round is still offered, and its failures are said once the dialog is free", async () => {
    receive({
      command: "runRefBatchAction",
      repo: DEFAULT_REPO,
      action: "delete",
      targets: ["feature-a", "feature-b"],
      skipped: [],
      seq: 1
    });
    clickId("dialogAction");
    receive({ command: "deleteBranches", results: [deleted("feature-a"), refused("feature-b")] });
    expect(document.getElementById("batchRetryOffer")).not.toBeNull();

    graph.deleteConfirmedBranches(["wt-x"], DEFAULT_REPO, ended);
    expect(requests().at(-1)).toMatchObject({ refs: ["wt-x"], forceDelete: false });
    receive({ command: "deleteBranches", results: [deleted("wt-x")] });
    expect(ended.mock.calls).toEqual([[[deleted("wt-x")]]]);

    await Promise.resolve();
    expect(dialogText()).toContain("1 succeeded, 1 failed");
    expect(dialogText()).toContain("feature-b");
    clickId("dialogDismiss");
  });

  it("deletes nothing while another batch is under way, and says so", () => {
    const first = vi.fn<(results: BatchDeleteResult[] | null) => void>();
    graph.deleteConfirmedBranches(["feature-a"], DEFAULT_REPO, first);
    graph.deleteConfirmedBranches(["feature-b"], DEFAULT_REPO, ended);
    expect(ended.mock.calls).toEqual([[null]]);
    expect(requests()).toHaveLength(1);
    receive({ command: "deleteBranches", results: [deleted("feature-a")] });
    expect(first.mock.calls).toEqual([[[deleted("feature-a")]]]);
  });
});
