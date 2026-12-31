import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findCommitLogDepth, loadBranchSearchIndex } from "@ging/core/backend/queries/branchSearch";
import { loadCommits } from "@ging/core/backend/queries/loadCommits";
import { upstreamRefs } from "@ging/core/backend/queries/upstreamRefs";

import { git, makeRepo, rev, rmrf } from "@ging/core/tests/helpers";

// One repo for the whole file, which nothing here writes to once it is set up:
//
//   init ─ mine (feature, renamed) ─ theirs (origin/feature)
//      └─ unrelated (origin/unrelated)
//
// `origin` is a configured remote nothing is fetched from; its refs are written
// by hand.

let repo: string;

function commit(message: string) {
  fs.writeFileSync(path.join(repo, message), message);
  git(["add", "."], repo);
  git(["commit", "-m", message], repo);
}

function track(branch: string, remote: string, on: string) {
  git(["config", `branch.${branch}.remote`, remote], repo);
  git(["config", `branch.${branch}.merge`, `refs/heads/${on}`], repo);
}

beforeAll(() => {
  repo = makeRepo();
  git(["remote", "add", "origin", "https://example.invalid/repo.git"], repo);

  git(["checkout", "-b", "feature"], repo);
  commit("mine");
  git(["branch", "renamed"], repo);
  commit("theirs");
  git(["update-ref", "refs/remotes/origin/feature", "HEAD"], repo);
  git(["reset", "--hard", "HEAD~1"], repo);

  git(["checkout", "-b", "temporary", "main"], repo);
  commit("unrelated");
  git(["update-ref", "refs/remotes/origin/unrelated", "HEAD"], repo);
  git(["checkout", "main"], repo);
  git(["branch", "-D", "temporary"], repo);

  track("feature", "origin", "feature");
  track("renamed", "origin", "feature");
  // Never pushed, though `origin` has a branch of its name.
  git(["branch", "unrelated"], repo);
  git(["branch", "gone"], repo);
  track("gone", "origin", "gone");
  git(["branch", "local-upstream"], repo);
  track("local-upstream", ".", "feature");
});

afterAll(() => rmrf(repo));

describe("upstreamRefs", () => {
  const upstreams = (branches: string[], hiddenRemotes: string[] = []) =>
    upstreamRefs(simpleGit(repo), branches, hiddenRemotes);
  const ORIGIN_FEATURE = "refs/remotes/origin/feature";

  it("finds the upstream git is configured with, whatever it is called", async () => {
    expect(await upstreams(["feature"])).toEqual([ORIGIN_FEATURE]);
    expect(await upstreams(["renamed"])).toEqual([ORIGIN_FEATURE]);
  });

  it("lists one shared by several branches once", async () => {
    expect(await upstreams(["feature", "renamed"])).toEqual([ORIGIN_FEATURE]);
  });

  it("does not take a remote branch of the same name for an upstream", async () => {
    expect(await upstreams(["unrelated"])).toEqual([]);
  });

  it("leaves out an upstream that is gone", async () => {
    expect(await upstreams(["gone"])).toEqual([]);
  });

  it("leaves out an upstream that is a local branch", async () => {
    expect(await upstreams(["local-upstream"])).toEqual([]);
  });

  it("leaves out one on a hidden remote, and only on that remote", async () => {
    expect(await upstreams(["feature"], ["origin"])).toEqual([]);
    expect(await upstreams(["feature"], ["orig"])).toEqual([ORIGIN_FEATURE]);
  });

  it("adds nothing for a remote branch, nor for one the filter names already", async () => {
    expect(await upstreams(["remotes/origin/unrelated"])).toEqual([]);
    expect(await upstreams(["feature", "remotes/origin/feature"])).toEqual([]);
  });

  it("adds nothing when git cannot list the refs", async () => {
    const client = simpleGit(repo);
    client.raw = (() => Promise.reject(new Error("no"))) as unknown as typeof client.raw;
    expect(await upstreamRefs(client, ["feature"], [])).toEqual([]);
  });
});

describe("the graph's history with upstreams shown", () => {
  const SCOPE = {
    showRemoteBranches: true,
    commitOrder: "topo" as const,
    onlyFollowFirstParent: false,
    showUpstreamOfFiltered: true,
    hiddenRemotes: []
  };
  const load = async (branchNames: string[], overrides: Partial<typeof SCOPE> = {}) => {
    const { commits } = await loadCommits(simpleGit(repo), {
      ...SCOPE,
      ...overrides,
      branchNames,
      maxCommits: 300,
      dateType: "Author Date",
      showUncommittedChanges: false,
      showCommitsOnlyReferencedByTags: false,
      showRemoteHeads: true,
      includeCommitsMentionedByReflogs: false,
      showSignatureStatus: false,
      showStashes: false,
      useMailmap: false
    });
    return commits;
  };
  const messages = async (...args: Parameters<typeof load>) =>
    (await load(...args)).map((c) => c.message);

  it("shows the commits only the upstream has, under its label", async () => {
    const commits = await load(["feature"]);
    expect(commits.map((c) => c.message)).toEqual(["theirs", "mine", "init"]);
    expect(commits[0].refs.map((r) => r.name)).toEqual(["origin/feature"]);
  });

  it("shows the filtered branch alone when the setting is off", async () => {
    expect(await messages(["feature"], { showUpstreamOfFiltered: false })).toEqual([
      "mine",
      "init"
    ]);
  });

  it("shows the filtered branch alone while remote branches are not shown", async () => {
    expect(await messages(["feature"], { showRemoteBranches: false })).toEqual(["mine", "init"]);
  });

  it("still shows a branch whose upstream is gone", async () => {
    expect(await messages(["gone"])).toEqual(["init"]);
  });

  it("changes nothing with no filter", async () => {
    expect((await messages([""])).toSorted()).toEqual(
      (await messages([""], { showUpstreamOfFiltered: false })).toSorted()
    );
  });

  it("measures Find's branch index and a locate on the same history", async () => {
    const client = simpleGit(repo);
    const query = { ...SCOPE, branchNames: ["feature"] };
    const { branches } = await loadBranchSearchIndex(client, query);
    expect(branches).toContainEqual(
      expect.objectContaining({ name: "origin/feature", logDepth: 0 })
    );
    expect(branches).toContainEqual(expect.objectContaining({ name: "feature", logDepth: 1 }));
    expect(await findCommitLogDepth(client, { ...query, hash: rev(repo, "feature") })).toBe(1);
  });
});
