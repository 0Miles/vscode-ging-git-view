import { afterEach, describe, expect, it, vi } from "vitest";

import { createBranchFacts, createGitSnapshotReader } from "@ging/core/extension/branchFacts";
import { createBranchFilterStore } from "@ging/core/extension/branchFilterStore";
import { createRepoGitClients } from "@ging/core/extension/repoGitClients";
import { createBranchesView } from "@ging/vscode/extension/branchesView";

import { git, makeRepo, rmrf, toRepoPath } from "@ging/core/tests/helpers";

type Provider = {
  onDidChangeTreeData: (listener: () => void) => unknown;
  getChildren: (element?: unknown) => { node: { type: string; branch?: string } }[];
};

/** The tree data provider the view handed VS Code. */
const tree = vi.hoisted(() => ({ provider: null as Provider | null }));

vi.mock("vscode", () => {
  class EventEmitter {
    private listeners: ((e: unknown) => void)[] = [];
    event = (listener: (e: unknown) => void) => {
      this.listeners.push(listener);
      return { dispose: () => {} };
    };
    fire(e?: unknown) {
      this.listeners.forEach((l) => l(e));
    }
    dispose() {}
  }
  class TreeItem {
    constructor(
      public label: string,
      public collapsibleState: number
    ) {}
  }
  class ThemeIcon {
    static Folder = { id: "folder" };
    constructor(public id: string) {}
  }
  class ThemeColor {
    constructor(public id: string) {}
  }
  return {
    EventEmitter,
    TreeItem,
    ThemeIcon,
    ThemeColor,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { from: (parts: unknown) => parts, file: (fsPath: string) => ({ fsPath }) },
    l10n: { t: (key: string) => key },
    commands: { executeCommand: async () => undefined },
    window: {
      createTreeView: (_id: string, opts: { treeDataProvider: Provider }) => {
        tree.provider = opts.treeDataProvider;
        return {
          onDidChangeSelection: () => ({ dispose: () => {} }),
          selection: [],
          reveal: async () => {},
          dispose: () => {}
        };
      },
      registerFileDecorationProvider: () => ({ dispose: () => {} })
    }
  };
});

const made: string[] = [];

/** A read that lands a while after it began. */
const landLate = () => new Promise<void>((resolve) => setTimeout(resolve, 300));
afterEach(() => {
  made.splice(0).forEach(rmrf);
});

/** The graph's watch of the repository: since when (`performance.now()`),
 *  or none. */
type Watch = { since: number | null };

/** The Branches view on a real repository with branches `gone` and `kept`,
 *  its tree built; and how many times it read the repository's branches.
 *  `onRead` is told of each read as it begins, which waits on what it
 *  returns. */
async function viewOn(watch: Watch, onRead: () => Promise<void> | void = () => {}) {
  const repo = toRepoPath(makeRepo());
  made.push(repo);
  git(["branch", "gone"], repo);
  git(["branch", "kept"], repo);
  const read = createGitSnapshotReader({
    gitClientFor: createRepoGitClients({ gitPath: () => "git" }).gitClientFor,
    gitPath: () => "git"
  });
  let reads = 0;
  const filterStore = createBranchFilterStore();
  const branchFacts = createBranchFacts({
    readSnapshot: async (r, showRemote) => {
      reads++;
      await onRead();
      return read(r, showRemote);
    },
    filterStore,
    resolveShowRemote: () => false,
    resolveExemptPatterns: () => [],
    resolveInactiveThresholdDays: () => 0,
    resolveShowSpecificBranches: () => [],
    resolveShowCurrentBranchByDefault: () => false,
    nowMs: () => Date.now()
  });
  const view = createBranchesView({
    branchFacts,
    filterStore,
    resolveShowRemote: () => false,
    resolveShowInactive: () => true,
    resolveShowMerged: () => true,
    resolveExemptPatterns: () => [],
    worktreeIcon: { light: {} as never, dark: {} as never },
    watchedSince: async (r) => (r === repo ? watch.since : null)
  });
  const provider = tree.provider!;
  const built = new Promise<void>((resolve) => provider.onDidChangeTreeData(() => resolve()));
  view.setActiveRepo(repo);
  await built;
  const leaves = (items: ReturnType<Provider["getChildren"]>): typeof items =>
    items.flatMap((item) =>
      item.node.type === "leaf" ? [item] : leaves(provider.getChildren(item))
    );
  const leaf = (branch: string) =>
    leaves(provider.getChildren()).find((i) => i.node.branch === branch)!;
  return { repo, view, leaf, reads: () => reads };
}

describe("the Branches view's batch targets (#625)", () => {
  it("are planned on the branches as they are now when nothing watches the repository", async () => {
    const s = await viewOn({ since: null });
    const selection = [s.leaf("gone"), s.leaf("kept")];
    // Deleted outside GING, with the graph closed or hidden: nothing redrew the
    // tree, which still lists it.
    git(["branch", "-D", "gone"], s.repo);

    const resolved = await s.view.actionTargetsForSelection(selection, "delete");
    expect(resolved).toEqual({ repo: s.repo, targets: ["kept"], skipped: [] });
  });

  it("are planned on a tree built after the batch began, though another reload overtook its read (review F1)", async () => {
    // The batch's own read is overtaken by another, begun while it reads and
    // landing after it: the auto-fetch's refresh, or the user's.
    const race = { armed: false, overtaken: false };
    const s = await viewOn({ since: null }, () => {
      if (!race.armed) return;
      if (race.overtaken) return landLate();
      race.overtaken = true;
      s.view.refresh({ hard: true });
    });
    const selection = [s.leaf("gone"), s.leaf("kept")];
    git(["branch", "-D", "gone"], s.repo);
    race.armed = true;

    const resolved = await s.view.actionTargetsForSelection(selection, "delete");
    expect(resolved).toEqual({ repo: s.repo, targets: ["kept"], skipped: [] });
  });

  it("are planned on the branches as they are now once the graph is shown again after a change made while hidden (review F2)", async () => {
    const watch: Watch = { since: performance.now() };
    const s = await viewOn(watch);
    const selection = [s.leaf("gone"), s.leaf("kept")];
    // Hidden: its watcher stopped. Deleted outside GING meanwhile.
    watch.since = null;
    git(["branch", "-D", "gone"], s.repo);
    // Shown again: watched anew, but the new watch heard nothing of it.
    watch.since = performance.now();

    const resolved = await s.view.actionTargetsForSelection(selection, "delete");
    expect(resolved).toEqual({ repo: s.repo, targets: ["kept"], skipped: [] });
  });

  it("read nothing more when the graph's watcher has watched the repository since before the tree was read", async () => {
    const s = await viewOn({ since: performance.now() });
    const selection = [s.leaf("gone"), s.leaf("kept")];
    const before = s.reads();

    const resolved = await s.view.actionTargetsForSelection(selection, "delete");
    expect(resolved).toEqual({ repo: s.repo, targets: ["gone", "kept"], skipped: [] });
    expect(s.reads()).toBe(before);
  });
});
