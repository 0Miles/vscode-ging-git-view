import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildGroupedBranchRoots } from "@ging/shared/backend/utils/branchTree";
import { DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY } from "@ging/shared/backend/utils/contextMenuVisibility";
import type {
  SideViewStash,
  SideViewStateMessage,
  SideViewStrings,
  SideViewWorktree
} from "@ging/webview/desktop/sideViews/protocol";
import { svgIcons } from "@ging/webview/utils/icons";

import {
  clickElem,
  clickItem,
  contextMenuEntries,
  createVscodeMock,
  DEFAULT_REPO,
  hear,
  hideMenu,
  makeViewState,
  menuItemLabels,
  receive,
  rightClick,
  setupHtml
} from "./setup";
import { startDesktop } from "./startDesktop";

// The desktop host's Branches and Remotes side views (#399), in the Tab's own
// page beside its graph. The host's half is played here by posting its state
// to the page, as the preload does; what the page asks for is read off the
// wire. A branch action must reach the graph directly — the graph's own
// request appears, never a delegated one through the host (ADR-0033).

const viewState = makeViewState();

const STRINGS = Object.fromEntries(
  [
    "branches",
    "remotes",
    "groupRemote",
    "groupLocal",
    "noBranches",
    "noRemotes",
    "more",
    "showAll",
    "refresh",
    "showRemoteBranches",
    "hideRemoteBranches",
    "showInactive",
    "showMerged",
    "collapseAll",
    "cleanup",
    "deleteSelected",
    "pushSelected",
    "fastForwardSelected",
    "copyNameSelected",
    "addRemote",
    "managePullRequestProviders",
    "fetchRemote",
    "editUrl",
    "renameRemote",
    "removeRemote",
    "copyUrl",
    "stashes",
    "noStashes",
    "search",
    "viewReflog",
    "resize",
    "worktrees",
    "revealWorktree",
    "copyWorktreePath",
    "openWorktreeInNewTab",
    "alreadyInThisTab",
    "locked",
    "prunable",
    "removeWorktree",
    "addWorktree",
    "checkoutInNewWorktree",
    "checkoutInNewWorktreeHead",
    "checkoutInNewWorktreeElsewhere",
    "lockWorktree",
    "unlockWorktree",
    "mainWorktreeNotLocked",
    "cleanUpWorktrees",
    "switchToHoldingWorktree"
  ].map((key) => [key, `<${key}>`])
) as SideViewStrings;

/** Two stashes, as the host lists them. */
const STASHES: SideViewStash[] = [
  { id: "aaa111", selector: "stash@{0}", message: "On main: newer", tooltip: "newer" },
  { id: "bbb222", selector: "stash@{1}", message: "On main: older", tooltip: "older" }
];

/** The repository's worktrees, as the host lists them (#506): the main one,
 *  the Tab's own; a linked one, locked; and one git would prune. */
const WORKTREES: SideViewWorktree[] = [
  {
    path: DEFAULT_REPO,
    main: true,
    current: true,
    label: "repo",
    description: "current · main",
    locked: false,
    lockedLabel: "",
    prunable: false,
    switchable: true,
    elsewhere: false,
    removeRefused: "<main refused>",
    cleanupCandidate: false,
    tooltip: "main tooltip"
  },
  {
    path: "/wt/feature",
    main: false,
    current: false,
    label: "feature",
    description: "feature/x",
    locked: true,
    lockedLabel: "Locked: on a disk",
    prunable: false,
    switchable: true,
    elsewhere: false,
    removeRefused: "<locked refused>",
    cleanupCandidate: false,
    tooltip: "feature tooltip"
  },
  {
    path: "/wt/gone",
    main: false,
    current: false,
    label: "gone",
    description: "old",
    locked: false,
    lockedLabel: "",
    prunable: true,
    switchable: false,
    elsewhere: false,
    removeRefused: null,
    cleanupCandidate: true,
    tooltip: "gone tooltip"
  }
];

const BRANCHES = ["main", "feature/login", "topic", "remotes/origin/main"];

/** A state as the host sends it. `filterSeq` defaults to a host that has
 *  taken every ask the page has made. */
function state(
  filter: string[] = [],
  remotes = true,
  filterSeq = Number.MAX_SAFE_INTEGER,
  more: Partial<SideViewStateMessage> = {}
): SideViewStateMessage {
  const roots = buildGroupedBranchRoots(BRANCHES, "main");
  return {
    command: "sideViewState",
    repo: DEFAULT_REPO,
    filterSeq,
    branches: {
      roots,
      rows: Object.fromEntries(
        BRANCHES.map((ref) => [ref, { description: ref === "main" ? "current" : "", tooltip: ref }])
      ),
      filter,
      toggles: { showRemoteBranches: true, showInactiveBranches: false, showMergedBranches: true }
    },
    remotes: remotes
      ? [
          {
            name: "origin",
            fetchUrl: "https://example.com/a.git",
            pushUrl: "https://example.com/a.git"
          }
        ]
      : [],
    stashes: STASHES,
    worktrees: WORKTREES,
    worktreesShown: true,
    cmv: DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY,
    strings: STRINGS,
    ...more
  };
}

/** Open the folder keyed `key`, unless it is open. */
function openFolder(key: string) {
  const folder = document.querySelector<HTMLElement>(`#branchesView [data-key="${key}"]`);
  expect(folder, key).not.toBeNull();
  if (folder!.getAttribute("aria-expanded") === "false") clickElem(folder!);
}

/** The row of `ref`, its folder opened first: a remote branch sits in its
 *  remote's folder, which starts closed. */
const row = (ref: string) => {
  if (ref.startsWith("remotes/origin/")) openFolder("remote:folder:origin");
  const elem = document.querySelector<HTMLElement>(`#branchesView [data-ref="${ref}"]`);
  expect(elem, ref).not.toBeNull();
  return elem!;
};

/** A button on the Branches view's heading. */
const branchesAction = (action: string) =>
  document.querySelector<HTMLElement>(`#branchesView .sideViewActions [data-action="${action}"]`);

/** The actions of the buttons on the heading of the view `view`, in order. */
const headingActions = (view: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(`#${view} .sideViewActions button`)).map(
    (b) => b.dataset.action
  );

/** The first item of the menu up now. */
/** The open context menu's items. */
const menuItems = () => document.querySelectorAll<HTMLElement>("#contextMenu .contextMenuItem");
const openItem = () => menuItems()[0];

/** The open menu's item labelled `label`. */
const menuItem = (label: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("#contextMenu .contextMenuItem")).find(
    (li) => (li.textContent ?? "").trim() === label
  )!;

/** The heading button of the view whose section is `id`. */
const title = (id: string) => document.querySelector<HTMLElement>(`#${id} .sideViewTitle`)!;

/** The Worktrees view's section (#506). */
const worktreesSection = () => document.getElementById("worktreesView")!;

/** `markup` as the page serializes it once drawn. */
const drawnAs = (markup: string) => {
  const holder = document.createElement("div");
  holder.innerHTML = markup;
  return holder.innerHTML;
};

/** The branch menu's Checkout in New Worktree… (#509), on the menu up now. */
const newWorktreeItem = () =>
  Array.from(document.querySelectorAll<HTMLElement>("#contextMenu .contextMenuItem")).find(
    (item) => item.textContent === "<checkoutInNewWorktree>"
  );

/** The error dialog's action button, when it has one. */
const dialogAction = () => document.getElementById("dialogAction");
const dialogShown = () => document.getElementById("dialog")!.classList.contains("active");

/** The column's edge, its handle (#459). */
const resizer = () => document.getElementById("sideViewResizer")!;
const columnWidth = () => document.documentElement.style.getPropertyValue("--ging-side-view-width");

/** How tall the Branches tree shows, as the virtualization tests lay it out,
 *  and a row's height. */
const HEIGHT = 440;
const ROW = 22;
const body = () => document.querySelector<HTMLElement>("#branchesView .sideViewBody")!;
/** The Branches tree's rows in the page. */
const drawn = () =>
  Array.from(document.querySelectorAll<HTMLElement>("#branchesView .sideViewBody .sideViewRow"));
/** Scroll the Branches tree, as the user's wheel would. */
const scrollTo = (top: number) => {
  body().scrollTop = top;
  body().dispatchEvent(new Event("scroll"));
};
/** Press `k` where the keyboard is. */
const pressKey = (k: string, init: KeyboardEventInit = {}) =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: k, bubbles: true, ...init })
  );
const folder = () => document.querySelector<HTMLElement>('#branchesView [data-key="folder:zz"]')!;
/** A remote as the host lists it, fetched and pushed at one URL. */
const remoteAt = (name: string, fetchUrl: string) => ({ name, fetchUrl, pushUrl: fetchUrl });
/** The Remotes tree's row of `name`. */
const remoteRow = (name: string) =>
  document.querySelector<HTMLElement>(`#remotesView [data-remote="${name}"]`)!;
/** Which of origin, upstream and fork holds the Remotes tree's tab stop, as
 *  `tabindex` says (#627). */
const remoteStops = () =>
  ["origin", "upstream", "fork"].map((name) => remoteRow(name).getAttribute("tabindex"));
/** Tab into the Remotes tree: the keyboard lands on its tab stop. */
const tabIntoRemotes = () =>
  document.querySelector<HTMLElement>('#remotesView .sideViewRow[tabindex="0"]')!.focus();
/** The Stash tree's file rows, of the stashes open (#678). */
const stashFiles = () =>
  Array.from(document.querySelectorAll<HTMLElement>("#stashView .sideViewRow.stashFile"));
/** Which of the Stash tree's rows hold its tab stop, as `tabindex` says (#678). */
const stashStops = () =>
  Array.from(document.querySelectorAll<HTMLElement>("#stashView .sideViewRow")).map((r) =>
    r.getAttribute("tabindex")
  );
/** Tab into the Stash tree: the keyboard lands on its tab stop. */
const tabIntoStashes = () =>
  document.querySelector<HTMLElement>('#stashView .sideViewRow[tabindex="0"]')!.focus();
/** Tab into the Worktrees tree: the keyboard lands on its tab stop. */
const tabIntoWorktrees = () =>
  document.querySelector<HTMLElement>('#worktreesView .sideViewRow[tabindex="0"]')!.focus();

describe("the desktop side views", () => {
  let mock: ReturnType<typeof createVscodeMock>;
  let FILTER_WRITE_DELAY_MS: number;
  /** What the page posted at start, before any test cleared the log. */
  let atStart: string[];
  /** What the page posted that is the side views', not the graph's: their
   *  requests, not the report of how the user left them, which the Tab keeps
   *  (desktopSideViewUi.test.ts). */
  const sideViewPosts = () =>
    mock.sentMessages
      .map((m) => m as unknown as { command: string })
      .filter((m) => m.command.startsWith("sideView") && m.command !== "sideViewUi");
  /** The graph's refresh (its loadBranches) went out before the switch to the
   *  worktree holding the branch was asked for, and none after it (#655). */
  const expectRefreshedBeforeSwitch = () => {
    const commands = mock.sentMessages.map((m) => m.command as string);
    const switchAt = commands.indexOf("sideViewSwitchToHoldingWorktree");
    const refreshAt = commands.lastIndexOf("loadBranches");
    expect(switchAt).toBeGreaterThan(-1);
    expect(refreshAt).toBeGreaterThan(-1);
    expect(refreshAt).toBeLessThan(switchAt);
  };

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(viewState);
    document.documentElement.dataset.gingPage = "graph";
    await startDesktop();
    atStart = mock.sentMessages.map((m) => m.command as string);
    receive({
      command: "loadBranches",
      token: 0,
      branches: BRANCHES,
      head: "main",
      hard: true,
      isRepo: true,
      filter: []
    });
    receive({ command: "loadRemotes", remotes: ["origin"], pushDefault: null });
    // Read once the page has an API to post through: the module asks for it
    // at import.
    ({ FILTER_WRITE_DELAY_MS } = await import("@ging/webview/desktop/sideViews/sideViews"));
  });

  beforeEach(() => {
    hideMenu();
    hear(state());
    mock.clearMessages();
  });

  it("tells the host it listens, and takes the left column of the page", () => {
    expect(atStart).toContain("sideViewReady");
    expect(document.getElementById("sideViews")).not.toBeNull();
    expect(document.body.classList.contains("gingSideViews")).toBe(true);
    expect(document.body.firstElementChild?.id).toBe("sideViews");
  });

  it("tells the host each view the user opens or closes, for a Tab opened later", () => {
    clickElem(title("remotesView"));
    clickElem(title("stashView"));
    clickElem(title("stashView"));
    clickElem(title("branchesView"));
    clickElem(title("branchesView"));
    expect(sideViewPosts()).toEqual([
      { command: "sideViewSectionOpen", section: "remotes", open: true },
      { command: "sideViewSectionOpen", section: "stashes", open: false },
      { command: "sideViewSectionOpen", section: "stashes", open: true },
      { command: "sideViewSectionOpen", section: "branches", open: false },
      { command: "sideViewSectionOpen", section: "branches", open: true }
    ]);
    // Left as the other tests find it.
    clickElem(title("remotesView"));
  });

  it("draws the tree as VS Code's does: the groups open, the folders closed", () => {
    const labels = Array.from(document.querySelectorAll("#branchesView .sideViewRow")).map(
      (r) => r.querySelector(".sideViewLabel")?.textContent
    );
    // Remote first, then local; the remote's folder and `feature` closed.
    expect(labels).toEqual(["<groupRemote>", "origin", "<groupLocal>", "main", "topic", "feature"]);
    expect(row("main").querySelector(".sideViewDescription")?.textContent).toBe("current");
  });

  it("opens a folder on a click, without touching the filter", async () => {
    openFolder("local:folder:feature");
    expect(row("feature/login")).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, FILTER_WRITE_DELAY_MS + 50));
    expect(sideViewPosts()).toEqual([]);
  });

  it("filters the graph by the branch clicked, and adds one on Ctrl-click", async () => {
    clickElem(row("topic"));
    row("remotes/origin/main").dispatchEvent(
      new MouseEvent("click", { bubbles: true, ctrlKey: true })
    );
    expect(row("topic").getAttribute("aria-selected")).toBe("true");

    await vi.waitFor(() =>
      expect(sideViewPosts()).toEqual([
        {
          command: "sideViewSetFilter",
          repo: DEFAULT_REPO,
          branches: ["topic", "remotes/origin/main"],
          seq: expect.any(Number)
        }
      ])
    );
  });

  it("keeps a click's highlight against a state read before the host took it", async () => {
    hear(state([]));
    clickElem(row("topic"));
    await vi.waitFor(() => expect(sideViewPosts()).toHaveLength(1));
    const asked = (sideViewPosts()[0] as unknown as { seq: number }).seq;

    // Read before the ask landed: the old, empty filter.
    hear(state([], true, asked - 1));
    expect(row("topic").getAttribute("aria-selected")).toBe("true");

    // Read after it: the host's word again, whatever it says.
    hear(state(["topic"], true, asked));
    expect(row("topic").getAttribute("aria-selected")).toBe("true");
    hear(state([], true, asked));
    expect(row("topic").getAttribute("aria-selected")).toBe("false");
  });

  it("highlights the filter the host says, whoever wrote it", () => {
    hear(state(["topic"]));
    expect(row("topic").classList.contains("selected")).toBe(true);
    expect(row("main").classList.contains("selected")).toBe(false);

    hear(state([]));
    expect(document.querySelectorAll("#branchesView .sideViewRow.selected")).toHaveLength(0);
  });

  it("runs a branch action in the graph itself, not through the host", () => {
    rightClick(row("topic"));
    clickItem(englishCreateArchive());

    expect(mock.sentOf("createArchive")).toEqual([
      { command: "createArchive", repo: DEFAULT_REPO, ref: "topic" }
    ]);
    expect(sideViewPosts()).toEqual([]);
  });

  it("offers the head-guarded actions nowhere on the checked-out branch", () => {
    rightClick(row("main"));
    const labels = menuItemLabels();
    expect(labels.some((label) => label.startsWith("Checkout"))).toBe(false);
    expect(labels.some((label) => label.startsWith("Delete"))).toBe(false);
    expect(labels.some((label) => label.startsWith("Rename"))).toBe(true);
  });

  it("copies the selection's names in the tree's order, from the batch menu", () => {
    hear(state(["topic", "remotes/origin/main"]));
    rightClick(row("topic"));
    expect(menuItemLabels()).toContain("<copyNameSelected>");
    clickItem("<copyNameSelected>");

    expect(mock.sentOf("copyToClipboard")).toEqual([
      { command: "copyToClipboard", type: "Branch Name", data: "origin/main\ntopic" }
    ]);
  });

  it("asks the host to say so when every selected branch is ruled out", () => {
    // Fast-forward never takes the checked-out branch, nor a remote one.
    hear(state(["main", "remotes/origin/main"]));
    rightClick(row("main"));
    clickItem("<fastForwardSelected>");

    expect(sideViewPosts()).toEqual([
      {
        command: "sideViewNoTargets",
        skipped: [
          { ref: "remotes/origin/main", reason: "remote" },
          { ref: "main", reason: "checkedOut" }
        ]
      }
    ]);
  });

  it("asks the host to run a remote's command on the remote right-clicked", () => {
    const remote = document.querySelector<HTMLElement>('#remotesView [data-remote="origin"]')!;
    rightClick(remote);
    clickItem("<editUrl>");

    expect(sideViewPosts()).toEqual([
      { command: "sideViewRemote", action: "editUrl", name: "origin" }
    ]);
  });

  it("clears the filter at once for Show All", () => {
    hear(state(["topic"]));
    clickElem(document.querySelector('#branchesView .sideViewActions [data-action="showAll"]')!);

    expect(sideViewPosts()).toEqual([
      { command: "sideViewSetFilter", repo: DEFAULT_REPO, branches: [], seq: expect.any(Number) }
    ]);
    expect(document.querySelectorAll("#branchesView .sideViewRow.selected")).toHaveLength(0);
  });

  it("keeps the tree's arrow keys from moving the graph's rows", () => {
    const first = row("topic");
    first.focus();
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));

    expect(document.activeElement?.closest("#sideViews")).not.toBeNull();
    expect(document.activeElement).not.toBe(first);
  });

  it("says where each row sits among its siblings, in every tree (#535)", () => {
    const at = (selector: string) => {
      const elem = document.querySelector<HTMLElement>(selector);
      expect(elem, selector).not.toBeNull();
      return [elem!.getAttribute("aria-posinset"), elem!.getAttribute("aria-setsize")];
    };
    // Remote, then Local; Local holds main, topic and the feature folder.
    expect(at('#branchesView [data-key="group:remote"]')).toEqual(["1", "2"]);
    expect(at('#branchesView [data-key="group:local"]')).toEqual(["2", "2"]);
    expect(at('#branchesView [data-key="remote:folder:origin"]')).toEqual(["1", "1"]);
    expect(at('#branchesView [data-ref="main"]')).toEqual(["1", "3"]);
    expect(at('#branchesView [data-ref="topic"]')).toEqual(["2", "3"]);
    expect(at('#branchesView [data-key="local:folder:feature"]')).toEqual(["3", "3"]);
    expect(at('#remotesView [data-remote="origin"]')).toEqual(["1", "1"]);
    expect(at('#stashView [data-stash="aaa111"]:not([data-path])')).toEqual(["1", "2"]);
    expect(at('#stashView [data-stash="bbb222"]:not([data-path])')).toEqual(["2", "2"]);
    const worktreeRows = document.querySelectorAll<HTMLElement>("#worktreesView .sideViewRow");
    expect(worktreeRows).toHaveLength(WORKTREES.length);
    worktreeRows.forEach((r, n) => {
      expect(r.getAttribute("aria-posinset")).toBe(String(n + 1));
      expect(r.getAttribute("aria-setsize")).toBe(String(WORKTREES.length));
    });
  });

  it("brings the keyboard's row back into view from Up on the first remote and Down on the last (#534)", () => {
    hear(
      state([], true, Number.MAX_SAFE_INTEGER, {
        remotes: [
          remoteAt("origin", "https://example.com/a.git"),
          remoteAt("upstream", "https://example.com/b.git")
        ]
      })
    );
    const first = remoteRow("origin");
    const last = remoteRow("upstream");
    const shown = { first: vi.fn(), last: vi.fn() };
    first.scrollIntoView = shown.first;
    last.scrollIntoView = shown.last;

    first.focus();
    pressKey("ArrowUp");
    expect(document.activeElement).toBe(first);
    expect(shown.first).toHaveBeenCalledWith({ block: "nearest" });

    pressKey("ArrowDown");
    expect(document.activeElement).toBe(last);
    shown.last.mockClear();
    pressKey("ArrowDown");
    expect(document.activeElement).toBe(last);
    expect(shown.last).toHaveBeenCalledWith({ block: "nearest" });
    expect(last.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
  });

  describe("a remote clicked or right-clicked takes the Remotes tree's tab stop (#627)", () => {
    beforeEach(() => {
      hear(
        state([], true, Number.MAX_SAFE_INTEGER, {
          remotes: [
            remoteAt("origin", "https://example.com/a.git"),
            remoteAt("upstream", "https://example.com/b.git"),
            remoteAt("fork", "https://example.com/c.git")
          ]
        })
      );
    });
    it("on a click, and the keys go on from there", () => {
      expect(remoteStops()).toEqual(["0", "-1", "-1"]);
      clickElem(remoteRow("upstream"));

      expect(remoteStops()).toEqual(["-1", "0", "-1"]);
      tabIntoRemotes();
      pressKey("ArrowDown");
      expect(document.activeElement).toBe(remoteRow("fork"));
    });

    it("on a right-click, and the keys go on from there", () => {
      rightClick(remoteRow("fork"));
      hideMenu();

      expect(remoteStops()).toEqual(["-1", "-1", "0"]);
      tabIntoRemotes();
      pressKey("ArrowUp");
      expect(document.activeElement).toBe(remoteRow("upstream"));
    });
  });

  // --- The Stash view (#400) ----------------------------------------------

  const stashRow = (id: string) => {
    const elem = document.querySelector<HTMLElement>(
      `#stashView [data-stash="${id}"]:not([data-path])`
    );
    expect(elem, id).not.toBeNull();
    return elem!;
  };
  /** Collapse every stash the last test left open: the page outlives tests. */
  const collapseStashes = () => {
    // One at a time: each click draws the rows anew.
    let open: HTMLElement | null;
    while (
      (open = document.querySelector<HTMLElement>(
        '#stashView .sideViewRow.stash[aria-expanded="true"]'
      )) !== null
    ) {
      clickElem(open);
    }
  };

  it("lists the stashes second of the column's own views, under Changes, newest first, each with its selector", () => {
    collapseStashes();
    const sections = Array.from(document.querySelectorAll("#sideViews > section")).map((s) => s.id);
    // Changes heads the column, as VS Code's heads its Source Control side
    // bar: the working tree panel's to fill (#403). Remotes last until the
    // user drags it elsewhere.
    expect(sections).toEqual([
      "changesView",
      "branchesView",
      "stashView",
      "worktreesView",
      "remotesView"
    ]);
    expect(document.querySelector("#changesView")!.classList.contains("open")).toBe(true);
    expect(document.querySelector("#stashView .sideViewTitleText")?.textContent).toBe("<stashes>");

    const rows = Array.from(document.querySelectorAll<HTMLElement>("#stashView .sideViewRow"));
    expect(
      rows.map((r) => [
        r.querySelector(".sideViewLabel")?.textContent,
        r.querySelector(".sideViewDescription")?.textContent
      ])
    ).toEqual([
      ["On main: newer", "stash@{0}"],
      ["On main: older", "stash@{1}"]
    ]);
    expect(rows[0].title).toBe("newer");
  });

  it("says when the repository has no stashes", () => {
    hear(state([], true, Number.MAX_SAFE_INTEGER, { stashes: [] }));
    expect(document.querySelector("#stashView .sideViewEmpty")?.textContent).toBe("<noStashes>");
  });

  it("offers the catalogue's stash actions, under the graph's names, and asks the host to run one", () => {
    rightClick(stashRow("bbb222"));
    expect(menuItemLabels()).toEqual([
      "Apply Stash…",
      "Pop Stash…",
      "Rename Stash…",
      "Drop Stash…",
      "Copy Stash Name to Clipboard"
    ]);
    clickItem("Pop Stash…");

    // The host runs it (ADR-0029), never the graph: no graph request either.
    expect(mock.sentMessages).toEqual([{ command: "sideViewStash", action: "pop", id: "bbb222" }]);
  });

  it("hides the stash actions the settings hide, but never Rename, which has no setting", () => {
    const cmv = structuredClone(DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY);
    cmv.stash = { apply: false, pop: false, drop: false, copyName: false };
    hear(state([], true, Number.MAX_SAFE_INTEGER, { cmv }));

    rightClick(stashRow("aaa111"));

    expect(menuItemLabels()).toEqual(["Rename Stash…"]);
  });

  it("expands a stash into the files the host read, asking once, and asks for a file's diff", () => {
    collapseStashes();
    clickElem(stashRow("aaa111"));
    expect(sideViewPosts()).toEqual([{ command: "sideViewStashFiles", id: "aaa111" }]);
    expect(stashRow("aaa111").getAttribute("aria-expanded")).toBe("true");

    hear({
      command: "sideViewStashFiles",
      repo: DEFAULT_REPO,
      id: "aaa111",
      files: [
        { path: "src/a.ts", name: "a.ts", dir: "src", badge: "M", tooltip: "src/a.ts" },
        { path: "new.txt", name: "new.txt", dir: "", badge: "U", tooltip: "new.txt" }
      ]
    });
    const files = Array.from(
      document.querySelectorAll<HTMLElement>("#stashView .sideViewRow.stashFile")
    );
    expect(
      files.map((f) => [
        f.querySelector(".sideViewLabel")?.textContent,
        f.querySelector(".sideViewFileBadge")?.textContent
      ])
    ).toEqual([
      ["a.ts", "M"],
      ["new.txt", "U"]
    ]);

    clickElem(files[0]);
    // Collapsed and opened again: the files are the page's to keep.
    clickElem(stashRow("aaa111"));
    clickElem(stashRow("aaa111"));
    expect(sideViewPosts()).toEqual([
      { command: "sideViewStashFiles", id: "aaa111" },
      { command: "sideViewStashDiff", id: "aaa111", path: "src/a.ts" }
    ]);
    // No stash menu on a file.
    rightClick(document.querySelector("#stashView .sideViewRow.stashFile")!);
    expect(menuItemLabels()).toEqual([]);
    collapseStashes();
  });

  describe("a stash's file clicked or right-clicked takes the Stash tree's tab stop (#678)", () => {
    beforeEach(() => {
      collapseStashes();
      // Opened: the tab stop on the stash, its two files after it.
      clickElem(stashRow("aaa111"));
      hear({
        command: "sideViewStashFiles",
        repo: DEFAULT_REPO,
        id: "aaa111",
        files: [
          { path: "src/a.ts", name: "a.ts", dir: "src", badge: "M", tooltip: "src/a.ts" },
          { path: "new.txt", name: "new.txt", dir: "", badge: "U", tooltip: "new.txt" }
        ]
      });
      mock.clearMessages();
    });
    afterEach(() => {
      collapseStashes();
    });

    it("on a click, and the keys go on from there", () => {
      // aaa111, its two files, bbb222.
      expect(stashStops()).toEqual(["0", "-1", "-1", "-1"]);
      clickElem(stashFiles()[1]);

      expect(stashStops()).toEqual(["-1", "-1", "0", "-1"]);
      expect(sideViewPosts()).toEqual([
        { command: "sideViewStashDiff", id: "aaa111", path: "new.txt" }
      ]);
      tabIntoStashes();
      pressKey("ArrowUp");
      expect(document.activeElement).toBe(stashFiles()[0]);
    });

    it("on a right-click, with no menu, and the keys go on from there", () => {
      rightClick(stashFiles()[0]);

      expect(menuItemLabels()).toEqual([]);
      expect(stashStops()).toEqual(["-1", "0", "-1", "-1"]);
      expect(sideViewPosts()).toEqual([]);
      tabIntoStashes();
      pressKey("ArrowDown");
      expect(document.activeElement).toBe(stashFiles()[1]);
    });
  });

  it("asks the host to read the stashes again from its heading", () => {
    clickElem(document.querySelector('#stashView .sideViewActions [data-action="refresh"]')!);
    expect(sideViewPosts()).toEqual([{ command: "sideViewRefresh" }]);
  });

  // --- The Worktrees view (#506) -------------------------------------------

  const worktreeRow = (path: string) => {
    const elem = Array.from(
      document.querySelectorAll<HTMLElement>("#worktreesView .sideViewRow")
    ).find((r) => r.dataset.path === path);
    expect(elem, path).not.toBeUndefined();
    return elem!;
  };

  it("opens while the repository has a linked worktree, closes with the main one alone, until the user says otherwise", () => {
    expect(worktreesSection().classList.contains("open")).toBe(true);
    hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees: WORKTREES.slice(0, 1) }));
    expect(worktreesSection().classList.contains("open")).toBe(false);
    hear(state());
    expect(worktreesSection().classList.contains("open")).toBe(true);

    // Closed by the user: it stays closed on this page, whatever is listed.
    clickElem(worktreesSection().querySelector(".sideViewTitle")!);
    hear(state());
    expect(worktreesSection().classList.contains("open")).toBe(false);
    clickElem(worktreesSection().querySelector(".sideViewTitle")!);
    hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees: WORKTREES.slice(0, 1) }));
    expect(worktreesSection().classList.contains("open")).toBe(true);
  });

  it("lists the worktrees last in the column: the main one with the repo icon, a linked one with the worktree icon, the current one marked", () => {
    expect(document.querySelector("#worktreesView .sideViewTitleText")?.textContent).toBe(
      "<worktrees>"
    );
    const rows = Array.from(document.querySelectorAll<HTMLElement>("#worktreesView .sideViewRow"));
    expect(
      rows.map((r) => [
        r.querySelector(".sideViewLabel")?.textContent,
        r.querySelector(".sideViewDescription")?.textContent,
        Array.from(r.querySelectorAll(".sideViewWorktreeBadge")).map((b) => b.textContent),
        r.title
      ])
    ).toEqual([
      ["repo", "current · main", [], "main tooltip"],
      // Locked, with its reason, as the host words it (#511); each badge its
      // own, after the description (#627).
      ["feature", "feature/x", ["Locked: on a disk"], "feature tooltip"],
      ["gone", "old", ["<prunable>"], "gone tooltip"]
    ]);
    expect(rows.map((r) => r.querySelector(".sideViewIcon")!.innerHTML)).toEqual(
      [svgIcons.repo, svgIcons.worktree, svgIcons.worktree].map(drawnAs)
    );
    expect(rows.map((r) => r.getAttribute("aria-current"))).toEqual(["true", null, null]);
    expect(rows[2].getAttribute("aria-disabled")).toBe("true");
  });

  it("draws a branch another worktree has checked out with the worktree icon, the head with its check (#508)", () => {
    const base = state();
    hear({
      ...base,
      branches: {
        ...base.branches!,
        roots: buildGroupedBranchRoots(BRANCHES, "main", {
          merged: new Set(),
          inactive: new Set(),
          hidable: new Set(),
          dates: {},
          checkedOutElsewhere: { topic: "/wt/topic" }
        }),
        rows: { ...base.branches!.rows, topic: { description: "", tooltip: "topic at /wt/topic" } }
      }
    });
    const icon = (ref: string) => row(ref).querySelector(".sideViewIcon svg path")!;
    // The codicon `worktree` glyph (@vscode/codicons src/icons/worktree.svg).
    expect(icon("topic").getAttribute("d")).toMatch(/^M12\.854 14\.8542L14\.854 12\.8542/);
    expect(row("topic").title).toBe("topic at /wt/topic");
    // The head keeps its check; a branch no worktree holds keeps the branch.
    expect(row("main").querySelector(".sideViewIcon")!.innerHTML).toBe(drawnAs(svgIcons.check));
    expect(row("feature/login").querySelector(".sideViewIcon")!.innerHTML).toBe(
      drawnAs(svgIcons.branch)
    );
  });

  it("asks the host to switch to a row clicked, but not for the current row nor one offered no switch", () => {
    clickElem(worktreeRow(DEFAULT_REPO));
    clickElem(worktreeRow("/wt/gone"));
    clickElem(worktreeRow("/wt/feature"));

    expect(sideViewPosts()).toEqual([
      { command: "sideViewWorktree", action: "switch", path: "/wt/feature" }
    ]);
  });

  describe("a worktree clicked or right-clicked takes the Worktrees tree's tab stop (#678)", () => {
    /** Which of the main, feature and gone rows holds the Worktrees tree's
     *  tab stop, as `tabindex` says. */
    const worktreeStops = () =>
      [DEFAULT_REPO, "/wt/feature", "/wt/gone"].map((path) =>
        worktreeRow(path).getAttribute("tabindex")
      );

    beforeEach(() => {
      // The tab stop on the main row, wherever an earlier test left it.
      clickElem(worktreeRow(DEFAULT_REPO));
      hear(state());
      mock.clearMessages();
    });

    it("on a click, and the keys go on from there", () => {
      expect(worktreeStops()).toEqual(["0", "-1", "-1"]);
      clickElem(worktreeRow("/wt/feature"));

      expect(worktreeStops()).toEqual(["-1", "0", "-1"]);
      expect(sideViewPosts()).toEqual([
        { command: "sideViewWorktree", action: "switch", path: "/wt/feature" }
      ]);
      tabIntoWorktrees();
      pressKey("ArrowDown");
      expect(document.activeElement).toBe(worktreeRow("/wt/gone"));
    });

    it("on a click on a row offered no switch, asking nothing", () => {
      clickElem(worktreeRow("/wt/gone"));

      expect(worktreeStops()).toEqual(["-1", "-1", "0"]);
      expect(sideViewPosts()).toEqual([]);
      tabIntoWorktrees();
      pressKey("ArrowUp");
      expect(document.activeElement).toBe(worktreeRow("/wt/feature"));
    });

    it("on a right-click, and the keys go on from there", () => {
      rightClick(worktreeRow("/wt/gone"));
      expect(menuItemLabels()).not.toEqual([]);
      hideMenu();

      expect(worktreeStops()).toEqual(["-1", "-1", "0"]);
      tabIntoWorktrees();
      pressKey("ArrowUp");
      expect(document.activeElement).toBe(worktreeRow("/wt/feature"));
    });
  });

  it("offers Reveal and Copy Path, Reveal greyed out and doing nothing where the folder is not there", () => {
    rightClick(worktreeRow("/wt/gone"));
    expect(menuItemLabels()).toEqual([
      "<openWorktreeInNewTab>",
      "<revealWorktree>",
      "<copyWorktreePath>",
      "<lockWorktree>",
      "<unlockWorktree>",
      "<removeWorktree>…",
      "<cleanUpWorktrees>"
    ]);
    const reveal = document.querySelectorAll<HTMLElement>("#contextMenu .contextMenuItem")[1];
    expect(reveal.getAttribute("aria-disabled")).toBe("true");
    clickElem(reveal);
    clickItem("<copyWorktreePath>");
    rightClick(worktreeRow("/wt/feature"));
    clickItem("<revealWorktree>");

    expect(sideViewPosts()).toEqual([
      { command: "sideViewWorktree", action: "copyPath", path: "/wt/gone" },
      { command: "sideViewWorktree", action: "reveal", path: "/wt/feature" }
    ]);
  });

  it("offers Open in New Tab, greyed out on the Tab's own row, saying it is in this Tab already (#516)", () => {
    rightClick(worktreeRow(DEFAULT_REPO));
    expect(openItem().textContent).toBe("<openWorktreeInNewTab>");
    expect(openItem().getAttribute("aria-disabled")).toBe("true");
    expect(openItem().title).toBe("<alreadyInThisTab>");
    clickElem(openItem());
    // Nor where there is no working tree to show.
    rightClick(worktreeRow("/wt/gone"));
    expect(openItem().getAttribute("aria-disabled")).toBe("true");
    clickElem(openItem());
    rightClick(worktreeRow("/wt/feature"));
    expect(openItem().getAttribute("aria-disabled")).toBeNull();
    expect(openItem().title).toBe("");
    clickItem("<openWorktreeInNewTab>");

    expect(sideViewPosts()).toEqual([
      { command: "sideViewWorktree", action: "openInNewTab", path: "/wt/feature" }
    ]);
  });

  it("offers Remove…, greyed out saying why where the host refuses it (#510)", () => {
    /** The menu's Remove… item. */
    const removeItem = () => menuItem("<removeWorktree>…");
    rightClick(worktreeRow(DEFAULT_REPO));
    expect(removeItem().textContent).toBe("<removeWorktree>…");
    expect(removeItem().getAttribute("aria-disabled")).toBe("true");
    expect(removeItem().title).toBe("<main refused>");
    clickElem(removeItem());
    rightClick(worktreeRow("/wt/feature"));
    expect(removeItem().getAttribute("aria-disabled")).toBe("true");
    expect(removeItem().title).toBe("<locked refused>");
    clickElem(removeItem());
    rightClick(worktreeRow("/wt/gone"));
    expect(removeItem().getAttribute("aria-disabled")).toBeNull();
    expect(removeItem().title).toBe("");
    clickElem(removeItem());

    expect(sideViewPosts()).toEqual([
      { command: "sideViewWorktree", action: "remove", path: "/wt/gone" }
    ]);
  });

  it("marks a row another Tab shows (#516)", () => {
    const worktrees = structuredClone(WORKTREES);
    worktrees[1].elsewhere = true;
    hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees }));

    expect(worktreeRow("/wt/feature").classList.contains("elsewhere")).toBe(true);
    expect(worktreeRow(DEFAULT_REPO).classList.contains("elsewhere")).toBe(false);
  });

  it("has no Worktrees view in a standalone worktree Tab (#516)", () => {
    expect(worktreesSection().hidden).toBe(false);
    hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees: null, worktreesShown: false }));
    expect(worktreesSection().hidden).toBe(true);
  });

  // --- Lock and Unlock (#511) --------------------------------------------------

  it("greys Lock and Unlock out on the main worktree, saying why, and asks nothing", () => {
    rightClick(worktreeRow(DEFAULT_REPO));
    for (const label of ["<lockWorktree>", "<unlockWorktree>"]) {
      expect(menuItem(label).getAttribute("aria-disabled")).toBe("true");
      expect(menuItem(label).title).toBe("<mainWorktreeNotLocked>");
      clickElem(menuItem(label));
    }

    expect(sideViewPosts()).toEqual([]);
  });

  it("offers Unlock on a locked worktree and Lock on one that is not, the other greyed out", () => {
    rightClick(worktreeRow("/wt/feature"));
    expect(menuItem("<lockWorktree>").getAttribute("aria-disabled")).toBe("true");
    clickElem(menuItem("<lockWorktree>"));
    expect(menuItem("<unlockWorktree>").getAttribute("aria-disabled")).toBeNull();
    clickItem("<unlockWorktree>");
    rightClick(worktreeRow("/wt/gone"));
    expect(menuItem("<unlockWorktree>").getAttribute("aria-disabled")).toBe("true");
    clickElem(menuItem("<unlockWorktree>"));
    expect(menuItem("<lockWorktree>").getAttribute("aria-disabled")).toBeNull();
    clickItem("<lockWorktree>");

    expect(sideViewPosts()).toEqual([
      { command: "sideViewWorktree", action: "unlock", path: "/wt/feature" },
      { command: "sideViewWorktree", action: "lock", path: "/wt/gone" }
    ]);
  });

  /** The Worktrees heading's "…" menu's Clean Up Worktrees…, opened anew. */
  const cleanUpInMenu = () => {
    clickElem(worktreesSection().querySelector('.sideViewActions [data-action="more"]')!);
    return menuItem("<cleanUpWorktrees>");
  };

  it("offers Clean Up Worktrees in the … menu while there is a linked worktree, and asks the host for it (#759)", () => {
    expect(cleanUpInMenu().getAttribute("aria-disabled")).toBeNull();
    clickItem("<cleanUpWorktrees>");
    expect(sideViewPosts()).toEqual([{ command: "sideViewCleanUpWorktrees" }]);

    // The main one alone: greyed out, and asks nothing.
    hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees: WORKTREES.slice(0, 1) }));
    expect(cleanUpInMenu().getAttribute("aria-disabled")).toBe("true");
    clickElem(menuItem("<cleanUpWorktrees>"));
    expect(sideViewPosts()).toHaveLength(1);

    hear(state());
    expect(cleanUpInMenu().getAttribute("aria-disabled")).toBeNull();
  });

  it("dims the worktrees the cleanup would suggest, but for the Tab's own, and offers it on each", () => {
    const worktrees = structuredClone(WORKTREES);
    worktrees[1].cleanupCandidate = true;
    const dimmed = () => worktrees.map((w) => worktreeRow(w.path).classList.contains("dimmed"));
    hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees }));
    expect(dimmed()).toEqual([false, true, true]);
    // Dimmed, it can be switched to all the same.
    expect(worktreeRow("/wt/feature").getAttribute("aria-disabled")).toBeNull();

    rightClick(worktreeRow(DEFAULT_REPO));
    expect(menuItem("<cleanUpWorktrees>")).toBeUndefined();
    rightClick(worktreeRow("/wt/feature"));
    clickItem("<cleanUpWorktrees>");
    expect(sideViewPosts()).toEqual([{ command: "sideViewCleanUpWorktrees" }]);

    worktrees[0].current = false;
    worktrees[1].current = true;
    hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees }));
    expect(dimmed()).toEqual([false, false, true]);
    rightClick(worktreeRow("/wt/feature"));
    expect(menuItem("<cleanUpWorktrees>")).toBeDefined();
  });

  // --- Adding a worktree (#509) --------------------------------------------

  it("offers Add Worktree on the Worktrees heading, before Refresh, and asks the host for it", () => {
    const actions = Array.from(
      worktreesSection().querySelectorAll<HTMLElement>(".sideViewActions button")
    );
    expect(actions.map((b) => b.dataset.action)).toEqual(["addWorktree", "refresh", "more"]);
    expect(actions[0].title).toBe("<addWorktree>");
    expect(actions[0].getAttribute("aria-label")).toBe("<addWorktree>");

    clickElem(actions[0]);

    expect(sideViewPosts()).toEqual([{ command: "sideViewAddWorktree", branch: null }]);
  });

  it.each(["topic", "remotes/origin/main"])(
    "offers Checkout in New Worktree on %s, and asks the host for it by name",
    (ref) => {
      rightClick(row(ref));
      const item = newWorktreeItem();
      expect(item).toBeDefined();
      expect(item!.getAttribute("aria-disabled")).toBeNull();
      clickElem(item!);

      expect(sideViewPosts()).toEqual([{ command: "sideViewAddWorktree", branch: ref }]);
      // To the host, never the graph: the item is the desktop host's own.
      expect(mock.sentMessages.filter((m) => !String(m.command).startsWith("sideView"))).toEqual(
        []
      );
    }
  );

  it("greys Checkout in New Worktree out on HEAD and on a branch another worktree has, saying why", () => {
    const roots = buildGroupedBranchRoots(BRANCHES, "main", {
      merged: new Set(),
      inactive: new Set(),
      hidable: new Set(),
      dates: {},
      checkedOutElsewhere: { topic: "/wt/feature" }
    });
    const held = state();
    hear({ ...held, branches: { ...held.branches!, roots } });

    rightClick(row("main"));
    expect(newWorktreeItem()!.getAttribute("aria-disabled")).toBe("true");
    expect(newWorktreeItem()!.title).toBe("<checkoutInNewWorktreeHead>");
    clickElem(newWorktreeItem()!);
    hideMenu();
    rightClick(row("topic"));
    expect(newWorktreeItem()!.getAttribute("aria-disabled")).toBe("true");
    expect(newWorktreeItem()!.title).toBe("<checkoutInNewWorktreeElsewhere>\n/wt/feature");
    clickElem(newWorktreeItem()!);

    expect(sideViewPosts()).toEqual([]);
  });

  it("shows Checkout in New Worktree whatever the menus' visibility setting hides", () => {
    const cmv = structuredClone(DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY);
    for (const key of Object.keys(cmv.branch)) {
      (cmv.branch as Record<string, boolean>)[key] = false;
    }
    hear(state([], true, Number.MAX_SAFE_INTEGER, { cmv }));
    rightClick(row("topic"));
    expect(newWorktreeItem()).toBeDefined();
  });

  it("offers Checkout in New Worktree in a standalone worktree Tab too, asking the host for it by name (ruling 592-1)", () => {
    hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees: null, worktreesShown: false }));
    rightClick(row("topic"));
    const item = newWorktreeItem();
    expect(item).toBeDefined();
    expect(item!.getAttribute("aria-disabled")).toBeNull();
    clickElem(item!);

    expect(sideViewPosts()).toEqual([{ command: "sideViewAddWorktree", branch: "topic" }]);
  });

  // --- Switching to the worktree that holds a branch (#512) -----------------

  describe("a checkout, move or delete refused while another worktree has the branch", () => {
    const HOLDER = "/wt/feature";
    /** A stand-in for git's line: the offer is judged from the reported
     *  path, never from it. */
    const LINE = "git refused it";

    afterEach(() => {
      document.getElementById("dialogDismiss")?.dispatchEvent(new MouseEvent("click"));
      // The refresh it asked for answered, so the next test's is not held
      // back behind a load still in flight.
      receive({
        command: "loadBranches",
        token: 0,
        branches: BRANCHES,
        head: "main",
        hard: false,
        isRepo: true,
        filter: []
      });
      receive({
        command: "loadCommits",
        token: 0,
        commits: [],
        head: null,
        moreCommitsAvailable: false,
        hard: false
      });
    });

    it.each(["checkoutBranch", "checkoutAndPullBranch", "moveBranch"] as const)(
      "%s offers to switch to that worktree, and asks the host for it by path",
      (command) => {
        receive({ command, status: LINE, checkedOutElsewhere: { worktreePath: HOLDER } });

        expect(dialogShown()).toBe(true);
        expect(dialogAction()?.textContent).toBe("<switchToHoldingWorktree>");
        clickElem(dialogAction()!);

        expect(dialogShown()).toBe(false);
        expect(sideViewPosts()).toEqual([
          { command: "sideViewSwitchToHoldingWorktree", path: HOLDER }
        ]);
        // The graph is refreshed as a dismissal would refresh it: a switch
        // the host refuses, or one that focuses another Tab, leaves this
        // page standing, after an action its watcher was muted for.
        expect(mock.sentOf("loadBranches")).not.toEqual([]);
        expectRefreshedBeforeSwitch();
      }
    );

    it("deleteBranch offers it too, and no force delete", () => {
      receive({
        command: "deleteBranch",
        status: LINE,
        notFullyMerged: false,
        checkedOutElsewhere: { worktreePath: HOLDER }
      });

      expect(dialogAction()?.textContent).toBe("<switchToHoldingWorktree>");
      clickElem(dialogAction()!);
      expect(sideViewPosts()).toEqual([
        { command: "sideViewSwitchToHoldingWorktree", path: HOLDER }
      ]);
      expect(mock.sentOf("loadBranches")).not.toEqual([]);
      expectRefreshedBeforeSwitch();
    });

    // Ruling 598-1 (#628): the switch is the dialog's action, and Enter on a
    // dialog presses its action (ADR-0031's dialog convention), here as on
    // every other dialog of the graph's.
    it("switches on Enter, the dialog's action, as a click on it does (#628)", () => {
      receive({
        command: "checkoutBranch",
        status: LINE,
        checkedOutElsewhere: { worktreePath: HOLDER }
      });

      expect(dialogShown()).toBe(true);
      expect(document.activeElement).toBe(document.getElementById("dialog"));
      pressKey("Enter");

      expect(dialogShown()).toBe(false);
      expect(sideViewPosts()).toEqual([
        { command: "sideViewSwitchToHoldingWorktree", path: HOLDER }
      ]);
      expect(mock.sentOf("loadBranches")).not.toEqual([]);
      expectRefreshedBeforeSwitch();
    });

    it("offers nothing for any other failure, and asks nothing when dismissed", () => {
      receive({ command: "checkoutBranch", status: LINE, checkedOutElsewhere: null });
      expect(dialogShown()).toBe(true);
      expect(dialogAction()).toBeNull();
      document.getElementById("dialogDismiss")!.dispatchEvent(new MouseEvent("click"));

      receive({
        command: "deleteBranch",
        status: LINE,
        notFullyMerged: false,
        checkedOutElsewhere: null
      });
      expect(dialogShown()).toBe(true);
      expect(dialogAction()).toBeNull();
      document.getElementById("dialogDismiss")!.dispatchEvent(new MouseEvent("click"));

      // Nor on a refusal that has one, dismissed rather than taken.
      receive({
        command: "moveBranch",
        status: LINE,
        checkedOutElsewhere: { worktreePath: HOLDER }
      });
      document.getElementById("dialogDismiss")!.dispatchEvent(new MouseEvent("click"));

      expect(sideViewPosts()).toEqual([]);
    });

    it("offers nothing in a standalone worktree Tab, which switches to no other (#516)", () => {
      hear(state([], true, Number.MAX_SAFE_INTEGER, { worktrees: null, worktreesShown: false }));

      receive({
        command: "checkoutBranch",
        status: LINE,
        checkedOutElsewhere: { worktreePath: HOLDER }
      });

      expect(dialogShown()).toBe(true);
      expect(dialogAction()).toBeNull();
    });
  });

  // --- Search Branch and View Reflog (#459) ---------------------------------

  it("offers Search Branch on the Branches heading, named, and asks the host for it", () => {
    const search = branchesAction("search")!;
    expect(search.title).toBe("<search>");
    expect(search.getAttribute("aria-label")).toBe("<search>");
    // The Remotes view has none.
    expect(document.querySelector('#remotesView [data-action="search"]')).toBeNull();

    clickElem(search);

    expect(sideViewPosts()).toEqual([{ command: "sideViewSearch" }]);
  });

  it("writes a click's filter still waiting before it asks for Search Branch", () => {
    clickElem(row("topic"));
    clickElem(branchesAction("search")!);

    expect(sideViewPosts()).toEqual([
      {
        command: "sideViewSetFilter",
        repo: DEFAULT_REPO,
        branches: ["topic"],
        seq: expect.any(Number)
      },
      { command: "sideViewSearch" }
    ]);
  });

  it("offers View Reflog in the Branches view's More Actions, after Clean Up as VS Code does, and asks the host to run it", () => {
    clickElem(branchesAction("more")!);
    expect(contextMenuEntries()).toEqual([
      "<showInactive>",
      "<showMerged>",
      "",
      "<cleanup>",
      "<viewReflog>"
    ]);
    clickItem("<viewReflog>");
    expect(sideViewPosts()).toEqual([{ command: "sideViewViewReflog" }]);

    // The Remotes view's holds what VS Code's title has no button for.
    hideMenu();
    clickElem(document.querySelector('#remotesView .sideViewActions [data-action="more"]')!);
    expect(contextMenuEntries()).toEqual(["<managePullRequestProviders>"]);
  });

  // --- The headings' actions, as VS Code's view titles have them -------------

  it("lays out the Branches and Remotes headings' buttons in VS Code's order", () => {
    expect(headingActions("branchesView")).toEqual([
      "showAll",
      "refresh",
      "toggleRemoteBranches",
      "collapseAll",
      "search",
      "more"
    ]);
    expect(headingActions("remotesView")).toEqual(["addRemote", "refresh", "more"]);
    // More Actions is the ellipsis, not a chevron.
    expect(branchesAction("more")!.innerHTML).toBe(drawnAs(svgIcons.ellipsis));
  });

  it("draws the remote-branches toggle as its state is, named for what a click does, and asks the host to flip it", () => {
    // The state shows remote branches: the cloud, and Hide.
    const shown = branchesAction("toggleRemoteBranches")!;
    expect(shown.innerHTML).toBe(drawnAs(svgIcons.cloud));
    expect(shown.title).toBe("<hideRemoteBranches>");
    expect(shown.getAttribute("aria-label")).toBe("<hideRemoteBranches>");

    clickElem(shown);
    expect(sideViewPosts()).toEqual([{ command: "sideViewToggle", field: "showRemoteBranches" }]);

    // The host's answer: hidden — the slashed cloud, and Show.
    const base = state();
    hear({
      ...base,
      branches: {
        ...base.branches!,
        toggles: { ...base.branches!.toggles, showRemoteBranches: false }
      }
    });
    const hidden = branchesAction("toggleRemoteBranches")!;
    expect(hidden.innerHTML).toBe(drawnAs(svgIcons.cloudSlash));
    expect(hidden.title).toBe("<showRemoteBranches>");
  });

  it("keeps the keyboard on the remote-branches toggle when it is redrawn", () => {
    branchesAction("toggleRemoteBranches")!.focus();
    const base = state();
    hear({
      ...base,
      branches: {
        ...base.branches!,
        toggles: { ...base.branches!.toggles, showRemoteBranches: false }
      }
    });
    expect(document.activeElement).toBe(branchesAction("toggleRemoteBranches"));
  });

  it("asks the host to add a remote from the Remotes heading's button", () => {
    clickElem(document.querySelector('#remotesView .sideViewActions [data-action="addRemote"]')!);
    expect(sideViewPosts()).toEqual([{ command: "sideViewAddRemote" }]);
  });

  // --- The column's layout (#459) ------------------------------------------

  /** A host that has heard every resize the page sent. */
  const HEARD_ALL = Number.MAX_SAFE_INTEGER;
  const layoutIs = (width: number, shown: boolean, resizeSeq = HEARD_ALL) =>
    hear({ command: "sideViewLayout", layout: { width, shown }, resizeSeq });
  const press = (key: string) =>
    resizer().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  /** The page's `sideViewResize` posts since the log was cleared. */
  const resizes = () =>
    sideViewPosts().filter((m) => m.command === "sideViewResize") as unknown as {
      width: number;
      seq: number;
    }[];
  /** A pointer event of `type` on the handle, as the user's mouse makes one. */
  const pointer = (type: string, clientX: number, buttons = 0) => {
    const Event = globalThis.PointerEvent ?? MouseEvent;
    resizer().dispatchEvent(
      new Event(type, { button: 0, buttons, clientX, bubbles: true, cancelable: true })
    );
  };
  /** The left button held. */
  const HELD = 1;

  it("puts a handle on the column's edge that the keyboard moves 10 pixels a step, within bounds", () => {
    layoutIs(260, true);
    const handle = resizer();
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.tabIndex).toBe(0);
    expect(handle.getAttribute("aria-label")).toBe("<resize>");
    expect(columnWidth()).toBe("260px");

    press("ArrowRight");
    press("ArrowRight");
    press("ArrowLeft");
    expect(columnWidth()).toBe("270px");
    expect(handle.getAttribute("aria-valuenow")).toBe("270");
    // Each step left where it is, for the host to keep, counted.
    expect(sideViewPosts().map(({ command }) => command)).toEqual([
      "sideViewResize",
      "sideViewResize",
      "sideViewResize"
    ]);
    const posts = resizes();
    expect(posts.map(({ width }) => width)).toEqual([270, 280, 270]);
    expect(posts.map(({ seq }) => seq - posts[0].seq)).toEqual([0, 1, 2]);

    layoutIs(165, true);
    press("ArrowLeft");
    press("ArrowLeft");
    expect(columnWidth()).toBe("160px");
    layoutIs(595, true);
    press("ArrowRight");
    expect(columnWidth()).toBe("600px");
    layoutIs(260, true);
  });

  it("keeps its own width over a layout the host sent before it heard the page's latest step", () => {
    layoutIs(260, true);
    press("ArrowRight");
    press("ArrowRight");
    expect(columnWidth()).toBe("280px");
    const [first, second] = resizes();

    // The echo of the first step, arriving after the second was taken.
    layoutIs(270, true, first.seq);
    expect(columnWidth()).toBe("280px");
    // One that names none of the page's steps is as old.
    hear({ command: "sideViewLayout", layout: { width: 270, shown: true } });
    expect(columnWidth()).toBe("280px");
    // Its Side Views is still the app's, whatever the width.
    layoutIs(270, false, first.seq);
    expect(document.getElementById("sideViews")!.hidden).toBe(true);
    layoutIs(270, true, first.seq);
    expect(columnWidth()).toBe("280px");

    // Once the host has heard the latest, another Tab's width is this one's.
    layoutIs(280, true, second.seq);
    layoutIs(350, true, second.seq);
    expect(columnWidth()).toBe("350px");
    layoutIs(260, true);
  });

  it("ends a drag the system cancels where it got to, and follows the pointer no further", () => {
    layoutIs(260, true);
    const handle = resizer();
    // jsdom captures no pointer.
    handle.setPointerCapture ??= () => {};
    pointer("pointerdown", 100, HELD);
    expect(document.body.classList.contains("sideViewResizing")).toBe(true);
    pointer("pointermove", 150, HELD);
    pointer("pointercancel", 150);

    expect(document.body.classList.contains("sideViewResizing")).toBe(false);
    expect(resizes().map(({ width }) => width)).toEqual([310]);
    pointer("pointermove", 200, HELD);
    expect(columnWidth()).toBe("310px");
    expect(resizes()).toHaveLength(1);
    layoutIs(260, true);
  });

  it("ends a drag whose pointer capture is taken away with no pointerup (#534)", () => {
    layoutIs(260, true);
    resizer().setPointerCapture ??= () => {};
    pointer("pointerdown", 100, HELD);
    pointer("pointermove", 130, HELD);
    pointer("lostpointercapture", 130);

    expect(document.body.classList.contains("sideViewResizing")).toBe(false);
    expect(resizes().map(({ width }) => width)).toEqual([290]);
    // Moved with no button held, and with one: the column stays.
    pointer("pointermove", 220);
    pointer("pointermove", 240, HELD);
    expect(columnWidth()).toBe("290px");
    expect(resizes()).toHaveLength(1);
    layoutIs(260, true);
  });

  it("ends a drag at a move with no button held, a release the page never heard (#534)", () => {
    layoutIs(260, true);
    resizer().setPointerCapture ??= () => {};
    pointer("pointerdown", 100, HELD);
    pointer("pointermove", 140, HELD);
    expect(columnWidth()).toBe("300px");
    pointer("pointermove", 180);

    expect(document.body.classList.contains("sideViewResizing")).toBe(false);
    expect(columnWidth()).toBe("300px");
    expect(resizes().map(({ width }) => width)).toEqual([300]);
    pointer("pointermove", 220, HELD);
    expect(columnWidth()).toBe("300px");
    expect(resizes()).toHaveLength(1);
    layoutIs(260, true);
  });

  it("gives up the whole column when the host hides it, and comes back as wide as it was, the filter highlighted", () => {
    layoutIs(300, true);
    layoutIs(300, false);
    const column = document.getElementById("sideViews")!;
    expect(column.hidden).toBe(true);
    expect(resizer().hidden).toBe(true);
    expect(document.body.classList.contains("gingSideViews")).toBe(false);
    expect(columnWidth()).toBe("0px");

    // The filter moves while it is hidden.
    hear(state(["topic"]));
    layoutIs(300, true);
    expect(column.hidden).toBe(false);
    expect(resizer().hidden).toBe(false);
    expect(document.body.classList.contains("gingSideViews")).toBe(true);
    expect(columnWidth()).toBe("300px");
    expect(row("topic").getAttribute("aria-selected")).toBe("true");
    layoutIs(260, true);
  });

  // --- The Branches tree, drawn a window at a time (#459) -------------------

  describe("with thousands of branches", () => {
    /** 2000 local branches: 1998 at the top, and two in a folder last. */
    const MANY = [
      ...Array.from({ length: 1998 }, (_, n) => `b${String(n).padStart(4, "0")}`),
      "zz/one",
      "zz/two"
    ];
    const many = (filter: string[] = []): SideViewStateMessage => ({
      ...state(filter, false),
      branches: {
        roots: buildGroupedBranchRoots(MANY, "b0000"),
        rows: {},
        filter,
        toggles: {
          showRemoteBranches: true,
          showInactiveBranches: true,
          showMergedBranches: true
        }
      }
    });
    beforeEach(() => {
      // jsdom lays nothing out: the tree shows 20 rows.
      Object.defineProperty(body(), "clientHeight", { configurable: true, get: () => HEIGHT });
      body().scrollTop = 0;
      hear(many());
      // Every row shown: the folder, last, opened where it is drawn.
      scrollTo(MANY.length * ROW);
      openFolder("folder:zz");
      scrollTo(0);
      mock.clearMessages();
    });

    it("puts only the rows in view, and 20 at most past each edge, in the page", () => {
      const rows = MANY.length + 1;
      expect(drawn().length).toBeGreaterThan(0);
      expect(drawn().length).toBeLessThanOrEqual(HEIGHT / ROW + 40);
      expect(drawn()[0].dataset.ref).toBe("b0000");
      // As tall as every row would be.
      expect(body().querySelector<HTMLElement>(".sideViewRows")!.style.height).toBe(
        `${rows * ROW}px`
      );

      scrollTo(1000 * ROW + 7);
      expect(drawn().length).toBeLessThanOrEqual(HEIGHT / ROW + 40);
      expect(drawn().map((r) => r.dataset.ref)).toContain("b1000");
      expect(drawn().map((r) => r.dataset.ref)).not.toContain("b0000");

      // Scrolled to the bottom: the last branch is there.
      scrollTo(rows * ROW - HEIGHT);
      expect(drawn().at(-1)!.dataset.ref).toBe("zz/two");
      expect(drawn().length).toBeLessThanOrEqual(HEIGHT / ROW + 40);
    });

    it("moves the keyboard to rows that were not in the page, scrolling them into view", () => {
      clickElem(drawn()[0]);
      drawn()[0].focus();
      expect(document.activeElement).toBe(row("b0000"));

      pressKey("End");
      expect(document.activeElement).toBe(row("zz/two"));
      expect(body().scrollTop).toBe((MANY.length + 1) * ROW - HEIGHT);

      pressKey("ArrowUp");
      expect(document.activeElement).toBe(row("zz/one"));

      pressKey("Home");
      expect(document.activeElement).toBe(row("b0000"));
      expect(body().scrollTop).toBe(0);

      // Down past the bottom of what shows.
      for (let n = 0; n < 25; n++) pressKey("ArrowDown");
      expect(document.activeElement).toBe(row("b0025"));
      expect(body().scrollTop).toBe(26 * ROW - HEIGHT);
      // The keys stay the tree's, not the graph's.
      expect(document.activeElement?.closest("#sideViews")).not.toBeNull();
    });

    it("keeps the keyboard's row when it scrolls out of the page, and moves on from it", () => {
      row("b0003").focus();
      clickElem(row("b0003"));
      mock.clearMessages();

      scrollTo(1500 * ROW);
      expect(drawn().map((r) => r.dataset.ref)).not.toContain("b0003");
      // The tree holds the keyboard, and the tab stop, for the row.
      expect(document.activeElement).toBe(body());
      expect(body().tabIndex).toBe(0);

      pressKey("ArrowDown");
      expect(document.activeElement).toBe(row("b0004"));
      expect(body().scrollTop).toBe(4 * ROW);
    });

    it("multi-selects, expands, collapses and opens a menu on rows scrolled to", async () => {
      scrollTo(1990 * ROW);
      clickElem(row("b1990"));
      row("b1995").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
      await vi.waitFor(() =>
        expect(sideViewPosts()).toEqual([
          {
            command: "sideViewSetFilter",
            repo: DEFAULT_REPO,
            branches: ["b1990", "b1995"],
            seq: expect.any(Number)
          }
        ])
      );
      expect(row("b1990").getAttribute("aria-selected")).toBe("true");
      expect(row("b1995").getAttribute("aria-selected")).toBe("true");

      clickElem(folder());
      expect(folder().getAttribute("aria-expanded")).toBe("false");
      expect(document.querySelector('#branchesView [data-ref="zz/one"]')).toBeNull();
      clickElem(folder());
      expect(folder().getAttribute("aria-expanded")).toBe("true");
      expect(row("zz/one")).toBeDefined();

      hear(many(["b1990", "b1995"]));
      rightClick(row("b1995"));
      expect(menuItemLabels()).toContain("<copyNameSelected>");
      clickItem("<copyNameSelected>");
      expect(mock.sentOf("copyToClipboard")).toEqual([
        { command: "copyToClipboard", type: "Branch Name", data: "b1990\nb1995" }
      ]);
    });

    it("keeps the scroll and the keyboard's row when a new state comes in", () => {
      scrollTo(700 * ROW);
      row("b0705").focus();
      clickElem(row("b0705"));

      hear(many(["b0705"]));

      expect(body().scrollTop).toBe(700 * ROW);
      expect(document.activeElement).toBe(row("b0705"));
      expect(drawn().map((r) => r.dataset.ref)).toContain("b0710");
    });

    it("moves the keyboard between rows in the page without drawing them anew (#534)", () => {
      clickElem(row("b0003"));
      row("b0003").focus();
      const before = drawn();

      pressKey("ArrowDown");
      pressKey("ArrowDown");
      pressKey("ArrowUp");

      expect(document.activeElement).toBe(row("b0004"));
      // Every row is the element it was: none drawn anew.
      const after = drawn();
      expect(after).toHaveLength(before.length);
      after.forEach((elem, n) => expect(elem).toBe(before[n]));
      expect(row("b0004").tabIndex).toBe(0);
      expect(row("b0003").tabIndex).toBe(-1);
      expect(row("b0005").tabIndex).toBe(-1);
      expect(drawn().filter((r) => r.tabIndex === 0)).toHaveLength(1);
      expect(body().tabIndex).toBe(-1);
    });

    it("brings the keyboard's row back into view from Up on the first row and Down on the last (#534)", () => {
      const firstKey = drawn()[0].dataset.key;
      drawn()[0].focus();
      pressKey("Home");
      scrollTo(1500 * ROW);
      expect(document.activeElement).toBe(body());

      pressKey("ArrowUp");
      expect(body().scrollTop).toBe(0);
      expect((document.activeElement as HTMLElement).dataset.key).toBe(firstKey);

      pressKey("End");
      scrollTo(0);
      expect(document.activeElement).toBe(body());

      pressKey("ArrowDown");
      expect(body().scrollTop).toBe((MANY.length + 1) * ROW - HEIGHT);
      expect(document.activeElement).toBe(row("zz/two"));
    });

    it("says each row's place among all its siblings, not among the rows in the page (#535)", () => {
      scrollTo(1000 * ROW + 7);
      const rows = drawn();
      expect(rows[0].dataset.ref).not.toBe("b0000");
      for (const r of rows) {
        // b0000 to b1997, then the folder zz: 1999 at the top.
        const n = Number(r.dataset.ref!.slice(1));
        expect(r.getAttribute("aria-posinset"), r.dataset.ref).toBe(String(n + 1));
        expect(r.getAttribute("aria-setsize"), r.dataset.ref).toBe("1999");
      }

      scrollTo((MANY.length + 1) * ROW - HEIGHT);
      expect(folder().getAttribute("aria-posinset")).toBe("1999");
      expect(folder().getAttribute("aria-setsize")).toBe("1999");
      expect(row("zz/one").getAttribute("aria-posinset")).toBe("1");
      expect(row("zz/two").getAttribute("aria-posinset")).toBe("2");
      expect(row("zz/two").getAttribute("aria-setsize")).toBe("2");
    });

    it("names the keyboard's row to assistive technology while it is drawn, and no row once it is not (#535)", () => {
      clickElem(row("b0003"));
      row("b0003").focus();
      const named = () => body().getAttribute("aria-activedescendant");
      expect(named()).not.toBeNull();
      expect(document.getElementById(named()!)).toBe(row("b0003"));

      // Scrolled away: the tree has the keyboard, and names nothing.
      scrollTo(1500 * ROW);
      expect(document.activeElement).toBe(body());
      expect(body().hasAttribute("aria-activedescendant")).toBe(false);

      pressKey("ArrowDown");
      expect(document.getElementById(named()!)).toBe(row("b0004"));

      // A click between rows gives the tree the keyboard: it names the row.
      body().focus();
      expect(document.activeElement).toBe(body());
      expect(document.getElementById(named()!)).toBe(row("b0004"));
      pressKey("ArrowDown");
      expect(document.activeElement).toBe(row("b0005"));
      expect(document.getElementById(named()!)).toBe(row("b0005"));
    });

    it("moves the tab stop and the row it names to a row right-clicked (#535)", () => {
      clickElem(row("b0003"));
      row("b0003").focus();

      rightClick(row("b0007"));
      hideMenu();
      body().focus();

      const named = body().getAttribute("aria-activedescendant");
      expect(named).not.toBeNull();
      expect(document.getElementById(named!)).toBe(row("b0007"));
      expect(row("b0007").tabIndex).toBe(0);
      expect(row("b0003").tabIndex).toBe(-1);
      expect(drawn().filter((r) => r.tabIndex === 0)).toHaveLength(1);
    });

    it("outlines the tree when the keyboard brought it there itself (#535, #627)", () => {
      const css = Array.from(document.querySelectorAll("style"))
        .map((style) => style.textContent ?? "")
        .join("\n");
      const rule = (selector: string) =>
        new RegExp(`(^|\\n)${selector.replace(/[.:]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[2];
      // Not for a click between rows: e2e/webview/sideViews.spec.ts.
      expect(rule(".sideViewBody:focus")).toBeUndefined();
      expect(rule(".sideViewBody:focus-visible")).toMatch(
        /outline: 1px solid var\(--vscode-list-focusOutline\)/
      );
      expect(rule(".sideViewBody")).toBeDefined();
      expect(rule(".sideViewBody")).not.toMatch(/outline: none/);
    });
  });
});

/** The graph's own label for Create Archive, as its menu spells it. */
function englishCreateArchive(): string {
  return (globalThis as unknown as { l10n: { createArchive: string } }).l10n.createArchive + "…";
}
