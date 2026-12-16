import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clickElem,
  contextMenuEntries,
  createVscodeMock,
  DEFAULT_REPO,
  hear,
  hideMenu,
  makeViewState,
  receive,
  rightClick,
  setupHtml
} from "./setup";
import { startDesktop } from "./startDesktop";

// The graph's conflict banner in the desktop entry (#411): a file's name opens
// it the host's default way, as in VS Code (`openMergeEditor`), and its menu —
// the desktop entry's, added as it starts the graph (`GraphMenuContributions`,
// ADR-0035) — names both ways, the merge editor and the merge tool. The words
// come with the side views' state. The VS Code entry's banner has no menu:
// graphMenusVscode.test.ts.

const WORDS = { openInMergeEditor: "Open in Merge Editor", openInMergeTool: "Open in Merge Tool" };

/** The side views' state as the host sends it: its other words as stand-ins. */
function sideViewState() {
  return {
    command: "sideViewState",
    repo: DEFAULT_REPO,
    filterSeq: 0,
    branches: null,
    remotes: null,
    stashes: null,
    worktrees: null,
    worktreesShown: true,
    cmv: {},
    strings: new Proxy(WORDS, {
      get: (words, key: string) => (key in words ? words[key as keyof typeof words] : `<${key}>`)
    })
  };
}

const conflictFile = (name: string) => {
  const elem = Array.from(
    document.querySelectorAll<HTMLElement>("#conflictBanner .conflictFile")
  ).find((file) => file.textContent === name);
  expect(elem, name).toBeDefined();
  return elem!;
};

/** The open menu's item labelled `label`. */
const item = (label: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("#contextMenu .contextMenuItem")).find(
    (li) => (li.textContent ?? "").trim() === label
  );

const menuOpen = () => document.querySelector("#contextMenu.active") !== null;

describe("the conflict banner's files in the desktop entry", () => {
  let mock: ReturnType<typeof createVscodeMock>;
  const posted = () => mock.sentMessages.map((m) => m as unknown as Record<string, unknown>);

  beforeAll(async () => {
    vi.resetModules();
    mock = createVscodeMock();
    setupHtml(makeViewState());
    document.documentElement.dataset.gingPage = "graph";
    await startDesktop();
  });

  beforeEach(() => {
    hideMenu();
    receive({
      command: "operationState",
      operation: "merge",
      conflictedFiles: ["src/a.txt", "b <c>.txt"]
    });
    mock.clearMessages();
  });

  it("have no menu before the side views' state brings its words", () => {
    rightClick(conflictFile("src/a.txt"));

    expect(menuOpen()).toBe(false);
    expect(posted()).toEqual([]);
  });

  it("open by the host's default way when clicked, as in VS Code", () => {
    hear(sideViewState());

    clickElem(conflictFile("src/a.txt"));

    expect(posted()).toEqual([
      { command: "openMergeEditor", repo: DEFAULT_REPO, filePath: "src/a.txt" }
    ]);
  });

  it("offer the merge editor and the merge tool by name, asking the host for the one chosen", () => {
    hear(sideViewState());

    rightClick(conflictFile("b <c>.txt"));
    expect(contextMenuEntries()).toEqual([WORDS.openInMergeEditor, WORDS.openInMergeTool]);
    clickElem(item(WORDS.openInMergeEditor)!);
    rightClick(conflictFile("src/a.txt"));
    clickElem(item(WORDS.openInMergeTool)!);

    // The desktop host's own request, never the graph's.
    expect(posted()).toEqual([
      { command: "graphOpenConflict", filePath: "b <c>.txt", using: "mergeEditor" },
      { command: "graphOpenConflict", filePath: "src/a.txt", using: "mergeTool" }
    ]);
    expect(menuOpen()).toBe(false);
  });
});
