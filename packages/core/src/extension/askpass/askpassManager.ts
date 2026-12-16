/*---------------------------------------------------------------------------------------------
 *  Based on the askpass implementation in the Microsoft Visual Studio Code Git Extension
 *  (https://github.com/microsoft/vscode/blob/main/extensions/git/src/askpass.ts), MIT licensed.
 *  Prompts the user for remote credentials when git asks for them.
 *--------------------------------------------------------------------------------------------*/

import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";

import { getNonce } from "@ging/core/backend/utils/nonce";
import {
  type HelperLaunch,
  type HelperLaunchEnvironment,
  helperLaunchEnv,
  RUN_AS_NODE
} from "@ging/core/extension/helperLaunch";
import type { ChooseAction, HostLogger, Prompts } from "@ging/core/host/ports";

export interface AskpassEnvironment extends HelperLaunchEnvironment {
  // Index signature so this is a valid env dict (assignable to NodeJS.ProcessEnv
  // when handed to the git client as extra child-process variables).
  [key: string]: string | undefined;
  GIT_ASKPASS: string;
  /** ssh's own prompts (a new host's key, a key's passphrase) go to the same
   *  helper, or to the user's own: ssh reads these, not GIT_ASKPASS. */
  SSH_ASKPASS?: string;
  /** `force`: git runs ssh without a tty, where ssh would otherwise not ask,
   *  and a git that still has one — a pull, from a GING started in a
   *  terminal — must not have ssh ask on it, where nobody sees (#597). */
  SSH_ASKPASS_REQUIRE?: string;
  NEO_GIT_GRAPH_ASKPASS_NODE?: string;
  NEO_GIT_GRAPH_ASKPASS_MAIN?: string;
  NEO_GIT_GRAPH_ASKPASS_HANDLE?: string;
  /** Which route the prompt goes to; absent for the default one. */
  NEO_GIT_GRAPH_ASKPASS_TOKEN?: string;
}

interface AskpassRequest {
  host: string;
  request: string;
  /** The `NEO_GIT_GRAPH_ASKPASS_TOKEN` git was run with, if any. */
  token?: string;
  /** The `SSH_ASKPASS_PROMPT` ssh ran the helper with, if any: `none` for a
   *  notice it does not read an answer to (a FIDO key's `Confirm user
   *  presence`), `confirm` for a yes-or-no. */
  sshAskpassPrompt?: string;
}

/** What a manager is built with besides its prompts and helpers. */
export interface AskpassOptions {
  /** Where a notice answered without asking, and a server that could not
   *  start, are told. */
  logger?: Pick<HostLogger, "log">;
  /** The environment GING was started in, read for the user's own
   *  SSH_ASKPASS and for where the server's handle goes; `process.env` when
   *  not given. */
  env?: NodeJS.ProcessEnv;
  /** How the helper starts this host's executable; as Node
   *  (`ELECTRON_RUN_AS_NODE`) when not given. */
  launch?: HelperLaunch;
}

/** A way for git's prompts to reach one asker: run git with `env`, and what it
 *  asks goes to the prompts the route was made for. */
export interface AskpassRoute {
  env: AskpassEnvironment;
  /** Stop asking: a prompt still carrying this route's token is answered as
   *  cancelled. */
  dispose(): void;
}

/** What the manager asks with: a line of text for a credential, a choice for
 *  ssh's yes-or-no questions. */
export type AskpassPrompts = Pick<Prompts, "input" | "choose">;

/** The last line of OpenSSH's host key confirmation: `(yes/no)?` in older
 *  releases, `(yes/no/[fingerprint])?` since 8.0, `(yes/no):` elsewhere. */
const HOST_KEY_CONFIRMATION = /(?:\(yes\/no(?:\/\[fingerprint\])?\)\?|\(yes\/no\):)\s*$/;

/** OpenSSH's `ask_permission` questions (mux.c, for ControlMaster `ask` and
 *  `autoask`). ssh takes an empty answer to these as a yes, and only `no` or a
 *  failed helper as a no. */
const PERMISSION_QUESTION =
  /^(?:Allow (?:shared connection|forward) to |Terminate shared connection to |Disable further multiplexing on shared connection to |Open .+ on )[^\n]*\?\s*$/;

/** What a prompt masks: a password, a key's passphrase, a security key's or
 *  a PKCS#11 token's PIN. Only what the prompt asks counts, not the URL or
 *  path it names: git and ssh put those in single quotes, so a username
 *  prompt for `'https://password-vault.example.com'` stays unmasked. */
function isSecret(request: string): boolean {
  const asked = request.replace(/'[^']*'/g, "");
  return /password|passphrase/i.test(asked) || /\bPIN\b/.test(asked);
}

/** A yes-or-no of ssh's as the `choose` that asks it, whose only action is
 *  `yes`; undefined for a line of text. The request is git's or ssh's prompt
 *  verbatim: which kind it is shows only in its text, since ssh sends no
 *  SSH_ASKPASS_PROMPT hint for either. */
function yesOrNo(
  request: string
): [message: string, options: { detail?: string; actions: ChooseAction<"yes">[] }] | undefined {
  if (HOST_KEY_CONFIRMATION.test(request)) {
    // A yes-or-no, not a line of text: a typo would only make ssh ask again.
    // The first line names the host; the helper's `host` can't, being cut at
    // the quote in "can't".
    const [message, ...rest] = request.split(/\r?\n/);
    return [
      message,
      { detail: rest.join("\n"), actions: [{ label: "Continue connecting", value: "yes" }] }
    ];
  }
  if (PERMISSION_QUESTION.test(request)) {
    return [request.trim(), { actions: [{ label: "Yes", value: "yes" }] }];
  }
  return undefined;
}

/** Runs a small IPC server that git's GIT_ASKPASS helper, and ssh's
 *  SSH_ASKPASS (the same helper), connect to; each request is put to the user
 *  through `Prompts.input` and the entered value is returned to git, except
 *  ssh's yes-or-no questions, each a `Prompts.choose` (see `yesOrNo`), and
 *  ssh's notices, which nobody is asked (see `onRequest`). When the server
 *  can't start, getEnv falls back to a no-op helper so git's own prompting is
 *  left untouched.
 *
 *  One server serves a whole process. Git run with `getEnv()` asks the
 *  prompts the manager was built with; a Host that asks in more than one place
 *  — the desktop host, one webview instance each — gives each its own `route`,
 *  whose env carries a token the helper sends back. */
export class AskpassManager {
  private readonly ipcHandlePath: string;
  private readonly server: http.Server;
  /** False once the server has failed to start. Until `listen` has an
   *  outcome it is true: getEnv answers with the helper, a bind almost always
   *  succeeds, and a prompt that reached a server that then failed to start
   *  fails closed (#529). */
  private enabled = true;
  /** The server holds its handle: only then is the socket file its own to
   *  remove. */
  private bound = false;
  private readonly routes = new Map<string, AskpassPrompts>();
  private readonly logger: Pick<HostLogger, "log"> | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly launch: HelperLaunch;
  /** Settles once the bind has an outcome — the server listening, or the
   *  fallback in place — and never rejects. Whoever fixes `getEnv()` into a
   *  git client waits for it, or a failed bind's fallback never reaches that
   *  git (#571). */
  public readonly ready: Promise<void>;
  private readonly settle: () => void;

  constructor(
    private readonly prompts: AskpassPrompts,
    /** The folder the helper scripts and `askpassMain.js` are shipped in. */
    private readonly helperDir: string,
    options: AskpassOptions = {}
  ) {
    this.logger = options.logger;
    this.env = options.env ?? process.env;
    this.launch = options.launch ?? RUN_AS_NODE;
    this.ipcHandlePath = getIPCHandlePath(getNonce(), this.env);
    this.server = http.createServer((req, res) => this.onRequest(req, res));
    let settle!: () => void;
    this.ready = new Promise<void>((resolve) => (settle = resolve));
    this.settle = settle;
    const failed = (err: NodeJS.ErrnoException) => {
      if (this.bound || !this.enabled) return;
      this.enabled = false;
      this.logger?.log(
        `Askpass server could not start (${err.code ?? err.message}): git and ssh ask on their own`
      );
      settle();
    };
    // A bind that fails (EADDRINUSE, EACCES, …) is not thrown by `listen`: it
    // comes later, as this event (#532).
    this.server.on("error", failed);
    try {
      this.server.listen(this.ipcHandlePath, () => {
        this.bound = true;
        settle();
      });
    } catch (err) {
      failed(err as NodeJS.ErrnoException);
    }
    fs.chmod(path.join(this.helperDir, "askpass.sh"), "755", () => {});
    fs.chmod(path.join(this.helperDir, "askpass-empty.sh"), "755", () => {});
  }

  public dispose() {
    // A bind closed before its outcome has none to wait for.
    this.settle();
    // A socket file the server never bound is someone else's. `listening`
    // covers a bind whose callback has not run yet.
    const own = this.bound || this.server.listening;
    try {
      this.server.close();
      if (own && process.platform !== "win32") fs.unlinkSync(this.ipcHandlePath);
    } catch {
      // Server already closed or socket file already gone — nothing to do.
    }
  }

  private onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    let reqData = "";
    req.setEncoding("utf8");
    req.on("data", (d) => (reqData += d));
    req.on("end", () => {
      const data = JSON.parse(reqData) as AskpassRequest;
      if (data.sshAskpassPrompt === "none") {
        // A notice (a FIDO key's `Confirm user presence`): ssh reads no
        // answer and kills the helper once it is done, so asking would leave
        // a box nobody can answer. ssh says it on its stderr too (#532).
        this.logger?.log(`ssh notice, not asked: ${data.request.split(/\r?\n/)[0]}`);
        res.writeHead(200);
        res.end(JSON.stringify(""));
        return;
      }
      const prompts = data.token === undefined ? this.prompts : this.routes.get(data.token);
      if (prompts === undefined) {
        // The route that ran this git is gone; nobody is left to ask. A
        // yes-or-no is a no: ssh takes an empty answer to some as a yes.
        res.writeHead(200);
        res.end(JSON.stringify(yesOrNo(data.request) ? "no" : ""));
        return;
      }
      ask(prompts, data).then(
        (result) => {
          res.writeHead(200);
          res.end(JSON.stringify(result));
        },
        () => {
          res.writeHead(500);
          res.end();
        }
      );
    });
  }

  /** Git run with the route's env asks `prompts`, not the default. */
  public route(prompts: AskpassPrompts): AskpassRoute {
    const token = getNonce();
    this.routes.set(token, prompts);
    const env = this.getEnv();
    return {
      // Without a server there is nothing to route: the no-op helper asks nobody.
      env: this.enabled ? { ...env, NEO_GIT_GRAPH_ASKPASS_TOKEN: token } : env,
      dispose: () => {
        this.routes.delete(token);
      }
    };
  }

  public getEnv(): AskpassEnvironment {
    const helper = path.join(this.helperDir, "askpass.sh");
    const own = ownSshAskpass(this.env);
    if (!this.enabled) {
      return {
        // Not GING's helper for ssh: forced onto one that answers nothing,
        // ssh would take every prompt it could have asked on a tty as a no.
        GIT_ASKPASS: path.join(this.helperDir, "askpass-empty.sh"),
        ...(own === undefined ? {} : { SSH_ASKPASS: own, SSH_ASKPASS_REQUIRE: "force" })
      };
    }
    const env: AskpassEnvironment = {
      ...helperLaunchEnv(this.launch),
      GIT_ASKPASS: helper,
      NEO_GIT_GRAPH_ASKPASS_NODE: process.execPath,
      NEO_GIT_GRAPH_ASKPASS_MAIN: path.join(this.helperDir, "askpassMain.js"),
      NEO_GIT_GRAPH_ASKPASS_HANDLE: this.ipcHandlePath
    };
    // The user's own askpass (ksshaskpass and its keyring, …) answers ssh
    // where ssh would call it anyway: SSH_ASKPASS set, and a display to show
    // it on (#532). Forced either way, never ssh's tty (#597).
    env.SSH_ASKPASS = own ?? helper;
    env.SSH_ASKPASS_REQUIRE = "force";
    return env;
  }
}

/** What `getEnv` and a route's env point at GING's helper with. How the
 *  helper starts (`helperLaunchEnv`) is not among them: the sequence editor's
 *  env sets it too. */
const ASKPASS_KEYS = [
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "SSH_ASKPASS_REQUIRE",
  "NEO_GIT_GRAPH_ASKPASS_NODE",
  "NEO_GIT_GRAPH_ASKPASS_MAIN",
  "NEO_GIT_GRAPH_ASKPASS_HANDLE",
  "NEO_GIT_GRAPH_ASKPASS_TOKEN"
] as const;

/** `env` without GING's askpass: a git run with it is not routed to any
 *  `Prompts` of GING's. */
export function withoutAskpass(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const rest = { ...env };
  for (const key of ASKPASS_KEYS) delete rest[key];
  return rest;
}

/** The user's own SSH_ASKPASS, when ssh would use it: set, and a display to
 *  show it on. */
function ownSshAskpass(env: NodeJS.ProcessEnv): string | undefined {
  const own = env["SSH_ASKPASS"];
  return own && (env["DISPLAY"] || env["WAYLAND_DISPLAY"]) ? own : undefined;
}

/** Puts one request to `prompts`; resolves to what goes back to the helper. */
async function ask(prompts: AskpassPrompts, data: AskpassRequest): Promise<string> {
  const question = yesOrNo(data.request);
  // Dismissed is a no, not the empty answer ssh would take to some as a yes.
  if (question) return (await prompts.choose(...question)) ?? "no";
  const answer = await prompts.input({
    placeholder: data.request,
    prompt: "GING: " + data.host,
    password: isSecret(data.request)
  });
  return answer || "";
}

/** The longest Unix socket path `listen` binds: `sun_path` holds 108 bytes on
 *  Linux and 104 on macOS and the BSDs, the terminating NUL included. */
export function maxSocketPathBytes(platform: NodeJS.Platform): number {
  return platform === "linux" ? 107 : 103;
}

/** Where the server listens: a named pipe on Windows, otherwise a socket in
 *  the first of XDG_RUNTIME_DIR, the temp folder and /tmp whose path fits in
 *  `sun_path`. A path that does not fit fails `listen` with EINVAL, which
 *  macOS's own temp folder (`/var/folders/…/T/`, ~48 bytes) once caused with
 *  a longer name (#556). The nonce only keeps two servers apart: 16 of its
 *  characters are enough. */
export function getIPCHandlePath(
  nonce: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  tmpdir: string = os.tmpdir()
): string {
  if (platform === "win32") {
    return "\\\\.\\pipe\\ging-git-view-askpass-" + nonce + "-sock";
  }
  const name = "ging-askpass-" + nonce.slice(0, 16) + ".sock";
  const dirs = [env["XDG_RUNTIME_DIR"], tmpdir, "/tmp"].filter((dir): dir is string => !!dir);
  const paths = dirs.map((dir) => path.posix.join(dir, name));
  const max = maxSocketPathBytes(platform);
  return paths.find((p) => Buffer.byteLength(p) <= max) ?? paths[paths.length - 1];
}
