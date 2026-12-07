import { expect, test } from "@playwright/test";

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
  return { id, title, tooltip: newTab ? title : `/repos/${title}`, focused, asking: false, newTab };
}

function windowState(tabs: ReturnType<typeof tab>[]) {
  return { command: "windowState", tabs, strings: { closeTab: "Close Tab" } };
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
    expect(await strip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);

    // None under the Tabs, and none for the page beside the strip: the strip
    // runs the window's whole width.
    expect(await scrollbarsOf(strip)).toEqual({ foot: 0, side: 0 });
    expect((await strip.boundingBox())!.width).toBe(page.viewportSize()!.width);

    // Turned as most mice only turn, the wheel moves the strip along.
    await strip.hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  }
);

test("the Tab in front is scrolled into view whenever another comes to the front (#500)", async ({
  page
}) => {
  const strip = page.locator("#tabStrip");
  /** Whether the front Tab lies wholly inside the strip's visible width. */
  const frontShown = () =>
    page.evaluate(() => {
      const { document } = globalThis;
      const shown = document.getElementById("tabStrip")!.getBoundingClientRect();
      const front = document.querySelector("#tabStrip .tab.focused")!.getBoundingClientRect();
      return front.left >= shown.left && front.right <= shown.right;
    });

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
  await strip.evaluate((el) => {
    el.scrollLeft = 0;
  });
  await hostSays(page, windowState(manyTabs(30, 17)));
  expect(await strip.evaluate((el) => el.scrollLeft)).toBe(0);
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
