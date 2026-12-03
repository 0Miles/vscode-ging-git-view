import { describe, expect, it, vi } from "vitest";

import type {
  ClonePanel,
  WelcomeContent,
  WindowStateMessage
} from "@ging/webview/desktop/window/protocol";
import { svgIcons } from "@ging/webview/utils/icons";

import { createVscodeMock, hear } from "./setup";
import { startDesktop } from "./startDesktop";

// The desktop entry on the window's own page (#393): the tab strip, drawn from
// what the host sends and asking it to focus or close a Tab, and the Welcome
// page under it, with the host prompt listener the Welcome page asks through.
// The webview E2E (e2e/webview/windowPage.spec.ts) drives it in a real browser.

async function load() {
  vi.resetModules();
  const mock = createVscodeMock();
  document.documentElement.dataset.gingPage = "window";
  document.body.innerHTML = '<div id="tabStrip" hidden></div><main id="welcome"></main>';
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
      standalone: false
    },
    {
      id: 7,
      title: "<beta>",
      tooltip: "/repos/beta",
      focused: true,
      asking: false,
      standalone: false
    }
  ],
  notice: null,
  welcome: null,
  clone: null,
  strings: { closeTab: "Close Tab" }
};

const WELCOME: WelcomeContent = {
  recent: [
    { path: "/repos/beta", name: "<beta>", missing: false },
    { path: "/gone/alpha", name: "alpha", missing: true }
  ],
  strings: {
    openFolder: "Open Folder...",
    cloneRepo: "Clone Repository...",
    initRepo: "Initialize Repository...",
    recent: "Recent",
    noRecent: "Repositories you open are listed here.",
    missing: "Not found",
    forget: "Remove from Recent"
  }
};

const strip = () => document.getElementById("tabStrip")!;
const tabs = () => Array.from(strip().querySelectorAll<HTMLElement>(".tab"));

/** A clone running, as the host shows it (#395). */
const CLONE: ClonePanel = {
  title: "Cloning https://example.com/<app>.git",
  folder: "into /work/app",
  stage: "Connecting...",
  percent: null,
  cancelling: false,
  cancel: "Cancel"
};
const panel = () => document.getElementById("clonePanel")!;
const part = (selector: string) => panel().querySelector<HTMLElement>(selector)!;

describe("the desktop entry on the window's page", () => {
  it("says it listens, for the tab strip and for the Welcome page's prompts", async () => {
    const mock = await load();
    expect(mock.sentMessages).toEqual([{ command: "windowReady" }, { command: "hostPromptReady" }]);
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
      standalone: true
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

  it("hides the strip with no Tab, and says on the Welcome page why, when there is a why", async () => {
    await load();
    hear(STATE);
    hear({
      ...STATE,
      tabs: [],
      notice: { title: "Unable to load GING", detail: "Cannot open <x>." }
    });

    expect(strip().hidden).toBe(true);
    const welcome = document.getElementById("welcome")!;
    expect(welcome.querySelector("h2")!.textContent).toBe("Unable to load GING");
    expect(welcome.querySelector("p")!.textContent).toBe("Cannot open <x>.");
  });

  it("offers Open Folder, Initialize Repository and the recent list, a folder that is gone marked", async () => {
    await load();
    hear({ ...STATE, tabs: [], welcome: WELCOME });

    const welcome = document.getElementById("welcome")!;
    expect(
      Array.from(welcome.querySelectorAll(".welcomeAction")).map((b) => b.textContent)
    ).toEqual(["Open Folder...", "Clone Repository...", "Initialize Repository..."]);
    expect(welcome.querySelector("h3")!.textContent).toBe("Recent");
    const rows = Array.from(welcome.querySelectorAll<HTMLElement>(".recentRepo"));
    expect(
      rows.map((row) => ({
        name: row.querySelector(".recentName")!.textContent,
        path: row.querySelector(".recentPath")!.textContent,
        missing: row.querySelector(".recentMissing")?.textContent ?? null,
        marked: row.classList.contains("missing")
      }))
    ).toEqual([
      { name: "<beta>", path: "/repos/beta", missing: null, marked: false },
      { name: "alpha", path: "/gone/alpha", missing: "Not found", marked: true }
    ]);
    expect(rows[0].querySelector(".recentForget")!.getAttribute("aria-label")).toBe(
      "Remove from Recent"
    );
  });

  it("says the recent list is empty when it is", async () => {
    await load();
    hear({ ...STATE, tabs: [], welcome: { ...WELCOME, recent: [] } });

    const welcome = document.getElementById("welcome")!;
    expect(welcome.querySelector(".recentList")).toBeNull();
    expect(welcome.querySelector(".recentEmpty")!.textContent).toBe(
      "Repositories you open are listed here."
    );
  });

  it("asks the host to open a folder, initialize one, open or forget a recent repository", async () => {
    const mock = await load();
    hear({ ...STATE, tabs: [], welcome: WELCOME });
    mock.sentMessages.length = 0;
    const welcome = document.getElementById("welcome")!;

    welcome.querySelector<HTMLElement>('[data-welcome="openFolder"] span')!.click();
    welcome.querySelector<HTMLElement>('[data-welcome="cloneRepo"]')!.click();
    welcome.querySelector<HTMLElement>('[data-welcome="initRepo"]')!.click();
    welcome.querySelectorAll<HTMLElement>(".recentName")[1].click();
    welcome.querySelectorAll<HTMLElement>(".recentForget")[0].click();
    welcome.querySelector<HTMLElement>("h3")!.click();

    expect(mock.sentMessages).toEqual([
      { command: "openFolder" },
      { command: "cloneRepo" },
      { command: "initRepo" },
      { command: "openRecent", path: "/gone/alpha" },
      { command: "forgetRecent", path: "/repos/beta" }
    ]);
  });

  describe("a clone running (#395)", () => {
    it("is shown over the Welcome page, which takes no clicks meanwhile, the way out focused", async () => {
      await load();
      hear({ ...STATE, tabs: [], welcome: WELCOME });
      expect(panel().hidden).toBe(true);

      hear({ ...STATE, tabs: [], welcome: WELCOME, clone: CLONE });

      expect(panel().hidden).toBe(false);
      expect(document.getElementById("welcome")!.inert).toBe(true);
      expect(part(".cloneTitle").textContent).toBe("Cloning https://example.com/<app>.git");
      expect(part(".cloneFolder").textContent).toBe("into /work/app");
      expect(part(".cloneStage").textContent).toBe("Connecting...");
      // Not known yet: no value, and the bar says so.
      expect(part(".cloneBar").classList.contains("indeterminate")).toBe(true);
      expect(part(".cloneBar").hasAttribute("aria-valuenow")).toBe(false);
      expect(document.activeElement).toBe(part(".cloneCancel"));
    });

    it("changes in place as it goes, so the Cancel button is the same one throughout", async () => {
      const mock = await load();
      hear({ ...STATE, tabs: [], welcome: WELCOME, clone: CLONE });
      const cancel = part(".cloneCancel");

      hear({
        ...STATE,
        tabs: [],
        welcome: WELCOME,
        clone: { ...CLONE, stage: "Receiving objects:  45% (9/20)", percent: 45 }
      });

      expect(part(".cloneCancel")).toBe(cancel);
      expect(part(".cloneStage").textContent).toBe("Receiving objects:  45% (9/20)");
      expect(part(".cloneBar").classList.contains("indeterminate")).toBe(false);
      expect(part(".cloneBar").getAttribute("aria-valuenow")).toBe("45");
      expect(part(".cloneBarFill").style.width).toBe("45%");
      mock.sentMessages.length = 0;
      cancel.click();
      expect(mock.sentMessages).toEqual([{ command: "cancelClone" }]);
    });

    it("disables Cancel once asked, and goes when the clone is done", async () => {
      await load();
      hear({ ...STATE, tabs: [], welcome: WELCOME, clone: CLONE });

      hear({ ...STATE, tabs: [], welcome: WELCOME, clone: { ...CLONE, cancelling: true } });
      expect((part(".cloneCancel") as HTMLButtonElement).disabled).toBe(true);

      hear({ ...STATE, tabs: [], welcome: WELCOME });
      expect(panel().hidden).toBe(true);
      expect(document.getElementById("welcome")!.inert).toBe(false);
    });
  });

  describe("a clone running with Tabs open (#461)", () => {
    const cloneEntry = () => strip().querySelector<HTMLElement>(".cloneTab");
    const unfocused = STATE.tabs.map((tab) => ({ ...tab, focused: false }));

    it("puts an entry for it after the Tabs, in front while no Tab is, with no close button", async () => {
      await load();
      hear({ ...STATE, tabs: unfocused, welcome: WELCOME, clone: CLONE });

      const entry = cloneEntry()!;
      expect(strip().lastElementChild).toBe(entry);
      expect(entry.querySelector(".tabTitle")!.textContent).toBe(
        "Cloning https://example.com/<app>.git"
      );
      expect(entry.classList.contains("focused")).toBe(true);
      expect(entry.getAttribute("aria-selected")).toBe("true");
      expect(entry.querySelector(".tabClose")).toBeNull();
      expect(tabs().filter((tab) => tab.classList.contains("focused"))).toEqual([entry]);
      expect(entry.querySelector(".cloneTabBar")!.classList.contains("indeterminate")).toBe(true);
    });

    it("shows how far it has got, and stays behind a Tab brought forward", async () => {
      await load();
      hear({ ...STATE, clone: { ...CLONE, percent: 45 } });

      const entry = cloneEntry()!;
      expect(entry.classList.contains("focused")).toBe(false);
      expect(entry.querySelector<HTMLElement>(".cloneTabBar .cloneBarFill")!.style.width).toBe(
        "45%"
      );
    });

    it("asks the host to bring the clone forward when clicked, and goes when it is done", async () => {
      const mock = await load();
      hear({ ...STATE, clone: CLONE });
      mock.sentMessages.length = 0;

      cloneEntry()!.click();
      expect(mock.sentMessages).toEqual([{ command: "showClone" }]);

      hear(STATE);
      expect(cloneEntry()).toBeNull();
    });

    // Progress comes several times a second: an entry being pressed must be
    // the one still there when the press ends.
    it("changes the strip's entries in place as the clone goes, never drawn anew", async () => {
      const mock = await load();
      hear({ ...STATE, clone: CLONE });
      const entry = cloneEntry()!;
      const [alpha, beta] = tabs();
      const close = beta.querySelector<HTMLElement>(".tabClose")!;

      hear({ ...STATE, tabs: unfocused, clone: { ...CLONE, percent: 60 } });
      mock.sentMessages.length = 0;
      entry.click();
      alpha.click();
      close.click();

      expect(entry.isConnected && alpha.isConnected && beta.isConnected).toBe(true);
      expect(entry.classList.contains("focused")).toBe(true);
      expect(beta.classList.contains("focused")).toBe(false);
      expect(entry.querySelector<HTMLElement>(".cloneBarFill")!.style.width).toBe("60%");
      expect(mock.sentMessages).toEqual([
        { command: "showClone" },
        { command: "focusTab", id: 3 },
        { command: "closeTab", id: 7 }
      ]);
    });

    it("keeps the strip in the host's order as Tabs come and go", async () => {
      await load();
      hear({ ...STATE, clone: CLONE });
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
            standalone: false
          },
          { ...STATE.tabs[0], asking: false }
        ],
        clone: CLONE
      });

      expect(tabs().map((tab) => tab.dataset.tabId ?? "clone")).toEqual(["9", "3", "clone"]);
      expect(tabs()[1]).toBe(alpha);
      expect(alpha.querySelector(".tabAsking")).toBeNull();
      expect(tabs()[0].querySelector(".tabTitle")!.textContent).toBe("gamma");
    });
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
