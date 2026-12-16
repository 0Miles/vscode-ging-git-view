import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";

import * as esbuild from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { gitChildEnv } from "@ging/core/backend/gitSpawn";
import { runAskpass } from "@ging/core/extension/askpass/askpassHelper";
import { AskpassManager } from "@ging/core/extension/askpass/askpassManager";
import type { Prompts } from "@ging/core/host/ports";

import { gitSh } from "@ging/core/tests/gitSh";

// The host half of GIT_ASKPASS: git's helper posts the prompt it was given to
// the manager's IPC handle and writes whatever comes back to git. Driven here
// the way `askpassMain` drives it, with the user's answer from a fake prompt.

type InputOptions = Parameters<Prompts["input"]>[0];

let manager: AskpassManager | undefined;
afterEach(() => manager?.dispose());

function ask(
  socketPath: string,
  body: { request: string; host: string; token?: string }
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: "/", method: "POST" }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (data += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
    });
    req.on("error", reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

/** What `choose` was asked: its message and options. */
type Chosen = { message: string } & Parameters<Prompts["choose"]>[1];

/** Notes what `choose` was asked, then answers with the action at `pick`
 *  (`undefined` for the host's Cancel), or rejects when `pick` is `"fail"`. */
function chooser(pick: number | undefined | "fail") {
  const chosen: Chosen[] = [];
  const choose: Prompts["choose"] = (message, options) => {
    chosen.push({ message, ...options });
    if (pick === "fail") return Promise.reject(new Error("no UI"));
    return Promise.resolve(pick === undefined ? undefined : options.actions[pick].value);
  };
  return { chosen, choose };
}

/** A `choose` that is dismissed, for prompts a test asks nothing of. */
const dismiss: Prompts["choose"] = async () => undefined;

/** A manager whose `input` answers with `answer`. `env` is the environment
 *  GING was started in: none of the user's own askpass, unless a test gives
 *  it. */
function start(
  answer: (options: InputOptions) => PromiseLike<string | undefined>,
  {
    choose = dismiss,
    helpers = os.tmpdir(),
    env = {}
  }: { choose?: Prompts["choose"]; helpers?: string; env?: NodeJS.ProcessEnv } = {}
) {
  const asked: InputOptions[] = [];
  const logged: string[] = [];
  manager = new AskpassManager(
    {
      input: (options) => {
        asked.push(options);
        return answer(options);
      },
      choose
    },
    helpers,
    { env, logger: { log: (line) => logged.push(line) } }
  );
  return { asked, logged, handle: manager.getEnv().NEO_GIT_GRAPH_ASKPASS_HANDLE! };
}

/** OpenSSH 9.2's host key confirmation, as ssh hands it to SSH_ASKPASS. */
const HOST_KEY_PROMPT =
  "The authenticity of host 'github.com (20.27.177.113)' can't be established.\n" +
  "ED25519 key fingerprint is SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU.\n" +
  "This key is not known by any other names.\n" +
  "Are you sure you want to continue connecting (yes/no/[fingerprint])? ";

describe("AskpassManager", () => {
  it("puts git's prompt to the user, masked for a password, and returns the answer", async () => {
    const { asked, handle } = start(async () => "s3cret");
    const res = await ask(handle, { request: "Password for 'https://me@host':", host: "host" });
    expect(asked).toEqual([
      { placeholder: "Password for 'https://me@host':", prompt: "GING: host", password: true }
    ]);
    expect(res).toEqual({ status: 200, body: JSON.stringify("s3cret") });
  });

  it("does not mask a username prompt", async () => {
    const { asked, handle } = start(async () => "me");
    await ask(handle, { request: "Username for 'https://host':", host: "host" });
    expect(asked[0].password).toBe(false);
  });

  // Masking goes by what the prompt asks, not by the URL in its quotes.
  it.each([
    "Username for 'https://password-vault.example.com': ",
    "Username for 'https://PIN.example.com': "
  ])("does not mask a username prompt whose URL says password or PIN: %s", async (request) => {
    const { asked, handle } = start(async () => "me");
    await ask(handle, { request, host: "" });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ placeholder: request, password: false });
  });

  it.each([
    "Password for 'https://u@host': ",
    "Enter passphrase for key '/home/u/.ssh/id_ed25519': ",
    "Enter PIN for 'tok': "
  ])("still masks a prompt that asks for a secret: %s", async (request) => {
    const { asked, handle } = start(async () => "s3cret");
    await ask(handle, { request, host: "" });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ placeholder: request, password: true });
  });

  it("answers a cancelled prompt with an empty string", async () => {
    const { handle } = start(async () => undefined);
    const res = await ask(handle, { request: "Username for 'https://host':", host: "host" });
    expect(res).toEqual({ status: 200, body: JSON.stringify("") });
  });

  it("answers a prompt that failed with an error status", async () => {
    const { handle } = start(() => Promise.reject(new Error("no UI")));
    const res = await ask(handle, { request: "Username for 'https://host':", host: "host" });
    expect(res.status).toBe(500);
  });

  // One server for the whole process, each git run asking whoever started it
  // (the desktop host's webview instances, #388): the route's env carries a
  // token that the helper sends back.
  it("puts a prompt to the route whose token it carries, not to the default", async () => {
    const { asked: toDefault, handle } = start(async () => "default");
    const toRoute: InputOptions[] = [];
    const route = manager!.route({
      input: async (options) => {
        toRoute.push(options);
        return "routed";
      },
      choose: dismiss
    });

    const res = await ask(handle, {
      request: "Username for 'https://host':",
      host: "host",
      token: route.env.NEO_GIT_GRAPH_ASKPASS_TOKEN
    });

    expect(res).toEqual({ status: 200, body: JSON.stringify("routed") });
    expect(toRoute).toHaveLength(1);
    expect(toDefault).toEqual([]);
    expect(route.env.NEO_GIT_GRAPH_ASKPASS_HANDLE).toBe(handle);
  });

  it("gives each route a token of its own", () => {
    start(async () => undefined);
    const tokens = [
      manager!.route({ input: async () => undefined, choose: dismiss }),
      manager!.route({ input: async () => undefined, choose: dismiss })
    ].map((route) => route.env.NEO_GIT_GRAPH_ASKPASS_TOKEN);
    expect(new Set(tokens).size).toBe(2);
    expect(manager!.getEnv().NEO_GIT_GRAPH_ASKPASS_TOKEN).toBeUndefined();
  });

  it("answers a prompt for a route that is gone as cancelled, asking nobody", async () => {
    const { asked, handle } = start(async () => "default");
    const gone = manager!.route({
      input: async () => "routed",
      choose: dismiss
    });
    gone.dispose();

    const res = await ask(handle, {
      request: "Username for 'https://host':",
      host: "host",
      token: gone.env.NEO_GIT_GRAPH_ASKPASS_TOKEN
    });

    expect(res).toEqual({ status: 200, body: JSON.stringify("") });
    expect(asked).toEqual([]);
  });

  // ssh's own prompts (#470): ssh reads SSH_ASKPASS, not GIT_ASKPASS, and
  // without a tty only calls it when SSH_ASKPASS_REQUIRE is `force`.
  it("points ssh at the same helper, forced, in its env and every route's", () => {
    start(async () => undefined);
    const env = manager!.getEnv();
    expect(env.SSH_ASKPASS).toBe(env.GIT_ASKPASS);
    expect(env.SSH_ASKPASS).toMatch(/askpass\.sh$/);
    expect(env.SSH_ASKPASS_REQUIRE).toBe("force");

    const route = manager!.route({
      input: async () => undefined,
      choose: dismiss
    });
    expect(route.env.SSH_ASKPASS).toBe(route.env.GIT_ASKPASS);
    expect(route.env.SSH_ASKPASS).toMatch(/askpass\.sh$/);
    expect(route.env.SSH_ASKPASS_REQUIRE).toBe("force");
    expect(route.env.NEO_GIT_GRAPH_ASKPASS_TOKEN).toBeTruthy();
  });

  // The user's own askpass (#532): with SSH_ASKPASS set and a display for
  // it, ssh would call it anyway, and it may hold the key's passphrase in a
  // keyring GING's prompt cannot reach. Forced (#597): a git that still has
  // a tty — a pull, from a GING started in a terminal — would otherwise have
  // ssh ask there, where nobody sees.
  it.each([{ DISPLAY: ":0" }, { WAYLAND_DISPLAY: "wayland-0" }])(
    "points ssh at the user's own SSH_ASKPASS, forced, with %o, git's prompts still GING's",
    (display) => {
      start(async () => undefined, {
        env: { SSH_ASKPASS: "/usr/bin/ksshaskpass", ...display }
      });
      for (const env of [
        manager!.getEnv(),
        manager!.route({ input: async () => undefined, choose: dismiss }).env
      ]) {
        expect(env.SSH_ASKPASS).toBe("/usr/bin/ksshaskpass");
        expect(env.SSH_ASKPASS_REQUIRE).toBe("force");
        expect(env.GIT_ASKPASS).toMatch(/askpass\.sh$/);
      }
    }
  );

  it.each([
    { SSH_ASKPASS: "/usr/bin/ksshaskpass" },
    { SSH_ASKPASS: "", DISPLAY: ":0" },
    { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }
  ])("still points ssh at GING's helper with only %o", (env) => {
    start(async () => undefined, { env });
    const own = manager!.getEnv();
    expect(own.SSH_ASKPASS).toBe(own.GIT_ASKPASS);
    expect(own.SSH_ASKPASS).toMatch(/askpass\.sh$/);
    expect(own.SSH_ASKPASS_REQUIRE).toBe("force");
  });

  it("hands git the user's own SSH_ASKPASS, forced, read from the environment GING runs in", () => {
    const saved = { ...process.env };
    try {
      process.env.SSH_ASKPASS = "/usr/bin/ksshaskpass";
      process.env.SSH_ASKPASS_REQUIRE = "prefer";
      process.env.DISPLAY = ":0";
      manager = new AskpassManager({ input: async () => undefined, choose: dismiss }, os.tmpdir());
      const child = gitChildEnv(manager.getEnv());
      expect(child.SSH_ASKPASS).toBe("/usr/bin/ksshaskpass");
      expect(child.SSH_ASKPASS_REQUIRE).toBe("force");
      expect(child.GIT_ASKPASS).toMatch(/askpass\.sh$/);
    } finally {
      for (const key of ["SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "DISPLAY"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });

  it("asks a host key confirmation as a choice, its fingerprint in the detail, and answers yes", async () => {
    const { chosen, choose } = chooser(0);
    const { asked, handle } = start(async () => "typed", { choose });
    const res = await ask(handle, {
      request: HOST_KEY_PROMPT,
      host: "github.com (20.27.177.113)' can"
    });

    expect(asked).toEqual([]);
    expect(chosen).toHaveLength(1);
    expect(chosen[0].message).toBe(
      "The authenticity of host 'github.com (20.27.177.113)' can't be established."
    );
    expect(chosen[0].detail).toBe(
      "ED25519 key fingerprint is SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU.\n" +
        "This key is not known by any other names.\n" +
        "Are you sure you want to continue connecting (yes/no/[fingerprint])? "
    );
    expect(chosen[0].actions).toHaveLength(1);
    expect(chosen[0].actions[0].value).toBe("yes");
    expect(res).toEqual({ status: 200, body: JSON.stringify("yes") });
  });

  it("asks an older ssh's (yes/no)? confirmation as a choice too", async () => {
    const { chosen, choose } = chooser(0);
    const { asked, handle } = start(async () => "typed", { choose });
    const prompt =
      "The authenticity of host 'example.com (192.0.2.1)' can't be established.\n" +
      "RSA key fingerprint is SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8.\n" +
      "Are you sure you want to continue connecting (yes/no)? ";
    const res = await ask(handle, { request: prompt, host: "" });

    expect(asked).toEqual([]);
    expect(chosen[0].message).toBe(
      "The authenticity of host 'example.com (192.0.2.1)' can't be established."
    );
    expect(chosen[0].detail).toContain("SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8.");
    expect(res).toEqual({ status: 200, body: JSON.stringify("yes") });
  });

  it("answers a cancelled host key confirmation with no", async () => {
    const { handle } = start(async () => "typed", { choose: dismiss });
    const res = await ask(handle, { request: HOST_KEY_PROMPT, host: "" });
    expect(res).toEqual({ status: 200, body: JSON.stringify("no") });
  });

  it("answers a host key confirmation that failed with an error status", async () => {
    const { handle } = start(async () => "typed", { choose: chooser("fail").choose });
    const res = await ask(handle, { request: HOST_KEY_PROMPT, host: "" });
    expect(res.status).toBe(500);
  });

  it("puts a host key confirmation to the route whose token it carries", async () => {
    const { chosen: toDefault, choose } = chooser(0);
    const { handle } = start(async () => undefined, { choose });
    const routed = chooser(0);
    const route = manager!.route({ input: async () => undefined, choose: routed.choose });
    const res = await ask(handle, {
      request: HOST_KEY_PROMPT,
      host: "",
      token: route.env.NEO_GIT_GRAPH_ASKPASS_TOKEN
    });
    expect(res).toEqual({ status: 200, body: JSON.stringify("yes") });
    expect(routed.chosen).toHaveLength(1);
    expect(toDefault).toEqual([]);
  });

  it("asks for a key's passphrase masked", async () => {
    const { chosen, choose } = chooser(0);
    const { asked, handle } = start(async () => "hunter2", { choose });
    const prompt = "Enter passphrase for key '/home/u/.ssh/id_rsa': ";
    const res = await ask(handle, { request: prompt, host: "/home/u/.ssh/id_rsa" });
    expect(chosen).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ placeholder: prompt, password: true });
    expect(res).toEqual({ status: 200, body: JSON.stringify("hunter2") });
  });

  it("asks for a security key's or token's PIN masked", async () => {
    const { chosen, choose } = chooser(0);
    const { asked, handle } = start(async () => "1234", { choose });
    const prompts = [
      "Enter PIN for ED25519-SK key /home/u/.ssh/id_ed25519_sk: ",
      "Enter PIN for 'tok': "
    ];
    await Promise.all(prompts.map((prompt) => ask(handle, { request: prompt, host: "" })));
    expect(chosen).toEqual([]);
    expect(asked).toHaveLength(2);
    expect(asked.map(({ placeholder, password }) => ({ placeholder, password }))).toEqual(
      expect.arrayContaining(prompts.map((placeholder) => ({ placeholder, password: true })))
    );
  });

  // ssh's other yes-or-no (`ask_permission`, ControlMaster ask): an empty
  // answer is a yes there, so a dismissed one must be a "no".
  // Every `ask_permission` question in OpenSSH 9.2's mux.c.
  it.each([
    "Allow shared connection to github.com? ",
    "Allow forward to github.com:22? ",
    "Terminate shared connection to github.com? ",
    "Disable further multiplexing on shared connection to github.com? ",
    "Open local forward 127.0.0.1:8080 -> github.com:80 on github.com?"
  ])("asks %j as a choice, and answers a cancel with no", async (request) => {
    const { chosen, choose } = chooser(undefined);
    const { asked, handle } = start(async () => "", { choose });
    const res = await ask(handle, { request, host: "" });
    expect(asked).toEqual([]);
    expect(chosen).toHaveLength(1);
    expect(chosen[0].actions.map(({ value }) => value)).toEqual(["yes"]);
    expect(res).toEqual({ status: 200, body: JSON.stringify("no") });
  });

  it("answers a shared connection question for a route that is gone with no", async () => {
    const { handle } = start(async () => "");
    const gone = manager!.route({ input: async () => "", choose: chooser(0).choose });
    gone.dispose();
    const res = await ask(handle, {
      request: "Allow shared connection to github.com? ",
      host: "",
      token: gone.env.NEO_GIT_GRAPH_ASKPASS_TOKEN
    });
    expect(res).toEqual({ status: 200, body: JSON.stringify("no") });
  });

  it("asks ssh's (yes/no): question on updated host keys as a choice", async () => {
    const { chosen, choose } = chooser(0);
    const { asked, handle } = start(async () => "typed", { choose });
    const res = await ask(handle, {
      request: "Learned new hostkey: ED25519 SHA256:abc\nAccept updated hostkeys? (yes/no): ",
      host: ""
    });
    expect(asked).toEqual([]);
    expect(chosen).toHaveLength(1);
    expect(res).toEqual({ status: 200, body: JSON.stringify("yes") });
  });

  it("points git at the helpers in the folder it was given", () => {
    start(async () => undefined);
    const env = manager!.getEnv();
    expect(env.GIT_ASKPASS).toMatch(/askpass\.sh$/);
    expect(env.GIT_ASKPASS!.startsWith(os.tmpdir())).toBe(true);
    expect(env.NEO_GIT_GRAPH_ASKPASS_MAIN!.startsWith(os.tmpdir())).toBe(true);
  });

  // VS Code's way, unchanged by the desktop app's (ADR-0039).
  it("has the helper run this executable as Node when told nothing of how", () => {
    start(async () => undefined);
    const env = manager!.getEnv();
    expect(env.NEO_GIT_GRAPH_ASKPASS_NODE).toBe(process.execPath);
    expect(env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(env.GING_HELPER_SWITCHES).toBe("");
    expect(env.GING_HELPER_APP).toBe("");
  });

  // The desktop app's (ADR-0039): its RunAsNode fuse is off, so the helper
  // starts the app itself, which runs the helper in its main process.
  it("has the helper start the app itself, in its env and every route's, when told so", () => {
    manager = new AskpassManager({ input: async () => undefined, choose: dismiss }, os.tmpdir(), {
      env: {},
      launch: { kind: "app", switches: ["--no-sandbox"], appPath: "/repo/apps/desktop" }
    });
    for (const env of [
      manager.getEnv(),
      manager.route({ input: async () => undefined, choose: dismiss }).env
    ]) {
      expect(env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
      expect(env.NEO_GIT_GRAPH_ASKPASS_NODE).toBe(process.execPath);
      expect(env.GING_HELPER_SWITCHES).toBe("--no-sandbox");
      expect(env.GING_HELPER_APP).toBe("/repo/apps/desktop");
    }
  });

  // Empty, not absent: a value GING itself was started with must not reach
  // the helper through git's environment.
  it("passes the packaged app no switches and no app path, as empty values", () => {
    manager = new AskpassManager({ input: async () => undefined, choose: dismiss }, os.tmpdir(), {
      env: {},
      launch: { kind: "app", switches: [], appPath: null }
    });
    const env = manager.getEnv();
    expect(env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(env.GING_HELPER_SWITCHES).toBe("");
    expect(env.GING_HELPER_APP).toBe("");
  });
});

// The helper half, as git runs it (#445): git execs `askpass.sh` with its
// prompt as one argument, the script starts `askpassMain` under Node, and
// `askpassMain` posts the prompt to the manager and writes the answer to the
// file the script then prints to git. Built and run for real here, from the
// sources the apps ship.

/** The helper folder an app ships: `askpass.sh` beside a bundled
 *  `askpassMain.js`, with `stub.js` standing in for the latter where a test
 *  wants to see what the script handed over. */
let helperDir: string;

beforeAll(async () => {
  helperDir = fs.mkdtempSync(path.join(os.tmpdir(), "ging-askpass-"));
  const askpassMain = path.resolve(__dirname, "../../src/extension/askpass/askpassMain.ts");
  await esbuild.build({
    entryPoints: [askpassMain],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    outfile: path.join(helperDir, "askpassMain.js"),
    logLevel: "silent"
  });
  fs.copyFileSync(
    path.join(path.dirname(askpassMain), "askpass.sh"),
    path.join(helperDir, "askpass.sh")
  );
  // Writes the arguments it was given where askpassMain writes git's answer.
  fs.writeFileSync(
    path.join(helperDir, "stub.js"),
    'require("fs").writeFileSync(process.env.NEO_GIT_GRAPH_ASKPASS_PIPE, JSON.stringify(process.argv.slice(2)));'
  );
  // Answers "alice", having printed a blank line of its own first, as an
  // executable may on its stdout before the helper's code runs.
  fs.writeFileSync(
    path.join(helperDir, "noisy.js"),
    'process.stdout.write("\\r\\n"); require("fs").writeFileSync(process.env.NEO_GIT_GRAPH_ASKPASS_PIPE, "alice\\n");'
  );
  // Stands in for the desktop app (ADR-0039), in a folder with a space: run
  // as Node's script, it writes the runtime's switches it was started with
  // and every argument after it.
  fs.mkdirSync(path.join(helperDir, "the app"));
  fs.writeFileSync(
    path.join(helperDir, "the app", "main.js"),
    'require("fs").writeFileSync(process.env.NEO_GIT_GRAPH_ASKPASS_PIPE, JSON.stringify({ switches: process.execArgv, args: process.argv.slice(2) }));'
  );
}, 60_000);

afterAll(() => fs.rmSync(helperDir, { recursive: true, force: true }));

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd = helperDir
): Promise<Run> {
  return new Promise((resolve, reject) => {
    // An `undefined` in `env` takes that variable away from the child.
    const merged = Object.fromEntries(
      Object.entries({ ...process.env, ...env }).filter(([, value]) => value !== undefined)
    );
    const child = cp.spawn(command, args, { cwd, env: merged });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** The sh git runs GIT_ASKPASS with (#531): Git for Windows' own `bin/sh.exe`
 *  on Windows, which its default install keeps off `PATH`; `sh` elsewhere. */
const shell = gitSh();

/** `sh askpass.sh '<prompt>'`, as git runs GIT_ASKPASS. */
function runScript(prompt: string, env: NodeJS.ProcessEnv, cwd?: string): Promise<Run> {
  const script = path.join(helperDir, "askpass.sh").split("\\").join("/");
  return run(shell.sh!, [script, prompt], env, cwd);
}

/** Lines a run wrote to stderr. */
function stderrLines(res: Run): string[] {
  return res.stderr.split(/\r?\n/).filter((line) => line !== "");
}

describe("askpass helper", () => {
  // Without git's sh there is nothing to run the script with: skip, saying why.
  beforeEach((ctx) => {
    if (shell.missing !== undefined) ctx.skip(`no sh to run askpass.sh with: ${shell.missing}`);
  });

  it("hands git's prompt to askpassMain as one argument, spaces and glob characters untouched", async () => {
    // Files the prompt's `*` and `?.txt` would match, were the shell to expand them.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ging-askpass-glob-"));
    fs.writeFileSync(path.join(cwd, "a.txt"), "");
    fs.writeFileSync(path.join(cwd, "b.txt"), "");
    const prompt = "Password for 'cert:///C:/Users/John  Doe/ * ?.txt my.p12': ";
    try {
      const res = await runScript(
        prompt,
        {
          NEO_GIT_GRAPH_ASKPASS_NODE: process.execPath,
          NEO_GIT_GRAPH_ASKPASS_MAIN: path.join(helperDir, "stub.js")
        },
        cwd
      );
      expect(res.code).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual([prompt]);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  // The desktop app's helper start (ADR-0039): Electron's switches, then an
  // unpackaged build's app, then the helper's script and git's prompt.
  it("starts the executable with the host's switches and app ahead of the helper's script", async () => {
    const prompt = "Username for 'https://example.com': ";
    const res = await runScript(prompt, {
      NEO_GIT_GRAPH_ASKPASS_NODE: process.execPath,
      GING_HELPER_SWITCHES: "--no-warnings --no-deprecation",
      GING_HELPER_APP: path.join(helperDir, "the app", "main.js"),
      NEO_GIT_GRAPH_ASKPASS_MAIN: path.join(helperDir, "askpassMain.js")
    });
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({
      switches: ["--no-warnings", "--no-deprecation"],
      args: [path.join(helperDir, "askpassMain.js"), prompt]
    });
  });

  it("starts the executable with the helper's script alone when the switches and app are empty", async () => {
    const prompt = "Username for 'https://example.com': ";
    const res = await runScript(prompt, {
      NEO_GIT_GRAPH_ASKPASS_NODE: process.execPath,
      GING_HELPER_SWITCHES: "",
      GING_HELPER_APP: "",
      NEO_GIT_GRAPH_ASKPASS_MAIN: path.join(helperDir, "stub.js")
    });
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual([prompt]);
  });

  // git takes the first line of what GIT_ASKPASS prints as the answer: a
  // line the executable printed first would answer git's username prompt
  // with nothing (ADR-0039, the installed app on Windows).
  it("prints git the answer file alone, whatever the executable printed on its stdout", async () => {
    const res = await runScript("Username for 'https://example.com': ", {
      NEO_GIT_GRAPH_ASKPASS_NODE: process.execPath,
      GING_HELPER_SWITCHES: "",
      GING_HELPER_APP: "",
      NEO_GIT_GRAPH_ASKPASS_MAIN: path.join(helperDir, "noisy.js")
    });
    expect(res).toMatchObject({ code: 0, stdout: "alice\n" });
  });

  it("prints and removes its answer file when the temp folder's path has a space", async () => {
    // mktemp makes the file under TMPDIR; forward slashes, as sh takes them.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ging askpass tmp "));
    const prompt = "Username for 'https://example.com': ";
    try {
      const res = await runScript(prompt, {
        TMPDIR: tmp.split("\\").join("/"),
        NEO_GIT_GRAPH_ASKPASS_NODE: process.execPath,
        NEO_GIT_GRAPH_ASKPASS_MAIN: path.join(helperDir, "stub.js")
      });
      expect(res.code).toBe(0);
      expect(res.stdout).toBe(JSON.stringify([prompt]));
      expect(fs.readdirSync(tmp)).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("asks with git's whole prompt and the URL in its quotes, masked for a certificate password", async () => {
    const { asked } = start(async () => "s3cret", { helpers: helperDir });
    const prompt = "Certificate Password for 'cert:///C:/Users/John Doe/my cert.p12': ";
    const res = await runScript(prompt, manager!.getEnv());
    expect(res).toMatchObject({ code: 0, stdout: "s3cret\n" });
    expect(asked).toEqual([
      {
        placeholder: prompt,
        prompt: "GING: cert:///C:/Users/John Doe/my cert.p12",
        password: true
      }
    ]);
  });

  it("asks a username prompt whole and unmasked, the URL as its title", async () => {
    const { asked } = start(async () => "alice", { helpers: helperDir });
    const prompt = "Username for 'https://example.com': ";
    const res = await runScript(prompt, manager!.getEnv());
    expect(res).toMatchObject({ code: 0, stdout: "alice\n" });
    expect(asked).toEqual([
      { placeholder: prompt, prompt: "GING: https://example.com", password: false }
    ]);
  });

  it("prints a no the server answered to ssh's shared connection question, exiting 0", async () => {
    const { choose } = chooser(undefined);
    start(async () => "", { choose, helpers: helperDir });
    const res = await runScript("Allow shared connection to github.com? ", manager!.getEnv());
    expect(res).toMatchObject({ code: 0, stdout: "no\n" });
  });

  // A FIDO key's user-presence notice (#532): ssh runs the helper with
  // SSH_ASKPASS_PROMPT=none, reads no answer, and kills it once the key has
  // been touched. Nobody is asked: the box would outlive the notice.
  const PRESENCE =
    "Confirm user presence for key ED25519-SK SHA256:3o4nW0f5pCq5KxAo3m1cBnM8wNNcU9jtYhH7Z0dXQmQ";

  it("asks nobody for ssh's notice and exits 0 at once, logging one line", async () => {
    // Whatever were asked would never be answered, and the helper would hang.
    const chosen: string[] = [];
    const { asked, logged } = start(() => new Promise<never>(() => {}), {
      choose: (message) => {
        chosen.push(message);
        return new Promise<never>(() => {});
      },
      helpers: helperDir
    });
    const res = await runScript(PRESENCE, { ...manager!.getEnv(), SSH_ASKPASS_PROMPT: "none" });
    expect(res.code).toBe(0);
    expect(asked).toEqual([]);
    expect(chosen).toEqual([]);
    expect(logged).toEqual([expect.stringContaining(PRESENCE)]);
  });

  it("asks nobody for the notice of a route's git either", async () => {
    const { asked } = start(() => new Promise<never>(() => {}), { helpers: helperDir });
    const toRoute: InputOptions[] = [];
    const route = manager!.route({
      input: (options) => {
        toRoute.push(options);
        return new Promise<never>(() => {});
      },
      choose: () => new Promise<never>(() => {})
    });
    const res = await runScript(PRESENCE, { ...route.env, SSH_ASKPASS_PROMPT: "none" });
    expect(res.code).toBe(0);
    expect(asked).toEqual([]);
    expect(toRoute).toEqual([]);
  });

  it("still asks a question ssh runs the helper for with SSH_ASKPASS_PROMPT=confirm", async () => {
    const { chosen, choose } = chooser(0);
    start(async () => "", { choose, helpers: helperDir });
    const res = await runScript("Allow shared connection to github.com? ", {
      ...manager!.getEnv(),
      SSH_ASKPASS_PROMPT: "confirm"
    });
    expect(chosen).toHaveLength(1);
    expect(res).toMatchObject({ code: 0, stdout: "yes\n" });
  });

  it("still asks for a passphrase without SSH_ASKPASS_PROMPT", async () => {
    const { asked } = start(async () => "hunter2", { helpers: helperDir });
    const prompt = "Enter passphrase for key '/home/u/.ssh/id_ed25519': ";
    const res = await runScript(prompt, { ...manager!.getEnv(), SSH_ASKPASS_PROMPT: undefined });
    expect(asked).toHaveLength(1);
    expect(res).toMatchObject({ code: 0, stdout: "hunter2\n" });
  });

  // Fail closed (#529): when the helper gets no answer at all, it exits non-0
  // with nothing on stdout, so ssh takes the question as a no and git's
  // credential prompt fails instead of trying an empty one. One stderr line
  // says why.

  it("exits non-0 with an empty stdout and one stderr line when GING is no longer running", async () => {
    // A handle nothing listens on: GING has exited and its server with it.
    const id = Math.random().toString(36).slice(2);
    const gone =
      process.platform === "win32"
        ? `\\\\.\\pipe\\ging-askpass-gone-${id}`
        : path.join(helperDir, `gone-${id}.sock`);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ging-askpass-gone-"));
    try {
      const res = await runScript("Allow shared connection to github.com? ", {
        TMPDIR: tmp.split("\\").join("/"),
        NEO_GIT_GRAPH_ASKPASS_NODE: process.execPath,
        NEO_GIT_GRAPH_ASKPASS_MAIN: path.join(helperDir, "askpassMain.js"),
        NEO_GIT_GRAPH_ASKPASS_HANDLE: gone,
        NEO_GIT_GRAPH_ASKPASS_TOKEN: undefined
      });
      expect(res.code).not.toBe(0);
      expect(res.stdout).toBe("");
      expect(stderrLines(res)).toEqual([expect.stringMatching(/GING is not running/)]);
      // The answer file it never filled is gone too.
      expect(fs.readdirSync(tmp)).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("exits non-0 with an empty stdout and one stderr line when the server's choose rejects", async () => {
    const { choose } = chooser("fail");
    start(async () => "", { choose, helpers: helperDir });
    const res = await runScript("Allow shared connection to github.com? ", manager!.getEnv());
    expect(res.code).not.toBe(0);
    expect(res.stdout).toBe("");
    expect(stderrLines(res)).toEqual([
      expect.stringMatching(/GING failed to answer \(status 500\)/)
    ]);
  });

  it("exits non-0 with an empty stdout and one stderr line when the server's input rejects", async () => {
    start(() => Promise.reject(new Error("no UI")), { helpers: helperDir });
    const res = await runScript("Username for 'https://example.com': ", manager!.getEnv());
    expect(res.code).not.toBe(0);
    expect(res.stdout).toBe("");
    expect(stderrLines(res)).toEqual([
      expect.stringMatching(/GING failed to answer \(status 500\)/)
    ]);
  });
});

describe("askpassMain", () => {
  let pipe: string;
  beforeEach(() => {
    pipe = path.join(helperDir, `answer-${Math.random().toString(36).slice(2)}`);
  });
  afterEach(() => fs.rmSync(pipe, { force: true }));

  /** What the bundled askpassMain, run with `args`, posts to the IPC handle —
   *  read off a server of the test's own — and what it leaves for git. */
  async function posted(
    args: string[],
    env: NodeJS.ProcessEnv = {}
  ): Promise<{ body: unknown; res: Run; answer: string }> {
    const id = Math.random().toString(36).slice(2);
    const socketPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\ging-askpass-test-${id}`
        : path.join(helperDir, `ipc-${id}.sock`);
    let body: unknown;
    const server = http.createServer((req, res) => {
      let data = "";
      req.setEncoding("utf8");
      req.on("data", (d) => (data += d));
      req.on("end", () => {
        body = JSON.parse(data);
        res.writeHead(200);
        res.end(JSON.stringify("the answer"));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const res = await run(process.execPath, [path.join(helperDir, "askpassMain.js"), ...args], {
        NEO_GIT_GRAPH_ASKPASS_HANDLE: socketPath,
        NEO_GIT_GRAPH_ASKPASS_PIPE: pipe,
        NEO_GIT_GRAPH_ASKPASS_TOKEN: undefined,
        SSH_ASKPASS_PROMPT: undefined,
        ...env
      });
      const answer = fs.existsSync(pipe) ? fs.readFileSync(pipe, "utf8") : "";
      return { body, res, answer };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it("posts a prompt with spaces whole, with the URL inside its quotes as the host", async () => {
    const prompt = "Certificate Password for 'cert:///C:/Users/John Doe/my cert.p12': ";
    const { body, res, answer } = await posted([prompt]);
    expect(body).toEqual({ request: prompt, host: "cert:///C:/Users/John Doe/my cert.p12" });
    expect(res.code).toBe(0);
    expect(answer).toBe("the answer\n");
  });

  it("posts a username prompt whole, with its URL as the host", async () => {
    const prompt = "Username for 'https://example.com': ";
    const { body, res, answer } = await posted([prompt]);
    expect(body).toEqual({ request: prompt, host: "https://example.com" });
    expect(res.code).toBe(0);
    expect(answer).toBe("the answer\n");
  });

  it("posts a URL with a single quote of its own whole as the host", async () => {
    const prompt = "Password for 'https://o'brien@example.com': ";
    const { body, res } = await posted([prompt]);
    expect(body).toEqual({ request: prompt, host: "https://o'brien@example.com" });
    expect(res.code).toBe(0);
  });

  it("posts a prompt without a quoted part, with an empty host", async () => {
    const { body, res, answer } = await posted(["Password: "]);
    expect(body).toEqual({ request: "Password: ", host: "" });
    expect(res.code).toBe(0);
    expect(answer).toBe("the answer\n");
  });

  it("posts a prompt with a lone single quote, with an empty host", async () => {
    const { body, res } = await posted(["Enter passphrase for key 'id_rsa: "]);
    expect(body).toEqual({ request: "Enter passphrase for key 'id_rsa: ", host: "" });
    expect(res.code).toBe(0);
  });

  it("joins a prompt handed over in several arguments with single spaces", async () => {
    const { body } = await posted(["Username", "for", "'https://example.com':"]);
    expect(body).toEqual({
      request: "Username for 'https://example.com':",
      host: "https://example.com"
    });
  });

  it("posts the SSH_ASKPASS_PROMPT ssh ran it with", async () => {
    const { body } = await posted(["Confirm user presence for key ED25519-SK SHA256:abc"], {
      SSH_ASKPASS_PROMPT: "none"
    });
    expect(body).toEqual({
      request: "Confirm user presence for key ED25519-SK SHA256:abc",
      host: "",
      sshAskpassPrompt: "none"
    });
  });

  it("posts an empty prompt when given none, rather than failing", async () => {
    const { body, res } = await posted([]);
    expect(body).toEqual({ request: "", host: "" });
    expect(res.code).toBe(0);
  });
});

/** Where `runAskpass` says why it gave up, and what it said. */
function lines() {
  const written: string[] = [];
  return { written, stderr: { write: (text: string) => written.push(text) } };
}

// The same helper run in process, as the desktop app's main process runs it
// (ADR-0039): an exit code back instead of the process's own.
describe("runAskpass", () => {
  let pipe: string;
  beforeEach(() => {
    pipe = path.join(helperDir, `answer-${Math.random().toString(36).slice(2)}`);
  });
  afterEach(() => fs.rmSync(pipe, { force: true }));

  it("asks the manager and writes its answer for askpass.sh, returning 0", async () => {
    const { asked } = start(async () => "s3cret");
    const { written, stderr } = lines();
    const code = await runAskpass(
      ["Password for 'https://alice@example.com': "],
      { ...manager!.getEnv(), NEO_GIT_GRAPH_ASKPASS_PIPE: pipe },
      stderr
    );
    expect(code).toBe(0);
    expect(fs.readFileSync(pipe, "utf8")).toBe("s3cret\n");
    expect(asked).toEqual([
      {
        placeholder: "Password for 'https://alice@example.com': ",
        prompt: "GING: https://alice@example.com",
        password: true
      }
    ]);
    expect(written).toEqual([]);
  });

  it("returns 1 and says why when run without GING's handle", async () => {
    const { written, stderr } = lines();
    const code = await runAskpass(["Password: "], { NEO_GIT_GRAPH_ASKPASS_PIPE: pipe }, stderr);
    expect(code).toBe(1);
    expect(written).toEqual(["GING askpass: no answer, run without GING's handle\n"]);
    expect(fs.existsSync(pipe)).toBe(false);
  });

  it("returns 1 and says why when GING is no longer running", async () => {
    const id = Math.random().toString(36).slice(2);
    const gone =
      process.platform === "win32"
        ? `\\\\.\\pipe\\ging-askpass-gone-${id}`
        : path.join(helperDir, `gone-${id}.sock`);
    const { written, stderr } = lines();
    const code = await runAskpass(
      ["Password: "],
      { NEO_GIT_GRAPH_ASKPASS_HANDLE: gone, NEO_GIT_GRAPH_ASKPASS_PIPE: pipe },
      stderr
    );
    expect(code).toBe(1);
    expect(written).toEqual([
      expect.stringMatching(/^GING askpass: no answer, GING is not running/)
    ]);
    expect(fs.existsSync(pipe)).toBe(false);
  });

  it("returns 1 and says why when the manager's input rejects", async () => {
    start(() => Promise.reject(new Error("no UI")));
    const { written, stderr } = lines();
    const code = await runAskpass(
      ["Username for 'https://example.com': "],
      { ...manager!.getEnv(), NEO_GIT_GRAPH_ASKPASS_PIPE: pipe },
      stderr
    );
    expect(code).toBe(1);
    expect(written).toEqual(["GING askpass: no answer, GING failed to answer (status 500)\n"]);
  });
});
