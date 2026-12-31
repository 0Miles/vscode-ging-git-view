import { expect, type Page, test } from "@playwright/test";

import { harnessPage, hostSays, pageErrors, posted } from "./harness";

// The branch cleanup dialog in a real browser: the deep check that starts by
// itself redraws its list under the user, and the deletion after it is drawn as
// a bar. jsdom lays out neither. On both entries: VS Code has this dialog too.

const candidate = (ref: string, facts: Record<string, boolean>) => ({
  ref,
  isRemote: ref.startsWith("remotes/"),
  facts: { merged: false, redundant: false, inactive: false, ...facts }
});
const payload = (candidates: unknown[]) => ({
  candidates,
  defaultBranch: "main",
  defaultBranchDate: 1_700_000_000,
  remotesHidden: false,
  scannable: 4
});
const idle = Array.from({ length: 40 }, (_, n) => ({
  ...candidate(`topic/${n}`, { inactive: true }),
  lastActivitySec: 1_700_000_000
}));

/** What the page last asked with `command`. */
const lastAsked = async (page: Page, command: string) =>
  (await posted(page)).findLast((message) => message.command === command) as
    | { token: number; repo: string }
    | undefined;

for (const entry of ["vscode", "desktop"] as const) {
  test.describe(entry, () => {
    let errors: string[];
    test.beforeEach(async ({ page }) => {
      errors = pageErrors(page);
      await page.goto(harnessPage(entry));
      await expect(page.locator("#commitTable tr.commit")).toHaveCount(3);
    });
    test.afterEach(() => {
      expect(errors).toEqual([]);
    });

    /** Open the dialog as the graph's own menu does. */
    const open = async (page: Page, candidates: unknown[]) => {
      const repo = (await lastAsked(page, "loadCommits"))!.repo;
      await hostSays(page, {
        command: "showBranchCleanup",
        repo,
        seq: 1,
        payload: payload(candidates)
      });
      await expect(page.locator("#dialog h2")).toBeVisible();
    };

    test("the deep check's answer leaves the scroll and the focus where they were", async ({
      page
    }) => {
      await page.setViewportSize({ width: 800, height: 520 });
      await open(page, idle);
      const dialog = page.locator("#dialog");
      const box = dialog.locator('input[data-ref="topic/20"]');
      await box.focus();
      await box.scrollIntoViewIfNeeded();
      const scrolled = () => dialog.locator("#cleanupList").evaluate((list) => list.scrollTop);
      const before = await scrolled();
      expect(before).toBeGreaterThan(0);
      await expect(dialog.locator("#cleanupScan")).toBeVisible();

      await hostSays(page, {
        command: "branchCleanupScan",
        token: (await lastAsked(page, "branchCleanupScan"))!.token,
        payload: payload([...idle, candidate("squashed", { redundant: true })]),
        cancelled: false
      });
      await expect(dialog.locator('input[data-ref="squashed"]')).toBeChecked();
      await expect(dialog.locator("#cleanupScan")).toBeHidden();
      await expect(box).toBeFocused();
      expect(await scrolled()).toBe(before);
      // The buttons stay in the window however long the list is.
      await expect(dialog.locator("#dialogAction")).toBeInViewport({ ratio: 1 });
    });

    test("the deletion is a bar: solid when over, stripes for the one at work", async ({
      page
    }) => {
      const merged = ["a", "b", "c", "d"].map((name) => candidate(name, { merged: true }));
      await open(page, merged);
      await page.locator("#dialogAction").click();
      const says = (ref: string, state: string) =>
        hostSays(page, { command: "deleteBranchesProgress", ref, state });
      await says("a", "running");
      await says("a", "done");
      await says("b", "failed");
      await says("c", "running");
      const bar = page.locator("#dialog").getByRole("progressbar");
      const [track, done, running] = await Promise.all(
        [bar, bar.locator(".progressBarDone"), bar.locator(".progressBarRunning")].map(
          async (part) => (await part.boundingBox())!
        )
      );
      expect(done.width / track.width).toBeCloseTo(0.5, 2);
      expect(running.x).toBeCloseTo(done.x + done.width, 0);
      expect(running.width / track.width).toBeCloseTo(0.25, 2);
      await expect(page.locator('#dialog [data-state="failed"]')).toHaveCount(1);
    });
  });
}
