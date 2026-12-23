import { expect, type Page, test } from "@playwright/test";

import { harnessPage, hostSays, pageErrors, posted } from "./harness";

// The worktree cleanup dialog (#759) in a real browser: what jsdom lays out
// and focuses nothing of. Its list gives way to the window while its buttons
// stay in reach, and it steps aside for the graph's dialogs while the branches
// are deleted. The host's half is played here, as in hostPrompt.spec.ts.

const STRINGS = {
  title: "Clean Up Worktrees",
  selectAll: "Select all",
  stopScan: "Stop",
  notes: [
    "Files Git ignores are deleted too.",
    "Junctions and symlinks to folders are taken out first; what they point to is left as it is.",
    "If the current worktree is removed, this Tab goes back to the main worktree first.",
    "A worktree open in another Tab has that Tab closed first."
  ],
  deleteBranches: "Also delete the branches of the worktrees removed",
  remove: "Remove Selected",
  cancel: "Cancel",
  running: "Removing the selected worktrees…",
  stopping: "Stopping once the current worktree is done…",
  done: "Cleanup finished.",
  close: "Close",
  reveal: "Reveal in File Explorer",
  outcomes: {
    waiting: "Waiting",
    running: "Removing…",
    removed: "Removed",
    folderLeft: "Removed, folder left",
    failed: "Failed",
    skipped: "Skipped",
    notRun: "Not run"
  },
  branchDeleted: "Branch {0} deleted",
  branchKept: "Branch {0} kept: {1}",
  worktreeStays: "its worktree was not removed",
  batchBusy: "another batch of branches is still running"
};

const says = (page: Page, view: Record<string, unknown>) =>
  hostSays(page, { command: "sideViewWorktreeCleanup", view, strings: STRINGS });

const name = (n: number) => ({ path: `/repos/alpha-${n}`, label: `alpha-${n}`, at: `topic/${n}` });
const row = (n: number, extra: Record<string, unknown> = {}) => ({
  ...name(n),
  candidate: {
    path: `/repos/alpha-${n}`,
    branch: `topic/${n}`,
    head: "0123456789abcdef0123456789abcdef01234567",
    facts: { merged: true, redundant: false, inactive: false },
    changes: "clean",
    inProgress: null,
    submodules: false
  },
  facts: ["Merged"],
  marks: [],
  loss: null,
  refused: null,
  ...extra
});
const choosing = (rows: unknown[], scan: string | null = null) => ({
  phase: "choosing",
  dialog: 1,
  rows,
  intro: `${rows.length} worktree(s) are suggested for cleanup. Select the ones to remove.`,
  notices: [],
  scan
});

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = pageErrors(page);
  await page.goto(harnessPage("desktop"));
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(3);
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("a long list scrolls in the dialog, its buttons staying in the window", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 520 });
  const rows = Array.from({ length: 30 }, (_, n) => row(n));
  await says(page, choosing(rows, "Checking for squash-merged branches (0 of 4)…"));
  const dialog = page.locator("#worktreeCleanup");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Remove Selected" })).toBeInViewport({
    ratio: 1
  });
  await expect(dialog.locator("h2")).toBeInViewport({ ratio: 1 });
  expect(
    await dialog
      .locator(".worktreeCleanupList")
      .evaluate((list) => list.scrollHeight > list.clientHeight && list.clientHeight > 60)
  ).toBe(true);

  // Tab stays in it, and progress leaves the focus where it was.
  await dialog.locator('input[data-path="/repos/alpha-1"]').focus();
  await says(page, choosing(rows, "Checking for squash-merged branches (1 of 4)…"));
  await says(page, choosing([...rows, row(30)]));
  await expect(dialog.locator('input[data-path="/repos/alpha-1"]')).toBeFocused();
});

test("Escape closes the dialog, and not a dialog of the graph's", async ({ page }) => {
  await says(page, choosing([row(1)]));
  await page.keyboard.press("Escape");
  await expect(page.locator("#worktreeCleanup")).toBeHidden();
  expect(await posted(page, "sideViewWorktreeCleanupClose")).toHaveLength(1);
});

test("the graph's force round is asked with the dialog out of its way, which then sums up", async ({
  page
}) => {
  await says(page, choosing([row(1), row(2)]));
  await says(page, {
    phase: "done",
    repo: "/repos/alpha",
    rows: [
      { ...name(1), branch: "topic/1", outcome: { kind: "removed" } },
      { ...name(2), branch: "topic/2", outcome: { kind: "failed", reason: "Permission denied" } }
    ],
    notices: [],
    branches: ["topic/1"]
  });
  const dialog = page.locator("#worktreeCleanup");
  await expect(dialog).toBeHidden();
  expect(await posted(page, "deleteBranches")).toEqual([
    {
      command: "deleteBranches",
      repo: "/repos/alpha",
      refs: ["topic/1"],
      forceDelete: false,
      deleteOnRemotes: false
    }
  ]);
  await hostSays(page, {
    command: "deleteBranches",
    results: [
      {
        ref: "topic/1",
        status: "not fully merged",
        notFullyMerged: true,
        checkedOutElsewhere: null
      }
    ]
  });
  await page.locator("#dialogAction").click();
  await hostSays(page, {
    command: "deleteBranches",
    results: [{ ref: "topic/1", status: null, notFullyMerged: false, checkedOutElsewhere: null }]
  });

  await expect(dialog).toBeVisible();
  await expect(page.locator("#dialog")).toBeHidden();
  await expect(dialog).toContainText("Branch topic/1 deleted");
  await expect(dialog).toContainText("Branch topic/2 kept: its worktree was not removed");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
});
