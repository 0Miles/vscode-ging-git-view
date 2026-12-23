import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { folderIdentity } from "@ging/core/backend/utils/repoSearch";
import type { StateStore } from "@ging/core/host/ports";
import {
  createScanDirectories,
  isReadableDirectory,
  SCAN_DIRECTORIES_KEY,
  searchScanDirectory
} from "@ging/desktop/scanDirectories";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// The scan directories (#765): folders whose repositories the recent changes
// list, though none of them was opened.

type Deps = Parameters<typeof createScanDirectories>[0];

function memoryStore(kept: Record<string, unknown> = {}): StateStore {
  return {
    get: <T>(key: string, defaultValue: T): T =>
      Object.hasOwn(kept, key) ? (kept[key] as T) : defaultValue,
    update: (key, value) => {
      kept[key] = value;
      return Promise.resolve();
    }
  };
}

/** Scan directories over `disk`: the repositories in each folder there is,
 *  which a test may change. */
function setUp(disk: Record<string, string[]>, more: Partial<Deps> = {}) {
  const onChange = vi.fn<() => void>();
  const search = vi.fn<(directory: string) => Promise<string[]>>(async (directory) => [
    ...disk[directory]
  ]);
  /** The time it is, moved on by hand. */
  const clock = { now: 1_000_000 };
  const kept: Record<string, unknown> = {};
  const scans = createScanDirectories({
    store: memoryStore(kept),
    isReadable: async (directory) => disk[directory] !== undefined,
    search,
    now: () => clock.now,
    onChange,
    onScanned: () => {},
    ...more
  });
  onTestFinished(() => scans.dispose());
  return { scans, onChange, search, clock, kept };
}

/** Let whatever can go on without anything more do so. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

/** A promise, and what ends it. */
function held<T>() {
  let end!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (end = resolve));
  return { promise, end: (value: T) => end(value) };
}

afterEach(() => void vi.useRealTimers());

describe("createScanDirectories", () => {
  it("scans the folders added at once, and has what each holds", async () => {
    const { scans, onChange, search } = setUp({ "/code": ["/code/a", "/code/b"], "/w": ["/w/c"] });
    expect(scans.list()).toEqual([]);
    expect(scans.pending()).toBe(false);

    scans.add(["/code", "/w"]);
    expect(scans.list()).toEqual([
      { path: "/code", name: "code", unreadable: false },
      { path: "/w", name: "w", unreadable: false }
    ]);
    // Told that it is listed, before what it holds is known.
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(scans.pending()).toBe(true);
    expect(scans.repos()).toEqual([]);

    await expect.poll(() => scans.pending()).toBe(false);
    expect(scans.repos()).toEqual(["/code/a", "/code/b", "/w/c"]);
    expect(scans.repos("/w")).toEqual(["/w/c"]);
    expect(scans.repos("/other")).toEqual([]);
    expect(search).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("scans a folder added once, though whoever hears of it has the folders checked", async () => {
    const onChange = vi.fn<() => void>(() => scans.check());
    const { scans, search } = setUp({ "/code": ["/code/a"] }, { onChange });
    scans.add(["/code"]);
    await expect.poll(() => scans.repos()).toEqual(["/code/a"]);
    await settled();
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("lists a folder once, however its separators and end are written, and nothing new is not told", async () => {
    const { scans, onChange, kept } = setUp({ "C:/code": [], "/": [] });
    scans.add(["C:\\code", "C:/code/", "/"]);
    scans.add(["C:\\code\\"]);
    expect(scans.list().map((entry) => entry.path)).toEqual(["C:/code", "/"]);
    // A folder with no name of its own is called by its path.
    expect(scans.list().map((entry) => entry.name)).toEqual(["code", "/"]);
    expect(kept[SCAN_DIRECTORIES_KEY]).toEqual(["C:/code", "/"]);
    await settled();
    onChange.mockClear();
    scans.add([]);
    scans.add(["/"]);
    await settled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the folders in the store, and not what they hold", async () => {
    const { scans, kept } = setUp({ "/code": ["/code/a"] });
    scans.add(["/code"]);
    await expect.poll(() => scans.repos()).toEqual(["/code/a"]);
    expect(kept).toEqual({ [SCAN_DIRECTORIES_KEY]: ["/code"] });

    const next = setUp({ "/code": ["/code/a"] }, { store: memoryStore(kept) });
    expect(next.scans.list().map((entry) => entry.path)).toEqual(["/code"]);
    expect(next.scans.pending()).toBe(true);
    next.scans.check();
    await expect.poll(() => next.scans.repos()).toEqual(["/code/a"]);
  });

  it.each([["not a list"], [{ "/code": true }], [null]])(
    "starts with none where the store has %j",
    (value) => {
      const { scans } = setUp({}, { store: memoryStore({ [SCAN_DIRECTORIES_KEY]: value }) });
      expect(scans.list()).toEqual([]);
    }
  );

  it("has a repository two folders hold once, and keeps it until neither does", async () => {
    const { scans, onChange, kept } = setUp({
      "/code": ["/code/a", "/code/w/b"],
      "/code/w": ["/code/w/b"]
    });
    scans.add(["/code", "/code/w"]);
    await expect.poll(() => scans.pending()).toBe(false);
    expect(scans.repos()).toEqual(["/code/a", "/code/w/b"]);

    onChange.mockClear();
    scans.remove("/code");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(scans.repos()).toEqual(["/code/w/b"]);
    expect(scans.repos("/code")).toEqual([]);
    expect(kept[SCAN_DIRECTORIES_KEY]).toEqual(["/code/w"]);

    // One not listed: nothing to say.
    scans.remove("/code");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("marks a folder that is not there, scans the others, and unmarks it once it is", async () => {
    const disk: Record<string, string[]> = { "/code": ["/code/a"] };
    const { scans, clock } = setUp(disk);
    scans.add(["/gone", "/code"]);
    await expect.poll(() => scans.pending()).toBe(false);
    expect(scans.list().map((entry) => entry.unreadable)).toEqual([true, false]);
    expect(scans.repos()).toEqual(["/code/a"]);

    disk["/gone"] = ["/gone/b"];
    clock.now += 30_000;
    scans.check();
    await expect.poll(() => scans.repos()).toEqual(["/gone/b", "/code/a"]);
    expect(scans.list().map((entry) => entry.unreadable)).toEqual([false, false]);

    // Gone again: what it held goes with it.
    delete disk["/gone"];
    await scans.rescan("/gone");
    expect(scans.repos()).toEqual(["/code/a"]);
    expect(scans.list()[0].unreadable).toBe(true);
  });

  it("marks a folder whose search fails", async () => {
    const { scans } = setUp(
      { "/code": [] },
      { search: () => Promise.reject(new Error("git is gone")) }
    );
    scans.add(["/code"]);
    await expect.poll(() => scans.pending()).toBe(false);
    expect(scans.list()[0].unreadable).toBe(true);
  });

  it("scans a folder again when shown, not within 30 seconds of the last time", async () => {
    const disk = { "/code": ["/code/a"], "/w": ["/w/c"] };
    const { scans, search, clock, onChange } = setUp(disk);
    scans.add(["/code", "/w"]);
    await expect.poll(() => scans.pending()).toBe(false);
    search.mockClear();
    disk["/code"].push("/code/new");

    clock.now += 29_999;
    scans.check();
    await settled();
    expect(search).not.toHaveBeenCalled();

    // One scanned otherwise meanwhile stands as long from then (#766).
    await scans.rescan("/w");
    search.mockClear();
    onChange.mockClear();
    clock.now += 1;
    scans.check();
    await expect.poll(() => scans.repos()).toEqual(["/code/a", "/code/new", "/w/c"]);
    expect(search.mock.calls.map(([directory]) => directory)).toEqual(["/code"]);
    expect(onChange).toHaveBeenCalledTimes(1);

    // The clock set back says nothing of how long ago it was.
    clock.now -= 3_600_000;
    search.mockClear();
    scans.check();
    await settled();
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("scans every folder again when asked to, however lately it was, and tells only what is new", async () => {
    const disk = { "/code": ["/code/a"], "/w": ["/w/c"] };
    const { scans, search, onChange } = setUp(disk);
    scans.add(["/code", "/w"]);
    await expect.poll(() => scans.pending()).toBe(false);
    search.mockClear();
    onChange.mockClear();

    await scans.rescan();
    expect(search).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();

    disk["/code"].push("/code/new");
    await scans.rescan();
    expect(scans.repos()).toEqual(["/code/a", "/code/new", "/w/c"]);
    expect(onChange).toHaveBeenCalledTimes(1);

    // One not listed is not scanned.
    search.mockClear();
    await scans.rescan("/other");
    expect(search).not.toHaveBeenCalled();
  });

  it("scans once more after the scan under way when asked meanwhile, and showing asks for none", async () => {
    const first = held<string[]>();
    const answers = [first.promise, Promise.resolve(["/code/a", "/code/new"])];
    const search = vi.fn<(directory: string) => Promise<string[]>>(() => answers.shift()!);
    const { scans } = setUp({ "/code": [] }, { search });
    scans.add(["/code"]);
    await expect.poll(() => search.mock.calls.length).toBe(1);
    scans.check();
    const asked = [scans.rescan(), scans.rescan("/code")];
    await settled();
    expect(search).toHaveBeenCalledTimes(1);

    first.end(["/code/a"]);
    await Promise.all(asked);
    expect(scans.repos()).toEqual(["/code/a", "/code/new"]);
    await settled();
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("has a folder scanned once, by the scan under way or done already (#766)", async () => {
    const first = held<string[]>();
    const search = vi.fn<(directory: string) => Promise<string[]>>(() => first.promise);
    const { scans } = setUp({ "/code": [] }, { search });
    scans.add(["/code"]);
    const once = scans.scanOnce("/code");
    first.end(["/code/a"]);
    await once;
    expect(scans.repos("/code")).toEqual(["/code/a"]);
    await scans.scanOnce("/code");
    await scans.scanOnce("/other");
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("has a folder kept from an earlier session scanned now when it has not been (#766)", async () => {
    const { scans, search } = setUp(
      { "/code": ["/code/a"] },
      { store: memoryStore({ [SCAN_DIRECTORIES_KEY]: ["/code"] }) }
    );
    await scans.scanOnce("/code");
    expect(scans.repos()).toEqual(["/code/a"]);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("does not scan again for having been shown while it was scanned", async () => {
    const first = held<string[]>();
    const search = vi.fn<(directory: string) => Promise<string[]>>(() => first.promise);
    const { scans } = setUp({ "/code": [] }, { search });
    scans.add(["/code"]);
    await expect.poll(() => search.mock.calls.length).toBe(1);
    scans.check();
    first.end([]);
    await expect.poll(() => scans.pending()).toBe(false);
    await settled();
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("forgets what a folder removed while it was scanned turns out to hold", async () => {
    const first = held<string[]>();
    const { scans, onChange } = setUp({ "/code": [] }, { search: () => first.promise });
    scans.add(["/code"]);
    await settled();
    scans.remove("/code");
    onChange.mockClear();
    first.end(["/code/a"]);
    await settled();
    expect(scans.repos()).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("marks a folder that does not answer in time, holds no other back, starts no second look, and scans it once it does", async () => {
    vi.useFakeTimers();
    const looks: ((there: boolean) => void)[] = [];
    const isReadable = vi.fn<(directory: string) => Promise<boolean>>((directory) =>
      directory.startsWith("/net")
        ? new Promise((resolve) => looks.push(resolve))
        : Promise.resolve(true)
    );
    const { scans, clock } = setUp(
      { "/net/1": ["/net/1/b"], "/net/2": [], "/net/3": [], "/code": ["/code/a"] },
      { isReadable }
    );
    scans.add(["/net/1", "/net/2", "/net/3", "/code"]);
    await vi.advanceTimersByTimeAsync(4999);
    expect(scans.list()[0].unreadable).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(scans.list()[0].unreadable).toBe(true);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(scans.repos()).toEqual(["/code/a"]);
    expect(scans.pending()).toBe(false);

    // Each look holds a thread the app reads the disk with.
    const asked = isReadable.mock.calls.length;
    expect(asked).toBe(4);
    clock.now += 60_000;
    scans.check();
    await vi.advanceTimersByTimeAsync(10);
    expect(isReadable.mock.calls.filter(([one]) => one.startsWith("/net"))).toHaveLength(3);

    looks[0](true);
    await vi.advanceTimersByTimeAsync(10);
    expect(scans.repos()).toEqual(["/net/1/b", "/code/a"]);
    expect(scans.list()[0].unreadable).toBe(false);
  });

  it("tells a folder that cannot be read from one that does not answer (#766)", async () => {
    vi.useFakeTimers();
    let answer!: (there: boolean) => void;
    const { scans } = setUp(
      { "/code": [], "/net": [] },
      {
        isReadable: (directory) =>
          directory === "/net"
            ? new Promise((resolve) => (answer = resolve))
            : Promise.resolve(directory === "/code")
      }
    );
    scans.add(["/code", "/net", "/gone"]);
    expect(scans.answers("/code")).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(scans.list().map((entry) => entry.unreadable)).toEqual([false, true, true]);
    expect(["/code", "/net", "/gone"].map(scans.answers)).toEqual([true, false, true]);

    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(scans.answers("/net")).toBe(true);
  });

  it("tells it when a folder that did not answer says that it is not there, and only then (#766)", async () => {
    vi.useFakeTimers();
    const disk: Record<string, string[]> = { "/code": ["/code/a"] };
    let answer!: (there: boolean) => void;
    const isReadable = vi.fn<Deps["isReadable"]>(
      async (directory) => disk[directory] !== undefined
    );
    const { scans, onChange } = setUp(disk, { isReadable });
    scans.add(["/code"]);
    await vi.advanceTimersByTimeAsync(0);
    delete disk["/code"];
    isReadable.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    void scans.rescan();
    await vi.advanceTimersByTimeAsync(5000);
    onChange.mockClear();

    answer(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(scans.answers("/code")).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    await scans.rescan();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("says nothing once disposed of, and scans nothing more", async () => {
    const first = held<string[]>();
    const search = vi.fn<(directory: string) => Promise<string[]>>(() => first.promise);
    const { scans, onChange } = setUp({ "/code": [] }, { search });
    scans.add(["/code"]);
    await expect.poll(() => search.mock.calls.length).toBe(1);
    void scans.rescan();
    onChange.mockClear();
    scans.dispose();
    first.end(["/code/a"]);
    scans.check();
    await settled();
    expect(onChange).not.toHaveBeenCalled();
    expect(search).toHaveBeenCalledTimes(1);
  });
});

describe("a scan of the disk (real git)", () => {
  it("finds the repositories down to two folders below, one cloned since included, none deeper, and says a folder gone is not readable", async () => {
    const dir = toRepoPath(makeTempDir("ggv-scan-"));
    onTestFinished(() => rmrf(dir));
    const repoIn = (to: string) => {
      const repo = makeRepo();
      onTestFinished(() => rmrf(repo));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      git(["clone", "--quiet", repo, to], dir);
    };
    repoIn(`${dir}/a`);
    repoIn(`${dir}/group/b`);
    repoIn(`${dir}/group/deep/c`);
    fs.writeFileSync(`${dir}/file`, "");

    const scans = createScanDirectories({
      store: memoryStore(),
      isReadable: isReadableDirectory,
      search: (directory, onRead) => searchScanDirectory(directory, "git", onRead),
      onChange: () => {},
      onScanned: () => {}
    });
    onTestFinished(() => scans.dispose());
    scans.add([dir, `${dir}/file`, `${dir}/gone`]);
    await expect.poll(() => scans.pending(), { timeout: 10_000 }).toBe(false);
    expect(scans.repos().toSorted()).toEqual([`${dir}/a`, `${dir}/group/b`]);
    expect(scans.list().map((entry) => entry.unreadable)).toEqual([false, true, true]);

    // No repository, nor one too deep to be asked about, is read (#766).
    const read = scans.foldersRead(dir);
    expect([...read].map(([folder, { inside }]) => [folder, [...inside.keys()]])).toEqual([
      [dir, ["a", "group"]],
      [`${dir}/group`, ["b", "deep"]]
    ]);
    // Which folder each was, by what tells it from another of its name.
    expect(read.get(dir)?.inside.get("a")).toBe(await folderIdentity(`${dir}/a`));
    expect(read.get(dir)?.was).toBe(await folderIdentity(dir));
    expect(scans.foldersRead(`${dir}/gone`).size).toBe(0);

    repoIn(`${dir}/new`);
    fs.mkdirSync(`${dir}/group/.git`);
    await scans.rescan();
    const inGroup = scans.foldersRead(dir).get(`${dir}/group`)?.inside;
    expect([...(inGroup ?? new Map()).keys()]).toEqual([".git", "b", "deep"]);
    expect(scans.repos().toSorted()).toEqual([`${dir}/a`, `${dir}/group/b`, `${dir}/new`]);
  });

  it("finds the repositories below a folder inside another repository's working tree, not that one, and the folder itself when it is one (#765)", async () => {
    const home = toRepoPath(makeTempDir("ggv-home-"));
    onTestFinished(() => rmrf(home));
    // Dotfiles kept in a repository at the home folder.
    git(["init", "--quiet"], home);
    const code = `${home}/code`;
    const repos = ["a", "b", "group/c"].map((name) => `${code}/${name}`);
    for (const repo of repos) {
      fs.mkdirSync(repo, { recursive: true });
      git(["init", "--quiet"], repo);
    }

    expect((await searchScanDirectory(code, "git")).toSorted()).toEqual(repos);
    // With none below, there is none to list: not the one around it.
    fs.mkdirSync(`${home}/notes`);
    expect(await searchScanDirectory(`${home}/notes`, "git")).toEqual([]);
    expect(await searchScanDirectory(`${code}/a`, "git")).toEqual([`${code}/a`]);
  });
});
