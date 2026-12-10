/* The window the desktop app's settings open in (#397): one at most, brought
 * forward when asked for again. Its page is a page kind of the desktop entry
 * (`data-ging-page="settings"`), served at `ging://app/settings`; what the page
 * asks is answered by `createSettingsPageHandler`. What is sent to a page that
 * has yet to say it listens (`settingsPageReady`) would be lost, so it waits
 * until the page does (#524) — a page reloaded included, whose listener is
 * down again until it says so once more (#630). */

import type { BrowserWindow, WebContents } from "electron";

import type { HostLogger, Opener } from "@ging/core/host/ports";
import {
  SETTING_PARAM,
  SETTINGS_PAGE_READY,
  type SettingsHostMessage,
  type SettingsResponse
} from "@ging/webview/desktop/settings/protocol";

import { CHANNELS } from "./channels";
import { keepPageInPlace } from "./pageGuard";

export type SettingsWindow = {
  /** Open the settings, or bring the window they are in forward. */
  open(): void;
  /** Open the settings at setting `key`'s row, or bring the window forward
   *  and show that row there, with the value the app holds now — a write made
   *  elsewhere since included. An open window is not reloaded: what is typed
   *  and not yet sent in its other rows stays. */
  reveal(key: string): void;
  /** Show an open window the value setting `key` holds now, as written —
   *  over whatever is typed and not yet sent in that row, since sending it
   *  would write over the new value (#446). Nothing, when no window is open:
   *  one opened later is served the value then. One whose page has yet to
   *  listen is told once it does (#524). */
  updated(key: string): void;
  /** Hand the settings a message `sender` posted; anything not from the
   *  settings window's page answers false and is left to whoever else it is
   *  for. The page's word that it listens is the window's own; the rest goes
   *  to `handle`. */
  deliver(sender: WebContents, message: unknown): boolean;
};

export function createSettingsWindow({
  url,
  createWindow,
  handle,
  opener,
  logger,
  valueOf
}: {
  /** The settings page's address. */
  url: string;
  /** What the app holds for setting `key` now, as the page shows it. */
  valueOf: (key: string) => unknown;
  /** A window as the app makes them: themed, with the preload. */
  createWindow: () => BrowserWindow;
  /** What the page posted, and how to answer it. */
  handle: (message: unknown, reply: (message: SettingsResponse) => void) => Promise<void>;
  /** A link out of the page — a description's link to the web — goes here;
   *  nothing else leaves the page. */
  opener: Pick<Opener, "openExternalUrl">;
  logger: Pick<HostLogger, "logError">;
}): SettingsWindow {
  let win: BrowserWindow | null = null;
  /** Whether `win`'s page has its `message` listener up: until it does,
   *  anything sent to it is lost, so what would be is held below. */
  let listening = false;
  /** The settings whose value the page is to be told once it listens — each
   *  once, as it is then, however often it was written meanwhile. */
  const held = new Set<string>();
  /** The setting whose row the page is to show once it listens; the last one
   *  asked for, over the one its URL names. */
  let heldReveal: string | null = null;

  /** The window, brought forward; `null` when there is none yet. */
  const raise = (): BrowserWindow | null => {
    if (win === null) return null;
    if (win.isMinimized()) win.restore();
    win.focus();
    return win;
  };

  /** Open a window on `at`. */
  const create = (at: string) => {
    const opened = createWindow();
    win = opened;
    listening = false;
    held.clear();
    heldReveal = null;
    // A link to another setting moves within the page, which is no navigation;
    // anything else stays as every page of the app does: what leaves it is the
    // opener's to decide.
    keepPageInPlace(opened.webContents, opener);
    // The page starting to load anew — a reload — has yet to put its listener
    // up again, as `main.ts` takes a Tab's page to. A move within the page is
    // no new page: it listens on.
    opened.webContents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (win === opened) listening = false;
    });
    opened.on("closed", () => {
      win = null;
    });
    void opened.loadURL(at);
  };

  /** Send `message` to the page of `shown`, unless it is gone. */
  const send = (shown: BrowserWindow, message: SettingsHostMessage) => {
    if (!shown.webContents.isDestroyed()) shown.webContents.send(CHANNELS.hostMessage, message);
  };
  /** Tell the page of `shown` the value `key` holds now. */
  const pushValue = (shown: BrowserWindow, key: string) =>
    send(shown, { command: "settingUpdated", key, value: valueOf(key), error: null });
  /** The page of `shown` says it listens: told what was held for it. */
  const pageListens = (shown: BrowserWindow) => {
    if (listening) return;
    listening = true;
    for (const key of held) pushValue(shown, key);
    if (heldReveal !== null) send(shown, { command: "revealSetting", key: heldReveal });
    held.clear();
    heldReveal = null;
  };

  return {
    open: () => {
      if (raise() === null) create(url);
    },
    reveal: (key) => {
      const shown = raise();
      if (shown === null) {
        // A new page, which scrolls the setting its query names into view.
        create(`${url}?${SETTING_PARAM}=${encodeURIComponent(key)}`);
        return;
      }
      // Not reloaded, which would drop what is typed and not yet sent in its
      // other rows: told the value now, then to show the row.
      if (!listening) {
        held.add(key);
        heldReveal = key;
        return;
      }
      pushValue(shown, key);
      send(shown, { command: "revealSetting", key });
    },
    updated: (key) => {
      if (win === null) return;
      if (listening) pushValue(win, key);
      else held.add(key);
    },
    deliver(sender, message) {
      if (win === null || sender !== win.webContents) return false;
      const shown = win;
      if ((message as { command?: unknown } | null)?.command === SETTINGS_PAGE_READY) {
        pageListens(shown);
        return true;
      }
      const reply = (answer: SettingsResponse) => send(shown, answer);
      handle(message, reply).catch((e: unknown) =>
        logger.logError(`settings: handling a message failed: ${String(e)}`)
      );
      return true;
    }
  };
}
