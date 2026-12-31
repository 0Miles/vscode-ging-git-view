import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildGroupedBranchRoots } from "@ging/shared/backend/utils/branchTree";
import { DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY } from "@ging/shared/backend/utils/contextMenuVisibility";
import {
  isSideViewUi,
  isSideViewUiReport,
  type SideViewStateMessage,
  type SideViewStrings,
  type SideViewUi,
  type SideViewWorktree
} from "@ging/webview/desktop/sideViews/protocol";

import { clickElem, createVscodeMock, DEFAULT_REPO, hear, makeViewState, setupHtml } from "./setup";
import { startDesktop } from "./startDesktop";

// A Tab switched to another worktree loads a new page (ADR-0034). The side
// views tell the Tab how the user left them — which are open, what of their
// trees is expanded, how far each is scrolled — and the next page is served
// with it, so the column comes back as it was rather than at its defaults.
// The host's half is played here: the page is served a `sideViewUi`, and what
// it reports is read off the wire.

/** Every string the views draw, as its key in angle brackets. */
const STRINGS = new Proxy({} as SideViewStrings, {
  get: (_, key) => `<${String(key)}>`
});

const BRANCHES = ["main", "feature/login", "topic", "remotes/origin/main"];

/** The main worktree, the Tab's own, and a linked one: a listing that opens
 *  the Worktrees view by default. */
const WORKTREES: SideViewWorktree[] = [DEFAULT_REPO, "/wt/feature"].map((path, i) => ({
  path,
  main: i === 0,
  current: i === 0,
  label: path,
  description: "",
  locked: false,
  lockedLabel: "",
  prunable: false,
  switchable: true,
  elsewhere: false,
  removeRefused: null,
  cleanupCandidate: false,
  tooltip: path
}));

/** A state as the host sends it, every view's listing landed unless `more`
 *  says otherwise. */
function state(more: Partial<SideViewStateMessage> = {}): SideViewStateMessage {
  return {
    command: "sideViewState",
    repo: DEFAULT_REPO,
    filterSeq: Number.MAX_SAFE_INTEGER,
    branches: {
      roots: buildGroupedBranchRoots(BRANCHES, "main"),
      rows: {},
      filter: [],
      toggles: { showRemoteBranches: true, showInactiveBranches: false, showMergedBranches: true }
    },
    remotes: [{ name: "origin", fetchUrl: "u", pushUrl: "u" }],
    stashes: [
      { id: "aaa111", selector: "stash@{0}", message: "newer", tooltip: "" },
      { id: "bbb222", selector: "stash@{1}", message: "older", tooltip: "" }
    ],
    worktrees: WORKTREES,
    worktreesShown: true,
    cmv: DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY,
    strings: STRINGS,
    ...more
  };
}

/** What of the views the Tab's last page left expanded and scrolled: the
 *  Local `feature` folder opened and the Remote group closed, a stash
 *  expanded (and one no longer listed), each tree scrolled. */
const SERVED: SideViewUi = {
  branchesExpanded: [
    ["local:folder:feature", true],
    ["group:remote", false]
  ],
  stashesExpanded: ["bbb222", "gone999"],
  scroll: { branches: 0, remotes: 30, stashes: 40, worktrees: 50 }
};

const section = (id: string) => document.getElementById(id)!;
const isOpen = (id: string) => section(id).classList.contains("open");
const bodyOf = (id: string) => section(id).querySelector<HTMLElement>(".sideViewBody")!;
const titleOf = (id: string) => section(id).querySelector<HTMLElement>(".sideViewTitle")!;
const branchRow = (key: string) =>
  document.querySelector<HTMLElement>(`#branchesView [data-key="${key}"]`);

describe("the side views as the Tab's last page left them", () => {
  let mock: ReturnType<typeof createVscodeMock>;
  /** What the page posted of the given command. */
  const posted = (command: string) =>
    mock.sentMessages
      .map((m) => m as unknown as { command: string })
      .filter((m) => m.command === command);
  /** The last report of how the views are left. */
  const lastUi = () => (posted("sideViewUi").at(-1) as { ui: SideViewUi } | undefined)?.ui;

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(makeViewState());
    document.documentElement.dataset.gingPage = "graph";
    // Which views are open is the app's (desktopSideViewSections.test.ts):
    // Remotes opened, the Worktrees view closed.
    (globalThis as { sideViewSections?: unknown }).sideViewSections = {
      remotes: true,
      worktrees: false
    };
    (globalThis as { sideViewUi?: unknown }).sideViewUi = SERVED;
    await startDesktop();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("served with them", () => {
    beforeEach(() => {
      mock.clearMessages();
    });

    // The first state the page hears: the files are asked as it lands.
    it("expands the stashes left expanded that are listed, asking for their files once", () => {
      hear(state());
      hear(state());
      expect(posted("sideViewStashFiles")).toEqual([
        { command: "sideViewStashFiles", id: "bbb222" }
      ]);
      const rows = document.querySelectorAll<HTMLElement>("#stashView .sideViewRow.stash");
      expect(Array.from(rows).map((r) => r.getAttribute("aria-expanded"))).toEqual([
        "false",
        "true"
      ]);
    });

    it("expands the Branches tree's groups and folders as the user left them", () => {
      hear(state());
      expect(branchRow("local:folder:feature")?.getAttribute("aria-expanded")).toBe("true");
      expect(branchRow("leaf:feature/login")).not.toBeNull();
      expect(branchRow("group:remote")?.getAttribute("aria-expanded")).toBe("false");
      expect(branchRow("remote:folder:origin")).toBeNull();
    });

    it("scrolls each open view back where it was once its listing has landed, and a closed one once it is opened", () => {
      expect(bodyOf("remotesView").scrollTop).toBe(30);
      expect(bodyOf("stashView").scrollTop).toBe(40);
      // Closed: owed its scroll, and the Tab is still told it.
      expect(bodyOf("worktreesView").scrollTop).toBe(0);
      clickElem(branchRow("group:remote")!);
      clickElem(branchRow("group:remote")!);
      expect(lastUi()).toEqual({
        ...SERVED,
        // The stash no longer listed is not kept.
        stashesExpanded: ["bbb222"]
      });

      clickElem(titleOf("worktreesView"));

      expect(isOpen("worktreesView")).toBe(true);
      expect(bodyOf("worktreesView").scrollTop).toBe(50);
    });
  });

  describe("reports how the user leaves them", () => {
    beforeEach(() => {
      hear(state());
      mock.clearMessages();
    });

    it("when a group or folder of the Branches tree is opened or closed", () => {
      clickElem(branchRow("group:remote")!);
      expect(lastUi()?.branchesExpanded).toEqual([
        ["local:folder:feature", true],
        ["group:remote", true]
      ]);
    });

    it("when Collapse All closes the Branches tree's folders, the groups as they were", () => {
      clickElem(
        document.querySelector<HTMLElement>(
          '#branchesView .sideViewActions [data-action="collapseAll"]'
        )!
      );
      expect(lastUi()?.branchesExpanded).toEqual([["group:remote", true]]);
    });

    it("when a stash is expanded or collapsed", () => {
      clickElem(document.querySelector<HTMLElement>('#stashView [data-stash="aaa111"]')!);
      expect(lastUi()?.stashesExpanded).toEqual(["bbb222", "aaa111"]);
    });

    it("when a view's scroll rests, once", () => {
      vi.useFakeTimers();
      const body = bodyOf("stashView");
      for (const top of [10, 20, 25]) {
        body.scrollTop = top;
        body.dispatchEvent(new Event("scroll"));
      }
      expect(posted("sideViewUi")).toHaveLength(0);

      vi.runAllTimers();

      expect(posted("sideViewUi")).toHaveLength(1);
      expect(lastUi()?.scroll.stashes).toBe(25);
    });
  });
});

describe("what a page states as the side views' UI state", () => {
  it("is taken whole", () => {
    expect(isSideViewUi(SERVED)).toBe(true);
    expect(isSideViewUiReport({ command: "sideViewUi", ui: SERVED })).toBe(true);
  });

  it("is refused with any field that is not what the views state", () => {
    const refused: unknown[] = [
      null,
      { ...SERVED, branchesExpanded: "local:folder:feature" },
      { ...SERVED, branchesExpanded: [["local:folder:feature"]] },
      { ...SERVED, branchesExpanded: [[1, true]] },
      { ...SERVED, stashesExpanded: [1] },
      { ...SERVED, scroll: { ...SERVED.scroll, remotes: -1 } },
      { ...SERVED, scroll: { ...SERVED.scroll, stashes: Number.NaN } },
      { ...SERVED, scroll: { branches: 0, remotes: 0, stashes: 0 } }
    ];
    for (const ui of refused) expect(isSideViewUi(ui), JSON.stringify(ui)).toBe(false);
    expect(isSideViewUiReport({ command: "sideViewUi" })).toBe(false);
    expect(isSideViewUiReport({ command: "sideViewState", ui: SERVED })).toBe(false);
  });
});
