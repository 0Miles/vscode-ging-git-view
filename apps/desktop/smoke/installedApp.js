/* The installed app's smoke (ADR-0039), run by desktop-release.yml on each
 * platform once the installer has installed GING the way a user would. Not
 * through Playwright: the installed app's EnableNodeCliInspectArguments fuse
 * is off, and Playwright needs it.
 *
 *   node installedApp.js fuses <exe>
 *     Reads RunAsNode and EnableNodeCliInspectArguments off the executable;
 *     fails unless both are off.
 *
 *   node installedApp.js helpers <exe> [--helpers <dir>]
 *     Runs git's two helpers through the executable, as git does when the app
 *     runs git: a clone from a local HTTP remote that asks for credentials,
 *     answered by an askpass server of this script's own (core's protocol,
 *     askpassManager.ts), and an interactive rebase that takes a todo written
 *     beforehand. Times the executable's start in helper mode. `--helpers`
 *     names the helper folder when it is not the installed app's own (a run
 *     against `node` and an unpackaged out/, to check this script itself).
 *
 *   node installedApp.js inspectable <exe> <dir>
 *     Copies the installed app into <dir> and turns that copy's
 *     EnableNodeCliInspectArguments fuse back on, RunAsNode left off; on macOS
 *     the copy is signed again, ad hoc. Its executable goes to GITHUB_ENV as
 *     GING_INSPECTABLE_EXE, for the E2E's GING_E2E_APP (e2e/launch.ts). Made
 *     on CI only, and never uploaded.
 *
 * The network is local only (ADR-0032): the remote is bound to 127.0.0.1. */

const childProcess = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } = require("@electron/fuses");

/** A fuse's byte in the wire, by the name @electron/fuses gives it. The
 *  package keeps its FuseState enum to itself (its index exports only
 *  ./config), so the bytes are named here: "0", "1", "r", and 0x90. */
const FUSE_STATES = new Map([
  [48, "DISABLE"],
  [49, "ENABLE"],
  [114, "REMOVED"],
  [144, "INHERIT"]
]);

/** The username and password the remote lets in, and the askpass answers. */
const USERNAME = "alice";
const PASSWORD = "s3cret";
/** How long one git, or one start of the app, may take before it fails the
 *  smoke rather than hang the job. */
const RUN_TIMEOUT_MS = 120_000;
/** Past this, a helper start is too slow to keep (ADR-0039): the helpers are
 *  then to move to a native trampoline. */
const HELPER_START_LIMIT_MS = 3_000;
/** How many helper starts are timed. */
const HELPER_STARTS = 3;

function log(line) {
  process.stdout.write(`${line}\n`);
}

class SmokeFailure extends Error {}

function fail(message) {
  throw new SmokeFailure(message);
}

/** The folder the app ships its helpers in: `resources/app/out` beside the
 *  executable, or in the bundle's Resources on macOS (asar off,
 *  electron-builder.yml). */
function helperDirOf(exe) {
  return process.platform === "darwin"
    ? path.resolve(exe, "..", "..", "Resources", "app", "out")
    : path.join(path.dirname(exe), "resources", "app", "out");
}

/** The installed app as a whole: GING.app on macOS, the install folder
 *  elsewhere. */
function appRootOf(exe) {
  return process.platform === "darwin" ? path.resolve(exe, "..", "..", "..") : path.dirname(exe);
}

/** The two fuses ADR-0039 is about, as the executable has them. */
async function readFuses(exe) {
  const wire = await getCurrentFuseWire(exe);
  const state = (name) => {
    const byte = wire[FuseV1Options[name]];
    return FUSE_STATES.get(byte) ?? `unknown (${String(byte)})`;
  };
  return {
    RunAsNode: state("RunAsNode"),
    EnableNodeCliInspectArguments: state("EnableNodeCliInspectArguments")
  };
}

async function fuses(exe) {
  log(`installed executable: ${exe}`);
  const read = await readFuses(exe);
  for (const [name, state] of Object.entries(read)) log(`fuse ${name}: ${state}`);
  const on = Object.entries(read).filter(([, state]) => state !== "DISABLE");
  if (on.length > 0) fail(`fuses not off: ${on.map(([name]) => name).join(", ")}`);
  log("both fuses are off");
}

/** The runner's own environment, as a user's start would have it, less
 *  what would make the app something else: git's and GING's own variables,
 *  ELECTRON_RUN_AS_NODE and an askpass of ssh's. HOME and USERPROFILE stay. */
function runnerEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(?:GIT_|NEO_GIT_GRAPH_|GING_)/.test(key) ||
      key === "ELECTRON_RUN_AS_NODE" ||
      key.startsWith("SSH_ASKPASS")
    ) {
      delete env[key];
    }
  }
  return env;
}

/** git with no configuration of the machine's or the user's: no credential
 *  helper answers in the askpass's place, and nothing of GING's own helper
 *  start leaks in from the environment this runs in. */
function isolatedEnv(scratch) {
  const home = path.join(scratch, "home");
  fs.mkdirSync(home, { recursive: true });
  const globalConfig = path.join(home, ".gitconfig");
  fs.writeFileSync(globalConfig, "");
  return {
    ...runnerEnv(),
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Alice",
    GIT_AUTHOR_EMAIL: "alice@example.com",
    GIT_COMMITTER_NAME: "Alice",
    GIT_COMMITTER_EMAIL: "alice@example.com"
  };
}

/** Runs `command` to its end without holding the event loop, which this
 *  script's own servers answer on; its output is kept for a failure. */
function run(command, args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      output += d;
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      output += d;
      stderr += d;
    });
    const timer = setTimeout(() => child.kill(), RUN_TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // `stdout` and `stderr` as written, for a probe: git takes the first
      // line of an askpass's stdout, a blank one included.
      resolve({ code, signal, output: output.trim(), stdout, stderr });
    });
  });
}

/** git, which must succeed: its output. */
async function git(args, options) {
  const res = await run("git", args, options);
  if (res.code !== 0)
    fail(`git ${args.join(" ")} exited ${res.code ?? res.signal}:\n${res.output}`);
  return res.output;
}

/** Where a server for the askpass listens: as askpassManager.ts picks, a
 *  named pipe on Windows, a short socket path elsewhere. */
function socketPath() {
  const id = Math.random().toString(36).slice(2, 10);
  return process.platform === "win32"
    ? `\\\\.\\pipe\\ging-smoke-askpass-${id}`
    : path.join(os.tmpdir(), `ging-smoke-${id}.sock`);
}

/** core's askpass protocol, server side: the helper posts `{ request, host }`
 *  and reads back a JSON string. A username prompt gets USERNAME, a password
 *  prompt PASSWORD, anything else a 500, which the helper takes as no answer. */
async function startAskpassServer() {
  const handle = socketPath();
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { request } = JSON.parse(body);
      asked.push(request);
      const answer = request.startsWith("Username")
        ? USERNAME
        : request.startsWith("Password")
          ? PASSWORD
          : null;
      res.writeHead(answer === null ? 500 : 200);
      res.end(answer === null ? undefined : JSON.stringify(answer));
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(handle, resolve);
  });
  return { handle, asked, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** A CGI answer of `git http-backend`, split into what HTTP needs. */
function cgiAnswer(output) {
  const crlf = output.indexOf("\r\n\r\n");
  const end = crlf === -1 ? output.indexOf("\n\n") : crlf;
  if (end === -1) return null;
  const headers = {};
  let status = 200;
  for (const line of output.subarray(0, end).toString("latin1").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (name.toLowerCase() === "status") status = Number.parseInt(value, 10);
    else headers[name] = value;
  }
  return { status, headers, body: output.subarray(end + (crlf === -1 ? 2 : 4)) };
}

/** A git HTTP remote that answers 401 until it gets USERNAME and PASSWORD,
 *  then hands the request to `git http-backend` (as e2e/guardedRemote.ts
 *  does for the E2E). */
async function startGuardedRemote(root, env) {
  const letIn = `Basic ${Buffer.from(`${USERNAME}:${PASSWORD}`).toString("base64")}`;
  const authorizations = [];
  const server = http.createServer((req, res) => {
    authorizations.push(req.headers.authorization);
    if (req.headers.authorization !== letIn) {
      req.resume();
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GING smoke"' });
      res.end("Unauthorized\n");
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const headers = Object.fromEntries(
      Object.entries(req.headers).flatMap(([name, value]) =>
        typeof value === "string"
          ? [[`HTTP_${name.toUpperCase().replaceAll("-", "_")}`, value]]
          : []
      )
    );
    const backend = childProcess.spawn("git", ["http-backend"], {
      env: {
        ...env,
        ...headers,
        GATEWAY_INTERFACE: "CGI/1.1",
        SERVER_PROTOCOL: "HTTP/1.1",
        REQUEST_METHOD: req.method ?? "GET",
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        ...(req.headers["content-length"] === undefined
          ? {}
          : { CONTENT_LENGTH: req.headers["content-length"] }),
        REMOTE_ADDR: "127.0.0.1",
        REMOTE_USER: USERNAME,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1"
      },
      stdio: ["pipe", "pipe", "inherit"]
    });
    const output = [];
    let answered = false;
    const answer = (status, answerHeaders, body) => {
      if (answered) return;
      answered = true;
      res.writeHead(status, answerHeaders);
      res.end(body);
    };
    backend.on("error", (e) => answer(502, {}, `git http-backend did not start: ${e.message}\n`));
    backend.stdin.on("error", () => {});
    backend.stdout.on("data", (chunk) => output.push(chunk));
    req.pipe(backend.stdin);
    backend.on("close", () => {
      const cgi = cgiAnswer(Buffer.concat(output));
      if (cgi === null) answer(502, {}, "git http-backend gave no answer\n");
      else answer(cgi.status, cgi.headers, cgi.body);
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/remote.git`,
    authorizations,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      })
  };
}

/** The sh git runs its helpers with: Git for Windows' own bin/sh.exe,
 *  which its install keeps off PATH, or `sh` elsewhere (as
 *  packages/core/tests/gitSh.ts finds it). */
async function gitSh(env) {
  if (process.platform !== "win32") return "sh";
  const execPath = (await git(["--exec-path"], { cwd: os.tmpdir(), env })).trim();
  // <prefix>/mingw64/libexec/git-core → <prefix>/bin/sh.exe
  return path.resolve(execPath, "..", "..", "..", "bin", "sh.exe");
}

/** Starts `command` as `run` does, a start that fails to happen included:
 *  for a probe, which reports and never fails the smoke. */
function tryRun(command, args, options) {
  return run(command, args, options).catch((e) => ({
    code: null,
    signal: `not started (${e.code ?? e.message})`,
    output: "",
    stdout: "",
    stderr: ""
  }));
}

/** The last `count` lines of `output`, for the log. */
function tail(output, count) {
  return output.split(/\r?\n/).slice(-count).join("\n");
}

/**
 * The askpass a layer at a time, before git runs it: the app started as the
 * helper with no handle to GING (it answers nothing, says why on stderr and
 * exits 1, the helper's output and exit with no request in flight); the app
 * started as the helper straight from here; when that fails, the same start
 * with Chromium's logging on stderr; then `askpass.sh` run with git's own
 * sh. Each logs its exit code, its output (the helper's line on stderr saying
 * why it gave up, #529) and what the askpass server was asked, so a clone
 * that fails says which layer did. None fails the smoke by itself: the clone
 * does.
 */
async function probeAskpass(exe, helperDir, scratch, helperEnv, askpass) {
  const prompt = "Username for 'http://probe.invalid': ";
  const answerFile = path.join(scratch, "probe-answer");
  const script = path.join(helperDir, "askpassMain.js");
  const noHandleEnv = { ...helperEnv };
  delete noHandleEnv.NEO_GIT_GRAPH_ASKPASS_HANDLE;
  const noHandle = await tryRun(exe, [script, prompt], {
    cwd: scratch,
    env: { ...noHandleEnv, NEO_GIT_GRAPH_ASKPASS_PIPE: answerFile }
  });
  log(
    `askpass probe, the app as the helper without GING's handle: ` +
      `exit ${noHandle.code ?? noHandle.signal}, stdout ${JSON.stringify(noHandle.stdout)}, ` +
      `stderr ${JSON.stringify(noHandle.stderr)}`
  );
  askpass.asked.length = 0;
  const direct = await tryRun(exe, [script, prompt], {
    cwd: scratch,
    env: { ...helperEnv, NEO_GIT_GRAPH_ASKPASS_PIPE: answerFile }
  });
  const answer = fs.existsSync(answerFile) ? fs.readFileSync(answerFile, "utf8") : null;
  log(
    `askpass probe, the app as the helper: exit ${direct.code ?? direct.signal}, ` +
      `stdout ${JSON.stringify(direct.stdout)}, stderr ${JSON.stringify(direct.stderr)}, ` +
      `asked ${JSON.stringify(askpass.asked)}, ` +
      `answer ${JSON.stringify(answer)}`
  );
  if (direct.code !== 0) {
    // Chromium's own log, on stderr: where its start-up got to.
    const logged = await tryRun(exe, ["--enable-logging=stderr", "--v=1", script, prompt], {
      cwd: scratch,
      env: { ...helperEnv, NEO_GIT_GRAPH_ASKPASS_PIPE: answerFile }
    });
    log(
      `askpass probe, the app as the helper with Chromium's logging: ` +
        `exit ${logged.code ?? logged.signal}, last lines:\n${tail(logged.output, 60)}`
    );
  }
  askpass.asked.length = 0;
  let sh;
  try {
    sh = await gitSh(helperEnv);
  } catch (e) {
    log(`askpass probe, askpass.sh: no sh of git's (${e.message})`);
    return;
  }
  const shScript = path.join(helperDir, "askpass.sh").split("\\").join("/");
  const viaSh = await tryRun(sh, [shScript, prompt], { cwd: scratch, env: helperEnv });
  log(
    `askpass probe, askpass.sh with ${sh}: exit ${viaSh.code ?? viaSh.signal}, ` +
      `stdout ${JSON.stringify(viaSh.stdout)}, stderr ${JSON.stringify(viaSh.stderr)}, ` +
      `asked ${JSON.stringify(askpass.asked)}`
  );
}

/**
 * After a failed clone, the same clone once more with the installed
 * `askpass.sh` run under `sh -x` by a wrapper of this script's: what git's
 * own start of it did (the answer file `mktemp` gave, the executable's
 * command line, its exit status) and the bytes it printed to git, as `od -c`
 * shows them. A diagnosis only: the clone that counts ran the installed
 * `askpass.sh` itself.
 */
async function tracedClone(helperDir, scratch, helperEnv, url) {
  const trace = path.join(scratch, "askpass-trace.log");
  const wrapper = path.join(scratch, "askpass-traced.sh");
  fs.writeFileSync(
    wrapper,
    [
      "#!/bin/sh",
      'log="$GING_SMOKE_TRACE"',
      'echo "--- askpass $* (TMPDIR=$TMPDIR)" >> "$log"',
      'sh -x "$GING_SMOKE_ASKPASS" "$@" > "$log.out" 2>> "$log"',
      "status=$?",
      'echo "status $status, stdout as git reads it:" >> "$log"',
      'od -c "$log.out" >> "$log"',
      'cat "$log.out"',
      'exit "$status"',
      ""
    ].join("\n")
  );
  fs.chmodSync(wrapper, 0o755);
  const res = await tryRun("git", ["clone", "-q", url, path.join(scratch, "traced-clone")], {
    cwd: scratch,
    env: {
      ...helperEnv,
      GIT_ASKPASS: wrapper.split("\\").join("/"),
      GING_SMOKE_ASKPASS: path.join(helperDir, "askpass.sh").split("\\").join("/"),
      GING_SMOKE_TRACE: trace.split("\\").join("/")
    }
  });
  const logged = fs.existsSync(trace) ? fs.readFileSync(trace, "utf8") : "(no trace written)";
  log(`askpass traced clone: exit ${res.code ?? res.signal}; trace:\n${tail(logged, 80)}`);
}

/** The askpass, through the app: a clone the remote lets in only with the
 *  credentials the askpass server answered. */
async function askpassClone(exe, helperDir, scratch, env) {
  const root = path.join(scratch, "served");
  const source = path.join(scratch, "source");
  fs.mkdirSync(root);
  await git(["init", "-q", source], { cwd: scratch, env });
  fs.writeFileSync(path.join(source, "README.md"), "smoke\n");
  await git(["add", "README.md"], { cwd: source, env });
  await git(["commit", "-q", "-m", "Smoke commit"], { cwd: source, env });
  await git(["clone", "-q", "--bare", source, path.join(root, "remote.git")], {
    cwd: scratch,
    env
  });

  const askpass = await startAskpassServer();
  const remote = await startGuardedRemote(root, env);
  try {
    const clone = path.join(scratch, "clone");
    // What AskpassManager.getEnv hands git in the desktop app (ADR-0039): the
    // executable started as itself, nothing to run it as Node.
    const helperEnv = {
      ...env,
      GIT_ASKPASS: path.join(helperDir, "askpass.sh"),
      NEO_GIT_GRAPH_ASKPASS_NODE: exe,
      NEO_GIT_GRAPH_ASKPASS_MAIN: path.join(helperDir, "askpassMain.js"),
      NEO_GIT_GRAPH_ASKPASS_HANDLE: askpass.handle,
      GING_HELPER_SWITCHES: "",
      GING_HELPER_APP: ""
    };
    log(`GIT_ASKPASS=${helperEnv.GIT_ASKPASS}`);
    log(`NEO_GIT_GRAPH_ASKPASS_NODE=${helperEnv.NEO_GIT_GRAPH_ASKPASS_NODE}`);
    await probeAskpass(exe, helperDir, scratch, helperEnv, askpass);
    askpass.asked.length = 0;
    const started = Date.now();
    // Traced: a failed clone says how git ran the askpass and what it got.
    const res = await run("git", ["clone", "-q", remote.url, clone], {
      cwd: scratch,
      env: { ...helperEnv, GIT_TRACE: "1" }
    });
    if (res.code !== 0) {
      log(`askpass: asked ${JSON.stringify(askpass.asked)}`);
      await tracedClone(helperDir, scratch, helperEnv, remote.url);
      fail(`git clone exited ${res.code ?? res.signal}:\n${res.output}`);
    }
    log(`askpass: clone through the remote's credentials took ${Date.now() - started} ms`);
    log(`askpass: asked ${JSON.stringify(askpass.asked)}`);
    if (!askpass.asked.some((request) => request.startsWith("Username")))
      fail("askpass: no username asked");
    if (!askpass.asked.some((request) => request.startsWith("Password")))
      fail("askpass: no password asked");
    const letIn = `Basic ${Buffer.from(`${USERNAME}:${PASSWORD}`).toString("base64")}`;
    if (!remote.authorizations.includes(letIn))
      fail("askpass: the remote never got the answered credentials");
    const subject = await git(["log", "-1", "--format=%s"], { cwd: clone, env });
    if (subject !== "Smoke commit") fail(`askpass: the clone's HEAD is "${subject}"`);
    log("askpass: the clone went through with the askpass's answers");
  } finally {
    await remote.close();
    await askpass.close();
  }
}

/** The sequence editor, through the app: `git rebase -i` runs the todo
 *  written beforehand, dropping one commit and swapping two. */
async function sequenceEditorRebase(exe, helperDir, scratch, env) {
  const repo = path.join(scratch, "rebase");
  await git(["init", "-q", repo], { cwd: scratch, env });
  const commit = async (name, subject) => {
    fs.writeFileSync(path.join(repo, name), `${name}\n`);
    await git(["add", name], { cwd: repo, env });
    await git(["commit", "-q", "-m", subject], { cwd: repo, env });
    return git(["rev-parse", "HEAD"], { cwd: repo, env });
  };
  const base = await commit("base.txt", "Base");
  const a = await commit("a.txt", "Add a");
  await commit("b.txt", "Add b");
  const c = await commit("c.txt", "Add c");
  const staged = path.join(scratch, "staged-todo");
  fs.writeFileSync(staged, `pick ${c} Add c\npick ${a} Add a\n`);
  // What SequenceEditorManager.getEnv hands git in the desktop app.
  const helperEnv = {
    ...env,
    GIT_SEQUENCE_EDITOR: `"${path.join(helperDir, "sequenceEditor.sh").split("\\").join("/")}"`,
    GING_SEQUENCE_EDITOR_NODE: exe,
    GING_SEQUENCE_EDITOR_MAIN: path.join(helperDir, "sequenceEditorMain.js"),
    GING_REBASE_TODO: staged,
    GING_HELPER_SWITCHES: "",
    GING_HELPER_APP: ""
  };
  log(`GIT_SEQUENCE_EDITOR=${helperEnv.GIT_SEQUENCE_EDITOR}`);
  log(`GING_SEQUENCE_EDITOR_NODE=${helperEnv.GING_SEQUENCE_EDITOR_NODE}`);
  await git(["rebase", "-i", base], { cwd: repo, env: helperEnv });
  const subjects = (await git(["log", "--format=%s"], { cwd: repo, env })).split(/\r?\n/);
  log(`sequence editor: the branch is now ${JSON.stringify(subjects)}`);
  const expected = ["Add a", "Add c", "Base"];
  if (JSON.stringify(subjects) !== JSON.stringify(expected)) {
    fail(`sequence editor: expected ${JSON.stringify(expected)}`);
  }
  if (fs.existsSync(staged)) fail("sequence editor: the staged todo was never taken");
  log("sequence editor: the rebase ran the staged todo");
}

/** How long a start of the app as a helper takes: the sequence editor with
 *  nothing staged, which does nothing and exits 0. */
async function timeHelperStarts(exe, helperDir, scratch, env) {
  const todo = path.join(scratch, "untouched-todo");
  fs.writeFileSync(todo, "");
  const times = [];
  for (let i = 0; i < HELPER_STARTS; i++) {
    const started = Date.now();
    // One after another: each start is timed alone.
    // eslint-disable-next-line no-await-in-loop
    const res = await run(exe, [path.join(helperDir, "sequenceEditorMain.js"), todo], {
      cwd: scratch,
      env
    });
    const took = Date.now() - started;
    if (res.code !== 0) {
      // Chromium's own log, on stderr: where its start-up got to.
      // eslint-disable-next-line no-await-in-loop
      const logged = await tryRun(
        exe,
        ["--enable-logging=stderr", "--v=1", path.join(helperDir, "sequenceEditorMain.js"), todo],
        { cwd: scratch, env }
      );
      log(
        `helper start with Chromium's logging: exit ${logged.code ?? logged.signal}, ` +
          `last lines:\n${tail(logged.output, 60)}`
      );
      fail(`helper start exited ${res.code ?? res.signal}:\n${res.output}`);
    }
    times.push(took);
  }
  log(`helper start-up (ms, ${process.platform} ${process.arch}): ${times.join(", ")}`);
  const slowest = Math.max(...times);
  if (slowest > HELPER_START_LIMIT_MS) {
    // A CI annotation: over the limit, ADR-0039 moves the helpers to a native
    // trampoline. Not a failure of the installer itself.
    log(
      `::warning title=Helper start-up::${slowest} ms on ${process.platform} is over ADR-0039's ${HELPER_START_LIMIT_MS} ms`
    );
  }
}

/** How long a probe's start of the app as itself is watched. */
const APP_START_WATCH_MS = 10_000;

/** Ends `child` and everything it started: on Windows Chromium's own
 *  processes outlive a killed browser process for a while. */
function killTree(child) {
  if (process.platform === "win32") {
    childProcess.spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore"
    });
  } else {
    child.kill();
  }
}

/** Where Windows' debugger may be: the Windows SDK's Debugging Tools. */
const CDB_PATHS = [
  "C:\\Program Files (x86)\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe",
  "C:\\Program Files\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe"
];

/** Starts `exe` with `args`, watched for APP_START_WATCH_MS: how it ended,
 *  and all it wrote. `stdin` is the child's standard input: "ignore" (none)
 *  or "pipe" (an open pipe, as Playwright gives it). */
function watchStart(exe, args, cwd, env, stdin = "ignore") {
  return new Promise((resolve) => {
    let output = "";
    let child;
    try {
      child = childProcess.spawn(exe, args, {
        cwd,
        env,
        stdio: [stdin, "pipe", "pipe"]
      });
    } catch (e) {
      resolve({ ended: `not started (${e.message})`, output, crashed: false });
      return;
    }
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const timer = setTimeout(() => {
      killTree(child);
      resolve({ ended: `still running after ${APP_START_WATCH_MS} ms`, output, crashed: false });
    }, APP_START_WATCH_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ended: `not started (${e.code ?? e.message})`, output, crashed: false });
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ ended: `exited ${code ?? signal}`, output, crashed: code !== 0 });
    });
  });
}

/**
 * `exe` started as an app, the way a user starts it (`leading` first: the
 * app folder for a stock Electron), with Chromium's logging on stderr, once
 * plain and once with each of a few of Chromium's switches: whether it is
 * still running after APP_START_WATCH_MS, or how it ended, and the end of
 * all it wrote. When the plain start died and Windows' debugger is there, the
 * start once more under it: the exception, the stack by module offset, and
 * the modules loaded. desktop-release.yml runs it on Windows, where the
 * installed app died 0x80000003 on every start that went past its main
 * script (ADR-0039), for the installed app, electron-builder's unpacked one
 * and a stock Electron with the app: packaging or runtime, and where. Never
 * fails.
 */
async function startsCommand(exe, leading) {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ging-starts-")));
  const label = [exe, ...leading].join(" ");
  try {
    const env = isolatedEnv(scratch);
    const variants = [[], ["--disable-gpu-sandbox"], ["--no-sandbox"], ["--disable-gpu"]];
    let plainCrashed = false;
    for (const switches of variants) {
      const args = [...leading, "--enable-logging=stderr", "--v=1", ...switches];
      // One after another: a second start would hand itself to the first.
      // eslint-disable-next-line no-await-in-loop
      const outcome = await watchStart(exe, args, scratch, env);
      if (switches.length === 0) plainCrashed = outcome.crashed;
      log(
        `app start probe [${switches.join(" ") || "plain"}] ${label}: ${outcome.ended}; ` +
          `${outcome.output.length} bytes written, the last lines:\n${tail(outcome.output.trim(), 30)}`
      );
    }
    // The starts above differ from Playwright's, which start the same build
    // fine on the same runner, in the environment (HOME and USERPROFILE moved
    // to the scratch folder), the standard input (none) and the folder they
    // start in. Each of those undone in turn: which one the crash follows.
    const runner = runnerEnv();
    const settings = [
      { name: "runner env", env: runner, stdin: "ignore", cwd: scratch, extra: [] },
      { name: "stdin pipe", env, stdin: "pipe", cwd: scratch, extra: [] },
      { name: "runner env, stdin pipe", env: runner, stdin: "pipe", cwd: scratch, extra: [] },
      {
        name: "runner env, stdin pipe, repo folder",
        env: runner,
        stdin: "pipe",
        cwd: process.cwd(),
        extra: []
      },
      {
        name: "runner env, stdin pipe, --remote-debugging-port=0",
        env: runner,
        stdin: "pipe",
        cwd: process.cwd(),
        extra: ["--remote-debugging-port=0"]
      }
    ];
    for (const setting of settings) {
      const args = [...leading, "--enable-logging=stderr", "--v=1", ...setting.extra];
      // eslint-disable-next-line no-await-in-loop
      const outcome = await watchStart(exe, args, setting.cwd, setting.env, setting.stdin);
      log(
        `app start probe [${setting.name}] ${label}: ${outcome.ended}; ` +
          `${outcome.output.length} bytes written, the last lines:\n${tail(outcome.output.trim(), 30)}`
      );
    }
    const cdb = CDB_PATHS.find((candidate) => fs.existsSync(candidate));
    if (!plainCrashed) return;
    if (cdb === undefined) {
      log("app start probe under the debugger: no cdb.exe");
      return;
    }
    // -g: past the loader's breakpoint; -G: none at the exit. The commands
    // run at the first break, the crash's.
    const debugged = await tryRun(
      cdb,
      ["-g", "-G", "-c", ".lastevent; r; kn 40; lm; q", exe, ...leading],
      { cwd: scratch, env }
    );
    log(
      `app start probe under the debugger ${label}: exit ${debugged.code ?? debugged.signal}, ` +
        `the last lines:\n${tail(debugged.output, 150)}`
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function helpersCommand(exe, options) {
  // Spelled as the app's own main process spells it (its __dirname), which
  // is how it knows its helpers' scripts among its arguments.
  const dir = fs.realpathSync(options.helpers ?? helperDirOf(exe));
  log(`installed executable: ${exe}`);
  log(`helper folder: ${dir}`);
  for (const file of [
    "askpass.sh",
    "askpassMain.js",
    "sequenceEditor.sh",
    "sequenceEditorMain.js"
  ]) {
    if (!fs.existsSync(path.join(dir, file))) fail(`no ${file} in ${dir}`);
  }
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ging-smoke-")));
  try {
    const env = isolatedEnv(scratch);
    await timeHelperStarts(exe, dir, scratch, env);
    await askpassClone(exe, dir, scratch, env);
    await sequenceEditorRebase(exe, dir, scratch, env);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function inspectable(exe, into) {
  const root = appRootOf(exe);
  const copy = path.resolve(into, path.basename(root));
  fs.mkdirSync(into, { recursive: true });
  fs.cpSync(root, copy, { recursive: true, verbatimSymlinks: true });
  const copyExe = path.join(copy, path.relative(root, exe));
  await flipFuses(copyExe, {
    version: FuseVersion.V1,
    [FuseV1Options.EnableNodeCliInspectArguments]: true
  });
  if (process.platform === "darwin") {
    // The flip changed the signed framework: an Apple silicon Mac runs no
    // binary whose signature no longer matches.
    childProcess.execFileSync("codesign", ["--force", "--deep", "--sign", "-", copy], {
      stdio: "inherit"
    });
  }
  const read = await readFuses(copyExe);
  for (const [name, state] of Object.entries(read)) log(`copy's fuse ${name}: ${state}`);
  if (read.RunAsNode !== "DISABLE" || read.EnableNodeCliInspectArguments !== "ENABLE") {
    fail("the copy's fuses are not RunAsNode off, EnableNodeCliInspectArguments on");
  }
  log(`inspectable copy: ${copyExe}`);
  if (process.env.GITHUB_ENV) {
    fs.appendFileSync(process.env.GITHUB_ENV, `GING_INSPECTABLE_EXE=${copyExe}\n`);
  }
}

async function main(argv) {
  const [command, exe, ...rest] = argv;
  if (exe === undefined) fail("usage: installedApp.js fuses|helpers|inspectable|starts <exe> …");
  const executable = path.resolve(exe);
  if (!fs.existsSync(executable)) fail(`no executable at ${executable}`);
  if (command === "fuses") return fuses(executable);
  if (command === "helpers") {
    const at = rest.indexOf("--helpers");
    return helpersCommand(executable, {
      helpers: at === -1 ? undefined : path.resolve(rest[at + 1])
    });
  }
  if (command === "inspectable" && rest[0] !== undefined) return inspectable(executable, rest[0]);
  if (command === "starts") return startsCommand(executable, rest);
  return fail(`unknown command: ${argv.join(" ")}`);
}

main(process.argv.slice(2)).catch((e) => {
  log(e instanceof SmokeFailure ? `FAILED: ${e.message}` : `FAILED: ${e.stack ?? e}`);
  process.exitCode = 1;
});
