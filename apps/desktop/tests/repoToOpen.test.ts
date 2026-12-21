import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { reposInSubfolders, repoToOpen } from "@ging/desktop/repoToOpen";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// What a launch's `--repo <path>` (or positional path) opens (#388): the
// repository, held to the same test the Current repository is held to
// (`resolveCurrentRepo`) and then asked of git, or nothing — a path that fails
// is never handed to the webview.

const temp = (make: () => string) => {
  const dir = make();
  onTestFinished(() => rmrf(dir));
  return dir;
};

describe("the repository a launch opens", () => {
  it("is the repository at the path, spelled as the graph spells repositories", async () => {
    const repo = temp(makeRepo);
    expect(await repoToOpen(repo, "git")).toEqual({ repo: toRepoPath(repo) });
  });

  it("is the whole repository when the path is a folder inside it", async () => {
    const repo = temp(makeRepo);
    fs.mkdirSync(path.join(repo, "sub"));
    expect(await repoToOpen(path.join(repo, "sub"), "git")).toEqual({ repo: toRepoPath(repo) });
  });

  it("is nothing for a path that does not exist", async () => {
    const parent = temp(() => makeTempDir("ging-open-"));
    const missing = path.join(parent, "missing");
    expect(await repoToOpen(missing, "git")).toEqual({ unusable: missing, why: "missing" });
  });

  it("is nothing for a file", async () => {
    const parent = temp(() => makeTempDir("ging-open-"));
    const file = path.join(parent, "file.txt");
    fs.writeFileSync(file, "x");
    expect(await repoToOpen(file, "git")).toEqual({ unusable: file, why: "missing" });
  });

  it("is nothing for a folder git does not take for a working tree", async () => {
    const folder = temp(() => makeTempDir("ging-open-"));
    expect(await repoToOpen(folder, "git")).toEqual({ unusable: folder, why: "notRepository" });
  });

  it("is nothing for a bare repository or a .git folder, which have no working tree (#394)", async () => {
    const parent = temp(() => makeTempDir("ging-open-"));
    const bare = path.join(parent, "bare.git");
    git(["init", "--bare", "--template=", bare], parent);
    const gitDir = path.join(temp(makeRepo), ".git");

    expect(await repoToOpen(bare, "git")).toEqual({ unusable: bare, why: "noWorkTree" });
    expect(await repoToOpen(gitDir, "git")).toEqual({ unusable: gitDir, why: "noWorkTree" });
  });
});

describe("the repositories in a folder's subfolders", () => {
  it("are those one level down, by their folders' names, spelled as git spells them", async () => {
    const parent = temp(() => makeTempDir("ging-subrepos-"));
    for (const name of ["web", "api", "docs"]) fs.mkdirSync(path.join(parent, name));
    git(["init", "--template=", "web"], parent);
    git(["init", "--template=", "api"], parent);

    expect(await reposInSubfolders(parent, "git")).toEqual([
      toRepoPath(path.join(parent, "api")),
      toRepoPath(path.join(parent, "web"))
    ]);
  });

  it("look no deeper than one level, and pass over a bare repository or a file", async () => {
    const parent = temp(() => makeTempDir("ging-subrepos-"));
    fs.mkdirSync(path.join(parent, "group", "deep"), { recursive: true });
    git(["init", "--template=", path.join("group", "deep")], parent);
    git(["init", "--bare", "--template=", "bare.git"], parent);
    fs.writeFileSync(path.join(parent, "file.txt"), "x");

    expect(await reposInSubfolders(parent, "git")).toEqual([]);
  });

  it("are none for a folder that is not there", async () => {
    const parent = temp(() => makeTempDir("ging-subrepos-"));
    expect(await reposInSubfolders(path.join(parent, "missing"), "git")).toEqual([]);
  });
});
