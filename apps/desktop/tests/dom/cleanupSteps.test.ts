import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupSteps, recordCleanupSteps } from "@ging/desktop/e2e/cleanupSteps";
import type { BatchDeleteResult } from "@ging/shared/backend/types";
import type {
  WorktreeCleanupResult,
  WorktreeCleanupStrings,
  WorktreeCleanupView
} from "@ging/webview/desktop/worktreeCleanup/protocol";
import { startWorktreeCleanupDialog } from "@ging/webview/desktop/worktreeCleanup/worktreeCleanupDialog";

// What the desktop E2E waits by after Remove (#804), on the real dialog: the
// host's messages posted as the preload posts them, the graph's half played.

const strings = {
  title: "Clean up",
  running: "Removing",
  cancel: "Cancel",
  done: "Finished",
  close: "Close",
  branchDeleted: "deleted {0}",
  branchKept: "kept {0}: {1}",
  outcomes: { waiting: "waiting", running: "running", removed: "removed", failed: "failed" }
} as WorktreeCleanupStrings;

/** Ends the graph's delete of the branches with what came of each. */
let endDelete: (results: BatchDeleteResult[] | null) => void;

const result = (name: string, outcome: WorktreeCleanupResult["outcome"]) => ({
  path: `/wt/${name}`,
  label: name,
  at: name,
  branch: name,
  outcome
});
const running = (...rows: WorktreeCleanupResult[]): WorktreeCleanupView => ({
  phase: "running",
  rows,
  stopping: false
});
const done = (branches: string[], ...rows: WorktreeCleanupResult[]): WorktreeCleanupView => ({
  phase: "done",
  repo: "/repo",
  rows,
  notices: [],
  branches
});

/** The host says `view`, in a task of its own, as each message is. */
async function say(view: WorktreeCleanupView) {
  const data = { command: "sideViewWorktreeCleanup", view, strings };
  window.dispatchEvent(new MessageEvent("message", { data }));
  await new Promise((resolve) => setTimeout(resolve));
}
const graphDialog = (html: string) => {
  document.body.innerHTML = `<div id="dialog" class="active">${html}</div>`;
};
const steps = () => cleanupSteps().map(({ step }) => step);

beforeAll(() => {
  // jsdom has the element, not its methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  startWorktreeCleanupDialog(
    {
      deleteConfirmedBranches: (_repo, _refs, ended) => {
        endDelete = ended;
      },
      rememberInputs: () => {},
      dateTitle: String,
      rememberedInputs: (_key, inputs) => inputs
    },
    () => {}
  );
});

/** The recorder's: the page keeps it for good, a test only while it runs. */
let watching: MutationObserver[] = [];
beforeEach(() => {
  document.body.innerHTML = "";
  vi.stubGlobal(
    "MutationObserver",
    class extends MutationObserver {
      constructor(callback: MutationCallback) {
        super(callback);
        watching.push(this);
      }
    }
  );
  recordCleanupSteps();
});
afterEach(() => {
  watching.forEach((observer) => observer.disconnect());
  watching = [];
  vi.unstubAllGlobals();
});

describe("the steps of a worktree cleanup batch, as the desktop E2E waits for them", () => {
  it("are each row's outcome, the batch over, and the force offer, the last row's kept though it goes at once", async () => {
    await say(running(result("a", { kind: "running" }), result("b", { kind: "waiting" })));
    await say(running(result("a", { kind: "removed" }), result("b", { kind: "running" })));
    await say(running(result("a", { kind: "removed" }), result("b", { kind: "removed" })));
    await say(done(["a", "b"], result("a", { kind: "removed" }), result("b", { kind: "removed" })));
    graphDialog('<span id="batchRetryOffer">Force delete b?</span>');
    await new Promise((resolve) => setTimeout(resolve));

    expect(steps()).toEqual([
      "cleanup dialog: closed",
      "cleanup dialog: running",
      "/wt/a: running",
      "/wt/b: waiting",
      "/wt/a: removed",
      "/wt/b: running",
      "/wt/b: removed",
      "cleanup dialog: closed",
      "graph dialog: Force delete b?",
      "force offer"
    ]);
  });

  it("say why a row stayed, and why a branch did when no offer came", async () => {
    await say(running(result("a", { kind: "failed", reason: "in use" })));
    await say(done(["b"], result("b", { kind: "removed" })));
    graphDialog("Unable to load commits");
    await new Promise((resolve) => setTimeout(resolve));
    endDelete([
      { ref: "b", status: "not fully merged", notFullyMerged: true, checkedOutElsewhere: null }
    ]);
    await new Promise((resolve) => setTimeout(resolve));

    expect(steps()).toEqual([
      "cleanup dialog: closed",
      "cleanup dialog: running",
      "/wt/a: failed (in use)",
      "cleanup dialog: closed",
      "graph dialog: Unable to load commits",
      "cleanup dialog: done",
      "/wt/b: removed (kept b: not fully merged)"
    ]);
  });
});
