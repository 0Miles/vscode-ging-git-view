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
      on: () => {},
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
    close: () => onClosed.forEach((listener) => listener())
  };
}
