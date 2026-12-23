import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  DESKTOP_SCROLLBAR,
  desktopPage,
  DRAWS_SCROLLBARS,
  hostSays,
  pageErrors,
  posted,
  scrollbarsOf
} from "./harness";

// A new tab's page (#501) in a real browser: the Welcome page, two columns
// filling the new tab's view (#762), whose prompts come up in the host prompt overlay and whose
// clone stands over it while it runs. The host's half is played here, as in
// hostPrompt.spec.ts.

const WELCOME = {
  recent: [
    { path: "/repos/beta", name: "beta", missing: false },
    {
      path: `/a/folder/${"very-deep/".repeat(20)}alpha`,
      name: "alpha",
      missing: true
    }
  ],
  changed: [
    {
      path: "/repos/beta-fix",
      repo: "/repos/beta",
      name: "beta",
      branch: "fix/login",
      changedAt: Date.now() - 5 * 60_000 - 1_000,
      dirty: true
    },
    {
      path: `/a/folder/${"very-deep/".repeat(20)}beta`,
      repo: "/repos/beta",
      name: "beta",
      branch: "main",
      changedAt: Date.now() - 26 * 3_600_000,
      dirty: false
    }
  ],
  scanDirectories: [
    { path: "/code", name: "code", unreadable: false },
    { path: `/net/${"very-deep/".repeat(20)}work`, name: "work", unreadable: true }
  ],
  locale: "en",
  strings: {
    openFolder: "Open Folder...",
    cloneRepo: "Clone Repository...",
    initRepo: "Initialize Repository...",
    recent: "Recent",
    noRecent: "Repositories you open are listed here.",
    missing: "Not found",
    forget: "Remove from Recent",
    changed: "Recent Changes",
    changedComputing: "Calculating…",
    noChanged: "Worktrees are listed here.",
    dirty: "Uncommitted changes",
    scanDirectories: "Scan Directories",
    noScanDirectories: "Repositories in them are listed too.",
    addScanDirectory: "Add Scan Directory...",
    removeScanDirectory: "Remove from Scan Directories",
    unreadable: "Cannot be read",
    rescan: "Rescan"
  }
};

/** More than the left column has room for. */
const MANY_RECENT = Array.from({ length: 60 }, (_, n) => ({
  path: `/repos/r${n}`,
  name: `r${n}`,
  missing: false
}));

/** A launch that opened nothing, its path too long for any one line. */
const NOTICE = {
  title: "Unable to load GING",
  detail: `Cannot open /nowhere/${"very-deep".repeat(30)}: it is not a Git repository.`
};

/** The two columns' boxes on the page. */
async function columns(page: Page) {
  const [side, main] = await Promise.all([
    page.locator(".welcomeSide").boundingBox(),
    page.locator(".welcomeMain").boundingBox()
  ]);
  return { side: side!, main: main! };
}

/** How far the page, or either column, runs past its own width. */
function sidewaysOverflow(page: Page): Promise<number[]> {
  return page
    .locator("html, #welcome, .welcomeSide, .welcomeMain")
    .evaluateAll((els) => els.map((el) => el.scrollWidth - el.clientWidth));
}

function welcomeState(welcome: unknown = WELCOME, notice: unknown = null, clone: unknown = null) {
  return { command: "welcomeState", notice, welcome, clone };
}

let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = pageErrors(page);
  await page.goto(desktopPage("welcome"));
  await expect(page.locator("html")).toHaveAttribute("data-ging-entry", "ging-desktop-entry");
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test(
  "a left column longer than the window scrolls by itself, on the desktop's thin scrollbar (#500)",
  DRAWS_SCROLLBARS,
  async ({ page }) => {
    await hostSays(page, welcomeState({ ...WELCOME, recent: MANY_RECENT }));
    const side = page.locator(".welcomeSide");
    expect(await side.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);

    expect(await scrollbarsOf(side)).toEqual({ foot: 0, side: DESKTOP_SCROLLBAR });
    // The page behind it does not scroll, nor the main area beside it.
    expect(await scrollbarsOf(page.locator("#welcome"))).toEqual({ foot: 0, side: 0 });
    expect(await scrollbarsOf(page.locator(".welcomeMain"))).toEqual({ foot: 0, side: 0 });
  }
);

test("the Welcome page is two columns from the left edge, filling the width: entries and recent, then the main area", async ({
  page
}) => {
  await hostSays(page, welcomeState());
  const { width, height } = page.viewportSize()!;
  const { side, main } = await columns(page);
  expect(side).toMatchObject({ x: 0, y: 0, height });
  expect(main).toMatchObject({ x: side.width, y: 0, width: width - side.width, height });
  expect(main.width).toBeGreaterThan(side.width);

  // The entries one under another, as wide as each other, over the recent list.
  const entries = await page.locator(".welcomeSide .welcomeAction").evaluateAll((els) =>
    els.map((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return { left, right, top, bottom };
    })
  );
  expect(entries).toHaveLength(3);
  for (const [n, entry] of entries.entries()) {
    expect(entry).toMatchObject({ left: entries[0].left, right: entries[0].right });
    if (n > 0) expect(entry.top).toBeGreaterThanOrEqual(entries[n - 1].bottom);
  }
  const recent = (await page.locator(".welcomeSide .recent").boundingBox())!;
  expect(recent.y).toBeGreaterThanOrEqual(entries[2].bottom);

  // The left column keeps its width in a wider window; the main area grows.
  await page.setViewportSize({ width: width + 200, height });
  const wider = await columns(page);
  expect(wider.side.width).toBe(side.width);
  expect(wider.main.width).toBe(main.width + 200);
});

test("why a launch opened nothing is a banner at the head of the main area", async ({ page }) => {
  await hostSays(page, welcomeState(WELCOME, NOTICE));
  const banner = page.locator(".welcomeMain > .welcomeNotice");
  await expect(banner.locator("h2")).toHaveText(NOTICE.title);
  await expect(banner.locator("p")).toHaveText(NOTICE.detail);

  const { main } = await columns(page);
  const box = (await banner.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(main.x);
  expect(box.x + box.width).toBeLessThanOrEqual(main.x + main.width);
  expect(box.y).toBeLessThan(40);
  // A path too long for a line wraps in it.
  expect(await sidewaysOverflow(page)).toEqual([0, 0, 0, 0]);
});

test("the two columns still stand side by side in a window 600px wide", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 500 });
  await hostSays(page, welcomeState({ ...WELCOME, recent: MANY_RECENT }, NOTICE));

  const { side, main } = await columns(page);
  expect(main).toMatchObject({ x: side.width, y: 0, width: 600 - side.width });
  expect(await sidewaysOverflow(page)).toEqual([0, 0, 0, 0]);
});

for (const width of [599, 320]) {
  test(`in a window ${width}px wide the left column stands over the main area, and nothing scrolls sideways`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: 500 });
    await hostSays(page, welcomeState({ ...WELCOME, recent: MANY_RECENT }, NOTICE));

    const { side, main } = await columns(page);
    expect(side).toMatchObject({ x: 0, y: 0, width });
    expect(main).toMatchObject({ x: 0, y: side.height, width });
    expect(await sidewaysOverflow(page)).toEqual([0, 0, 0, 0]);
    // The page scrolls as one, down to the main area.
    await page.locator(".welcomeNotice").scrollIntoViewIfNeeded();
    await expect(page.locator(".welcomeNotice")).toBeInViewport();
  });
}

test("the left column stays where it is scrolled to when the host sends its state again", async ({
  page
}) => {
  await hostSays(page, welcomeState({ ...WELCOME, recent: MANY_RECENT }));
  const side = page.locator(".welcomeSide");
  await side.evaluate((el) => el.scrollTo(0, 400));

  await hostSays(page, welcomeState({ ...WELCOME, recent: MANY_RECENT.slice(1) }));

  await expect(side.locator(".recentRepo")).toHaveCount(59);
  expect(await side.evaluate((el) => el.scrollTop)).toBe(400);
});

test("the keyboard goes down the left column, each stop outlined", async ({ page }) => {
  await hostSays(page, welcomeState({ ...WELCOME, recent: WELCOME.recent.slice(0, 1) }));
  const side = page.locator(".welcomeSide");
  const tabTo = async (stop: Locator) => {
    await page.keyboard.press("Tab");
    await expect(stop).toBeFocused();
    await expect(stop).toHaveCSS("outline-style", "solid");
  };
  await tabTo(side.getByRole("button", { name: "Open Folder..." }));
  await tabTo(side.getByRole("button", { name: "Clone Repository..." }));
  await tabTo(side.getByRole("button", { name: "Initialize Repository..." }));
  await tabTo(side.getByRole("button", { name: "Add Scan Directory..." }));
  await tabTo(side.locator(".scanRemove").first());
  await tabTo(side.locator(".scanRemove").last());
  await tabTo(side.locator(".recentOpen"));
  await tabTo(side.locator(".recentForget"));
  await page.keyboard.press("Enter");
  expect((await posted(page)).at(-1)).toEqual({ command: "forgetRecent", path: "/repos/beta" });
});

test("the main area lists the worktrees that changed last, each on one line, and asks the host for the one clicked (#763)", async ({
  page
}) => {
  await hostSays(page, welcomeState());
  const main = page.locator(".welcomeMain");
  await expect(main.getByRole("heading", { name: "Recent Changes" })).toBeVisible();

  const rows = await main.locator(".changedOpen").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const [mark, name, branch, path, time] = Array.from(el.children);
      return {
        oneLine: r.height < 40,
        fills: Math.round(el.closest("ul")!.getBoundingClientRect().width - r.width),
        nameAt: Math.round(name.getBoundingClientRect().left - r.left),
        timeInside: time.getBoundingClientRect().right <= r.right,
        time: time.textContent,
        clipped: path.scrollWidth > path.clientWidth,
        whole: [name, branch].every((part) => part.scrollWidth <= part.clientWidth),
        marked: globalThis.getComputedStyle(mark).backgroundColor !== "rgba(0, 0, 0, 0)"
      };
    })
  );
  const { nameAt } = rows[0];
  const row = { oneLine: true, fills: 0, nameAt, timeInside: true, whole: true };
  expect(rows).toEqual([
    { ...row, time: "5 minutes ago", clipped: false, marked: true },
    { ...row, time: "yesterday", clipped: true, marked: false }
  ]);
  await expect(main.getByRole("img", { name: "Uncommitted changes" })).toHaveCount(1);

  await main.locator(".changedOpen", { hasText: "main" }).click();
  expect((await posted(page)).at(-1)).toEqual({
    command: "openChangedWorktree",
    path: WELCOME.changed[1].path
  });
});

for (const width of [900, 320]) {
  test(`in a window ${width}px wide a worktree's long name and branch are cut short, its time still in the row`, async ({
    page
  }) => {
    const long = {
      ...WELCOME.changed[0],
      name: "long-name-".repeat(12),
      branch: "feature/long-branch-".repeat(12)
    };
    await page.setViewportSize({ width, height: 500 });
    await hostSays(page, welcomeState({ ...WELCOME, changed: [long] }));

    expect(await sidewaysOverflow(page)).toEqual([0, 0, 0, 0]);
    const row = (await page.locator(".changedOpen").boundingBox())!;
    const time = (await page.locator(".changedTime").boundingBox())!;
    expect(time.x + time.width).toBeLessThanOrEqual(row.x + row.width);
    await expect(page.locator(".changedTime")).toBeVisible();
    // Neither is squeezed out by the other.
    const [name, branch] = await Promise.all([
      page.locator(".changedName").boundingBox(),
      page.locator(".changedBranch").boundingBox()
    ]);
    expect(name!.width).toBeGreaterThan(40);
    expect(branch!.width).toBeGreaterThan(40);
  });
}

for (const { pressed, selector, asks } of [
  { pressed: "Rescan", selector: ".changed .headAction", asks: { command: "rescan" } },
  { pressed: "Open Folder", selector: ".welcomeAction", asks: { command: "openFolder" } },
  {
    pressed: "a recent repository",
    selector: ".recentOpen",
    asks: { command: "openRecent", path: WELCOME.recent[0].path }
  },
  {
    pressed: "a worktree of the recent changes",
    selector: ".changedOpen",
    asks: { command: "openChangedWorktree", path: WELCOME.changed[0].path }
  }
]) {
  test(`a press on ${pressed} is not lost when the host sends the same state before it ends (#763)`, async ({
    page
  }) => {
    await hostSays(page, welcomeState());
    await page.locator(selector).first().hover();
    await page.mouse.down();
    await hostSays(page, welcomeState());
    await page.mouse.up();

    expect((await posted(page)).slice(2)).toEqual([asks]);
  });
}

test("the main area says the recent changes are being worked out, then that there are none", async ({
  page
}) => {
  await hostSays(page, welcomeState({ ...WELCOME, changed: null }));
  const main = page.locator(".welcomeMain");
  await expect(main.getByText("Calculating…")).toBeVisible();
  await expect(main.locator(".changedOpen")).toHaveCount(0);

  await hostSays(page, welcomeState({ ...WELCOME, changed: [] }));
  await expect(main.getByText("Worktrees are listed here.")).toBeVisible();
  await expect(main.getByText("Calculating…")).toHaveCount(0);

  await hostSays(page, welcomeState());
  await expect(main.locator(".changedOpen")).toHaveCount(2);
  await expect(main.locator(".changedNone")).toHaveCount(0);
});

test("the keyboard goes on from the left column down the recent changes, each stop outlined, and opens one", async ({
  page
}) => {
  await hostSays(page, welcomeState());
  await page.locator(".recentForget").last().focus();
  const rows = page.locator(".changedOpen");
  await page.keyboard.press("Tab");
  const rescan = page.getByRole("button", { name: "Rescan" });
  await expect(rescan).toBeFocused();
  await expect(rescan).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Tab");
  await expect(rows.nth(0)).toBeFocused();
  await expect(rows.nth(0)).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Tab");
  await expect(rows.nth(1)).toBeFocused();
  // Worked out again meanwhile: the keyboard stays where it is.
  await hostSays(page, welcomeState({ ...WELCOME, changed: WELCOME.changed.toReversed() }));
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("Enter");
  expect((await posted(page)).at(-1)).toEqual({
    command: "openChangedWorktree",
    path: WELCOME.changed[1].path
  });
});

test("the left column lists the scan directories over the recent list, each on one line, one that cannot be read marked, and asks the host to add or remove one (#765)", async ({
  page
}) => {
  await hostSays(page, welcomeState());
  const scan = page.locator(".welcomeSide .scan");
  await expect(scan.getByRole("heading", { name: "Scan Directories" })).toBeVisible();
  const recent = (await page.locator(".welcomeSide .recent").boundingBox())!;
  const box = (await scan.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(recent.y);

  const rows = await scan.locator(".scanDirectory").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const path = el.querySelector(".scanPath")!;
      const name = el.querySelector(".scanName")!;
      return {
        oneLine: r.height < 40,
        removeInside: el.querySelector(".scanRemove")!.getBoundingClientRect().right <= r.right,
        whole: name.scrollWidth <= name.clientWidth,
        clipped: path.scrollWidth > path.clientWidth,
        unreadable: el.querySelector(".scanUnreadable")?.textContent ?? null
      };
    })
  );
  const row = { oneLine: true, removeInside: true, whole: true };
  expect(rows).toEqual([
    { ...row, clipped: false, unreadable: null },
    { ...row, clipped: true, unreadable: "Cannot be read" }
  ]);
  expect(await sidewaysOverflow(page)).toEqual([0, 0, 0, 0]);

  await scan.getByRole("button", { name: "Add Scan Directory..." }).click();
  await scan.getByRole("button", { name: "Remove from Scan Directories" }).last().click();
  await page.getByRole("button", { name: "Rescan" }).click();
  expect((await posted(page)).slice(2)).toEqual([
    { command: "addScanDirectory" },
    { command: "removeScanDirectory", path: WELCOME.scanDirectories[1].path },
    { command: "rescan" }
  ]);

  await hostSays(page, welcomeState({ ...WELCOME, scanDirectories: [] }));
  await expect(scan.getByText("Repositories in them are listed too.")).toBeVisible();
});

test("a recent repository's name is whole while its long path is cut", async ({ page }) => {
  const recent = ["my-project", "client-portal", "ging-git-view"].map((name) => ({
    path: `/Users/someone/projects/work/clients/${name}`,
    name,
    missing: false
  }));
  await hostSays(page, welcomeState({ ...WELCOME, recent }));

  // Measured in fractions of a pixel: a box any narrower than its text is
  // drawn with an ellipsis, though scrollWidth and clientWidth round alike.
  const rows = await page.locator(".welcomeSide .recentOpen").evaluateAll((els) =>
    els.map((el) => {
      const name = el.querySelector(".recentName")!;
      const path = el.querySelector(".recentPath")!;
      const text = el.ownerDocument.createRange();
      text.selectNodeContents(name);
      return {
        name: name.textContent,
        nameCutBy: Math.max(
          0,
          text.getBoundingClientRect().width - name.getBoundingClientRect().width
        ),
        pathCut: path.scrollWidth > path.clientWidth
      };
    })
  );
  expect(rows).toEqual(recent.map(({ name }) => ({ name, nameCutBy: 0, pathCut: true })));
});

test("a recent repository's long name is cut short, its remove button still in the row", async ({
  page
}) => {
  const long = { path: "/repos/long", name: "long-name-".repeat(12), missing: true };
  await hostSays(page, welcomeState({ ...WELCOME, recent: [long] }));
  const side = page.locator(".welcomeSide");
  expect(await sidewaysOverflow(page)).toEqual([0, 0, 0, 0]);
  await expect(side.locator(".recentMissing")).toBeVisible();
  const row = (await side.locator(".recentRepo").boundingBox())!;
  const missing = (await side.locator(".recentMissing").boundingBox())!;
  const forget = (await side.locator(".recentForget").boundingBox())!;
  expect(missing.x + missing.width).toBeLessThanOrEqual(forget.x);
  expect(forget.x + forget.width).toBeLessThanOrEqual(row.x + row.width);
});

test("the Welcome page offers its entries and the recent list, and asks the host for each", async ({
  page
}) => {
  await hostSays(page, welcomeState());
  const welcome = page.locator("#welcome");
  await expect(welcome.getByRole("button", { name: "Open Folder..." })).toBeVisible();
  await expect(welcome.getByRole("button", { name: "Clone Repository..." })).toBeVisible();
  await expect(welcome.getByRole("button", { name: "Initialize Repository..." })).toBeVisible();

  // Each row on one line, inside the window: a long path is cut short rather
  // than pushing its remove button out, and a folder that is gone says so.
  const rows = await welcome.locator(".recentRepo").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const forget = el.querySelector(".recentForget")!.getBoundingClientRect();
      const pathEl = el.querySelector(".recentPath")!;
      return {
        oneLine: r.height < 40,
        forgetInside: forget.left >= r.left && forget.right <= r.right,
        clipped: pathEl.scrollWidth > pathEl.clientWidth,
        missing: el.querySelector(".recentMissing")?.textContent ?? null,
        inWindow: r.right <= el.ownerDocument.documentElement.clientWidth
      };
    })
  );
  expect(rows).toEqual([
    { oneLine: true, forgetInside: true, clipped: false, missing: null, inWindow: true },
    { oneLine: true, forgetInside: true, clipped: true, missing: "Not found", inWindow: true }
  ]);
  await expect(welcome.locator(".recentMissing")).toBeVisible();

  await welcome.getByRole("button", { name: "Open Folder..." }).click();
  await welcome.getByRole("button", { name: "Clone Repository..." }).click();
  await welcome.getByRole("button", { name: "Initialize Repository..." }).click();
  await welcome.locator(".recentOpen", { hasText: "beta" }).click();
  await welcome.locator(".recentRepo", { hasText: "alpha" }).locator(".recentForget").click();

  expect((await posted(page)).slice(2)).toEqual([
    { command: "openFolder" },
    { command: "cloneRepo" },
    { command: "initRepo" },
    { command: "openRecent", path: "/repos/beta" },
    { command: "forgetRecent", path: WELCOME.recent[1].path }
  ]);
});

test("the Welcome page fills its view, says why nothing opened, and asks in the host prompt overlay", async ({
  page
}) => {
  await hostSays(
    page,
    welcomeState(WELCOME, { title: "Unable to load GING", detail: "Cannot open /nowhere." })
  );
  const welcome = page.locator("#welcome");
  await expect(welcome.locator(".welcomeNotice > h2")).toHaveText("Unable to load GING");
  expect(await welcome.boundingBox()).toMatchObject({ x: 0, y: 0, ...page.viewportSize() });

  await hostSays(page, {
    command: "hostPrompt",
    id: 1,
    prompt: { kind: "input", prompt: "GING: https://example.com", password: true },
    labels: { ok: "OK", cancel: "Cancel" }
  });
  const overlay = page.locator("#hostPrompt");
  await expect(overlay).toBeVisible();
  await expect(page.locator("#hostPromptInput")).toBeFocused();
  await page.keyboard.type("s3cret");
  await page.keyboard.press("Enter");
  await expect(overlay).toBeHidden();

  expect(await posted(page, "hostPromptAnswer")).toEqual([
    { command: "hostPromptAnswer", id: 1, answer: "s3cret" }
  ]);
});

test("a clone running stands over the Welcome page, its progress drawn, and asks the host to cancel it", async ({
  page
}) => {
  const clone = {
    title: `Cloning https://example.com/${"long-name/".repeat(12)}app.git`,
    folder: "into /work/app",
    stage: "Connecting...",
    percent: null,
    cancelling: false,
    cancel: "Cancel"
  };
  await hostSays(page, welcomeState(WELCOME, null, clone));
  const panel = page.locator("#clonePanel");
  await expect(panel).toBeVisible();
  // Over the whole Welcome page, which takes no clicks under it.
  expect(await panel.boundingBox()).toMatchObject({ x: 0, y: 0, ...page.viewportSize() });
  await expect(page.locator("#welcome")).toHaveAttribute("inert", "");
  const cancel = panel.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  // A long URL wraps inside the box rather than out of the window.
  const box = (await panel.locator(".cloneBox").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  await hostSays(
    page,
    welcomeState(WELCOME, null, {
      ...clone,
      stage: "Receiving objects:  50% (5/10)",
      percent: 50
    })
  );
  await expect(panel.locator(".cloneStage")).toHaveText("Receiving objects:  50% (5/10)");
  const [bar, fill] = await Promise.all([
    panel.locator(".cloneBar").boundingBox(),
    panel.locator(".cloneBarFill").boundingBox()
  ]);
  expect(Math.abs(fill!.width - bar!.width / 2)).toBeLessThanOrEqual(1);

  await cancel.click();
  expect((await posted(page)).at(-1)).toEqual({ command: "cancelClone" });

  await hostSays(page, welcomeState());
  await expect(panel).toBeHidden();
  await expect(page.locator("#welcome")).not.toHaveAttribute("inert", "");
});
