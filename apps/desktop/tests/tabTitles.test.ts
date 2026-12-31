import { describe, expect, it } from "vitest";

import { createTabTitles, type TitledTab } from "@ging/desktop/tabTitles";
import type { WorktreeEntry } from "@ging/shared/backend/types";

// What the strip calls each Tab: a repository's by the repository, and by the
// branch of a linked worktree it shows; a standalone worktree Tab by its
// folder, its repository's name before it where two would read alike.

const listed = (path: string, more: Partial<WorktreeEntry> = {}): WorktreeEntry => ({
  path,
  branch: "main",
  head: "0123456789abcdef0123456789abcdef01234567",
  detached: false,
  bare: false,
  locked: false,
  lockedReason: null,
  prunable: false,
  prunableReason: null,
  ...more
});
const repoTab = (repository: string, worktree = repository): TitledTab => ({
  repository,
  worktree,
  standalone: false
});
const worktreeTab = (repository: string, worktree: string): TitledTab => ({
  repository,
  worktree,
  standalone: true
});
const unnamed = () => undefined;
const named = (names: Record<string, string>) => (repo: string) => names[repo];

const APP = "/r/app";
const FIX = "/r/app.worktrees/fix";

describe("a repository's Tab", () => {
  it("is called by its repository on the main worktree, and by the branch too on a linked one", () => {
    const titles = createTabTitles();
    titles.listed(APP, [listed(APP), listed(FIX, { branch: "fix/tabs" })]);

    expect(titles.of([repoTab(APP)], unnamed)).toEqual(["app"]);
    expect(titles.of([repoTab(APP, FIX)], unnamed)).toEqual(["app fix/tabs"]);
  });

  it("follows a checkout in the worktree it shows", () => {
    const titles = createTabTitles();
    expect(titles.listed(FIX, [listed(APP), listed(FIX, { branch: "one" })])).toBe(true);
    expect(titles.listed(FIX, [listed(APP), listed(FIX, { branch: "one" })])).toBe(false);
    expect(titles.listed(FIX, [listed(APP), listed(FIX, { branch: "two" })])).toBe(true);

    expect(titles.of([repoTab(APP, FIX)], unnamed)).toEqual(["app two"]);
  });

  it("names a detached HEAD's commit, and the folder until the worktrees are listed", () => {
    const titles = createTabTitles();
    expect(titles.of([repoTab(APP, FIX)], unnamed)).toEqual(["app fix"]);

    titles.listed(FIX, [listed(APP), listed(FIX, { branch: null, detached: true })]);
    expect(titles.of([repoTab(APP, FIX)], unnamed)).toEqual(["app 01234567"]);
  });

  it("goes by the name the user gave the repository, or the worktree itself", () => {
    const titles = createTabTitles();
    titles.listed(APP, [listed(APP), listed(FIX, { branch: "fix/tabs" })]);

    expect(titles.of([repoTab(APP)], named({ [APP]: "My App" }))).toEqual(["My App"]);
    expect(titles.of([repoTab(APP, FIX)], named({ [APP]: "My App" }))).toEqual(["My App fix/tabs"]);
    expect(titles.of([repoTab(APP, FIX)], named({ [FIX]: "The Fix" }))).toEqual(["The Fix"]);
  });

  it("goes by a bare repository's own folder on another of its worktrees", () => {
    const titles = createTabTitles();
    const [one, two] = ["/r/one", "/r/two"];
    titles.listed(one, [
      listed("/r/app.git", { bare: true, branch: null }),
      listed(one),
      listed(two, { branch: "next" })
    ]);

    expect(titles.of([repoTab(one, two)], unnamed)).toEqual(["app.git next"]);
  });
});

describe("a standalone worktree Tab", () => {
  it("is called by its folder alone while no other Tab is called so", () => {
    expect(
      createTabTitles().of([repoTab(APP), worktreeTab(APP, "/r/app.worktrees/ios15")], unnamed)
    ).toEqual(["app", "ios15"]);
  });

  it("is told by its repository from another's in a folder named alike", () => {
    expect(
      createTabTitles().of(
        [
          worktreeTab(APP, "/r/app.worktrees/ios15"),
          worktreeTab("/r/web", "/r/web.worktrees/ios15"),
          worktreeTab("/r/web", "/r/web.worktrees/other")
        ],
        unnamed
      )
    ).toEqual(["app ios15", "web ios15", "other"]);
  });
});
