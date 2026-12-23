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

/** Three hours before a test loads the page. */
const HOURS_AGO = Date.now() - 3 * 3_600_000 - 60_000;

const WELCOME: WelcomeContent = {
  recent: [
    { path: "/repos/beta", name: "<beta>", missing: false },
    { path: "/gone/alpha", name: "alpha", missing: true }
  ],
  changed: [
    {
      path: "/repos/beta-<fix>",
      repo: "/repos/beta",
      name: "<beta>",
      branch: "fix/<b>",
      changedAt: HOURS_AGO,
      dirty: true
    },
    {
      path: "/repos/beta",
      repo: "/repos/beta",
      name: "<beta>",
      branch: "01234567",
      changedAt: null,
      dirty: false
    }
  ],
  scanDirectories: [
    { path: "/<code>", name: "<code>", unreadable: false },
    { path: "/net/work", name: "work", unreadable: true }
  ],
  locale: "en",
  strings: {
    openFolder: "Open Folder...",
    cloneRepo: "Clone Repository...",
    initRepo: "Initialize Repository...",
    recent: "Recent",
    noRecent: "Repositories you open are listed here.",
    missing: "Not found",
    forget: "Remove from Recent",
    changed: "Recent Changes",
    changedComputing: "Calculating…",
    noChanged: "Worktrees are listed here.",
    dirty: "Uncommitted changes",
    scanDirectories: "Scan Directories",
    noScanDirectories: "Repositories in them are listed too.",
    addScanDirectory: "Add Scan Directory...",
    removeScanDirectory: "Remove from Scan Directories",
    unreadable: "Cannot be read",
    rescan: "Rescan"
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

  it("keeps the entries and the recent list in the left column, before the main area", async () => {
    await load();
    hear(STATE);

    expect(side().querySelectorAll(".welcomeAction")).toHaveLength(3);
    expect(side().querySelectorAll(".recentRepo")).toHaveLength(2);
    expect(side().nextElementSibling).toBe(main());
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

  it("leaves a column's elements in place when a state says the same of it, so a press spanning the state is not lost", async () => {
    await load();
    hear(STATE);
    const buttons = () => Array.from(welcome().querySelectorAll("button"));
    const before = buttons();

    hear(structuredClone(STATE));
    expect(buttons().map((button) => before.indexOf(button))).toEqual(before.map((_, i) => i));

    // Only the recent changes worked out anew: the left column stays.
    hear({ ...STATE, welcome: { ...WELCOME, changed: WELCOME.changed!.slice(1) } });
    expect(main().querySelectorAll(".changedOpen")).toHaveLength(1);
    expect(side().querySelector("button")).toBe(before[0]);
  });

  it("offers Open Folder, Clone Repository, Initialize Repository and the recent list, a folder that is gone marked", async () => {
    await load();
    hear(STATE);

    expect(
      Array.from(welcome().querySelectorAll(".welcomeAction")).map((b) => b.textContent)
    ).toEqual(["Open Folder...", "Clone Repository...", "Initialize Repository..."]);
    expect(welcome().querySelector("h2")).toBeNull();
    expect(side().querySelector(".recent h3")!.textContent).toBe("Recent");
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

  it("lists the scan directories between the entries and the recent list, one that cannot be read marked (#765)", async () => {
    await load();
    hear(STATE);

    const section = side().querySelector<HTMLElement>(".scan")!;
    expect(section.previousElementSibling).toBe(side().querySelector(".welcomeActions"));
    expect(section.nextElementSibling).toBe(side().querySelector(".recent"));
    expect(section.querySelector("h3")!.textContent).toBe("Scan Directories");
    expect(section.querySelector(".headAction")!.getAttribute("aria-label")).toBe(
      "Add Scan Directory..."
    );
    const rows = Array.from(section.querySelectorAll<HTMLElement>(".scanDirectory"));
    expect(
      rows.map((row) => ({
        name: row.querySelector(".scanName")!.textContent,
        path: row.querySelector(".scanPath")!.textContent,
        unreadable: row.querySelector(".scanUnreadable")?.textContent ?? null,
        remove: row.querySelector(".scanRemove")!.getAttribute("aria-label")
      }))
    ).toEqual([
      {
        name: "<code>",
        path: "/<code>",
        unreadable: null,
        remove: "Remove from Scan Directories"
      },
      {
        name: "work",
        path: "/net/work",
        unreadable: "Cannot be read",
        remove: "Remove from Scan Directories"
      }
    ]);
    expect(section.querySelector(".scanEmpty")).toBeNull();

    hear({ ...STATE, welcome: { ...WELCOME, scanDirectories: [] } });
    expect(side().querySelector(".scanList")).toBeNull();
    expect(side().querySelector(".scanEmpty")!.textContent).toBe(
      "Repositories in them are listed too."
    );
  });

  it("asks the host to add a scan directory, remove one, and scan them all again (#765)", async () => {
    const mock = await load();
    hear(STATE);
    mock.sentMessages.length = 0;

    side().querySelector<HTMLElement>(".scan .headAction")!.click();
    side().querySelectorAll<HTMLElement>(".scanRemove")[1].click();
    // A folder is only listed: nothing opens it.
    side().querySelector<HTMLElement>(".scanName")!.click();
    const rescan = main().querySelector<HTMLElement>(".changed .headAction")!;
    expect(rescan.getAttribute("aria-label")).toBe("Rescan");
    rescan.click();

    expect(mock.sentMessages).toEqual([
      { command: "addScanDirectory" },
      { command: "removeScanDirectory", path: "/net/work" },
      { command: "rescan" }
    ]);
  });

  it("offers Rescan with nothing listed, and while it is worked out (#765)", async () => {
    await load();
    for (const changed of [[], null]) {
      hear({ ...STATE, welcome: { ...WELCOME, changed } });
      expect(main().querySelector(".changed .headAction")).not.toBeNull();
    }
  });

  it("lists the worktrees that changed last in the main area, in the host's order, one with changes marked", async () => {
    await load();
    hear(STATE);

    expect(main().querySelector(".changed h3")!.textContent).toBe("Recent Changes");
    const rows = Array.from(main().querySelectorAll<HTMLElement>(".changedOpen"));
    expect(
      rows.map((row) => ({
        name: row.querySelector(".changedName")!.textContent,
        branch: row.querySelector(".changedBranch")!.textContent,
        path: row.querySelector(".changedPath")!.textContent,
        time: row.querySelector(".changedTime")!.textContent,
        dirty: row.querySelector('[role="img"]')?.getAttribute("aria-label") ?? null
      }))
    ).toEqual([
      {
        name: "<beta>",
        branch: "fix/<b>",
        path: "/repos/beta-<fix>",
        time: "3 hours ago",
        dirty: "Uncommitted changes"
      },
      { name: "<beta>", branch: "01234567", path: "/repos/beta", time: "", dirty: null }
    ]);
  });

  it("leaves a worktree whose changes the host could not tell unmarked, and says no error (#764)", async () => {
    await load();
    const [first] = WELCOME.changed!;
    hear({ ...STATE, welcome: { ...WELCOME, changed: [{ ...first, dirty: null }] } });

    const row = main().querySelector<HTMLElement>(".changedOpen")!;
    expect(row.querySelector(".dirty, [role]")).toBeNull();
    expect(row.textContent).toBe("<beta>fix/<b>/repos/beta-<fix>3 hours ago");
  });

  it("says the times anew every minute, the host sending nothing, each row left as it is (#764)", async () => {
    vi.useFakeTimers();
    try {
      await load();
      const changed = [
        { ...WELCOME.changed![0], changedAt: Date.now() - 1_000 },
        WELCOME.changed![1]
      ];
      hear({ ...STATE, welcome: { ...WELCOME, changed } });
      const rows = Array.from(main().querySelectorAll<HTMLElement>(".changedOpen"));
      const times = () => rows.map((row) => row.querySelector(".changedTime")!.textContent);
      expect(times()).toEqual(["now", ""]);

      vi.advanceTimersByTime(60_000);
      expect(times()).toEqual(["1 minute ago", ""]);
      vi.advanceTimersByTime(60_000);
      expect(times()).toEqual(["2 minutes ago", ""]);
      expect(Array.from(main().querySelectorAll(".changedOpen"))).toEqual(rows);

      // With no list to say times in, nothing to say.
      hear({ ...STATE, welcome: { ...WELCOME, changed: null } });
      vi.advanceTimersByTime(60_000);
      expect(main().querySelector(".changedNone")!.textContent).toBe("Calculating…");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the times in the host's language", async () => {
    await load();
    hear({ ...STATE, welcome: { ...WELCOME, locale: "zh-TW" } });

    expect(main().querySelector(".changedTime")!.textContent).toBe("3 小時前");
  });

  it("says the recent changes are being worked out, or that there are none", async () => {
    await load();
    hear({ ...STATE, welcome: { ...WELCOME, changed: null } });
    expect(main().querySelector(".changedList")).toBeNull();
    expect(main().querySelector(".changedNone")!.textContent).toBe("Calculating…");

    hear({ ...STATE, welcome: { ...WELCOME, changed: [] } });
    expect(main().querySelector(".changedList")).toBeNull();
    expect(main().querySelector(".changedNone")!.textContent).toBe("Worktrees are listed here.");
  });

  it("asks the host to open the worktree of the row clicked", async () => {
    const mock = await load();
    hear(STATE);
    mock.sentMessages.length = 0;

    main().querySelector<HTMLElement>(".changedBranch")!.click();
    main().querySelector<HTMLElement>("h3")!.click();

    expect(mock.sentMessages).toEqual([
      { command: "openChangedWorktree", path: "/repos/beta-<fix>" }
    ]);
  });

  it("keeps the keyboard on the row it was on when the host sends its state again, wherever the row went", async () => {
    await load();
    hear(STATE);
    main().querySelectorAll<HTMLElement>(".changedOpen")[0].focus();

    hear({ ...STATE, welcome: { ...WELCOME, changed: WELCOME.changed!.toReversed() } });

    const held = document.activeElement as HTMLElement;
    expect(held).toBe(main().querySelectorAll(".changedOpen")[1]);
    expect(held.dataset.path).toBe("/repos/beta-<fix>");

    // A row's Forget is not the row's own button.
    const forget = side().querySelectorAll<HTMLElement>(".recentForget")[1];
    forget.focus();
    hear(STATE);
    expect(document.activeElement).toBe(side().querySelectorAll(".recentForget")[1]);

    // Its row gone, nowhere.
    hear({ ...STATE, welcome: { ...WELCOME, recent: [] } });
    expect(document.activeElement).toBe(document.body);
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
