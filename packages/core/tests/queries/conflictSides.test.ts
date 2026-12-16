import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import { conflictSides } from "@ging/core/backend/queries/conflictSides";
import { FILE_TEXT_LIMIT } from "@ging/core/extension/fileContents";

import { git, gitMayFail, makeMergeConflict, makeRepo, rev, rmrf } from "@ging/core/tests/helpers";

const cleanUp: string[] = [];
afterEach(() => {
  cleanUp.splice(0).forEach(rmrf);
});

/** A repository in the middle of a merge of side into main, made by
 *  `makeMergeConflict` with the files given and no others in conflict. */
function conflicted(more: Parameters<typeof makeMergeConflict>[1]): string {
  const repo = makeMergeConflict([], more);
  cleanUp.push(repo);
  return repo;
}

const lines = (...each: string[]) => each.map((line) => `${line}\n`).join("");
const utf8 = { encoding: "utf8", limit: FILE_TEXT_LIMIT };

describe("conflictSides", () => {
  it("reads a text conflict's three sides, the working tree's file, each stage's blob and the merge cut into blocks", async () => {
    // Theirs adds two lines at the top and ours one near the bottom, both
    // cleanly merged; both change "e". So the conflict sits on line 5 of ours
    // and line 7 of theirs, and on neither line of the merged file.
    const base = lines("a", "b", "c", "d", "e", "f", "g", "h", "i");
    const ours = lines("a", "b", "c", "d", "E1", "f", "g", "o1", "h", "i");
    const theirs = lines("t1", "t2", "a", "b", "c", "d", "E2", "f", "g", "h", "i");
    const repo = conflicted({ base: { m: base }, main: { m: ours }, side: { m: theirs } });

    const sides = await conflictSides(simpleGit(repo), "m", utf8);

    expect(sides).toEqual({
      mergeable: true,
      stages: { base: rev(repo, ":1:m"), ours: rev(repo, ":2:m"), theirs: rev(repo, ":3:m") },
      base,
      ours,
      theirs,
      working: fs.readFileSync(path.join(repo, "m"), "utf8"),
      blocks: [
        { kind: "merged", text: lines("t1", "t2", "a", "b", "c", "d") },
        {
          kind: "conflict",
          ours: "E1\n",
          base: "e\n",
          theirs: "E2\n",
          oursLines: { start: 5, count: 1 },
          theirsLines: { start: 7, count: 1 }
        },
        { kind: "merged", text: lines("f", "g", "o1", "h", "i") }
      ]
    });
    // What git left in the working tree: the conflict, marked.
    expect(sides.mergeable && sides.working).toContain("<<<<<<< HEAD\nE1\n");
  });

  it("cuts several conflicts, each where it sits in ours and in theirs", async () => {
    const base = lines("a", "b", "c", "d", "e", "f", "g", "h");
    const ours = lines("A1", "b", "c", "d", "x1", "x2", "e", "f", "g", "H1");
    const theirs = lines("A2", "b", "c", "d", "e", "f", "g");
    const repo = conflicted({ base: { m: base }, main: { m: ours }, side: { m: theirs } });

    const sides = await conflictSides(simpleGit(repo), "m", utf8);

    expect(sides.mergeable && sides.blocks).toEqual([
      {
        kind: "conflict",
        ours: "A1\n",
        base: "a\n",
        theirs: "A2\n",
        oursLines: { start: 1, count: 1 },
        theirsLines: { start: 1, count: 1 }
      },
      { kind: "merged", text: lines("b", "c", "d", "x1", "x2", "e", "f", "g") },
      {
        // Theirs deleted the last line, ours changed it: theirs has nothing
        // there, just past its last line.
        kind: "conflict",
        ours: "H1\n",
        base: "h\n",
        theirs: "",
        oursLines: { start: 10, count: 1 },
        theirsLines: { start: 8, count: 0 }
      }
    ]);
  });

  it("keeps a last line with no newline as the side has it", async () => {
    const repo = conflicted({
      base: { m: "a\nb\nc" },
      main: { m: "a\nb\nX" },
      side: { m: "a\nb\nY" }
    });

    const sides = await conflictSides(simpleGit(repo), "m", utf8);

    expect(sides.mergeable && sides.blocks).toEqual([
      { kind: "merged", text: "a\nb\n" },
      {
        kind: "conflict",
        ours: "X",
        base: "c",
        theirs: "Y",
        oursLines: { start: 3, count: 1 },
        theirsLines: { start: 3, count: 1 }
      }
    ]);
  });

  it("reads an add/add conflict with an empty base, and still takes it", async () => {
    const repo = conflicted({
      // Something for the base commit to hold: n is not in it.
      base: { other: "o\n" },
      main: { n: lines("one", "main") },
      side: { n: lines("one", "side") }
    });

    const sides = await conflictSides(simpleGit(repo), "n", utf8);

    expect(sides).toMatchObject({
      mergeable: true,
      stages: { base: null, ours: rev(repo, ":2:n"), theirs: rev(repo, ":3:n") },
      base: "",
      ours: lines("one", "main"),
      theirs: lines("one", "side")
    });
    expect(sides.mergeable && sides.blocks).toEqual([
      {
        kind: "conflict",
        ours: lines("one", "main"),
        base: "",
        theirs: lines("one", "side"),
        oursLines: { start: 1, count: 2 },
        theirsLines: { start: 1, count: 2 }
      }
    ]);
  });

  it("cuts the blocks right when the file itself holds lines that look like conflict markers", async () => {
    const base = lines(
      "a",
      "<<<<<<< x",
      "|||||||",
      "b",
      "=======",
      "c",
      ">>>>>>> y",
      "d",
      "e",
      "f"
    );
    const ours = lines(
      "a",
      "<<<<<<< x",
      "|||||||",
      "b",
      "=======",
      "c",
      ">>>>>>> y",
      "d",
      "e",
      "======="
    );
    const theirs = lines(
      "a",
      "<<<<<<< x",
      "|||||||",
      "b",
      "=======",
      "c",
      ">>>>>>> y",
      "d",
      "e",
      ">>>>>>> theirs"
    );
    const repo = conflicted({ base: { m: base }, main: { m: ours }, side: { m: theirs } });

    const sides = await conflictSides(simpleGit(repo), "m", utf8);

    expect(sides.mergeable && sides.blocks).toEqual([
      {
        kind: "merged",
        text: lines("a", "<<<<<<< x", "|||||||", "b", "=======", "c", ">>>>>>> y", "d", "e")
      },
      {
        kind: "conflict",
        ours: "=======\n",
        base: "f\n",
        theirs: ">>>>>>> theirs\n",
        oursLines: { start: 10, count: 1 },
        theirsLines: { start: 10, count: 1 }
      }
    ]);
  });

  it("says a binary conflict is binary, with its stages", async () => {
    const repo = conflicted({
      base: { b: "x\0base" },
      main: { b: "x\0main" },
      side: { b: "x\0side" }
    });

    expect(await conflictSides(simpleGit(repo), "b", utf8)).toEqual({
      mergeable: false,
      reason: "binary",
      stages: { base: rev(repo, ":1:b"), ours: rev(repo, ":2:b"), theirs: rev(repo, ":3:b") }
    });
  });

  it("says a modify/delete conflict is deleted", async () => {
    const repo = conflicted({
      base: { d: "d\n" },
      main: { d: "changed on main\n" },
      side: { d: null }
    });

    expect(await conflictSides(simpleGit(repo), "d", utf8)).toEqual({
      mergeable: false,
      reason: "deleted",
      stages: { base: rev(repo, ":1:d"), ours: rev(repo, ":2:d"), theirs: null }
    });
  });

  it("says a side larger than the limit is too large", async () => {
    const repo = conflicted({
      base: { m: "base\n" },
      main: { m: "a side longer than the limit\n" },
      side: { m: "side\n" }
    });

    expect(
      await conflictSides(simpleGit(repo), "m", { encoding: "utf8", limit: 10 })
    ).toMatchObject({ mergeable: false, reason: "tooLarge" });
  });

  it("says a working tree file larger than the limit is too large", async () => {
    const repo = conflicted({ base: { m: "b\n" }, main: { m: "m\n" }, side: { m: "s\n" } });
    fs.writeFileSync(path.join(repo, "m"), "x".repeat(FILE_TEXT_LIMIT + 1));

    expect(await conflictSides(simpleGit(repo), "m", utf8)).toMatchObject({
      mergeable: false,
      reason: "tooLarge"
    });
  });

  it("says a file that is not unmerged is not conflicted", async () => {
    const repo = conflicted({
      base: { m: "b\n", calm: "c\n" },
      main: { m: "m\n" },
      side: { m: "s\n" }
    });
    const none = { base: null, ours: null, theirs: null };

    for (const file of ["calm", "absent", "../outside"]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await conflictSides(simpleGit(repo), file, utf8), file).toEqual({
        mergeable: false,
        reason: "notConflicted",
        stages: none
      });
    }
  });

  it("takes the path as written, not as a pattern", async () => {
    const repo = makeMergeConflict(["a.txt", "[ab].txt"]);
    cleanUp.push(repo);

    const sides = await conflictSides(simpleGit(repo), "[ab].txt", utf8);

    expect(sides.stages).toEqual({
      base: rev(repo, ":1:[ab].txt"),
      ours: rev(repo, ":2:[ab].txt"),
      theirs: rev(repo, ":3:[ab].txt")
    });
  });

  it("decodes every side in the encoding it is given", async () => {
    // Written as latin1 bytes: no helper writes anything but utf8.
    const repo = makeRepo();
    cleanUp.push(repo);
    const write = (text: string) => {
      fs.writeFileSync(path.join(repo, "l"), Buffer.from(text, "latin1"));
      git(["add", "l"], repo);
      git(["commit", "-m", text], repo);
    };
    write("café\n");
    git(["checkout", "-b", "side"], repo);
    write("naïve\n");
    git(["checkout", "main"], repo);
    write("crème\n");
    gitMayFail(["merge", "side"], repo);

    const sides = await conflictSides(simpleGit(repo), "l", { encoding: "latin1", limit: 100 });

    expect(sides).toMatchObject({
      mergeable: true,
      base: "café\n",
      ours: "crème\n",
      theirs: "naïve\n"
    });
    expect(sides.mergeable && sides.blocks).toEqual([
      {
        kind: "conflict",
        ours: "crème\n",
        base: "café\n",
        theirs: "naïve\n",
        oursLines: { start: 1, count: 1 },
        theirsLines: { start: 1, count: 1 }
      }
    ]);
  });
});
