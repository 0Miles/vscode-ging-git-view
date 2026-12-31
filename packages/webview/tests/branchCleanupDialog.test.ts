import { beforeAll, describe, expect, it, vi } from "vitest";

import type * as GG from "@ging/shared/types";

import {
  DEFAULT_REPO,
  clickId,
  createVscodeMock,
  englishStrings,
  makeViewState,
  receive,
  setupHtml
} from "./setup";

const REPO = DEFAULT_REPO;
const L = englishStrings();

const viewState = makeViewState({ combineLocalAndRemoteBranchLabels: false });

const candidate = (ref: string, facts: Partial<GG.CleanupCandidateFacts>): GG.CleanupCandidate => ({
  ref,
  isRemote: ref.startsWith("remotes/"),
  facts: { merged: false, redundant: false, inactive: false, ...facts }
});

const payload = (candidates: GG.CleanupCandidate[]): GG.BranchCleanupPayload => ({
  candidates,
  defaultBranch: "main",
  defaultBranchDate: 1_700_000_000,
  remotesHidden: false,
  scannable: 3
});

function rowBoxes(): HTMLInputElement[] {
  const found: HTMLInputElement[] = [];
  document
    .querySelectorAll<HTMLInputElement>("#dialog .cleanupRow input")
    .forEach((box) => found.push(box));
  return found;
}

function dismissDialog() {
  document.getElementById("dialogDismiss")?.dispatchEvent(new MouseEvent("click"));
}

function notices(): string {
  return document.getElementById("cleanupNotices")!.textContent ?? "";
}

function groupToggle(isRemote: boolean): HTMLInputElement {
  return document.querySelector<HTMLInputElement>(
    `#dialog .cleanupGroupToggle[data-remote="${isRemote}"]`
  )!;
}

/** The checkbox of a group that ticks every row listed for `fact`. */
const factToggle = (isRemote: boolean, fact: string) =>
  document.querySelector<HTMLInputElement>(
    `#dialog .cleanupFactToggle[data-remote="${isRemote}"][data-fact="${fact}"]`
  );

const box = (ref: string) => rowBoxes().find((b) => b.dataset.ref === ref)!;
const scanLine = () => document.getElementById("cleanupScan")!;
const intro = () => document.getElementById("cleanupIntro")!.textContent;
const deleteButton = () => document.getElementById("dialogAction") as HTMLButtonElement;
const deleting = () =>
  Array.from(document.querySelectorAll<HTMLElement>("#dialog .batchProgressList li")).map((row) => [
    row.dataset.ref,
    row.querySelector(".batchProgressState")!.textContent
  ]);
const segments = () =>
  Array.from(document.querySelectorAll<HTMLElement>("#dialog .progressBar > *")).map((part) => [
    part.className,
    Math.round(Number.parseFloat(part.style.width))
  ]);

describe("the branch cleanup dialog delivered by the host", () => {
  let mock: ReturnType<typeof createVscodeMock>;

  const load = () => {
    receive({
      command: "loadBranches",
      token: 0,
      branches: ["main", "merged", "old", "remotes/origin/squashed"],
      head: "main",
      hard: true,
      isRepo: true,
      filter: []
    });
    receive({ command: "loadRemotes", remotes: ["origin"], pushDefault: null });
    receive({
      command: "loadCommits",
      token: 0,
      commits: [],
      head: null,
      moreCommitsAvailable: false,
      hard: true
    });
  };

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(viewState);
    await import("@ging/webview/main");
    load();
  });

  it("opens with the mainline-content rows ticked and the idle one not", () => {
    receive({
      command: "showBranchCleanup",
      repo: REPO,
      seq: 1,
      payload: payload([
        candidate("remotes/origin/squashed", { redundant: true }),
        candidate("merged", { merged: true }),
        candidate("old", { inactive: true })
      ])
    });

    expect(document.getElementById("dialog")!.classList.contains("active")).toBe(true);
    const state = Object.fromEntries(rowBoxes().map((b) => [b.dataset.ref, b.checked]));
    expect(state).toEqual({
      "remotes/origin/squashed": true,
      merged: true,
      old: false
    });
    // Remote rows are shown by their display ref, never the canonical one.
    expect(document.getElementById("dialog")!.textContent).toContain("origin/squashed");
  });

  it("deletes exactly the ticked branches, through the shared batch request", () => {
    // The dialog's own confirmation is the only one (ADR-0017): confirming goes
    // straight into the same `deleteBranches` request the side-view's batch
    // delete uses, with no second dialog in between.
    rowBoxes()
      .find((b) => b.dataset.ref === "merged")!
      .click();
    mock.clearMessages();
    clickId("dialogAction");

    expect(mock.sentMessages.find((m) => m.command === "deleteBranches")).toMatchObject({
      repo: REPO,
      refs: ["remotes/origin/squashed"],
      forceDelete: false
    });
    dismissDialog();
    // Answered, so that no batch is left in flight.
    receive({ command: "deleteBranches", results: [] });
    load();
  });

  it("warns about the force round for any ticked local branch git may refuse", () => {
    // `merged` is the only fact carrying git's `branch -d` guarantee, so the
    // warning tracks its absence — an idle branch that was never merged is
    // refused just as surely as a redundant one.
    receive({
      command: "showBranchCleanup",
      repo: REPO,
      seq: 2,
      payload: payload([
        candidate("merged", { merged: true }),
        candidate("old", { inactive: true })
      ])
    });
    // Only the guaranteed-safe row is ticked to begin with.
    expect(notices()).not.toContain("force");

    rowBoxes()
      .find((b) => b.dataset.ref === "old")!
      .click();
    expect(notices()).toContain("force");
    dismissDialog();
  });

  it("offers one delete option only — never an implied remote delete", () => {
    // A remote is deleted by ticking its own row, so "also delete on remotes"
    // would be a second, invisible route to the same refs.
    receive({
      command: "showBranchCleanup",
      repo: REPO,
      seq: 3,
      payload: payload([
        candidate("remotes/origin/squashed", { redundant: true }),
        candidate("merged", { merged: true })
      ])
    });
    expect(document.getElementById("dialogInput0")).not.toBeNull();
    expect(document.getElementById("dialogInput1")).toBeNull();
    dismissDialog();
  });

  it("selects and clears a whole group from its heading", () => {
    receive({
      command: "showBranchCleanup",
      repo: REPO,
      seq: 4,
      payload: payload([
        candidate("remotes/origin/squashed", { redundant: true }),
        candidate("remotes/origin/idle", { inactive: true }),
        candidate("merged", { merged: true })
      ])
    });

    // Two of the three remote rows' states differ, so the heading is neither.
    expect(groupToggle(true).checked).toBe(false);
    expect(groupToggle(true).indeterminate).toBe(true);
    // The local group is fully ticked by the default rule.
    expect(groupToggle(false).checked).toBe(true);
    expect(groupToggle(false).indeterminate).toBe(false);

    // Clicking an indeterminate heading ticks the group, and leaves the other
    // group alone.
    groupToggle(true).click();
    const ticked = () =>
      rowBoxes()
        .filter((b) => b.checked)
        .map((b) => b.dataset.ref);
    expect(ticked()).toEqual(["remotes/origin/squashed", "remotes/origin/idle", "merged"]);
    expect(groupToggle(true).indeterminate).toBe(false);

    // And clearing it takes only its own rows away.
    groupToggle(true).click();
    expect(ticked()).toEqual(["merged"]);
    expect(groupToggle(true).checked).toBe(false);
    expect(groupToggle(false).checked).toBe(true);
    dismissDialog();
  });

  it("ticks every idle branch of a group at once, never the other group's", () => {
    receive({
      command: "showBranchCleanup",
      repo: REPO,
      seq: 5,
      payload: payload([
        candidate("remotes/origin/idle", { inactive: true }),
        candidate("remotes/origin/squashed", { redundant: true }),
        candidate("merged", { merged: true }),
        candidate("old", { inactive: true }),
        candidate("older", { inactive: true })
      ])
    });
    const ticked = () =>
      rowBoxes()
        .filter((b) => b.checked)
        .map((b) => b.dataset.ref);
    // None idle is ticked to begin with (ADR-0015).
    expect(ticked()).toEqual(["remotes/origin/squashed", "merged"]);
    expect(factToggle(false, "inactive")!.closest("label")!.textContent).toContain("(2)");
    expect(factToggle(false, "redundant")).toBeNull();

    factToggle(false, "inactive")!.click();
    expect(ticked()).toEqual(["remotes/origin/squashed", "merged", "old", "older"]);
    expect(factToggle(false, "inactive")!.checked).toBe(true);
    expect(groupToggle(false).checked).toBe(true);
    expect(factToggle(true, "inactive")!.checked).toBe(false);
    // git may refuse to delete those, which is said at once.
    expect(notices()).toContain("force");

    // One taken out by hand: neither, and the next click ticks them all again.
    rowBoxes()
      .find((b) => b.dataset.ref === "old")!
      .click();
    expect(factToggle(false, "inactive")!.indeterminate).toBe(true);
    factToggle(false, "inactive")!.click();
    factToggle(false, "inactive")!.click();
    expect(ticked()).toEqual(["remotes/origin/squashed", "merged"]);
    dismissDialog();
  });

  it("offers its tools as real buttons, which Tab reaches and Enter does not confirm through", () => {
    // They were `div.roundedBtn`s, which Tab never stopped on, so a keyboard
    // user could neither rescan nor refetch. As `<button>`s they are Tab stops,
    // and Enter on one is the button's own press (#141's OWNS_ENTER) rather
    // than the dialog's "Delete Branches".
    receive({
      command: "showBranchCleanup",
      repo: REPO,
      seq: 6,
      payload: payload([candidate("merged", { merged: true })])
    });
    const tools = ["cleanupScanStop", "cleanupRefetch"].map((id) => document.getElementById(id)!);
    for (const tool of tools) {
      expect(tool.tagName, tool.id).toBe("BUTTON");
      expect(tool.getAttribute("type"), tool.id).toBe("button");
    }

    const visited: string[] = [];
    for (let i = 0; i < 12; i++) {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
      );
      visited.push(document.activeElement!.id);
    }
    expect(visited).toEqual(expect.arrayContaining(["cleanupScanStop", "cleanupRefetch"]));

    tools[1].focus();
    mock.clearMessages();
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    tools[1].dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(mock.sentMessages.filter((m) => m.command === "deleteBranches")).toEqual([]);
    dismissDialog();
  });

  const open = (seq: number, sent: GG.BranchCleanupPayload) => {
    mock.clearMessages();
    receive({ command: "showBranchCleanup", repo: REPO, seq, payload: sent });
  };
  const scanTokens = () => mock.sentOf("branchCleanupScan").map(({ token }) => token);

  it("deep-checks by itself, beside a list that stays in use", () => {
    open(
      7,
      payload([
        candidate("merged", { merged: true }),
        candidate("old", { inactive: true }),
        candidate("left", { inactive: true }),
        candidate("squashed", { inactive: true })
      ])
    );
    const [token] = scanTokens();
    expect(token).toBeDefined();
    expect(scanLine().hidden).toBe(false);
    expect(scanLine().textContent).toContain(
      L.cleanupScanning.replace("{0}", "0").replace("{1}", "3")
    );

    // Everything the user does meanwhile stands: the ticks, the option below
    // the list, and where the focus is.
    box("merged").click();
    box("left").click();
    box("left").click();
    const force = document.getElementById("dialogInput0") as HTMLInputElement;
    force.click();
    box("old").focus();
    receive({ command: "branchCleanupScanProgress", token, done: 2, total: 3 });
    expect(scanLine().textContent).toContain(
      L.cleanupScanning.replace("{0}", "2").replace("{1}", "3")
    );
    receive({
      command: "branchCleanupScan",
      token,
      cancelled: false,
      payload: payload([
        candidate("merged", { merged: true }),
        candidate("old", { inactive: true }),
        candidate("left", { inactive: true, redundant: true }),
        candidate("squashed", { inactive: true, redundant: true }),
        candidate("new", { redundant: true })
      ])
    });

    expect(scanLine().hidden).toBe(true);
    expect(rowBoxes().map((b) => [b.dataset.ref, b.checked])).toEqual([
      ["merged", false],
      ["old", false],
      // Found to have nothing unmerged, but the user had left it unticked.
      ["left", false],
      ["squashed", true],
      ["new", true]
    ]);
    expect(force.isConnected).toBe(true);
    expect(force.checked).toBe(true);
    expect(document.activeElement).toBe(box("old"));
    // The check is over: closing has nothing to call off.
    dismissDialog();
    expect(mock.sentOf("branchCleanupScanCancel")).toEqual([]);
  });

  it("keeps the dialog when the check is stopped, with what it found", () => {
    open(8, payload([candidate("old", { inactive: true })]));
    const [token] = scanTokens();
    const stop = document.getElementById("cleanupScanStop")!;
    stop.focus();
    stop.click();
    expect(mock.sentOf("branchCleanupScanCancel")).toHaveLength(1);
    receive({
      command: "branchCleanupScan",
      token,
      cancelled: true,
      payload: payload([
        candidate("old", { inactive: true }),
        candidate("squashed", { redundant: true })
      ])
    });
    expect(rowBoxes().map((b) => b.dataset.ref)).toEqual(["old", "squashed"]);
    expect(notices()).toContain(L.cleanupScanCancelled);
    // Stop is gone: the focus is not lost out of the dialog with it.
    expect(document.activeElement).toBe(document.getElementById("dialog"));
    // Stopped by the user, so not started again.
    expect(scanTokens()).toEqual([token]);
    dismissDialog();
  });

  it("says when the check failed, the list left as it was", () => {
    open(9, payload([candidate("merged", { merged: true })]));
    receive({
      command: "branchCleanupScan",
      token: scanTokens()[0],
      cancelled: false,
      payload: null
    });
    expect(scanLine().hidden).toBe(true);
    expect(notices()).toContain(L.cleanupScanFailed);
    expect(box("merged").checked).toBe(true);
    dismissDialog();
  });

  it("opens with nothing listed while the check may still find some", () => {
    open(10, payload([]));
    expect(intro()).toBe(L.cleanupNoneYet);
    expect(deleteButton().disabled).toBe(true);
    receive({
      command: "branchCleanupScan",
      token: scanTokens()[0],
      cancelled: false,
      payload: payload([])
    });
    expect(intro()).toBe(L.cleanupNone);
    dismissDialog();
  });

  it("does not check when there is nothing left to judge", () => {
    open(11, { ...payload([candidate("merged", { merged: true })]), scannable: 0 });
    expect(scanTokens()).toEqual([]);
    expect(scanLine().hidden).toBe(true);
    dismissDialog();
  });

  it("cannot be confirmed with nothing ticked", () => {
    open(12, payload([candidate("merged", { merged: true })]));
    expect(deleteButton().disabled).toBe(false);
    box("merged").click();
    expect(deleteButton().disabled).toBe(true);
    // Its own click, as Enter in the dialog presses it.
    deleteButton().click();
    expect(rowBoxes()).toHaveLength(1);
    expect(mock.sentOf("deleteBranches")).toEqual([]);
    dismissDialog();
  });

  it("says how many days a branch has been idle, and since when in its tooltip", () => {
    const daysAgo = Math.floor(Date.now() / 1000) - 95 * 86_400;
    open(
      13,
      payload([
        { ...candidate("old", { inactive: true }), lastActivitySec: daysAgo },
        candidate("undated", { inactive: true })
      ])
    );
    const chips = Array.from(document.querySelectorAll<HTMLElement>("#dialog .cleanupFact"));
    expect(chips.map((chip) => chip.textContent)).toEqual([
      L.cleanupIdleDays.replace("{0}", "95"),
      L.cleanupFactInactive
    ]);
    expect(chips.map((chip) => chip.title !== "")).toEqual([true, false]);
    dismissDialog();
  });

  it("shows how far the deletion is, branch by branch", () => {
    open(
      14,
      payload([
        candidate("remotes/origin/squashed", { redundant: true }),
        candidate("merged", { merged: true }),
        candidate("old", { redundant: true })
      ])
    );
    clickId("dialogAction");
    // The deep check is called off: its dialog is done with.
    expect(mock.sentOf("branchCleanupScanCancel")).toHaveLength(1);

    expect(deleting()).toEqual([
      ["merged", L.deleteStateWaiting],
      ["old", L.deleteStateWaiting],
      ["remotes/origin/squashed", L.deleteStateWaiting]
    ]);
    expect(segments()).toEqual([]);

    const says = (ref: string, state: "running" | "done" | "failed") =>
      receive({ command: "deleteBranchesProgress", ref, state });
    says("merged", "running");
    expect(segments()).toEqual([["progressBarRunning", 33]]);
    says("merged", "done");
    says("old", "running");
    says("old", "failed");
    says("remotes/origin/squashed", "running");
    expect(deleting()).toEqual([
      ["merged", L.deleteStateDone],
      ["old", L.deleteStateFailed],
      ["remotes/origin/squashed", L.deleteStateRunning]
    ]);
    expect(segments()).toEqual([
      ["progressBarDone", 67],
      ["progressBarRunning", 33]
    ]);

    // Closed, it stays closed: the deletion goes on without it.
    dismissDialog();
    says("remotes/origin/squashed", "done");
    expect(document.getElementById("dialog")!.classList.contains("active")).toBe(false);
    receive({
      command: "deleteBranches",
      results: ["merged", "old", "remotes/origin/squashed"].map((ref) => ({
        ref,
        status: null,
        notFullyMerged: false,
        checkedOutElsewhere: null
      }))
    });
  });

  it("ignores a duplicate delivery of the same seq", () => {
    // The host posts over two paths to survive a panel that is still loading, so
    // the cleanup message shares the ref actions' dedupe (ADR-0017).
    receive({
      command: "showBranchCleanup",
      repo: REPO,
      seq: 1,
      payload: payload([candidate("merged", { merged: true })])
    });
    expect(document.getElementById("dialog")!.classList.contains("active")).toBe(false);
  });
});
