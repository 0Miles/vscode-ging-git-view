import * as fs from "node:fs";
import * as path from "node:path";

import { afterAll, beforeAll, describe, expect, it, TestContext, vi } from "vitest";

import { Realpath } from "@ging/core/backend/utils/repoMatch";
import { ExtensionState } from "@ging/core/extensionState";
import { GitRepoSet } from "@ging/shared/types";
import { Config } from "@ging/vscode/config";
import { createBuiltinRepoMirror } from "@ging/vscode/extension/builtinRepoMirror";
import { createRepoManager } from "@ging/vscode/extension/repoManager";
import { createRepoSearch } from "@ging/vscode/extension/workspaceSearch";
import { createRepoWatcher } from "@ging/vscode/extension/workspaceWatcher";
import { StatusBarItem } from "@ging/vscode/statusBarItem";

import {
  git,
  makeRepo,
  makeTempDir,
  rmrf,
  shortPathOf,
  toRepoPath
} from "@ging/core/tests/helpers";

// Every way a repository joins the known set goes through one check, so a
// second spelling of a repository already known is never added (#521): the
// built-in git mirror, the workspace search, and the workspace watcher's new
// folders and workspace folder changes. Real repositories on disk, since only
// the OS can tell two spellings apart; `vscode` itself is not needed.
vi.mock("vscode", () => ({ workspace: {} }));

type FolderChangeEvent = {
  added: { uri: { fsPath: string } }[];
  removed: { uri: { fsPath: string } }[];
};

/** The manager the extension builds, over an in-memory store; `realpath`
 *  replaces the one its spelling checks resolve repositories with. */
function makeManager(realpath?: Realpath) {
  const store = { repos: {} as GitRepoSet };
  const extensionState = {
    getRepos: () => store.repos,
    saveRepos: (r: GitRepoSet) => {
      store.repos = r;
    }
  };
  const config = { gitPath: () => "git", maxDepthOfRepoSearch: () => 0 };
  const manager = createRepoManager(
    extensionState as unknown as ExtensionState,
    { setNumRepos: () => {} } as unknown as StatusBarItem,
    config as unknown as Config,
    realpath
  );
  return { manager, config: config as unknown as Config, known: () => Object.keys(store.repos) };
}

const folder = (fsPath: string) => ({ uri: { fsPath } });

/** A watcher over the workspace `folders`, whose events the test fires and
 *  then flushes. */
function makeWatcher(
  { manager, config }: ReturnType<typeof makeManager>,
  restoreOpenRepos: () => Promise<boolean> = async () => false,
  folders = ["/ws"]
) {
  type Handler = (uri: { fsPath: string }) => void;
  const created: Handler[] = [];
  const changed: Handler[] = [];
  const deleted: Handler[] = [];
  let folderChange: ((e: FolderChangeEvent) => void) | null = null;
  const workspace = {
    workspaceFolders: folders.map(folder),
    createFileSystemWatcher: () => ({
      onDidCreate: (h: Handler) => created.push(h),
      onDidChange: (h: Handler) => changed.push(h),
      onDidDelete: (h: Handler) => deleted.push(h),
      dispose: () => {}
    }),
    onDidChangeWorkspaceFolders: (h: (e: FolderChangeEvent) => void) => {
      folderChange = h;
      return { dispose: () => {} };
    }
  };
  const watcher = createRepoWatcher(
    manager,
    config,
    createRepoSearch(manager, config),
    restoreOpenRepos,
    workspace as unknown as Parameters<typeof createRepoWatcher>[4],
    60_000 // never fires: the batches run when the test flushes them
  );
  watcher.startWatching();
  return {
    watcher,
    create: (fsPath: string) => created[0]({ fsPath }),
    change: (fsPath: string) => changed[0]({ fsPath }),
    delete: (fsPath: string) => deleted[0]({ fsPath }),
    addFolder: (fsPath: string) => folderChange!({ added: [folder(fsPath)], removed: [] }),
    removeFolder: (fsPath: string) => folderChange!({ added: [], removed: [folder(fsPath)] })
  };
}

let parent: string;
let repo: string;
let link: string;

beforeAll(() => {
  parent = makeTempDir("ging known spellings ");
  const made = makeRepo();
  repo = path.join(parent, "repo");
  fs.renameSync(made, repo);
  link = path.join(parent, "link");
  fs.symlinkSync(repo, link, "junction");
});

afterAll(() => {
  if (parent) rmrf(parent);
});

/** The second spellings of `repo` (spelled A): a link to it, and on Windows
 *  the same path in another letter case or with 8.3 short names (the parent's
 *  name is too long for 8.3). Each says why it cannot be made here, if so. */
const spellings: { name: string; of: () => string; cannot: () => string | null }[] = [
  { name: "a junction or symlink", of: () => toRepoPath(link), cannot: () => null },
  {
    name: "another letter case",
    of: () => toRepoPath(repo).toUpperCase(),
    cannot: () =>
      process.platform === "win32" ? null : "paths differing in case are different paths"
  },
  {
    name: "a Windows 8.3 short name",
    of: () => toRepoPath(path.join(shortPathOf(parent), "repo")),
    cannot: () => {
      if (process.platform !== "win32") return "8.3 short names exist only on Windows";
      return shortPathOf(parent).toLowerCase() === parent.toLowerCase()
        ? "this volume generates no 8.3 short names"
        : null;
    }
  }
];

describe.each(spellings)("a repo known as spelled A, then reached through $name", (spelling) => {
  const a = () => toRepoPath(repo);
  /** Skips the test, saying why, where this spelling cannot be made. */
  const needSpelling = (ctx: TestContext) => {
    const reason = spelling.cannot();
    if (reason !== null) ctx.skip(reason);
  };

  it("is not added again by the built-in git mirror", (ctx) => {
    needSpelling(ctx);
    const managed = makeManager();
    const open = { paths: [a()] };
    const mirror = createBuiltinRepoMirror(managed.manager, () => open.paths);
    mirror.mirror();
    open.paths = [a(), spelling.of()];
    mirror.mirror();

    expect(managed.known()).toEqual([a()]);
  });

  it("is not added again by the workspace search", async (ctx) => {
    needSpelling(ctx);
    const managed = makeManager();
    const search = createRepoSearch(managed.manager, managed.config);
    expect(await search.searchDirectoryForRepos(a(), 0)).toBe(true);

    expect(await search.searchDirectoryForRepos(spelling.of(), 0)).toBe(false);
    expect(managed.known()).toEqual([a()]);
  });

  it("is not added again by the workspace watcher's new folders", async (ctx) => {
    needSpelling(ctx);
    const managed = makeManager();
    const { watcher, create } = makeWatcher(managed);
    create(a());
    await watcher.flushPending();
    create(spelling.of());
    await watcher.flushPending();
    watcher.dispose();

    expect(managed.known()).toEqual([a()]);
  });

  it("is not added again by a workspace folder change", async (ctx) => {
    needSpelling(ctx);
    const managed = makeManager();
    const { watcher, addFolder } = makeWatcher(managed);
    addFolder(a());
    await watcher.flushPending();
    addFolder(spelling.of());
    await watcher.flushPending();
    watcher.dispose();

    expect(managed.known()).toEqual([a()]);
  });
});

describe("repoManager.addRepo", () => {
  it("reports whether it added the repo", () => {
    const { manager, known } = makeManager();

    expect(manager.addRepo(toRepoPath(repo))).toBe(true);
    expect(manager.addRepo(toRepoPath(link))).toBe(false);
    expect(manager.addRepo(toRepoPath(repo))).toBe(false);
    expect(known()).toEqual([toRepoPath(repo)]);
  });

  it("leaves the state of a repo already known as it is", () => {
    const { manager } = makeManager();
    manager.addRepo(toRepoPath(repo));
    manager.setRepoState(toRepoPath(repo), { columnWidths: [1, 2] });
    manager.addRepo(toRepoPath(repo));

    expect(manager.getRepos()[toRepoPath(repo)]).toEqual({ columnWidths: [1, 2] });
  });
});

// The built-in git extension can open many repositories at once: the mirror
// checks them in one pass, each new one and each known one resolved once (#622).
describe("built-in git mirror adding many repos at once", () => {
  it("resolves at most one path per new repo and per known repo", () => {
    const calls: string[] = [];
    const managed = makeManager((p) => {
      calls.push(p);
      return p;
    });
    const open = Array.from({ length: 200 }, (_, i) => `/mirrored/repo${i}`);
    createBuiltinRepoMirror(managed.manager, () => open).mirror();

    expect(managed.known()).toEqual(open);
    expect(calls.length).toBeLessThanOrEqual(400);
  });
});

// A repo the workspace watcher removes is put back while the built-in git
// extension still has it open, without waiting for that extension to report a
// change (#521).
describe("workspace watcher removing a repo the built-in git has open", () => {
  it("puts it back once a workspace folder holding it is removed", async () => {
    const managed = makeManager();
    const mirror = createBuiltinRepoMirror(managed.manager, () => [toRepoPath(repo)]);
    mirror.mirror();
    const { watcher, removeFolder } = makeWatcher(managed, mirror.restore, [toRepoPath(parent)]);
    removeFolder(toRepoPath(parent));
    await watcher.flushPending();
    watcher.dispose();

    expect(managed.known()).toEqual([toRepoPath(repo)]);
  });

  it("puts it back after a delete event for it", async () => {
    const managed = makeManager();
    const mirror = createBuiltinRepoMirror(managed.manager, () => [toRepoPath(repo)]);
    mirror.mirror();
    const watched = makeWatcher(managed, mirror.restore, [toRepoPath(parent)]);
    watched.delete(toRepoPath(repo));
    await watched.watcher.flushPending();
    watched.watcher.dispose();

    expect(managed.known()).toEqual([toRepoPath(repo)]);
  });

  it("puts it back under the spelling built-in git has open, once the known one is gone", async () => {
    const managed = makeManager();
    const goneLink = path.join(parent, "gone-link");
    fs.symlinkSync(repo, goneLink, "junction");
    expect(managed.manager.addRepo(toRepoPath(goneLink))).toBe(true);
    fs.unlinkSync(goneLink); // the link only, not the repo it points to
    const mirror = createBuiltinRepoMirror(managed.manager, () => [toRepoPath(repo)]);
    const watched = makeWatcher(managed, mirror.restore, [toRepoPath(parent)]);
    watched.change(toRepoPath(goneLink));
    await watched.watcher.flushPending();
    watched.watcher.dispose();

    expect(managed.known()).toEqual([toRepoPath(repo)]);
  });

  it("does not put back a folder that is no longer a repository", async () => {
    // As after `rm -rf <repo>/.git`, before built-in git closes it: a `.git`
    // there when the mirror added it, gone since.
    const managed = makeManager();
    const former = path.join(parent, "former-repo");
    fs.mkdirSync(path.join(former, ".git"), { recursive: true });
    const mirror = createBuiltinRepoMirror(managed.manager, () => [toRepoPath(former)]);
    mirror.mirror();
    expect(managed.known()).toEqual([toRepoPath(former)]);
    // The mirror's look for a `.git` answers on the threadpool, later than
    // `mirror()` returns: answered with the `.git` still there before it goes,
    // or it may see none and take the folder for a working tree whose Git
    // folder is elsewhere (#623). `restore` waits on that look; nothing to
    // put back yet.
    expect(await mirror.restore()).toBe(false);
    rmrf(path.join(former, ".git"));
    const watched = makeWatcher(managed, mirror.restore, [toRepoPath(parent)]);
    watched.delete(toRepoPath(former));
    await watched.watcher.flushPending();
    watched.watcher.dispose();

    expect(managed.known()).toEqual([]);
  });

  it("puts back a working tree with no .git of its own, its Git folder elsewhere (core.worktree, #623)", async () => {
    // A repository whose `core.worktree` names a folder elsewhere: built-in
    // git has that folder open, with no `.git` in it.
    const managed = makeManager();
    const gitHome = makeRepo();
    const tree = path.join(parent, "tree-elsewhere");
    fs.mkdirSync(tree);
    try {
      git(["config", "core.worktree", toRepoPath(tree)], gitHome);
      const mirror = createBuiltinRepoMirror(managed.manager, () => [toRepoPath(tree)]);
      mirror.mirror();
      expect(managed.known()).toEqual([toRepoPath(tree)]);
      const watched = makeWatcher(managed, mirror.restore, [toRepoPath(parent)]);
      watched.delete(toRepoPath(tree));
      await watched.watcher.flushPending();
      watched.watcher.dispose();

      expect(managed.known()).toEqual([toRepoPath(tree)]);
    } finally {
      rmrf(gitHome);
    }
  });

  it("puts back a working tree with no .git of its own that was known before built-in git opened it (#623 review F1)", async () => {
    // Known already, from the set kept across sessions: the mirror adds
    // nothing, but still sees it open with no `.git`.
    const managed = makeManager();
    const gitHome = makeRepo();
    const tree = path.join(parent, "tree-elsewhere-known");
    fs.mkdirSync(tree);
    try {
      git(["config", "core.worktree", toRepoPath(tree)], gitHome);
      expect(managed.manager.addRepo(toRepoPath(tree))).toBe(true);
      const mirror = createBuiltinRepoMirror(managed.manager, () => [toRepoPath(tree)]);
      mirror.mirror();
      const watched = makeWatcher(managed, mirror.restore, [toRepoPath(parent)]);
      watched.delete(toRepoPath(tree));
      await watched.watcher.flushPending();
      watched.watcher.dispose();

      expect(managed.known()).toEqual([toRepoPath(tree)]);
    } finally {
      rmrf(gitHome);
    }
  });

  it("does not put back a working tree with no .git of its own once its folder is gone (#623)", async () => {
    const managed = makeManager();
    const gitHome = makeRepo();
    const tree = path.join(parent, "tree-elsewhere-gone");
    fs.mkdirSync(tree);
    try {
      git(["config", "core.worktree", toRepoPath(tree)], gitHome);
      const mirror = createBuiltinRepoMirror(managed.manager, () => [toRepoPath(tree)]);
      mirror.mirror();
      expect(managed.known()).toEqual([toRepoPath(tree)]);
      rmrf(tree);
      const watched = makeWatcher(managed, mirror.restore, [toRepoPath(parent)]);
      watched.delete(toRepoPath(tree));
      await watched.watcher.flushPending();
      watched.watcher.dispose();

      expect(managed.known()).toEqual([]);
    } finally {
      rmrf(gitHome);
    }
  });

  it("does not put back one that is gone from the disk", async () => {
    const managed = makeManager();
    const gone = toRepoPath(path.join(parent, "gone"));
    const mirror = createBuiltinRepoMirror(managed.manager, () => [gone]);
    mirror.mirror();
    expect(managed.known()).toEqual([gone]);
    const { watcher, removeFolder } = makeWatcher(managed, mirror.restore, [gone]);
    removeFolder(gone);
    await watcher.flushPending();
    watcher.dispose();

    expect(managed.known()).toEqual([]);
  });
});
