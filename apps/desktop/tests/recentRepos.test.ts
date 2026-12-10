import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { identifyRepository } from "@ging/core/extension/repoWorktrees";
import { ExtensionState } from "@ging/core/extensionState";
import type { StateStore } from "@ging/core/host/ports";
import { createDesktopRepoSource } from "@ging/desktop/ports/repoSource";
import { openDesktopStorage } from "@ging/desktop/ports/storage";
import { createRecentRepos, RECENT_REPOS_SHOWN } from "@ging/desktop/recentRepos";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// The recently opened list (#394): the desktop host's known repositories, in
// the order they were last opened, over the real storage and repo source, each
// session a restart of the app on the same user data folder.

function setUp() {
  const userData = makeTempDir("ging-recent-");
  const folders: string[] = [userData];
  onTestFinished(() => folders.forEach(rmrf));
  /** A folder that is there, spelled as git spells a repository's top. */
  const folder = (name: string) => {
    const dir = `${makeTempDir("ging-recent-repo-").replace(/\\/g, "/")}/${name}`;
    fs.mkdirSync(dir);
    folders.push(dir);
    return dir;
  };
  /** Every write this test made, so the next session reads them back. */
  const writes: PromiseLike<void>[] = [];
  const settled = () => Promise.all(writes);
  const session = (
    options: Pick<Parameters<typeof createRecentRepos>[0], "isUsable" | "repositoryOf"> = {}
  ) => {
    const opened = openDesktopStorage(userData);
    const tracked = (store: StateStore): StateStore => ({
      get: (key, fallback) => store.get(key, fallback),
      update: (key, value) => {
        const write = store.update(key, value);
        writes.push(write);
        return write;
      }
    });
    const storage = {
      ...opened,
      workspace: tracked(opened.workspace),
      global: tracked(opened.global)
    };
    const repoSource = createDesktopRepoSource(new ExtensionState(storage), {
      gitPath: () => "git"
    });
    /** Told each time a look at the folders found one otherwise. */
    let changed: () => void = Function.prototype as () => void;
    const recent = createRecentRepos({
      store: storage.workspace,
      repoSource,
      ...options,
      onChange: () => changed()
    });
    onTestFinished(() => recent.dispose());
    /** Open `repo` as the main process does: known first, then first. */
    const open = (repo: string) => {
      repoSource.addRepo(repo);
      recent.opened(repo);
    };
    /** Look at the folders, and wait until a look finds one otherwise. */
    const checked = () => {
      const told = new Promise<void>((resolve) => {
        changed = resolve;
      });
      recent.check();
      return told;
    };
    const order = () => storage.workspace.get<unknown>("desktopRecentRepositories", null);
    return { repoSource, recent, open, checked, order };
  };
  return { userData, folder, session, settled };
}

const paths = (list: { path: string }[]) => list.map((entry) => entry.path);

/** A real repository and a linked worktree of it, removed after the test. */
function linkedWorktree() {
  const main = toRepoPath(makeRepo());
  const linked = `${main}-feature`;
  git(["worktree", "add", linked, "-b", "feature"], main);
  onTestFinished(() => [linked, main].forEach(rmrf));
  return { main, linked };
}

/** What a version before #506 left: `listed` known, and listed in that order. */
function earlierVersionLeft(userData: string, listed: string[]) {
  fs.writeFileSync(
    path.join(userData, "state.json"),
    JSON.stringify({
      "workspace:repoStates": Object.fromEntries(listed.map((p) => [p, { columnWidths: null }])),
      "workspace:desktopRecentRepos": listed
    })
  );
}

/** What the main process asks git: the main worktree of `folder`'s repository. */
const realRepositoryOf = async (folder: string) =>
  (await identifyRepository(folder, "git"))?.main ?? null;

/** `realRepositoryOf`, held until `answer`; `done` settles once every
 *  question asked is answered and whatever the answers lead to has run. */
function gated() {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let asked = 0;
  let given = 0;
  return {
    repositoryOf: async (folder: string) => {
      asked += 1;
      await answered;
      try {
        return await realRepositoryOf(folder);
      } finally {
        given += 1;
      }
    },
    answer,
    done: async () => {
      await expect.poll(() => asked > 0 && given === asked).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
}

/** Git never answers: the app quits first. */
const unanswered = () => new Promise<string | null>(() => {});

describe("the recently opened list", () => {
  it("lists the known repositories, the one opened last first, and keeps the order across a restart", async () => {
    const { folder, session, settled } = setUp();
    const [a, b, c] = [folder("a"), folder("b"), folder("c")];
    const first = session();
    first.open(a);
    first.open(b);
    first.open(c);
    first.open(a);

    expect(paths(first.recent.list())).toEqual([a, c, b]);
    await settled();
    expect(paths(session().recent.list())).toEqual([a, c, b]);
  });

  it("names each by its custom name, or its folder's", () => {
    const { folder, session } = setUp();
    const [a, b] = [folder("alpha"), folder("beta")];
    const { repoSource, recent, open } = session();
    open(a);
    open(b);
    repoSource.updateRepoState(b, { customName: "Beta Project" });

    expect(recent.list().map(({ name }) => name)).toEqual(["Beta Project", "alpha"]);
  });

  it("lists a repository whose folder has gone, saying so, rather than dropping it", async () => {
    const { folder, session, settled } = setUp();
    const [kept, gone] = [folder("kept"), folder("gone")];
    const first = session();
    first.open(gone);
    first.open(kept);
    fs.rmSync(gone, { recursive: true });
    await settled();

    const next = session();
    await next.checked();
    expect(next.recent.list()).toEqual([
      { path: kept, name: "kept", missing: false },
      { path: gone, name: "gone", missing: true }
    ]);
  });

  it("says what the last look at the disk found, never looking while it lists", async () => {
    const { folder, session } = setUp();
    const [a, b] = [folder("a"), folder("b")];
    const asked: string[] = [];
    const answers = new Map<string, (usable: boolean) => void>();
    const { recent, open } = session({
      isUsable: (dir) => {
        asked.push(dir);
        return new Promise((resolve) => answers.set(dir, resolve));
      }
    });
    open(a);
    open(b);

    recent.list();
    expect(asked).toEqual([]);

    recent.check();
    // A folder that does not answer — a network share gone away — is looked
    // at once, however often the list is checked again, and holds up no other.
    recent.check();
    expect(asked.toSorted()).toEqual([a, b].toSorted());
    answers.get(a)!(false);
    await expect.poll(() => recent.list().map(({ missing }) => missing)).toEqual([false, true]);
    recent.check();
    expect(asked.filter((dir) => dir === b)).toHaveLength(1);
  });

  it("starts, once, from what a version before #506 listed: its order, then the rest of the known set in path order", () => {
    const { userData, folder, session } = setUp();
    const [a, b, c] = [folder("a"), folder("b"), folder("c")];
    // As an earlier version left them: all three known, an order for one.
    fs.writeFileSync(
      path.join(userData, "state.json"),
      JSON.stringify({
        "workspace:repoStates": Object.fromEntries(
          [a, b, c].map((p) => [p, { columnWidths: null }])
        ),
        "workspace:desktopRecentRepos": [c]
      })
    );

    const { repoSource, recent, open } = session();
    expect(paths(recent.list())).toEqual([c, ...[a, b].toSorted()]);

    // Known from now on, but never opened as a repository: a worktree a Tab
    // switched to, say. Not listed.
    const worktree = folder("a-feature");
    repoSource.addRepo(worktree);
    open(b);
    expect(paths(recent.list())).toEqual([b, c, a]);
  });

  it("lists the repository of a linked worktree an earlier version listed, not the worktree", async () => {
    const { userData, folder, session } = setUp();
    const main = toRepoPath(makeRepo());
    const linked = `${main}-feature`;
    git(["worktree", "add", linked, "-b", "feature"], main);
    onTestFinished(() => [linked, main].forEach(rmrf));
    const other = folder("other");
    // As a version before #506 left them: the linked worktree opened as a
    // repository of its own, last; its main worktree, and another, before it.
    fs.writeFileSync(
      path.join(userData, "state.json"),
      JSON.stringify({
        "workspace:repoStates": Object.fromEntries(
          [main, linked, other].map((p) => [p, { columnWidths: null }])
        ),
        "workspace:desktopRecentRepos": [linked, other, main]
      })
    );

    const { recent } = session({
      repositoryOf: async (target) => (await identifyRepository(target, "git"))?.main ?? null
    });
    await expect.poll(() => paths(recent.list())).toEqual([main, other]);
  });

  it("keeps what was opened while git was asked first, and is listed so wherever the known set's change is heard", async () => {
    const { userData, folder, session } = setUp();
    const [a, b, c] = [folder("a"), folder("b"), folder("c")];
    // Listed by a version before #506 as a repository of its own; git says
    // it is a linked worktree of `a`, which that version never opened.
    const aLinked = folder("a-linked");
    fs.writeFileSync(
      path.join(userData, "state.json"),
      JSON.stringify({
        "workspace:repoStates": Object.fromEntries(
          [aLinked, b, c].map((p) => [p, { columnWidths: null }])
        ),
        "workspace:desktopRecentRepos": [aLinked, b, c]
      })
    );
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { repoSource, recent, open } = session({
      repositoryOf: async (target) => {
        await answered;
        return target === aLinked ? a : target;
      }
    });
    // What the main process rebuilds Open Recent's menu from, each time the
    // known set changes.
    const menus: string[][] = [];
    repoSource.onDidChangeRepos(() => menus.push(paths(recent.list())));

    open(c);
    expect(paths(recent.list())).toEqual([c, aLinked, b]);
    answer();

    await expect.poll(() => paths(recent.list())).toEqual([c, a, b]);
    expect(menus.at(-1)).toEqual([c, a, b]);
  });

  it("still lists the repository of an earlier version's linked worktree after a quit before git answered (#609)", async () => {
    const { userData, folder, session, settled } = setUp();
    const { main, linked } = linkedWorktree();
    const other = folder("other");
    earlierVersionLeft(userData, [linked, other, main]);

    const first = session({ repositoryOf: unanswered });
    expect(paths(first.recent.list())).toEqual([linked, other, main]);
    first.recent.dispose();
    await settled();

    const { recent } = session({ repositoryOf: realRepositoryOf });
    await expect.poll(() => paths(recent.list())).toEqual([main, other]);
  });

  it.each([
    ["the linked worktree it listed", "linked"],
    ["the repository git says it stands for", "main"]
  ] as const)(
    "keeps %s, forgotten while git was asked, off the list and out of the known set (#609)",
    async (_, which) => {
      const { userData, folder, session } = setUp();
      const fixture = linkedWorktree();
      const other = folder("other");
      // The main worktree was never opened by that version: not known.
      earlierVersionLeft(userData, [fixture.linked, other]);
      const gate = gated();
      const { repoSource, recent } = session({ repositoryOf: gate.repositoryOf });

      recent.forget(fixture[which]);
      gate.answer();
      await gate.done();

      expect(paths(recent.list())).toEqual([other]);
      const known = Object.keys(repoSource.getRepos());
      expect(known).not.toContain(fixture[which]);
      expect(known).not.toContain(fixture.main);
    }
  );

  it(`writes back none dropped from the known set while git was asked, nor pushes the ${RECENT_REPOS_SHOWN}th out for it (#609)`, async () => {
    const { userData, folder, session } = setUp();
    const { main, linked } = linkedWorktree();
    const rest = Array.from({ length: RECENT_REPOS_SHOWN - 1 }, (_, i) => folder(`r${i}`));
    earlierVersionLeft(userData, [linked, ...rest]);
    const gate = gated();
    const { repoSource, recent, open, order } = session({ repositoryOf: gate.repositoryOf });

    // Opened, then dropped from the known set otherwise than by `forget`: as
    // a Tab's graph drops its own repository once it is none (#454).
    const dropped = folder("dropped");
    open(dropped);
    repoSource.dropRepo(dropped);
    gate.answer();
    await gate.done();

    expect(paths(recent.list())).toEqual([main, ...rest]);
    expect(order()).not.toContain(dropped);
  });

  it("keeps the repository forgotten before a quit while git was asked off the list and out of the known set (#609)", async () => {
    const { userData, folder, session, settled } = setUp();
    const { main, linked } = linkedWorktree();
    const other = folder("other");
    earlierVersionLeft(userData, [linked, other, main]);

    const first = session({ repositoryOf: unanswered });
    first.recent.forget(main);
    first.recent.dispose();
    await settled();

    const gate = gated();
    const { repoSource, recent } = session({ repositoryOf: gate.repositoryOf });
    gate.answer();
    await gate.done();

    expect(paths(recent.list())).toEqual([other]);
    expect(Object.keys(repoSource.getRepos())).not.toContain(main);
  });

  it("does not bring back the repository a listed worktree stands for once it was opened and dropped while git was asked (#609)", async () => {
    const { userData, folder, session } = setUp();
    const { main, linked } = linkedWorktree();
    const other = folder("other");
    earlierVersionLeft(userData, [linked, other]);
    const gate = gated();
    const { repoSource, recent, open } = session({ repositoryOf: gate.repositoryOf });

    open(main);
    repoSource.dropRepo(main);
    gate.answer();
    await gate.done();

    expect(paths(recent.list())).toEqual([other]);
    expect(Object.keys(repoSource.getRepos())).not.toContain(main);
  });

  it(`keeps the ${RECENT_REPOS_SHOWN}th listed when one opened and dropped while git was asked pushed it out before a quit (#609)`, async () => {
    const { userData, folder, session, settled } = setUp();
    const { main, linked } = linkedWorktree();
    const rest = Array.from({ length: RECENT_REPOS_SHOWN - 1 }, (_, i) => folder(`r${i}`));
    earlierVersionLeft(userData, [linked, ...rest]);

    const first = session({ repositoryOf: unanswered });
    const dropped = folder("dropped");
    first.open(dropped);
    first.repoSource.dropRepo(dropped);
    first.recent.dispose();
    await settled();

    const gate = gated();
    const { recent } = session({ repositoryOf: gate.repositoryOf });
    gate.answer();
    await gate.done();

    expect(paths(recent.list())).toEqual([main, ...rest]);
  });

  it("keeps a submodule an earlier version listed, which has no main worktree to stand for it", async () => {
    const { userData, session } = setUp();
    const library = toRepoPath(makeRepo());
    const superproject = toRepoPath(makeRepo());
    onTestFinished(() => [superproject, library].forEach(rmrf));
    git(["-c", "protocol.file.allow=always", "submodule", "add", library, "sub"], superproject);
    const sub = `${superproject}/sub`;
    fs.writeFileSync(
      path.join(userData, "state.json"),
      JSON.stringify({
        "workspace:repoStates": Object.fromEntries(
          [sub, superproject].map((p) => [p, { columnWidths: null }])
        ),
        "workspace:desktopRecentRepos": [sub, superproject]
      })
    );
    const asked: string[] = [];

    const { recent } = session({
      repositoryOf: async (target) => {
        const main = (await identifyRepository(target, "git"))?.main ?? null;
        asked.push(target);
        return main;
      }
    });
    await expect.poll(() => asked.length).toBe(2);

    expect(paths(recent.list())).toEqual([sub, superproject]);
  });

  it("lists only the repositories opened, not every folder the known set holds (#506)", () => {
    const { folder, session } = setUp();
    const [main, linked] = [folder("main"), folder("main-linked")];
    const { repoSource, recent, open } = session();
    // As the main process opens a linked worktree: both known, the
    // repository — its main worktree — the one opened.
    repoSource.addRepo(linked);
    open(main);

    expect(paths(recent.list())).toEqual([main]);
    expect(Object.keys(repoSource.getRepos()).toSorted()).toEqual([linked, main].toSorted());
  });

  it("takes a repository off the list for good when forgotten", async () => {
    const { folder, session, settled } = setUp();
    const [a, b] = [folder("a"), folder("b")];
    const first = session();
    first.open(a);
    first.open(b);
    first.recent.forget(a);

    expect(paths(first.recent.list())).toEqual([b]);
    expect(Object.keys(first.repoSource.getRepos())).toEqual([b]);
    await settled();
    const next = session();
    expect(paths(next.recent.list())).toEqual([b]);
    // Opened again later, it comes back first.
    next.open(a);
    expect(paths(next.recent.list())).toEqual([a, b]);
  });

  it("forgets the order of a repository the known set dropped, whatever dropped it", () => {
    const { folder, session } = setUp();
    const [a, b] = [folder("a"), folder("b")];
    const { repoSource, open, order } = session();
    open(a);
    open(b);

    // As a Tab's graph drops its own repository once it is none (#454).
    repoSource.dropRepo(a);

    expect(order()).toEqual([b]);
  });

  it(`shows the ${RECENT_REPOS_SHOWN} opened last, and keeps the rest known`, () => {
    const { folder, session } = setUp();
    const all = Array.from({ length: RECENT_REPOS_SHOWN + 5 }, (_, i) => folder(`r${i}`));
    const { repoSource, recent, open, order } = session();
    all.forEach(open);

    const newestFirst = all.toReversed();
    expect(paths(recent.list())).toEqual(newestFirst.slice(0, RECENT_REPOS_SHOWN));
    expect(order()).toEqual(newestFirst.slice(0, RECENT_REPOS_SHOWN));
    expect(Object.keys(repoSource.getRepos())).toHaveLength(all.length);
    // Opened again, one past the cap comes back first.
    open(all[0]);
    expect(paths(recent.list())[0]).toBe(all[0]);
  });

  it("reads an order it does not recognise as none", () => {
    const { folder, session } = setUp();
    const [a, b] = [folder("a"), folder("b")];
    const { repoSource } = session();
    repoSource.addRepo(b);
    repoSource.addRepo(a);
    // A later version's, say: not a list of paths.
    const store = {
      get: <T>() => ({ order: [b, a] }) as T,
      update: () => Promise.resolve()
    };

    expect(paths(createRecentRepos({ store, repoSource }).list())).toEqual([a, b].toSorted());
  });
});
