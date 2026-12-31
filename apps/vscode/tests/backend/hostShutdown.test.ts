import * as cp from "node:child_process";
import * as path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { gitClientFactory } from "@ging/core/backend/gitClient";
import { runNetworkGit } from "@ging/core/backend/gitRun";
import { GitAbortedError } from "@ging/core/backend/utils/gitError";
import { registerMessageHandlers } from "@ging/core/extension/messageHandler";
import { webviewBridgeFactory } from "@ging/core/extension/webviewBridge";
import type { RequestMessage } from "@ging/shared/types";
import {
  createHostShutdown,
  createShutDownFetching,
  DEACTIVATE_WAITS_FOR_GIT_MS,
  startHostShutdown
} from "@ging/vscode/hostShutdown";

import {
  fakePorts,
  fakeWebview,
  git,
  hangingGitServer,
  makeRepo,
  rmrf
} from "@ging/core/tests/helpers";

// The VS Code host's deactivation (#450): the signal its fetches run under is
// aborted, and deactivation waits, bounded, for the git it stopped to go.

/** Anything asked of it is another of it, callable and constructible: enough
 *  for `extension.ts` to load, nothing of it run. */
const anything = vi.hoisted(() => {
  // Inside `vi.hoisted`: the mock's factory runs before the module's scope.
  // A function each time: `extends` and `new` need one.
  // oxlint-disable-next-line unicorn/consistent-function-scoping
  const make = (): unknown =>
    new Proxy(function () {}, {
      get: (_target, prop) => (prop === "then" ? undefined : make()),
      apply: () => make(),
      construct: () => make() as object
    });
  return make;
});
vi.mock("vscode", () => {
  return new Proxy(
    {},
    {
      get: (_target, prop) => (prop === "then" ? undefined : anything()),
      has: () => true
    }
  );
});

/** How long the server may take to see a connection close whose processes
 *  are gone: an event or two of its own, never seconds. */
const SERVER_HEARS_MS = 1_000;

/** How long deactivate may take in all: its own bound on the wait for git,
 *  and a moment for the abort and the settling around it. */
const DEACTIVATE_TAKES_MS = DEACTIVATE_WAITS_FOR_GIT_MS + 2_000;

type ProcessRow = { pid: number; ppid: number; command: string };

/** Every process running now, with its parent and its command line: `ps`'s
 *  table, and on Windows, which has no `ps`, the same read from CIM's
 *  `Win32_Process` (`wmic` is deprecated). */
function processTable(): ProcessRow[] {
  if (process.platform === "win32") {
    const json = cp.execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
          "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | " +
          "Select-Object ProcessId, ParentProcessId, CommandLine)"
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true }
    );
    const rows = JSON.parse(json) as {
      ProcessId: number;
      ParentProcessId: number;
      CommandLine: string | null;
    }[];
    return rows.map((row) => ({
      pid: row.ProcessId,
      ppid: row.ParentProcessId,
      command: row.CommandLine ?? ""
    }));
  }
  return cp
    .execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
}

/** The processes out on the network to `url` now: the remote helper that
 *  names it on its command line, and the gits above it. */
function processesTalkingTo(url: string): number[] {
  const table = processTable();
  const found = new Set<number>();
  for (const helper of table.filter(({ command }) => command.includes(url))) {
    found.add(helper.pid);
    for (
      let parent = table.find(({ pid }) => pid === helper.ppid);
      parent !== undefined && isGit(parent.command);
      parent = table.find(({ pid }) => pid === parent!.ppid)
    ) {
      found.add(parent.pid);
    }
  }
  return [...found];
}

/** A command line whose program is git or one of its own (`git-remote-https`):
 *  on Windows quoted where its path has a space, with a `\` between folders
 *  and an `.exe` after the name. */
function isGit(command: string): boolean {
  const [, quoted, bare] = /^(?:"([^"]*)"|(\S*))/.exec(command)!;
  const program = path.win32.basename(quoted ?? bare).replace(/\.exe$/i, "");
  return /^git(-|$)/i.test(program);
}

/** Whether `pid` is still running. A zombie is not: it has exited, closed
 *  everything it held — its connection included — and waits only to be
 *  reaped. That is the remote helper's lot whenever git, its parent, dies
 *  first: it is orphaned to PID 1 (or the nearest subreaper), which reaps it
 *  on its own time, and no deactivate can do that for a process it did not
 *  start. `kill(pid, 0)` answers for a zombie as for a running process, so on
 *  Linux this read the helper as alive in the instant before PID 1 got to it
 *  (state `Z`, parent 1; reproduced in #554's fix round). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // Windows has no zombies, nor a `ps` to ask: `kill(pid, 0)` there already
  // answers for an exited process as gone, its handles held or not.
  if (process.platform === "win32") return true;
  let state: string;
  try {
    state = cp.execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    // `ps` exits non-zero for a pid it no longer finds: reaped in between.
    return false;
  }
  return !state.trim().startsWith("Z");
}

describe("the extension's deactivate", () => {
  it("aborts the signal activate started its fetches under", async () => {
    const shutdown = startHostShutdown();
    const { deactivate } = await import("@ging/vscode/extension");

    await deactivate();

    expect(shutdown.signal.aborted).toBe(true);
  }, 60_000);

  it("stops the fetch activate's services run, and resolves once its git has gone", async () => {
    const server = await hangingGitServer();
    try {
      const repo = makeRepo();
      onTestFinished(() => rmrf(repo));
      git(["remote", "add", "origin", server.url], repo);
      const { ports, calls } = fakePorts();
      const logged: string[] = [];
      // As `activate` builds them.
      const { runRepoMutation, fetchService } = createShutDownFetching({
        watcher: () => undefined,
        afterMutation: () => {},
        fetch: {
          config: {
            fetchAndPrune: () => false,
            fetchAndPruneTags: () => false,
            autoFetchEnabled: () => false,
            autoFetchIntervalMinutes: () => 10
          },
          prompts: ports.prompts,
          l10n: ports.l10n,
          logger: { log: (line) => logged.push(line) },
          gitClientFor: (target) => gitClientFactory(target, "git").getInstance(),
          currentRepo: () => repo,
          repoSource: { getRepos: () => ({ [repo]: { columnWidths: null } }) }
        },
        networkGit: { gitPath: () => "git" }
      });
      const { deactivate } = await import("@ging/vscode/extension");
      const fetching = fetchService.fetchCommand();
      await expect.poll(server.openConnections, { timeout: 15_000 }).toBeGreaterThan(0);
      const processes = processesTalkingTo(server.url);
      expect(processes.length).toBeGreaterThanOrEqual(2);
      const started = Date.now();

      await deactivate();

      expect(Date.now() - started).toBeLessThan(DEACTIVATE_TAKES_MS);

      // Gone by the time deactivation is done, not just sent a kill: on
      // Windows the extension host exits right after. The server hears of
      // the closed connection a moment later than the processes are gone.
      expect(processes.filter(alive)).toEqual([]);
      await expect.poll(server.openConnections, { timeout: SERVER_HEARS_MS }).toBe(0);
      await fetching;
      expect(logged).toEqual(["error.unableToFetch: git fetch: aborted"]);
      expect(calls.filter(([name]) => String(name).startsWith("show"))).toEqual([]);
      await expect(runRepoMutation(repo, async () => {})).rejects.toBeInstanceOf(GitAbortedError);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("the graph panel's git client", () => {
  // The panel's own Fetch button and its pushes (#539): the client `activate`
  // hands the panel, moved from repository to repository by `selectRepo`,
  // runs them under the shutdown deactivation aborts.
  it.each<[string, (repo: string) => RequestMessage]>([
    ["Fetch button's", (repo) => ({ command: "fetch", repo })],
    [
      "push's",
      (repo) => ({
        command: "pushBranch",
        repo,
        branchName: "main",
        remotes: ["origin"],
        forceMode: "normal"
      })
    ]
  ])(
    "stops the %s git in the repository it was moved to, and its remote helper, on deactivate",
    async (_name, requestIn) => {
      const server = await hangingGitServer();
      try {
        // Where the panel starts: no remote, so a git run here never reaches
        // the server.
        const first = makeRepo();
        onTestFinished(() => rmrf(first));
        const moved = makeRepo();
        onTestFinished(() => rmrf(moved));
        git(["remote", "add", "origin", server.url], moved);
        const { ports } = fakePorts();
        // As `activate` builds them.
        const { fetchService, stoppable } = createShutDownFetching({
          watcher: () => undefined,
          afterMutation: () => {},
          fetch: {
            config: {
              fetchAndPrune: () => false,
              fetchAndPruneTags: () => false,
              autoFetchEnabled: () => false,
              autoFetchIntervalMinutes: () => 10
            },
            prompts: ports.prompts,
            l10n: ports.l10n,
            gitClientFor: (target) => gitClientFactory(target, "git").getInstance(),
            currentRepo: () => moved,
            repoSource: { getRepos: () => ({}) }
          },
          networkGit: { gitPath: () => "git" }
        });
        const { webview, posted, receive } = fakeWebview();
        const bridge = webviewBridgeFactory(webview, ports.watcher, () => {});
        registerMessageHandlers(bridge, ports, {
          gitClient: stoppable(gitClientFactory(first, "git")),
          gitClientFor: (dir) => gitClientFactory(dir, "git").getInstance(),
          fetchService,
          extensionState: { setLastActiveRepo: () => {}, saveDialogMemory: () => {} },
          avatarManager: { fetchAvatarImage: () => {} },
          branchFilterStore: { onDidChangeFilter: () => ({ dispose: () => {} }) },
          branchFacts: {} as never,
          branchCleanup: {} as never,
          sequenceEditor: { stage: () => {}, wasApplied: () => true, discard: () => {} },
          onSelectRepo: () => {},
          onDelegatedRan: () => {},
          showAllBranches: async () => {},
          configurePullRequestProvider: () => {},
          openScmView: () => {},
          fileCodec: () => ({
            decode: (bytes) => bytes.toString("utf8"),
            encode: (text) => Buffer.from(text, "utf8")
          })
        });
        const { deactivate } = await import("@ging/vscode/extension");
        await receive({ command: "selectRepo", repo: moved });

        const request = requestIn(moved);
        const running = receive(request);
        await expect.poll(server.openConnections, { timeout: 15_000 }).toBeGreaterThan(0);
        const processes = processesTalkingTo(server.url);
        expect(processes.length).toBeGreaterThanOrEqual(2);
        const started = Date.now();

        await deactivate();

        expect(Date.now() - started).toBeLessThan(DEACTIVATE_TAKES_MS);

        // Gone by the time deactivation is done: git, and the remote helper
        // whose connection it was.
        expect(processes.filter(alive)).toEqual([]);
        await expect.poll(server.openConnections, { timeout: SERVER_HEARS_MS }).toBe(0);
        await running;
        const answer = posted.at(-1) as { command: string; status: string | null };
        expect(answer.command).toBe(request.command);
        expect(answer.status).toMatch(/aborted/);
      } finally {
        await server.close();
      }
    },
    60_000
  );
});

describe("the graph panel's git client, moved while an action runs", () => {
  // An action holds the instance it took when it started; a `selectRepo`
  // meanwhile moves the client, not that action. Its network commands run
  // where its local ones do, in the repository it started in (#539 review).
  it("runs a network command of an instance taken before setRepo in the repository it was taken in", async () => {
    const first = makeRepo();
    onTestFinished(() => rmrf(first));
    const moved = makeRepo();
    onTestFinished(() => rmrf(moved));
    git(["branch", "only-in-first"], first);
    const { ports } = fakePorts();
    const { stoppable } = createShutDownFetching({
      watcher: () => undefined,
      afterMutation: () => {},
      fetch: {
        config: {
          fetchAndPrune: () => false,
          fetchAndPruneTags: () => false,
          autoFetchEnabled: () => false,
          autoFetchIntervalMinutes: () => 10
        },
        prompts: ports.prompts,
        l10n: ports.l10n,
        gitClientFor: (target) => gitClientFactory(target, "git").getInstance(),
        currentRepo: () => first,
        repoSource: { getRepos: () => ({}) }
      },
      networkGit: { gitPath: () => "git" }
    });
    const client = stoppable(gitClientFactory(first, "git"));

    const taken = client.getInstance();
    client.setRepo(moved);

    // `ls-remote` goes through NetworkGit; `.` is the repository it runs in.
    const listed = await taken.raw(["ls-remote", ".", "refs/heads/only-in-first"]);
    expect(listed).toMatch(/\trefs\/heads\/only-in-first\n/);
    // And the client, asked again, is in the repository it was moved to.
    expect(await client.getInstance().raw(["ls-remote", ".", "refs/heads/only-in-first"])).toBe("");
  });
});

describe("a host shutdown", () => {
  it("stops a fetch running under it, and resolves once that git has gone", async () => {
    const server = await hangingGitServer();
    try {
      const repo = makeRepo();
      onTestFinished(() => rmrf(repo));
      git(["remote", "add", "origin", server.url], repo);
      const shutdown = createHostShutdown();
      const fetching = runNetworkGit(
        { gitPath: () => "git", signal: shutdown.signal, onAborted: shutdown.onAborted },
        repo,
        ["fetch", "origin"]
      );
      const outcome = fetching.then(
        () => "done",
        (e: unknown) => e
      );
      await expect.poll(server.openConnections, { timeout: 15_000 }).toBeGreaterThan(0);
      const processes = processesTalkingTo(server.url);
      expect(processes.length).toBeGreaterThanOrEqual(2);

      await shutdown.shutDown(10_000);

      // Gone by the time it resolved, not just sent a kill: git, and the
      // remote helper whose connection it was. The server hears of the closed
      // connection a moment later than the processes are gone (#692): `exited`
      // settles on the child's stdio `close`, and the server's socket `close`
      // is a separate I/O event in this same process, which on Windows may be
      // dequeued after it. Windows CI run 48697619510 read the count at once
      // here and got `expected 1 to be +0`, yet the whole test took 420 ms and
      // `server.close()` in the `finally`, which waits for every connection,
      // resolved: the connection closed just after that immediate read.
      expect(processes.filter(alive)).toEqual([]);
      await expect.poll(server.openConnections, { timeout: SERVER_HEARS_MS }).toBe(0);
      expect(await outcome).toBeInstanceOf(GitAbortedError);
    } finally {
      await server.close();
    }
  }, 40_000);

  it("waits no longer than it is given", async () => {
    const shutdown = createHostShutdown();
    shutdown.onAborted(new Promise<void>(() => {}));
    const started = Date.now();

    await shutdown.shutDown(200);

    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
