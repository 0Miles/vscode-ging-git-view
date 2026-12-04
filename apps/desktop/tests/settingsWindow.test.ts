import type { BrowserWindow, WebContents } from "electron";
import { describe, expect, it } from "vitest";

import { CHANNELS } from "@ging/desktop/channels";
import { createSettingsWindow } from "@ging/desktop/settingsWindow";

// The settings window (#397) as Show Setting reaches it (#398): a window of
// its own at the setting's row, or — when one is open already — that window
// brought forward and told to show the row, never reloaded, so what is typed
// and not yet sent in it stays. Electron's window is a fake that records what
// it was asked (ADR-0032: no test drives a real one but the E2E).

const URL = "ging://app/settings";
const KEY = "ging-git-view.pullRequests.providers";

/** A window that records what it was asked to do. */
function fakeWindow(minimized = false) {
  const did: unknown[][] = [];
  const onClosed: (() => void)[] = [];
  const window = {
    isMinimized: () => minimized,
    restore: () => did.push(["restore"]),
    focus: () => did.push(["focus"]),
    loadURL: async (url: string) => {
      did.push(["loadURL", url]);
    },
    on: (event: string, listener: () => void) => {
      if (event === "closed") onClosed.push(listener);
      return window;
    },
    webContents: {
      setWindowOpenHandler: () => {},
      on: () => {},
      isDestroyed: () => false,
      send: (channel: string, message: unknown) => did.push(["send", channel, message])
    }
  };
  return {
    window: window as unknown as BrowserWindow,
    did,
    /** The user closes it. */
    close: () => onClosed.forEach((listener) => listener())
  };
}

function setUp(minimized?: boolean) {
  const windows: ReturnType<typeof fakeWindow>[] = [];
  /** What the app holds now, per setting. */
  const values = new Map<string, unknown>([[KEY, [{ host: "git.example.com", type: "gitea" }]]]);
  /** What reached `handle`. */
  const handled: unknown[] = [];
  const settings = createSettingsWindow({
    url: URL,
    createWindow: () => {
      const made = fakeWindow(minimized);
      windows.push(made);
      return made.window;
    },
    handle: async (message) => {
      handled.push(message);
    },
    opener: { openExternalUrl: () => {} },
    logger: { logError: () => {} },
    valueOf: (key) => values.get(key)
  });
  /** The newest window's page, once it has its `message` listener up, says so. */
  const pageReady = () =>
    settings.deliver(windows.at(-1)!.window.webContents as unknown as WebContents, {
      command: "settingsPageReady"
    });
  /** What the newest window was sent, from the `did` entry `from` on. */
  const sent = (from = 0) =>
    windows
      .at(-1)!
      .did.slice(from)
      .filter((entry) => entry[0] === "send")
      .map((entry) => entry[2]);
  return { settings, windows, values, handled, pageReady, sent };
}

describe("Show Setting in the settings window", () => {
  it("opens a window at the setting's row when none is open", () => {
    const { settings, windows } = setUp();

    settings.reveal(KEY);

    expect(windows).toHaveLength(1);
    expect(windows[0].did).toEqual([["loadURL", `${URL}?setting=${encodeURIComponent(KEY)}`]]);
  });

  it("brings an open window forward and shows the row there with its value now, without reloading it", () => {
    const { settings, windows, pageReady } = setUp(true);
    settings.open();
    pageReady();
    windows[0].did.length = 0;

    settings.reveal(KEY);

    expect(windows).toHaveLength(1);
    expect(windows[0].did).toEqual([
      ["restore"],
      ["focus"],
      [
        "send",
        CHANNELS.hostMessage,
        {
          command: "settingUpdated",
          key: KEY,
          value: [{ host: "git.example.com", type: "gitea" }],
          error: null
        }
      ],
      ["send", CHANNELS.hostMessage, { command: "revealSetting", key: KEY }]
    ]);
  });
});

/** The providers, as written while the page loads. */
const PROVIDERS_NOW = [{ host: "git.example.com", type: "custom" }];
/** The `settingUpdated` telling the page `key` holds `value`. */
const valueNow = (key: string, value: unknown) => ({
  command: "settingUpdated",
  key,
  value,
  error: null
});

// A page that has yet to put up its `message` listener hears nothing sent to
// it (#524): what is sent between `loadURL` and the page saying it listens
// waits, and is sent once it does — each setting once, as it is then.
describe("the settings window while its page loads", () => {
  it("holds a setting updated before the page listens, and sends its value then, once", () => {
    const { settings, values, pageReady, sent } = setUp();
    settings.open();

    settings.updated(KEY);
    values.set(KEY, PROVIDERS_NOW);
    settings.updated(KEY);
    settings.updated("ging-git-view.show.tags");
    values.set("ging-git-view.show.tags", false);
    expect(sent()).toEqual([]);

    pageReady();

    expect(sent()).toEqual([
      valueNow(KEY, PROVIDERS_NOW),
      valueNow("ging-git-view.show.tags", false)
    ]);
  });

  it("holds a setting revealed before the page listens, and shows its row once it does", () => {
    const { settings, values, pageReady, sent } = setUp();
    settings.open();

    settings.reveal(KEY);
    values.set(KEY, PROVIDERS_NOW);
    expect(sent()).toEqual([]);

    pageReady();

    expect(sent()).toEqual([valueNow(KEY, PROVIDERS_NOW), { command: "revealSetting", key: KEY }]);
  });

  it("holds an update to a window opened at a setting, as for any other", () => {
    const { settings, values, pageReady, sent } = setUp();
    settings.reveal(KEY);
    values.set(KEY, PROVIDERS_NOW);

    settings.updated(KEY);
    expect(sent()).toEqual([]);

    pageReady();

    // Its row is the one its URL names already; only the value is sent.
    expect(sent()).toEqual([valueNow(KEY, PROVIDERS_NOW)]);
  });

  it("sends at once once the page listens, and nothing held a second time", () => {
    const { settings, windows, pageReady, sent } = setUp();
    settings.open();
    settings.updated(KEY);
    pageReady();
    const from = windows[0].did.length;

    settings.updated(KEY);
    pageReady();

    expect(sent(from)).toEqual([valueNow(KEY, [{ host: "git.example.com", type: "gitea" }])]);
  });

  it("does not hand the page's word that it listens to the settings' handler", () => {
    const { settings, handled, pageReady } = setUp();
    settings.open();

    expect(pageReady()).toBe(true);

    expect(handled).toEqual([]);
  });

  it("holds again for the page of a window opened after the last was closed", () => {
    const { settings, windows, pageReady, sent } = setUp();
    settings.open();
    pageReady();
    windows[0].close();

    settings.open();
    settings.updated(KEY);

    expect(windows).toHaveLength(2);
    expect(sent()).toEqual([]);
    pageReady();
    expect(sent()).toEqual([valueNow(KEY, [{ host: "git.example.com", type: "gitea" }])]);
  });
});
