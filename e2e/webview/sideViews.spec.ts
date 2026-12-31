import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  DESKTOP_SCROLLBAR,
  DRAWS_SCROLLBARS,
  harnessPage,
  harnessRepo,
  hostSays,
  pageErrors,
  posted,
  scrollbarsOf,
  sideViewWidth
} from "./harness";

// The desktop side views' column (#399) in a real browser: the region ADR-0031
// drew for it — the window's left edge, full height, fixed, owning `body`'s
// `padding-left` — and the graph's two window-wide things giving up its width
// on their left; and the Stash view (#400) sharing the column's height with
// the other two. jsdom lays nothing out, so this is where that is held. The
// host's half is played here, as in hostPrompt.spec.ts.

const leaf = (branch: string, isHead = false) => ({
  type: "leaf",
  branch,
  name: branch,
  isHead,
  isRemote: false,
  isMerged: false,
  isInactive: false,
  isHidable: false,
  isCleanupCandidate: false
});

/** The side views' words: each its own key, which is all the layout needs. */
const STRINGS = Object.fromEntries(
  [
    "branches",
    "remotes",
    "groupRemote",
    "groupLocal",
    "noBranches",
    "noRemotes",
    "more",
    "showAll",
    "refresh",
    "showRemoteBranches",
    "hideRemoteBranches",
    "collapseAll",
    "addRemote",
    "stashes",
    "noStashes",
    "search",
    "resize",
    "addWorktree",
    "cleanUpWorktrees",
    "worktrees",
    "prunable"
  ].map((key) => [key, key])
);

/** `count` stashes, newest first, as the host lists them (SideViewStash). */
const stashList = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    id: `stash${n}`,
    selector: `stash@{${n}}`,
    message: `On master: work ${n}`,
    tooltip: `stash@{${n}}`
  }));

/** A side-view state (SideViewStateMessage in
 *  packages/webview/src/desktop/sideViews/protocol.ts), on the repository and
 *  with the menu settings the harness's graph has. */
function sideViewState(page: Page, filter: string[] = [], stashes = stashList(0)) {
  return page.evaluate(
    ({ roots, branchFilter, strings, stashRows }) => {
      const { viewState } = globalThis as unknown as {
        viewState: { lastActiveRepo: string; contextMenuActionsVisibility: unknown };
      };
      return {
        command: "sideViewState",
        repo: viewState.lastActiveRepo,
        filterSeq: 0,
        branches: {
          roots,
          rows: {},
          filter: branchFilter,
          toggles: {
            showRemoteBranches: true,
            showInactiveBranches: true,
            showMergedBranches: true
          }
        },
        remotes: [],
        stashes: stashRows,
        cmv: viewState.contextMenuActionsVisibility,
        strings
      };
    },
    {
      roots: [leaf("master", true), leaf("develop")],
      branchFilter: filter,
      strings: STRINGS,
      stashRows: stashes
    }
  );
}

let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = pageErrors(page);
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.goto(harnessPage("desktop"));
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(3);
  // The page said it listens, so the host may send the views' state.
  expect(await posted(page, "sideViewReady")).toHaveLength(1);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("the side views are a fixed column down the window's left edge, and the graph starts past it", async ({
  page
}) => {
  await hostSays(page, await sideViewState(page));
  const column = page.locator("#sideViews");
  await expect(column.locator('[data-ref="develop"]')).toBeVisible();

  const box = (await column.boundingBox())!;
  const width = await sideViewWidth(page);
  expect(width).toBeGreaterThan(0);
  expect(box).toEqual({ x: 0, y: 0, width, height: 700 });
  expect(await column.evaluate((el) => globalThis.getComputedStyle(el).position)).toBe("fixed");

  // `body` gives the column its width; the graph and its frozen header begin
  // where the column ends.
  expect(
    await page.evaluate(() => globalThis.getComputedStyle(globalThis.document.body).paddingLeft)
  ).toBe(`${width}px`);
  expect((await page.locator("#controls").boundingBox())!.x).toBe(width);
  expect((await page.locator("#commitTable").boundingBox())!.x).toBeGreaterThanOrEqual(width);

  // Scrolling the graph leaves the column where it is: the graph keeps the
  // document's scroll.
  await page.evaluate(() => {
    globalThis.document.body.style.minHeight = "3000px";
    globalThis.scrollTo(0, 500);
  });
  expect((await column.boundingBox())!.y).toBe(0);
});

test("the docked Commit Details View and the scroll shadow give up the column's width on their left", async ({
  page
}) => {
  const width = await sideViewWidth(page);
  // The two as the graph shows them: classes it sets, read through the
  // stylesheets the page has.
  const edges = await page.evaluate(() => {
    const { document } = globalThis;
    const docked = document.createElement("div");
    docked.id = "commitDetails";
    docked.className = "docked";
    document.body.appendChild(docked);
    const shadow = document.getElementById("scrollShadow")!;
    shadow.classList.add("active");
    return [docked, shadow].map((el) => {
      const { left, right } = el.getBoundingClientRect();
      return { left, right };
    });
  });
  expect(edges).toEqual([
    { left: width, right: 1200 },
    { left: width, right: 1200 }
  ]);
});

/** Where the docked Commit Details View and the scroll shadow sit, as the
 *  graph shows them: classes it sets, read through the page's stylesheets. */
function windowWideEdges(page: Page) {
  return page.evaluate(() => {
    const { document } = globalThis;
    let docked = document.getElementById("commitDetails");
    if (docked === null) {
      docked = document.createElement("div");
      docked.id = "commitDetails";
      docked.className = "docked";
      document.body.appendChild(docked);
    }
    const shadow = document.getElementById("scrollShadow")!;
    shadow.classList.add("active");
    return [docked, shadow].map((el) => {
      const { left, right } = el.getBoundingClientRect();
      return { left, right };
    });
  });
}

/** `body`'s left padding, in pixels. */
const bodyPaddingLeft = (page: Page) =>
  page.evaluate(() =>
    parseFloat(globalThis.getComputedStyle(globalThis.document.body).paddingLeft)
  );

test("dragging the column's edge resizes it between 160 and 600 pixels, the graph keeping beside it (#459)", async ({
  page
}) => {
  await hostSays(page, await sideViewState(page));
  const handle = page.locator("#sideViewResizer");
  await expect(handle).toHaveAttribute("role", "separator");
  await expect(handle).toHaveAttribute("aria-orientation", "vertical");
  await expect(handle).toHaveCSS("cursor", "col-resize");
  const column = page.locator("#sideViews");

  /** Press on the handle's middle, move to `x`, let go. */
  const drag = async (x: number) => {
    const box = (await handle.boundingBox())!;
    const from = Math.round(box.x + box.width / 2);
    await page.mouse.move(from, 300);
    await page.mouse.down();
    await page.mouse.move(x, 300, { steps: 4 });
    await page.mouse.up();
    return from;
  };

  const from = await drag(400);
  const width = 260 + 400 - from;
  expect(await sideViewWidth(page)).toBe(width);
  expect((await column.boundingBox())!.width).toBe(width);
  expect(await bodyPaddingLeft(page)).toBe(width);
  expect((await page.locator("#controls").boundingBox())!.x).toBe(width);
  // The handle sits on the column's new edge.
  const edge = (await handle.boundingBox())!;
  expect(edge.x).toBeLessThan(width);
  expect(edge.x + edge.width).toBeGreaterThan(width);
  expect(await windowWideEdges(page)).toEqual([
    { left: width, right: 1200 },
    { left: width, right: 1200 }
  ]);
  // Left where the drag ended, for the host to keep: once, not at each move.
  expect(await posted(page, "sideViewResize")).toEqual([
    { command: "sideViewResize", width, seq: 1 }
  ]);

  // Held to its bounds, however far it is dragged.
  await drag(20);
  expect(await sideViewWidth(page)).toBe(160);
  expect((await column.boundingBox())!.width).toBe(160);
  await drag(1100);
  expect(await sideViewWidth(page)).toBe(600);
  expect((await column.boundingBox())!.width).toBe(600);
  expect(await bodyPaddingLeft(page)).toBe(600);
  expect((await posted(page, "sideViewResize")).map((m) => m.width)).toEqual([width, 160, 600]);

  // The keyboard moves it 10 pixels a step.
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  expect(await sideViewWidth(page)).toBe(590);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  expect(await sideViewWidth(page)).toBe(600);
});

test("a hidden column gives the graph the whole window, and comes back as wide as it was (#459)", async ({
  page
}) => {
  await hostSays(page, await sideViewState(page, ["develop"]));
  await hostSays(page, { command: "sideViewLayout", layout: { width: 320, shown: true } });
  expect(await sideViewWidth(page)).toBe(320);

  await hostSays(page, { command: "sideViewLayout", layout: { width: 320, shown: false } });
  await expect(page.locator("#sideViews")).toBeHidden();
  await expect(page.locator("#sideViewResizer")).toBeHidden();
  expect(await bodyPaddingLeft(page)).toBe(0);
  expect((await page.locator("#controls").boundingBox())!.x).toBe(0);
  expect(await windowWideEdges(page)).toEqual([
    { left: 0, right: 1200 },
    { left: 0, right: 1200 }
  ]);

  await hostSays(page, { command: "sideViewLayout", layout: { width: 320, shown: true } });
  await expect(page.locator("#sideViews")).toBeVisible();
  expect((await page.locator("#sideViews").boundingBox())!.width).toBe(320);
  expect(await bodyPaddingLeft(page)).toBe(320);
  await expect(page.locator('#sideViews [data-ref="develop"]')).toHaveAttribute(
    "aria-selected",
    "true"
  );
});

test("the Branches tree draws only the rows near what shows, and scrolls as if all were there (#459)", async ({
  page
}) => {
  const state = await sideViewState(page);
  const roots = Array.from({ length: 2000 }, (_, n) => leaf(`b${String(n).padStart(4, "0")}`));
  await hostSays(page, { ...state, branches: { ...state.branches, roots } });
  const body = page.locator("#branchesView .sideViewBody");
  const rows = body.locator(".sideViewRow");
  await expect(rows.first()).toBeVisible();
  const { clientHeight, scrollHeight } = await body.evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight
  }));
  expect(scrollHeight).toBe(2000 * 22);
  expect(await rows.count()).toBeLessThanOrEqual(clientHeight / 22 + 40);

  await body.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(body.locator('[data-ref="b1999"]')).toBeInViewport();
  expect(await rows.count()).toBeLessThanOrEqual(clientHeight / 22 + 40);
});

test("a click on a branch asks the host for the filter it makes", async ({ page }) => {
  await hostSays(page, await sideViewState(page));
  await page.locator('#sideViews [data-ref="develop"]').click();

  await expect
    .poll(() => posted(page, "sideViewSetFilter"))
    .toEqual([
      {
        command: "sideViewSetFilter",
        repo: expect.any(String),
        branches: ["develop"],
        seq: 1
      }
    ]);
  await expect(page.locator('#sideViews [data-ref="develop"]')).toHaveAttribute(
    "aria-selected",
    "true"
  );

  // The selection is drawn as VS Code's lists draw it: the active colour while
  // the keyboard is in the views, the quieter inactive one once it is not.
  await page.evaluate(() => {
    const root = globalThis.document.documentElement.style;
    root.setProperty("--vscode-list-activeSelectionBackground", "rgb(1, 2, 3)");
    root.setProperty("--vscode-list-inactiveSelectionBackground", "rgb(4, 5, 6)");
  });
  const develop = page.locator('#sideViews [data-ref="develop"]');
  const background = () =>
    develop.evaluate((el) => globalThis.getComputedStyle(el).backgroundColor);
  await expect(develop).toBeFocused();
  expect(await background()).toBe("rgb(1, 2, 3)");
  await develop.evaluate((el) => (el as HTMLElement).blur());
  expect(await background()).toBe("rgb(4, 5, 6)");
});

test("the Stash view is the column's third section, under Branches, a long list scrolling inside it, its files' changes in the theme's colours", async ({
  page
}) => {
  await hostSays(page, await sideViewState(page, [], stashList(60)));
  const stashView = page.locator("#stashView");
  await expect(stashView.locator(".sideViewRow.stash")).toHaveCount(60);

  // Under Branches and above Remotes, inside the window: sixty stashes do
  // not push the column past its bottom, nor the Branches view out of it.
  const branches = (await page.locator("#branchesView").boundingBox())!;
  const remotes = (await page.locator("#remotesView").boundingBox())!;
  const stash = (await stashView.boundingBox())!;
  expect(stash.y).toBeGreaterThanOrEqual(branches.y + branches.height);
  expect(remotes.y).toBeGreaterThanOrEqual(stash.y + stash.height);
  expect(remotes.y + remotes.height).toBeLessThanOrEqual(700);
  await expect(page.locator('#sideViews [data-ref="develop"]')).toBeInViewport();
  const body = stashView.locator(".sideViewBody");
  expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  // Expanded, its files carry their change's letter in the colour VS Code's
  // file decorations give it.
  await page.evaluate(() => {
    const root = globalThis.document.documentElement.style;
    root.setProperty("--vscode-gitDecoration-addedResourceForeground", "rgb(1, 2, 3)");
    root.setProperty("--vscode-gitDecoration-untrackedResourceForeground", "rgb(4, 5, 6)");
  });
  await stashView.locator('[data-stash="stash0"]').first().click();
  await expect
    .poll(() => posted(page, "sideViewStashFiles"))
    .toEqual([{ command: "sideViewStashFiles", id: "stash0" }]);
  const repo = await harnessRepo(page);
  await hostSays(page, {
    command: "sideViewStashFiles",
    repo,
    id: "stash0",
    files: [
      { path: "a.txt", name: "a.txt", dir: "", badge: "A", tooltip: "a.txt" },
      { path: "b.txt", name: "b.txt", dir: "", badge: "U", tooltip: "b.txt" }
    ]
  });
  const badges = stashView.locator(".sideViewFileBadge");
  await expect(badges).toHaveText(["A", "U"]);
  expect(
    await badges.evaluateAll((els) => els.map((el) => globalThis.getComputedStyle(el).color))
  ).toEqual(["rgb(1, 2, 3)", "rgb(4, 5, 6)"]);
});

test(
  "a side view longer than its body scrolls on the desktop's thin scrollbar (#500)",
  DRAWS_SCROLLBARS,
  async ({ page }) => {
    await hostSays(page, await sideViewState(page, [], stashList(60)));
    await expect(page.locator("#stashView .sideViewRow.stash")).toHaveCount(60);
    const body = page.locator("#stashView .sideViewBody");
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    expect(await scrollbarsOf(body)).toEqual({ foot: 0, side: DESKTOP_SCROLLBAR });
  }
);

/** The Branches tree's outline: the style and colour the page draws around
 *  the tree itself. */
const outlineOf = (body: Locator) =>
  body.evaluate((el) => {
    const { outlineStyle, outlineColor } = globalThis.getComputedStyle(el);
    return { outlineStyle, outlineColor };
  });

test("a click between the Branches tree's rows gives the tree the keyboard but draws no outline (#627)", async ({
  page
}) => {
  await hostSays(page, await sideViewState(page));
  const body = page.locator("#branchesView .sideViewBody");
  await expect(body.locator('[data-ref="develop"]')).toBeVisible();

  // Below the two rows: the tree's own, no row's.
  const box = (await body.boundingBox())!;
  expect(box.height).toBeGreaterThan(3 * 22);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 10);
  await expect(body).toBeFocused();
  expect((await outlineOf(body)).outlineStyle).toBe("none");
});

test("Tab into the Branches tree, its row scrolled away, outlines the tree in the theme's colour (#627)", async ({
  page
}) => {
  await page.evaluate(() =>
    globalThis.document.documentElement.style.setProperty(
      "--vscode-list-focusOutline",
      "rgb(1, 2, 3)"
    )
  );
  const state = await sideViewState(page);
  const roots = Array.from({ length: 200 }, (_, n) => leaf(`b${String(n).padStart(4, "0")}`));
  await hostSays(page, { ...state, branches: { ...state.branches, roots } });
  const body = page.locator("#branchesView .sideViewBody");
  await expect(body.locator('[data-ref="b0000"]')).toBeVisible();
  // The tab stop's row out of the window: the tree holds the tab stop.
  await body.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(body).toHaveAttribute("tabindex", "0");

  // From the last button on the Branches heading, the next stop is the tree.
  await page.locator("#branchesView .sideViewActions button").last().focus();
  await page.keyboard.press("Tab");
  await expect(body).toBeFocused();
  expect(await outlineOf(body)).toEqual({ outlineStyle: "solid", outlineColor: "rgb(1, 2, 3)" });
});

/** A worktree as the host lists it (SideViewWorktree in
 *  packages/webview/src/desktop/sideViews/protocol.ts). */
const worktreeAt = (label: string, more: Record<string, unknown> = {}) => ({
  path: `/work/${label}`,
  main: false,
  current: false,
  label,
  description: "",
  locked: false,
  lockedLabel: "",
  prunable: false,
  switchable: true,
  elsewhere: false,
  removeRefused: null,
  tooltip: label,
  ...more
});

test("a worktree's locked and prunable badges stay whole at the column's default width, its long path cut short instead (#627)", async ({
  page
}) => {
  const longPath =
    "/Users/someone/projects/a-repository-with-a-long-name.worktrees/feature-with-a-long-name";
  await hostSays(page, {
    ...(await sideViewState(page)),
    worktrees: [
      worktreeAt("repo", { main: true, current: true, description: "current · master" }),
      worktreeAt("locked", {
        description: `feature/locked · ${longPath}`,
        locked: true,
        lockedLabel: "Locked"
      }),
      worktreeAt("gone", {
        description: `feature/gone · ${longPath}`,
        prunable: true,
        switchable: false
      })
    ],
    worktreesShown: true
  });
  expect(await sideViewWidth(page)).toBe(260);
  const view = page.locator("#worktreesView");
  await expect(view.locator(".sideViewRow")).toHaveCount(3);

  // The two rows with a badge, each measured: its badge's text drawn whole,
  // to the fraction of a pixel (enough for an ellipsis), and inside the tree.
  await expect(view.locator(".sideViewWorktreeBadge")).toHaveText(["Locked", "prunable"]);
  const measured = await view
    .locator(".sideViewRow:has(.sideViewWorktreeBadge)")
    .evaluateAll((rows) =>
      rows.map((el) => {
        const body = el.closest(".sideViewBody")!;
        const badge = el.querySelector<HTMLElement>(".sideViewWorktreeBadge")!;
        const description = el.querySelector<HTMLElement>(".sideViewDescription")!;
        const name = el.querySelector<HTMLElement>(".sideViewLabel")!;
        const badgeText = globalThis.document.createRange();
        badgeText.selectNodeContents(badge);
        const nameText = globalThis.document.createRange();
        nameText.selectNodeContents(name);
        const edge = body.getBoundingClientRect().left + body.clientWidth;
        const at = badge.getBoundingClientRect();
        return {
          label: name.textContent,
          badgeWhole: at.width > 0 && badgeText.getBoundingClientRect().width <= at.width,
          badgeInside: at.left >= el.getBoundingClientRect().left && at.right <= edge,
          descriptionCut: description.scrollWidth > description.clientWidth,
          // The path gives way, not the folder's name.
          labelWhole: nameText.getBoundingClientRect().width <= name.getBoundingClientRect().width,
          bodyScrolls: body.scrollWidth > body.clientWidth
        };
      })
    );
  expect(measured).toEqual(
    ["locked", "gone"].map((label) => ({
      label,
      badgeWhole: true,
      badgeInside: true,
      descriptionCut: true,
      labelWhole: true,
      bodyScrolls: false
    }))
  );
});

test("a view dragged by its heading lands where it is let go, and the host is told the order", async ({
  page
}) => {
  await hostSays(page, await sideViewState(page));
  const ids = () =>
    page.locator("#sideViews > section").evaluateAll((sections) => sections.map((s) => s.id));
  // Remotes last until the user drags it elsewhere.
  expect(await ids()).toEqual([
    "changesView",
    "branchesView",
    "stashView",
    "worktreesView",
    "remotesView"
  ]);

  // Remotes' heading, let go over the top of Branches' heading.
  const from = (await page.locator("#remotesView .sideViewTitle").boundingBox())!;
  const onto = (await page.locator("#branchesView .sideViewTitle").boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, onto.y + 2, { steps: 8 });
  await expect(page.locator("#branchesView")).toHaveClass(/sideViewDropBefore/);
  await page.mouse.up();

  expect(await ids()).toEqual([
    "changesView",
    "remotesView",
    "branchesView",
    "stashView",
    "worktreesView"
  ]);
  expect(await posted(page, "sideViewSectionOrder")).toEqual([
    {
      command: "sideViewSectionOrder",
      order: ["changes", "remotes", "branches", "stashes", "worktrees"]
    }
  ]);
  // The release was the drag's, not a click on the heading: Remotes stays closed.
  await expect(page.locator("#remotesView")).not.toHaveClass(/\bopen\b/);
  await expect(page.locator(".sideViewDropBefore, .sideViewDropAfter")).toHaveCount(0);
});

test("a dialog of the graph's shades the graph and the column alike, as the page's other dialogs do", async ({
  page
}) => {
  await hostSays(page, await sideViewState(page));
  await page.locator("#commitTable tr.commit").nth(1).click({ button: "right" });
  await page.locator("#contextMenu .contextMenuItem", { hasText: "Add Tag" }).click();
  await expect(page.locator("#dialog")).toHaveClass(/\bactive\b/);

  const backing = page.locator("#dialogBacking");
  expect(await backing.boundingBox()).toMatchObject({ x: 0, y: 0, height: 700 });
  // Over the column's rows and the graph's: what the pointer meets on both.
  const under = await page.evaluate(
    (column) =>
      [column / 2, column + 200].map((x) => globalThis.document.elementFromPoint(x, 600)?.id),
    await sideViewWidth(page)
  );
  expect(under).toEqual(["dialogBacking", "dialogBacking"]);
  expect(await backing.evaluate((el) => globalThis.getComputedStyle(el).backgroundColor)).toBe(
    "rgba(0, 0, 0, 0.3)"
  );

  await page.keyboard.press("Escape");
  await expect(backing).toBeHidden();
});
