import type { MessageBoxOptions, OpenDialogOptions } from "electron";
import { describe, expect, it } from "vitest";

import type { CloneProgress } from "@ging/core/backend/actions/clone";
import type { CloneRun } from "@ging/core/extension/repoCloneCommand";
import { createRepoCloning, PROGRESS_INTERVAL_MS } from "@ging/desktop/repoCloning";

// Clone Repository on the desktop host (#395), with the Welcome page's prompt,
// the system's folder dialog, core's clone, the askpass route and the Tabs all
// faked: what is asked, in which order, what the Welcome page is shown, and
// what ends up opened. Core's clone itself runs on real git in
// packages/core/tests/actions/clone; the whole path in apps/desktop/e2e.

type InputOptions = {
  prompt: string;
  placeholder?: string;
  validate?: (text: string) => string | undefined;
};

/** A clone that has started, held until the test settles it. */
type Pending = {
  url: string;
  folder: string;
  run: CloneRun;
  settle: (result: { repo: string } | undefined) => void;
  /** Core's clone rejects, as it is not meant to (#589). */
  fail: (error: unknown) => void;
};

type ChooseOptions = { detail?: string; actions: readonly { label: string; value: unknown }[] };

type Answers = {
  /** What the URL prompt answers; `undefined` dismisses it. */
  url?: string;
  /** The folder the dialog answers; `null` cancels it. */
  folder?: string | null;
  /** The label of the action the credentials question is answered by;
   *  `undefined` is the host's Cancel. */
  credentials?: string;
  /** Whether taking the credentials out of the remote URL works. */
  removes?: boolean;
  /** Taking them out is held until the test settles it (`removals`). */
  holdRemoval?: boolean;
};

function make(answers: Answers = {}) {
  const asked: (
    | ["input", InputOptions]
    | ["open", OpenDialogOptions]
    | ["choose", string, ChooseOptions]
  )[] = [];
  const opened: string[] = [];
  const logged: string[] = [];
  const warned: string[] = [];
  /** What reached core and the Tabs, in order. */
  const events: string[] = [];
  const removed: [string, string][] = [];
  /** Whether the clone said it was busy as core and the Tabs were reached. */
  const busyAt: [string, boolean][] = [];
  const clones: Pending[] = [];
  /** Takings out of the credentials held (`holdRemoval`), each settled with
   *  whether it worked. */
  const removals: ((removed: boolean) => void)[] = [];
  /** The message boxes shown over no window. */
  const windowlessBoxes: MessageBoxOptions[] = [];
  /** Whether the clone said it was busy, each time it said what changed. */
  const busyAtChange: boolean[] = [];
  /** Launches that came during the clone, waiting for it to end: opened, as
   *  the window opened them before #501, the moment a change finds it idle
   *  (#527). */
  const launchesWaiting = ["/elsewhere/launched"];
  const launchesOpened: string[] = [];
  const routes = { made: 0, disposed: 0 };
  let changes = 0;
  let clock = 0;
  const cloning = createRepoCloning({
    prompts: {
      input: async (options) => {
        asked.push(["input", options]);
        return "url" in answers ? answers.url : "  https://example.com/owner/app.git  ";
      },
      choose: async <T>(message: string, options: ChooseOptions) => {
        asked.push(["choose", message, options]);
        return options.actions.find(({ label }) => label === answers.credentials)?.value as
          | T
          | undefined;
      },
      showWarning: (message) => {
        warned.push(message);
      }
    },
    dialogs: {
      showOpenDialog: async (options) => {
        asked.push(["open", options]);
        const folder = answers.folder === undefined ? "/work" : answers.folder;
        return folder === null
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [folder] };
      }
    },
    l10n: { t: (key, ...args) => [key, ...args].join("|") },
    logger: { log: (line) => logged.push(line) },
    command: {
      urlProblem: (url) => (url.trim().startsWith("-") ? "clone.url.option" : undefined),
      folderFor: (parent, url) =>
        `${parent}/${url
          .split("/")
          .at(-1)!
          .replace(/\.git$/, "")}`,
      shownUrl: (url) => url.replace(/\/\/[^@/]*@/, "//"),
      hasCredentials: (url) => /\/\/[^@/]*@/.test(url),
      removeCredentials: async (repo, url) => {
        events.push("remove");
        busyAt.push(["remove", cloning.busy()]);
        removed.push([repo, url]);
        if (answers.holdRemoval) return new Promise<boolean>((settle) => removals.push(settle));
        return answers.removes ?? true;
      },
      cloneRepo: (url, folder, run = {}) => {
        events.push("clone");
        return new Promise((settle, fail) => clones.push({ url, folder, run, settle, fail }));
      }
    },
    askpassRoute: () => {
      routes.made += 1;
      return {
        env: { NEO_GIT_GRAPH_ASKPASS_TOKEN: `route-${routes.made}` },
        dispose: () => {
          routes.disposed += 1;
        }
      };
    },
    openRepo: (repo) => {
      events.push("open");
      busyAt.push(["open", cloning.busy()]);
      opened.push(repo);
    },
    windowlessDialogs: {
      showMessageBox: async (options) => {
        windowlessBoxes.push(options);
        return { response: 0 };
      }
    },
    onChange: () => {
      changes += 1;
      busyAtChange.push(cloning.busy());
      if (!cloning.busy()) launchesOpened.push(...launchesWaiting.splice(0));
    },
    now: () => clock
  });
  return {
    cloning,
    asked,
    opened,
    logged,
    warned,
    events,
    removed,
    busyAt,
    clones,
    removals,
    windowlessBoxes,
    busyAtChange,
    launchesOpened,
    routes,
    changes: () => changes,
    tick: (ms: number) => {
      clock += ms;
    }
  };
}

/** Until the clone `h` started has reached core's clone. */
async function started(h: ReturnType<typeof make>): Promise<Pending> {
  await expect.poll(() => h.clones.length).toBe(1);
  return h.clones[0];
}

const progress = (text: string, percent: number): CloneProgress => ({ text, percent });

describe("Clone Repository", () => {
  it("asks for the URL on the Welcome page, then for a folder, and clones into a folder named for it", async () => {
    const h = make();

    const done = h.cloning.clone();
    const clone = await started(h);

    expect(h.asked.map(([kind]) => kind)).toEqual(["input", "open"]);
    const [, input] = h.asked[0] as ["input", InputOptions];
    expect(input.prompt).toBe("desktop.clone.urlPrompt");
    expect(input.placeholder).toBe("desktop.clone.urlPlaceholder");
    // The URL is checked as it is typed, by core's rules.
    expect(input.validate?.("-x")).toBe("clone.url.option");
    expect(input.validate?.("https://example.com/a.git")).toBeUndefined();
    expect(h.asked[1]).toEqual([
      "open",
      {
        properties: ["openDirectory", "createDirectory"],
        buttonLabel: "desktop.folderDialog.clone"
      }
    ]);
    // Trimmed, and under the folder chosen.
    expect(clone.url).toBe("https://example.com/owner/app.git");
    expect(clone.folder).toBe("/work/app");

    clone.settle({ repo: "/work/app" });
    // A clone ran: nothing for the menu to put back (#588).
    expect(await done).toBe(true);
    expect(h.opened).toEqual(["/work/app"]);
    expect(h.logged).toEqual([
      "clone: https://example.com/owner/app.git into /work/app",
      "clone: cloned /work/app"
    ]);
  });

  it.each([
    ["the URL is dismissed", { url: undefined }],
    ["the folder dialog is cancelled", { folder: null }]
  ] satisfies [string, Answers][])("does nothing when %s", async (_, answers) => {
    const h = make(answers);

    // None ran: the menu puts back the Tab it was asked from (#588).
    expect(await h.cloning.clone()).toBe(false);

    expect(h.clones).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(h.routes.made).toBe(0);
    expect(h.cloning.busy()).toBe(false);
  });

  it("runs git with an askpass route of its own, let go once the clone has ended", async () => {
    const h = make();

    const done = h.cloning.clone();
    const clone = await started(h);
    expect(clone.run.gitEnv).toEqual({ NEO_GIT_GRAPH_ASKPASS_TOKEN: "route-1" });
    expect(h.routes).toEqual({ made: 1, disposed: 0 });

    clone.settle(undefined);
    await done;
    expect(h.routes).toEqual({ made: 1, disposed: 1 });
  });

  it("shows the Welcome page where the clone has got to, every so often and at each stage's end", async () => {
    const h = make({
      url: "https://user:token@example.com/app.git",
      // Cloned as it is (#471), as before.
      credentials: "desktop.clone.credentials.keep"
    });

    const done = h.cloning.clone();
    const clone = await started(h);
    expect(h.cloning.panel()).toEqual({
      // No credentials shown.
      title: "desktop.clone.title|https://example.com/app.git",
      folder: "desktop.clone.into|/work/app",
      stage: "desktop.clone.starting",
      percent: null,
      cancelling: false,
      cancel: "dialog.cancel"
    });

    const before = h.changes();
    clone.run.onProgress?.(progress("Receiving objects:  10% (1/10)", 10));
    clone.run.onProgress?.(progress("Receiving objects:  20% (2/10)", 20));
    // The second came too soon after the first to be shown on its own...
    expect(h.changes()).toBe(before + 1);
    // ...but the panel says the latest, whenever it is drawn.
    expect(h.cloning.panel()).toMatchObject({
      stage: "Receiving objects:  20% (2/10)",
      percent: 20
    });
    h.tick(PROGRESS_INTERVAL_MS);
    clone.run.onProgress?.(progress("Receiving objects:  30% (3/10)", 30));
    clone.run.onProgress?.(progress("Receiving objects: 100% (10/10), done.", 100));
    expect(h.changes()).toBe(before + 3);

    clone.settle({ repo: "/work/app" });
    await done;
    expect(h.cloning.panel()).toBeNull();
  });

  it("cancels the clone running: its signal aborts, the panel says so, and nothing opens", async () => {
    const h = make();

    const done = h.cloning.clone();
    const clone = await started(h);
    h.cloning.cancel();

    expect(clone.run.signal?.aborted).toBe(true);
    expect(h.cloning.panel()).toMatchObject({
      stage: "desktop.clone.cancelling",
      percent: null,
      cancelling: true
    });
    // Core answers nothing for a cancelled clone, once git is gone.
    clone.settle(undefined);
    await done;
    expect(h.opened).toEqual([]);
    expect(h.cloning.panel()).toBeNull();
    expect(h.logged).toContain("clone: cancelled");
  });

  it("opens nothing after a clone that failed", async () => {
    const h = make();

    const done = h.cloning.clone();
    (await started(h)).settle(undefined);
    // It ran, and said why it failed on the Welcome page: left there (#588).
    expect(await done).toBe(true);

    expect(h.opened).toEqual([]);
    expect(h.logged.at(-1)).toBe("clone: did not clone");
  });

  it("is idle again, and says so, when core's clone rejects: the next clone is asked for (#589)", async () => {
    const h = make();

    const done = h.cloning.clone();
    (await started(h)).fail(new Error("spawn failed"));
    await expect(done).rejects.toThrow("spawn failed");

    expect(h.cloning.busy()).toBe(false);
    expect(h.cloning.panel()).toBeNull();
    expect(h.busyAtChange.at(-1)).toBe(false);
    expect(h.routes).toEqual({ made: 1, disposed: 1 });
    expect(h.opened).toEqual([]);
    // Not turned away as one already running.
    const again = h.cloning.clone();
    await expect.poll(() => h.clones.length).toBe(2);
    expect(h.asked.filter(([kind]) => kind === "input")).toHaveLength(2);
    h.clones[1].settle(undefined);
    await again;
  });

  it("tells the clone running apart, by its URL without credentials and its folder, from none (#589)", async () => {
    const h = make({
      url: "https://user:token@example.com/app.git",
      credentials: "desktop.clone.credentials.keep"
    });
    expect(h.cloning.cloneRunning()).toBeNull();

    const done = h.cloning.clone();
    // Asked for, not running yet.
    expect(h.cloning.cloneRunning()).toBeNull();
    const clone = await started(h);
    expect(h.cloning.cloneRunning()).toEqual({
      url: "https://example.com/app.git",
      folder: "/work/app"
    });

    clone.settle(undefined);
    await done;
    expect(h.cloning.cloneRunning()).toBeNull();
  });

  it("runs one clone at a time: another asked for meanwhile does nothing", async () => {
    const h = make();

    const first = h.cloning.clone();
    expect(h.cloning.busy()).toBe(true);
    expect(await h.cloning.clone()).toBe(false);
    const clone = await started(h);
    expect(await h.cloning.clone()).toBe(false);

    expect(h.clones).toHaveLength(1);
    expect(h.asked.filter(([kind]) => kind === "input")).toHaveLength(1);
    clone.settle({ repo: "/work/app" });
    await first;
    expect(h.cloning.busy()).toBe(false);
  });

  it("stays busy from being asked for until the clone runs: no Tab opens as the questions end (#527)", async () => {
    const h = make();

    const done = h.cloning.clone();
    const clone = await started(h);

    // Every change said, the URL and folder asked and the clone started,
    // found it busy: nothing waiting for it opened.
    expect(h.busyAtChange.length).toBeGreaterThan(0);
    expect(h.busyAtChange.every(Boolean)).toBe(true);
    expect(h.launchesOpened).toEqual([]);
    expect(h.cloning.busy()).toBe(true);
    clone.settle(undefined);
    await done;
  });

  it.each([
    ["the URL is dismissed", { url: undefined }],
    ["the folder dialog is cancelled", { folder: null }]
  ] satisfies [string, Answers][])(
    "is idle again, and says so, when %s (#527)",
    async (_, answers) => {
      const h = make(answers);

      await h.cloning.clone();

      expect(h.busyAtChange).toEqual([true, false]);
      expect(h.launchesOpened).toEqual(["/elsewhere/launched"]);
    }
  );

  it("cancels the clone running when the window goes, opens nothing, and says when it has ended", async () => {
    const h = make();

    const done = h.cloning.clone();
    const clone = await started(h);
    let ended = false;
    const disposed = h.cloning.dispose().then(() => {
      ended = true;
    });

    expect(clone.run.signal?.aborted).toBe(true);
    await Promise.resolve();
    expect(ended).toBe(false);
    // Even had git finished first, nothing opens in a window that is gone.
    clone.settle({ repo: "/work/app" });
    await Promise.all([done, disposed]);
    expect(ended).toBe(true);
    expect(h.opened).toEqual([]);
    await h.cloning.clone();
    expect(h.clones).toHaveLength(1);
  });
});

describe("Clone Repository of a URL with credentials in it (#471)", () => {
  const TOKEN = "s3cr3t-token";
  const URL_WITH_TOKEN = `https://user:${TOKEN}@example.com/owner/app.git`;
  /** The actions the credentials question offers, by their labels. */
  const STRIP = "desktop.clone.credentials.remove";
  const KEEP = "desktop.clone.credentials.keep";

  /** Every line logged, warned or shown has no token in it. */
  function expectNoToken(h: ReturnType<typeof make>) {
    for (const line of [...h.logged, ...h.warned]) expect(line).not.toContain(TOKEN);
  }

  it("does not ask about credentials when the URL has none", async () => {
    const h = make({ url: "https://example.com/owner/app.git" });

    const done = h.cloning.clone();
    (await started(h)).settle({ repo: "/work/app" });
    await done;

    expect(h.asked.map(([kind]) => kind)).toEqual(["input", "open"]);
    expect(h.removed).toEqual([]);
  });

  it("asks once, after the URL and before the folder, without the credentials in the question", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: KEEP });

    const done = h.cloning.clone();
    const clone = await started(h);

    expect(h.asked.map(([kind]) => kind)).toEqual(["input", "choose", "open"]);
    const [, message, options] = h.asked[1] as ["choose", string, ChooseOptions];
    expect(message).toBe("desktop.clone.credentials.message");
    expect(options.detail).toBe("desktop.clone.credentials.detail");
    expect(options.actions.map(({ label }) => label)).toEqual([STRIP, KEEP]);
    for (const text of [message, options.detail, ...options.actions.map(({ label }) => label)]) {
      expect(text).not.toContain(TOKEN);
    }
    clone.settle({ repo: "/work/app" });
    await done;
    expectNoToken(h);
  });

  it("does nothing on Cancel: no folder asked, no git, and a cancel logged", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: undefined });

    expect(await h.cloning.clone()).toBe(false);

    expect(h.asked.map(([kind]) => kind)).toEqual(["input", "choose"]);
    expect(h.clones).toEqual([]);
    expect(h.routes.made).toBe(0);
    expect(h.opened).toEqual([]);
    expect(h.cloning.busy()).toBe(false);
    expect(h.logged).toEqual(["clone: cancelled"]);
    expectNoToken(h);
  });

  it("clones with the URL as typed, takes the credentials out of the remote URL, then opens the Tab", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: STRIP });

    const done = h.cloning.clone();
    const clone = await started(h);
    // git is handed the credentials: they are what lets it in.
    expect(clone.url).toBe(URL_WITH_TOKEN);
    clone.settle({ repo: "/work/app" });
    await done;

    expect(h.removed).toEqual([["/work/app", URL_WITH_TOKEN]]);
    expect(h.events).toEqual(["clone", "remove", "open"]);
    expect(h.opened).toEqual(["/work/app"]);
    expect(h.warned).toEqual([]);
    expectNoToken(h);
  });

  it("stays busy while it takes the credentials out, and until it opens the Tab, so nothing takes its new tab meanwhile", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: STRIP });

    const done = h.cloning.clone();
    (await started(h)).settle({ repo: "/work/app" });
    await done;

    // Idle as it hands the repository to the Tabs: its own new tab is the
    // one that becomes the repository's Tab (tabWindow.ts).
    expect(h.busyAt).toEqual([
      ["remove", true],
      ["open", false]
    ]);
    expect(h.cloning.busy()).toBe(false);
  });

  it("is busy while the credentials are being taken out: no second clone, and nothing waiting opens (#528)", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: STRIP, holdRemoval: true });

    const done = h.cloning.clone();
    (await started(h)).settle({ repo: "/work/app" });
    await expect.poll(() => h.removals.length).toBe(1);

    expect(h.cloning.busy()).toBe(true);
    // The menu's Clone, or the Welcome page's, asked for meanwhile, does
    // nothing.
    await h.cloning.clone();
    expect(h.asked.filter(([kind]) => kind === "input")).toHaveLength(1);
    expect(h.logged).toContain("clone: one is already being asked for or running");
    expect(h.busyAtChange.every(Boolean)).toBe(true);
    expect(h.launchesOpened).toEqual([]);
    expect(h.opened).toEqual([]);
    // Shown busy on the Welcome page meanwhile, its Cancel too late to stop
    // anything: the clone is made, and not running any more.
    expect(h.cloning.panel()).toEqual({
      title: "desktop.clone.title|https://example.com/owner/app.git",
      folder: "desktop.clone.into|/work/app",
      stage: "desktop.clone.finishing",
      percent: null,
      cancelling: true,
      cancel: "dialog.cancel"
    });
    expect(h.cloning.cloneRunning()).toBeNull();

    h.removals[0](true);
    await done;
    expect(h.opened).toEqual(["/work/app"]);
    expect(h.launchesOpened).toEqual([]);
  });

  it("clones as before when asked to keep them, and asks nothing more", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: KEEP });

    const done = h.cloning.clone();
    const clone = await started(h);
    expect(clone.url).toBe(URL_WITH_TOKEN);
    clone.settle({ repo: "/work/app" });
    await done;

    expect(h.removed).toEqual([]);
    expect(h.events).toEqual(["clone", "open"]);
    expect(h.asked.filter(([kind]) => kind === "choose")).toHaveLength(1);
    expect(h.warned).toEqual([]);
    expectNoToken(h);
  });

  it("opens the Tab all the same when the credentials cannot be taken out, and warns that they are still there", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: STRIP, removes: false });

    const done = h.cloning.clone();
    (await started(h)).settle({ repo: "/work/app" });
    await done;

    expect(h.opened).toEqual(["/work/app"]);
    expect(h.warned).toEqual(["desktop.clone.credentials.notRemoved|/work/app"]);
    expect(h.windowlessBoxes).toEqual([]);
    expect(h.logged).toContain(
      "clone: could not remove the credentials from the remote URL of /work/app"
    );
    expectNoToken(h);
  });

  it("says so in a box over no window when the credentials cannot be taken out after the window has gone (#528)", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: STRIP, removes: false });

    const done = h.cloning.clone();
    const clone = await started(h);
    const disposed = h.cloning.dispose();
    clone.settle({ repo: "/work/app" });
    await Promise.all([done, disposed]);

    // Not on the Welcome page's, whose window is gone: a box of its own.
    expect(h.warned).toEqual([]);
    expect(h.windowlessBoxes).toEqual([
      { type: "warning", message: "desktop.clone.credentials.notRemoved|/work/app" }
    ]);
    expect(h.logged).toContain(
      "clone: could not remove the credentials from the remote URL of /work/app"
    );
    expect(h.opened).toEqual([]);
    expectNoToken(h);
  });

  it("has not ended, for the window going, until the credentials are taken out (#528)", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: STRIP, holdRemoval: true });

    const done = h.cloning.clone();
    const clone = await started(h);
    let ended = false;
    const disposed = h.cloning.dispose().then(() => {
      ended = true;
    });
    clone.settle({ repo: "/work/app" });
    // Taken out all the same: the clone is on the disk.
    await expect.poll(() => h.removals.length).toBe(1);
    await Promise.resolve();
    expect(ended).toBe(false);

    h.removals[0](true);
    await Promise.all([done, disposed]);
    expect(ended).toBe(true);
    expect(h.windowlessBoxes).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  it("removes nothing from a clone that failed", async () => {
    const h = make({ url: URL_WITH_TOKEN, credentials: STRIP });

    const done = h.cloning.clone();
    (await started(h)).settle(undefined);
    await done;

    expect(h.removed).toEqual([]);
    expect(h.opened).toEqual([]);
    expectNoToken(h);
  });
});
