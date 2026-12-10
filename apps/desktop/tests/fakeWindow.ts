import type { BrowserWindow } from "electron";
import { expect } from "vitest";

import { CHANNELS } from "@ging/desktop/channels";

/**
 * A settings window that records what it was asked to do (ADR-0032: no test
 * drives a real Electron window but the E2E). Its page is only ever sent the
 * host's messages, on `CHANNELS.hostMessage`.
 */
export function fakeWindow(minimized = false) {
  /** Every call, in order: `["restore"]`, `["loadURL", url]`, `["send", channel, message]`. */
  const did: unknown[][] = [];
  /** What its page was sent, in order. */
  const sent: unknown[] = [];
  /** The URLs it loaded, in order. */
  const loaded: string[] = [];
  const onClosed: (() => void)[] = [];
  type Navigation = { isMainFrame: boolean; isSameDocument: boolean };
  /** Its page's `did-start-navigation` listeners. */
  const onNavigation: ((details: Navigation) => void)[] = [];
  const window = {
    isMinimized: () => minimized,
    restore: () => did.push(["restore"]),
    focus: () => did.push(["focus"]),
    loadURL: async (url: string) => {
      did.push(["loadURL", url]);
      loaded.push(url);
    },
    on: (event: string, listener: () => void) => {
      if (event === "closed") onClosed.push(listener);
      return window;
    },
    webContents: {
      setWindowOpenHandler: () => {},
      on: (event: string, listener: (details: Navigation) => void) => {
        if (event === "did-start-navigation") onNavigation.push(listener);
      },
      isDestroyed: () => false,
      send: (channel: string, message: unknown) => {
        expect(channel).toBe(CHANNELS.hostMessage);
        did.push(["send", channel, message]);
        sent.push(message);
      }
    }
  };
  return {
    window: window as unknown as BrowserWindow,
    did,
    sent,
    loaded,
    /** The user closes it. */
    close: () => onClosed.forEach((listener) => listener()),
    /** Its page starts a navigation: a reload of the whole page, as the user's
     *  own, unless `sameDocument` — a move within it, a link to another row. */
    navigate: (sameDocument = false) =>
      onNavigation.forEach((listener) =>
        listener({ isMainFrame: true, isSameDocument: sameDocument })
      )
  };
}
