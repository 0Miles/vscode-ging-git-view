import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";

import { Config } from "@ging/vscode/config";
import { RepoManager } from "@ging/vscode/extension/repoManager";
import { RepoSearch } from "@ging/vscode/extension/workspaceSearch";
import { createRepoWatcher } from "@ging/vscode/extension/workspaceWatcher";

import { rmrf, toRepoPath } from "@ging/core/tests/helpers";

/** `mkdtempSync` takes a prefix, not an `XXXXXX` template, and "/tmp" only
 *  exists on POSIX — go through `os.tmpdir()` so this works on Windows too. */
function makeTmpDir(): string {
  return fs.mkdtempSync(os.tmpdir() + "/ngg-watcher-test-");
}

type StubUri = { fsPath: string };
type StubFolder = { uri: StubUri };
type FolderChangeEvent = { added: StubFolder[]; removed: StubFolder[] };

// Minimal stub for vscode.Uri — only fsPath is needed by getPathFromUri
function makeUri(fsPath: string): StubUri {
  return { fsPath };
}

// Minimal stub for vscode.WorkspaceFolder
function makeFolder(fsPath: string): StubFolder {
  return { uri: makeUri(fsPath) };
}

/** A debounce no test outlives, so a batch only runs when the test flushes it:
 *  what an assertion sees is what `flushPending` delivered, never a timer that
 *  happened to fire in time. That is also what makes the negative assertions
 *  ("searched once", "never searched") mean something — once the flush returns
 *  nothing is left queued that could still call in later (#286). */
const DEBOUNCE_NEVER_FIRES_MS = 60_000;

function makeStubs(initialFolders: string[] = [], debounceDelay = DEBOUNCE_NEVER_FIRES_MS) {
  const searched: string[] = [];
  const removed: string[] = [];
  let sendCount = 0;
  let onSearch: ((path: string) => void) | null = null;

  const repoSearch = {
    searchDirectoryForRepos: async (path: string, _depth: number) => {
      searched.push(path);
      onSearch?.(path);
      return true;
    }
  };

  const repoManager = {
    removeReposWithinFolder: (path: string) => {
      removed.push(path);
      return true;
    },
    sendRepos: () => {
      sendCount++;
    }
  };

  const config = { maxDepthOfRepoSearch: () => 2 };

  // Capture watcher handles and folder-change handler so tests can fire events
  type WatcherHandle = {
    pattern: string;
    fireCreate: (uri: StubUri) => void;
    fireChange: (uri: StubUri) => void;
    fireDelete: (uri: StubUri) => void;
    disposed: boolean;
  };
  const watcherHandles: WatcherHandle[] = [];
  let folderChangeCallback: ((e: FolderChangeEvent) => void) | null = null;

  const workspace = {
    workspaceFolders: initialFolders.map(makeFolder),
    createFileSystemWatcher(pattern: string) {
      const handle: WatcherHandle = {
        pattern,
        fireCreate: () => {},
        fireChange: () => {},
        fireDelete: () => {},
        disposed: false
      };
      watcherHandles.push(handle);
      return {
        onDidCreate: (h: (uri: StubUri) => void) => {
          handle.fireCreate = h;
          return { dispose: () => {} };
        },
        onDidChange: (h: (uri: StubUri) => void) => {
          handle.fireChange = h;
          return { dispose: () => {} };
        },
        onDidDelete: (h: (uri: StubUri) => void) => {
          handle.fireDelete = h;
          return { dispose: () => {} };
        },
        dispose: () => {
          handle.disposed = true;
        }
      };
    },
    onDidChangeWorkspaceFolders(h: (e: FolderChangeEvent) => void) {
      folderChangeCallback = h;
      return { dispose: () => {} };
    }
  };

  const watcher = createRepoWatcher(
    repoManager as unknown as RepoManager,
    config as unknown as Config,
    repoSearch as unknown as RepoSearch,
    async () => false,
    workspace as unknown as Parameters<typeof createRepoWatcher>[4],
    debounceDelay
  );

  const fireFolderChange = (e: FolderChangeEvent) => folderChangeCallback!(e);

  return {
    watcher,
    watcherHandles,
    fireFolderChange,
    searched,
    removed,
    getSendCount: () => sendCount,
    /** The path of the next repo search, whatever starts it. */
    nextSearch: () =>
      new Promise<string>((resolve) => {
        onSearch = resolve;
      })
  };
}

suite("workspaceWatcher / startWatching", () => {
  test("creates a file watcher for each existing workspace folder", () => {
    const { watcher, watcherHandles } = makeStubs(["/ws/a", "/ws/b"]);
    watcher.startWatching();
    assert.strictEqual(watcherHandles.length, 2);
    assert.ok(watcherHandles.some((h) => h.pattern === "/ws/a/**"));
    assert.ok(watcherHandles.some((h) => h.pattern === "/ws/b/**"));
    watcher.dispose();
  });

  test("does nothing when there are no workspace folders", () => {
    const { watcher, watcherHandles } = makeStubs([]);
    watcher.startWatching();
    assert.strictEqual(watcherHandles.length, 0);
    watcher.dispose();
  });
});

suite("workspaceWatcher / dispose", () => {
  test("disposes all active file watchers", () => {
    const { watcher, watcherHandles } = makeStubs(["/ws/a", "/ws/b"]);
    watcher.startWatching();
    watcher.dispose();
    assert.ok(watcherHandles.every((h) => h.disposed));
  });

  test("drops batches still waiting out their debounce", async () => {
    const tmp = makeTmpDir();
    try {
      const { watcher, watcherHandles, searched, removed, getSendCount } = makeStubs(["/ws/a"]);
      watcher.startWatching();
      // A directory that exists, and a path that does not: either batch would
      // reach the repo manager if it ran.
      watcherHandles[0].fireCreate(makeUri(tmp));
      watcherHandles[0].fireChange(makeUri(os.tmpdir() + "/ngg-does-not-exist-xyz"));
      watcher.dispose();
      // flushPending would run any batch still waiting, so this shows none is —
      // no wait for the debounce needed.
      await watcher.flushPending();
      assert.deepStrictEqual(searched, []);
      assert.deepStrictEqual(removed, []);
      assert.strictEqual(getSendCount(), 0);
    } finally {
      rmrf(tmp);
    }
  });
});

suite("workspaceWatcher / onWatcherDelete", () => {
  test("calls removeReposWithinFolder and sendRepos on delete", () => {
    const { watcher, watcherHandles, removed, getSendCount } = makeStubs(["/ws/a"]);
    watcher.startWatching();
    watcherHandles[0].fireDelete(makeUri("/ws/a/subdir"));
    assert.deepStrictEqual(removed, ["/ws/a/subdir"]);
    assert.strictEqual(getSendCount(), 1);
    watcher.dispose();
  });

  test("ignores paths inside .git/", () => {
    const { watcher, watcherHandles, removed } = makeStubs(["/ws/a"]);
    watcher.startWatching();
    watcherHandles[0].fireDelete(makeUri("/ws/a/.git/refs"));
    assert.deepStrictEqual(removed, []);
    watcher.dispose();
  });

  test("strips /.git suffix before calling removeReposWithinFolder", () => {
    const { watcher, watcherHandles, removed } = makeStubs(["/ws/a"]);
    watcher.startWatching();
    watcherHandles[0].fireDelete(makeUri("/ws/a/project/.git"));
    assert.deepStrictEqual(removed, ["/ws/a/project"]);
    watcher.dispose();
  });
});

suite("workspaceWatcher / onWatcherCreate (debounced)", () => {
  test("runs the batch once the debounce fires, without a flush", async () => {
    // Every other test drives batches through flushPending; this is the one
    // that lets the timer start a batch on its own, as it does in production.
    const tmp = makeTmpDir();
    try {
      const { watcher, watcherHandles, nextSearch } = makeStubs(["/ws/a"], 0);
      watcher.startWatching();
      const searched = nextSearch();
      watcherHandles[0].fireCreate(makeUri(tmp));
      assert.strictEqual(await searched, toRepoPath(tmp));
      await watcher.flushPending();
      watcher.dispose();
    } finally {
      rmrf(tmp);
    }
  });

  test("triggers searchDirectoryForRepos for a new directory", async () => {
    const tmp = makeTmpDir();
    try {
      const { watcher, watcherHandles, searched } = makeStubs(["/ws/a"]);
      watcher.startWatching();
      watcherHandles[0].fireCreate(makeUri(tmp));
      await watcher.flushPending();
      // getPathFromUri normalises "\" to "/", so compare against the normalised path.
      assert.ok(searched.includes(toRepoPath(tmp)));
      watcher.dispose();
    } finally {
      rmrf(tmp);
    }
  });

  test("deduplicates paths fired in the same debounce window", async () => {
    const tmp = makeTmpDir();
    try {
      const { watcher, watcherHandles, searched } = makeStubs(["/ws/a"]);
      watcher.startWatching();
      watcherHandles[0].fireCreate(makeUri(tmp));
      watcherHandles[0].fireCreate(makeUri(tmp));
      watcherHandles[0].fireCreate(makeUri(tmp));
      await watcher.flushPending();
      assert.strictEqual(
        searched.filter((p) => p === toRepoPath(tmp)).length,
        1,
        "same path should only be searched once"
      );
      watcher.dispose();
    } finally {
      rmrf(tmp);
    }
  });

  test("ignores paths inside .git/", async () => {
    const { watcher, watcherHandles, searched } = makeStubs(["/ws/a"]);
    watcher.startWatching();
    watcherHandles[0].fireCreate(makeUri("/ws/a/.git/objects"));
    await watcher.flushPending();
    assert.deepStrictEqual(searched, []);
    watcher.dispose();
  });

  test("strips /.git suffix before searching", async () => {
    const tmp = makeTmpDir();
    try {
      const { watcher, watcherHandles, searched } = makeStubs(["/ws/a"]);
      watcher.startWatching();
      watcherHandles[0].fireCreate(makeUri(tmp + "/.git"));
      await watcher.flushPending();
      assert.ok(searched.includes(toRepoPath(tmp)));
      watcher.dispose();
    } finally {
      rmrf(tmp);
    }
  });
});

suite("workspaceWatcher / onWatcherChange (debounced)", () => {
  test("ignores paths inside .git/", async () => {
    const { watcher, watcherHandles, removed } = makeStubs(["/ws/a"]);
    watcher.startWatching();
    watcherHandles[0].fireChange(makeUri("/ws/a/.git/config"));
    await watcher.flushPending();
    assert.deepStrictEqual(removed, []);
    watcher.dispose();
  });

  test("deduplicates paths fired in the same debounce window", async () => {
    // Fire a change for a path that does not exist so removeReposWithinFolder is called
    const missing = toRepoPath(os.tmpdir() + "/ngg-does-not-exist-xyz");
    const { watcher, watcherHandles, removed } = makeStubs(["/ws/a"]);
    watcher.startWatching();
    watcherHandles[0].fireChange(makeUri(missing));
    watcherHandles[0].fireChange(makeUri(missing));
    await watcher.flushPending();
    assert.strictEqual(
      removed.filter((p) => p === missing).length,
      1,
      "same path should only be processed once"
    );
    watcher.dispose();
  });
});

suite("workspaceWatcher / workspace folder changes", () => {
  test("adding a folder triggers repo search and starts a watcher", async () => {
    const { watcher, watcherHandles, fireFolderChange, searched } = makeStubs([]);
    watcher.startWatching();
    fireFolderChange({ added: [makeFolder("/ws/new")], removed: [] });
    await watcher.flushPending();
    assert.ok(searched.includes("/ws/new"));
    assert.ok(watcherHandles.some((h) => h.pattern === "/ws/new/**"));
    watcher.dispose();
  });

  test("adding a folder that has repos calls sendRepos", async () => {
    const { watcher, fireFolderChange, getSendCount } = makeStubs([]);
    watcher.startWatching();
    fireFolderChange({ added: [makeFolder("/ws/new")], removed: [] });
    await watcher.flushPending();
    assert.strictEqual(getSendCount(), 1);
    watcher.dispose();
  });

  test("removing a folder removes repos and disposes its watcher", async () => {
    const { watcher, watcherHandles, fireFolderChange, removed } = makeStubs(["/ws/a"]);
    watcher.startWatching();
    fireFolderChange({ added: [], removed: [makeFolder("/ws/a")] });
    await watcher.flushPending();
    assert.ok(removed.includes("/ws/a"));
    assert.ok(watcherHandles[0].disposed);
    watcher.dispose();
  });

  test("removing a folder with repos calls sendRepos", async () => {
    const { watcher, fireFolderChange, getSendCount } = makeStubs(["/ws/a"]);
    watcher.startWatching();
    fireFolderChange({ added: [], removed: [makeFolder("/ws/a")] });
    await watcher.flushPending();
    assert.strictEqual(getSendCount(), 1);
    watcher.dispose();
  });
});
