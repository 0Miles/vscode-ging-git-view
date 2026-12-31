import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY } from "@ging/shared/backend/utils/contextMenuVisibility";
import type {
  SideViewStateMessage,
  SideViewStrings,
  SideViewWorktree
} from "@ging/webview/desktop/sideViews/protocol";

import { createVscodeMock, DEFAULT_REPO, hear, makeViewState, setupHtml } from "./setup";
import { startDesktop } from "./startDesktop";

// The side views open as the user last left them: the host serves the page the
// app's word on each view as the `sideViewSections` global. Apart from
// desktopSideViews.test.ts, which boots one page with the defaults for its
// whole file.

const isOpen = (id: string) => document.getElementById(id)!.classList.contains("open");
const expanded = (id: string) =>
  document.querySelector(`#${id} .sideViewTitle`)!.getAttribute("aria-expanded");

/** Every word as its key in angle brackets. */
const STRINGS = new Proxy({} as SideViewStrings, {
  get: (_, key) => `<${String(key)}>`
});

const worktree = (path: string, main: boolean): SideViewWorktree => ({
  path,
  main,
  current: main,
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
});

/** The host's state, listing `worktrees`: a linked one beside the main one
 *  opens the Worktrees view by default. */
const listing = (
  worktrees = [worktree("/repo", true), worktree("/wt/feature", false)]
): SideViewStateMessage => ({
  command: "sideViewState",
  repo: DEFAULT_REPO,
  filterSeq: Number.MAX_SAFE_INTEGER,
  branches: null,
  remotes: [],
  stashes: [],
  worktrees,
  worktreesShown: true,
  cmv: DEFAULT_CONTEXT_MENU_ACTIONS_VISIBILITY,
  strings: STRINGS
});

/** Load the desktop entry afresh on a graph page served `sections`. */
async function load(sections: unknown) {
  vi.resetModules();
  createVscodeMock();
  setupHtml(makeViewState());
  document.documentElement.dataset.gingPage = "graph";
  (globalThis as { sideViewSections?: unknown }).sideViewSections = sections;
  await startDesktop();
}

describe("the side views served the user's last word on each view", () => {
  beforeEach(() => {
    document.getElementById("sideViews")?.remove();
    document.getElementById("sideViewResizer")?.remove();
  });
  afterEach(() => {
    delete (globalThis as { sideViewSections?: unknown }).sideViewSections;
  });

  it("opens each view as the defaults say without one", async () => {
    await load(undefined);
    expect(
      ["changesView", "branchesView", "remotesView", "stashView", "worktreesView"].map(isOpen)
    ).toEqual([true, true, false, true, false]);
  });

  it("opens or closes each view as it was left, its heading saying so", async () => {
    await load({ branches: false, remotes: true, stashes: false });
    expect(isOpen("branchesView")).toBe(false);
    expect(expanded("branchesView")).toBe("false");
    expect(isOpen("remotesView")).toBe(true);
    expect(expanded("remotesView")).toBe("true");
    expect(isOpen("stashView")).toBe(false);
  });

  it("keeps the Changes view closed as it was left", async () => {
    await load({ changes: false });
    expect(isOpen("changesView")).toBe(false);
    expect(expanded("changesView")).toBe("false");
  });

  it("titles the Changes view closed from the start, which has read nothing yet", async () => {
    await load({ changes: false });
    hear(listing());
    expect(document.querySelector("#changesView .sideViewTitleText")!.textContent).toBe(
      "<changes>"
    );
  });

  it("keeps the Worktrees view as it was left, whatever the listing", async () => {
    await load({ worktrees: false });
    hear(listing());
    expect(isOpen("worktreesView")).toBe(false);

    await load({ worktrees: true });
    hear(listing([worktree("/repo", true)]));
    expect(isOpen("worktreesView")).toBe(true);
  });

  it("opens the Worktrees view as its listing says when nothing was left for it", async () => {
    await load({ remotes: true });
    hear(listing());
    expect(isOpen("worktreesView")).toBe(true);
  });

  it("takes of what it was served only what names a view and says open or closed", async () => {
    await load({ branches: "no", remotes: 1, stashes: false, tags: true });
    expect(isOpen("branchesView")).toBe(true);
    expect(isOpen("remotesView")).toBe(false);
    expect(isOpen("stashView")).toBe(false);
  });
});
