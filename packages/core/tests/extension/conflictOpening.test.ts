import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { gitClientFactory } from "@ging/core/backend/gitClient";
import { fileCodec } from "@ging/core/backend/queries/commitFileContent";
import { createConflictOpening } from "@ging/core/extension/conflictOpening";

import { git, makeMergeConflict, makeTempDir, rmrf } from "@ging/core/tests/helpers";

// What the desktop host reads of git to decide how a conflicted file opens
// (#411): the merge tool configured, and whether the merge editor takes the
// file. Real git, with no system or global config, so no merge tool the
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
  return createConflictOpening({ git: () => client, codec: () => fileCodec("utf8") });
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

  it("finds a text conflict one the merge editor takes", async () => {
    const repo = conflicted(["f"]);

    expect(await opening(repo).unmergeable("f")).toBeNull();
  });

  it("says why the merge editor does not take a file: one side deleted it, it is binary, it is in no conflict", async () => {
    const repo = conflicted(["f"], {
      base: { gone: "base\n", "img.bin": "base\n" },
      side: { gone: null, "img.bin": "side\0\u0001\n" },
      main: { gone: "main\n", "img.bin": "main\0\u0002\n" }
    });
    expect(fs.existsSync(path.join(repo, "img.bin"))).toBe(true);

    expect(await opening(repo).unmergeable("gone")).toBe("deleted");
    expect(await opening(repo).unmergeable("img.bin")).toBe("binary");
    git(["add", "f"], repo);
    expect(await opening(repo).unmergeable("f")).toBe("notConflicted");
  });
});
