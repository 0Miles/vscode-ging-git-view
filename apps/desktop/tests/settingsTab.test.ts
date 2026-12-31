import { describe, expect, it } from "vitest";

import { createSettingsTab } from "@ging/desktop/settingsTab";

import { withSettingsTab } from "./fakeSettingsTab";

// The settings' Tab (#397) as Show Setting reaches it (#398): opened at the
// setting's row, or — open already — brought forward and told to show the
// row, never reloaded, so what is typed and not yet sent in it stays.

const KEY = "ging-git-view.pullRequests.providers";
const PROVIDERS = [{ host: "git.example.com", type: "gitea" }];
/** The providers, as written while the page loads. */
const PROVIDERS_NOW = [{ host: "git.example.com", type: "custom" }];

function setUp() {
  /** What the app holds now, per setting. */
  const values = new Map<string, unknown>([[KEY, PROVIDERS]]);
  /** What reached `handle`. */
  const handled: unknown[] = [];
  const tab = withSettingsTab((openTab) =>
    createSettingsTab({
      openTab,
      handle: async (message) => {
        handled.push(message);
      },
      logger: { logError: () => {} },
      valueOf: (key) => values.get(key)
    })
  );
  const latest = () => tab.pages.at(-1)!;
  return {
    ...tab,
    values,
    handled,
    /** The page, once it has its `message` listener up, says so. */
    pageReady: () => latest().page.deliver({ command: "settingsPageReady" }),
    /** The page is reloaded. */
    reload: () => latest().page.pageLoading(),
    /** What the page was sent, from the `from`th message on. */
    sent: (from = 0) => latest().sent.slice(from)
  };
}

/** The `settingUpdated` telling the page `key` holds `value`. */
const valueNow = (key: string, value: unknown) => ({
  command: "settingUpdated",
  key,
  value,
  error: null
});
const showRow = { command: "revealSetting", key: KEY };

describe("the settings' Tab", () => {
  it("is one, brought forward when asked for again", () => {
    const { settings, pages, broughtForward } = setUp();
    settings.open();
    settings.open();
    expect(pages).toHaveLength(1);
    expect(broughtForward()).toBe(2);
  });

  it("opens at the setting's row, shown once its page listens", () => {
    const { settings, pages, pageReady, sent } = setUp();
    settings.reveal(KEY);
    expect(pages).toHaveLength(1);
    expect(sent()).toEqual([]);
    pageReady();
    expect(sent()).toEqual([valueNow(KEY, PROVIDERS), showRow]);
  });

  it("open already, comes forward and shows the row with its value now, its page not loaded anew", () => {
    const { settings, pages, pageReady, sent, broughtForward } = setUp();
    settings.open();
    pageReady();

    settings.reveal(KEY);

    expect(pages).toHaveLength(1);
    expect(broughtForward()).toBe(2);
    expect(sent()).toEqual([valueNow(KEY, PROVIDERS), showRow]);
  });

  it("does nothing once the window has gone, and no Tab opens", () => {
    const settings = createSettingsTab({
      openTab: () => {},
      handle: async () => {},
      logger: { logError: () => {} },
      valueOf: () => null
    });
    expect(() => settings.reveal(KEY)).not.toThrow();
    expect(() => settings.updated(KEY)).not.toThrow();
  });
});

// A page that has yet to put up its `message` listener hears nothing sent to
// it (#524): what is sent before the page says it listens waits, and is sent
// once it does — each setting once, as it is then.
describe("the settings' Tab while its page loads", () => {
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

    expect(sent()).toEqual([valueNow(KEY, PROVIDERS_NOW), showRow]);
  });

  it("sends at once once the page listens, and nothing held a second time", () => {
    const { settings, pageReady, sent } = setUp();
    settings.open();
    settings.updated(KEY);
    pageReady();
    const from = sent().length;

    settings.updated(KEY);
    pageReady();

    expect(sent(from)).toEqual([valueNow(KEY, PROVIDERS)]);
  });

  it("does not hand the page's word that it listens to the settings' handler", () => {
    const { settings, handled, pageReady, pages } = setUp();
    settings.open();

    pageReady();
    expect(handled).toEqual([]);

    const message = { command: "setTheme", theme: "dark" };
    pages[0].page.deliver(message);
    expect(handled).toEqual([message]);
  });

  it("holds again for the page of a Tab opened after the last was closed", () => {
    const { settings, pages, close, pageReady, sent } = setUp();
    settings.open();
    pageReady();
    close();
    // Not open: a page opened later is served the value.
    settings.updated(KEY);
    expect(pages[0].sent).toEqual([]);

    settings.open();
    settings.updated(KEY);

    expect(pages).toHaveLength(2);
    expect(sent()).toEqual([]);
    pageReady();
    expect(sent()).toEqual([valueNow(KEY, PROVIDERS)]);
  });
});

// A page reloaded — by the user, as any page can be — has its `message`
// listener down again until it says once more that it listens (#630): what is
// sent meanwhile waits for that, as it does for a page's first load.
describe("the settings' Tab while its page reloads", () => {
  it("holds a setting updated while the page reloads, and sends its value once it listens again", () => {
    const { settings, reload, values, pageReady, sent } = setUp();
    settings.open();
    pageReady();

    reload();
    settings.updated(KEY);
    values.set(KEY, PROVIDERS_NOW);
    expect(sent()).toEqual([]);

    pageReady();

    expect(sent()).toEqual([valueNow(KEY, PROVIDERS_NOW)]);
  });

  it("holds a setting revealed while the page reloads, and shows its row once it listens again", () => {
    const { settings, reload, values, pageReady, sent } = setUp();
    settings.open();
    pageReady();
    reload();

    settings.reveal(KEY);
    values.set(KEY, PROVIDERS_NOW);
    expect(sent()).toEqual([]);

    pageReady();

    expect(sent()).toEqual([valueNow(KEY, PROVIDERS_NOW), showRow]);
  });
});
