import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  desktopHelperLaunch,
  type HelperCall,
  helperCall,
  type MainProcessApp,
  runHelper,
  startMainProcess
} from "@ging/desktop/helperMode";
import type { LaunchCommandLine } from "@ging/desktop/launchArgs";

// The app's helper mode (ADR-0039): git starting the app to run its askpass or
// sequence editor helper is told apart from a user's start before anything of
// the app's own runs.

const EXE = path.resolve("/opt/GING/ging");
const OUT = path.resolve("/opt/GING/resources/app/out");
const WORK = path.resolve("/home/me/work");
const REPO = path.resolve("/home/me/work/repo");
const ASKPASS = path.join(OUT, "askpassMain.js");
const SEQUENCE_EDITOR = path.join(OUT, "sequenceEditorMain.js");
const PROMPT = "Username for 'https://example.com': ";
const TODO = path.resolve("/home/me/work/repo/.git/rebase-merge/git-rebase-todo");

const PACKAGED = { defaultApp: false };
const UNPACKAGED = { defaultApp: true };

/** A start of the packaged app with `args` after its executable. */
const packaged = (...args: string[]): LaunchCommandLine => ({
  argv: [EXE, ...args],
  workingDirectory: WORK
});

describe("helperCall", () => {
  it("recognises git running the askpass helper, the prompt as its arguments", () => {
    expect(helperCall(packaged(ASKPASS, PROMPT), PACKAGED, OUT)).toEqual({
      helper: "askpass",
      args: [PROMPT]
    });
  });

  it("recognises git running the sequence editor helper, the todo as its argument", () => {
    expect(helperCall(packaged(SEQUENCE_EDITOR, TODO), PACKAGED, OUT)).toEqual({
      helper: "sequenceEditor",
      args: [TODO]
    });
  });

  it("recognises a helper started with the app's Electron switches ahead of its script", () => {
    expect(helperCall(packaged("--no-sandbox", ASKPASS, PROMPT), PACKAGED, OUT)).toEqual({
      helper: "askpass",
      args: [PROMPT]
    });
  });

  // `electron <switches> <app> <script> …`: the unpackaged build desktop-e2e
  // runs, its helpers started the same way as the packaged app's.
  it("recognises a helper of an unpackaged build, after its runtime's switches and app", () => {
    const electron = path.resolve("/repo/node_modules/electron/dist/electron");
    const app = path.resolve("/repo/apps/desktop");
    const commandLine = {
      argv: [electron, "--no-sandbox", app, SEQUENCE_EDITOR, TODO],
      workingDirectory: WORK
    };
    expect(helperCall(commandLine, UNPACKAGED, OUT)).toEqual({
      helper: "sequenceEditor",
      args: [TODO]
    });
  });

  it("takes a plain start of the app for no helper", () => {
    expect(helperCall(packaged(), PACKAGED, OUT)).toBeNull();
  });

  it("takes a start naming a repository for no helper, as a path or with --repo", () => {
    expect(helperCall(packaged(REPO), PACKAGED, OUT)).toBeNull();
    expect(helperCall(packaged("repo"), PACKAGED, OUT)).toBeNull();
    expect(helperCall(packaged("--repo", REPO), PACKAGED, OUT)).toBeNull();
  });

  it("takes --repo naming the helper's script for a repository to open, not a helper", () => {
    expect(helperCall(packaged("--repo", ASKPASS), PACKAGED, OUT)).toBeNull();
  });

  it("takes Playwright's start of an unpackaged build for no helper", () => {
    const electron = path.resolve("/repo/node_modules/electron/dist/electron");
    const app = path.resolve("/repo/apps/desktop");
    const argv = [electron, "--inspect=0", "--remote-debugging-port=0", app, "--repo", REPO];
    expect(helperCall({ argv, workingDirectory: WORK }, UNPACKAGED, OUT)).toBeNull();
  });

  it("takes a script of a helper's name outside the app's helper folder for no helper", () => {
    const elsewhere = path.resolve("/home/me/askpassMain.js");
    expect(helperCall(packaged(elsewhere, PROMPT), PACKAGED, OUT)).toBeNull();
  });

  it("takes the helper's script relative to the start's working directory", () => {
    const commandLine = { argv: [EXE, "askpassMain.js", PROMPT], workingDirectory: OUT };
    expect(helperCall(commandLine, PACKAGED, OUT)).toEqual({ helper: "askpass", args: [PROMPT] });
  });

  it("matches the helper's script whatever its case on Windows, and only there", () => {
    const out = "C:\\Users\\me\\AppData\\Local\\Programs\\GING\\resources\\app\\out";
    const commandLine = {
      argv: [
        "C:\\Users\\me\\AppData\\Local\\Programs\\GING\\GING.exe",
        "c:\\users\\me\\appdata\\local\\programs\\ging\\resources\\app\\out\\ASKPASSMAIN.JS",
        PROMPT
      ],
      workingDirectory: "C:\\Users\\me"
    };
    expect(helperCall(commandLine, PACKAGED, out, "win32")).toEqual({
      helper: "askpass",
      args: [PROMPT]
    });
    const upper = packaged(path.join(OUT, "ASKPASSMAIN.JS"), PROMPT);
    expect(helperCall(upper, PACKAGED, OUT, "linux")).toBeNull();
  });
});

describe("desktopHelperLaunch", () => {
  it("starts the packaged app's helpers with the app itself, no switches, no app path", () => {
    expect(desktopHelperLaunch(packaged("--repo", REPO), PACKAGED)).toEqual({
      kind: "app",
      switches: [],
      appPath: null
    });
  });

  it("passes an unpackaged build's helpers its app's path and its --no-sandbox", () => {
    const electron = path.resolve("/repo/node_modules/electron/dist/electron");
    const commandLine = {
      argv: [electron, "--no-sandbox", "--inspect=0", "apps/desktop", "--lang=en-US"],
      workingDirectory: path.resolve("/repo")
    };
    expect(desktopHelperLaunch(commandLine, UNPACKAGED)).toEqual({
      kind: "app",
      switches: ["--no-sandbox"],
      appPath: path.resolve("/repo/apps/desktop")
    });
  });
});

/** Electron's `app` as `startMainProcess` uses it, noting each call. */
function fakeApp() {
  const calls: string[] = [];
  let lock = true;
  let exited: (code: number) => void;
  const exit = new Promise<number>((resolve) => (exited = resolve));
  const app: MainProcessApp = {
    requestSingleInstanceLock: (data) => {
      calls.push(`requestSingleInstanceLock ${JSON.stringify(data)}`);
      return lock;
    },
    disableHardwareAcceleration: () => calls.push("disableHardwareAcceleration"),
    dock: { hide: () => calls.push("dock.hide") },
    exit: (code) => {
      calls.push(`exit ${code}`);
      exited(code);
    }
  };
  return {
    app,
    calls,
    exit,
    setLock: (held: boolean) => {
      lock = held;
    }
  };
}

describe("startMainProcess", () => {
  /** Starts `commandLine` packaged; `code` is what a helper run resolves to. */
  function start(commandLine: LaunchCommandLine, code: Promise<number> = Promise.resolve(0)) {
    const fake = fakeApp();
    const ran: HelperCall[] = [];
    const started = () =>
      startMainProcess({
        app: fake.app,
        commandLine,
        runtime: PACKAGED,
        helperDir: OUT,
        run: (call) => {
          ran.push(call);
          return code;
        }
      });
    return { ...fake, ran, started };
  }

  it("runs git's helper and exits with its code, taking no lock and starting no app", async () => {
    const { calls, exit, ran, started } = start(packaged(ASKPASS, PROMPT), Promise.resolve(0));
    // Not `first`: main.ts makes its windows, its log and its recent list
    // there alone.
    expect(started()).toBe("helper");
    expect(ran).toEqual([{ helper: "askpass", args: [PROMPT] }]);
    expect(await exit).toBe(0);
    expect(calls).toEqual(["dock.hide", "disableHardwareAcceleration", "exit 0"]);
  });

  // On Windows a pipe's writes are asynchronous: exiting at once loses the
  // line the askpass leaves on stderr saying why it gave up (#529).
  it("exits only once the helper's output has been written out", async () => {
    const fake = fakeApp();
    let flush!: () => void;
    const flushed = new Promise<void>((resolve) => (flush = resolve));
    const started = startMainProcess({
      app: fake.app,
      commandLine: packaged(ASKPASS, PROMPT),
      runtime: PACKAGED,
      helperDir: OUT,
      run: async () => 1,
      flushOutput: () => {
        fake.calls.push("flushOutput");
        return flushed;
      }
    });
    expect(started).toBe("helper");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.calls).toEqual(["dock.hide", "disableHardwareAcceleration", "flushOutput"]);
    flush();
    expect(await fake.exit).toBe(1);
  });

  it("exits with the helper's own failure code", async () => {
    const { calls, exit, started } = start(packaged(SEQUENCE_EDITOR, TODO), Promise.resolve(1));
    expect(started()).toBe("helper");
    expect(await exit).toBe(1);
    expect(calls).not.toContainEqual(expect.stringMatching(/^requestSingleInstanceLock/));
  });

  it("exits with 1 when the helper's run throws", async () => {
    const { exit, started } = start(packaged(ASKPASS, PROMPT), Promise.reject(new Error("boom")));
    expect(started()).toBe("helper");
    expect(await exit).toBe(1);
  });

  it("starts the app on a plain start, holding the single-instance lock", () => {
    const { calls, ran, started } = start(packaged());
    expect(started()).toBe("first");
    expect(ran).toEqual([]);
    expect(calls).toEqual([`requestSingleInstanceLock ${JSON.stringify(packaged())}`]);
  });

  it("hands a --repo start to the running app through the lock when another holds it", () => {
    const { calls, ran, setLock, started } = start(packaged("--repo", REPO));
    setLock(false);
    expect(started()).toBe("later");
    expect(ran).toEqual([]);
    expect(calls).toEqual([
      `requestSingleInstanceLock ${JSON.stringify(packaged("--repo", REPO))}`
    ]);
  });
});

/** What `helper` settles to before the event loop next turns, or "loop"
 *  when it is still waiting on it. */
function beforeTheLoop(helper: Promise<number>): Promise<number | "loop"> {
  return Promise.race([helper, new Promise<"loop">((r) => setImmediate(() => r("loop")))]);
}

describe("runHelper", () => {
  it("runs the sequence editor in process: the staged todo replaces git's", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ging-helper-mode-"));
    try {
      const todo = path.join(dir, "git-rebase-todo");
      const staged = path.join(dir, "staged");
      fs.writeFileSync(todo, "pick aaa one\npick bbb two\n");
      fs.writeFileSync(staged, "pick bbb two\n");
      const code = await runHelper(
        { helper: "sequenceEditor", args: [todo] },
        { GING_REBASE_TODO: staged }
      );
      expect(code).toBe(0);
      expect(fs.readFileSync(todo, "utf8")).toBe("pick bbb two\n");
      expect(fs.existsSync(staged)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs the askpass in process: without GING's handle it answers nothing, exit code 1", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await runHelper({ helper: "askpass", args: [PROMPT] }, {})).toBe(1);
      expect(stderr.mock.calls).toEqual([["GING askpass: no answer, run without GING's handle\n"]]);
    } finally {
      stderr.mockRestore();
    }
  });

  // On Windows the app has to exit while its main script runs, before
  // Chromium starts up (ADR-0039): the askpass there leaves nothing for an
  // event loop. A Unix socket cannot be opened as a file, so this server
  // stands for GING only where the askpass asks asynchronously.
  describe.skipIf(process.platform === "win32")("the askpass's transport", () => {
    /** GING's askpass server on a Unix socket, answering "alice". */
    async function server() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ging-helper-ask-"));
      const handle = path.join(dir, "s.sock");
      const asked: string[] = [];
      const srv = http.createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
          asked.push((JSON.parse(body) as { request: string }).request);
          res.writeHead(200);
          res.end(JSON.stringify("alice"));
        });
      });
      await new Promise<void>((resolve) => srv.listen(handle, resolve));
      const env = {
        NEO_GIT_GRAPH_ASKPASS_HANDLE: handle,
        NEO_GIT_GRAPH_ASKPASS_PIPE: path.join(dir, "answer")
      };
      const close = () => {
        srv.close();
        fs.rmSync(dir, { recursive: true, force: true });
      };
      return { asked, env, close };
    }

    it("asks GING asynchronously off Windows, and gets its answer", async () => {
      const { asked, env, close } = await server();
      try {
        const helper = runHelper({ helper: "askpass", args: [PROMPT] }, env, "linux");
        expect(await beforeTheLoop(helper)).toBe("loop");
        expect(await helper).toBe(0);
        expect(asked).toEqual([PROMPT]);
        expect(fs.readFileSync(env.NEO_GIT_GRAPH_ASKPASS_PIPE, "utf8")).toBe("alice\n");
      } finally {
        close();
      }
    });

    it("on Windows settles before the event loop turns, through the named pipe alone", async () => {
      const { asked, env, close } = await server();
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        const helper = runHelper({ helper: "askpass", args: [PROMPT] }, env, "win32");
        // Nothing serves a pipe at a socket's path: the blocking exchange
        // fails at once, and the async client, which would have reached
        // this server, was never used.
        expect(await beforeTheLoop(helper)).toBe(1);
        expect(asked).toEqual([]);
        expect(stderr.mock.calls).toEqual([
          [expect.stringMatching(/^GING askpass: no answer, GING is not running \(/)]
        ]);
      } finally {
        stderr.mockRestore();
        close();
      }
    });
  });
});
