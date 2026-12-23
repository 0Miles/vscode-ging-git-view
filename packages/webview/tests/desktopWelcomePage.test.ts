import { describe, expect, it, vi } from "vitest";

import type {
  ClonePanel,
  WelcomeContent,
  WelcomeStateMessage
} from "@ging/webview/desktop/welcome/protocol";

import { createVscodeMock, hear } from "./setup";
import { startDesktop } from "./startDesktop";

// The desktop entry on a new tab's page (#501): the Welcome page, in a view of
// the new tab's own, drawn from what the host sends and asking it to open a
// folder, clone, initialize, open or forget a recent repository, with the
// clone the new tab started shown over it (#395) and the host prompt listener
// it asks through. The webview E2E (e2e/webview/welcomePage.spec.ts) drives
// it in a real browser.

async function load() {
  vi.resetModules();
  const mock = createVscodeMock();
  document.documentElement.dataset.gingPage = "welcome";
  document.body.innerHTML = '<main id="welcome"></main>';
  await startDesktop();
  return mock;
}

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

const STATE: WelcomeStateMessage = {
  command: "welcomeState",
  notice: null,
  welcome: WELCOME,
  clone: null
};

/** A clone running, as the host shows it (#395). */
const CLONE: ClonePanel = {
  title: "Cloning https://example.com/<app>.git",
  folder: "into /work/app",
  stage: "Connecting...",
  percent: null,
  cancelling: false,
  cancel: "Cancel"
};
const welcome = () => document.getElementById("welcome")!;
const panel = () => document.getElementById("clonePanel")!;
const side = () => welcome().querySelector<HTMLElement>(".welcomeSide")!;
const main = () => welcome().querySelector<HTMLElement>(".welcomeMain")!;
const part = (selector: string) => panel().querySelector<HTMLElement>(selector)!;

describe("the desktop entry on a new tab's page", () => {
  it("says it listens, for the Welcome page's state and for its prompts", async () => {
    const mock = await load();
    expect(mock.sentMessages).toEqual([
      { command: "welcomeReady" },
      { command: "hostPromptReady" }
    ]);
  });

  it("says why a launch opened nothing, when there is a why, at the head of the main area", async () => {
    await load();
    hear({ ...STATE, notice: { title: "Unable to load GING", detail: "Cannot open <x>." } });

    const notice = main().firstElementChild!;
    expect(notice.classList.contains("welcomeNotice")).toBe(true);
    expect(notice.querySelector("h2")!.textContent).toBe("Unable to load GING");
    expect(notice.querySelector("p")!.textContent).toBe("Cannot open <x>.");
    expect(side().querySelectorAll(".welcomeAction")).toHaveLength(3);

    hear(STATE);
    expect(welcome().querySelector(".welcomeNotice")).toBeNull();
  });

  it("keeps the entries and the recent list in the left column, before a main area left empty for now", async () => {
    await load();
    hear(STATE);

    expect(side().querySelectorAll(".welcomeAction")).toHaveLength(3);
    expect(side().querySelectorAll(".recentRepo")).toHaveLength(2);
    expect(side().nextElementSibling).toBe(main());
    expect(main().childElementCount).toBe(0);
  });

  it("draws a new state into the same two columns, so each keeps where it is scrolled to", async () => {
    await load();
    hear(STATE);
    const columns = [side(), main()];

    hear({ ...STATE, welcome: { ...WELCOME, recent: WELCOME.recent.slice(1) } });

    expect(side().querySelectorAll(".recentRepo")).toHaveLength(1);
    expect(side()).toBe(columns[0]);
    expect(main()).toBe(columns[1]);
  });

  it("offers Open Folder, Clone Repository, Initialize Repository and the recent list, a folder that is gone marked", async () => {
    await load();
    hear(STATE);

    expect(
      Array.from(welcome().querySelectorAll(".welcomeAction")).map((b) => b.textContent)
    ).toEqual(["Open Folder...", "Clone Repository...", "Initialize Repository..."]);
    expect(welcome().querySelector("h2")).toBeNull();
    expect(welcome().querySelector("h3")!.textContent).toBe("Recent");
    const rows = Array.from(welcome().querySelectorAll<HTMLElement>(".recentRepo"));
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
    hear({ ...STATE, welcome: { ...WELCOME, recent: [] } });

    expect(welcome().querySelector(".recentList")).toBeNull();
    expect(welcome().querySelector(".recentEmpty")!.textContent).toBe(
      "Repositories you open are listed here."
    );
  });

  it("asks the host to open a folder, clone, initialize one, open or forget a recent repository", async () => {
    const mock = await load();
    hear(STATE);
    mock.sentMessages.length = 0;

    welcome().querySelector<HTMLElement>('[data-welcome="openFolder"] span')!.click();
    welcome().querySelector<HTMLElement>('[data-welcome="cloneRepo"]')!.click();
    welcome().querySelector<HTMLElement>('[data-welcome="initRepo"]')!.click();
    welcome().querySelectorAll<HTMLElement>(".recentName")[1].click();
    welcome().querySelectorAll<HTMLElement>(".recentForget")[0].click();
    welcome().querySelector<HTMLElement>("h3")!.click();

    expect(mock.sentMessages).toEqual([
      { command: "openFolder" },
      { command: "cloneRepo" },
      { command: "initRepo" },
      { command: "openRecent", path: "/gone/alpha" },
      { command: "forgetRecent", path: "/repos/beta" }
    ]);
  });

  describe("a clone it started, running (#395)", () => {
    it("is shown over the Welcome page, which takes no clicks meanwhile, the way out focused", async () => {
      await load();
      hear(STATE);
      expect(panel().hidden).toBe(true);

      hear({ ...STATE, clone: CLONE });

      expect(panel().hidden).toBe(false);
      expect(welcome().inert).toBe(true);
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
      hear({ ...STATE, clone: CLONE });
      const cancel = part(".cloneCancel");

      hear({ ...STATE, clone: { ...CLONE, stage: "Receiving objects:  45% (9/20)", percent: 45 } });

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
      hear({ ...STATE, clone: CLONE });

      hear({ ...STATE, clone: { ...CLONE, cancelling: true } });
      expect((part(".cloneCancel") as HTMLButtonElement).disabled).toBe(true);

      hear(STATE);
      expect(panel().hidden).toBe(true);
      expect(welcome().inert).toBe(false);
    });
  });

  it("ignores messages that are not its state", async () => {
    await load();
    hear(STATE);
    hear({ command: "windowState", tabs: [], strings: { closeTab: "Close Tab" } });
    hear({ command: "loadRepos", repos: {}, lastActiveRepo: null });

    expect(welcome().querySelectorAll(".recentRepo")).toHaveLength(2);
  });
});

describe("the desktop entry on a new tab's page missing its parts", () => {
  it("reports the host's mistake instead of starting nothing in silence", async () => {
    vi.resetModules();
    const mock = createVscodeMock();
    document.documentElement.dataset.gingPage = "welcome";
    document.body.innerHTML = "";
    await startDesktop();

    expect(mock.sentMessages).toEqual([
      {
        command: "reportError",
        report: expect.objectContaining({ message: expect.stringContaining("Welcome page") })
      }
    ]);
  });
});
