import { expect, test } from "@playwright/test";

import {
  DESKTOP_SCROLLBAR,
  desktopPage,
  DRAWS_SCROLLBARS,
  hostSays,
  pageErrors,
  posted,
  scrollbarsOf
} from "./harness";

// A new tab's page (#501) in a real browser: the Welcome page, filling the
// new tab's view, whose prompts come up in the host prompt overlay and whose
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
  strings: {
    openFolder: "Open Folder...",
    cloneRepo: "Clone Repository...",
    initRepo: "Initialize Repository...",
    recent: "Recent",
    noRecent: "Repositories you open are listed here.",
    missing: "Not found",
    forget: "Remove from Recent"
  }
};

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
  "a Welcome page longer than the window scrolls on the desktop's thin scrollbar (#500)",
  DRAWS_SCROLLBARS,
  async ({ page }) => {
    const recent = Array.from({ length: 60 }, (_, n) => ({
      path: `/repos/r${n}`,
      name: `r${n}`,
      missing: false
    }));
    await hostSays(page, welcomeState({ ...WELCOME, recent }));
    const welcome = page.locator("#welcome");
    expect(await welcome.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);

    expect(await scrollbarsOf(welcome)).toEqual({ foot: 0, side: DESKTOP_SCROLLBAR });
  }
);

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
  await expect(welcome.locator("h2")).toHaveText("Unable to load GING");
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
