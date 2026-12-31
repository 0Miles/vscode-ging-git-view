import { describe, expect, it } from "vitest";

import { mergeCheckedKeys, toggleStateOf } from "@ging/webview/checkedRows";

// The ticks the two cleanup dialogs share, by a row's key: a branch's ref
// (branchCleanup.test.ts drives them through the branch dialog's own names)
// or a worktree's path.

describe("toggleStateOf", () => {
  it("reads all, some or none of the rows named, whatever else is checked", () => {
    const keys = ["/wt/a", "/wt/b"];
    expect(toggleStateOf(keys, new Set(["/wt/a", "/wt/b", "/wt/other"]))).toBe("all");
    expect(toggleStateOf(keys, new Set(["/wt/b"]))).toBe("some");
    expect(toggleStateOf(keys, new Set(["/wt/other"]))).toBe("none");
  });

  it("reads none over no rows", () => {
    expect(toggleStateOf([], new Set(["/wt/a"]))).toBe("none");
  });
});

describe("mergeCheckedKeys", () => {
  it("keeps the user's ticks on rows already offered, and opens new ones as they default, in the list's order", () => {
    expect(
      mergeCheckedKeys({
        rows: [
          { key: "/wt/new", preChecked: true },
          { key: "/wt/unticked", preChecked: true },
          { key: "/wt/ticked", preChecked: false },
          { key: "/wt/new-idle", preChecked: false }
        ],
        settled: new Set(["/wt/unticked", "/wt/ticked"]),
        checked: new Set(["/wt/ticked", "/wt/gone"])
      })
    ).toEqual(["/wt/new", "/wt/ticked"]);
  });
});
