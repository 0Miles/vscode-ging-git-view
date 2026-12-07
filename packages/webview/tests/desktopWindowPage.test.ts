import { describe, expect, it, vi } from "vitest";

import type { WindowStateMessage } from "@ging/webview/desktop/window/protocol";
import { svgIcons } from "@ging/webview/utils/icons";

import { createVscodeMock, hear } from "./setup";
import { startDesktop } from "./startDesktop";

// The desktop entry on the window's own page (#393): the tab strip, drawn from
// what the host sends and asking it to focus or close a Tab — a new tab
// (#501) among them, whose Welcome page is a view of its own
// (desktopWelcomePage.test.ts). The webview E2E
// (e2e/webview/windowPage.spec.ts) drives it in a real browser.

async function load() {
  vi.resetModules();
  const mock = createVscodeMock();
  document.documentElement.dataset.gingPage = "window";
  document.body.innerHTML = '<div id="tabStrip" hidden></div>';
  await startDesktop();
  return mock;
}

const STATE: WindowStateMessage = {
  command: "windowState",
  tabs: [
    {
      id: 3,
      title: "alpha",
      tooltip: "/repos/alpha",
      focused: false,
      asking: true,
      standalone: false,
      newTab: false
    },
    {
      id: 7,
      title: "<beta>",
      tooltip: "/repos/beta",
      focused: true,
      asking: false,
      standalone: false,
      newTab: false
    }
  ],
  strings: { closeTab: "Close Tab", newTab: "New Tab" }
};

const strip = () => document.getElementById("tabStrip")!;
const tabs = () => Array.from(strip().querySelectorAll<HTMLElement>(".tab"));
const tabList = () => strip().querySelector<HTMLElement>("[role=tablist]")!;
const newTabButton = () => strip().querySelector<HTMLElement>(".newTabButton")!;

describe("the desktop entry on the window's page", () => {
  it("says it listens for the tab strip, and for no prompt: it asks none (#501)", async () => {
    const mock = await load();
    expect(mock.sentMessages).toEqual([{ command: "windowReady" }]);
  });

  it("draws the Tabs the host sends, the focused one and the one asking marked", async () => {
    await load();
    hear(STATE);

    expect(strip().hidden).toBe(false);
    expect(tabs().map((tab) => tab.querySelector(".tabTitle")!.textContent)).toEqual([
      "alpha",
      "<beta>"
    ]);
    expect(tabs().map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(tabs()[0].title).toBe("/repos/alpha");
    expect(tabs()[0].querySelector(".tabAsking")).not.toBeNull();
    expect(tabs()[1].querySelector(".tabAsking")).toBeNull();
    expect(tabs()[1].querySelector(".tabClose")!.getAttribute("aria-label")).toBe("Close Tab");
  });

  it("draws a standalone worktree Tab with the worktree icon, a repository's Tab with none (#516)", async () => {
    await load();
    const worktreeTab = {
      id: 11,
      title: "alpha-feature",
      tooltip: "/repos/alpha-feature",
      focused: false,
      asking: false,
      standalone: true,
      newTab: false
    };
    hear({ ...STATE, tabs: [...STATE.tabs, worktreeTab] });

    const icons = tabs().map((tab) => tab.querySelector(".tabIcon")?.innerHTML ?? null);
    const drawn = document.createElement("div");
    drawn.innerHTML = svgIcons.worktree;
    expect(icons).toEqual([null, null, drawn.innerHTML]);
    expect(tabs()[2].querySelector(".tabTitle")!.textContent).toBe("alpha-feature");
    // Drawn in place again, it keeps the one icon.
    hear({ ...STATE, tabs: [...STATE.tabs, { ...worktreeTab, focused: true }] });
    expect(tabs()[2].querySelectorAll(".tabIcon")).toHaveLength(1);
  });

  it("asks the host to focus a Tab clicked, and to close one whose close button is", async () => {
    const mock = await load();
    hear(STATE);
    mock.sentMessages.length = 0;

    tabs()[0].querySelector<HTMLElement>(".tabTitle")!.click();
    tabs()[1].querySelector<HTMLElement>(".tabClose")!.click();
    tabs()[0].dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    tabs()[1].dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));

    expect(mock.sentMessages).toEqual([
      { command: "focusTab", id: 3 },
      { command: "closeTab", id: 7 },
      { command: "closeTab", id: 3 },
      { command: "focusTab", id: 7 }
    ]);
    // Asked, not done: the strip changes when the host says it has.
    expect(tabs()).toHaveLength(2);
  });

  it("draws a new tab as any Tab, told apart, and marked asking behind another (#501)", async () => {
    const mock = await load();
    const newTab = {
      id: 12,
      title: "New Tab",
      tooltip: "New Tab",
      focused: false,
      asking: true,
      standalone: false,
      newTab: true
    };
    hear({ ...STATE, tabs: [...STATE.tabs, newTab] });

    const entry = tabs()[2];
    expect(entry.classList.contains("newTab")).toBe(true);
    expect(tabs()[1].classList.contains("newTab")).toBe(false);
    expect(entry.querySelector(".tabTitle")!.textContent).toBe("New Tab");
    expect(entry.querySelector(".tabAsking")).not.toBeNull();
    expect(entry.querySelector(".tabClose")).not.toBeNull();

    // Become a repository's Tab where it stands: the same entry, no longer new.
    hear({
      ...STATE,
      tabs: [...STATE.tabs, { ...newTab, title: "gamma", tooltip: "/repos/gamma", newTab: false }]
    });
    expect(tabs()[2]).toBe(entry);
    expect(entry.classList.contains("newTab")).toBe(false);
    mock.sentMessages.length = 0;
    entry.click();
    expect(mock.sentMessages).toEqual([{ command: "focusTab", id: 12 }]);
  });

  // The strip comes again whenever a Tab's asking changes: an entry being
  // pressed must be the one still there when the press ends.
  it("keeps the strip in the host's order as Tabs come and go, each entry changed in place", async () => {
    await load();
    hear(STATE);
    const [alpha] = tabs();

    hear({
      ...STATE,
      tabs: [
        {
          id: 9,
          title: "gamma",
          tooltip: "/repos/gamma",
          focused: true,
          asking: false,
          standalone: false,
          newTab: false
        },
        { ...STATE.tabs[0], asking: false }
      ]
    });

    expect(tabs().map((tab) => tab.dataset.tabId)).toEqual(["9", "3"]);
    expect(tabs()[1]).toBe(alpha);
    expect(alpha.querySelector(".tabAsking")).toBeNull();
    expect(tabs()[0].querySelector(".tabTitle")!.textContent).toBe("gamma");
  });

  it("ends the strip with a + button after the last Tab, outside the tab list (#502)", async () => {
    await load();
    hear(STATE);

    const button = newTabButton();
    expect(button.tagName).toBe("BUTTON");
    expect(button.title).toBe("New Tab");
    expect(button.getAttribute("aria-label")).toBe("New Tab");
    // Not one of the Tabs: the tab list holds the Tabs alone, and the button
    // stands after it, where the list's scrolling never takes it.
    expect(button.closest("[role=tablist]")).toBeNull();
    expect(strip().lastElementChild).toBe(button);
    expect(tabList().contains(tabs()[1])).toBe(true);
    // Drawn again, it is the same one, still last.
    hear({ ...STATE, tabs: STATE.tabs.toReversed() });
    expect(newTabButton()).toBe(button);
    expect(strip().querySelectorAll(".newTabButton")).toHaveLength(1);
  });

  it("asks the host for a new tab when + is clicked, and only asks (#502)", async () => {
    const mock = await load();
    hear(STATE);
    mock.sentMessages.length = 0;

    newTabButton().click();

    expect(mock.sentMessages).toEqual([{ command: "newTab" }]);
    expect(tabs()).toHaveLength(2);
  });

  it("hides the strip while there is no Tab", async () => {
    await load();
    hear(STATE);
    hear({ ...STATE, tabs: [] });

    expect(strip().hidden).toBe(true);
  });

  it("ignores messages that are not the window's state", async () => {
    await load();
    hear(STATE);
    hear({ command: "loadRepos", repos: {}, lastActiveRepo: null });

    expect(tabs()).toHaveLength(2);
  });
});

describe("the desktop entry on a window page missing its parts", () => {
  it("reports the host's mistake instead of starting nothing in silence", async () => {
    vi.resetModules();
    const mock = createVscodeMock();
    document.documentElement.dataset.gingPage = "window";
    document.body.innerHTML = "";
    await startDesktop();

    expect(mock.sentMessages).toEqual([
      {
        command: "reportError",
        report: expect.objectContaining({ message: expect.stringContaining("window page") })
      }
    ]);
  });
});
