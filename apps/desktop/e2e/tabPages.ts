import { type ElectronApplication, expect, type Page } from "@playwright/test";

/**
 * The pages of the desktop window (#393), as Playwright sees them: every
 * `webContents` is a page of the app's, the window's own — the tab strip —
 * and each Tab's view's, a new tab's Welcome page (#501) and the settings
 * among them. They are
 * told apart by URL, which is the product's own: `ging://app/` for the
 * window's, `ging://app/tab?id=N` for Tab N's, and by the kind of page each
 * says it is (ADR-0032: E2E reads only what the product has).
 */

/** The app's path a page's URL names — `/`, `/tab` — and the
 *  Tab id it carries, if any. */
function addressOf(url: string): { path: string; tab: number | null } | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "ging:") return null;
  const id = parsed.searchParams.get("id");
  return { path: parsed.pathname, tab: id === null ? null : Number(id) };
}

/** The first page whose address `matches`, once there is one: pages appear
 *  in no particular order, so the first window may be any of them. */
async function pageAt(
  app: ElectronApplication,
  matches: (address: { path: string; tab: number | null }) => boolean,
  timeout?: number
): Promise<Page> {
  const find = () =>
    app.windows().find((page) => {
      const address = addressOf(page.url());
      return address !== null && matches(address);
    });
  await expect.poll(() => find() !== undefined, { timeout }).toBe(true);
  return find()!;
}

/** The window's own page: the tab strip. */
export async function windowPage(app: ElectronApplication): Promise<Page> {
  const page = await pageAt(app, ({ path }) => path === "/");
  await expect(page.locator("html")).toHaveAttribute("data-ging-page", "window");
  return page;
}

/** The page of Tab `id`, once its view has it. */
export function tabPage(app: ElectronApplication, id: number): Promise<Page> {
  return pageAt(app, ({ path, tab }) => path === "/tab" && tab === id);
}

/** The strip's entries: each Tab's id and title, and which one is focused. */
export async function stripTabs(
  window: Page
): Promise<{ id: number; title: string; focused: boolean }[]> {
  return window.locator("#tabStrip .tab").evaluateAll((tabs) =>
    tabs.map((tab) => ({
      id: Number((tab as HTMLElement).dataset.tabId),
      title: tab.querySelector(".tabTitle")?.textContent ?? "",
      focused: tab.classList.contains("focused")
    }))
  );
}

/** Bring Tab `id` to the front, by its entry on the strip. */
export async function focusTab(window: Page, id: number): Promise<void> {
  const entry = window.locator(`#tabStrip .tab[data-tab-id="${id}"]`);
  await entry.click();
  await expect(entry).toContainClass("focused");
}

/** The focused Tab's page, once the strip shows `count` Tabs and the focused
 *  one is a repository's: a repository a launch names takes the place of the
 *  new tab the window starts on (#501), so until it does, that new tab is the
 *  one in front. Within `FIRST_GRAPH_BUDGET_MS`: the Tab coming, from a launch
 *  or a clone's end, is the start of its repository's first graph (#633). */
export async function focusedTabPage(app: ElectronApplication, count = 1): Promise<Page> {
  const window = await windowPage(app);
  const budget = { timeout: FIRST_GRAPH_BUDGET_MS };
  await expect(window.locator("#tabStrip .tab")).toHaveCount(count, budget);
  await expect(window.locator("#tabStrip .tab.focused")).not.toHaveClass(/newTab|settings/, budget);
  const id = Number(await window.locator("#tabStrip .tab.focused").getAttribute("data-tab-id"));
  return pageAt(app, ({ path, tab }) => path === "/tab" && tab === id, FIRST_GRAPH_BUDGET_MS);
}

/**
 * How long a Tab's first graph may take to draw, from the app's start or a
 * clone's end: the page starting, then its first git (`loadBranches`, then
 * `loadCommits` and its `git log`). Not Playwright's 5 s default, which it
 * once used by omission: on Windows 11 with every core busy (other E2E runs
 * and dev servers beside it, about 59 node processes), the page still said
 * Loading… after 5 s in 5 of 60 tests (#490), and on a Windows machine with
 * every core busy a graph took 3.8–8.5 s to draw a reload, the same two git
 * loads (`AMEND_DRAWN_BUDGET_MS`, workingTree.spec.ts). Measured since with
 * each step written out (`firstGraph step`, firstGraphTimes.ts): on macOS (Apple silicon, 10
 * cores) idle, the first row 0.3–0.4 s after the page started, each step at
 * most 0.2 s; on the same machine at 88–98% CPU (12 busy processes, the
 * listed tests three times each, 24 first graphs) 0.4–1.1 s, `loadBranches`
 * the slowest step at 0.2–0.5 s, none near 5 s. Which step takes Windows past
 * 5 s is to be read off the same lines there (#490's status record). About
 * three and a half times the Windows reload's worst; the same budget as a
 * page's first diff (`FIRST_DIFF_BUDGET`).
 */
export const FIRST_GRAPH_BUDGET_MS = 30_000;

/**
 * How long a question git asks once it has started — a credential, ssh's
 * host key — may take to be asked in the page: git starting, reaching the
 * remote, starting the askpass helper (the app's own binary in its helper mode), and
 * the helper reaching the page. Not Playwright's 5 s default, which it once
 * used by omission (#490, from #470's review). On a Windows machine at 85%
 * CPU, other E2E runs beside it, an askpass question took 2 s to be asked, a
 * clone with its two questions 6–11 s, and the default 5 s ran out in 4 of 10
 * runs; on CI's ubuntu runner the clone took 0.9 s (phaseC.spec.ts's
 * `GIT_WORK`, measured for #473). On CI's macOS runner, with the installed
 * app, askpass.spec.ts took 2.7-10.2 s from its first graph to its end in 37
 * passing runs, and its first question once was not there after 5 s (#766).
 * The same budget as `GIT_WORK`.
 */
export const GIT_PROMPT_BUDGET_MS = 30_000;

/**
 * Wait for `page`'s first graph: its first commit row, or `commits` rows, drawn
 * within `FIRST_GRAPH_BUDGET_MS`. How long each step of it took — the page's
 * own to its first row included — the app writes to its log and launch.ts to
 * the output (`firstGraph step`), whether this wait passes or not.
 */
export async function firstGraphDrawn(page: Page, commits?: number): Promise<void> {
  const rows = page.locator("#commitTable tr.commit");
  const budget = { timeout: FIRST_GRAPH_BUDGET_MS };
  if (commits === undefined) await expect(rows.first()).toBeVisible(budget);
  else await expect(rows).toHaveCount(commits, budget);
}

/** The page of new tab `id`, once its view shows the Welcome page (#501). */
export async function newTabPage(app: ElectronApplication, id: number): Promise<Page> {
  const page = await tabPage(app, id);
  await expect(page.locator("html")).toHaveAttribute("data-ging-page", "welcome");
  return page;
}

/** The focused Tab's page, once the strip shows `count` Tabs and the focused
 *  one is a new tab showing the Welcome page (#501). */
export async function focusedNewTabPage(app: ElectronApplication, count = 1): Promise<Page> {
  const window = await windowPage(app);
  await expect(window.locator("#tabStrip .tab")).toHaveCount(count);
  await expect(window.locator("#tabStrip .tab.focused")).toHaveClass(/newTab/);
  const id = Number(await window.locator("#tabStrip .tab.focused").getAttribute("data-tab-id"));
  return newTabPage(app, id);
}

/** The strip holds one Tab, a new tab (#501): the window is never empty. */
export async function expectOnlyNewTab(window: Page): Promise<void> {
  await expect(window.locator("#tabStrip .tab")).toHaveCount(1);
  await expect(window.locator("#tabStrip .tab.newTab")).toHaveCount(1);
}

/** Note, from now on, which page the app last handed the keyboard to
 *  (`WebContents.focus()`). Playwright types over CDP, which reaches a page
 *  whether it has the keyboard or not, and the test's windows never take it
 *  from the user (quietWindows.js), so `isFocused()` says nothing: the call
 *  itself is what is read. */
export function noteKeyboard(electronApp: ElectronApplication): Promise<void> {
  return electronApp.evaluate(({ webContents }) => {
    const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]) as {
      focus(this: { id: number }): void;
    };
    const focus = proto.focus;
    const noted = globalThis as { gingKeyboardTo?: number };
    proto.focus = function (this: { id: number }) {
      noted.gingKeyboardTo = this.id;
      return focus.call(this);
    };
  });
}

/** The page of Tab `id` was the last handed the keyboard (`noteKeyboard`). */
export function keyboardInTab(electronApp: ElectronApplication, id: number): Promise<boolean> {
  return electronApp.evaluate(({ webContents }, tab) => {
    const noted = (globalThis as { gingKeyboardTo?: number }).gingKeyboardTo;
    const page = webContents
      .getAllWebContents()
      .find(
        (contents) =>
          new URL(contents.getURL() || "about:blank").searchParams.get("id") === String(tab)
      );
    return page !== undefined && page.id === noted;
  }, id);
}

/** Forget which page the app last handed the keyboard to (`noteKeyboard`):
 *  what is read next is only what comes after. */
export function forgetKeyboard(electronApp: ElectronApplication): Promise<void> {
  return electronApp.evaluate(() => {
    delete (globalThis as { gingKeyboardTo?: number }).gingKeyboardTo;
  });
}
