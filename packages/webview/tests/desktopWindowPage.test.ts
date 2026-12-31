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
      newTab: false,
      settings: false
    },
    {
      id: 7,
      title: "<beta>",
      tooltip: "/repos/beta",
      focused: true,
      asking: false,
      standalone: false,
      newTab: false,
      settings: false
    }
  ],
  strings: { closeTab: "Close Tab", newTab: "New Tab" }
};

const strip = () => document.getElementById("tabStrip")!;
/** A pointer's `type` event on `target`, `clientX` along the strip: a move
 *  with the button held unless `held` says otherwise. */
const pointer = (target: Element, type: string, clientX: number, held = true) =>
  target.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      clientX,
      button: 0,
      buttons: type === "pointermove" && held ? 1 : 0
    })
  );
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
      newTab: false,
      settings: false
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

  it("marks the settings' Tab with a gear, drawn once", async () => {
    await load();
    const settingsTab = { ...STATE.tabs[0], id: 9, title: "Settings", settings: true };
    hear({ ...STATE, tabs: [...STATE.tabs, settingsTab] });
    hear({ ...STATE, tabs: [...STATE.tabs, { ...settingsTab, focused: true }] });

    expect(tabs()[2].classList.contains("settings")).toBe(true);
    expect(tabs()[2].querySelectorAll(".tabIcon")).toHaveLength(1);
    const drawn = document.createElement("div");
    drawn.innerHTML = svgIcons.settings;
    expect(tabs()[2].querySelector(".tabIcon")!.innerHTML).toBe(drawn.innerHTML);
    expect(tabs()[0].classList.contains("settings")).toBe(false);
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
      newTab: true,
      settings: false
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
          newTab: false,
          settings: false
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

  it("asks the host for a Tab's menu on a right click, and for none off the Tabs", async () => {
    const mock = await load();
    hear(STATE);
    mock.sentMessages.length = 0;

    const onTab = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    tabs()[1].querySelector<HTMLElement>(".tabTitle")!.dispatchEvent(onTab);
    newTabButton().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));

    expect(onTab.defaultPrevented).toBe(true);
    expect(mock.sentMessages).toEqual([{ command: "tabMenu", id: 7 }]);
  });

  describe("dragging a Tab along the strip", () => {
    /** Three Tabs, each 100 pixels wide side by side from the left. */
    const three = async () => {
      const mock = await load();
      hear({
        ...STATE,
        tabs: [
          ...STATE.tabs,
          { ...STATE.tabs[0], id: 9, title: "gamma", tooltip: "/repos/gamma", asking: false }
        ]
      });
      tabs().forEach((tab) => {
        tab.getBoundingClientRect = () => {
          // Where it stands now: the drag moves it among the others.
          const at = tabs().indexOf(tab);
          return { left: at * 100, width: 100, right: at * 100 + 100 } as DOMRect;
        };
      });
      tabList().getBoundingClientRect = () => ({ left: 0, right: 1000 }) as DOMRect;
      mock.sentMessages.length = 0;
      return mock;
    };
    const ids = () => tabs().map((tab) => Number(tab.dataset.tabId));

    /** How far each Tab's entry is drawn off its place, in pixels. */
    const shifts = () =>
      tabs().map((tab) => Number(/translateX\((-?[\d.]+)px\)/.exec(tab.style.transform)?.[1] ?? 0));

    it("lets the Tab follow the pointer past several others in one press, the others making room, and asks the host to move it on release", async () => {
      const mock = await three();
      const first = tabs()[0];

      pointer(first, "pointerdown", 50);
      pointer(first, "pointermove", 160);
      // Drawn under the pointer, lifted; beta slid aside to show where it goes.
      expect(first.classList.contains("dragging")).toBe(true);
      expect(shifts()).toEqual([110, -100, 0]);
      pointer(first, "pointermove", 260);
      expect(shifts()).toEqual([200, -100, -100]);
      // Nothing moved in the document until the release: moving the entry
      // held by the pointer let go of it, which ended a drag after one step.
      expect(ids()).toEqual([3, 7, 9]);
      pointer(first, "pointerup", 260);
      // The click a release makes is the drag's, not a click on the Tab.
      first.click();

      expect(ids()).toEqual([7, 9, 3]);
      expect(shifts()).toEqual([0, 0, 0]);
      expect(first.classList.contains("dragging")).toBe(false);
      expect(mock.sentMessages).toEqual([{ command: "moveTab", id: 3, index: 2 }]);
    });

    it("keeps the Tab within the strip however far past its end it is dragged", async () => {
      const mock = await three();
      const last = tabs()[2];

      pointer(last, "pointerdown", 250);
      pointer(last, "pointermove", -400);
      expect(shifts()).toEqual([100, 100, -200]);
      pointer(last, "pointerup", -400);

      expect(ids()).toEqual([9, 3, 7]);
      expect(mock.sentMessages).toEqual([{ command: "moveTab", id: 9, index: 0 }]);
    });

    it("calls the drag off on Escape: the Tab goes back, and its release asks nothing", async () => {
      const mock = await three();
      const first = tabs()[0];

      pointer(first, "pointerdown", 50);
      pointer(first, "pointermove", 260);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(first.classList.contains("dragging")).toBe(false);
      pointer(first, "pointermove", 160);
      pointer(first, "pointerup", 160);
      first.click();

      expect(ids()).toEqual([3, 7, 9]);
      expect(shifts()).toEqual([0, 0, 0]);
      expect(mock.sentMessages).toEqual([]);
    });

    it("ends a drag whose release the strip never heard at the pointer's next move", async () => {
      const mock = await three();
      const first = tabs()[0];

      pointer(first, "pointerdown", 50);
      pointer(first, "pointermove", 160);
      pointer(first, "pointermove", 160, false);

      expect(first.classList.contains("dragging")).toBe(false);
      expect(mock.sentMessages).toEqual([{ command: "moveTab", id: 3, index: 1 }]);
    });

    it("starts no drag from a press the strip never heard end", async () => {
      const mock = await three();
      const first = tabs()[0];

      pointer(first, "pointerdown", 50);
      pointer(first, "pointermove", 160, false);
      pointer(first, "pointermove", 260);

      expect(first.classList.contains("dragging")).toBe(false);
      expect(mock.sentMessages).toEqual([]);
    });

    it("is a click, not a drag, while the pointer moves only a little", async () => {
      const mock = await three();
      const second = tabs()[1];

      pointer(second, "pointerdown", 150);
      pointer(second, "pointermove", 153);
      pointer(second, "pointerup", 153);
      second.click();

      expect(ids()).toEqual([3, 7, 9]);
      expect(mock.sentMessages).toEqual([{ command: "focusTab", id: 7 }]);
    });

    it("never starts from a Tab's close button", async () => {
      const mock = await three();
      const close = tabs()[0].querySelector<HTMLElement>(".tabClose")!;

      pointer(close, "pointerdown", 90);
      pointer(close, "pointermove", 290);
      pointer(close, "pointerup", 290);

      expect(ids()).toEqual([3, 7, 9]);
      expect(mock.sentMessages).toEqual([]);
    });

    it("puts the Tab back, asking nothing, when the drag is called off", async () => {
      const mock = await three();
      const first = tabs()[0];

      pointer(first, "pointerdown", 50);
      pointer(first, "pointermove", 260);
      pointer(first, "pointercancel", 260);

      expect(ids()).toEqual([3, 7, 9]);
      expect(shifts()).toEqual([0, 0, 0]);
      expect(mock.sentMessages).toEqual([]);
    });

    it("holds the host's state back while a drag is under way, and draws it if nothing moved", async () => {
      await three();
      const first = tabs()[0];

      pointer(first, "pointerdown", 50);
      pointer(first, "pointermove", 160);
      hear({ ...STATE, tabs: [STATE.tabs[0]] });
      expect(tabs()).toHaveLength(3);
      // Dragged back where it was: the state held back is drawn.
      pointer(first, "pointermove", 40);
      pointer(first, "pointerup", 40);

      expect(ids()).toEqual([3]);
    });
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
