import * as cp from "node:child_process";
import * as fs from "node:fs";

import { describe, expect, it, onTestFinished } from "vitest";

import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import {
  identifyRepository,
  loadWorktrees,
  storedWorktreeUnusable,
  worktreeUnusableIn
} from "@ging/core/extension/repoWorktrees";
import { createWorktreeRemoval } from "@ging/core/extension/worktreeRemoval";
import { ExtensionState } from "@ging/core/extensionState";
import type { Prompts } from "@ging/core/host/ports";
import { TabStates } from "@ging/core/tabStates";
import { createDesktopRepoSource } from "@ging/desktop/ports/repoSource";
import { openDesktopStorage } from "@ging/desktop/ports/storage";
import { createTabWindow, isRepoTab, type TabRepoIdentity } from "@ging/desktop/tabWindow";
import { tabAskingOn } from "@ging/desktop/worktreeRemovable";
import { createWorktreeRemover } from "@ging/desktop/worktreeRemoval";
import type { WorktreeEntry } from "@ging/shared/backend/types";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// Removing a worktree from a repository's Tab (#510): the window's Tabs as the
// main process runs them, with the views and pages faked; core's removal, real
// git and the disk real. What a page was asked, and whether it still watched
// its folder when git ran, is what each fake page records.

type FakeView = { loads: number[] };
type FakePage = {
  graph: boolean;
  shows: string;
  /** Its folder is watched: until it is disposed of. */
  watching: boolean;
  disposed: boolean;
  /** A prompt of its waits for an answer, as a test sets it. */
  asking: boolean;
  /** A git of its is out on the network, as a test sets it. */
  working: boolean;
  /** Its graph and side views were told to read the repository again. */
  refreshes: number;
  /** Throws once disposed of, as a part of an instance's disposal may. */
  throwsOnDispose: boolean;
  busy(): boolean;
  dispose(): void;
};

/** Does nothing. */
const nothing = () => {};

/** Whether a Tab's page waits for an answer, as a test set it. */
const asks = (tab: { content: { page: FakePage } }) => tab.content.page.asking;

const gitIdentity = async (folder: string): Promise<TabRepoIdentity | null> => {
  const identity = await identifyRepository(folder, "git");
  return identity === null ? null : { key: identity.key, main: identity.main };
};

const listingClients = createRepoGitClients({ gitPath: () => "git" });

/** The worktrees git lists for `main`, as a Worktrees view lists them. */
const listing = (main: string): Promise<WorktreeEntry[]> =>
  loadWorktrees(listingClients.gitClientFor(main));

/** The worktree paths git lists for `main`. */
function worktreePaths(main: string): string[] {
  return cp
    .execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: main, stdio: "pipe" })
    .toString()
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

/** The Tabs and a repository with a linked worktree `linked`; `main` its
 *  main worktree, or — `bare` — the folder of a bare repository, which has
 *  no main working tree. */
function setUp({ bare = false }: { bare?: boolean } = {}) {
  const userData = makeTempDir("ging-worktree-removal-");
  const made = toRepoPath(makeRepo());
  const main = bare ? `${made}-bare.git` : made;
  if (bare) git(["clone", "--bare", "--template=", made, main], made);
  const linked = `${main}-linked`;
  git(["worktree", "add", linked, "-b", "linked"], main);
  onTestFinished(() => [userData, linked, main, made].forEach(rmrf));

  const storage = openDesktopStorage(userData);
  const repoSource = createDesktopRepoSource(new ExtensionState(storage), { gitPath: () => "git" });
  const logged: string[] = [];
  /** Every page made, in order. */
  const pages: FakePage[] = [];
  /** What each page was asked or told: by the worktree it shows. */
  const asked: { page: string; kind: "choose" | "showError"; message: string; detail?: string }[] =
    [];
  /** The labels the questions are answered with, in order; undefined
   *  dismisses. */
  const replies: (string | undefined)[] = [];
  /** Whether the page that showed the worktree still watched it, each time
   *  `git worktree remove` ran. */
  const watchedWhenGitRan: boolean[] = [];
  /** Run as each question is asked, before it is answered. */
  let onAsk: () => void = nothing;
  /** What the user was asked about letting a busy Tab go: the worktree it
   *  shows, and where to (null: closed). */
  const leaveAsked: { shows: string | null; to: string | null }[] = [];
  /** Whether the user lets a busy Tab go, in order; yes once none is left. */
  const leaveReplies: boolean[] = [];
  /** Run as the user is asked about letting a busy Tab go, before answering. */
  let onLeave: () => void = nothing;
  /** Whether `folder` is `linked` or a folder in it. */
  const inLinked = (folder: string) => folder === linked || folder.startsWith(`${linked}/`);

  const window = createTabWindow<FakeView, FakePage>({
    tabStates: new TabStates(storage),
    repoSource,
    logger: {
      log: (line) => logged.push(line),
      logError: (line) => logged.push(`ERROR ${line}`)
    },
    identify: gitIdentity,
    storedWorktreeUnusable: (entry, repository) => storedWorktreeUnusable(entry, repository, "git"),
    unusable: (worktree, repository) => worktreeUnusableIn(worktree, repository, "git"),
    confirmLeave: async (tab, to) => {
      leaveAsked.push({ shows: isRepoTab(tab) ? tab.content.worktree : null, to });
      onLeave();
      return leaveReplies.shift() ?? true;
    },
    makeView: () => ({ loads: [] }),
    graphPage: (_view, shows) => {
      const page: FakePage = {
        graph: true,
        shows,
        watching: true,
        disposed: false,
        asking: false,
        working: false,
        refreshes: 0,
        throwsOnDispose: false,
        busy: () => page.asking || page.working,
        dispose: () => {
          page.watching = false;
          page.disposed = true;
          if (page.throwsOnDispose) throw new Error("a part of it failed");
        }
      };
      pages.push(page);
      return page;
    },
    noticePage: () => {
      throw new Error("no notice is shown here");
    },
    welcomePage: () => {
      throw new Error("no new tab is opened here");
    },
    settingsPage: () => {
      throw new Error("the settings are not opened here");
    },
    load: (view, id) => view.loads.push(id),
    disposeView: () => {},
    reveal: () => {},
    onChange: () => {}
  });

  const promptsOf = (page: FakePage): Pick<Prompts, "choose" | "showError"> => ({
    choose: async (message, { detail, actions }) => {
      asked.push({ page: page.shows, kind: "choose", message, detail });
      onAsk();
      const label = replies.shift();
      return actions.find((action) => action.label === label)?.value;
    },
    showError: async (message) => {
      asked.push({ page: page.shows, kind: "showError", message });
      return undefined;
    }
  });

  const clients = createRepoGitClients({ gitPath: () => "git" });
  const removal = createWorktreeRemoval({
    l10n: { t: (key: string, ...args: unknown[]) => [key, ...args].join("|") },
    gitClientFor: (repo) => {
      const client = clients.gitClientFor(repo);
      const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
      (client as unknown as { raw: (args: string[]) => Promise<string> }).raw = (args) => {
        // Past any `-c <config>` before it.
        const at = args.indexOf("worktree");
        if (at !== -1 && args[at + 1] === "remove") {
          watchedWhenGitRan.push(pages.some((page) => inLinked(page.shows) && page.watching));
        }
        return raw(args);
      };
      return client;
    }
  });
  const remover = createWorktreeRemover<FakeView, FakePage>({
    window: () => window,
    removal,
    promptsOf: (tab) => promptsOf(tab.content.page),
    asking: (tab) => tab.content.page.asking,
    refresh: (tab) => void tab.content.page.refreshes++,
    reveal: () => {},
    l10n: { t: (key: string, ...args: unknown[]) => [key, ...args].join("|") },
    logger: {
      log: (line) => logged.push(line),
      logError: (line) => logged.push(`ERROR ${line}`)
    }
  });
  const shown = () =>
    window.tabs.list().map((tab) => ({
      shows: isRepoTab(tab) ? tab.content.worktree : null,
      focused: tab === window.tabs.focused(),
      standalone: isRepoTab(tab) && tab.content.standalone
    }));
  return {
    main,
    linked,
    window,
    remover,
    pages,
    asked,
    logged,
    shown,
    watchedWhenGitRan,
    leaveAsked,
    inLinked,
    answer: (...labels: (string | undefined)[]) => replies.push(...labels),
    /** How the user answers each question about letting a busy Tab go. */
    answerLeave: (...lets: boolean[]) => leaveReplies.push(...lets),
    onLeave: (run: () => void) => {
      onLeave = run;
    },
    onAsk: (run: () => void) => {
      onAsk = run;
    }
  };
}

const signal = () => new AbortController().signal;

describe("removing a worktree from a repository's Tab", () => {
  it("removes the Tab's own linked worktree, going back to the main worktree first", async () => {
    const { main, linked, window, remover, asked, shown, pages, watchedWhenGitRan, answer } =
      setUp();
    const tab = await window.openRepo(linked);
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("removed");

    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.existsSync(linked)).toBe(false);
    expect(asked).toEqual([
      {
        page: linked,
        kind: "choose",
        message: `worktree.remove.confirm|${linked}`,
        detail: ["worktree.remove.confirmDetail", "worktree.remove.switchBack"].join("\n")
      }
    ]);
    expect(watchedWhenGitRan).toEqual([false]);
    // The main worktree's page lists the worktrees again.
    expect(pages.find((page) => page.shows === main)?.refreshes).toBeGreaterThan(0);
  });

  it("removes a clean worktree open in a standalone Tab, closing that Tab first, as the question says", async () => {
    const { main, linked, window, remover, asked, shown, watchedWhenGitRan, answer } = setUp();
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("removed");

    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.existsSync(linked)).toBe(false);
    expect(asked).toEqual([
      expect.objectContaining({
        page: main,
        detail: ["worktree.remove.confirmDetail", "worktree.remove.closeTab"].join("\n")
      })
    ]);
    expect(watchedWhenGitRan).toEqual([false]);
  });

  it("opens the standalone Tab it closed again in the background, after the others, when the worktree stays, saying why where it was asked", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const other = toRepoPath(makeRepo());
    onTestFinished(() => rmrf(other));
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    await window.openRepo(other);
    window.tabs.focus(tab.id);
    // Locked once asked: git refuses it, and the worktree stays.
    onAsk(() => git(["worktree", "lock", linked], main));
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("failed");
    // Opened again in turn, as the Tabs' opens are: there once they have
    // settled. Nothing here opens it but the removal (#620).
    await window.settled();

    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: other, focused: false, standalone: false },
      { shows: linked, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
    expect(asked.at(-1)).toMatchObject({
      page: main,
      kind: "showError",
      message: expect.stringMatching(`^worktree.remove.failed\\|${linked}`)
    });
  });

  it("keeps the repository's Tab on the main worktree when the worktree it left stays, saying why there", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const tab = await window.openRepo(linked);
    onAsk(() => git(["worktree", "lock", linked], main));
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("failed");

    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(asked.at(-1)).toMatchObject({ page: main, kind: "showError" });
  });

  it("says in another Tab that asks meanwhile that a removal is under way, removing nothing there (#618)", async () => {
    const { main, linked, window, remover, asked, onAsk } = setUp();
    const other = toRepoPath(makeRepo());
    const otherLinked = `${other}-linked`;
    git(["worktree", "add", otherLinked, "-b", "linked"], other);
    onTestFinished(() => [otherLinked, other].forEach(rmrf));
    const tab = await window.openRepo(main);
    const otherTab = await window.openRepo(other);
    const otherListed = await listing(other);
    /** What the other Tab's removal came to, asked while the first asks. */
    let second: Promise<unknown> = Promise.resolve();
    onAsk(() => {
      second = remover.remove(otherTab.id, otherLinked, otherListed, signal());
    });

    // The first is dismissed once the other Tab has asked.
    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("cancelled");

    expect(await second).toBe("busy");
    expect(asked).toEqual([
      expect.objectContaining({ page: main, kind: "choose" }),
      { page: other, kind: "showError", message: "worktree.remove.busy" }
    ]);
    expect(worktreePaths(other)).toEqual([other, otherLinked]);
  });

  it("removes nothing, saying why in the Tab that asked, when a bare repository's Tab asks to remove its own worktree: there is no main working tree to go back to (#620)", async () => {
    const { main, linked, window, remover, asked, shown, answer } = setUp({ bare: true });
    const tab = await window.openRepo(linked);
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBeNull();

    expect(asked).toEqual([
      { page: linked, kind: "showError", message: "desktop.worktree.cannotRemove.noMain" }
    ]);
    // Not switched to the bare repository's folder.
    expect(shown()).toEqual([{ shows: linked, focused: true, standalone: false }]);
    expect(worktreePaths(main)).toEqual([main, linked]);
    expect(fs.existsSync(linked)).toBe(true);
  });

  it("removes nothing, saying why in the Tab that asked, when the main worktree git lists is no working tree to go back to (#610)", async () => {
    const { window, remover, asked, shown, logged, answer } = setUp();
    const base = toRepoPath(makeTempDir("ging-worktree-removal-separate-"));
    onTestFinished(() => rmrf(base));
    // Its Git folder apart from its working tree: git lists that folder as
    // the main worktree.
    const [gitDir, work, linked] = [`${base}/repo.git`, `${base}/main`, `${base}/linked`];
    cp.execFileSync("git", ["init", "-q", `--separate-git-dir=${gitDir}`, work]);
    git(
      ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "i"],
      work
    );
    git(["worktree", "add", "-q", linked, "-b", "linked"], work);
    const listed = await listing(linked);
    const main = listed[0].path;
    const tab = await window.openRepo(linked);
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, listed, signal())).toBe("cancelled");

    expect(asked.map(({ kind, message }) => ({ kind, message }))).toEqual([
      { kind: "choose", message: `worktree.remove.confirm|${linked}` },
      {
        kind: "showError",
        message: `desktop.worktree.cannotSwitch.notWorkingTree|${main}`
      }
    ]);
    expect(logged).toContain(
      `worktree.remove: cannot go back to ${main}: notWorkingTree, ${linked} kept`
    );
    expect(shown()).toEqual([{ shows: linked, focused: true, standalone: false }]);
    expect(fs.existsSync(linked)).toBe(true);
  });

  it("removes nothing, saying why in the Tab that asked, while the main worktree it would go back to is open in another Tab", async () => {
    const { main, linked, window, remover, asked, shown } = setUp();
    const tab = await window.openRepo(linked);
    await window.openStandalone(main, main);
    window.tabs.focus(tab.id);

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBeNull();

    expect(asked).toEqual([
      {
        page: linked,
        kind: "showError",
        message: "desktop.worktree.cannotRemove.mainElsewhere"
      }
    ]);
    expect(shown()).toEqual([
      { shows: linked, focused: true, standalone: false },
      { shows: main, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
    expect(fs.existsSync(linked)).toBe(true);
  });

  it("removes nothing, saying why, when the main worktree is opened in another Tab while the user is asked", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const tab = await window.openRepo(linked);
    onAsk(() => void window.openStandalone(main, main, { background: true }));
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("cancelled");

    expect(asked.map(({ kind, message }) => [kind, message])).toEqual([
      ["choose", `worktree.remove.confirm|${linked}`],
      ["showError", "desktop.worktree.cannotRemove.mainElsewhere"]
    ]);
    expect(shown()).toEqual([
      { shows: linked, focused: true, standalone: false },
      { shows: main, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("stops what watched the worktree before git runs, even when disposing of what showed it throws", async () => {
    const { main, linked, window, remover, pages, logged, watchedWhenGitRan, answer } = setUp();
    // Its own worktree, and — once it is back — one in a standalone Tab.
    const tab = await window.openRepo(linked);
    pages.at(-1)!.throwsOnDispose = true;
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("removed");
    expect(watchedWhenGitRan).toEqual([false]);

    git(["worktree", "add", linked, "linked"], main);
    await window.openStandalone(linked, main);
    pages.at(-1)!.throwsOnDispose = true;
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("removed");
    expect(watchedWhenGitRan).toEqual([false, false]);
    expect(worktreePaths(main)).toEqual([main]);
    expect(logged.filter((line) => line.includes("a part of it failed"))).toHaveLength(2);
  });

  it("removes nothing, asking nothing, while the Tab showing the worktree waits for an answer", async () => {
    const { main, linked, window, remover, asked, pages } = setUp();
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    pages.at(-1)!.asking = true;

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBeNull();

    expect(asked).toEqual([]);
    expect(window.tabs.list()).toHaveLength(2);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("tells a Tab on the worktree waits for an answer as the remover refuses by, however the worktree is spelled (#620)", async () => {
    const { main, linked, window, remover, asked, pages, shown } = setUp();
    const link = `${linked}-link`;
    fs.symlinkSync(linked, link);
    onTestFinished(() => fs.unlinkSync(link));
    const tab = await window.openRepo(main);
    // Opened through the link: the Tab spells it so, git does not.
    await window.openStandalone(link, main);
    const holder = pages.at(-1)!;
    window.tabs.focus(tab.id);
    expect(shown().map(({ shows }) => shows)).toEqual([main, link]);

    expect([linked, link].map((spelled) => tabAskingOn(window, spelled, asks))).toEqual([
      undefined,
      undefined
    ]);
    holder.asking = true;
    expect(
      [linked, link].map((spelled) => tabAskingOn(window, spelled, asks)?.content.page)
    ).toEqual([holder, holder]);

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBeNull();
    expect(asked).toEqual([]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("tells a Tab on a repository nested in the worktree waits for an answer as the remover refuses by (#620)", async () => {
    const { main, linked, window, remover, asked, pages } = setUp();
    const nested = `${linked}/nested`;
    fs.mkdirSync(nested);
    git(["init", "--template=", "-b", "main"], nested);
    const tab = await window.openRepo(main);
    await window.openRepo(nested);
    pages.at(-1)!.asking = true;
    window.tabs.focus(tab.id);

    expect(tabAskingOn(window, linked, asks)?.content.worktree).toBe(nested);
    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBeNull();
    expect(asked).toEqual([]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  // #619: the Tabs let go of the worktree as the window lets go of any Tab,
  // in turn with its other opens and switches, and only the ones the
  // question said.

  it("asks before closing a busy standalone Tab on the worktree, removing nothing once the user keeps it", async () => {
    const { main, linked, window, remover, pages, shown, leaveAsked, answer, answerLeave } =
      setUp();
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    window.tabs.focus(tab.id);
    pages.at(-1)!.working = true;
    answer("worktree.remove.action");
    answerLeave(false);

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("cancelled");

    expect(leaveAsked).toEqual([{ shows: linked, to: null }]);
    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: linked, focused: false, standalone: true }
    ]);
    expect(pages.at(-1)!.disposed).toBe(false);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("closes a busy standalone Tab on the worktree once the user lets it go, then removes the worktree", async () => {
    const { main, linked, window, remover, pages, shown, leaveAsked, answer, answerLeave } =
      setUp();
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    window.tabs.focus(tab.id);
    pages.at(-1)!.working = true;
    answer("worktree.remove.action");
    answerLeave(true);

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("removed");

    expect(leaveAsked).toEqual([{ shows: linked, to: null }]);
    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(worktreePaths(main)).toEqual([main]);
  });

  it("removes nothing, closing nothing, when the standalone Tab on the worktree waits for an answer by the time it would close", async () => {
    const { main, linked, window, remover, pages, shown, leaveAsked, answer, onAsk } = setUp();
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    window.tabs.focus(tab.id);
    const holder = pages.at(-1)!;
    onAsk(() => {
      holder.asking = true;
    });
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("cancelled");

    expect(leaveAsked).toEqual([]);
    expect(holder.disposed).toBe(false);
    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: linked, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("removes nothing, saying why, when the main worktree was asked to open in another Tab before the Tab could go back to it", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const other = toRepoPath(makeRepo());
    onTestFinished(() => rmrf(other));
    const tab = await window.openRepo(linked);
    // Asked for while the user is asked, behind an open that waits on git:
    // not open yet when the removal lets go of the worktree.
    let opening: Promise<unknown> = Promise.resolve();
    onAsk(() => {
      opening = Promise.all([
        window.openRepo(other),
        window.openStandalone(main, main, { background: true })
      ]);
    });
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("cancelled");
    await opening;

    expect(asked.map(({ page, kind, message }) => [page, kind, message])).toEqual([
      [linked, "choose", `worktree.remove.confirm|${linked}`],
      [linked, "showError", "desktop.worktree.cannotRemove.mainElsewhere"]
    ]);
    expect(shown().map(({ shows, standalone }) => [shows, standalone])).toEqual([
      [linked, false],
      [other, false],
      [main, true]
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("closes a Tab on a repository nested in the worktree before git runs, nothing left watching it once the worktree is removed by force", async () => {
    const {
      main,
      linked,
      window,
      remover,
      pages,
      asked,
      shown,
      watchedWhenGitRan,
      inLinked,
      answer
    } = setUp();
    const nested = `${linked}/nested`;
    fs.mkdirSync(nested);
    git(["init", "--template=", "-b", "main"], nested);
    const tab = await window.openRepo(main);
    await window.openRepo(nested);
    window.tabs.focus(tab.id);
    // The nested repository goes only once told to by itself (#793).
    const yes = "worktree.remove.forceAction";
    answer("worktree.remove.action", yes, yes);

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("removed");

    expect(asked.map(({ message, detail }) => [message, detail])).toEqual([
      [
        `worktree.remove.confirm|${linked}`,
        ["worktree.remove.confirmDetail", "worktree.remove.closeTab"].join("\n")
      ],
      [
        `worktree.remove.reposPrompt|${linked}`,
        ["worktree.remove.reposDetail", "nested"].join("\n")
      ],
      [`worktree.remove.forcePrompt|${linked}`, "worktree.remove.forceDetail"]
    ]);
    // Refused first, with what it would lose; then by force.
    expect(watchedWhenGitRan).toEqual([false, false]);
    expect(pages.filter((page) => inLinked(page.shows) && page.watching)).toEqual([]);
    expect(shown()).toEqual([{ shows: main, focused: true, standalone: false }]);
    expect(fs.existsSync(linked)).toBe(false);
  });

  it("opens a Tab it closed on a nested repository again, behind the others, when the worktree stays", async () => {
    const { main, linked, window, remover, shown, answer, onAsk } = setUp();
    const nested = `${linked}/nested`;
    fs.mkdirSync(nested);
    git(["init", "--template=", "-b", "main"], nested);
    const tab = await window.openRepo(main);
    await window.openRepo(nested);
    window.tabs.focus(tab.id);
    // Locked once asked: git refuses it, by force too, and the worktree stays.
    let locked = false;
    onAsk(() => {
      if (!locked) git(["worktree", "lock", linked], main);
      locked = true;
    });
    const yes = "worktree.remove.forceAction";
    answer("worktree.remove.action", yes, yes);

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("failed");
    // In turn after the open again: nothing to switch, the Tab on main already.
    expect(await window.switchWorktree(tab.id, main)).toBe("shown");

    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: nested, focused: false, standalone: false }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("removes nothing, closing nothing, when a Tab is opened on the worktree while the user is asked, saying why", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const tab = await window.openRepo(main);
    onAsk(() => void window.openStandalone(linked, main, { background: true }));
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("cancelled");

    expect(asked).toEqual([
      {
        page: main,
        kind: "choose",
        message: `worktree.remove.confirm|${linked}`,
        detail: "worktree.remove.confirmDetail"
      },
      {
        page: main,
        kind: "showError",
        message: `desktop.worktree.cannotRemove.openedMeanwhile|${linked}`
      }
    ]);
    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: linked, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("removes nothing when a Tab on a nested repository starts waiting for an answer while the user is asked about closing another, opening that one again", async () => {
    const { main, linked, window, remover, pages, shown, leaveAsked, answer, onLeave } = setUp();
    const nested = `${linked}/nested`;
    fs.mkdirSync(nested);
    git(["init", "--template=", "-b", "main"], nested);
    const tab = await window.openRepo(main);
    await window.openStandalone(linked, main);
    pages.at(-1)!.working = true;
    await window.openRepo(nested);
    const nestedPage = pages.at(-1)!;
    window.tabs.focus(tab.id);
    onLeave(() => {
      nestedPage.asking = true;
    });
    answer("worktree.remove.action", "worktree.remove.forceAction");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("cancelled");
    await window.settled();

    expect(leaveAsked).toEqual([{ shows: linked, to: null }]);
    expect(nestedPage.disposed).toBe(false);
    // The standalone Tab closed for it is open again, behind the others.
    expect(shown()).toEqual([
      { shows: main, focused: true, standalone: false },
      { shows: nested, focused: false, standalone: false },
      { shows: linked, focused: false, standalone: true }
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("removes nothing, saying why, when the Tab that asks shows a worktree nested in the one to remove, which stays shown (#778)", async () => {
    const { main, linked, window, remover, asked, shown, watchedWhenGitRan, answer } = setUp();
    const inner = `${linked}/inner`;
    git(["worktree", "add", inner, "-b", "inner"], main);
    const tab = await window.openRepo(inner);
    answer("worktree.remove.action", "worktree.remove.forceAction");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("failed");

    expect(asked).toEqual([
      {
        page: inner,
        kind: "showError",
        message: `worktree.remove.holdsWorktree|${linked}|${inner}`
      }
    ]);
    expect(watchedWhenGitRan).toEqual([]);
    expect(shown()).toEqual([{ shows: inner, focused: true, standalone: false }]);
    expect(fs.existsSync(inner)).toBe(true);
  });

  it("removes nothing, saying why, when a Tab on the worktree was asked to open while the user was asked and opens only after the opens before it", async () => {
    const { main, linked, window, remover, asked, shown, answer, onAsk } = setUp();
    const other = toRepoPath(makeRepo());
    onTestFinished(() => rmrf(other));
    const tab = await window.openRepo(main);
    // Behind an open that waits on git: not open yet when the removal lets go
    // of the worktree, only once the opens asked before it have settled.
    onAsk(() => {
      void window.openRepo(other);
      void window.openStandalone(linked, main, { background: true });
    });
    answer("worktree.remove.action");

    expect(await remover.remove(tab.id, linked, await listing(main), signal())).toBe("cancelled");
    await window.settled();

    expect(asked.map(({ page, kind, message }) => [page, kind, message])).toEqual([
      [main, "choose", `worktree.remove.confirm|${linked}`],
      [main, "showError", `desktop.worktree.cannotRemove.openedMeanwhile|${linked}`]
    ]);
    expect(shown().map(({ shows, standalone }) => [shows, standalone])).toEqual([
      [main, false],
      [other, false],
      [linked, true]
    ]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });
});
