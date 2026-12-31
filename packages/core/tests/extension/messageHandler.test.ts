import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { beginChildRebase } from "@ging/core/backend/childRebaseRecord";
import { gitClientFactory } from "@ging/core/backend/gitClient";
import { fileCodec } from "@ging/core/backend/queries/commitFileContent";
import type { BranchFilterChange } from "@ging/core/extension/branchFilter";
import { createFetchService } from "@ging/core/extension/fetchService";
import {
  type MessageHandlerDeps,
  registerMessageHandlers
} from "@ging/core/extension/messageHandler";
import { webviewBridgeFactory } from "@ging/core/extension/webviewBridge";
import type { Watcher } from "@ging/core/host/ports";
import type { RequestMessage } from "@ging/shared/types";

import {
  fakePorts,
  fakeWebview,
  git,
  makeChildRebaseRepo,
  makeMergeConflict,
  makeRepo,
  pushTwoStashes,
  resolveAndContinue,
  rev,
  rmrf,
  startChildRebase,
  toRepoPath
} from "@ging/core/tests/helpers";

// The message dispatch, driven the way the webview drives it — a request in
// over the channel, the responses out of it — with every host capability a
// fake port. What a port was asked to do is the host-visible half of each
// handler's behaviour; the posted response is the webview-visible half.

const HASH = "0123456789abcdef0123456789abcdef01234567";

function harness(
  depOverrides: Partial<MessageHandlerDeps> = {},
  /** Stands in for the watcher's `isWatching`, given the fake's own. */
  isWatching?: (own: Watcher["isWatching"]) => Watcher["isWatching"]
) {
  const { ports, calls, answers, watcherStops } = fakePorts();
  if (isWatching)
    ports.watcher = { ...ports.watcher, isWatching: isWatching(ports.watcher.isWatching) };
  const { webview, posted, receive } = fakeWebview();
  const bridge = webviewBridgeFactory(webview, ports.watcher, () => calls.push(["repoMutated"]));
  const filterListeners: ((change: BranchFilterChange) => void)[] = [];
  const deps: MessageHandlerDeps = {
    gitClient: gitClientFactory("", "git"),
    gitClientFor: (dir) => gitClientFactory(dir, "git").getInstance(),
    extensionState: {
      setLastActiveRepo: (repo) => calls.push(["setLastActiveRepo", repo]),
      saveDialogMemory: (key, values) => calls.push(["saveDialogMemory", key, values])
    },
    avatarManager: { fetchAvatarImage: (...args) => calls.push(["fetchAvatarImage", ...args]) },
    branchFilterStore: {
      onDidChangeFilter: (listener) => {
        filterListeners.push(listener);
        return { dispose: () => filterListeners.splice(filterListeners.indexOf(listener), 1) };
      }
    },
    branchFacts: {} as never,
    branchCleanup: {} as never,
    // The real service, with the hook its other callers run inside recorded:
    // the dispatch has it in hand and must still never reach for it.
    fetchService: createFetchService({
      config: ports.config,
      prompts: ports.prompts,
      l10n: ports.l10n,
      gitClientFor: (dir) => gitClientFactory(dir, "git").getInstance(),
      currentRepo: () => repo,
      repoSource: ports.repoSource,
      runRepoMutation: async (dir, work) => {
        calls.push(["runRepoMutation", dir]);
        await work();
      }
    }),
    sequenceEditor: { stage: () => {}, wasApplied: () => true, discard: () => {} },
    onSelectRepo: (repo) => calls.push(["onSelectRepo", repo]),
    onDelegatedRan: (seq) => calls.push(["onDelegatedRan", seq]),
    showAllBranches: async (repo) => calls.push(["showAllBranches", repo]),
    configurePullRequestProvider: (host) => calls.push(["configurePullRequestProvider", host]),
    openScmView: () => calls.push(["openScmView"]),
    fileCodec: () => fileCodec("utf8"),
    ...depOverrides
  };
  const handlers = registerMessageHandlers(bridge, ports, deps);
  return {
    ports,
    calls,
    answers,
    posted,
    handlers,
    fireFilterChange: (change: BranchFilterChange) => filterListeners.forEach((l) => l(change)),
    watcherStops,
    send: receive
  };
}

let repo: string;
beforeEach(() => {
  repo = toRepoPath(makeRepo());
});
afterEach(() => rmrf(repo));

describe("selectRepo", () => {
  it("binds the repo, persists it, watches it, then tells the host — in that order", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    expect(h.calls).toEqual([
      ["setLastActiveRepo", repo],
      ["watcher.start", repo],
      ["onSelectRepo", repo]
    ]);
  });

  it("does nothing for the repo it is already on", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    await h.send({ command: "selectRepo", repo });
    expect(h.calls).toEqual([]);
  });

  it("watches the repo it is already on again once its watcher stopped, and nothing more (#523)", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    // Its folder went away and came back: the watcher watches it no longer.
    h.watcherStops();
    h.calls.length = 0;
    await h.send({ command: "selectRepo", repo });
    expect(h.calls).toEqual([["watcher.start", repo]]);

    // Watching it again: left as it is.
    h.calls.length = 0;
    await h.send({ command: "selectRepo", repo });
    expect(h.calls).toEqual([]);
  });

  it("starts its watcher once for reloads asking at the same time (#523)", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.watcherStops();
    h.calls.length = 0;
    await Promise.all([
      h.send({ command: "selectRepo", repo }),
      h.send({ command: "selectRepo", repo })
    ]);
    expect(h.calls).toEqual([["watcher.start", repo]]);
  });

  it("leaves the watcher of a hidden panel stopped, and watches again once it is shown (#625)", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    // VS Code hid the panel and kept its webview: the host stopped the watcher.
    h.handlers.onPanelHidden();
    h.watcherStops();
    h.calls.length = 0;
    // A refresh reaches the hidden webview, which reloads its repo.
    await h.send({ command: "selectRepo", repo });
    expect(h.calls).toEqual([]);

    // Shown again: the reload that follows watches the repo.
    h.handlers.onPanelShown();
    await h.send({ command: "selectRepo", repo });
    expect(h.calls).toEqual([
      ["setLastActiveRepo", repo],
      ["watcher.start", repo],
      ["onSelectRepo", repo]
    ]);
  });

  it("does not start the watcher of a panel hidden while it looked whether it still watched (#625)", async () => {
    let answer!: (watching: boolean) => void;
    const h = harness({}, () => () => new Promise<boolean>((resolve) => (answer = resolve)));
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    const reload = h.send({ command: "selectRepo", repo });
    h.handlers.onPanelHidden();
    answer(false);
    await reload;
    expect(h.calls).toEqual([]);
  });

  it("looks whether each repo is watched on its own: B's reload neither waits on A's look nor is skipped (#625)", async () => {
    const other = toRepoPath(makeRepo());
    try {
      // A's look never ends: a share that does not answer.
      const h = harness(
        {},
        (own) => (asked) => (asked === repo ? new Promise<boolean>(() => {}) : own(asked))
      );
      await h.send({ command: "selectRepo", repo });
      void h.send({ command: "selectRepo", repo });
      await h.send({ command: "selectRepo", repo: other });
      // B's watcher stops of its own accord (its folder went away and came back).
      h.watcherStops();
      h.calls.length = 0;
      // Bounded: waiting on A's look would never end.
      await Promise.race([
        h.send({ command: "selectRepo", repo: other }),
        new Promise((resolve) => setTimeout(resolve, 1000))
      ]);
      expect(h.calls).toEqual([["watcher.start", other]]);
    } finally {
      rmrf(other);
    }
  });

  it("refuses an empty path", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo: "" });
    expect(h.calls).toEqual([]);
  });

  it("drops a repo that is gone, says so, and re-seeds the panel", async () => {
    const h = harness();
    const gone = `${repo}/no-such-repo`;
    await h.send({ command: "selectRepo", repo: gone });
    expect(h.calls).toEqual([
      ["log", `Cannot open a repository that is gone, dropping it: ${gone}`],
      ["dropRepo", gone]
    ]);
  });
});

describe("setRepoIdentity", () => {
  const identity = {
    author: { name: "Work", email: "work@example.com" },
    committer: { name: "", email: "" }
  };

  it("writes the repo it names, not the one the panel moved on to, and answers afresh", async () => {
    const other = toRepoPath(makeRepo());
    try {
      const h = harness();
      await h.send({ command: "selectRepo", repo: other });
      h.calls.length = 0;
      await h.send({ command: "setRepoIdentity", repo, identity });
      const configOf = (dir: string) => fs.readFileSync(path.join(dir, ".git", "config"), "utf8");
      expect(configOf(repo)).toContain("work@example.com");
      expect(configOf(other)).not.toContain("work@example.com");
      expect(h.posted).toMatchObject([
        { command: "repoIdentity", repo, identity: { own: { author: identity.author } } }
      ]);
      expect(h.calls).toEqual([["showInformation", "userDetails.updated"]]);
    } finally {
      rmrf(other);
    }
  });

  it("says so when git could not write it", async () => {
    const h = harness();
    fs.writeFileSync(path.join(repo, ".git", "config.lock"), "");
    await h.send({ command: "setRepoIdentity", repo, identity });
    expect(h.calls).toEqual([
      ["showError", expect.stringMatching(/^userDetails\.unableToSet: .*lock/)]
    ]);
    expect(h.posted).toMatchObject([{ command: "repoIdentity", repo }]);
  });

  it("answers null for a repo that is gone", async () => {
    const h = harness();
    const gone = `${repo}/no-such-repo`;
    await h.send({ command: "repoIdentity", repo: gone });
    expect(h.posted).toEqual([{ command: "repoIdentity", repo: gone, identity: null }]);
  });
});

describe("loadRepos", () => {
  it("answers with the known repos and the boot repo", async () => {
    const h = harness();
    await h.send({ command: "loadRepos", check: false });
    expect(h.posted).toEqual([
      { command: "loadRepos", repos: { "/a": { columnWidths: null } }, lastActiveRepo: "/a" }
    ]);
  });

  it("leaves the answer to the broadcast when a check dropped repos", async () => {
    const h = harness();
    h.answers.goneRepos.push("/a");
    await h.send({ command: "loadRepos", check: true });
    expect(h.posted).toEqual([]);
  });
});

describe("branch filter", () => {
  it("forwards a filter change for the repo the panel shows, and only that one", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.fireFilterChange({ repo: "/elsewhere", branches: ["x"] });
    h.fireFilterChange({ repo, branches: ["main"] });
    expect(h.posted).toEqual([{ command: "setBranchFilter", branches: ["main"] }]);
  });

  it("stops forwarding once disposed", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.handlers.dispose();
    h.fireFilterChange({ repo, branches: ["main"] });
    expect(h.posted).toEqual([]);
  });

  it("forgets the repo when the panel is shown again", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.handlers.onPanelShown();
    h.fireFilterChange({ repo, branches: ["main"] });
    expect(h.posted).toEqual([]);
  });

  it("clears it through the host's Show All, then acknowledges", async () => {
    const h = harness();
    await h.send({ command: "clearBranchFilter", repo });
    expect(h.calls).toEqual([["showAllBranches", repo]]);
    expect(h.posted).toEqual([{ command: "branchFilterCleared" }]);
  });
});

describe("the upstream of a filtered local branch", () => {
  /** On `repo`, whose `main` is one commit behind its upstream. */
  async function onRepoBehindUpstream(showUpstreamOfFiltered: boolean) {
    fs.writeFileSync(path.join(repo, "theirs"), "theirs");
    git(["add", "."], repo);
    git(["commit", "-m", "theirs"], repo);
    git(["update-ref", "refs/remotes/origin/main", "HEAD"], repo);
    git(["reset", "--hard", "HEAD~1"], repo);
    git(["remote", "add", "origin", "https://example.invalid/repo.git"], repo);
    git(["config", "branch.main.remote", "origin"], repo);
    git(["config", "branch.main.merge", "refs/heads/main"], repo);

    const h = harness();
    const defaults = h.ports.config.repoSettingDefaults();
    h.ports.config.showRemoteBranches = () => true;
    h.ports.config.repoSettingDefaults = () => ({ ...defaults, showUpstreamOfFiltered });
    await h.send({ command: "selectRepo", repo });
    h.posted.length = 0;
    return h;
  }
  const upstreamTip = () => rev(repo, "origin/main");

  it("is loaded, and located, when the setting says so", async () => {
    const h = await onRepoBehindUpstream(true);
    await h.send({
      command: "loadCommits",
      repo,
      branchNames: ["main"],
      maxCommits: 10,
      hard: true,
      token: 0
    });
    await h.send({
      command: "commitLogDepth",
      repo,
      hash: upstreamTip(),
      branchNames: ["main"],
      token: 1
    });
    // These two and nothing else: no branch filter is pushed back, so what is
    // selected, and what a batch action would act on, stays the user's.
    expect(h.posted).toMatchObject([
      { command: "loadCommits", commits: [{ hash: upstreamTip() }, { hash: rev(repo, "main") }] },
      { command: "commitLogDepth", logDepth: 0 }
    ]);
  });

  it("is left out when it does not", async () => {
    const h = await onRepoBehindUpstream(false);
    await h.send({
      command: "commitLogDepth",
      repo,
      hash: upstreamTip(),
      branchNames: ["main"],
      token: 1
    });
    expect(h.posted).toMatchObject([{ command: "commitLogDepth", logDepth: null }]);
  });
});

describe("locateCommitNotInGraph", () => {
  it("warns when a filter Show All could not clear hides the commit", async () => {
    const h = harness();
    await h.send({ command: "locateCommitNotInGraph", hash: HASH, reason: "filterNotCleared" });
    expect(h.calls).toEqual([["showWarning", "blame.locate.filterNotCleared|01234567"]]);
  });

  it("informs when the history leaves it out", async () => {
    const h = harness();
    await h.send({ command: "locateCommitNotInGraph", hash: HASH });
    expect(h.calls).toEqual([["showInformation", "blame.locate.notInGraph|01234567"]]);
  });

  it("says nothing about something that is not a commit hash", async () => {
    const h = harness();
    await h.send({ command: "locateCommitNotInGraph", hash: "<b>nope</b>" });
    expect(h.calls).toEqual([]);
  });
});

describe("actions", () => {
  it("answers a failed action with git's error, inside the watcher's mute", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    await h.send({ command: "checkoutBranch", branchName: "no-such-branch" } as RequestMessage);
    expect(h.calls).toEqual([["mute"], ["unmute"], ["repoMutated"]]);
    expect(h.posted).toHaveLength(1);
    const res = h.posted[0] as { command: string; status: string | null };
    expect(res.command).toBe("checkoutBranch");
    expect(res.status).toMatch(/no-such-branch/);
  });

  it("answers a successful action with a null status", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    await h.send({
      command: "createBranch",
      commitHash: "HEAD",
      branchName: "made",
      checkout: false,
      force: false
    } as RequestMessage);
    // A create reports, beside its status, which worktree held the branch
    // when a forced one was refused (#616): none here.
    expect(h.posted).toEqual([
      { command: "createBranch", status: null, checkedOutElsewhere: null }
    ]);
  });

  it("names the selector of a stash action refused because the stack moved", async () => {
    const { older } = pushTwoStashes(repo);
    const h = harness();
    await h.send({ command: "selectRepo", repo });

    await h.send({
      command: "dropStash",
      selector: "stash@{0}",
      expectedHash: older
    } as RequestMessage);

    expect(h.posted).toEqual([
      { command: "dropStash", status: expect.any(String), movedSelector: "stash@{0}" }
    ]);
  });

  it("names no selector for a stash action that went through", async () => {
    fs.writeFileSync(path.join(repo, "f"), "changed");
    git(["stash", "push", "-m", "wip"], repo);
    const h = harness();
    await h.send({ command: "selectRepo", repo });

    await h.send({
      command: "dropStash",
      selector: "stash@{0}",
      expectedHash: rev(repo, "stash@{0}")
    } as RequestMessage);

    expect(h.posted).toEqual([{ command: "dropStash", status: null, movedSelector: null }]);
  });

  // The graph reports an apply or pop from the judgement the side view uses
  // (#337), so the response carries it.
  it("says where an apply that conflicted left the stash", async () => {
    fs.writeFileSync(path.join(repo, "f"), "stashed");
    git(["stash", "push", "-m", "wip"], repo);
    fs.writeFileSync(path.join(repo, "f"), "committed");
    git(["commit", "-am", "conflicts with the stash"], repo);
    const h = harness();
    await h.send({ command: "selectRepo", repo });

    await h.send({
      command: "applyStash",
      selector: "stash@{0}",
      expectedHash: rev(repo, "stash@{0}"),
      reinstateIndex: false
    } as RequestMessage);

    expect(h.posted).toEqual([
      {
        command: "applyStash",
        status: expect.any(String),
        movedSelector: null,
        applyFailure: { kind: "conflicted", keptAs: "stash@{0}" }
      }
    ]);
  });

  it("reports no failure for a pop that went through", async () => {
    fs.writeFileSync(path.join(repo, "f"), "changed");
    git(["stash", "push", "-m", "wip"], repo);
    const h = harness();
    await h.send({ command: "selectRepo", repo });

    await h.send({
      command: "popStash",
      selector: "stash@{0}",
      expectedHash: rev(repo, "stash@{0}"),
      reinstateIndex: false
    } as RequestMessage);

    expect(h.posted).toEqual([
      { command: "popStash", status: null, movedSelector: null, applyFailure: null }
    ]);
  });
});

// #702: the graph's Continue that finishes a rebase GING started moving child
// branches along names the ones it moved; with no record of that start —
// after a reload, or for a rebase begun elsewhere — it says nothing.
describe("continueOperation of a rebase moving child branches", () => {
  /** The rebase of `makeChildRebaseRepo` stopped on B2 with its conflict
   *  resolved, and started by GING — so recorded — when `recorded`. */
  async function childRebaseReadyToFinish(recorded: boolean) {
    const made = makeChildRebaseRepo();
    const childRepo = toRepoPath(made.repo);
    if (recorded) {
      await beginChildRebase(simpleGit(childRepo), {
        tip: "feature-a",
        children: [{ name: "feature-b", expectedTip: made.tips.featureB }]
      });
    }
    startChildRebase(childRepo, made.todo);
    resolveAndContinue(childRepo); // past A2, on to B2
    fs.writeFileSync(path.join(childRepo, "f"), "resolved");
    git(["add", "f"], childRepo);
    return childRepo;
  }

  async function continueIn(childRepo: string) {
    const h = harness();
    await h.send({ command: "selectRepo", repo: childRepo });
    h.calls.length = 0;
    await h.send({ command: "continueOperation", repo: childRepo } as RequestMessage);
    return h;
  }

  it("names the child branches a rebase GING started moved", async () => {
    const childRepo = await childRebaseReadyToFinish(true);
    try {
      const h = await continueIn(childRepo);

      expect(h.posted).toEqual([{ command: "continueOperation", status: null }]);
      expect(h.calls.filter(([call]) => call === "showInformation")).toEqual([
        ["showInformation", "rebase.children.moved|feature-b"]
      ]);
    } finally {
      rmrf(childRepo);
    }
  });

  it("says nothing for a rebase GING has no record of", async () => {
    const childRepo = await childRebaseReadyToFinish(false);
    try {
      const h = await continueIn(childRepo);

      expect(h.posted).toEqual([{ command: "continueOperation", status: null }]);
      expect(h.calls.filter(([call]) => call === "showInformation")).toEqual([]);
    } finally {
      rmrf(childRepo);
    }
  });
});

// The graph's two fetches arrive through the bridge, whose `mutatesRepo`
// handler mutes the watcher and reports the mutation; the hook the service's
// other callers run inside would nest a second mute in the first, and the
// watcher's mute is a flag, not a count.
// The merge editor's read and save (#703): what each answers over the
// channel, in the encoding the host says applies to the repo.
describe("merge editor", () => {
  let conflicted: string;
  beforeEach(() => {
    conflicted = toRepoPath(makeMergeConflict(["m"]));
  });
  afterEach(() => rmrf(conflicted));

  /** A harness whose encoding is latin1, saying which repo it was asked for. */
  function latin1() {
    const asked: string[] = [];
    const h = harness({
      fileCodec: (asking) => {
        asked.push(asking);
        return fileCodec("latin1");
      }
    });
    return { h, asked };
  }

  it("answers conflictSides with the file's sides, read in the repo's encoding", async () => {
    const { h, asked } = latin1();
    await h.send({ command: "selectRepo", repo: conflicted });
    h.posted.length = 0;

    await h.send({ command: "conflictSides", repo: conflicted, filePath: "m" });

    expect(h.posted).toEqual([
      {
        command: "conflictSides",
        filePath: "m",
        result: expect.objectContaining({
          mergeable: true,
          stages: {
            base: rev(conflicted, ":1:m"),
            ours: rev(conflicted, ":2:m"),
            theirs: rev(conflicted, ":3:m")
          },
          ours: "main\n",
          theirs: "side\n"
        })
      }
    ]);
    expect(asked).toEqual([conflicted]);
  });

  it("answers conflictSides with a null result when git cannot be asked", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.posted.length = 0;
    // The repository is gone from under the client.
    rmrf(path.join(repo, ".git"));

    await h.send({ command: "conflictSides", repo, filePath: "f" });

    expect(h.posted).toEqual([{ command: "conflictSides", filePath: "f", result: null }]);
  });

  it("saves a merge result in the repo's encoding and marks the file resolved", async () => {
    const { h, asked } = latin1();
    await h.send({ command: "selectRepo", repo: conflicted });
    h.posted.length = 0;

    await h.send({
      command: "saveMergeResult",
      repo: conflicted,
      filePath: "m",
      text: "caf\u00e9\n",
      expectedStages: {
        base: rev(conflicted, ":1:m"),
        ours: rev(conflicted, ":2:m"),
        theirs: rev(conflicted, ":3:m")
      }
    });

    expect(h.posted).toEqual([
      { command: "saveMergeResult", status: null, saveMergeFailure: null }
    ]);
    expect(asked).toEqual([conflicted]);
    expect(fs.readFileSync(path.join(conflicted, "m"))).toEqual(
      Buffer.from("caf\u00e9\n", "latin1")
    );
    expect(
      cp
        .execFileSync("git", ["diff", "--name-only", "--diff-filter=U"], { cwd: conflicted })
        .toString()
    ).toBe("");
  });

  it("says why a save was refused", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo: conflicted });
    h.posted.length = 0;
    const before = fs.readFileSync(path.join(conflicted, "m"), "utf8");

    await h.send({
      command: "saveMergeResult",
      repo: conflicted,
      filePath: "m",
      text: "resolved\n",
      expectedStages: { base: null, ours: HASH, theirs: HASH }
    });

    expect(h.posted).toEqual([
      { command: "saveMergeResult", status: expect.any(String), saveMergeFailure: "stagesChanged" }
    ]);
    expect(fs.readFileSync(path.join(conflicted, "m"), "utf8")).toBe(before);
  });
});

describe("fetch", () => {
  it("fetches inside the bridge's mute, not the service's hook", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    await h.send({ command: "fetch", repo });
    expect(h.calls).toEqual([["mute"], ["unmute"], ["repoMutated"]]);
    expect(h.posted).toEqual([{ command: "fetch", status: null }]);
  });

  it("answers a failure with git's error as the webview's status", async () => {
    git(["remote", "add", "origin", path.join(repo, "no-such-remote")], repo);
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    await h.send({ command: "fetch", repo });
    expect(h.calls).toEqual([["mute"], ["unmute"], ["repoMutated"]]);
    expect(h.posted).toEqual([{ command: "fetch", status: expect.stringMatching(/\S/) }]);
  });

  it("fetches first for the cleanup dialog, inside the bridge's mute too", async () => {
    git(["remote", "add", "origin", path.join(repo, "no-such-remote")], repo);
    const payload = { candidates: [] };
    const h = harness({
      branchCleanup: {
        build: async (dir: string, opts: unknown) => {
          h.calls.push(["build", dir, opts]);
          return { payload, scannable: [] };
        }
      } as never
    });
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    await h.send({ command: "branchCleanupOpen", repo, token: 7, fetch: true } as RequestMessage);
    // A failed fetch is a flag on the answer: the pre-fetch list still comes.
    expect(h.calls).toEqual([
      ["mute"],
      ["build", repo, { hard: true }],
      ["unmute"],
      ["repoMutated"]
    ]);
    expect(h.posted).toEqual([
      { command: "branchCleanupOpen", token: 7, payload, fetchFailed: true }
    ]);
  });

  it("answers a cleanup deep check that failed, which the dialog is waiting on", async () => {
    const h = harness({
      branchCleanup: {
        scan: async () => {
          throw new Error("no git");
        }
      } as never
    });
    await h.send({ command: "selectRepo", repo });
    await h
      .send({ command: "branchCleanupScan", repo, token: 8 } as RequestMessage)
      .catch(() => undefined);
    expect(h.posted).toContainEqual({
      command: "branchCleanupScan",
      token: 8,
      payload: null,
      cancelled: false
    });
  });

  it("says how far a batch deletion is before it answers", async () => {
    git(["branch", "spent"], repo);
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.posted.length = 0;
    await h.send({
      command: "deleteBranches",
      repo,
      refs: ["spent"],
      forceDelete: false,
      deleteOnRemotes: false
    });
    expect(h.posted).toEqual([
      { command: "deleteBranchesProgress", ref: "spent", state: "running" },
      { command: "deleteBranchesProgress", ref: "spent", state: "done" },
      { command: "deleteBranches", results: [expect.objectContaining({ ref: "spent" })] }
    ]);
  });
});

describe("createArchive", () => {
  it("asks where to save, offering the ref's name in the repo", async () => {
    const h = harness();
    await h.send({ command: "createArchive", repo, ref: "feat/x y" });
    expect(h.calls).toContainEqual([
      "pickSaveLocation",
      {
        saveLabel: "action.createArchive",
        filters: { Archives: ["zip", "tar"] },
        defaultPath: `${repo}/feat-x-y.zip`
      }
    ]);
  });

  it("counts a cancelled save as a success that writes nothing", async () => {
    const h = harness();
    await h.send({ command: "createArchive", repo, ref: "main" });
    expect(h.posted).toEqual([{ command: "createArchive", success: true }]);
  });

  it("writes the archive where the user chose", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    const out = path.join(repo, "..", `${path.basename(repo)}-out.zip`);
    h.answers.saveLocation = out;
    try {
      await h.send({ command: "createArchive", repo, ref: "main" });
      expect(h.posted).toEqual([{ command: "createArchive", success: true }]);
      expect(fs.existsSync(out)).toBe(true);
    } finally {
      fs.rmSync(out, { force: true });
    }
  });
});

describe("exportPatch", () => {
  it("asks where to save, offering the short hash in the repo", async () => {
    const h = harness();
    await h.send({ command: "exportPatch", repo, commitHash: HASH });
    expect(h.calls).toContainEqual([
      "pickSaveLocation",
      {
        saveLabel: "action.exportPatch",
        filters: { Patches: ["patch"] },
        defaultPath: `${repo}/01234567.patch`
      }
    ]);
    expect(h.posted).toEqual([{ command: "exportPatch", success: true }]);
  });
});

describe("createPullRequest", () => {
  it("opens the provider's pre-filled URL", async () => {
    git(["remote", "add", "origin", "https://github.com/owner/repo.git"], repo);
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    await h.send({ command: "createPullRequest", repo, branchName: "dev", remote: "origin" });
    expect(h.calls).toEqual([
      ["openExternalUrl", "https://github.com/owner/repo/compare/dev?expand=1"]
    ]);
  });

  it("offers to configure a host with no provider, and does when asked", async () => {
    git(["remote", "add", "origin", "https://git.example.com/owner/repo.git"], repo);
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    h.answers.showError = "pullRequest.configureProvider";
    await h.send({ command: "createPullRequest", repo, branchName: "dev", remote: "origin" });
    expect(h.calls).toEqual([
      [
        "showError",
        "pullRequest.noProviderForHost|git.example.com",
        "pullRequest.configureProvider"
      ],
      ["configurePullRequestProvider", "git.example.com"]
    ]);
  });

  it("offers nothing to configure for a remote with no host", async () => {
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    await h.send({ command: "createPullRequest", repo, branchName: "dev", remote: "origin" });
    expect(h.calls).toEqual([["showError", "pullRequest.unsupported"]]);
  });
});

describe("opening things", () => {
  it("opens a terminal named after the repo's folder", async () => {
    const h = harness();
    await h.send({ command: "openTerminal", repo: "/work/my-repo/" });
    expect(h.calls).toEqual([["openTerminal", "/work/my-repo/", "GING: my-repo"]]);
  });

  it("opens an external URL, the merge editor and the SCM view as asked", async () => {
    const h = harness();
    await h.send({ command: "openExternalUrl", url: "https://example.com/" });
    await h.send({ command: "openMergeEditor", repo: "/r", filePath: "a/b.ts" });
    await h.send({ command: "openScmView" });
    expect(h.calls).toEqual([
      ["openExternalUrl", "https://example.com/"],
      ["openMergeEditor", "/r", "a/b.ts"],
      ["openScmView"]
    ]);
  });

  it("opens a working-tree file and reports it opened", async () => {
    const h = harness();
    await h.send({ command: "openFile", repo, filePath: "f", commitHash: HASH });
    expect(h.calls).toEqual([["openFile", `${repo}/f`]]);
    expect(h.posted).toEqual([{ command: "openFile", success: true }]);
  });

  it("follows a file renamed since the commit it was viewed from", async () => {
    git(["mv", "f", "g"], repo);
    git(["commit", "-m", "rename"], repo);
    const first = revParse(repo, "HEAD~1");
    const h = harness();
    await h.send({ command: "selectRepo", repo });
    h.calls.length = 0;
    await h.send({ command: "openFile", repo, filePath: "f", commitHash: first });
    expect(h.calls).toEqual([["openFile", `${repo}/g`]]);
  });

  it("diffs a revision against the working file, titled with the short hash", async () => {
    const h = harness();
    await h.send({ command: "viewDiffWithWorking", repo, filePath: "f", commitHash: HASH });
    expect(h.calls).toEqual([
      [
        "diffWithWorking",
        { repo, filePath: "f", commit: HASH },
        `${repo}/f`,
        "f (01234567diff.workingTreeSep)"
      ]
    ]);
    expect(h.posted).toEqual([{ command: "viewDiffWithWorking", success: true }]);
  });

  it("opens a file as of a revision", async () => {
    const h = harness();
    await h.send({ command: "viewFileAtRevision", repo, filePath: "f", commitHash: HASH });
    expect(h.calls).toEqual([["openFileAtRevision", { repo, filePath: "f", commit: HASH }]]);
    expect(h.posted).toEqual([{ command: "viewFileAtRevision", success: true }]);
  });

  it("reads a stash's untracked file from where the stash keeps it", async () => {
    const h = harness();
    await h.send({
      command: "viewFileAtRevision",
      repo,
      filePath: "u",
      commitHash: HASH,
      origin: "untracked"
    });
    await h.send({
      command: "viewDiffWithWorking",
      repo,
      filePath: "u",
      commitHash: HASH,
      origin: "untracked"
    });
    await h.send({
      command: "viewDiff",
      repo,
      commitHash: HASH,
      oldFilePath: "u",
      newFilePath: "u",
      type: "A",
      origin: "untracked"
    });
    expect(h.calls).toEqual([
      ["openFileAtRevision", { repo, filePath: "u", commit: `${HASH}^3` }],
      [
        "diffWithWorking",
        { repo, filePath: "u", commit: `${HASH}^3` },
        `${repo}/u`,
        "u (01234567diff.workingTreeSep)"
      ],
      [
        "openCommitDiff",
        {
          repo,
          commitHash: HASH,
          oldFilePath: "u",
          newFilePath: "u",
          type: "A",
          fromHash: undefined,
          origin: "untracked"
        }
      ]
    ]);
  });

  it("reports a failure when the opener could not open it", async () => {
    const h = harness();
    h.answers.openRejects = true;
    await h.send({ command: "viewFileAtRevision", repo, filePath: "f", commitHash: HASH });
    await h.send({ command: "openFile", repo, filePath: "f" });
    await h.send({ command: "viewDiffWithWorking", repo, filePath: "f", commitHash: HASH });
    expect(h.posted).toEqual([
      { command: "viewFileAtRevision", success: false },
      { command: "openFile", success: false },
      { command: "viewDiffWithWorking", success: false }
    ]);
  });

  it("answers a commit diff with whether the opener opened it", async () => {
    const h = harness();
    h.answers.commitDiffOpened = false;
    await h.send({
      command: "viewDiff",
      repo,
      commitHash: HASH,
      oldFilePath: "f",
      newFilePath: "f",
      type: "M"
    } as RequestMessage);
    expect(h.posted).toEqual([{ command: "viewDiff", success: false }]);
  });
});

describe("copyToClipboard", () => {
  it("reports success when the clipboard took it", async () => {
    const h = harness();
    await h.send({ command: "copyToClipboard", type: "hash", data: HASH });
    expect(h.calls).toEqual([["writeText", HASH]]);
    expect(h.posted).toEqual([{ command: "copyToClipboard", type: "hash", success: true }]);
  });

  it("reports failure when it did not", async () => {
    const h = harness();
    h.answers.clipboard = Promise.reject(new Error("denied"));
    await h.send({ command: "copyToClipboard", type: "hash", data: HASH });
    expect(h.posted).toEqual([{ command: "copyToClipboard", type: "hash", success: false }]);
  });
});

describe("persisted state", () => {
  it("saves repo state and dialog memory where they belong", async () => {
    const h = harness();
    await h.send({
      command: "saveRepoState",
      repo: "/a",
      state: { columnWidths: [1] }
    } as RequestMessage);
    await h.send({ command: "saveDialogMemory", dialogKey: "k", values: { x: "1" } });
    expect(h.calls).toEqual([
      ["setRepoState", "/a", { columnWidths: [1] }],
      ["saveDialogMemory", "k", { x: "1" }]
    ]);
  });
});

describe("reportError", () => {
  it("logs the failure, notifies, and reveals the log when asked", async () => {
    const h = harness();
    h.answers.showError = "error.showLog";
    await h.send({
      command: "reportError",
      report: { origin: "uncaught", command: null, message: "boom", stack: null }
    });
    // The notification's answer arrives after the handler returns.
    await vi.waitFor(() => expect(h.calls).toContainEqual(["reveal"]));
    expect(h.calls).toEqual([
      ["logError", "webview uncaught: boom"],
      ["showError", "error.webviewFailed", "error.showLog"],
      ["reveal"]
    ]);
  });
});

function revParse(cwd: string, revision: string): string {
  return cp.execFileSync("git", ["rev-parse", revision], { cwd }).toString().trim();
}
