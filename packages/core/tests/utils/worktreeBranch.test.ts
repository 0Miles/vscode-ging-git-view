import { describe, expect, it } from "vitest";

import { worktreeRefusedOn } from "@ging/shared/backend/utils/worktreeBranch";

// Whether a worktree may be added on a branch as named (#509, #616): one rule
// for the page's menu item, the desktop host's check of what the page asked,
// and core's add. git checks a branch out in one worktree at a time.

const elsewhere = { held: "/work/held", "remotes/x": "/work/rx" };

describe("worktreeRefusedOn", () => {
  it("refuses the branch checked out here", () => {
    expect(worktreeRefusedOn("main", "main", elsewhere)).toEqual({ kind: "head" });
  });

  it("refuses a branch another worktree has, naming that worktree", () => {
    expect(worktreeRefusedOn("held", "main", elsewhere)).toEqual({
      kind: "checkedOutElsewhere",
      worktreePath: "/work/held"
    });
    expect(worktreeRefusedOn("remotes/x", null, elsewhere)).toEqual({
      kind: "checkedOutElsewhere",
      worktreePath: "/work/rx"
    });
  });

  it("takes any other branch, HEAD detached or not", () => {
    expect(worktreeRefusedOn("free", "main", elsewhere)).toBeNull();
    expect(worktreeRefusedOn("free", null, elsewhere)).toBeNull();
    expect(worktreeRefusedOn("main", null, {})).toBeNull();
  });

  it("reads only the table's own names", () => {
    expect(worktreeRefusedOn("toString", "main", {})).toBeNull();
    expect(worktreeRefusedOn("__proto__", "main", {})).toBeNull();
  });
});
