import { type ElectronApplication, expect, type Page } from "@playwright/test";

/**
 * The pages of the desktop window (#393), as Playwright sees them: every
 * `webContents` is a page of the app's, the window's own — the tab strip —
 * and each Tab's view's, a new tab's Welcome page among them (#501). They are
 * told apart by URL, which is the product's own: `ging://app/` for the
 * window's, `ging://app/tab?id=N` for Tab N's, and by the kind of page each
 * says it is (ADR-0032: E2E reads only what the product has).
 */

/** The app's path a page's URL names — `/`, `/tab`, `/settings` — and the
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
  matches: (address: { path: string; tab: number | null }) => boolean
): Promise<Page> {
  const find = () =>
    app.windows().find((page) => {
      const address = addressOf(page.url());
      return address !== null && matches(address);
    });
  await expect.poll(() => find() !== undefined).toBe(true);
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

/** The focused Tab's page, once the strip shows `count` Tabs and the focused
 *  one is a repository's: a repository a launch names takes the place of the
 *  new tab the window starts on (#501), so until it does, that new tab is the
 *  one in front. */
export async function focusedTabPage(app: ElectronApplication, count = 1): Promise<Page> {
  const window = await windowPage(app);
  await expect(window.locator("#tabStrip .tab")).toHaveCount(count);
  await expect(window.locator("#tabStrip .tab.focused")).not.toHaveClass(/newTab/);
  const id = Number(await window.locator("#tabStrip .tab.focused").getAttribute("data-tab-id"));
  return tabPage(app, id);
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
