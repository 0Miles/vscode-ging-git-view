import { describe, expect, it } from "vitest";

import { isWelcomeRequest } from "@ging/webview/desktop/welcome/protocol";

// What the desktop host takes from a new tab's page (#501, #763, #765).

describe("isWelcomeRequest", () => {
  it("takes a worktree of the recent changes by its path", () => {
    expect(isWelcomeRequest({ command: "openChangedWorktree", path: "/repos/app-fix" })).toBe(true);
  });

  it.each([
    { command: "openChangedWorktree" },
    { command: "openChangedWorktree", path: null },
    { command: "openChangedWorktree", path: ["/repos/app"] },
    { command: "openChangedWorktrees", path: "/repos/app" },
    "openChangedWorktree",
    null
  ])("refuses %j", (data) => {
    expect(isWelcomeRequest(data)).toBe(false);
  });

  it("still takes the others, a path with those that name a repository", () => {
    for (const command of [
      "welcomeReady",
      "openFolder",
      "initRepo",
      "cloneRepo",
      "cancelClone",
      "addScanDirectory",
      "rescan"
    ]) {
      expect(isWelcomeRequest({ command })).toBe(true);
    }
    for (const command of ["openRecent", "forgetRecent", "removeScanDirectory"]) {
      expect(isWelcomeRequest({ command, path: "/repos/app" })).toBe(true);
      expect(isWelcomeRequest({ command })).toBe(false);
    }
  });
});
