import { expect, type Page, test } from "@playwright/test";

import {
  desktopPage,
  DRAWS_SCROLLBARS,
  hostSays,
  pageErrors,
  posted,
  scrollbarsOf
} from "./harness";

// The desktop window's own page (#393) in a real browser: the tab strip the
// main process lays the Tabs' views out below — so it must be exactly
// TAB_STRIP_HEIGHT tall, whatever it holds. A new tab's Welcome page is in a
// view of its own (#501; welcomePage.spec.ts). The host's half is played
// here, as in hostPrompt.spec.ts.

function tab(id: number, title: string, focused = false, newTab = false) {
  return {
    id,
    title,
    tooltip: newTab ? title : `/repos/${title}`,
    focused,
    asking: false,
    newTab,
    settings: false
  };
}

function windowState(tabs: ReturnType<typeof tab>[]) {
  return { command: "windowState", tabs, strings: { closeTab: "Close Tab", newTab: "New Tab" } };
}

let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = pageErrors(page);
  await page.goto(desktopPage("window"));
  await expect(page.locator("html")).toHaveAttribute("data-ging-entry", "ging-desktop-entry");
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("the tab strip is TAB_STRIP_HEIGHT tall along the top, its Tabs side by side", async ({
  page
}) => {
  // The protocol's constant, which the harness put on the page.
  const TAB_STRIP_HEIGHT = await page.evaluate(
    () => (globalThis as unknown as { harnessTabStripHeight: number }).harnessTabStripHeight
  );
  expect(TAB_STRIP_HEIGHT).toBeGreaterThan(0);
  const long = "a-repository-with-a-name-far-too-long-for-any-tab-in-the-strip";
  await hostSays(page, windowState([tab(1, "alpha"), tab(2, long, true), tab(3, "gamma")]));

  const strip = page.locator("#tabStrip");
  await expect(strip).toBeVisible();
  const box = (await strip.boundingBox())!;
  expect(box).toMatchObject({ x: 0, y: 0, height: TAB_STRIP_HEIGHT });
  expect(box.width).toBe(page.viewportSize()!.width);

  const tabs = await page.locator("#tabStrip .tab").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const title = el.querySelector(".tabTitle")!;
      return {
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        clipped: title.scrollWidth > title.clientWidth,
        closeInside: (() => {
          const c = el.querySelector(".tabClose")!.getBoundingClientRect();
          return c.left >= r.left && c.right <= r.right;
        })()
      };
    })
  );
  // In a row, each the strip's height, none overlapping the next; a long name
  // is cut short rather than pushing its close button out of its Tab.
  for (const [i, t] of tabs.entries()) {
    expect(t).toMatchObject({ top: 0, closeInside: true });
    expect(t.bottom).toBeLessThanOrEqual(TAB_STRIP_HEIGHT);
    if (i > 0) expect(t.left).toBeGreaterThanOrEqual(tabs[i - 1].right);
  }
  expect(tabs[1].clipped).toBe(true);
});

test("a Tab clicked, or its close button, is asked of the host", async ({ page }) => {
  await hostSays(page, windowState([tab(1, "alpha", true), tab(2, "beta")]));

  await page.locator("#tabStrip .tab", { hasText: "beta" }).click();
  await page.locator("#tabStrip .tab", { hasText: "alpha" }).hover();
  await page.locator("#tabStrip .tab", { hasText: "alpha" }).locator(".tabClose").click();

  expect(await posted(page)).toEqual([
    { command: "windowReady" },
    { command: "focusTab", id: 2 },
    { command: "closeTab", id: 1 }
  ]);
});

/** `count` Tabs with names too long for more than a few to fit side by side,
 *  the `front`th (from 1) in front. */
function manyTabs(count: number, front: number) {
  return Array.from({ length: count }, (_, n) =>
    tab(n + 1, `repository-${n + 1}-with-a-long-name`, n + 1 === front)
  );
}

test(
  "a strip of more Tabs than fit draws no scrollbar, and the wheel scrolls it along (#500)",
  DRAWS_SCROLLBARS,
  async ({ page }) => {
    await hostSays(page, windowState(manyTabs(30, 1)));
    const strip = page.locator("#tabStrip");
    const list = page.locator("#tabList");
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);

    // None under the Tabs, and none for the page beside the strip: the strip
    // runs the window's whole width. Nor does the + button bring one (#502).
    expect(await scrollbarsOf(list)).toEqual({ foot: 0, side: 0 });
    expect(await scrollbarsOf(strip)).toEqual({ foot: 0, side: 0 });
    expect((await strip.boundingBox())!.width).toBe(page.viewportSize()!.width);

    // Turned as most mice only turn, the wheel moves the Tabs along.
    await strip.hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => list.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  }
);

/** Where the + button is, against the last Tab and the strip (#502). */
function newTabPlace(page: Page) {
  return page.evaluate(() => {
    const { document } = globalThis;
    const strip = document.getElementById("tabStrip")!.getBoundingClientRect();
    const list = document.getElementById("tabList")!.getBoundingClientRect();
    const button = document.querySelector("#tabStrip .newTabButton")!.getBoundingClientRect();
    const last = document.querySelector("#tabStrip .tab:last-child")!.getBoundingClientRect();
    return {
      gapAfterLastTab: button.left - last.right,
      gapToStripEnd: strip.right - button.right,
      afterList: button.left >= list.right,
      inStrip: button.top >= strip.top && button.bottom <= strip.bottom
    };
  });
}

test("the + button stands right after the last Tab, asks the host for a new tab, and has a name (#502)", async ({
  page
}) => {
  await hostSays(page, windowState([tab(1, "alpha", true), tab(2, "beta")]));
  const button = page.locator("#tabStrip .newTabButton");
  await expect(button).toBeVisible();
  await expect(button).toHaveAccessibleName("New Tab");
  await expect(button).toHaveAttribute("title", "New Tab");

  // Like a browser's: just after the Tabs, a short way from the last one,
  // nowhere near the strip's far end while the Tabs leave room.
  const place = await newTabPlace(page);
  expect(place.inStrip).toBe(true);
  expect(place.gapAfterLastTab).toBeGreaterThanOrEqual(0);
  expect(place.gapAfterLastTab).toBeLessThanOrEqual(8);
  expect(place.gapToStripEnd).toBeGreaterThan(200);

  await button.click();
  expect((await posted(page)).slice(1)).toEqual([{ command: "newTab" }]);
});

test("with more Tabs than fit, the + button stays at the strip's right end, seen and clickable whichever way the Tabs scroll (#502)", async ({
  page
}) => {
  await hostSays(page, windowState(manyTabs(30, 1)));
  const button = page.locator("#tabStrip .newTabButton");
  const list = page.locator("#tabList");

  /** With the Tabs scrolled to their `end`: pinned to the strip's right end,
   *  outside the Tabs' list, and clicked for real, at its centre — Playwright
   *  fails the click if anything covers it. */
  const pinnedAndClickable = async (end: "start" | "end") => {
    await list.evaluate((el, to) => {
      el.scrollLeft = to === "start" ? 0 : el.scrollWidth;
    }, end);
    const place = await newTabPlace(page);
    expect(place).toMatchObject({ afterList: true, inStrip: true });
    expect(place.gapToStripEnd).toBeGreaterThanOrEqual(0);
    expect(place.gapToStripEnd).toBeLessThanOrEqual(8);
    await expect(button).toBeVisible();
    await button.click();
  };
  await pinnedAndClickable("start");
  await pinnedAndClickable("end");
  expect((await posted(page)).slice(1)).toEqual([{ command: "newTab" }, { command: "newTab" }]);
});

/** Whether the front Tab lies wholly inside the Tabs' visible width: not
 *  under the + button either (#502). */
function frontInView(page: Page) {
  return page.evaluate(() => {
    const { document } = globalThis;
    const shown = document.getElementById("tabList")!.getBoundingClientRect();
    const front = document.querySelector("#tabStrip .tab.focused")!.getBoundingClientRect();
    return front.left >= shown.left && front.right <= shown.right;
  });
}

test("the Tab in front is scrolled into view whenever another comes to the front (#500)", async ({
  page
}) => {
  const list = page.locator("#tabList");
  const frontShown = () => frontInView(page);

  // The last, then the first, then one in the middle: each lies out of view
  // where the one before left the strip.
  await hostSays(page, windowState(manyTabs(30, 30)));
  expect(await frontShown()).toBe(true);
  await hostSays(page, windowState(manyTabs(30, 1)));
  expect(await frontShown()).toBe(true);
  await hostSays(page, windowState(manyTabs(30, 17)));
  expect(await frontShown()).toBe(true);

  // Moved away from it, the strip stays where it was put while the same Tab
  // stays in front: the host sends the strip again whenever a Tab's title or
  // prompt changes, and that must not pull it back.
  await list.evaluate((el) => {
    el.scrollLeft = 0;
  });
  await hostSays(page, windowState(manyTabs(30, 17)));
  expect(await list.evaluate((el) => el.scrollLeft)).toBe(0);
});

test("a new tab stands in the strip as a Tab, by its own word, with a close button of its own (#501)", async ({
  page
}) => {
  await hostSays(page, windowState([tab(1, "alpha"), tab(2, "New Tab", true, true)]));

  const entry = page.locator("#tabStrip .tab", { hasText: "New Tab" });
  await expect(entry).toBeVisible();
  await expect(entry).toHaveClass(/newTab/);
  await expect(page.locator("#tabStrip .tab.newTab")).toHaveCount(1);
  await entry.locator(".tabClose").click();
  expect((await posted(page)).at(-1)).toEqual({ command: "closeTab", id: 2 });
});

// `WheelEvent.deltaMode`'s units, as the DOM spec numbers them.
const DOM_DELTA_PIXEL = 0;
const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;

/** The wheel turned once over the strip, with the Tabs back at their start:
 *  how far it moved them. `deltaY` counts `deltaMode`'s units, as a browser
 *  hands the system's wheel settings on. */
function wheelOnce(page: Page, deltaMode: number, deltaY: number) {
  return page.evaluate(
    ([mode, delta]) => {
      const { document, WheelEvent } = globalThis;
      const list = document.getElementById("tabList")!;
      list.scrollLeft = 0;
      document.getElementById("tabStrip")!.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: delta,
          deltaMode: mode,
          bubbles: true,
          cancelable: true
        })
      );
      return list.scrollLeft;
    },
    [deltaMode, deltaY]
  );
}

test("the wheel moves the Tabs as far as its deltaMode says a notch is: pixels, lines, or the visible width (#626)", async ({
  page
}) => {
  await hostSays(page, windowState(manyTabs(30, 1)));
  const list = page.locator("#tabList");
  const width = await list.evaluate((el) => el.clientWidth);
  expect(width).toBeGreaterThan(100);

  // Pixels, as most mice give them.
  expect(await wheelOnce(page, DOM_DELTA_PIXEL, 40)).toBe(40);
  // Windows' "One screen at a time": a notch is a page — the width of the
  // Tabs in view — not a pixel.
  expect(await wheelOnce(page, DOM_DELTA_PAGE, 1)).toBe(width);
  expect(await wheelOnce(page, DOM_DELTA_PAGE, 2)).toBe(2 * width);
  // Lines: so many of the list's line height.
  await list.evaluate((el) => {
    el.style.lineHeight = "20px";
  });
  expect(await wheelOnce(page, DOM_DELTA_LINE, 3)).toBe(60);
  // With none set, still a line's worth, not a pixel.
  await list.evaluate((el) => {
    el.style.lineHeight = "";
  });
  expect(await wheelOnce(page, DOM_DELTA_LINE, 1)).toBeGreaterThan(8);
});

/** Two frames: time enough for a resize to be observed and answered. */
function twoFrames(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const { requestAnimationFrame } = globalThis;
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

test("the Tab in front is brought back whole as the strip narrows or a Tab before it widens, and only then (#626)", async ({
  page
}) => {
  const list = page.locator("#tabList");
  /** Thirty Tabs, the 17th in front, those in `titles` named so. */
  const tabs = (titles: Record<number, string>) => {
    const all = manyTabs(30, 17);
    for (const t of all) if (t.id in titles) t.title = titles[t.id];
    return all;
  };
  const long = "a-name-long-enough-for-a-tab-at-its-widest";
  // The 16th and the 20th named short, at their narrowest, so that they can
  // widen.
  await hostSays(page, windowState(tabs({ 16: "b", 20: "c" })));
  expect(await frontInView(page)).toBe(true);

  // The window made narrower — or zoomed in, which narrows it as the page
  // counts: the front Tab, at the right end of those in view, would be cut.
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width: width - 300, height });
  await expect.poll(() => frontInView(page)).toBe(true);

  // The Tab before it grows wider, pushing it along.
  await hostSays(page, windowState(tabs({ 16: long, 20: "c" })));
  await expect.poll(() => frontInView(page)).toBe(true);

  // Wheeled away by the user, the same Tab in front: a Tab after it growing
  // wider pulls nothing back.
  await list.evaluate((el) => {
    el.scrollLeft = 0;
  });
  await hostSays(page, windowState(tabs({ 16: long, 20: long })));
  await twoFrames(page);
  expect(await list.evaluate((el) => el.scrollLeft)).toBe(0);
  // Nor does a Tab before it growing narrower: the front Tab moves left,
  // toward where the user wheeled, and is no more cut than it was.
  await hostSays(page, windowState(tabs({ 16: "b", 20: long })));
  await twoFrames(page);
  expect(await list.evaluate((el) => el.scrollLeft)).toBe(0);
});

/** Press the strip's Tab named `title`, move the pointer `by` pixels along the
 *  strip in small steps, as a hand does, and keep it pressed. Returns where
 *  the press began. */
async function dragTab(page: Page, title: string, by: number): Promise<[number, number]> {
  const box = (await page.locator("#tabStrip .tab", { hasText: title }).boundingBox())!;
  const y = box.y + box.height / 2;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: 20 });
  return [x, y];
}

test("a Tab dragged past several others in one press lands where it is let go", async ({
  page
}) => {
  await hostSays(
    page,
    windowState([tab(1, "alpha", true), tab(2, "beta"), tab(3, "gamma"), tab(4, "delta")])
  );
  const width = (await page.locator("#tabStrip .tab").first().boundingBox())!.width;

  // Past the middles of beta and gamma, short of delta's.
  await dragTab(page, "alpha", width * 2.2);
  // Still dragging, and seen to be: the Tab follows the pointer, lifted.
  const alpha = page.locator("#tabStrip .tab", { hasText: "alpha" });
  await expect(alpha).toHaveClass(/dragging/);
  await page.mouse.up();

  expect(await posted(page, "moveTab")).toEqual([{ command: "moveTab", id: 1, index: 2 }]);
});

test("a Tab dragged back to where it was, or called off with Escape, asks nothing", async ({
  page
}) => {
  await hostSays(page, windowState([tab(1, "alpha", true), tab(2, "beta"), tab(3, "gamma")]));
  const width = (await page.locator("#tabStrip .tab").first().boundingBox())!.width;

  // Called off: the Tab goes back, and the release that follows asks nothing.
  await dragTab(page, "alpha", width * 1.5);
  await page.keyboard.press("Escape");
  await expect(page.locator("#tabStrip .tab.dragging")).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator("#tabStrip .tab.settling")).toHaveCount(0);
  // Dragged past alpha and back again before the release.
  const [x, y] = await dragTab(page, "beta", -width);
  await page.mouse.move(x, y, { steps: 10 });
  await page.mouse.up();

  expect(await posted(page, "moveTab")).toEqual([]);
  expect(
    await page.locator("#tabStrip .tabTitle").evaluateAll((els) => els.map((el) => el.textContent))
  ).toEqual(["alpha", "beta", "gamma"]);
});

test("a Tab held at the strip's end scrolls the Tabs along, and lands past those it scrolled to", async ({
  page
}) => {
  await hostSays(page, windowState(manyTabs(12, 1)));
  const list = page.locator("#tabList");
  const box = (await list.boundingBox())!;

  await dragTab(page, "repository-1-", box.width - 160);
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2, { steps: 5 });
  // Scrolled all the way while the pointer is held there.
  await expect
    .poll(() => list.evaluate((el) => el.scrollLeft + el.clientWidth - el.scrollWidth))
    .toBeGreaterThanOrEqual(-1);
  await page.mouse.up();

  expect(await posted(page, "moveTab")).toEqual([{ command: "moveTab", id: 1, index: 11 }]);
});
