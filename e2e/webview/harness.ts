import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type { Locator, Page } from "@playwright/test";

export const ROOT = path.resolve(__dirname, "../..");

/** The folder the global setup builds every page into, one folder a page. */
export const HARNESS_OUT = path.join(ROOT, "out", "webview-harness");

/** The variable the global setup hands the specs, set to when it started
 *  building the pages (ms since the epoch): a page is loaded only in a run
 *  whose global setup built it, never one an earlier build left (#603). */
export const BUILT_AT = "GING_WEBVIEW_HARNESS_BUILT_AT";

/** The webview's entries the harness builds a page for (ADR-0031). */
export const ENTRIES = ["vscode", "desktop"] as const;
export type Entry = (typeof ENTRIES)[number];

/** The desktop entry's own pages besides the graph: its settings page (#397),
 *  the window's page (#393) and a new tab's page (#501), each in
 *  out/webview-harness/desktop-<page>/. */
export const DESKTOP_PAGES = ["settings", "window", "welcome"] as const;
export type DesktopPage = (typeof DESKTOP_PAGES)[number];

const run = promisify(execFile);

/** Build a harness page through the script's own command line. */
async function runHarness(...args: string[]): Promise<void> {
  await run(process.execPath, [path.join(ROOT, "scripts", "webview-harness.js"), ...args]);
}

/** Every spec's pages, built afresh: the folder an earlier build left is
 *  emptied first, so nothing a spec loads comes from before this build. Each
 *  page is built into a folder of its own, so they are built side by side.
 *  Says when it started under BUILT_AT, which the workers inherit. */
export async function buildPages(): Promise<void> {
  const startedAt = Date.now();
  fs.rmSync(HARNESS_OUT, { recursive: true, force: true });
  await Promise.all([...ENTRIES.map(buildHarness), ...DESKTOP_PAGES.map(buildDesktopPage)]);
  process.env[BUILT_AT] = String(startedAt);
}

/** The file:// URL of the page the global setup built into
 *  out/webview-harness/<dir>/; refused outside a run whose global setup built
 *  it, where the page there is whatever an earlier build left. Ask for it in a
 *  test or a hook, not at a spec's top level: the runner loads the specs to
 *  list them before the global setup runs. */
function pageUrl(dir: string): string {
  if (!process.env[BUILT_AT]) {
    throw new Error(
      `The webview harness page ${dir} was not built by this run: run the specs ` +
        "with `pnpm run test:e2e:webview` (playwright test -c e2e/webview), whose " +
        "global setup builds them, not with a config that skips it."
    );
  }
  return pathToFileURL(path.join(HARNESS_OUT, dir, "index.html")).href;
}

/** Build the harness page for `entry` into out/webview-harness/<entry>/. */
export function buildHarness(entry: Entry): Promise<void> {
  return runHarness(`--entry=${entry}`);
}

/** The file:// URL of `entry`'s harness page, built by the global setup. */
export function harnessPage(entry: Entry): string {
  return pageUrl(entry);
}

/** Build one of the desktop entry's own pages into
 *  out/webview-harness/desktop-<page>/. */
export function buildDesktopPage(page: DesktopPage): Promise<void> {
  return runHarness("--entry=desktop", `--page=${page}`);
}

/** The file:// URL of one of the desktop entry's own pages, built by the
 *  global setup. */
export function desktopPage(page: DesktopPage): string {
  return pageUrl(`desktop-${page}`);
}

/** What goes wrong on the page from now on, thrown or logged as an error: the
 *  specs hold it to nothing, ever. */
export function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  return errors;
}

/** A message from the host, delivered to the page as the desktop preload
 *  delivers one. */
export async function hostSays(page: Page, data: unknown): Promise<void> {
  await page.evaluate((message) => {
    globalThis.dispatchEvent(new MessageEvent("message", { data: message }));
  }, data);
}

/** What the page posted to its host, in order: all of it, or only what it
 *  posted under `command`. */
export function posted(page: Page, command?: string): Promise<Record<string, unknown>[]> {
  return page.evaluate((wanted) => {
    const { harnessRequests } = globalThis as unknown as {
      harnessRequests: Record<string, unknown>[];
    };
    return wanted === undefined
      ? harnessRequests
      : harnessRequests.filter((m) => m.command === wanted);
  }, command);
}

/** A test's details when it measures a scrollbar (#500): its tag sends it to
 *  the project whose browser draws them (playwright.config.ts), and keeps it
 *  out of the one whose browser does not. */
export const DRAWS_SCROLLBARS = { tag: "@scrollbars" };

/** How thick the desktop pages draw a scrollbar (#500), in px: VS Code's
 *  webview scrollbar (`::-webkit-scrollbar` 10px in VS Code's webview
 *  `index.html`). */
export const DESKTOP_SCROLLBAR = 10;

/** How much of `element` its scrollbars take, in px: along its foot and down
 *  its side. Its box less its borders and what it has room for inside. */
export function scrollbarsOf(element: Locator): Promise<{ foot: number; side: number }> {
  return element.evaluate((el: HTMLElement) => {
    const s = globalThis.getComputedStyle(el);
    const [top, right, bottom, left] = [
      s.borderTopWidth,
      s.borderRightWidth,
      s.borderBottomWidth,
      s.borderLeftWidth
    ].map(parseFloat);
    return {
      foot: el.offsetHeight - el.clientHeight - top - bottom,
      side: el.offsetWidth - el.clientWidth - left - right
    };
  });
}

/** The repository the harness's graph shows. */
export function harnessRepo(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      (globalThis as unknown as { viewState: { lastActiveRepo: string } }).viewState.lastActiveRepo
  );
}

/** The side views' column's width, as the page's stylesheet declares it. */
export function sideViewWidth(page: Page): Promise<number> {
  return page.evaluate(() =>
    parseFloat(
      globalThis
        .getComputedStyle(globalThis.document.documentElement)
        .getPropertyValue("--ging-side-view-width")
    )
  );
}
