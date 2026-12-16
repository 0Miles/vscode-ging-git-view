import { describe, expect, it } from "vitest";

import type { MergeBlock } from "@ging/shared/backend/types";
import { resolveMergeBlocks } from "@ging/shared/backend/utils/mergeBlocks";

const conflict = (ours: string, base: string, theirs: string): MergeBlock => ({
  kind: "conflict",
  ours,
  base,
  theirs,
  // Where they sit does not decide the result.
  oursLines: { start: 1, count: 0 },
  theirsLines: { start: 1, count: 0 }
});
const merged = (text: string): MergeBlock => ({ kind: "merged", text });

/** A file of one conflict between two clean stretches. */
const one = [merged("top\n"), conflict("mine\n", "old\n", "yours\n"), merged("bottom\n")];

describe("resolveMergeBlocks", () => {
  it("takes ours alone", () => {
    expect(resolveMergeBlocks(one, ["ours"])).toBe("top\nmine\nbottom\n");
  });

  it("takes theirs alone", () => {
    expect(resolveMergeBlocks(one, ["theirs"])).toBe("top\nyours\nbottom\n");
  });

  it("takes both, ours first", () => {
    expect(resolveMergeBlocks(one, ["both"])).toBe("top\nmine\nyours\nbottom\n");
  });

  it("writes a block taken from neither side with the standard conflict markers", () => {
    expect(resolveMergeBlocks(one, ["none"])).toBe(
      "top\n<<<<<<< ours\nmine\n=======\nyours\n>>>>>>> theirs\nbottom\n"
    );
  });

  it("leaves a block with no choice given unresolved", () => {
    expect(resolveMergeBlocks(one, [])).toBe(
      "top\n<<<<<<< ours\nmine\n=======\nyours\n>>>>>>> theirs\nbottom\n"
    );
  });

  it("resolves each block of many by its own choice, in order", () => {
    const blocks = [
      conflict("a1\n", "a0\n", "a2\n"),
      merged("x\n"),
      conflict("b1\n", "b0\n", "b2\n"),
      merged("y\n"),
      conflict("c1\n", "c0\n", "c2\n"),
      conflict("d1\n", "d0\n", "d2\n")
    ];
    expect(resolveMergeBlocks(blocks, ["theirs", "none", "both", "ours"])).toBe(
      "a2\nx\n<<<<<<< ours\nb1\n=======\nb2\n>>>>>>> theirs\ny\nc1\nc2\nd1\n"
    );
  });

  it("keeps a side's emptiness: a side that deleted the lines adds nothing", () => {
    expect(resolveMergeBlocks([merged("a\n"), conflict("", "b\n", "B\n")], ["both"])).toBe(
      "a\nB\n"
    );
    expect(resolveMergeBlocks([merged("a\n"), conflict("", "b\n", "B\n")], ["none"])).toBe(
      "a\n<<<<<<< ours\n=======\nB\n>>>>>>> theirs\n"
    );
  });

  it("puts a line break after a last line that had none before anything follows it", () => {
    // Both sides changed the file's last line, which ends without a newline.
    const blocks = [merged("a\n"), conflict("mine", "old", "yours")];
    expect(resolveMergeBlocks(blocks, ["ours"])).toBe("a\nmine");
    expect(resolveMergeBlocks(blocks, ["both"])).toBe("a\nmine\nyours");
    expect(resolveMergeBlocks(blocks, ["none"])).toBe(
      "a\n<<<<<<< ours\nmine\n=======\nyours\n>>>>>>> theirs\n"
    );
  });

  it("writes the markers with the file's own line endings", () => {
    const blocks = [merged("a\r\n"), conflict("mine\r\n", "old\r\n", "yours\r\n")];
    expect(resolveMergeBlocks(blocks, ["none"])).toBe(
      "a\r\n<<<<<<< ours\r\nmine\r\n=======\r\nyours\r\n>>>>>>> theirs\r\n"
    );
  });
});
