import { describe, expect, it } from "vitest";

import {
  rebaseChildrenTodo,
  type ChildCommit,
  type ChildReplay
} from "@ging/shared/backend/utils/rebaseChildrenTodo";

// The parent chain is a1 ← a2 ← a3 on top of <upstream>; each test ticks it
// with a keep/drop mask ("kdk" = a2 dropped). Expected todos are written out
// line by line: what git's sequencer will run, not a re-derivation of it.

function chain(mask: string) {
  return [...mask].map((flag, i) => ({
    hash: `a${i + 1}`,
    message: `parent ${i + 1}`,
    keep: flag === "k"
  }));
}

/** A child branch whose own commits grow, in order, out of `from`. */
function child(name: string, from: string, ...hashes: string[]): ChildReplay {
  const commits: ChildCommit[] = hashes.map((hash, i) => ({
    hash,
    message: hash,
    parentHashes: [i === 0 ? from : hashes[i - 1]]
  }));
  return { name, tip: hashes[hashes.length - 1], commits };
}

function lines(todo: string): string[] {
  expect(todo.endsWith("\n")).toBe(true);
  return todo.slice(0, -1).split("\n");
}

describe("rebaseChildrenTodo", () => {
  it("re-attaches a child that grows from the parent's tip", () => {
    expect(lines(rebaseChildrenTodo(chain("kkk"), [child("feat-b", "a3", "b1", "b2")]))).toEqual([
      "pick a1 parent 1",
      "pick a2 parent 2",
      "pick a3 parent 3",
      "label fork-a3",
      "label tip",
      "reset fork-a3",
      "pick b1 b1",
      "pick b2 b2",
      "update-ref refs/heads/feat-b",
      "reset tip"
    ]);
  });

  it("re-attaches a child that forks from the middle of the chain", () => {
    expect(lines(rebaseChildrenTodo(chain("kkk"), [child("feat-b", "a1", "b1")]))).toEqual([
      "pick a1 parent 1",
      "label fork-a1",
      "pick a2 parent 2",
      "pick a3 parent 3",
      "label tip",
      "reset fork-a1",
      "pick b1 b1",
      "update-ref refs/heads/feat-b",
      "reset tip"
    ]);
  });

  it("nests A ← B ← C: C resets to the new copy of its fork inside B's section", () => {
    // B forks from a2 with b1, b2, b3; C forks from b2. C's `<tip>..C` holds
    // b1 and b2 too — they are placed once, in B's section.
    const b = child("feat-b", "a2", "b1", "b2", "b3");
    const c: ChildReplay = {
      name: "feat-c",
      tip: "c1",
      commits: [
        { hash: "b1", message: "b1", parentHashes: ["a2"] },
        { hash: "b2", message: "b2", parentHashes: ["b1"] },
        { hash: "c1", message: "c1", parentHashes: ["b2"] }
      ]
    };
    expect(lines(rebaseChildrenTodo(chain("kkk"), [b, c]))).toEqual([
      "pick a1 parent 1",
      "pick a2 parent 2",
      "label fork-a2",
      "pick a3 parent 3",
      "label tip",
      "reset fork-a2",
      "pick b1 b1",
      "pick b2 b2",
      "label fork-b2",
      "pick b3 b3",
      "update-ref refs/heads/feat-b",
      "reset fork-b2",
      "pick c1 c1",
      "update-ref refs/heads/feat-c",
      "reset tip"
    ]);
  });

  it("attaches to the nearest kept ancestor when the fork point is dropped", () => {
    expect(lines(rebaseChildrenTodo(chain("kdk"), [child("feat-b", "a2", "b1")]))).toEqual([
      "pick a1 parent 1",
      "label fork-a1",
      "drop a2 parent 2",
      "pick a3 parent 3",
      "label tip",
      "reset fork-a1",
      "pick b1 b1",
      "update-ref refs/heads/feat-b",
      "reset tip"
    ]);
  });

  it("attaches to <newBase>, as the onto label, when every commit up to the fork is dropped", () => {
    expect(lines(rebaseChildrenTodo(chain("ddk"), [child("feat-b", "a2", "b1")]))).toEqual([
      "label onto",
      "drop a1 parent 1",
      "drop a2 parent 2",
      "pick a3 parent 3",
      "label tip",
      "reset onto",
      "pick b1 b1",
      "update-ref refs/heads/feat-b",
      "reset tip"
    ]);
  });

  it("attaches to <newBase> when the whole parent chain is dropped", () => {
    expect(lines(rebaseChildrenTodo(chain("ddd"), [child("feat-b", "a3", "b1")]))).toEqual([
      "label onto",
      "drop a1 parent 1",
      "drop a2 parent 2",
      "drop a3 parent 3",
      "label tip",
      "reset onto",
      "pick b1 b1",
      "update-ref refs/heads/feat-b",
      "reset tip"
    ]);
  });

  it("leaves an unchosen child out of the todo entirely", () => {
    // feat-b and feat-x both fork from a1; only feat-b was chosen, so
    // nothing names feat-x or its commit x1.
    const todo = rebaseChildrenTodo(chain("kkk"), [child("feat-b", "a1", "b1")]);
    expect(todo).not.toContain("feat-x");
    expect(todo).not.toContain("x1");
    // With no child at all it is the plain chain: nothing labelled, nothing reset.
    expect(lines(rebaseChildrenTodo(chain("kdk"), []))).toEqual([
      "pick a1 parent 1",
      "drop a2 parent 2",
      "pick a3 parent 3"
    ]);
  });

  it("moves a child with no commits of its own by an update-ref after its tip", () => {
    // A branch sitting on a2 (a Stranded branch) follows a2's new copy; one on
    // a dropped commit follows the nearest kept commit before it.
    expect(
      lines(
        rebaseChildrenTodo(chain("kdk"), [
          { name: "on-a1", tip: "a1", commits: [] },
          { name: "on-a2", tip: "a2", commits: [] }
        ])
      )
    ).toEqual([
      "pick a1 parent 1",
      "update-ref refs/heads/on-a1",
      "update-ref refs/heads/on-a2",
      "drop a2 parent 2",
      "pick a3 parent 3"
    ]);
  });

  it("flattens a multi-line subject so it cannot become a todo command", () => {
    const todo = rebaseChildrenTodo(
      [{ hash: "a1", message: "one\nexec rm -rf x", keep: true }],
      []
    );
    expect(lines(todo)).toEqual(["pick a1 one exec rm -rf x"]);
  });

  it("refuses a child that does not grow out of the rebased commits", () => {
    expect(() => rebaseChildrenTodo(chain("kkk"), [child("feat-b", "elsewhere", "b1")])).toThrow(
      /feat-b does not grow out of/
    );
  });

  it("refuses a child with a merge commit of its own", () => {
    const merged: ChildReplay = {
      name: "feat-b",
      tip: "m1",
      commits: [
        { hash: "b1", message: "b1", parentHashes: ["a1"] },
        { hash: "m1", message: "merge", parentHashes: ["b1", "z9"] }
      ]
    };
    expect(() => rebaseChildrenTodo(chain("kkk"), [merged])).toThrow(/merge commit/);
  });
});
