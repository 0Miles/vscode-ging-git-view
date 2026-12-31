import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { BatchDeleteResult } from "@ging/shared/backend/types";
import type {
  WorktreeCleanupMessage,
  WorktreeCleanupRequest,
  WorktreeCleanupResult,
  WorktreeCleanupRow,
  WorktreeCleanupStrings,
  WorktreeCleanupView
} from "@ging/webview/desktop/worktreeCleanup/protocol";
import { startWorktreeCleanupDialog } from "@ging/webview/desktop/worktreeCleanup/worktreeCleanupDialog";

// The page's half of the worktree cleanup dialog (#759): the ticks, and what
// it asks of the host and of the graph. The host's half is played here, by
// posting its messages as the preload does.

const STRINGS: WorktreeCleanupStrings = {
  title: "Clean up",
  selectAll: "Select all",
  reasons: { prunable: "missing", merged: "merged", redundant: "squashed", inactive: "idle" },
  selectReason: "Select every {0}",
  others: "Others ({0})",
  othersSelected: "Others ({0}, {1} ticked)",
  stopScan: "Stop check",
  notes: ["ignored files go too", "links are taken out first"],
  deleteBranches: "Delete branches",
  remove: "Remove",
  cancel: "Cancel",
  running: "Removing",
  stopping: "Stopping",
  done: "Finished",
  close: "Close",
  reveal: "Reveal",
  outcomes: {
    waiting: "waiting",
    running: "running",
    removed: "removed",
    folderLeft: "folder left",
    failed: "failed",
    skipped: "skipped",
    notRun: "not run"
  },
  branchDeleted: "deleted {0}",
  branchKept: "kept {0}: {1}",
  worktreeStays: "worktree stays",
  branchExempt: "always kept",
  batchBusy: "batch busy"
};

type Facts = Partial<WorktreeCleanupRow["candidate"]["facts"]>;

function row(name: string, facts: Facts, extra: Partial<WorktreeCleanupRow> = {}) {
  const path = `/wt/${name}`;
  const made: WorktreeCleanupRow = {
    path,
    label: name,
    at: name,
    candidate: {
      path,
      branch: name,
      head: "a".repeat(40),
      facts: { merged: false, redundant: false, inactive: false, ...facts },
      prunable: false,
      branchExempt: false,
      changes: "clean",
      inProgress: null,
      submodules: false
    },
    suggested: true,
    facts: Object.keys(facts),
    marks: [],
    loss: null,
    refused: null,
    ...extra
  };
  return made;
}
/** `name`, merged, with changes to lose. */
const dirtyRow = (name: string) => {
  const made = row(name, { merged: true }, { marks: ["dirty"], loss: "changes will be lost" });
  return { ...made, candidate: { ...made.candidate, changes: "dirty" as const } };
};

/** `name`, merged and clean, its rebase paused with changes set aside. */
const rebasingRow = (name: string) => {
  const made = row(name, { merged: true }, { marks: ["rebasing"], loss: "abandons\nautostash" });
  const inProgress = { operation: "rebase", autostash: true } as const;
  return { ...made, candidate: { ...made.candidate, inProgress } };
};

/** `name`, merged and clean, with a submodule initialised. */
const submoduleRow = (name: string) => {
  const made = row(name, { merged: true }, { loss: "submodules will be deleted" });
  return { ...made, candidate: { ...made.candidate, submodules: true } };
};

const post = vi.fn<(request: WorktreeCleanupRequest) => void>();
let memory: Record<string, string>;
let endDelete: ((results: BatchDeleteResult[] | null) => void) | null;
const deleteConfirmedBranches = vi.fn(
  (_branches: string[], _repo: string, ended: (results: BatchDeleteResult[] | null) => void) => {
    endDelete = ended;
  }
);
const rememberInputs = vi.fn((_key: string, inputs: DialogInput[], values: string[]) => {
  inputs.forEach((input, i) => {
    memory[(input as { name: string }).name] = values[i];
  });
});

const dialog = () => document.getElementById("worktreeCleanup") as HTMLDialogElement;
const box = (path: string) =>
  Array.from(dialog().querySelectorAll<HTMLInputElement>("input[data-path]")).find(
    (input) => input.dataset.path === path
  )!;
const all = () => document.getElementById("worktreeCleanupAll") as HTMLInputElement;
/** The checkbox that ticks every one suggested for the reason `name`. */
const reason = (name: string) =>
  document.getElementById("worktreeCleanupAll-" + name) as HTMLInputElement;
const branches = () => document.getElementById("worktreeCleanupDeleteBranches") as HTMLInputElement;
const act = (action: string) =>
  dialog().querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!;
const ticks = () =>
  Array.from(dialog().querySelectorAll<HTMLInputElement>("input[data-path]"))
    .filter((input) => input.checked)
    .map((input) => input.dataset.path);
const rowText = (path: string) =>
  Array.from(dialog().querySelectorAll<HTMLElement>("li[data-path]")).find(
    (item) => item.dataset.path === path
  )!.textContent;

function say(view: WorktreeCleanupView) {
  const data: WorktreeCleanupMessage = {
    command: "sideViewWorktreeCleanup",
    view,
    strings: STRINGS
  };
  window.dispatchEvent(new MessageEvent("message", { data }));
}
let opened = 0;
function choose(
  rows: WorktreeCleanupRow[],
  more: Partial<Extract<WorktreeCleanupView, { phase: "choosing" }>> = {}
) {
  say({
    phase: "choosing",
    dialog: opened,
    rows,
    intro: "Pick",
    notices: [],
    scan: null,
    ...more
  });
}
const result = (
  name: string,
  outcome: WorktreeCleanupResult["outcome"],
  branch: string | null = name
): WorktreeCleanupResult => ({ path: `/wt/${name}`, label: name, at: name, branch, outcome });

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
      deleteConfirmedBranches,
      rememberInputs,
      dateTitle: String,
      rememberedInputs: (_key, inputs) =>
        inputs.map((input) =>
          input.type === "checkbox" && memory[input.name] !== undefined
            ? { ...input, value: memory[input.name] === "checked" }
            : input
        )
    },
    post
  );
});

beforeEach(() => {
  opened++;
  memory = {};
  endDelete = null;
  vi.clearAllMocks();
});

describe("choosing the worktrees to clean up", () => {
  it("ticks the merged and the squash merged, not the idle nor the dirty, and says what a dirty one loses", () => {
    choose([
      row("merged", { merged: true }),
      row("squashed", { redundant: true }),
      row("idle", { inactive: true }),
      dirtyRow("dirty")
    ]);
    expect(dialog().open).toBe(true);
    expect(ticks()).toEqual(["/wt/merged", "/wt/squashed"]);
    expect(dialog().textContent).toContain("changes will be lost");
    expect(dialog().textContent).toContain("ignored files go too");
  });

  it("has Cancel before the button that removes, as the graph's forms do", () => {
    choose([row("merged", { merged: true })]);
    const buttons = dialog().querySelectorAll<HTMLElement>(".worktreeCleanupButtons button");
    expect(Array.from(buttons).map((button) => button.dataset.action)).toEqual([
      "cancel",
      "remove"
    ]);
  });

  it("says since when in the tooltip of an idle one alone", () => {
    const idle = row("idle", { merged: true, inactive: true });
    choose([
      { ...idle, candidate: { ...idle.candidate, lastActivitySec: 1234 } },
      row("undated", { inactive: true })
    ]);
    const chips = dialog().querySelectorAll<HTMLElement>(".worktreeCleanupFact");
    expect(Array.from(chips).map((chip) => [chip.textContent, chip.title])).toEqual([
      ["merged", ""],
      ["inactive", "1234"],
      ["inactive", ""]
    ]);
  });

  it("folds away the ones not suggested, unticked and out of Select all's reach, and says how many are ticked", () => {
    const rows = [
      row("done", { merged: true }),
      row("wip", {}, { suggested: false }),
      row("main", {}, { suggested: false })
    ];
    choose(rows);
    const others = () => dialog().querySelector("details")!;
    const summary = () => others().querySelector("summary")!.textContent;
    expect(others().open).toBe(false);
    expect(summary()).toBe("Others (2)");
    expect(ticks()).toEqual(["/wt/done"]);
    expect(all().checked).toBe(true);

    all().click();
    expect(ticks()).toEqual([]);
    expect(act("remove").disabled).toBe(true);
    all().click();
    expect(ticks()).toEqual(["/wt/done"]);

    // Unfolded, one ticked: it stays so as the list is drawn again.
    others().open = true;
    box("/wt/wip").click();
    expect(summary()).toBe("Others (2, 1 ticked)");
    choose([...rows, row("new", { redundant: true })]);
    expect(others().open).toBe(true);
    expect(ticks()).toEqual(["/wt/done", "/wt/new", "/wt/wip"]);
    act("remove").click();
    expect(post.mock.lastCall![0]).toMatchObject({
      rows: [{ path: "/wt/done" }, { path: "/wt/wip" }, { path: "/wt/new" }]
    });
  });

  it("offers the ones not suggested alone, with no Select all", () => {
    choose([row("wip", {}, { suggested: false })]);
    expect(all().closest<HTMLElement>(".worktreeCleanupTicks")!.hidden).toBe(true);
    expect(ticks()).toEqual([]);
    box("/wt/wip").click();
    expect(act("remove").disabled).toBe(false);
  });

  it("ticks one whose folder is missing, no other fact listing it", () => {
    const made = row("missing", {});
    choose([{ ...made, candidate: { ...made.candidate, prunable: true } }, row("idle", {})]);
    expect(ticks()).toEqual(["/wt/missing"]);
  });

  it("asks to remove what is ticked, forced only where the row said what is lost", () => {
    choose([row("merged", { merged: true }), row("idle", { inactive: true }), dirtyRow("dirty")]);
    box("/wt/dirty").click();
    act("remove").click();
    expect(post.mock.calls).toEqual([
      [
        {
          command: "sideViewWorktreeCleanupRun",
          rows: [
            { path: "/wt/merged", force: false, loseAutostash: false, loseSubmodules: false },
            { path: "/wt/dirty", force: true, loseAutostash: false, loseSubmodules: false }
          ],
          deleteBranches: false
        }
      ]
    ]);
  });

  it("opens a merged row with a rebase in progress unticked; ticked, it says its autostash may go, and no more (#779)", () => {
    choose([row("merged", { merged: true }), rebasingRow("rebasing")]);
    expect(ticks()).toEqual(["/wt/merged"]);
    expect(dialog().textContent).toContain("autostash");
    box("/wt/rebasing").click();
    act("remove").click();
    expect(post.mock.calls[0][0]).toMatchObject({
      rows: [
        { path: "/wt/merged", force: false, loseAutostash: false, loseSubmodules: false },
        { path: "/wt/rebasing", force: false, loseAutostash: true, loseSubmodules: false }
      ]
    });
  });

  it("opens a merged row with submodules unticked, says they are deleted, and hands on that and no more once ticked (#783)", () => {
    choose([row("merged", { merged: true }), submoduleRow("modules")]);
    expect(ticks()).toEqual(["/wt/merged"]);
    expect(dialog().textContent).toContain("submodules will be deleted");
    box("/wt/modules").click();
    act("remove").click();
    expect(post.mock.calls[0][0]).toMatchObject({
      rows: [
        { path: "/wt/merged", force: false, loseAutostash: false, loseSubmodules: false },
        { path: "/wt/modules", force: false, loseAutostash: false, loseSubmodules: true }
      ]
    });
  });

  it("unticks a row ticked for one loss once it says another (#779)", () => {
    choose([dirtyRow("feature")]);
    box("/wt/feature").click();
    choose([rebasingRow("feature")]);
    expect(ticks()).toEqual([]);
  });

  it("selects all by a tri-state box, leaving out the rows that cannot be removed", () => {
    choose([
      row("merged", { merged: true }),
      row("idle", { inactive: true }),
      row("asking", { merged: true }, { refused: "its Tab is waiting for an answer" })
    ]);
    expect([all().checked, all().indeterminate]).toEqual([false, true]);
    expect(box("/wt/asking").disabled).toBe(true);
    expect(box("/wt/asking").checked).toBe(false);
    expect(dialog().textContent).toContain("its Tab is waiting for an answer");

    all().click();
    expect(ticks()).toEqual(["/wt/merged", "/wt/idle"]);
    expect([all().checked, all().indeterminate]).toEqual([true, false]);

    all().click();
    expect(ticks()).toEqual([]);
    expect(act("remove").disabled).toBe(true);
  });

  it("ticks every one suggested for a reason at once, leaving out what cannot be removed", () => {
    const says = (name: string) => reason(name).closest("label")!;
    choose([
      row("merged", { merged: true }),
      row("old", { inactive: true }),
      row("older", { inactive: true }),
      row("done-old", { merged: true, inactive: true }),
      row("asking", { inactive: true }, { refused: "its Tab is waiting for an answer" }),
      row("wip", {}, { suggested: false })
    ]);
    expect(ticks()).toEqual(["/wt/merged", "/wt/done-old"]);
    expect(says("inactive").textContent).toBe("idle (3)");
    expect(says("inactive").title).toBe("Select every idle");
    // Only what some of the rows are suggested for.
    expect(["prunable", "merged", "redundant", "inactive"].map((r) => says(r).hidden)).toEqual([
      true,
      false,
      true,
      false
    ]);
    expect([reason("inactive").checked, reason("inactive").indeterminate]).toEqual([false, true]);
    expect(reason("merged").checked).toBe(true);

    reason("inactive").click();
    expect(ticks()).toEqual(["/wt/merged", "/wt/old", "/wt/older", "/wt/done-old"]);
    expect(all().checked).toBe(true);

    reason("inactive").click();
    expect(ticks()).toEqual(["/wt/merged"]);
    expect([reason("merged").checked, reason("merged").indeterminate]).toEqual([false, true]);
  });

  it("keeps the user's ticks when the deep check adds rows, which open by the default rule", () => {
    choose([row("merged", { merged: true }), row("idle", { inactive: true })], {
      scan: "Checking 0/2"
    });
    box("/wt/merged").click();
    box("/wt/idle").click();
    expect(dialog().textContent).toContain("Checking 0/2");
    act("stopScan").click();
    expect(post.mock.calls).toEqual([[{ command: "sideViewWorktreeCleanupStopScan" }]]);

    choose([
      row("merged", { merged: true }),
      row("squashed", { redundant: true }),
      row("idle", { inactive: true })
    ]);
    expect(ticks()).toEqual(["/wt/squashed", "/wt/idle"]);
    expect(dialog().querySelector<HTMLElement>(".worktreeCleanupScan")!.hidden).toBe(true);
  });

  describe("when the deep check finds a row listed as idle squash merged", () => {
    const idle = (extra: Partial<WorktreeCleanupRow> = {}) => row("old", { inactive: true }, extra);
    const found = (extra: Partial<WorktreeCleanupRow> = {}) =>
      row("old", { inactive: true, redundant: true }, extra);

    it("ticks it, the user not having touched it", () => {
      choose([idle()], { scan: "Checking 0/1" });
      expect(ticks()).toEqual([]);
      choose([found()]);
      expect(ticks()).toEqual(["/wt/old"]);
      expect(act("remove").disabled).toBe(false);
    });

    it("leaves it as the user left it: unticked again, or by Select all", () => {
      choose([idle()]);
      box("/wt/old").click();
      box("/wt/old").click();
      choose([found()]);
      expect(ticks()).toEqual([]);

      opened++;
      choose([idle()]);
      all().click();
      all().click();
      choose([found()]);
      expect(ticks()).toEqual([]);
    });

    it("keeps it ticked when the user ticked it, whatever is found", () => {
      choose([idle()]);
      box("/wt/old").click();
      choose([found()]);
      expect(ticks()).toEqual(["/wt/old"]);
      choose([idle()]);
      expect(ticks()).toEqual(["/wt/old"]);
    });

    it("leaves it unticked when it could not be removed, then and once it can be", () => {
      const refused = { refused: "its Tab is waiting for an answer" };
      choose([idle(refused)]);
      choose([found(refused)]);
      expect(ticks()).toEqual([]);
      choose([found()]);
      expect(ticks()).toEqual([]);
    });
  });

  it("keeps a row the user unticked so while it has something to lose and after", () => {
    choose([row("feature", { merged: true })]);
    box("/wt/feature").click();
    choose([dirtyRow("feature")]);
    choose([row("feature", { merged: true })]);
    expect(ticks()).toEqual([]);
  });

  it("unticks a row that has only now come to have something to lose", () => {
    choose([row("feature", { merged: true })]);
    expect(ticks()).toEqual(["/wt/feature"]);
    choose([dirtyRow("feature")]);
    expect(ticks()).toEqual([]);
    box("/wt/feature").click();
    choose([dirtyRow("feature"), row("late", { inactive: true })]);
    expect(ticks()).toEqual(["/wt/feature"]);
  });

  it("leaves a row that could not be removed unticked once it can be: only the user ticks it", () => {
    const refused = { refused: "its Tab is waiting for an answer" };
    choose([row("a", { merged: true }), row("b", { merged: true }, refused)]);
    all().click();
    expect(ticks()).toEqual([]);

    choose([row("a", { merged: true }), row("b", { merged: true })]);
    expect(box("/wt/b").disabled).toBe(false);
    expect(ticks()).toEqual([]);
    expect(act("remove").disabled).toBe(true);

    // Ticked, then refused for a while: drawn unticked, and so it stays.
    box("/wt/b").click();
    choose([row("a", { merged: true }), row("b", { merged: true }, refused)]);
    choose([row("a", { merged: true }), row("b", { merged: true })]);
    expect(ticks()).toEqual([]);
    box("/wt/b").click();
    act("remove").click();
    expect(post.mock.calls).toEqual([
      [
        {
          command: "sideViewWorktreeCleanupRun",
          rows: [{ path: "/wt/b", force: false, loseAutostash: false, loseSubmodules: false }],
          deleteBranches: false
        }
      ]
    ]);
  });

  it("starts the ticks over in another dialog", () => {
    choose([row("merged", { merged: true })]);
    box("/wt/merged").click();
    opened++;
    choose([row("merged", { merged: true })]);
    expect(ticks()).toEqual(["/wt/merged"]);
  });

  it("has Delete branches off at first, and as it was last confirmed after", () => {
    choose([row("merged", { merged: true })]);
    expect(branches().checked).toBe(false);
    branches().click();
    act("remove").click();
    expect(post.mock.calls[0][0]).toMatchObject({ deleteBranches: true });

    opened++;
    choose([row("merged", { merged: true })]);
    expect(branches().checked).toBe(true);
  });

  it("closes on Cancel and on Escape, telling the host", () => {
    choose([row("merged", { merged: true })]);
    act("cancel").click();
    expect(dialog().open).toBe(false);
    opened++;
    choose([row("merged", { merged: true })]);
    dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    dialog().dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
    expect(dialog().open).toBe(false);
    expect(post.mock.calls).toEqual([
      [{ command: "sideViewWorktreeCleanupClose" }],
      [{ command: "sideViewWorktreeCleanupClose" }]
    ]);
  });
});

describe("while the batch runs", () => {
  it("shows how far each row is, and stops only on Cancel", () => {
    say({
      phase: "running",
      rows: [result("a", { kind: "removed" }), result("b", { kind: "running" })],
      stopping: false
    });
    expect(rowText("/wt/a")).toContain("removed");
    expect(rowText("/wt/b")).toContain("running");
    dialog().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    dialog().dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
    expect(dialog().open).toBe(true);
    expect(post).not.toHaveBeenCalled();

    act("stop").click();
    expect(post.mock.calls).toEqual([[{ command: "sideViewWorktreeCleanupStop" }]]);
    say({ phase: "running", rows: [result("b", { kind: "running" })], stopping: true });
    expect(act("stop").disabled).toBe(true);
    expect(dialog().textContent).toContain("Stopping");
  });

  it("fills a bar by the rows done with, whatever came of them, and stripes the one it is at", () => {
    const bar = () => dialog().querySelector<HTMLElement>('[role="progressbar"]')!;
    const parts = () =>
      Array.from(bar().children, (part) => [part.className, (part as HTMLElement).style.width]);
    say({
      phase: "running",
      rows: ["a", "b", "c", "d"].map((name) => result(name, { kind: "waiting" })),
      stopping: false
    });
    expect(parts()).toEqual([]);

    say({
      phase: "running",
      rows: [
        result("a", { kind: "removed" }),
        result("b", { kind: "running" }),
        result("c", { kind: "failed", reason: "git said no" }),
        result("d", { kind: "waiting" })
      ],
      stopping: false
    });
    expect(parts()).toEqual([
      ["progressBarDone", "50%"],
      ["progressBarRunning", "25%"]
    ]);
    expect(bar().getAttribute("aria-valuenow")).toBe("2");
    expect(bar().getAttribute("aria-valuemax")).toBe("4");
  });
});

describe("the summary", () => {
  const outcomes = [
    result("gone", { kind: "removed" }),
    result("left", { kind: "folderLeft", reason: "a file is in use" }),
    result("failed", { kind: "failed", reason: "git said no" }),
    result("detached", { kind: "removed" }, null),
    result("late", { kind: "notRun" })
  ];

  it("says what came of each row, and reveals a folder left behind", () => {
    say({ phase: "done", repo: "/main", rows: outcomes, notices: ["a notice"], branches: null });
    expect(rowText("/wt/failed")).toContain("git said no");
    expect(rowText("/wt/late")).toContain("not run");
    expect(dialog().textContent).toContain("a notice");
    expect(dialog().textContent).not.toContain("kept");
    act("reveal").click();
    expect(post.mock.calls).toEqual([
      [{ command: "sideViewWorktreeCleanupReveal", path: "/wt/left" }]
    ]);
    expect(deleteConfirmedBranches).not.toHaveBeenCalled();
  });

  it("deletes the removed worktrees' branches first, out of the graph's way, then says what came of every branch", () => {
    choose([row("gone", { merged: true })]);
    say({
      phase: "done",
      repo: "/main",
      rows: outcomes,
      notices: [],
      branches: ["gone", "left"]
    });
    expect(dialog().open).toBe(false);
    expect(deleteConfirmedBranches.mock.calls[0].slice(0, 2)).toEqual([["gone", "left"], "/main"]);

    endDelete!([
      { ref: "gone", status: null, notFullyMerged: false, checkedOutElsewhere: null },
      { ref: "left", status: "not fully merged", notFullyMerged: true, checkedOutElsewhere: null }
    ]);
    expect(dialog().open).toBe(true);
    expect(rowText("/wt/gone")).toContain("deleted gone");
    expect(rowText("/wt/left")).toContain("kept left: not fully merged");
    expect(rowText("/wt/failed")).toContain("kept failed: worktree stays");
    expect(rowText("/wt/late")).toContain("kept late: worktree stays");
    expect(rowText("/wt/detached")).not.toContain("kept");
  });

  it("says why a removed worktree's branch was kept when it is an exempt one", () => {
    say({ phase: "done", repo: "/main", rows: outcomes, notices: [], branches: ["left"] });
    endDelete!([{ ref: "left", status: null, notFullyMerged: false, checkedOutElsewhere: null }]);
    expect(rowText("/wt/gone")).toContain("kept gone: always kept");
    expect(rowText("/wt/failed")).toContain("kept failed: worktree stays");
  });

  it("says the branches were kept when the graph was busy with another batch", () => {
    say({
      phase: "done",
      repo: "/main",
      rows: [result("gone", { kind: "removed" })],
      notices: [],
      branches: ["gone"]
    });
    endDelete!(null);
    expect(rowText("/wt/gone")).toContain("kept gone: batch busy");
  });
});
