import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { gitClientFactory } from "@ging/core/backend/gitClient";
import { createConflictOpening } from "@ging/core/extension/conflictOpening";

import { git, makeMergeConflict, makeTempDir, rmrf } from "@ging/core/tests/helpers";

// What the desktop host reads of git to decide how a conflicted file opens
// by default (#411): the merge tool configured. Real git, with no system or global config, so no merge tool the
// machine has set.

const cleanUp: string[] = [];
afterEach(() => {
  cleanUp.splice(0).forEach(rmrf);
});

function isolatedEnv(): NodeJS.ProcessEnv {
  const home = makeTempDir("ngg-home-");
  cleanUp.push(home);
  return {
    GIT_CONFIG_NOSYSTEM: "1",
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config")
  };
}

function opening(repo: string) {
  const client = gitClientFactory(repo, "git", undefined, isolatedEnv()).getInstance();
  return createConflictOpening({ git: () => client });
}

function conflicted(...args: Parameters<typeof makeMergeConflict>): string {
  const repo = makeMergeConflict(...args);
  cleanUp.push(repo);
  return repo;
}

describe("createConflictOpening", () => {
  it("reads no merge tool when none is configured, and merge.guitool before merge.tool", async () => {
    const repo = conflicted(["f"]);

    expect(await opening(repo).configuredMergeTool()).toBeNull();
    git(["config", "merge.tool", "vimdiff"], repo);
    expect(await opening(repo).configuredMergeTool()).toBe("vimdiff");
    git(["config", "merge.guitool", "meld"], repo);
    expect(await opening(repo).configuredMergeTool()).toBe("meld");
  });
});
