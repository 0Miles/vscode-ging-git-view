import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { gitClientFactory } from "@ging/core/backend/gitClient";
import { fileCodec } from "@ging/core/extension/fileContents";
import type { L10nArg } from "@ging/core/host/ports";
import { createShowMerge } from "@ging/desktop/mergeEditor";
import { createMergeState } from "@ging/webview/desktop/diff/mergeState";
import type { ShowMergeMessage } from "@ging/webview/desktop/diff/protocol";

import { makeMergeConflict, makeRepo, rev, rmrf } from "@ging/core/tests/helpers";

// The main process's half of the merge editor (#707): a conflicted file read
// from a real repository by core's `conflictSides` (#703) and handed to the
// Tab's page — or not, when the merge editor cannot take it.

const cleanUp: string[] = [];
afterEach(() => {
  cleanUp.splice(0).forEach(rmrf);
});

/** A merge of `side` into `main` stopped on a conflict in each of `names`:
 *  each side's text is its branch's name, as `makeMergeConflict` writes it. */
function setUp(names: string[], more: Parameters<typeof makeMergeConflict>[1] = {}) {
  const repo = makeMergeConflict(names, more);
  cleanUp.push(repo);
  const posted: ShowMergeMessage[] = [];
  let pageThere = true;
  const client = gitClientFactory(repo, "git");
  const showMerge = createShowMerge({
    git: () => client.getInstance(),
    fileCodec: () => fileCodec("utf8"),
    l10n: { t: (key: string, ...args: L10nArg[]) => `<${[key, ...args].join(" ")}>` },
    repoRoot: () => repo,
    post: (message) => {
      if (pageThere) posted.push(message);
      return pageThere;
    }
  });
  return { repo, posted, showMerge, closePage: () => (pageThere = false) };
}

describe("showing a conflict in a Tab's merge editor", () => {
  it("hands the page the three sides, the merge's blocks and the stages read, in the page's own words", async () => {
    const { repo, posted, showMerge } = setUp(["file.txt"]);

    expect(await showMerge(repo, "file.txt")).toBe("shown");

    expect(posted).toEqual([
      {
        command: "showMerge",
        title: "<desktop.merge.title file.txt>",
        repo,
        path: "file.txt",
        base: "base\n",
        ours: "main\n",
        theirs: "side\n",
        working: fs.readFileSync(path.join(repo, "file.txt"), "utf8"),
        blocks: [
          {
            kind: "conflict",
            ours: "main\n",
            base: "base\n",
            theirs: "side\n",
            oursLines: { start: 1, count: 1 },
            theirsLines: { start: 1, count: 1 }
          }
        ],
        stages: {
          base: rev(repo, ":1:file.txt"),
          ours: rev(repo, ":2:file.txt"),
          theirs: rev(repo, ":3:file.txt")
        },
        strings: expect.objectContaining({
          ours: "<desktop.merge.ours>",
          theirs: "<desktop.merge.theirs>",
          save: "<desktop.merge.save>",
          remainingMany: "<desktop.merge.remainingMany>",
          // What names the file is said with it.
          discardQuestion: "<desktop.merge.discardQuestion file.txt>",
          notConflicted: "<desktop.merge.notConflicted file.txt>",
          stagesChanged: "<desktop.merge.stagesChanged file.txt>",
          stillConflicted: "<desktop.merge.stillConflicted file.txt>"
        })
      }
    ]);
    // Every word the page needs is the host's.
    for (const word of Object.values(posted[0].strings)) expect(word).toMatch(/^<desktop\.merge\./);
  });

  it("hands the page the working tree's file as it is, a conflict already resolved there included", async () => {
    const { repo, posted, showMerge } = setUp(["file.txt"]);
    // Resolved by hand, not yet marked resolved: still unmerged in the index.
    fs.writeFileSync(path.join(repo, "file.txt"), "resolved by hand\n");

    expect(await showMerge(repo, "file.txt")).toBe("shown");

    expect(posted[0].working).toBe("resolved by hand\n");
  });

  it("keeps the merged lines around a conflict in its blocks, in file order", async () => {
    const base = "a\nb\nc\n";
    const { repo, posted, showMerge } = setUp([], {
      base: { "m.txt": base },
      main: { "m.txt": "a\nB1\nc\n" },
      side: { "m.txt": "a\nB2\nc\n" }
    });

    await showMerge(repo, "m.txt");

    expect(posted[0].blocks).toEqual([
      { kind: "merged", text: "a\n" },
      {
        kind: "conflict",
        ours: "B1\n",
        base: "b\n",
        theirs: "B2\n",
        oursLines: { start: 2, count: 1 },
        theirsLines: { start: 2, count: 1 }
      },
      { kind: "merged", text: "c\n" }
    ]);
  });

  it("opens no merge editor for a file it cannot take, and says why", async () => {
    const { repo, posted, showMerge } = setUp(["file.txt"], {
      base: { "gone.txt": "base\n", "data.bin": "\u0000base" },
      main: { "gone.txt": "main\n", "data.bin": "\u0000main" },
      side: { "gone.txt": null, "data.bin": "\u0000side" }
    });

    // Not in conflict at all; deleted on one side (modify/delete); binary.
    fs.writeFileSync(path.join(repo, "clean.txt"), "clean\n");
    expect(await showMerge(repo, "clean.txt")).toBe("notConflicted");
    expect(await showMerge(repo, "gone.txt")).toBe("deleted");
    expect(await showMerge(repo, "data.bin")).toBe("binary");

    expect(posted).toEqual([]);
  });

  it("says when the page is gone", async () => {
    const { repo, posted, showMerge, closePage } = setUp(["file.txt"]);
    closePage();

    expect(await showMerge(repo, "file.txt")).toBe("pageGone");
    expect(posted).toEqual([]);
  });

  it("reads nothing of another repository, nor of a path leading out of its own", async () => {
    const { repo, posted, showMerge } = setUp(["file.txt"]);
    const other = makeRepo();
    cleanUp.push(other);

    await expect(showMerge(other, "file.txt")).rejects.toThrow("is not this Tab's repository");
    await expect(showMerge(repo, "../file.txt")).rejects.toThrow("is not a file of the repository");
    expect(posted).toEqual([]);
  });

  // #707's review 2, F3: git's own merge writes the working tree's file
  // differently from the blocks conflictSides cuts — conflicts 3 lines apart
  // or fewer joined under one pair of markers, lines both sides added moved
  // out of the markers. An untouched file of either kind is still every
  // conflict unresolved, its boxes working.
  it("opens git's untouched merge with every conflict unresolved when git joined two conflicts 1 line apart", async () => {
    const { repo, posted, showMerge } = setUp([], {
      base: { "m.txt": "a\nb1\nc\nb2\ne\n" },
      main: { "m.txt": "a\nO1\nc\nO2\ne\n" },
      side: { "m.txt": "a\nT1\nc\nT2\ne\n" }
    });

    await showMerge(repo, "m.txt");
    const { working, blocks } = posted[0];
    // What git wrote: one pair of markers over both conflicts.
    expect(working.match(/^<{7}/gm)).toHaveLength(1);
    expect(blocks.filter((block) => block.kind === "conflict")).toHaveLength(2);

    const state = createMergeState(blocks, working);
    expect(state.unresolved()).toBe(2);
    expect(state.states().map((c) => c.edited)).toEqual([false, false]);
    expect(state.accept(0, "theirs", true)?.text).toBe("T1\n");
    expect(state.accept(1, "ours", true)?.text).toBe("O2\n");
  });

  it("opens git's untouched merge with its conflict unresolved when git moved a line both sides added out of the markers", async () => {
    const { repo, posted, showMerge } = setUp([], {
      base: { "m.txt": "a\nb\nc\n" },
      main: { "m.txt": "a\nX\nB-ours\nc\n" },
      side: { "m.txt": "a\nX\nB-theirs\nc\n" }
    });

    await showMerge(repo, "m.txt");
    const { working, blocks } = posted[0];
    // What git wrote: the line both added above the markers.
    expect(working).toMatch(/^a\nX\n<{7}/);

    const state = createMergeState(blocks, working);
    expect(state.unresolved()).toBe(1);
    expect(state.states()[0].edited).toBe(false);
    const taken = state.accept(0, "theirs", true);
    expect(taken).not.toBeNull();
    expect(taken!.text).toMatch(/B-theirs\n$/);
    expect(taken!.text).not.toContain("B-ours");
  });
});
