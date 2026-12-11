import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createTabsShowing } from "@ging/desktop/tabsShowing";
import type { TabWindow } from "@ging/desktop/tabWindow";

import { makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// Which Tab shows a worktree, as the Worktrees views mark it on every send
// (#516, #613): by real paths learned off the main process's thread, with the
// disk's answers real — folders and links made for each test.

type FakeTab = {
  id: number;
  repo: string;
  content: { worktree: string; page: { asking: boolean } };
};

const tab = (id: number, worktree: string, asking = false): FakeTab => ({
  id,
  repo: `repo ${id}`,
  content: { worktree, page: { asking } }
});

/** A folder, and a link to it in another folder: two spellings of one. */
function linkedFolder() {
  const real = toRepoPath(makeTempDir("ging-tabs-showing-real-"));
  const parent = makeTempDir("ging-tabs-showing-link-");
  onTestFinished(() => [real, parent].forEach(rmrf));
  const link = toRepoPath(path.join(parent, "link"));
  fs.symlinkSync(real, link, "junction");
  return { real, link };
}

/** The Tabs' showing, over `tabs` and the known repositories `known`. */
function showingOver(tabs: FakeTab[], known: string[] = []) {
  const window = { tabs: { list: () => tabs } } as unknown as Pick<
    TabWindow<unknown, never, never>,
    "tabs"
  >;
  let learned = 0;
  const showing = createTabsShowing({
    window: () => window,
    known: () => known,
    onLearned: () => {
      learned += 1;
    }
  });
  return { showing, learned: () => learned };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("which Tab shows a worktree (#613)", () => {
  it("tells a Tab on a link's spelling by Node's own realpath where the OS's fails, as the window's resolve does", async () => {
    const { real, link } = linkedFolder();
    // The OS's realpath fails on some network drives and RAM disks, where
    // Node's own works (repoMatch.ts's `defaultRealpath`).
    vi.spyOn(fs.promises, "realpath").mockRejectedValue(new Error("not on this volume"));
    const own = tab(1, "/repos/own");
    const { showing } = showingOver([own, tab(2, link)]);

    await showing.learn([real]);

    expect(showing.shownElsewhere(real, (t) => t === (own as unknown))).toBe(true);
  });

  it("finds a Tab waiting for an answer in a folder of a worktree known only under another spelling, as the remover does", async () => {
    const { real, link } = linkedFolder();
    fs.mkdirSync(path.join(real, "sub"));
    // A repository nested in the worktree, its Tab opened under the link's
    // spelling: the one the known repositories have.
    const nested = tab(2, `${link}/sub`, true);
    const { showing } = showingOver([tab(1, "/repos/own"), nested], [link]);

    await showing.learn([real]);

    expect(showing.asking(real, (t) => (t as unknown as FakeTab).content.page.asking)).toBe(true);
    expect(showing.asking(real, () => false)).toBe(false);
  });
});
