/*---------------------------------------------------------------------------------------------
 *  Based on the askpass-main implementation in the Microsoft Visual Studio Code Git Extension
 *  (https://github.com/microsoft/vscode/blob/main/extensions/git/src/askpass-main.ts), MIT licensed.
 *  What git's GIT_ASKPASS helper does: it relays the prompt to the host's IPC
 *  server and writes the answer where `askpass.sh` reads it for git. Run as a
 *  Node program of its own (`askpassMain`, VS Code) or inside the desktop
 *  app's main process (its helper mode, ADR-0039).
 *--------------------------------------------------------------------------------------------*/

import * as fs from "node:fs";
import * as http from "node:http";

/** Where the helper says why it gave up. */
export type HelperOutput = { write(text: string): unknown };

/** What git's prompt is about: the text between its first and last single
 *  quote (`Username for '<url>': `), or "" when it has no such pair. */
function hostOf(prompt: string): string {
  const first = prompt.indexOf("'");
  const last = prompt.lastIndexOf("'");
  return last > first && first !== -1 ? prompt.substring(first + 1, last) : "";
}

/** What the helper posts to the host: git's prompt, what it is about, and
 *  the token and ssh's kind of prompt when git or ssh gave them. */
function requestBody(args: readonly string[], env: NodeJS.ProcessEnv): string {
  // git hands its prompt over as one argument (askpass.sh passes it on with
  // "$@"); should it ever come in several, they are joined back with spaces.
  // The token, when git was run with one, says whose prompt this is. ssh's
  // SSH_ASKPASS_PROMPT, when it set one, says what kind it is: `none` is a
  // notice whose answer ssh never reads (#532).
  const request = args.join(" ");
  return JSON.stringify({
    request,
    host: hostOf(request),
    token: env["NEO_GIT_GRAPH_ASKPASS_TOKEN"],
    sshAskpassPrompt: env["SSH_ASKPASS_PROMPT"]
  });
}

/**
 * Ask the host what to answer git's prompt `args` with, and write the answer
 * to the file `askpass.sh` prints to git. Resolves to the exit code: 0 with
 * an answer written; 1 without one, after a line on `stderr` saying why,
 * which `askpass.sh` passes on so the asker fails closed (#529): ssh takes a
 * failed helper as a no, git's credential prompt fails rather than trying an
 * empty answer. The line is the record of each such no.
 */
export function runAskpass(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  stderr: HelperOutput = process.stderr
): Promise<number> {
  return new Promise((resolve) => {
    /** Settles once: the first outcome is the one. */
    let settled = false;
    const done = (code: number) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    const fatal = (reason: string) => {
      if (settled) return;
      stderr.write("GING askpass: no answer, " + reason.replace(/\s+/g, " ") + "\n");
      done(1);
    };

    const socketPath = env["NEO_GIT_GRAPH_ASKPASS_HANDLE"];
    const output = env["NEO_GIT_GRAPH_ASKPASS_PIPE"];
    if (!socketPath) return fatal("run without GING's handle");
    if (!output) return fatal("run without an answer file");

    const req = http.request({ socketPath, path: "/", method: "POST" }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return fatal("GING failed to answer (status " + res.statusCode + ")");
      }

      let resData = "";
      res.setEncoding("utf8");
      res.on("error", () => fatal("GING stopped while answering"));
      res.on("data", (d) => (resData += d));
      res.on("end", () => {
        try {
          const response = JSON.parse(resData);
          fs.writeFileSync(output, response + "\n");
        } catch {
          return fatal("GING's answer could not be read");
        }
        done(0);
      });
    });

    // Nothing listening on the handle: GING, and its server with it, has exited.
    req.on("error", (err: NodeJS.ErrnoException) =>
      fatal("GING is not running (" + (err.code ?? err.message) + ")")
    );
    req.write(requestBody(args, env));
    req.end();
  });
}

/** The host's answer to one request: its HTTP status and body. */
export type AskpassReply = { status: number; body: string };

/** Posts `body` to the host's server at `handle` and waits, blocking, for
 *  its reply; throws an error with a `code` when there is no server. */
export type AskpassExchange = (handle: string, body: string) => AskpassReply;

/**
 * `runAskpass`, all of it before it returns: nothing is left in flight for
 * an event loop to finish. The desktop app's helper mode runs it on Windows
 * (ADR-0039), where the app must exit before Chromium starts up.
 * `exchange` is the transport, `windowsPipeExchange` unless given.
 */
export function runAskpassSync(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  stderr: HelperOutput = process.stderr,
  exchange: AskpassExchange = windowsPipeExchange
): number {
  const fatal = (reason: string) => {
    stderr.write("GING askpass: no answer, " + reason.replace(/\s+/g, " ") + "\n");
    return 1;
  };
  const socketPath = env["NEO_GIT_GRAPH_ASKPASS_HANDLE"];
  const output = env["NEO_GIT_GRAPH_ASKPASS_PIPE"];
  if (!socketPath) return fatal("run without GING's handle");
  if (!output) return fatal("run without an answer file");
  let reply: AskpassReply;
  try {
    reply = exchange(socketPath, requestBody(args, env));
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return fatal("GING is not running (" + (e.code ?? e.message) + ")");
  }
  if (reply.status !== 200) return fatal("GING failed to answer (status " + reply.status + ")");
  try {
    fs.writeFileSync(output, JSON.parse(reply.body) + "\n");
  } catch {
    return fatal("GING's answer could not be read");
  }
  return 0;
}

/** How long a busy pipe is tried again: the host's server keeps a few
 *  instances waiting, all of them taken only while it answers others. */
const PIPE_BUSY_LIMIT_MS = 2_000;
const PIPE_BUSY_WAIT_MS = 50;

/** Blocks the thread for `ms`. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * `AskpassExchange` over a Windows named pipe, opened as a file: blocking
 * reads and writes, no event loop. HTTP/1.0, so the server closes the pipe
 * once it has answered and the end of the reply is the end of the pipe.
 */
export function windowsPipeExchange(handle: string, body: string): AskpassReply {
  const payload = Buffer.from(body, "utf8");
  const head = Buffer.from(
    "POST / HTTP/1.0\r\nHost: localhost\r\nContent-Type: application/json\r\n" +
      `Content-Length: ${payload.length}\r\n\r\n`,
    "latin1"
  );
  const gaveUpAt = Date.now() + PIPE_BUSY_LIMIT_MS;
  let fd: number;
  for (;;) {
    try {
      fd = fs.openSync(handle, "r+");
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EBUSY" || Date.now() > gaveUpAt) throw err;
      sleepSync(PIPE_BUSY_WAIT_MS);
    }
  }
  try {
    const request = Buffer.concat([head, payload]);
    for (let at = 0; at < request.length; ) {
      at += fs.writeSync(fd, request, at, request.length - at);
    }
    const chunks: Buffer[] = [];
    const chunk = Buffer.alloc(64 * 1024);
    for (;;) {
      let read: number;
      try {
        read = fs.readSync(fd, chunk, 0, chunk.length, null);
      } catch (err) {
        // The server closing its end ends the reply.
        if ((err as NodeJS.ErrnoException).code === "EOF") break;
        throw err;
      }
      if (read === 0) break;
      chunks.push(Buffer.from(chunk.subarray(0, read)));
    }
    return parseReply(Buffer.concat(chunks));
  } finally {
    fs.closeSync(fd);
  }
}

/** An HTTP/1.x reply read to its end: the status line's code, and what
 *  follows the headers. */
export function parseReply(reply: Buffer): AskpassReply {
  const end = reply.indexOf("\r\n\r\n");
  const head = (end === -1 ? reply : reply.subarray(0, end)).toString("latin1");
  const status = /^HTTP\/1\.[01] (\d{3})/.exec(head);
  if (status === null) throw new Error("no HTTP reply");
  return {
    status: Number(status[1]),
    body: end === -1 ? "" : reply.subarray(end + 4).toString("utf8")
  };
}
