/* The desktop app's settings (#397) as its main process shows them: in a Tab
 * of the main window, one at most (`TabWindow.openSettings`), brought forward
 * when asked for again. The Tab's page is a page kind of the desktop entry
 * (`data-ging-page="settings"`); what the page asks is answered by
 * `createSettingsPageHandler`. What is sent to a page that has yet to say it
 * listens (`settingsPageReady`) would be lost, so it waits until the page does
 * (#524) — a page reloaded included, whose listener is down again until it
 * says so once more (#630). */

import type { HostLogger } from "@ging/core/host/ports";
import {
  SETTINGS_PAGE_READY,
  type SettingsHostMessage,
  type SettingsResponse
} from "@ging/webview/desktop/settings/protocol";

/** The settings page in the Tab's view, as the Tab runs it. */
export type SettingsTabPage = {
  /** What the page posted: its word that it listens is taken here, the rest
   *  goes to `handle`. */
  deliver(message: unknown): void;
  /** The page starts to load, the first time or again: until it says it
   *  listens, what is sent to it is held. */
  pageLoading(): void;
  /** The Tab closed. */
  dispose(): void;
};

export type SettingsTabHost = {
  /** Open the settings, or bring the Tab they are in forward. */
  open(): void;
  /** Open the settings at setting `key`'s row, or bring their Tab forward and
   *  show that row there, with the value the app holds now — a write made
   *  elsewhere since included. An open page is not reloaded: what is typed
   *  and not yet sent in its other rows stays. */
  reveal(key: string): void;
  /** Show an open page the value setting `key` holds now, as written — over
   *  whatever is typed and not yet sent in that row, since sending it would
   *  write over the new value (#446). Nothing, when the settings are not open:
   *  a page opened later is served the value then. One that has yet to listen
   *  is told once it does (#524). */
  updated(key: string): void;
  /** The page of a settings Tab just opened, `post` sending into it. */
  page(post: (message: SettingsHostMessage) => void): SettingsTabPage;
};

export function createSettingsTab({
  openTab,
  handle,
  logger,
  valueOf
}: {
  /** Open the settings' Tab, or bring it forward: one opened asks for its
   *  `page` before this returns. */
  openTab: () => void;
  /** What the app holds for setting `key` now, as the page shows it. */
  valueOf: (key: string) => unknown;
  /** What the page posted, and how to answer it. */
  handle: (message: unknown, reply: (message: SettingsResponse) => void) => Promise<void>;
  logger: Pick<HostLogger, "logError">;
}): SettingsTabHost {
  /** The page of the Tab open now, if one is. */
  type Shown = {
    post: (message: SettingsHostMessage) => void;
    /** Whether it has its `message` listener up: until it does, anything sent
     *  to it is lost, so what would be is held below. */
    listening: boolean;
    /** The settings whose value it is to be told once it listens — each once,
     *  as it is then, however often it was written meanwhile. */
    held: Set<string>;
    /** The setting whose row it is to show once it listens; the last one
     *  asked for. */
    heldReveal: string | null;
  };
  let shown: Shown | null = null;

  /** Tell `page` the value `key` holds now. */
  const pushValue = (page: Shown, key: string) =>
    page.post({ command: "settingUpdated", key, value: valueOf(key), error: null });
  /** `page` says it listens: told what was held for it. */
  const pageListens = (page: Shown) => {
    if (page.listening) return;
    page.listening = true;
    for (const key of page.held) pushValue(page, key);
    if (page.heldReveal !== null) page.post({ command: "revealSetting", key: page.heldReveal });
    page.held.clear();
    page.heldReveal = null;
  };

  return {
    open: openTab,
    reveal: (key) => {
      openTab();
      // The window has gone: there is no Tab to show it in.
      if (shown === null) return;
      if (!shown.listening) {
        shown.held.add(key);
        shown.heldReveal = key;
        return;
      }
      pushValue(shown, key);
      shown.post({ command: "revealSetting", key });
    },
    updated: (key) => {
      if (shown === null) return;
      if (shown.listening) pushValue(shown, key);
      else shown.held.add(key);
    },
    page: (post) => {
      const page: Shown = { post, listening: false, held: new Set(), heldReveal: null };
      shown = page;
      return {
        deliver: (message) => {
          if ((message as { command?: unknown } | null)?.command === SETTINGS_PAGE_READY) {
            pageListens(page);
            return;
          }
          handle(message, page.post).catch((e: unknown) =>
            logger.logError(`settings: handling a message failed: ${String(e)}`)
          );
        },
        pageLoading: () => {
          page.listening = false;
        },
        dispose: () => {
          if (shown === page) shown = null;
        }
      };
    }
  };
}
