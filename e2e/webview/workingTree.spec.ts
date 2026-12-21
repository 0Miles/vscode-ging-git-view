import { expect, type Page, test } from "@playwright/test";

import {
  DESKTOP_SCROLLBAR,
  DRAWS_SCROLLBARS,
  harnessPage,
  hostSays,
  pageErrors,
  posted,
  scrollbarsOf
} from "./harness";

// The working tree panel of the desktop entry (#403), in a real browser: the
// side views' Changes view, first in their column as VS Code's Changes view
// heads its Source Control side bar, beside the graph rather than over it.
// The host's half is played here, by posting its messages to the page as the
// desktop preload does.

const STRINGS = {
  title: "Changes",
  refresh: "Refresh",
  message: "Commit message",
  commit: "Commit",
  staged: "Staged Changes",
  unstaged: "Changes",
  conflicted: "Merge Conflicts",
  stage: "Stage",
  stageAll: "Stage All",
  unstage: "Unstage",
  unstageAll: "Unstage All",
  clean: "No changes.",
  changes: {
    added: "Added",
    modified: "Modified",
    deleted: "Deleted",
    renamed: "Renamed",
    copied: "Copied",
    typeChanged: "Type changed",
    untracked: "Untracked",
    conflicted: "Conflicted"
  },
  amend: "Amend last commit",
  amendCommit: "Amend Commit",
  signOff: "Sign off",
  signOffDetail: "Add a Signed-off-by line.",
  cannotAmend: {
    unborn: "No commit yet.",
    merge: "A merge is in progress.",
    rebase: "A rebase is in progress.",
    cherrypick: "A cherry-pick is in progress.",
    revert: "A revert is in progress."
  },
  amendPushed: "The last commit is already on {0}. Amend it anyway?",
  amendPushedConfirm: "Amend",
  identityUnknown: "Git does not know who you are.",
  openConflict: "Open to Resolve",
  openInMergeEditor: "Open in Merge Editor",
  openInMergeTool: "Open in Merge Tool",
  markResolved: "Mark Resolved",
  inProgress: "{0} in progress",
  operations: { merge: "Merge", rebase: "Rebase", cherrypick: "Cherry-pick", revert: "Revert" },
  continue: "Continue",
  abort: "Abort",
  openFile: "Open File",
  discard: "Discard Changes",
  discardAll: "Discard All Changes",
  discardOne: "Discard the changes in {0}?",
  deleteOne: "Delete {0}?",
  discardMany: "Discard the changes in {0} files?",
  discardManyUntracked: "{0} of them are untracked.",
  discardConfirm: "Discard",
  deleteConfirm: "Delete",
  viewAsTree: "View as Tree",
  viewAsList: "View as List"
};

const LONG = "a-file-name-long-enough-to-run-well-past-the-width-of-the-panel-it-is-listed-in.ts";

const HEAD_MESSAGE = "The last commit";
const STATUS = {
  branch: "main",
  staged: [{ path: "src/staged.ts", change: "modified" }],
  unstaged: [{ path: `deep/folder/${LONG}`, change: "untracked" }],
  conflicted: []
};

/** The host's answer to `request`, as the desktop host sends it. */
const answer = (request: string, more: Record<string, unknown> = {}) => ({
  command: "workingTreeStatus",
  request,
  status: STATUS,
  amend: { possible: true, message: HEAD_MESSAGE },
  error: null,
  strings: STRINGS,
  ...more
});

let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = pageErrors(page);
  await page.goto(harnessPage("desktop"));
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(3);
  await hostSays(page, { command: "workingTreeShow" });
  await hostSays(page, answer("workingTreeLoad"));
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("the panel is the column's first view, as wide as the column, and the graph keeps the rest of the window", async ({
  page
}) => {
  const viewport = page.viewportSize()!;
  const column = (await page.locator("#sideViews").boundingBox())!;
  const panel = (await page.locator("#changesView").boundingBox())!;
  expect(panel.x).toBe(column.x);
  expect(panel.y).toBe(0);
  // Within the column's border.
  expect(panel.width).toBeGreaterThan(column.width - 2);
  expect(panel.width).toBeLessThanOrEqual(column.width);
  await expect(page.locator("#changesView .sideViewTitleText")).toHaveText("Changes");

  // The column's other views under it.
  const branches = (await page.locator("#branchesView").boundingBox())!;
  expect(branches.y).toBeGreaterThanOrEqual(panel.y + panel.height);

  // The graph starts where the column ends, and runs to the window's edge.
  const table = (await page.locator("#commitTable").boundingBox())!;
  expect(table.x).toBeGreaterThanOrEqual(column.x + column.width);
  expect(table.x + table.width).toBeGreaterThan(viewport.width - 40);
});

test("a long name is cut short, and its row's buttons stay in the panel", async ({ page }) => {
  const row = page.locator('.wtFile[data-area="unstaged"]');
  await row.hover();
  const panel = (await page.locator("#changesView").boundingBox())!;
  const names = ["Open File", "Discard Changes", "Stage"];
  await Promise.all(names.map((name) => expect(row.getByRole("button", { name })).toBeVisible()));
  const boxes = await Promise.all(
    names.map((name) => row.getByRole("button", { name }).boundingBox())
  );
  for (const box of boxes) expect(box!.x + box!.width).toBeLessThanOrEqual(panel.x + panel.width);
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("as a tree, a deep folder's row and its buttons stay in the panel, its icons drawn", async ({
  page
}) => {
  await page
    .locator("#changesView .sideViewActions")
    .getByRole("button", { name: "View as Tree" })
    .click();
  // `deep/folder`, compacted into one row.
  const folder = page.locator('.wtFolder[data-area="unstaged"]');
  await expect(folder).toHaveCount(1);
  await expect(folder.locator(".wtName")).toHaveText("deep/folder");
  await folder.hover();
  const panel = (await page.locator("#changesView").boundingBox())!;
  const boxes = await Promise.all(
    ["Discard Changes", "Stage"].map((name) => folder.getByRole("button", { name }).boundingBox())
  );
  for (const box of boxes) expect(box!.x + box!.width).toBeLessThanOrEqual(panel.x + panel.width);
  // The masked icons have a size and the row's colour to fill them.
  const icon = await folder.locator(".wtFolderIcon .wtIcon").evaluate((el) => {
    const style = globalThis.getComputedStyle(el);
    return {
      width: el.getBoundingClientRect().width,
      mask: style.maskImage || style.webkitMaskImage
    };
  });
  expect(icon.width).toBeGreaterThan(0);
  expect(icon.mask).toContain("data:image/svg+xml");

  // Collapsed, its file is not drawn.
  await folder.click();
  await expect(page.locator('.wtFile[data-area="unstaged"]')).toHaveCount(0);
});

test("a pushed commit's amend is asked in the graph's own dialog, the panel out of reach behind it", async ({
  page
}) => {
  const panel = page.locator("#changesView");
  const column = page.locator("#sideViews");
  const commit = panel.locator("#wtCommitButton");
  const dialog = page.locator("#dialog.active");
  /** The panel's commit requests, as the page sent them to the host. */
  const commitsSent = () => posted(page, "workingTreeCommit");

  await panel.getByLabel("Amend last commit").check();
  await expect(panel.locator("textarea")).toHaveValue(HEAD_MESSAGE);
  await expect(commit).toHaveText("Amend Commit");
  await commit.click();
  await hostSays(
    page,
    answer("workingTreeCommit", {
      refused: { kind: "pushed", head: "c0ffee", remoteBranches: ["origin/main"] }
    })
  );

  // The graph's dialog, over the page: the panel is behind it, out of reach.
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("The last commit is already on origin/main.");
  await expect(dialog.locator("b")).toHaveText("origin/main");
  await expect(column).toHaveAttribute("inert", "");

  // Walked away from: nothing more asked of the host, the keyboard back on
  // the button that asked.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(column).not.toHaveAttribute("inert", "");
  await expect(commit).toBeFocused();
  expect(await commitsSent()).toEqual([
    { command: "workingTreeCommit", message: HEAD_MESSAGE, amend: true }
  ]);

  // Said yes to: asked again, now to rewrite it.
  await commit.click();
  await hostSays(
    page,
    answer("workingTreeCommit", {
      refused: { kind: "pushed", head: "c0ffee", remoteBranches: ["origin/main"] }
    })
  );
  await dialog.locator("#dialogAction").click();
  await expect(dialog).toHaveCount(0);
  expect((await commitsSent()).at(-1)).toEqual({
    command: "workingTreeCommit",
    message: HEAD_MESSAGE,
    amend: true,
    rewritePushed: "c0ffee"
  });
});

test("a conflict's two buttons, and the operation's, stay in the panel beside a long name (#410)", async ({
  page
}) => {
  await hostSays(page, {
    command: "workingTreeStatus",
    request: "workingTreeLoad",
    status: {
      branch: "main",
      staged: [],
      unstaged: [],
      conflicted: [{ path: `deep/folder/${LONG}`, change: "conflicted" }],
      operation: "cherrypick"
    },
    error: null,
    strings: { ...STRINGS, inProgress: `{0} in progress, ${LONG}` }
  });
  const panel = (await page.locator("#changesView").boundingBox())!;
  const inPanel = async (selector: ReturnType<Page["locator"]>) => {
    await expect(selector).toBeVisible();
    const box = (await selector.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(panel.x);
    expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
  };

  const row = page.locator('.wtFile[data-area="conflicted"]');
  await row.hover();
  await inPanel(row.getByRole("button", { name: "Open to Resolve" }));
  await inPanel(row.getByRole("button", { name: "Mark Resolved" }));
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  const operation = page.locator("#changesView .wtOperation");
  await inPanel(operation.getByRole("button", { name: "Continue" }));
  await inPanel(operation.getByRole("button", { name: "Abort" }));
  expect(await operation.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("collapsed by its heading's chevron, it gives its height to the views under it", async ({
  page
}) => {
  const before = (await page.locator("#branchesView").boundingBox())!;
  await page.locator("#changesView .sideViewTitle").click();

  await expect(page.locator("#changesView .sideViewBody")).toBeHidden();
  const after = (await page.locator("#branchesView").boundingBox())!;
  expect(after.y).toBeLessThan(before.y);
});

test(
  "a list of changes longer than the view scrolls on the desktop's thin scrollbar (#500)",
  DRAWS_SCROLLBARS,
  async ({ page }) => {
    const unstaged = Array.from({ length: 80 }, (_, n) => ({
      path: `src/file${n}.ts`,
      change: "modified"
    }));
    await hostSays(page, answer("workingTreeLoad", { status: { ...STATUS, unstaged } }));
    await expect(page.locator('#changesView .wtFile[data-area="unstaged"]')).toHaveCount(80);
    // Half the column at most: the view's body scrolls, its message box with
    // its lists, as VS Code's does.
    const lists = page.locator("#changesView .sideViewBody");
    expect(await lists.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    expect(await scrollbarsOf(lists)).toEqual({ foot: 0, side: DESKTOP_SCROLLBAR });
  }
);
